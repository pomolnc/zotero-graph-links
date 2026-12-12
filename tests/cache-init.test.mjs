/**
 * 单例化之后，cache.init() 会被两个入口（条目面板、图谱窗口）各调一次。
 * 旧实现每次 init 都重新读盘并覆盖 this.disk，另一个入口刚 set() 完、save() 还在飞时，
 * 旧快照会把那条 key 从内存视图里抹掉，下一次整文件覆盖就真丢了。
 * 这里守住两件事：读盘只发生一次；后到的 init 不会把已写入的 key 弄丢。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const CACHE = fileURLToPath(new URL('../modules/cache.js', import.meta.url));

function makeProc() {
  const disk = new Map();
  const stats = { reads: 0, writes: 0 };
  const Zotero = {
    debug: () => {},
    Prefs: { get: () => 14 },
    File: {
      async getContentsAsync(path) {
        stats.reads++;
        // 模拟"读盘期间另一个入口还在写"：读到的永远是读取那一刻的文件
        if (!disk.has(path)) {
          const err = new Error('NS_ERROR_FILE_NOT_FOUND');
          err.name = 'NS_ERROR_FILE_NOT_FOUND';
          throw err;
        }
        return disk.get(path);
      },
      async putContentsAsync(path, data) {
        stats.writes++;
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

const FILE = 'C:/profile/zotero-graph-cache.json';
const tick = () => new Promise(resolve => setTimeout(resolve, 5));

test('cache 读盘只发生一次，重复 init 不再重读', async () => {
  const proc = makeProc();
  const cache = load(proc);
  await cache.init();
  await cache.init();
  await cache.init();
  assert.equal(proc.stats.reads, 1, `读盘次数应当为 1，实际 ${proc.stats.reads}`);
});

test('并发 init 合流，不会各读一遍互相覆盖', async () => {
  const proc = makeProc();
  const cache = load(proc);
  await Promise.all([cache.init(), cache.init(), cache.init()]);
  assert.equal(proc.stats.reads, 1);
});

test('一个入口写入后，另一个入口再 init 不会把 key 弄丢', async () => {
  const proc = makeProc();
  const cache = load(proc);
  // 面板：init 后写入并落盘
  await cache.init();
  cache.set('oa:raw:v2:SEED-A', { candidates: [1, 2, 3] });
  await tick();

  // 图谱窗口：同一对象再 init（旧实现会重读盘并覆盖 disk）
  await cache.init();

  assert.deepEqual(cache.get('oa:raw:v2:SEED-A'), { candidates: [1, 2, 3] }, '内存里必须还在');

  // 再写一条，save() 整文件写出时不能把上一条丢掉
  cache.set('oa:raw:v2:SEED-B', { candidates: [4] });
  await tick();
  const saved = JSON.parse(proc.disk.get(FILE));
  assert.ok(saved['oa:raw:v2:SEED-A'], '磁盘上第一条不能被覆盖写抹掉');
  assert.ok(saved['oa:raw:v2:SEED-B']);
});
