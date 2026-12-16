/**
 * P1 回归：缓存并发安全与 wrap 去重。
 *
 * 旧实现 set() 直接 fire-and-forget 整文件覆盖 this.disk：
 * 两个入口各自持有旧快照时，后写的一方会把另一侧刚写入的 key 抹掉；
 * 过期条目只在被 get() 碰到时才删；同一 key 并发 wrap() 会各打一遍外部 API。
 * 这里守住：
 *   1. 两个独立实例并发写不同 key，磁盘上都要保留；
 *   2. 写前读盘按 ts 合并，磁盘较新者不被旧内存覆盖；
 *   3. 写盘时顺手清理过期条目；
 *   4. wrap() 同 key 在途去重，失败后清除在途记录可重试；
 *   5. 读盘非「文件不存在」错误时中止写入，不拿局部视图覆盖磁盘。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const CACHE = fileURLToPath(new URL('../modules/cache.js', import.meta.url));
const FILE = 'C:/profile/zotero-graph-cache.json';

function makeProc() {
  const disk = new Map();
  const stats = { reads: 0, writes: 0 };
  const Zotero = {
    debug() {},
    Prefs: { get: () => 14 },
    File: {
      async getContentsAsync(path) {
        stats.reads++;
        if (Zotero.File.failRead) throw new Error('EACCES');
        if (!disk.has(path)) {
          const err = new Error('NS_ERROR_FILE_NOT_FOUND');
          err.name = 'NS_ERROR_FILE_NOT_FOUND';
          throw err;
        }
        return disk.get(path);
      },
      async putContentsAsync(path, data) {
        stats.writes++;
        if (Zotero.File.failWrite) throw new Error('disk full');
        disk.set(path, String(data));
      }
    }
  };
  const Services = {
    dirsvc: {
      get() {
        return {
          path: 'C:/profile',
          append(name) { this.path = 'C:/profile/' + name; }
        };
      }
    }
  };
  const Ci = { nsIFile: function nsIFile() {} };
  return { disk, stats, Zotero, Services, Ci };
}

function load(proc) {
  const context = {
    console, JSON, Promise, Date, Math, Object, String, Number, Map,
    Zotero: proc.Zotero, Services: proc.Services, Ci: proc.Ci,
    setTimeout, clearTimeout
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(CACHE, 'utf8'), context, { filename: CACHE });
  return context.ZoteroGraphCache;
}

const tick = () => new Promise(resolve => setTimeout(resolve, 15));

test('两个独立实例并发写不同 key，磁盘上都能保留', async () => {
  const proc = makeProc();
  const a = load(proc);
  const b = load(proc);
  await a.init();
  await b.init(); // 两边都在磁盘为空时读完，之后各自持有旧快照

  a.set('oa:raw:v2:A', { candidates: [1] });
  b.set('oa:raw:v2:B', { candidates: [2] });
  await tick();

  const saved = JSON.parse(proc.disk.get(FILE));
  assert.ok(saved['oa:raw:v2:A'], 'A 写入的 key 不能被 B 的旧快照覆盖掉');
  assert.ok(saved['oa:raw:v2:B'], 'B 写入的 key 要落盘');
  assert.equal(b.get('oa:raw:v2:A').candidates[0], 1, '后写的实例合并时也吸收磁盘上已有的 A');

  // A 再写一条时会重新读盘合并，把 B 也纳入自己的视图
  a.set('oa:raw:v2:C', { candidates: [3] });
  await tick();
  const savedAgain = JSON.parse(proc.disk.get(FILE));
  assert.deepEqual(Object.keys(savedAgain).sort(),
    ['oa:raw:v2:A', 'oa:raw:v2:B', 'oa:raw:v2:C']);
  assert.equal(a.get('oa:raw:v2:B').candidates[0], 2, '合并写之后本实例也能看到别人的 key');
  assert.equal(a.get('oa:raw:v2:C').candidates[0], 3);
});

test('写前合并按 ts 取新：磁盘较新不被旧内存覆盖，内存较新胜出', async () => {
  const proc = makeProc();
  const cache = load(proc);
  await cache.init();

  const merged = cache._merge(
    { k: { ts: 500, value: 'disk-newer' } },
    { k: { ts: 300, value: 'memory-older' } }
  );
  assert.equal(merged.k.value, 'disk-newer');

  const merged2 = cache._merge(
    { k: { ts: 100, value: 'disk-older' } },
    { k: { ts: 400, value: 'memory-newer' } }
  );
  assert.equal(merged2.k.value, 'memory-newer');
});

test('写盘时顺带清理过期条目，不再等 get() 才碰掉', async () => {
  const proc = makeProc();
  const now = Date.now();
  proc.disk.set(FILE, JSON.stringify({
    expired: { ts: now - 30 * 24 * 60 * 60 * 1000, value: { a: 1 } },
    fresh: { ts: now - 1000, value: { a: 2 } }
  }));
  const cache = load(proc);
  await cache.init();
  assert.equal(cache.get('expired'), null, '过期条目在 get 时也不可见');

  cache.set('added', { a: 3 });
  await tick();
  const saved = JSON.parse(proc.disk.get(FILE));
  assert.equal(saved.expired, undefined, '过期条目必须从磁盘清掉');
  assert.deepEqual(saved.fresh, { ts: now - 1000, value: { a: 2 } });
  assert.deepEqual(saved.added.value, { a: 3 });
});

test('get 优先取内存/磁盘中较新的一份，不误删磁盘上更新的条目', async () => {
  const proc = makeProc();
  const cache = load(proc);
  await cache.init();
  const now = Date.now();
  cache.memory.set('k', { ts: now - 40 * 24 * 60 * 60 * 1000, value: 'stale-memory' });
  cache.disk.k = { ts: now, value: 'fresh-disk' };
  assert.equal(cache.get('k'), 'fresh-disk');
  assert.equal(cache.disk.k.value, 'fresh-disk', '不能因为内存旧就删掉磁盘新条目');
});

test('wrap 对同一个 key 的并发调用只执行一次 fn', async () => {
  const proc = makeProc();
  const cache = load(proc);
  await cache.init();
  let calls = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const fn = async () => {
    calls++;
    await gate;
    return { value: 42 };
  };
  const p1 = cache.wrap('same-key', fn);
  const p2 = cache.wrap('same-key', fn);
  const p3 = cache.wrap('same-key', fn);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(calls, 1, '在途期间第二个调用应共享同一个 promise');
  release();
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.equal(r1.value, 42);
  assert.equal(r2.value, 42);
  assert.equal(r3.value, 42);
  assert.equal(calls, 1);

  const hit = await cache.wrap('same-key', async () => {
    calls++;
    return { value: 99 };
  });
  assert.equal(hit.value, 42, '完成后命中缓存，不再执行 fn');
  assert.equal(calls, 1);
  await tick();
  assert.deepEqual(JSON.parse(proc.disk.get(FILE))['same-key'].value, { value: 42 });
});

test('wrap 失败后清掉在途记录，下一次可以重试', async () => {
  const proc = makeProc();
  const cache = load(proc);
  await cache.init();
  await assert.rejects(cache.wrap('retry-key', async () => {
    throw new Error('network down');
  }), /network down/);
  const value = await cache.wrap('retry-key', async () => ({ ok: true }));
  assert.equal(value.ok, true);
  assert.equal(cache._pending.has('retry-key'), false);
});

test('读盘遇到非缺失错误时中止写入，不拿局部快照覆盖磁盘', async () => {
  const proc = makeProc();
  proc.disk.set(FILE, JSON.stringify({
    keep: { ts: Date.now(), value: { kept: true } }
  }));
  const cache = load(proc);
  await cache.init();
  proc.Zotero.File.failRead = true;
  cache.set('new-key', { v: 1 });
  await tick();
  const saved = JSON.parse(proc.disk.get(FILE));
  assert.ok(saved.keep, '磁盘上已有数据必须保留');
  assert.equal(saved['new-key'], undefined, '读盘失败时不应覆盖写入');
});
