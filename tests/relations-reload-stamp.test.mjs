/**
 * 回归：relations.reload() 的读盘短路。
 *
 * 背景：总览每次打开都会 reload() 一次，旧实现无条件重读 16.5MB JSON 并展开
 * 3.9 万条记录（约 0.47s）。文件没变时直接复用内存即可，但必须守住：
 *   1. 文件 mtime/size 没变且同进程没有别的副本写过 → reload 不重读；
 *   2. 文件被外部改写（mtime/size 变化）→ 必须重读并看到新内容；
 *   3. 同进程另一副本写过（即使 mtime 精度不足）→ 靠共享写代数强制重读；
 *   4. 宿主拿不到文件指纹（旧 API / 单测桩无 pathToFile）→ 退回无条件重读。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const FILE = 'C:/profile/zotero-graph-relations.json';

function makeProcess(options) {
  const opts = options || {};
  const disk = new Map();
  const stamp = { mtime: 1000, size: 0 };
  const stats = { reads: 0, writes: 0 };

  const Zotero = {
    debug: () => {},
    File: {
      async getContentsAsync(path) {
        if (path === FILE) stats.reads++;
        if (!disk.has(path)) {
          const err = new Error('NS_ERROR_FILE_NOT_FOUND');
          err.name = 'NS_ERROR_FILE_NOT_FOUND';
          throw err;
        }
        return disk.get(path);
      },
      async putContentsAsync(path, data) {
        if (path === FILE) stats.writes++;
        disk.set(path, String(data));
        if (!opts.frozenStamp && path === FILE) {
          stamp.mtime += 1;
          stamp.size = String(data).length;
        }
      }
    }
  };
  if (!opts.noPathToFile) {
    Zotero.File.pathToFile = () => ({ lastModifiedTime: stamp.mtime, fileSize: stamp.size });
  }
  const Services = {
    dirsvc: {
      get() {
        return { path: 'C:/profile', append(name) { this.path = 'C:/profile/' + name; } };
      }
    },
    obs: { notifyObservers() {}, addObserver() {}, removeObserver() {} }
  };
  const Ci = { nsIFile: function nsIFile() {} };
  return { disk, stamp, stats, Zotero, Services, Ci };
}

function loadRelations(proc) {
  const file = fileURLToPath(new URL('../modules/relations.js', import.meta.url));
  const context = {
    console, JSON, Promise, Date, Math, Object, String, Number, Set,
    Zotero: proc.Zotero, Services: proc.Services, Ci: proc.Ci,
    setTimeout, clearTimeout
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return context.ZoteroGraphRelations;
}

function payload(n) {
  const references = Array.from({ length: n }, (_, i) => ({
    type: 'reference', relation: 'cites', direction: 'out', label: '本文引用',
    paperId: 'W' + i, title: 'ref ' + i, year: 2020, authors: [], venue: '',
    doi: '', citationCount: 0, url: ''
  }));
  return { provider: 'openalex', seed: { paperId: 'S', title: 'seed' }, references, citations: [] };
}
const item = key => ({ key, libraryID: 1 });

test('文件未变化时 reload 不重读（读盘次数不增长）', async () => {
  const proc = makeProcess();
  // 磁盘上已有有效文件（真实场景里 init 前文件就存在）
  const seed = JSON.stringify({ version: 2, papers: {}, items: {}, removed: {} });
  proc.disk.set(FILE, seed);
  proc.stamp.size = seed.length;
  const a = loadRelations(proc);
  await a.init();
  const readsAfterInit = proc.stats.reads;
  assert.equal(readsAfterInit, 1);
  await a.reload();
  await a.reload();
  assert.equal(proc.stats.reads, readsAfterInit, 'mtime/size 未变，reload 应直接复用内存');
});

test('外部改写文件（mtime 变化）后 reload 必须重读并看到新内容', async () => {
  const proc = makeProcess();
  const a = loadRelations(proc);
  await a.init();
  assert.equal(a.get(item('XXXX0000')), null);

  // 模拟另一个进程直接改盘：内容变了，mtime 也变
  const diskText = JSON.stringify({
    version: 2,
    papers: { W0: { title: 'external', year: 2021, authors: [], venue: '', doi: '', citationCount: 0, url: '' } },
    items: {
      '1-XXXX0000': {
        updatedAt: 123, provider: 'openalex', seed: null,
        counts: { references: 1, citations: 0 },
        records: [{ type: 'reference', relation: 'cites', direction: 'out', label: '本文引用', paperId: 'W0' }]
      }
    },
    removed: {}
  });
  proc.disk.set(FILE, diskText);
  proc.stamp.mtime += 5;
  proc.stamp.size = diskText.length;

  await a.reload();
  assert.ok(a.get(item('XXXX0000')), '外部写入后必须能读到');
  assert.equal(proc.stats.reads, 2);
});

test('同进程另一副本写过：即使文件指纹没变（精度不足）也必须重读', async () => {
  const proc = makeProcess({ frozenStamp: true });
  const pane = loadRelations(proc);
  const dialog = loadRelations(proc);
  await pane.init();
  await dialog.init();
  assert.equal(pane.get(item('AAAA1111')), null);

  await dialog.saveForItem(item('AAAA1111'), payload(1));
  await pane.reload();
  assert.ok(pane.get(item('AAAA1111')), '写代数变化必须让另一副本重读');
});

test('本实例自己 save 后紧接着 reload 不重读', async () => {
  const proc = makeProcess();
  const a = loadRelations(proc);
  await a.init();
  await a.saveForItem(item('AAAA1111'), payload(1));
  const readsAfterSave = proc.stats.reads;
  await a.reload();
  assert.equal(proc.stats.reads, readsAfterSave, '自己刚写完的盘，内存已是最新');
});

test('宿主没有 pathToFile 时退回无条件重读（不误用短路）', async () => {
  const proc = makeProcess({ noPathToFile: true });
  const a = loadRelations(proc);
  await a.init();
  const readsAfterInit = proc.stats.reads;
  await a.reload();
  assert.equal(proc.stats.reads, readsAfterInit + 1);
});
