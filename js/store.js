/* ===== 备忘待办 memo-todo · 数据存储层 =====
 * localStorage 即时写兜底；宿主模式（window.XJ 存在，../../js/sync.js 提供 XJSync）
 * 按 seq 分区协议同步双分区：todo.lists（清单+条目）/ todo.notes（自由便签）。
 * 独立运行（直接打开模块页）为纯 localStorage，无服务器配置。
 * 数据模型：
 *   list = { id, name, emoji, items: [{ id, text, done, q, ts }], createdAt }
 *   item.q = 象限：0=重要且紧急 1=重要不紧急 2=紧急不重要 3=不紧急不重要（缺省/非法视为 1）
 *   note = { id, text, color:'yellow'|'pink'|'blue'|'green'|'orange', pinned, ts }
 * 多端合并：两端各自新增清单/便签 → 按 id 并集都保留；同一清单两端各加条目 →
 *   清单级深合并（条目按 id 并集，本地条目优先）；并发删除可能被旧端"复活"（无墓碑，可接受）。
 * 备份导出：AndroidBridge.saveBackup(json, fileName)
 */
window.MT = window.MT || {};
window.MT.version = '1.0.0';

(function () {
  'use strict';

  var SEC_LISTS = 'todo.lists';
  var SEC_NOTES = 'todo.notes';
  var KEY_LISTS = 'mt_lists_v1';
  var KEY_META_LISTS = 'mt_meta_lists_v1';
  var KEY_NOTES = 'mt_notes_v1';
  var KEY_META_NOTES = 'mt_meta_notes_v1';

  var EMOJIS = ['📋', '🛒', '🏠', '🎁', '💡', '✈️', '📚', '💼', '🍳', '🧾', '🎯', '🌱'];
  var COLORS = ['yellow', 'pink', 'blue', 'green', 'orange'];

  function emptyMeta() { return { ver: '', ts: 0, dirty: false }; }

  function loadJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (raw != null) return JSON.parse(raw);
    } catch (e) { /* 忽略损坏数据 */ }
    return fallback;
  }
  function saveJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); }
    catch (e) { if (store.onQuota) store.onQuota(); }
  }
  function genVer() {
    var n = new Date();
    function p(x) { x = String(x); return x.length < 2 ? '0' + x : x; }
    return 'v' + n.getFullYear() + p(n.getMonth() + 1) + p(n.getDate()) +
      p(n.getHours()) + p(n.getMinutes()) + p(n.getSeconds()) +
      Math.random().toString(36).slice(2, 6);
  }
  function newId() {
    return 't' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
  }
  function pad2(x) { x = String(x); return x.length < 2 ? '0' + x : x; }
  function todayStr() {
    var n = new Date();
    return n.getFullYear() + '-' + pad2(n.getMonth() + 1) + '-' + pad2(n.getDate());
  }

  /* ---------- 规范化 ---------- */
  function normItem(it) {
    it = it || {};
    return {
      id: String(it.id || ''),
      text: String(it.text || '').trim().slice(0, 100),
      done: !!it.done,
      q: [0, 1, 2, 3].indexOf(it.q) >= 0 ? it.q : 1,
      ts: +it.ts || 0
    };
  }
  function normList(l) {
    l = l || {};
    var items = (Array.isArray(l.items) ? l.items : []).map(normItem)
      .filter(function (r) { return r.id && r.text; });
    return {
      id: String(l.id || ''),
      name: String(l.name || '').trim().slice(0, 20) || '新清单',
      emoji: EMOJIS.indexOf(l.emoji) >= 0 ? l.emoji : '📋',
      items: items,
      createdAt: +l.createdAt || 0
    };
  }
  function normNote(n) {
    n = n || {};
    return {
      id: String(n.id || ''),
      text: String(n.text || '').slice(0, 500),
      color: COLORS.indexOf(n.color) >= 0 ? n.color : 'yellow',
      pinned: !!n.pinned,
      ts: +n.ts || 0
    };
  }

  /* ---------- 主体 ---------- */
  var store = {
    lists: [],
    notes: [],
    metaLists: emptyMeta(),
    metaNotes: emptyMeta(),
    onChange: null,
    onQuota: null,
    EMOJIS: EMOJIS,
    COLORS: COLORS,
    todayStr: todayStr,
    genVer: genVer,
    newId: newId
  };
  window.MT.store = store;

  function persistLists() {
    saveJSON(KEY_LISTS, store.lists);
    saveJSON(KEY_META_LISTS, store.metaLists);
  }
  function persistNotes() {
    saveJSON(KEY_NOTES, store.notes);
    saveJSON(KEY_META_NOTES, store.metaNotes);
  }

  // 远端数据落地（seq 分区协议 write）
  store.adoptLists = function (data, ts, ver) {
    store.lists = (Array.isArray(data) ? data : []).map(normList).filter(function (r) { return r.id; });
    store.metaLists = { ver: ver || genVer(), ts: ts || 0, dirty: false };
    persistLists();
    if (store.onChange) store.onChange();
  };
  store.adoptNotes = function (data, ts, ver) {
    store.notes = (Array.isArray(data) ? data : []).map(normNote).filter(function (r) { return r.id; });
    store.metaNotes = { ver: ver || genVer(), ts: ts || 0, dirty: false };
    persistNotes();
    if (store.onChange) store.onChange();
  };

  store.load = function () {
    var rawL = loadJSON(KEY_LISTS, []);
    store.lists = (Array.isArray(rawL) ? rawL : []).map(normList).filter(function (r) { return r.id; });
    var mL = loadJSON(KEY_META_LISTS, null);
    store.metaLists = (mL && typeof mL.ts === 'number') ? mL : emptyMeta();
    if (store.metaLists.dirty === undefined) store.metaLists.dirty = false;
    var rawN = loadJSON(KEY_NOTES, []);
    store.notes = (Array.isArray(rawN) ? rawN : []).map(normNote).filter(function (r) { return r.id; });
    var mN = loadJSON(KEY_META_NOTES, null);
    store.metaNotes = (mN && typeof mN.ts === 'number') ? mN : emptyMeta();
    if (store.metaNotes.dirty === undefined) store.metaNotes.dirty = false;
    // 存量数据补版本号：只生成本地版本号；有存量时标脏等待上传
    if (!store.metaLists.ver) {
      store.metaLists = { ver: genVer(), ts: Date.now(), dirty: store.lists.length > 0 };
      saveJSON(KEY_META_LISTS, store.metaLists);
    }
    if (!store.metaNotes.ver) {
      store.metaNotes = { ver: genVer(), ts: Date.now(), dirty: store.notes.length > 0 };
      saveJSON(KEY_META_NOTES, store.metaNotes);
    }
  };

  // 数据版本刷新 + 标脏（所有写操作都经此持久化并触发防抖推送）
  function bump(which) {
    var meta = { ver: genVer(), ts: Date.now(), dirty: true };
    if (which === 'lists') { store.metaLists = meta; persistLists(); }
    else { store.metaNotes = meta; persistNotes(); }
    if (window.XJSync) window.XJSync.markDirty(which === 'lists' ? SEC_LISTS : SEC_NOTES);
    if (store.onChange) store.onChange(); // 本地写操作即时刷新 UI
  }

  /* ---------- 冲突合并 ---------- */
  // 清单分区深合并：清单按 id 并集（本地字段优先）；同 id 清单条目按 id 并集（本地条目优先）
  function mergeLists(remote) {
    var R = (Array.isArray(remote) ? remote : []).map(normList).filter(function (r) { return r.id; });
    var out = store.lists.map(normList);
    var idx = {};
    out.forEach(function (l, i) { idx[l.id] = i; });
    R.forEach(function (rl) {
      var i = idx[rl.id];
      if (i === undefined) { idx[rl.id] = out.length; out.push(rl); return; }
      var ll = out[i];
      var items;
      if (window.XJSync) items = window.XJSync.unionById(ll.items, rl.items);
      else {
        var seen = {}, arr = ll.items.slice();
        ll.items.forEach(function (x) { seen[x.id] = 1; });
        rl.items.forEach(function (x) { if (!seen[x.id]) { arr.push(x); seen[x.id] = 1; } });
        items = arr;
      }
      out[i] = {
        id: ll.id, name: ll.name, emoji: ll.emoji,
        items: items,
        createdAt: ll.createdAt || rl.createdAt
      };
    });
    return out;
  }

  /* ---------- 清单 CRUD ---------- */
  store.list = function (id) {
    for (var i = 0; i < store.lists.length; i++) if (store.lists[i].id === id) return store.lists[i];
    return null;
  };
  store.listAdd = function (name, emoji) {
    var l = normList({ id: newId(), name: name, emoji: emoji, items: [], createdAt: Date.now() });
    store.lists.push(l);
    bump('lists');
    return l.id;
  };
  store.listUpdate = function (id, patch) {
    var l = store.list(id);
    if (!l) return;
    if (patch.name !== undefined) l.name = normList({ name: patch.name }).name;
    if (patch.emoji !== undefined && EMOJIS.indexOf(patch.emoji) >= 0) l.emoji = patch.emoji;
    bump('lists');
  };
  store.listRemove = function (id) {
    store.lists = store.lists.filter(function (l) { return l.id !== id; });
    bump('lists');
  };

  /* ---------- 条目 CRUD ---------- */
  store.itemAdd = function (listId, text, q) {
    var l = store.list(listId);
    if (!l) return;
    var t = String(text || '').trim().slice(0, 100);
    if (!t) return;
    l.items.push({ id: newId(), text: t, done: false, q: [0, 1, 2, 3].indexOf(q) >= 0 ? q : 1, ts: Date.now() });
    bump('lists');
  };
  store.itemToggle = function (listId, itemId) {
    var l = store.list(listId);
    if (!l) return;
    for (var i = 0; i < l.items.length; i++) {
      if (l.items[i].id === itemId) { l.items[i].done = !l.items[i].done; break; }
    }
    bump('lists');
  };
  store.itemUpdate = function (listId, itemId, text) {
    var l = store.list(listId);
    if (!l) return;
    var t = String(text || '').trim().slice(0, 100);
    if (!t) return;
    for (var i = 0; i < l.items.length; i++) {
      if (l.items[i].id === itemId) { l.items[i].text = t; break; }
    }
    bump('lists');
  };
  store.itemRemove = function (listId, itemId) {
    var l = store.list(listId);
    if (!l) return;
    l.items = l.items.filter(function (it) { return it.id !== itemId; });
    bump('lists');
  };
  // 移动条目到象限 q（0~3）
  store.itemSetQuadrant = function (listId, itemId, q) {
    if ([0, 1, 2, 3].indexOf(q) < 0) return;
    var l = store.list(listId);
    if (!l) return;
    for (var i = 0; i < l.items.length; i++) {
      if (l.items[i].id === itemId) { l.items[i].q = q; break; }
    }
    bump('lists');
  };
  // 四象限聚合：全部清单未完成条目按 q 分组，组内按 ts 倒序
  store.quadrantItems = function () {
    var out = { 0: [], 1: [], 2: [], 3: [] };
    store.lists.forEach(function (l) {
      l.items.forEach(function (it) {
        if (it.done) return;
        out[[0, 1, 2, 3].indexOf(it.q) >= 0 ? it.q : 1].push({ item: it, listName: l.name, listId: l.id });
      });
    });
    [0, 1, 2, 3].forEach(function (q) {
      out[q].sort(function (a, b) { return b.item.ts - a.item.ts; });
    });
    return out;
  };
  store.clearDone = function (listId) {
    var l = store.list(listId);
    if (!l) return;
    l.items = l.items.filter(function (it) { return !it.done; });
    bump('lists');
  };

  /* ---------- 便签 CRUD ---------- */
  store.note = function (id) {
    for (var i = 0; i < store.notes.length; i++) if (store.notes[i].id === id) return store.notes[i];
    return null;
  };
  store.noteAdd = function (text, color) {
    var n = normNote({ id: newId(), text: text, color: color, pinned: false, ts: Date.now() });
    if (!n.text) return null;
    store.notes.push(n);
    bump('notes');
    return n.id;
  };
  store.noteUpdate = function (id, patch) {
    var n = store.note(id);
    if (!n) return;
    if (patch.text !== undefined) n.text = String(patch.text).slice(0, 500);
    if (patch.color !== undefined && COLORS.indexOf(patch.color) >= 0) n.color = patch.color;
    if (patch.pinned !== undefined) n.pinned = !!patch.pinned;
    bump('notes');
  };
  store.noteRemove = function (id) {
    store.notes = store.notes.filter(function (n) { return n.id !== id; });
    bump('notes');
  };

  /* ---------- 统计 ---------- */
  store.stats = function () {
    var pending = 0, done = 0;
    store.lists.forEach(function (l) {
      l.items.forEach(function (it) { if (it.done) done++; else pending++; });
    });
    return { pending: pending, done: done, lists: store.lists.length, notes: store.notes.length };
  };

  /* ---------- 备份 ---------- */
  store.exportJSON = function () {
    return {
      app: 'mini-family',
      module: 'memo-todo',
      version: window.MT.version,
      exportedAt: new Date().toISOString(),
      lists: store.lists,
      notes: store.notes
    };
  };
  // 导入按 id 并集合并（同 id 本地优先），不覆盖现有数据
  store.importJSON = function (obj) {
    if (!obj || typeof obj !== 'object') return false;
    if (Array.isArray(obj.lists)) {
      store.lists = mergeLists(obj.lists.map(normList));
      bump('lists');
    }
    if (Array.isArray(obj.notes)) {
      var remote = obj.notes.map(normNote).filter(function (r) { return r.id; });
      store.notes = window.XJSync ? window.XJSync.unionById(store.notes, remote)
        : store.notes.concat(remote);
      bump('notes');
    }
    return true;
  };
  store.clearAll = function () {
    store.lists = [];
    store.notes = [];
    bump('lists');
    bump('notes');
  };

  /* ---------- 同步接入 ---------- */
  if (window.XJSync) {
    window.XJSync.register(SEC_LISTS, {
      read: function () { return { ver: store.metaLists.ver, ts: store.metaLists.ts, data: store.lists }; },
      write: function (data, ts, ver) { store.adoptLists(data, ts, ver); },
      isDirty: function () { return store.metaLists.dirty === true; },
      setDirty: function (v) {
        store.metaLists.dirty = !!v;
        saveJSON(KEY_META_LISTS, store.metaLists);
      },
      isEmpty: function (d) { return !Array.isArray(d) || d.length === 0; },
      merge: function (remote) { return mergeLists(remote); }
    });
    window.XJSync.register(SEC_NOTES, {
      read: function () { return { ver: store.metaNotes.ver, ts: store.metaNotes.ts, data: store.notes }; },
      write: function (data, ts, ver) { store.adoptNotes(data, ts, ver); },
      isDirty: function () { return store.metaNotes.dirty === true; },
      setDirty: function (v) {
        store.metaNotes.dirty = !!v;
        saveJSON(KEY_META_NOTES, store.metaNotes);
      },
      isEmpty: function (d) { return !Array.isArray(d) || d.length === 0; },
      merge: function (remote) { return window.XJSync.unionById(store.notes, remote); }
    });
  }

  store.load();
})();
