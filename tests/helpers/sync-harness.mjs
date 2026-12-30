// 云端同步单测用的 Zotero 桩：内存文件系统 + 最小 Collections/Items/Notifier/Prefs。
// 只实现 sync-store.js / sync.js / relations.js 真正调用的接口，行为对齐 Zotero 10：
//   - Items.getAll / getAsync / trashTx；note 的 setNote/getNote/setCollections/getCollections/isNote
//   - Collections.getByLibrary / getByLibraryAndKey；DB.columnQueryAsync 查 collectionItems
//   - Notifier.registerObserver/unregisterObserver，测试里用 notifierFire 手动触发
//   - Prefs.get(name, true) / set(name, value, true)
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const MODULE_FILES = [
  'modules/sync-format.js',
  'modules/sync-merge.js',
  'modules/relations.js',
  'modules/sync-store.js',
  'modules/sync.js'
];

export function createSyncHarness(options) {
  const opts = options || {};
  // 双设备测试：传入 opts.shared（通常是第一台设备的 world）让两台设备共用同一份「云端」笔记/分类仓库，
  // 但各自拥有独立的 profile 文件系统、偏好与 Notifier 观察者，模拟同一 Zotero 账号下的两台设备。
  const shared = opts.shared || null;
  const profilePath = opts.profilePath || 'C:/profile';
  const files = new Map();
  const prefs = new Map([
    ['extensions.zotero-graph.syncEnabled', false],
    ['extensions.zotero-graph.syncDebounceMs', 0]
  ]);
  if (opts.prefs) {
    for (const [k, v] of Object.entries(opts.prefs)) prefs.set(k, v);
  }
  const counter = shared ? shared.counter : { n: 0 };
  const items = shared ? shared.items : new Map();
  const collections = shared ? shared.collections : new Map();
  const observers = new Map();
  let observerSeq = 0;

  const nextSeq = () => ++counter.n;
  const genKey = prefix => prefix + String(nextSeq()).padStart(7, '0');

  class Item {
    constructor(type) {
      this.id = nextSeq();
      this.key = genKey('I');
      this.itemType = type || 'note';
      this.libraryID = 1;
      this.deleted = false;
      this.note = '';
      this.collections = [];
      this.version = 0;
      this.synced = false;
      this._saved = false;
    }
    isNote() { return this.itemType === 'note'; }
    isRegularItem() { return this.itemType !== 'note' && this.itemType !== 'attachment'; }
    getNote() { return this.note; }
    setNote(html) { this.note = String(html); }
    setCollections(ids) { this.collections = Array.from(ids || []); }
    getCollections() { return this.collections.slice(); }
    async saveTx(saveOpts) {
      if (!this._saved) {
        this._saved = true;
        items.set(this.id, this);
      }
      this.version++;
      if (!saveOpts || !saveOpts.skipAutoSync) this.synced = false;
      return true;
    }
  }

  class Collection {
    constructor() {
      this.id = nextSeq();
      this.key = genKey('C');
      this.name = '';
      this.libraryID = 1;
      this.deleted = false;
      this.version = 0;
      this.synced = false;
      this._saved = false;
    }
    async saveTx() {
      if (!this.name) throw new Error('name empty');
      if (!this._saved) {
        this._saved = true;
        collections.set(this.id, this);
      }
      this.version++;
      return true;
    }
    async reload() { return true; }
    getChildItems(asIDs) {
      const list = [];
      for (const it of items.values()) {
        if (it.collections.indexOf(this.id) !== -1) list.push(asIDs ? it.id : it);
      }
      return list;
    }
  }

  const Zotero = {
    debug: () => {},
    version: '10.0.8-test',
    File: {
      async getContentsAsync(path) {
        if (!files.has(path)) {
          const err = new Error('NS_ERROR_FILE_NOT_FOUND');
          err.name = 'NS_ERROR_FILE_NOT_FOUND';
          throw err;
        }
        return files.get(path);
      },
      async putContentsAsync(path, data) {
        files.set(path, String(data));
      }
    },
    Prefs: {
      get(name, global) { return prefs.has(name) ? prefs.get(name) : undefined; },
      set(name, value, global) { prefs.set(name, value); },
      clear(name) { prefs.delete(name); }
    },
    Libraries: {
      userLibraryID: 1,
      getAll() { return [{ libraryID: 1, name: 'My Library' }, { libraryID: 2, name: 'Group' }]; }
    },
    Users: {
      _id: opts.userID === undefined ? 1000001 : opts.userID,
      getCurrentUserID() { return this._id; },
      getCurrentUsername() { return 'tester'; }
    },
    DB: {
      async columnQueryAsync(sql, params) {
        if (/collectionItems/i.test(sql)) {
          const colID = Number(params && params[0]);
          const ids = [];
          for (const it of items.values()) {
            if (!it.deleted && it.collections.indexOf(colID) !== -1) ids.push(it.id);
          }
          return ids;
        }
        return [];
      }
    },
    Items: {
      async getAsync(ids) {
        const out = [];
        for (const id of ids) if (items.has(id)) out.push(items.get(id));
        return out;
      },
      get(id) { return items.get(id) || null; },
      async trashTx(ids) {
        const list = Array.isArray(ids) ? ids : [ids];
        for (const id of list) {
          const it = items.get(id);
          if (it) it.deleted = true;
        }
      },
      async getAll(libID, topLevel, includeDeleted) {
        const out = [];
        for (const it of items.values()) {
          if (it.libraryID !== libID) continue;
          if (!includeDeleted && it.deleted) continue;
          out.push(it);
        }
        return out;
      }
    },
    Collections: {
      getByLibrary(libID, recursive, includeTrashed) {
        const out = [];
        for (const c of collections.values()) {
          if (c.libraryID !== libID) continue;
          if (!includeTrashed && c.deleted) continue;
          out.push(c);
        }
        return out;
      },
      getByLibraryAndKey(libID, key) {
        for (const c of collections.values()) {
          if (c.libraryID === libID && c.key === key) return c;
        }
        return null;
      },
      get(id) { return collections.get(id) || null; }
    },
    Notifier: {
      registerObserver(obs, types, id) {
        const oid = ++observerSeq;
        observers.set(oid, { obs, id });
        return oid;
      },
      unregisterObserver(oid) { observers.delete(oid); },
      async trigger(event, type, ids, extraData) {
        for (const { obs } of observers.values()) {
          if (typeof obs.notify === 'function') await obs.notify(event, type, ids, extraData || {});
        }
      }
    },
    Item,
    Collection
  };

  const Services = {
    dirsvc: {
      get() {
        return {
          path: profilePath,
          append(name) { this.path = profilePath + '/' + name; }
        };
      }
    },
    obs: {
      notifyObservers() {},
      addObserver() {},
      removeObserver() {}
    }
  };
  const Ci = { nsIFile: function nsIFile() {} };

  const context = {
    console, JSON, Promise, Date, Math, Object, String, Number, Set, Map, Array, Error,
    Uint8Array, Uint32Array, RegExp, Boolean,
    Zotero, Services, Ci,
    setTimeout, clearTimeout
  };
  vm.createContext(context);
  for (const rel of MODULE_FILES) {
    const file = ROOT + rel;
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  }

  return {
    context,
    world: { items, collections, counter },
    Zotero,
    Services,
    files,
    prefs,
    items,
    collections,
    format: context.ZoteroGraphSyncFormat,
    merge: context.ZoteroGraphSyncMerge,
    relations: context.ZoteroGraphRelations,
    store: context.ZoteroGraphSyncStore,
    sync: context.ZoteroGraphSync,
    item: (key, libraryID) => ({ key, libraryID: libraryID === undefined ? 1 : libraryID }),
    async notifierFire(event, ids) {
      await Zotero.Notifier.trigger(event, 'item', ids, {});
    }
  };
}

/** 把内存展开形状的 relations 条目投影成载荷（papers 表取自记录上的元数据）。 */
export function projectForTest(format, entry) {
  const table = {};
  for (const r of entry.records || []) {
    const id = r.paperId;
    if (!id || table[id]) continue;
    const meta = {};
    for (const f of format.PAPER_FIELDS) {
      if (r[f] !== undefined) meta[f] = r[f];
    }
    table[id] = meta;
  }
  return format.projectEntry(entry, table);
}

export function makePayload() {
  return {
    provider: 'openalex',
    seed: { paperId: 'Wseed', title: 'Seed Paper', year: 2020, doi: '10.1/seed' },
    references: [
      {
        type: 'reference', relation: 'cites', direction: 'out', label: '本文引用',
        paperId: 'W1', title: 'Ref One', year: 2015, authors: ['Ada'], venue: 'V1',
        doi: '10.1/ref1', citationCount: 7, url: 'https://openalex.org/W1'
      }
    ],
    citations: [
      {
        type: 'citation', relation: 'citedBy', direction: 'in', label: '引用本文',
        paperId: 'W3', title: 'Cit One', year: 2021, authors: ['Bob'], venue: 'V2',
        doi: '10.1/cit3', citationCount: 2, url: 'https://openalex.org/W3'
      }
    ]
  };
}

export const sleep = ms => new Promise(r => setTimeout(r, ms));
