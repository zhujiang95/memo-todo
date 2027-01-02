/* ===== 备忘待办 memo-todo · 数据存储层 =====
 * localStorage 即时写兜底；宿主模式（window.XJ 存在，../../js/sync.js 提供 XJSync）
 * 按 seq 分区协议同步三分区：todo.lists（清单+条目）/ todo.notes（自由便签）/
 *   todo.meta（四象限标题）。
 * 角色：2026-12-28 起升级为宿主全局角色（../../js/roles.js 提供 XJRoles，sys.roles 分区），
 *   本模块只引用不存储/不管理；todo.roles 私有分区退役，旧数据由 roles.js 迁移并入全局。
 * 独立运行（直接打开模块页）为纯 localStorage，无服务器配置。
 * 数据模型：
 *   list = { id, name, emoji, items: [{ id, text, done, q, roleId, roleName, due, tmode, st, et, rep, ts }], createdAt }
 *   item.q = 象限：0=重要且紧急 1=重要不紧急 2=紧急不重要 3=不紧急不重要（缺省/非法视为 1）
 *   item.roleId/roleName：角色 ID（全局角色）+ 快照名称（角色删除/改名后旧条目仍显示快照名；
 *     角色仍存在时快照随全局改名自动刷新）
 *   item.due = 截止日 'YYYY-MM-DD'（'' = 未设置；清单/四象限行尾以 📅 徽标展示，过期红/当天橙）
 *   item.tmode = 时间类型 'point' 时间点 | 'range' 时间段 | 'allday' 全天（'' = 无时间；
 *     2026-12-28 四象限小组件增量字段，历史数据缺省归一化，旧端同步会抹掉新字段属预期）
 *   item.st/et = 开始/结束时间 'HH:mm'（仅 tmode 非空时有意义；allday 强制空）
 *   item.rep = 重复规则：'' 不重复 | 'daily' 每天 | 'weekly' 每周 | 'monthly' 每月 |
 *     'yearly' 每年 | {unit:'day'|'week'|'month'|'year', n:1..30, wk:[0..6]} 自定义
 *     （wk=每周几 0=周日；自定义「每周几」按每周选中日推进，忽略 n 间隔）
 *   note = { id, text, color:'yellow'|'pink'|'blue'|'green'|'orange', pinned, ts }
 *   quadTitles = { q0:{name,up,color,sort,on}, ... }（up=更新时间戳，空 name=默认标题；
 *     color=标题色 '#RRGGBB'（''=主题默认四色）、sort=渲染顺序 0..3、on=1 启用 0 停用）
 * 多端合并：两端各自新增清单/便签 → 按 id 并集都保留；同一清单两端各加条目 →
 *   清单级深合并（条目按 id 并集，本地条目优先）；并发删除可能被旧端"复活"（无墓碑，可接受）。
 *   todo.meta 按象限键合并（同键取 up 新者）。
 * 备份导出：AndroidBridge.saveBackup(json, fileName)
 */
window.MT = window.MT || {};
window.MT.version = '1.8.0';

(function () {
  'use strict';

  var SEC_LISTS = 'todo.lists';
  var SEC_NOTES = 'todo.notes';
  var SEC_META = 'todo.meta';
  var KEY_LISTS = 'mt_lists_v1';
  var KEY_META_LISTS = 'mt_meta_lists_v1';
  var KEY_NOTES = 'mt_notes_v1';
  var KEY_META_NOTES = 'mt_meta_notes_v1';
  var KEY_QUAD = 'mt_quad_v1';
  var KEY_META_QUAD = 'mt_meta_quad_v1';

  var EMOJIS = ['📋', '🛒', '🏠', '🎁', '💡', '✈️', '📚', '💼', '🍳', '🧾', '🎯', '🌱'];
  var COLORS = ['yellow', 'pink', 'blue', 'green', 'orange'];
  // 提醒提前量（分钟，0=准时）：与 UI chips 一一对应，normRemind 白名单
  var REMIND_LEADS = [0, 5, 15, 30, 60, 120];
  MT.REMIND_LEADS = REMIND_LEADS;
  // 四象限默认标题（与 app.js QUADS 图标一一对应，改名后仍可恢复默认）
  var QUAD_TITLES = { q0: '重要且紧急', q1: '重要不紧急', q2: '紧急不重要', q3: '不紧急不重要' };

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
  function isTime(s) { return /^([01]\d|2[0-3]):[0-5]\d$/.test(s); } // 时间 HH:mm 校验
  // 重复规则归一化：合法字符串/对象原样收，非法一律 ''（不重复）
  function normRep(rep) {
    if (rep === 'daily' || rep === 'weekly' || rep === 'monthly' || rep === 'yearly') return rep;
    if (rep && typeof rep === 'object') {
      var unit = ['day', 'week', 'month', 'year'].indexOf(rep.unit) >= 0 ? rep.unit : '';
      if (!unit) return '';
      var out = { unit: unit, n: Math.min(30, Math.max(1, parseInt(rep.n, 10) || 1)) };
      if (unit === 'week' && Array.isArray(rep.wk)) {
        var wk = rep.wk.map(function (x) { return +x; })
          .filter(function (x) { return x >= 0 && x <= 6; })
          .filter(function (x, i, a) { return a.indexOf(x) === i; })
          .sort(function (a, b) { return a - b; });
        if (wk.length) out.wk = wk;
      }
      return out;
    }
    return '';
  }
  function todayStr() {
    var n = new Date();
    return n.getFullYear() + '-' + pad2(n.getMonth() + 1) + '-' + pad2(n.getDate());
  }

  /* ---------- 规范化 ---------- */
  // 提醒提前量（分钟）：0=准时；最多 3 项、去重、升序；非法/空 = 不提醒
  function normRemind(r) {
    var out = [];
    (Array.isArray(r) ? r : []).forEach(function (v) {
      v = +v;
      if (REMIND_LEADS.indexOf(v) >= 0 && out.indexOf(v) < 0) out.push(v);
    });
    out.sort(function (a, b) { return a - b; });
    return out.slice(0, 3);
  }
  // done 严格归一（2026-12-31）：仅 true/1/'1'/'true' 视为已完成；缺省/null/''/0/'0'/'false'/
  //   无法识别的旧枚举值一律未完成（宽泛真值判断会把字符串 "false" 误判成已完成）
  function normDone(v) {
    return v === true || v === 1 || v === '1' || v === 'true';
  }
  function normItem(it) {
    it = it || {};
    var tmode = ['point', 'range', 'allday'].indexOf(it.tmode) >= 0 ? it.tmode : '';
    var st = isTime(it.st) ? it.st : '';
    var et = isTime(it.et) ? it.et : '';
    if (!tmode && (st || et)) tmode = et ? 'range' : 'point'; // 历史兼容：只有时间没类型 → 按类型推导
    if (tmode === 'allday') { st = ''; et = ''; }
    if (tmode === 'point') et = '';
    if (tmode === 'range' && st && !et) et = st; // 有始无终 → 视为同刻（0 分钟段）
    return {
      id: String(it.id || ''),
      text: String(it.text || '').trim().slice(0, 100),
      done: normDone(it.done),
      q: [0, 1, 2, 3].indexOf(it.q) >= 0 ? it.q : 1,
      roleId: String(it.roleId || ''),
      roleName: String(it.roleName || '').slice(0, 10),
      due: isDate(it.due) ? it.due : '',
      tmode: tmode,
      st: tmode ? st : '',
      et: tmode === 'range' ? et : '',
      rep: normRep(it.rep),
      remind: normRemind(it.remind),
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
  // 四象限标题/外观：只保留 q0~q3 四键；name 空 = 默认标题；color/sort/on 缺省回内置值；
  // up 用于多端同键取新（外观与标题一起按 up 整体取胜，不做字段级合并）
  function normQuad(t) {
    t = t || {};
    var out = {};
    ['q0', 'q1', 'q2', 'q3'].forEach(function (k, i) {
      var v = t[k] || {};
      var name = String(v.name || '').trim().slice(0, 8);
      out[k] = {
        name: name === QUAD_TITLES[k] ? '' : name,
        up: +v.up || 0,
        color: /^#[0-9a-fA-F]{6}$/.test(v.color) ? v.color : '',
        sort: [0, 1, 2, 3].indexOf(v.sort) >= 0 ? v.sort : i,
        on: v.on === 0 ? 0 : 1
      };
    });
    return out;
  }
  /* ---------- 主体 ---------- */
  var store = {
    lists: [],
    notes: [],
    quadTitles: null, // normQuad 结构；null = 从未自定义
    metaLists: emptyMeta(),
    metaNotes: emptyMeta(),
    metaQuad: emptyMeta(),
    onChange: null,
    onQuota: null,
    EMOJIS: EMOJIS,
    COLORS: COLORS,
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
    t[k] = Object.assign({}, t[k], { name: nm === QUAD_TITLES[k] ? '' : nm, up: Date.now() });
    store.quadTitles = t;
    bump('quad');
  };
  // 设置象限外观（颜色/顺序/启停）：patch = {color, sort, on}，与标题共用 up 取新合并
  store.quadMetaSet = function (q, patch) {
    var k = 'q' + q;
    if (!(k in QUAD_TITLES) || !patch || typeof patch !== 'object') return;
    var t = store.quadTitles || normQuad(null);
    t[k] = normQuad((function () { var o = {}; o[k] = Object.assign({}, t[k], patch); return o; })())[k];
    t[k].up = Date.now();
    store.quadTitles = t;
    bump('quad');
  };
  // 象限渲染顺序：按 sort 升序（同序按 q），页面/小组件共用
  store.quadOrder = function () {
    var t = store.quadTitles || normQuad(null);
    return [0, 1, 2, 3].sort(function (a, b) {
      return (t['q' + a].sort - t['q' + b].sort) || (a - b);
    });
  };
  // 有效角色（未逻辑删除），按 sort 升序、创建时间升序（数据源 = 全局角色 XJRoles）
  store.rolesActive = function (includeOff) {
    return window.XJRoles.list(includeOff !== false);
  };
  store.role = function (id) {
    return window.XJRoles.byId(id);
  };
  // 由 roleId 解析显示名：优先角色表现名；角色已删/缺失 → 条目上的快照名
  store.roleNameOf = function (roleId, snapName) {
    var r = roleId ? window.XJRoles.byId(roleId) : null;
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

  // 远端数据落地（seq 分区协议 write）
  store.adoptLists = function (data, ts, ver) {
    store.lists = (Array.isArray(data) ? data : []).map(normList).filter(function (r) { return r.id; });
    store.metaLists = { ver: ver || genVer(), ts: ts || 0, dirty: false };
    persistLists();
    rebindOrphanRoles(); // 远端条目可能引用本机已重建/重映射的角色 id，按快照名回绑
    scheduleReminders(); // 远端改动（完成/删除/改时间）后重排提醒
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
    hydrateRoles();
    rebindOrphanRoles();
    scheduleReminders(); // 启动即校准（升级后首启 / 长期未启动漏排的补排）
  };

  // 从 localStorage 重新装载（2026-12-31）：桌面快捷新增弹窗（quad-add.html）与本页
  // 同进程不同 WebView——弹窗写入的 localStorage 本页内存态（store.lists/metaLists）看不到，
  // 切回 APP 时不 reload 会一直展示旧数据（表现为新条目「消失」）。
  // 回前台/聚焦时调用；再走一遍 load() 的归一化与迁移，幂等无害。
  store.reload = function () { store.load(); if (store.onChange) store.onChange(); };

  // 老数据兼容：条目快照挂着 roleId 但全局角色没有它（迁移前旧端数据）→ 按快照名补片进全局
  // （跳过已存在（含停用/墓碑）与已推导的 id，防止把已删角色复活）；条目数据不变
  function hydrateRoles() {
    var known = {};
    store.lists.forEach(function (l) {
      l.items.forEach(function (it) {
        var rid = String(it.roleId || '');
        if (!rid || known[rid]) return;
        known[rid] = 1;
        var r = window.XJRoles.byId(rid);
        if (r || window.XJRoles.byName(String(it.roleName || '').trim())) return;
        window.XJRoles.add(String(it.roleName || '').trim().slice(0, 20) || '角色');
      });
    });
  }

  // 角色回绑（2026-12-29 需求一）：角色同步用墓碑重映射 id，删除后重建的同名角色拿到新 id，
  // 旧条目引用旧 id 成为孤儿——「全部」视图按快照名分组仍可见，但角色筛选 chip 用新 id
  // 匹配不到，表现为「老公归属下看不到数据」。启动/收养时按快照名精确匹配在世角色 →
  // 回绑 roleId/roleName（同名单一匹配才回绑，不改条目其他字段）。
  function rebindOrphanRoles() {
    var changed = false;
    store.lists.forEach(function (l) {
      l.items.forEach(function (it) {
        var rid = String(it.roleId || '');
        if (!rid) return;
        var r = window.XJRoles.byId(rid);
        if (r && !r.del) return; // 在世角色，无需回绑
        var nm = String(it.roleName || '').trim();
        if (!nm) return;
        var m = window.XJRoles.byName(nm);
        if (!m || m.del || m.id === rid) return;
        it.roleId = m.id;
        it.roleName = m.name;
        changed = true;
      });
    });
    if (changed) bump('lists');
  }

  // 数据版本刷新 + 标脏（所有写操作都经此持久化并触发防抖推送）
  // 桌面组件联动：任何写操作后防抖 800ms 重建 widget_data.json 并刷新桌面实例（网页端无 bridge 自动空转）
  var _wpT = null;
  function scheduleWidgetPush() {
    if (!(window.XJWidget && XJWidget.push)) return;
    if (_wpT) clearTimeout(_wpT);
    _wpT = setTimeout(function () { _wpT = null; try { XJWidget.push(); } catch (e) { /* 忽略 */ } }, 800);
  }
  function bump(which) {
    var meta = { ver: genVer(), ts: Date.now(), dirty: true };
    if (which === 'lists') { store.metaLists = meta; persistLists(); scheduleReminders(); }
    else if (which === 'notes') { store.metaNotes = meta; persistNotes(); }
    else { store.metaQuad = meta; persistQuad(); }
    var sec = which === 'lists' ? SEC_LISTS : which === 'notes' ? SEC_NOTES : SEC_META;
    if (window.XJSync) window.XJSync.markDirty(sec);
    scheduleWidgetPush(); // 数据变更 → 桌面四象限/待办组件即时刷新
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
  // 由 roleId 解析快照（全局角色存在 → {roleId, roleName:现名}；否则未分配）
  function resolveRole(roleId) {
    var r = roleId ? window.XJRoles.byId(roleId) : null;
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
      tmode: '', st: '', et: '', rep: '', remind: [],
      ts: Date.now()
    });
    bump('lists');
  };
  // 设置条目时间（四象限小组件 2026-12-28）：time = {due, tmode, st, et, rep}
  // time 为 null / tmode 空 → 清空全部时间字段；字段逐一校验，非法落默认
  store.itemSetTime = function (listId, itemId, time) {
    var l = store.list(listId);
    if (!l) return;
    time = (time && typeof time === 'object') ? time : {};
    for (var i = 0; i < l.items.length; i++) {
      if (l.items[i].id === itemId) {
        var it = l.items[i];
        it.due = isDate(time.due) ? time.due : '';
        it.tmode = ['point', 'range', 'allday'].indexOf(time.tmode) >= 0 ? time.tmode : '';
        it.st = isTime(time.st) ? time.st : '';
        it.et = isTime(time.et) ? time.et : '';
        if (!it.tmode && (it.st || it.et)) it.tmode = it.et ? 'range' : 'point';
        if (it.tmode === 'allday') { it.st = ''; it.et = ''; }
        if (it.tmode === 'point') it.et = '';
        if (it.tmode === 'range' && it.st && !it.et) it.et = it.st; // 有始无终 → 同刻
        if (it.tmode === 'range' && !it.st) it.tmode = ''; // 时间段必须有开始时间
        it.rep = normRep(time.rep);
        it.remind = normRemind(time.remind); // 提醒（分钟提前量数组，最多 3 项）
        break;
      }
    }
    bump('lists');
  };
  // 重复规则的下一次执行日（'YYYY-MM-DD'；无法计算返回 ''）
  // base：due 为空用今天；月末/闰年钳制（1/31→2/28、2/29→平年 2/28）
  store.nextOccur = function (due, rep, base) {
    rep = normRep(rep);
    if (!rep) return '';
    var b = isDate(base) && base ? base : (isDate(due) && due ? due : todayStr());
    var p = b.split('-');
    var y = +p[0], m = +p[1], d = +p[2];
    var unit = rep.unit || rep, n = (rep.unit ? rep.n : 1) || 1;
    if (rep === 'daily' || unit === 'day') return addDays(b, n);
    if (rep === 'weekly' || unit === 'week') {
      if (rep === 'weekly' || !Array.isArray(rep.wk)) return addDays(b, 7 * n);
      // 自定义每周几：从 base 次日起找第一个命中选中星期几的日期（按周重复，忽略 n 间隔）
      for (var i = 1; i <= 7; i++) {
        var nd = addDays(b, i);
        var p2 = nd.split('-');
        if (rep.wk.indexOf(new Date(+p2[0], +p2[1] - 1, +p2[2]).getDay()) >= 0) return nd;
      }
      return '';
    }
    if (rep === 'monthly' || unit === 'month') return advanceMonth(y, m, d, n);
    if (rep === 'yearly' || unit === 'year') return advanceMonth(y, m, d, 12 * n);
    return '';
    function addDays(s, days) {
      var pp = s.split('-');
      var dt = new Date(+pp[0], +pp[1] - 1, +pp[2] + days);
      return dt.getFullYear() + '-' + pad2(dt.getMonth() + 1) + '-' + pad2(dt.getDate());
    }
    // 月份推进 + 月末钳制（y m d 均 1 基；months 可为 12*n 表达按年）
    function advanceMonth(y, m, d, months) {
      var total = y * 12 + (m - 1) + months;
      var ny = Math.floor(total / 12), nm = total % 12 + 1;
      var dim = new Date(ny, nm, 0).getDate();
      var nd = Math.min(d, dim);
      return ny + '-' + pad2(nm) + '-' + pad2(nd);
    }
  };
  /* 重复项「本周期应到期日」（v1.8.0 过期判定周期规则，'YYYY-MM-DD'；无 rep 返回 due）：
   *  - 每天 / 每 n 天：今天（n>1 沿 due 推进到最后一个 ≤ 今天的发生日）
   *  - 每周（含自定义每周几 wk[]）：本周（周一起）内该星期几；多个时取「≤ 今天的最近一个」，
   *    本周选中日全在今天之后 → 取本周最早选中日（未到 → 不算过期）
   *  - 每月：本月内 due 的日（月末钳制，31 号遇 2 月按 28/29）→ 当月该日已过即过期，次月 1 日自动复位
   *  - 每年：本年 due 的月日（2/29 平年钳制 2/28）
   *  - 自定义间隔 n>1（每 n 周/月/年）：沿 due 推进到最后一个 ≤ 今天的发生日
   * 与 mini-family/js/widget-data.js overdueOf、Java XjtWidgetUtil.ovOf 三端同口径（改判定三处同步）。
   * 纯函数、不落库：旧数据天然兼容，多端同步零成本。 */
  store.cycDue = function (it, today) {
    var rep = normRep(it && it.rep);
    var due = isDate(it && it.due) ? it.due : '';
    if (!rep) return due;
    today = isDate(today) && today ? today : todayStr();
    var base = due || today; // 无 due 以今天为锚（与提醒锚点一致）
    var unit = rep.unit || rep;
    // 字符串规则 daily/weekly/monthly/yearly → 统一成单位，后面只按单位分支
    if (unit === 'daily') unit = 'day';
    else if (unit === 'weekly') unit = 'week';
    else if (unit === 'monthly') unit = 'month';
    else if (unit === 'yearly') unit = 'year';
    var n = (rep.unit ? rep.n : 1) || 1;
    var bm = +base.slice(5, 7), bd = +base.slice(8, 10);
    var ty = +today.slice(0, 4), tm = +today.slice(5, 7);
    function dim(y, m) { return new Date(y, m, 0).getDate(); }
    function mk(y, m, d) { return y + '-' + pad2(m) + '-' + pad2(Math.min(d, dim(y, m))); }
    function wdOf(s) { return new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)).getDay(); }
    function shiftDays(s, days) {
      var dt = new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10) + days);
      return dt.getFullYear() + '-' + pad2(dt.getMonth() + 1) + '-' + pad2(dt.getDate());
    }
    // 自定义间隔：沿规则推进到最后一个 ≤ today 的发生日（guard 防脏数据死循环）
    function lastOcc() {
      var cur = base, next = '', guard = 0;
      while (guard++ < 800) {
        next = store.nextOccur(base, { unit: unit, n: n }, cur);
        if (!next || next > today) break;
        cur = next;
      }
      return cur;
    }
    if (unit === 'day') return n === 1 ? today : lastOcc();
    if (unit === 'week') {
      var isCustomWk = Array.isArray(rep.wk) && rep.wk.length > 0;
      if (!isCustomWk && n > 1) return lastOcc(); // 每 n 周：按间隔推进
      var wks = isCustomWk ? rep.wk : [wdOf(base)];
      var mon = shiftDays(today, -((wdOf(today) + 6) % 7)); // 本周一
      var pick = '', first = '';
      for (var i = 0; i < 7; i++) {
        var d0 = shiftDays(mon, i);
        if (wks.indexOf(wdOf(d0)) < 0) continue;
        if (!first) first = d0;
        if (d0 <= today) pick = d0; // 升序遍历 → 得到「≤ 今天的最近一个」
      }
      return pick || first || mon;
    }
    if (unit === 'month') return n === 1 ? mk(ty, tm, bd) : lastOcc();
    if (unit === 'year') return n === 1 ? mk(ty, bm, bd) : lastOcc();
    return due;
  };
  store.itemToggle = function (listId, itemId) {
    var l = store.list(listId);
    if (!l) return;
    for (var i = 0; i < l.items.length; i++) {
      if (l.items[i].id !== itemId) continue;
      var it = l.items[i];
      // 重复事项完成 → 保留原条目（已完成记录），按规则生成下一次（新 id，未完成）
      if (!it.done && it.rep) {
        var today = todayStr();
        var base = (it.due && it.due < today) ? today : it.due; // 逾期未勾：从今天起算，保证下一次在未来
        var next = store.nextOccur(it.due, it.rep, base);
        if (next) {
          l.items.push({
            id: newId(), text: it.text, done: false, q: it.q,
            roleId: it.roleId, roleName: it.roleName,
            due: next, tmode: it.tmode, st: it.st, et: it.et, rep: it.rep,
            remind: normRemind(it.remind), // 2026-12-31 修复：下一次条目继承提醒设置（此前丢失导致重复任务只提醒一次）
            ts: Date.now()
          });
        }
      }
      it.done = !it.done;
      break;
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
  // 四象限聚合：全部清单条目按 q 分组
  // roleFilter：'' 全部 / '__none__' 未分配 / 角色ID
  // doneOnly：true = 只聚合已完成条目（四象限「已完成」视图）；缺省 = 未完成
  // 排序（2026-12-29 需求二：设置时间的靠前）：有时间信息（due/tmode/重复）的在前按
  //   生效时间升序——有 due 用 due+开始时间；无 due 有重复用下一次执行日；仅时间点用今天
  //   兜底；完全无时间沉底按 ts 倒序（原规则）。已完成视图保持 ts 倒序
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
      out[q].sort(function (a, b) {
        if (!doneOnly) {
          var ka = timeKey(a.item), kb = timeKey(b.item);
          if (ka !== kb) return ka - kb;
        }
        return b.item.ts - a.item.ts;
      });
    });
    return out;
  };
  // 排序键：条目的「生效时间」时间戳；完全无时间信息 = Infinity（沉底）
  // 有 due → due+st（无具体时间视为当天最后 23:59）；无 due 有重复 → 下一次执行日+st；
  // 无 due 仅时间/全天 → 今天兜底。与 widget-data.js dueSortVal 同口径（改动两处同步）
  function timeKey(it) {
    var day = it.due;
    if (!isDate(day) && it.rep) day = store.nextOccur('', it.rep, todayStr());
    if (!isDate(day) && (it.tmode || isTime(it.st))) day = todayStr();
    if (!isDate(day)) return Infinity;
    var t = isTime(it.st) ? it.st : '23:59';
    var d = new Date(day.replace(/-/g, '/') + ' ' + t);
    return isNaN(d.getTime()) ? Infinity : d.getTime();
  }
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

  /* ---------- 角色（全局角色体系，2026-12-28 起） ---------- */
  // 角色数据源 = XJRoles（首页设置管理）；模块页不再提供增删改入口，
  // 改名/停用联动条目快照见尾部 syncSnapshots（订阅 XJRoles 变更自动刷新）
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
  // 角色下未删除条目数（首页设置删除角色前的引用提示用）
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
      roles: window.XJRoles.list(true) // 快照意义：全局角色当前态（导入走 XJRoles.merge）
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
      window.XJRoles.merge(obj.roles); // 全局角色导入（id 并集 + 删除胜出，同名跳过）
      syncSnapshots();
    }
    return true;
  };
  store.clearAll = function () {
    store.lists = [];
    store.notes = [];
    store.quadTitles = normQuad(null);
    bump('lists');
    bump('notes');
    bump('quad');
    // 全局角色不随「清空待办」删除（全家共享数据，见 roles.js）
  };

  /* ---------- 时间行文案（四象限页/小组件共用；widget-data.js 宿主页有同源实现，改文案两处同步） ---------- */
  var REP_TXT = { daily: '每天', weekly: '每周', monthly: '每月', yearly: '每年' };
  var UNIT_TXT = { day: '天', week: '周', month: '月', year: '年' };
  var WEEK_TXT = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  // 重复规则中文：'每天'…'每年' / 自定义「每2周(周一三)」/ 无规则 ''
  MT.repText = function (rep) {
    rep = normRep(rep);
    if (!rep) return '';
    if (typeof rep === 'string') return REP_TXT[rep];
    var s = '每' + (rep.n > 1 ? rep.n : '') + UNIT_TXT[rep.unit];
    if (Array.isArray(rep.wk) && rep.wk.length) {
      s += '(' + rep.wk.map(function (w) { return WEEK_TXT[w]; }).join('') + ')';
    }
    return s;
  };
  // 重复规则 + 锚定日文案（2026-12-29 需求三，飞牛端样式）：每周二 / 每月28日 / 每年12月28日；
  //   自定义/无 due 退回 MT.repText 裸文案（改文案与 mini-family/js/widget-data.js 同源同步）
  MT.repAnchorText = function (rep, due) {
    rep = normRep(rep);
    if (!rep) return '';
    if (rep === 'weekly' && isDate(due)) {
      return '每周' + WEEK_TXT[new Date(due.replace(/-/g, '/')).getDay()].slice(1);
    }
    if (rep === 'monthly' && isDate(due)) return '每月' + parseInt(due.slice(8, 10), 10) + '日';
    if (rep === 'yearly' && isDate(due)) {
      return '每年' + parseInt(due.slice(5, 7), 10) + '月' + parseInt(due.slice(8, 10), 10) + '日';
    }
    return MT.repText(rep);
  };
  // 时间行：「每天 09:49-10:00」/「每月28日 10:30」/「2027/01/25 周一 22:00」/「今天 全天」；
  //   有重复规则只显示规则+时间（不再重复展示具体日期），无规则保留日期展示。
  //   完全无时间信息返回 ''（不显示时间行）。today 缺省取本机今天。
  MT.fmtTimeLine = function (it, today) {
    it = it || {};
    today = isDate(today) && today ? today : todayStr();
    var rep = normRep(it.rep);
    var tmode = it.tmode || '';
    var st = isTime(it.st) ? it.st : '';
    var et = isTime(it.et) ? it.et : '';
    var due = isDate(it.due) ? it.due : '';
    if (!tmode && !rep && !due) return '';
    var parts = [];
    if (rep) parts.push(MT.repAnchorText(rep, due));
    else if (due) {
      var wd = WEEK_TXT[new Date(due.replace(/-/g, '/')).getDay()];
      if (due === today) parts.push('今天');
      else if (due.slice(0, 4) === today.slice(0, 4)) {
        parts.push(+due.slice(5, 7) + '/' + +due.slice(8, 10) + ' ' + wd);
      } else parts.push(due.replace(/-/g, '/') + ' ' + wd); // 跨年带完整年份
    }
    if (tmode === 'allday') parts.push('全天');
    else if (tmode === 'range') parts.push(st + '-' + et);
    else if (tmode === 'point') parts.push(st);
    return parts.join(' ');
  };

  /* ---------- 提醒（2026-12-29 新增）：事项到点系统通知 ----------
   * item.remind = 提前量分钟数组（0=准时，5/15/30/60/120），最多 3 项，空 = 不提醒。
   * 到点时刻：due+st 自然时刻；仅 due 无 st（全天/旧数据）按 09:00；重复无 due 用下次
   * 发生日（完成后自动按新周期重排）。APP 内经 AndroidBridge.setReminders 全量下发
   * （原生 AlarmManager 替换式排程，开机/时间校准由 BootReceiver 重排，APP 无需在场）；
   * 网页端（NAS/浏览器）无原生桥时由 app.js 轮询 toast + 浏览器 Notification 兜底。
   */
  MT.remindLabel = function (lead) {
    if (lead === 0) return '准时提醒';
    return lead % 60 === 0 ? '提前' + (lead / 60) + '小时' : '提前' + lead + '分钟';
  };
  /* 提醒状态（v1.8.0 周期规则；v1.7.1 统一口径）：
   * 纯时间推导，不落任何持久化「已过期」字段——多端同步零成本、旧数据天然兼容。
   * 判定标准：未完成 + 当前时间已超过提醒时间 = 过期。
   * 'done' 已完成（done 优先，手动完成后不再判过期）| 'overdue' 已过期 | 'pending' 待提醒
   *   | '' 无时间信息（不参与过期展示）。
   * 有重复规则时先取「本周期应到期日」store.cycDue 再比较（v1.8.0，改前由于 due 早于今天就永远过期）：
   *   固定时间：当天已过设定时刻=过期；
   *   每月循环：本月该日已到且超过设定时刻=过期，未到该日=待提醒（次月自动复位）；
   *   每周/每年同理（本周该星期几 / 本年该月日）；每天=今天；自定义间隔按发生日推进；
   *   重复项起始日（due）晚于今天 → 待提醒。
   * 无 due 但有时间信息（tmode/st/rep，如「每天 09:00」重复项、旧数据仅时刻项）：
   *   以「今天」为锚点，非全天且有时刻且当前已过 st 即过期，全天/无时刻当天不判过期；
   * 与 widget-data.js overdueOf、Java XjtWidgetUtil.ovOf 三端同口径（改判定三处同步）。
   * now 可传 Date/ms，缺省当前时刻（全走本地时区，不做 UTC 字符串比较）。 */
  MT.remindState = function (it, now) {
    it = it || {};
    if (it.done) return 'done';
    var tmode = it.tmode || '';
    var stOk = isTime(it.st);
    var hasRep = !!normRep(it.rep);
    var today = todayStr();
    var d = isDate(it.due) ? it.due : '';
    if (d && d > today) return 'pending'; // 首日未到（含重复项起始日未到）
    if (!d && !hasRep) {
      if (!tmode && !stOk) return ''; // 无任何时间信息
      if (tmode === 'allday' || !stOk) return 'pending'; // 全天/无时刻：当天不判过期
      d = today; // 仅时间/旧数据：锚点今天
    }
    if (hasRep) {
      var cd = store.cycDue(it, today); // 本周期应到期日
      if (cd) d = cd; else if (!d) d = today;
    }
    if (d > today) return 'pending';
    if (d < today) return 'overdue';
    if (tmode === 'allday' || !stOk) return 'pending'; // 全天/无时刻按整天，当天不算过期
    var t = (now instanceof Date) ? now : new Date(typeof now === 'number' ? now : Date.now());
    return (pad2(t.getHours()) + ':' + pad2(t.getMinutes())) >= it.st ? 'overdue' : 'pending';
  };
  // 新建默认提醒（2027-01-01 需求三）：开启 + 准时（[0]，提醒时间=事项时间）。
  // cur.remind 是数组 → 原样保留（旧事项编辑不覆盖旧配置，含明确关闭的空数组）
  MT.remindInit = function (cur) {
    return Array.isArray(cur && cur.remind) ? cur.remind.slice() : [0];
  };
  // 提醒锚点时刻（ms）：无有效时间/已完成 → 0；refDate 缺省=今天。
  // 重复项锚点已过期（due 早于参考日）→ 从原 due 逐周期推进到 ≥ 参考日（2026-12-31 体检修复）：
  // 原实现锚点永远停在原 due（过去时刻），到点未完成后的发生日既无原生闹钟也不再排程；
  // 且不能拿今天当新锚点——周任务会漂到错误星期几，必须沿原发生日节奏推进。
  // 无 guard 上限防脏数据（超长过期）死循环；历史发生日的错过提醒由 reminderAlarmsIn 按天重算补齐。
  function remindBase(it, refDate) {
    if (!it || it.done) return 0;
    var today = isDate(refDate) && refDate ? refDate : todayStr();
    var d = isDate(it.due) ? it.due : '';
    if (it.rep && (!d || d < today)) {
      if (d) {
        var o = d, guard = 0;
        while (o < today && guard++ < 800) o = store.nextOccur(o, it.rep, o) || '';
        if (!o || guard > 800) o = store.nextOccur('', it.rep, today); // 推进失败兜底：以参考日重锚
        d = o;
      } else {
        d = store.nextOccur('', it.rep, today); // 无 due 无历史锚点：只能从参考日起算
      }
    }
    if (!isDate(d)) return 0;
    var t = isTime(it.st) ? it.st : '09:00';
    return new Date(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10),
      +t.slice(0, 2), +t.slice(3, 5), 0, 0).getTime();
  }
  // 当前应排程的提醒清单（替换式全量下发）；fromTs 可选回看起点（网页轮询兜底传
  // now-120000 以拿到刚过点的提醒），缺省=现在 → 只含未来（原生排程不需要过去的）
  store.reminderAlarms = function (fromTs) {
    var since = typeof fromTs === 'number' ? fromTs : Date.now();
    var out = [];
    store.lists.forEach(function (l) {
      l.items.forEach(function (it) {
        var base = remindBase(it);
        if (!base) return;
        normRemind(it.remind).forEach(function (lead) {
          var ts = base - lead * 60000;
          if (ts <= since) return;
          out.push({
            id: l.id + '_' + it.id + '_' + lead, ts: ts,
            title: it.text, // v1.6.7：通知标题=事项全文（≤100），不再截 40 字（需求：通知携带完整内容）
            body: (l.name ? l.name + ' · ' : '') + MT.remindLabel(lead),
            lid: l.id, iid: it.id
          });
        });
      });
    });
    out.sort(function (a, b) { return a.ts - b.ts; });
    return out;
  };
  // 窗口内全部提醒（含历史发生日，2026-12-31 体检新增）：reminderAlarms 只按当前锚点算——
  // 无 due 重复任务锚点恒在未来、过期重复项历史发生日已被重排，回看与多天排程都拿不到。
  // 这里按 [fromTs,toTs] 覆盖到的每个自然日重算锚点（同一次发生去重），两个用途：
  // ① 排程下发给原生（滚动 7 天未来锚点：APP 多天不打开，重复提醒照常触发）；
  // ② 错过补提示回看（过去 24h 内各发生日）。
  // id 含 ts：原生 PendingIntent 按 id.hashCode() 区分，同一条目多个发生日 id 相同会互相覆盖。
  store.reminderAlarmsIn = function (fromTs, toTs) {
    var seen = {}, out = [];
    function collect(dayStr) {
      store.lists.forEach(function (l) {
        l.items.forEach(function (it) {
          // 无 due 的重复项没有历史锚点，只在真实当天生成一次（否则窗口逐日迭代会把
          // 周任务按每天重锚，7 天窗口排出 7 条闹钟）；回看窗口同样不补发（与旧版一致）
          if (it.rep && !isDate(it.due) && dayStr !== todayStr()) return;
          var base = remindBase(it, dayStr);
          if (!base) return;
          normRemind(it.remind).forEach(function (lead) {
            var ts = base - lead * 60000;
            if (ts < fromTs || ts > toTs) return;
            var key = l.id + '_' + it.id + '_' + lead + '_' + ts;
            if (seen[key]) return;
            seen[key] = 1;
            out.push({
              id: l.id + '_' + it.id + '_' + lead + '_' + ts, ts: ts,
              title: it.text, // v1.6.7：同上，全文标题（原生 notifyItem 另有空值兜底）
              body: (l.name ? l.name + ' · ' : '') + MT.remindLabel(lead),
              lid: l.id, iid: it.id
            });
          });
        });
      });
    }
    // 从窗口前一日开始枚举（2026-12-31 体检修正）：collect(D) 产出「≥D 的首个发生日」，
    // 首日 D0 自身的发生日须由 collect(D0-1) 生成，否则 24h 回看拿不到当天的错过提醒
    var d = new Date(fromTs);
    d.setDate(d.getDate() - 1);
    d.setHours(0, 0, 0, 0);
    while (d.getTime() <= toTs) {
      collect(d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2));
      d.setDate(d.getDate() + 1);
    }
    out.sort(function (a, b) { return a.ts - b.ts; });
    return out;
  };
  // 排程（APP 内有效）；首次有提醒时顺带申请 Android 13+ 通知权限（每设备只问一次）
  function scheduleReminders() {
    try {
      if (window.AndroidBridge && AndroidBridge.setReminders) {
        // 滚动 7 天未来锚点（2026-12-31 体检）：旧版只排当前锚点，APP 几天不打开后
        // 重复任务就没有后续闹钟；一次下发一周量，重开 APP 即刷新窗口
        var alarms = store.reminderAlarmsIn(Date.now(), Date.now() + 7 * 864e5);
        var r = AndroidBridge.setReminders(JSON.stringify(alarms));
        /* v1.6.6 调度日志补全（需求：保存提醒/注册/取消/到期触发全程可查）：
         * JS 侧记录保存(set)下发明细；注册(reg)/到期(fire)/已发(ok)/失败(fail)/撤销(cancel)
         * 由原生 reminder_log.json 环形日志承载（提醒设置页可查），双层日志互相印证 */
        if (r && r.indexOf && r.indexOf('err:') === 0) console.warn('[mt] 提醒排程失败: ' + r);
        else console.info('[mt] 提醒排程: 下发 ' + alarms.length + ' 条（7 天窗口），原生返回 ' + r +
          '，通知权限=' + (localStorage.getItem('mt_notif_perm') || '未知') +
          '，精确闹钟=' + (localStorage.getItem('mt_alarm_exact') === '0' ? '未授权(可能延迟)' : '已授权'));
        // quad-add.html 弹窗页不加载 app.js（MT 未定义），防御后再刷环境快照（2027-01-01）
        if (window.MT && MT.refreshReminderEnv) MT.refreshReminderEnv();
        if (alarms.length && AndroidBridge.notifPermission && !localStorage.getItem('mt_notif_asked')) {
          localStorage.setItem('mt_notif_asked', '1');
          AndroidBridge.notifPermission();
        }
      }
    } catch (e) { /* 原生层异常不影响页面 */ }
  }
  // 原生提醒环境快照（通知权限/精确闹钟/电池优化白名单/通知渠道开关）落 localStorage，
  // 供提醒设置页展示提示与「去设置」；无桥环境（NAS 网页端）不写，页面按浏览器
  // Notification 能力自行兜底。旧 APK 无 battery/channel 字段 → 不写 → 提示行不出现（向后兼容）
  MT.refreshReminderEnv = function () {
    try {
      if (!(window.AndroidBridge && AndroidBridge.reminderEnv)) return;
      var env = JSON.parse(AndroidBridge.reminderEnv() || '{}');
      if (env.notif) localStorage.setItem('mt_notif_perm', env.notif);
      if (typeof env.exact === 'boolean') localStorage.setItem('mt_alarm_exact', env.exact ? '1' : '0');
      if (typeof env.battery === 'boolean') localStorage.setItem('mt_battery_ok', env.battery ? '1' : '0');
      if (env.channel) localStorage.setItem('mt_channel', env.channel);
    } catch (e) { /* 忽略 */ }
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
      // 全默认（标题/颜色/顺序/启停均无自定义）= 空分区（不把默认值推到远端覆盖其他端）
      isEmpty: function (d) {
        var t = normQuad(d);
        return ['q0', 'q1', 'q2', 'q3'].every(function (k) {
          return !t[k].name && !t[k].color && t[k].sort === +k.slice(1) && t[k].on === 1;
        });
      },
      merge: function (remote) { return mergeQuad(remote); }
    });
  }

  store.load();
  /* v1.3.0 全局角色迁移（均幂等）：
   * ① 旧 id 引用改写：roles.js 首次合并 mt/bl 私有角色时同名归一会改角色 id，
   *    xj_roles_map_v1 记录 {旧id: 保留id}，这里把条目 roleId 引用一次改写到现 id；
   * ② 快照同步：角色仍存在时，把条目 roleName 快照刷成全局现名（改名全模块跟随）；
   *    角色已删/缺失时快照原样保留（「保留原角色名称」语义不变）。
   * 之后订阅 XJRoles 变更：其他端/首页设置改角色 → 快照自动跟随并同步。 */
  function syncSnapshots() {
    var changed = false;
    store.lists.forEach(function (l) {
      l.items.forEach(function (it) {
        if (!it.roleId) return;
        var r = window.XJRoles.byId(it.roleId);
        if (r && !r.del && it.roleName !== r.name) { it.roleName = r.name; changed = true; }
      });
    });
    if (changed) bump('lists');
    return changed;
  }
  function migrateRoleRefs() {
    var lmap = window.XJRoles.legacyMap();
    var changed = false;
    store.lists.forEach(function (l) {
      l.items.forEach(function (it) {
        if (it.roleId && lmap[it.roleId]) { it.roleId = lmap[it.roleId]; changed = true; }
      });
    });
    return changed;
  }
  if (migrateRoleRefs()) bump('lists');
  syncSnapshots();
  window.XJRoles.addListener(function () { syncSnapshots(); });
})();
