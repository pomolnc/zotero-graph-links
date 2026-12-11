/**
 * 回归：引用/施引数据的持久化。
 *
 * 背景（2026-12 现场）：条目面板里对几篇文献分别「获取引用数据」，界面上都出来了，
 * 但刷新/重读/重启后全部消失，`zotero-graph-relations.json` 里只剩最后一次写入的条目。
 *
 * 根因不在写盘 API，而在**存在两份互相看不见的内存副本**：
 *   - bootstrap.js 把 modules/relations.js 加载进插件作用域（条目面板用它）；
 *   - content/graph.xhtml 又用 loadSubScript(..., window) 给每个图谱弹窗加载一份。
 * 两份都只在各自 init() 时读一次文件，之后 save() 直接整文件覆盖写，
 * 于是后写的一方会把它没读过、或读于很久之前的条目全部抹掉。
 *
 * 这里用同一个假磁盘 + 两个独立的 vm context 模拟这个结构，守住：
 *   1. 跨实例写入必须合并，不能互相覆盖（核心用例）；
 *   2. 一个实例写完后，另一个实例 reload() 能看到；
 *   3. 写盘失败必须如实标记，不能报告"已保存"；
 *   4. 删除要能跨实例传播，不被旧副本复活；
 *   5. 并发 init 不会把内存里已有的条目冲掉。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const FILE = 'C:/profile/zotero-graph-relations.json';

/** 一个进程内的假环境：共享的磁盘内容 + 共享的 Zotero/Services 单例 */
function makeProcess() {
  const disk = new Map();
  const observers = [];

  const Zotero = {
    debug: () => {},
    File: {
      async getContentsAsync(path) {
        if (!disk.has(path)) {
          const err = new Error('NS_ERROR_FILE_NOT_FOUND');
          err.name = 'NS_ERROR_FILE_NOT_FOUND';
          throw err;
        }
        return disk.get(path);
      },
      async putContentsAsync(path, data) {
        if (Zotero.File.failWrites) throw new Error('disk full');
        // 深拷贝：真实实现写出的是字符串，内存对象后续变化不应影响"磁盘"
        disk.set(path, String(data));
      }
    }
  };

  const Services = {
    dirsvc: {
      get() {
        const file = {
          path: 'C:/profile',
          append(name) {
            this.path = 'C:/profile/' + name;
          }
        };
        return file;
      }
    },
    obs: {
      notifyObservers(_subject, topic, data) {
        for (const o of observers.slice()) {
          try {
            o.observe(null, topic, data);
          }
          catch (e) { /* 观察者异常不影响写入 */ }
        }
      },
      addObserver(observer, topic) {
        observers.push({ observer, topic, observe: (s, t, d) => observer.observe(s, t, d) });
      },
      removeObserver(observer, topic) {
        const i = observers.findIndex(o => o.observer === observer && o.topic === topic);
        if (i >= 0) observers.splice(i, 1);
      }
    }
  };

  const Ci = { nsIFile: function nsIFile() {} };

  return { disk, Zotero, Services, Ci };
}

/** 模拟一个"全局"：每次调用相当于一个独立 window/作用域里的一份模块副本 */
function loadRelations(proc) {
  const file = fileURLToPath(new URL('../modules/relations.js', import.meta.url));
  const context = {
    console,
    JSON,
    Promise,
    Date,
    Math,
    Object,
    String,
    Number,
    Set,
    Zotero: proc.Zotero,
    Services: proc.Services,
    Ci: proc.Ci,
    setTimeout,
    clearTimeout
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return context.ZoteroGraphRelations;
}

function item(key, libraryID = 1) {
  return { key, libraryID };
}

function payload(n, updatedAt) {
  const references = Array.from({ length: n }, (_, i) => ({
    type: 'reference',
    relation: 'cites',
    direction: 'out',
    label: '本文引用',
    paperId: 'W' + i,
    title: 'ref ' + i,
    year: 2020,
    authors: [],
    venue: '',
    doi: '',
    citationCount: 0,
    url: ''
  }));
  return { provider: 'openalex', seed: { paperId: 'S', title: 'seed' }, references, citations: [] };
}

/* ---------------- 1. 跨实例写入必须合并 ---------------- */

test('写入不会覆盖另一个实例已保存的条目', async () => {
  const proc = makeProcess();
  const pane = loadRelations(proc);   // 插件作用域（条目面板）
  const dialog = loadRelations(proc); // 图谱弹窗自己的副本

  // 启动时文件还不存在，条目面板先 init 并读到空
  await pane.init();
  await pane.saveForItem(item('AAAA1111'), payload(2));
  assert.deepEqual(Object.keys(JSON.parse(proc.disk.get(FILE)).items), ['1-AAAA1111']);

  // 打开图谱弹窗，连续保存几篇（弹窗读到了上面那一条）
  await dialog.init();
  await dialog.saveForItem(item('BBBB2222'), payload(3));
  await dialog.saveForItem(item('CCCC3333'), payload(4));

  // 回到条目面板再存一篇：它内存里只有 AAAA1111，若整文件覆盖就会抹掉 BBBB/CCCC
  await pane.saveForItem(item('DDDD4444'), payload(5));

  const saved = JSON.parse(proc.disk.get(FILE));
  assert.deepEqual(
    Object.keys(saved.items).sort(),
    ['1-AAAA1111', '1-BBBB2222', '1-CCCC3333', '1-DDDD4444'],
    '四篇都必须留在磁盘上'
  );
  assert.equal(saved.items['1-BBBB2222'].counts.references, 3, '条目内容不能被改错');
});

test('后写的实例也不能丢掉新条目', async () => {
  const proc = makeProcess();
  const a = loadRelations(proc);
  const b = loadRelations(proc);

  await a.init();
  await a.saveForItem(item('AAAA1111'), payload(1));
  await b.init();
  await b.saveForItem(item('BBBB2222'), payload(1));
  await a.saveForItem(item('CCCC3333'), payload(1));

  const saved = JSON.parse(proc.disk.get(FILE));
  assert.deepEqual(Object.keys(saved.items).sort(),
    ['1-AAAA1111', '1-BBBB2222', '1-CCCC3333']);
});

/* ---------------- 2. 跨实例可见性 ---------------- */

test('reload 后能看到另一个实例写入的条目', async () => {
  const proc = makeProcess();
  const pane = loadRelations(proc);
  const dialog = loadRelations(proc);

  await pane.init();
  assert.equal(pane.get(item('XXXX0000')), null);

  await dialog.init();
  await dialog.saveForItem(item('XXXX0000'), payload(2));

  await pane.reload();
  const entry = pane.get(item('XXXX0000'));
  assert.ok(entry, '重读之后必须能读到弹窗写的条目');
  assert.equal(entry.counts.references, 2);
});

test('同一实例内 save 之后内存与磁盘一致', async () => {
  const proc = makeProcess();
  const a = loadRelations(proc);
  const b = loadRelations(proc);
  await a.init();
  await a.saveForItem(item('AAAA1111'), payload(1));
  await b.init();
  await b.saveForItem(item('BBBB2222'), payload(2));

  await a.saveForItem(item('CCCC3333'), payload(3));
  // a 在合并写之后应当也吸纳了 b 的条目，避免它下一次再当"旧副本"
  assert.ok(a.get(item('BBBB2222')), '合并写之后本实例也应看到别人的条目');
});

/* ---------------- 3. 写盘失败要如实报告 ---------------- */

test('写盘失败时 saveForItem 标记 persisted=false', async () => {
  const proc = makeProcess();
  const a = loadRelations(proc);
  await a.init();
  proc.Zotero.File.failWrites = true;
  const entry = await a.saveForItem(item('AAAA1111'), payload(1));
  assert.equal(entry.persisted, false);
  assert.ok(a.lastError, '必须留下错误信息，便于界面提示');
});

test('写盘成功时 persisted=true', async () => {
  const proc = makeProcess();
  const a = loadRelations(proc);
  await a.init();
  const entry = await a.saveForItem(item('AAAA1111'), payload(1));
  assert.equal(entry.persisted, true);
  assert.equal(a.lastError, null);
});

/* ---------------- 4. 删除跨实例生效 ---------------- */

test('删除不会被旧副本复活', async () => {
  const proc = makeProcess();
  const a = loadRelations(proc);
  const b = loadRelations(proc);

  await a.init();
  await a.saveForItem(item('AAAA1111'), payload(1));
  await b.init();                       // b 读到了 AAAA1111
  assert.ok(b.get(item('AAAA1111')));

  await a.removeForItem(item('AAAA1111'));   // a 删除
  await b.saveForItem(item('BBBB2222'), payload(1)); // b 之后再写（它内存里还有 AAAA）

  const saved = JSON.parse(proc.disk.get(FILE));
  assert.equal(saved.items['1-AAAA1111'], undefined, '删掉的条目不能借旧副本复活');
  assert.ok(saved.items['1-BBBB2222']);
});

/* ---------------- 5. 并发 init 不丢内存 ---------------- */

test('并发 init 不会冲掉已经写入的条目', async () => {
  const proc = makeProcess();
  const a = loadRelations(proc);
  await a.saveForItem(item('AAAA1111'), payload(1));

  // 两个 init 同时进来（栏目挂载 + 重读抢在一起）
  await Promise.all([a.init(), a.init()]);
  assert.ok(a.get(item('AAAA1111')), 'init 合流后不能把已加载的数据冲掉');
  assert.equal(a.lastError, null);
});

test('文件损坏时回到空结构但保留本实例内存中的条目', async () => {
  const proc = makeProcess();
  const a = loadRelations(proc);
  await a.init();
  await a.saveForItem(item('AAAA1111'), payload(1));

  proc.disk.set(FILE, '{ this is not json');
  await a.reload();
  assert.ok(a.get(item('AAAA1111')), '磁盘坏了也不该把内存里能用的数据一起丢掉');
});

/* ---------------- 6. 变更广播 ---------------- */

test('别的副本写完，本副本不用手动重读也能看到', async () => {
  const proc = makeProcess();
  const pane = loadRelations(proc);
  const dialog = loadRelations(proc);

  await pane.init();
  await dialog.init();
  await dialog.saveForItem(item('YYYY2222'), payload(1));
  // 观察者是异步重读，给它一个 tick
  await new Promise(resolve => setTimeout(resolve, 20));

  assert.ok(pane.get(item('YYYY2222')), '应当收到变更广播并重读');
});

test('条目无法定位 libraryID/key 时明确报错，不再静默丢弃', async () => {
  const proc = makeProcess();
  const a = loadRelations(proc);
  await a.init();
  await assert.rejects(() => a.saveForItem({ key: 'ONLYKEY' }, payload(1)), /标识/);
});
