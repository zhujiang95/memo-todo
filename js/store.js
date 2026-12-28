/* ===== 备忘待办 memo-todo · 数据存储层 =====
 * localStorage 即时写兜底；宿主模式（window.XJ 存在，../../js/sync.js 提供 XJSync）
 * 按 seq 分区协议同步四分区：todo.lists（清单+条目）/ todo.notes（自由便签）/
 *   todo.meta（四象限标题）/ todo.roles（待办角色）。
 * 独立运行（直接打开模块页）为纯 localStorage，无服务器配置。
 * 数据模型：
 *   list = { id, name, emoji, items: [{ id, text, done, q, roleId, roleName, due, ts }], createdAt }
 *   item.q = 象限：0=重要且紧急 1=重要不紧急 2=紧急不重要 3=不紧急不重要（缺省/非法视为 1）
 *   item.roleId/roleName：角色 ID + 快照名称（角色删除/改名后旧条目仍显示快照名）
 *   item.due = 截止日 'YYYY-MM-DD'（'' = 未设置；清单/四象限行尾以 📅 徽标展示，过期红/当天橙）
 *   note = { id, text, color:'yellow'|'pink'|'blue'|'green'|'orange', pinned, ts }
 *   quadTitles = { q0:{name,up}, q1:{name,up}, q2:{name,up}, q3:{name,up} }（up=更新时间戳，空 name=默认标题）
 *   role = { id, name, color, on, sort, createdAt, updatedAt, del, delTs }（逻辑删除：del=1 保留同步墓碑）
 * 多端合并：两端各自新增清单/便签 → 按 id 并集都保留；同一清单两端各加条目 →
 *   清单级深合并（条目按 id 并集，本地条目优先）；并发删除可能被旧端"复活"（无墓碑，可接受）。
 *   todo.meta 按象限键合并（同键取 up 新者）；todo.roles 按 id 并集 + 逻辑删除胜出。
 * 备份导出：AndroidBridge.saveBackup(json, fileName)
 */
window.MT = window.MT || {};
window.MT.version = '1.2.0';

(function () {
  'use strict';

  var SEC_LISTS = 'todo.lists';
  var SEC_NOTES = 'todo.notes';
  var SEC_META = 'todo.meta';
  var SEC_ROLES = 'todo.roles';
  var KEY_LISTS = 'mt_lists_v1';
  var KEY_META_LISTS = 'mt_meta_lists_v1';
  var KEY_NOTES = 'mt_notes_v1';
  var KEY_META_NOTES = 'mt_meta_notes_v1';
  var KEY_QUAD = 'mt_quad_v1';
  var KEY_META_QUAD = 'mt_meta_quad_v1';
  var KEY_ROLES = 'mt_roles_v1';
  var KEY_META_ROLES = 'mt_meta_roles_v1';

  var EMOJIS = ['📋', '🛒', '🏠', '🎁', '💡', '✈️', '📚', '💼', '🍳', '🧾', '🎯', '🌱'];
  var COLORS = ['yellow', 'pink', 'blue', 'green', 'orange'];
  // 四象限默认标题（与 app.js QUADS 图标一一对应，改名后仍可恢复默认）
  var QUAD_TITLES = { q0: '重要且紧急', q1: '重要不紧急', q2: '紧急不重要', q3: '不紧急不重要' };
  var ROLE_COLORS = ['#4C8DFF', '#FF7A45', '#52C41A', '#9254DE', '#FAAD14', '#13C2C2', '#EB2F96'];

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
  function isDate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s); } // 截止日格式校验（YYYY-MM-DD）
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
      roleId: String(it.roleId || ''),
      roleName: String(it.roleName || '').slice(0, 10),
      due: isDate(it.due) ? it.due : '',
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
  // 四象限标题：只保留 q0~q3 四键，name 为空 = 默认标题；up 用于多端同键取新
  function normQuad(t) {
    t = t || {};
    var out = {};
    ['q0', 'q1', 'q2', 'q3'].forEach(function (k, i) {
      var v = t[k] || {};
      var name = String(v.name || '').trim().slice(0, 8);
      out[k] = { name: name === QUAD_TITLES[k] ? '' : name, up: +v.up || 0 };
    });
    return out;
  }
  function normRole(r) {
    r = r || {};
    return {
      id: String(r.id || ''),
      name: String(r.name || '').trim().slice(0, 10),
      color: ROLE_COLORS.indexOf(r.color) >= 0 ? r.color : ROLE_COLORS[0],
      on: r.on === 0 ? 0 : 1,
      sort: +r.sort || 0,
      createdAt: +r.createdAt || 0,
      updatedAt: +r.updatedAt || 0,
      del: r.del ? 1 : 0,
      delTs: +r.delTs || 0
    };
  }

  /* ---------- 主体 ---------- */
  var store = {
    lists: [],
    notes: [],
    quadTitles: null, // normQuad 结构；null = 从未自定义
    roles: [],
    metaLists: emptyMeta(),
    metaNotes: emptyMeta(),
    metaQuad: emptyMeta(),
    metaRoles: emptyMeta(),
    onChange: null,
    onQuota: null,
    EMOJIS: EMOJIS,
    COLORS: COLORS,
    ROLE_COLORS: ROLE_COLORS,
    QUAD_TITLES: QUAD_TITLES,
    todayStr: todayStr,
    genVer: genVer,
    newId: newId
  };
  window.MT.store = store;

  // 象限显示标题：自定义优先，空回默认
  store.quadTitle = function (q) {
    var t = store.quadTitles && store.quadTitles['q' + q];
    return (t && t.name) || QUAD_TITLES['q' + q];
  };
  // 设置象限自定义标题（'' / 默认名 = 恢复默认）
  store.quadTitleSet = function (q, name) {
    var k = 'q' + q;
    if (!(k in QUAD_TITLES)) return;
    var t = store.quadTitles || normQuad(null);
    var nm = String(name || '').trim().slice(0, 8);
    t[k] = { name: nm === QUAD_TITLES[k] ? '' : nm, up: Date.now() };
    store.quadTitles = t;
    bump('quad');
  };
  // 有效角色（未逻辑删除），按 sort 升序、创建时间升序
  store.rolesActive = function (includeOff) {
    var arr = store.roles.filter(function (r) { return !r.del && (includeOff || r.on); });
    arr.sort(function (a, b) { return (a.sort - b.sort) || (a.createdAt - b.createdAt); });
    return arr;
  };
  store.role = function (id) {
    for (var i = 0; i < store.roles.length; i++) if (store.roles[i].id === id) return store.roles[i];
    return null;
  };
  // 由 roleId 解析显示名：优先角色表现名；角色已删/缺失 → 条目上的快照名
  store.roleNameOf = function (roleId, snapName) {
    var r = roleId ? store.role(roleId) : null;
    if (r && !r.del) return r.name;
    return snapName || '';
  };

  function persistLists() {
    saveJSON(KEY_LISTS, store.lists);
    saveJSON(KEY_META_LISTS, store.metaLists);
  }
  function persistNotes() {
    saveJSON(KEY_NOTES, store.notes);
    saveJSON(KEY_META_NOTES, store.metaNotes);
  }
  function persistQuad() {
    saveJSON(KEY_QUAD, store.quadTitles);
    saveJSON(KEY_META_QUAD, store.metaQuad);
  }
  function persistRoles() {
    saveJSON(KEY_ROLES, store.roles);
    saveJSON(KEY_META_ROLES, store.metaRoles);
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
  store.adoptQuad = function (data, ts, ver) {
    store.quadTitles = normQuad(data);
    store.metaQuad = { ver: ver || genVer(), ts: ts || 0, dirty: false };
    persistQuad();
    if (store.onChange) store.onChange();
  };
  store.adoptRoles = function (data, ts, ver) {
    store.roles = (Array.isArray(data) ? data : []).map(normRole).filter(function (r) { return r.id; });
    store.metaRoles = { ver: ver || genVer(), ts: ts || 0, dirty: false };
    persistRoles();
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
    // 四象限标题：旧版本无此文件 → 全默认，视为空分区不抢占远端
    var rawQ = loadJSON(KEY_QUAD, null);
    store.quadTitles = rawQ ? normQuad(rawQ) : normQuad(null);
    var mQ = loadJSON(KEY_META_QUAD, null);
    store.metaQuad = (mQ && typeof mQ.ts === 'number') ? mQ : emptyMeta();
    if (store.metaQuad.dirty === undefined) store.metaQuad.dirty = false;
    // 角色
    var rawR = loadJSON(KEY_ROLES, []);
    store.roles = (Array.isArray(rawR) ? rawR : []).map(normRole).filter(function (r) { return r.id; });
    var mR = loadJSON(KEY_META_ROLES, null);
    store.metaRoles = (mR && typeof mR.ts === 'number') ? mR : emptyMeta();
    if (store.metaRoles.dirty === undefined) store.metaRoles.dirty = false;
    // 存量数据补版本号：只生成本地版本号；有存量时标脏等待上传
    if (!store.metaLists.ver) {
      store.metaLists = { ver: genVer(), ts: Date.now(), dirty: store.lists.length > 0 };
      saveJSON(KEY_META_LISTS, store.metaLists);
    }
    if (!store.metaNotes.ver) {
      store.metaNotes = { ver: genVer(), ts: Date.now(), dirty: store.notes.length > 0 };
      saveJSON(KEY_META_NOTES, store.metaNotes);
    }
    if (!store.metaQuad.ver) {
      var quadCustom = ['q0', 'q1', 'q2', 'q3'].some(function (k) { return store.quadTitles[k].name; });
      store.metaQuad = { ver: genVer(), ts: Date.now(), dirty: quadCustom };
      saveJSON(KEY_META_QUAD, store.metaQuad);
    }
    if (!store.metaRoles.ver) {
      store.metaRoles = { ver: genVer(), ts: Date.now(), dirty: store.roles.length > 0 };
      saveJSON(KEY_META_ROLES, store.metaRoles);
    }
    hydrateRoles();
  };

  // 老数据兼容：本端没有任何「启用中」角色时，从条目上的 roleId+roleName 快照推导初始角色
  // （跳过已存在（含停用/墓碑）与已推导的 id，防止把已删角色复活）；条目数据不变，仅补出可筛选、可管理的角色
  function hydrateRoles() {
    var hasOn = false;
    store.roles.forEach(function (r) { if (!r.del && r.on) hasOn = true; });
    if (hasOn) return false;
    var known = {};
    store.roles.forEach(function (r) { known[r.id] = 1; });
    var found = [], keys = {};
    store.lists.forEach(function (l) {
      l.items.forEach(function (it) {
        if (!it.roleId || keys[it.roleId] || known[it.roleId]) return;
        keys[it.roleId] = 1;
        found.push({ id: it.roleId, name: String(it.roleName || '').trim().slice(0, 10) || '角色' });
      });
    });
    if (!found.length) return false;
    found.forEach(function (o, i) {
      store.roles.push(normRole({
        id: o.id, name: o.name, color: ROLE_COLORS[i % ROLE_COLORS.length],
        on: 1, sort: i + 1, createdAt: Date.now(), updatedAt: Date.now()
      }));
    });
    bump('roles');
    return true;
  }

  // 数据版本刷新 + 标脏（所有写操作都经此持久化并触发防抖推送）
  function bump(which) {
    var meta = { ver: genVer(), ts: Date.now(), dirty: true };
    if (which === 'lists') { store.metaLists = meta; persistLists(); }
    else if (which === 'notes') { store.metaNotes = meta; persistNotes(); }
    else if (which === 'quad') { store.metaQuad = meta; persistQuad(); }
    else { store.metaRoles = meta; persistRoles(); }
    var sec = which === 'lists' ? SEC_LISTS : which === 'notes' ? SEC_NOTES
      : which === 'quad' ? SEC_META : SEC_ROLES;
    if (window.XJSync) window.XJSync.markDirty(sec);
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

  // 四象限标题合并：按象限键合并，同键取 up 新者；无 up 的旧端视为 0
  function mergeQuad(remote) {
    var R = normQuad(remote);
    var L = normQuad(store.quadTitles);
    var out = {};
    ['q0', 'q1', 'q2', 'q3'].forEach(function (k) {
      out[k] = ((R[k].up || 0) > (L[k].up || 0)) ? R[k] : L[k];
    });
    return out;
  }
  // 角色合并：按 id 并集（本地优先）；逻辑删除胜出——远端已删且删除晚于本地最后编辑 → 取删除态
  function mergeRoles(remote) {
    var R = (Array.isArray(remote) ? remote : []).map(normRole).filter(function (r) { return r.id; });
    var out = store.roles.map(normRole);
    var idx = {};
    out.forEach(function (r, i) { idx[r.id] = i; });
    R.forEach(function (rr) {
      var i = idx[rr.id];
      if (i === undefined) { idx[rr.id] = out.length; out.push(rr); return; }
      var lr = out[i];
      if (!lr.del && rr.del && (rr.delTs || 0) >= (lr.updatedAt || 0)) out[i] = rr; // 删除态优先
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
  // 由 roleId 解析快照（角色存在 → {roleId, roleName:现名}；否则未分配）
  function resolveRole(roleId) {
    var r = roleId ? store.role(roleId) : null;
    if (r && !r.del) return { roleId: r.id, roleName: r.name };
    return { roleId: '', roleName: '' };
  }
  // due：可选截止日 'YYYY-MM-DD'（不传/非法 = 未设置）
  store.itemAdd = function (listId, text, q, roleId, due) {
    var l = store.list(listId);
    if (!l) return;
    var t = String(text || '').trim().slice(0, 100);
    if (!t) return;
    var role = resolveRole(roleId);
    l.items.push({
      id: newId(), text: t, done: false,
      q: [0, 1, 2, 3].indexOf(q) >= 0 ? q : 1,
      roleId: role.roleId, roleName: role.roleName,
      due: isDate(due) ? due : '',
      ts: Date.now()
    });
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
  // 设置/清除条目角色（roleId 空 = 未分配；写入现名快照）
  store.itemSetRole = function (listId, itemId, roleId) {
    var l = store.list(listId);
    if (!l) return;
    var role = resolveRole(roleId);
    for (var i = 0; i < l.items.length; i++) {
      if (l.items[i].id === itemId) { l.items[i].roleId = role.roleId; l.items[i].roleName = role.roleName; break; }
    }
    bump('lists');
  };
  // 设置/清除条目截止日（due 空/非法 = 清除）
  store.itemSetDue = function (listId, itemId, due) {
    var l = store.list(listId);
    if (!l) return;
    var d = isDate(due) ? due : '';
    for (var i = 0; i < l.items.length; i++) {
      if (l.items[i].id === itemId) { l.items[i].due = d; break; }
    }
    bump('lists');
  };
  // 四象限聚合：全部清单条目按 q 分组，组内按 ts 倒序
  // roleFilter：'' 全部 / '__none__' 未分配 / 角色ID
  // doneOnly：true = 只聚合已完成条目（四象限「已完成」视图）；缺省 = 未完成
  store.quadrantItems = function (roleFilter, doneOnly) {
    var out = { 0: [], 1: [], 2: [], 3: [] };
    store.lists.forEach(function (l) {
      l.items.forEach(function (it) {
        if (!!it.done !== !!doneOnly) return;
        if (roleFilter === '__none__' && it.roleId) return;
        if (roleFilter && roleFilter !== '__none__' && it.roleId !== roleFilter) return;
        out[[0, 1, 2, 3].indexOf(it.q) >= 0 ? it.q : 1].push({ item: it, listName: l.name, listId: l.id });
      });
    });
    [0, 1, 2, 3].forEach(function (q) {
      out[q].sort(function (a, b) { return b.item.ts - a.item.ts; });
    });
    return out;
  };
  // 四象限按角色分区（「全部」视图用）：每象限返回 [{key,title,color,on,items}]，
  // 组顺序 = 有效角色（含停用，按 sort）→ 未分配 → 已删角色快照组（标题取最新快照名）；
  // 组间条目按 roleId 互斥，并集恰为 quadrantItems(roleFilter, doneOnly)[q]
  store.quadrantGroups = function (roleFilter, doneOnly) {
    var agg = store.quadrantItems(roleFilter, doneOnly);
    var out = {};
    [0, 1, 2, 3].forEach(function (q) {
      var arr = agg[q];
      var groups = [];
      store.rolesActive(true).forEach(function (r) {
        var items = arr.filter(function (x) { return x.item.roleId === r.id; });
        if (items.length) groups.push({ key: 'r:' + r.id, title: r.name, color: r.color, on: r.on, items: items });
      });
      var none = arr.filter(function (x) { return !x.item.roleId; });
      if (none.length) groups.push({ key: 'none', title: '未分配', color: '', on: 1, items: none });
      // 已删/缺失角色：roleId 无对应「未删除」角色（含同步来的墓碑）→ 按 roleId 聚为快照组（沿用条目 roleName 快照）
      var orphans = {};
      arr.forEach(function (x) {
        var rid = x.item.roleId;
        if (!rid) return;
        var rr = store.role(rid);
        if (rr && !rr.del) return; // 有效角色已由 rolesActive 组覆盖
        var g = orphans[rid];
        if (!g) {
          orphans[rid] = { key: 'd:' + rid, title: String(x.item.roleName || '').trim().slice(0, 10) || '原角色', color: '', on: 0, del: 1, items: [x], snapTs: x.item.ts };
        } else {
          g.items.push(x);
          if (x.item.ts > g.snapTs && x.item.roleName) { g.snapTs = x.item.ts; g.title = x.item.roleName; }
        }
      });
      Object.keys(orphans).forEach(function (k) { groups.push(orphans[k]); });
      out[q] = groups;
    });
    return out;
  };
  store.clearDone = function (listId) {
    var l = store.list(listId);
    if (!l) return;
    l.items = l.items.filter(function (it) { return !it.done; });
    bump('lists');
  };

  /* ---------- 角色 CRUD ---------- */
  store.roleAdd = function (name, color) {
    var maxSort = 0;
    store.roles.forEach(function (r) { if (!r.del && r.sort > maxSort) maxSort = r.sort; });
    var r = normRole({
      id: newId(), name: name, color: color,
      on: 1, sort: maxSort + 1, createdAt: Date.now(), updatedAt: Date.now()
    });
    if (!r.name) return null;
    store.roles.push(r);
    bump('roles');
    return r.id;
  };
  // 改名/换色/启停；改名时同步刷新所有引用条目的快照名（保持展示一致）
  store.roleUpdate = function (id, patch) {
    var r = store.role(id);
    if (!r || r.del) return;
    var renamed = false;
    if (patch.name !== undefined) {
      var nm = String(patch.name).trim().slice(0, 10);
      if (nm && nm !== r.name) { r.name = nm; renamed = true; }
    }
    if (patch.color !== undefined && ROLE_COLORS.indexOf(patch.color) >= 0) r.color = patch.color;
    if (patch.on !== undefined) r.on = patch.on ? 1 : 0;
    r.updatedAt = Date.now();
    if (renamed) {
      store.lists.forEach(function (l) {
        l.items.forEach(function (it) { if (it.roleId === id) it.roleName = r.name; });
      });
      bump('lists');
    }
    bump('roles');
  };
  // 删除角色：逻辑删除（del=1 墓碑随同步），条目保留 roleId+roleName 快照 → 显示"保留原角色名称"
  store.roleRemove = function (id) {
    var r = store.role(id);
    if (!r || r.del) return;
    r.del = 1;
    r.delTs = Date.now();
    r.on = 0;
    r.updatedAt = r.delTs;
    bump('roles');
  };
  // 排序：与相邻角色交换 sort（仅有效角色参与）
  store.roleMove = function (id, dir) {
    var arr = store.rolesActive(true);
    var i = -1;
    arr.forEach(function (r, k) { if (r.id === id) i = k; });
    if (i < 0) return;
    var j = i + (dir < 0 ? -1 : 1);
    if (j < 0 || j >= arr.length) return;
    var a = arr[i], b = arr[j];
    var tmp = a.sort; a.sort = b.sort; b.sort = tmp;
    a.updatedAt = b.updatedAt = Date.now();
    bump('roles');
  };
  // 统计某角色（或未分配）未完成条目数（用于筛选 chips 角标）
  store.pendingByRole = function (roleFilter) {
    var n = 0;
    store.lists.forEach(function (l) {
      l.items.forEach(function (it) {
        if (it.done) return;
        if (roleFilter === '__none__' && !it.roleId) n++;
        else if (roleFilter && roleFilter !== '__none__' && it.roleId === roleFilter) n++;
      });
    });
    return n;
  };
  // 角色条目批量迁移：把 fromId 角色下全部条目转挂到 toId（'' = 转为未分配）；
  // 迁移写入目标角色现名快照，供删除角色时「迁移到其他角色 / 转为未分配」使用
  store.roleTransfer = function (fromId, toId) {
    var to = toId ? resolveRole(toId) : { roleId: '', roleName: '' };
    var changed = false;
    store.lists.forEach(function (l) {
      l.items.forEach(function (it) {
        if (it.roleId === fromId) { it.roleId = to.roleId; it.roleName = to.roleName; changed = true; }
      });
    });
    if (changed) bump('lists');
    return changed;
  };
  // 角色下未删除条目数（删除角色前提示用）
  store.itemCountByRole = function (roleId) {
    var n = 0;
    store.lists.forEach(function (l) {
      l.items.forEach(function (it) { if (it.roleId === roleId) n++; });
    });
    return n;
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
      notes: store.notes,
      quadTitles: store.quadTitles,
      roles: store.roles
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
    if (obj.quadTitles && typeof obj.quadTitles === 'object') {
      store.quadTitles = mergeQuad(obj.quadTitles);
      bump('quad');
    }
    if (Array.isArray(obj.roles)) {
      store.roles = mergeRoles(obj.roles);
      bump('roles');
    }
    return true;
  };
  store.clearAll = function () {
    store.lists = [];
    store.notes = [];
    store.quadTitles = normQuad(null);
    store.roles = [];
    bump('lists');
    bump('notes');
    bump('quad');
    bump('roles');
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
    window.XJSync.register(SEC_META, {
      read: function () { return { ver: store.metaQuad.ver, ts: store.metaQuad.ts, data: store.quadTitles }; },
      write: function (data, ts, ver) { store.adoptQuad(data, ts, ver); },
      isDirty: function () { return store.metaQuad.dirty === true; },
      setDirty: function (v) {
        store.metaQuad.dirty = !!v;
        saveJSON(KEY_META_QUAD, store.metaQuad);
      },
      // 全默认/空 = 空分区（不把默认标题推到远端覆盖其他端的自定义）
      isEmpty: function (d) {
        var t = normQuad(d);
        return !t.q0.name && !t.q1.name && !t.q2.name && !t.q3.name;
      },
      merge: function (remote) { return mergeQuad(remote); }
    });
    window.XJSync.register(SEC_ROLES, {
      read: function () { return { ver: store.metaRoles.ver, ts: store.metaRoles.ts, data: store.roles }; },
      write: function (data, ts, ver) { store.adoptRoles(data, ts, ver); },
      isDirty: function () { return store.metaRoles.dirty === true; },
      setDirty: function (v) {
        store.metaRoles.dirty = !!v;
        saveJSON(KEY_META_ROLES, store.metaRoles);
      },
      isEmpty: function (d) { return !Array.isArray(d) || d.length === 0; },
      merge: function (remote) { return mergeRoles(remote); }
    });
  }

  store.load();
})();
