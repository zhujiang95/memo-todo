/* ===== 备忘待办 memo-todo · 页面交互 =====
 * 四个标签页：清单（分组清单勾选）/ 便签（自由卡片）/ 四象限（条目按象限聚合，待办/已完成双视图，
 *   「全部」视图象限内按角色分区小标题）/ 我的（同步说明与备份）。
 * 底部 FAB 随标签页切换动作：清单页=新建清单，便签页=新建便签，四象限/我的页隐藏。
 */
(function () {
  'use strict';

  var VERSION = window.MT.version;
  var S = window.MT.store;

  var state = { tab: 'lists', qLists: '', qNotes: '', roleLists: '', roleQuad: '', quadView: 'todo' }; // tab: lists | notes | quad | me；roleXxx：待办角色筛选（'' 全部 / '__none__' 未分配 / 角色ID）；quadView：四象限视图 todo | done

  /* ---------- 四象限定义（0~3，与 store 的 item.q 对应；标题可自定义，见 store.quadTitle） ---------- */
  var QUADS = [
    { q: 0, name: '重要且紧急', icon: '🔥' },
    { q: 1, name: '重要不紧急', icon: '⭐' },
    { q: 2, name: '紧急不重要', icon: '⚡' },
    { q: 3, name: '不紧急不重要', icon: '🍂' }
  ];

  /* ---------- 清单折叠（纯 UI 偏好，不同步） ---------- */
  var KEY_FOLD = 'mt_fold_v1';
  var folded = (function () {
    try { return JSON.parse(localStorage.getItem(KEY_FOLD)) || {}; } catch (e) { return {}; }
  })();
  function saveFold() {
    try { localStorage.setItem(KEY_FOLD, JSON.stringify(folded)); } catch (e) { /* 忽略 */ }
  }
  function toggleFold(lid) {
    if (folded[lid]) delete folded[lid];
    else folded[lid] = true;
    saveFold();
    renderLists();
  }

  /* ---------- 角色筛选偏好（纯 UI 偏好，不同步；'' 全部 / '__none__' 未分配 / roleId 原样往返） ---------- */
  var KEY_ROLE_PREF = 'mt_ui_role';
  function saveRolePref() {
    try { localStorage.setItem(KEY_ROLE_PREF, JSON.stringify({ lists: state.roleLists, quad: state.roleQuad })); } catch (e) { /* 忽略 */ }
  }
  (function () { // 启动即回填（先于首次 render）；兼容两种历史格式：
    // 新 JSON {lists,quad} / 老裸值（'__none__' 或 roleId 原样字符串，主壳 widget-data.js 同款判断）
    try {
      var raw = localStorage.getItem(KEY_ROLE_PREF);
      if (raw) {
        if (raw.charAt(0) === '{') {
          var o = JSON.parse(raw);
          if (o && typeof o === 'object') {
            if (typeof o.lists === 'string') state.roleLists = o.lists;
            if (typeof o.quad === 'string') state.roleQuad = o.quad;
          }
        } else {
          state.roleLists = raw;
          state.roleQuad = raw;
        }
      }
    } catch (e) { /* 忽略损坏数据 */ }
  })();
  // 偏好指向的角色已删除/不存在（跨端同步删除等）→ 自动回落「全部」，避免空筛选视图
  function normRolePrefs() {
    function ok(v) {
      if (!v || v === '__none__') return true;
      var r = S.role(v);
      return !!(r && !r.del);
    }
    var dirty = false;
    if (!ok(state.roleLists)) { state.roleLists = ''; dirty = true; }
    if (!ok(state.roleQuad)) { state.roleQuad = ''; dirty = true; }
    if (dirty) saveRolePref();
  }

  /* ---------- 搜索高亮 ---------- */
  function hl(text, q) {
    if (!q) return esc(text);
    var lt = text.toLowerCase(), lq = q.toLowerCase(), out = '', i = 0, idx;
    while ((idx = lt.indexOf(lq, i)) >= 0) {
      out += esc(text.slice(i, idx)) + '<mark>' + esc(text.slice(idx, idx + q.length)) + '</mark>';
      i = idx + q.length;
    }
    return out + esc(text.slice(i));
  }

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  var toastTimer = null;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 1800);
  }

  /* ---------- 弹层 / 确认框 ---------- */
  function openSheet(html) {
    // 换新 sheetBody 节点：丢弃上一次弹层遗留的监听器
    var old = $('sheetBody');
    var fresh = old.cloneNode(false);
    fresh.innerHTML = html;
    old.parentNode.replaceChild(fresh, old);
    $('sheetMask').classList.add('show');
  }
  function closeSheet() {
    $('sheetMask').classList.remove('show');
    $('sheetBody').innerHTML = '';
  }
  var confirmCb = null;
  function confirmDo(title, msg, danger, cb) {
    $('modalTitle').textContent = title;
    $('modalMsg').textContent = msg;
    var ok = $('modalOk');
    ok.classList.toggle('danger', !!danger);
    confirmCb = cb;
    $('modalMask').classList.add('show');
  }
  function closeModal() {
    $('modalMask').classList.remove('show');
    confirmCb = null;
  }

  /* ---------- 角色筛选条（清单/四象限共用） ---------- */
  function roleChipsHtml(cur, counts) {
    var roles = S.rolesActive(false); // 含停用（条目仍可能挂着），筛选时显示原名称
    function chip(val, label, n, off) {
      return '<button type="button" class="role-chip' + (cur === val ? ' on' : '') + (off ? ' off' : '') + '" data-role="' + val + '">' +
        esc(label) + (n ? '<i>' + n + '</i>' : '') + '</button>';
    }
    var html = '<div class="role-chips" data-rolebar="1">' + chip('', '全部', 0, false);
    roles.forEach(function (r) {
      html += chip(r.id, r.name, counts ? S.pendingByRole(r.id) : 0, !r.on);
    });
    html += chip('__none__', '未分配', counts ? S.pendingByRole('__none__') : 0, false);
    return html + '</div>';
  }
  function bindRoleChips(containerId, stateKey) {
    $(containerId).addEventListener('click', function (e) {
      var b = e.target.closest('[data-role]');
      if (!b) return;
      state[stateKey] = b.dataset.role;
      saveRolePref(); // 偏好落盘，下次启动回填
      render();
    });
  }

  /* ---------- 渲染：清单页 ---------- */
  function renderLists() {
    var st = S.stats();
    $('statPending').textContent = st.pending;
    $('statDone').textContent = st.done;
    $('statLists').textContent = st.lists;
    $('statNotes').textContent = st.notes;

    var wrap = $('listsWrap');
    if (!S.lists.length) {
      wrap.innerHTML = '<div class="empty-tip"><div class="empty-art">🗒️</div>' +
        '还没有清单<br>点右下角「＋ 清单」开始</div>';
      return;
    }
    var q = state.qLists.trim().toLowerCase();
    var rf = state.roleLists;
    var shown = 0;
    var html = roleChipsHtml(rf, true);
    S.lists.forEach(function (l) {
      var total = l.items.length;
      var doneN = l.items.filter(function (it) { return it.done; }).length;
      // 搜索/角色筛选：只显示匹配条目，忽略折叠；无匹配条目的清单整卡隐藏
      var items = l.items;
      if (q) {
        items = items.filter(function (it) { return it.text.toLowerCase().indexOf(q) >= 0; });
      }
      if (rf === '__none__') {
        items = items.filter(function (it) { return !it.roleId; });
      } else if (rf) {
        items = items.filter(function (it) { return it.roleId === rf; });
      }
      if (!items.length) return;
      shown++;
      var undone = items.filter(function (it) { return !it.done; });
      var doneIts = items.filter(function (it) { return it.done; });
      var ordered = undone.concat(doneIts); // 未完成在前（各自保持原顺序）
      html += '<div class="list-card' + (!q && !rf && folded[l.id] ? ' folded' : '') + '" data-lid="' + l.id + '">';
      html += '<div class="lc-head" data-act="head">' +
        '<span class="lc-emoji">' + esc(l.emoji) + '</span>' +
        '<span class="lc-name">' + esc(l.name) + '</span>' +
        '<span class="lc-count">' + (total ? (q || rf ? items.length + '/' + total : doneN + '/' + total) : '空') + '</span>' +
        '<span class="lc-fold">▼</span>' +
        '<span class="lc-more">⋯</span></div>';
      if (total) {
        html += '<div class="lc-items">';
        ordered.forEach(function (it) {
          var rn = S.roleNameOf(it.roleId, it.roleName);
          html += '<div class="td-row' + (it.done ? ' done' : '') + '" data-iid="' + it.id + '">' +
            '<span class="td-check" data-act="toggle">' + (it.done ? '✓' : '') + '</span>' +
            '<span class="td-text">' + hl(it.text, q) + '</span>' +
            (rn ? '<span class="td-role" style="background:' + roleColorOf(it.roleId) + '">' + esc(rn) + '</span>' : '') +
            dueBadge(it.due) +
            '</div>';
        });
        html += '</div>';
      }
      html += '<button class="lc-add" data-act="addItem">＋ 添加条目</button>';
      html += '</div>';
    });
    if (!shown) {
      wrap.innerHTML = html + '<div class="empty-tip"><div class="empty-art">🔍</div>没有匹配的条目</div>';
      return;
    }
    wrap.innerHTML = html;
    $('dataVer').textContent = S.metaLists.ver || '';
  }
  // 角色色（列表小徽章底色）；角色已删回退灰
  function roleColorOf(roleId) {
    var r = roleId ? S.role(roleId) : null;
    return (r && !r.del) ? r.color : '#9aa';
  }
  // 截止日徽标：📅 MM-DD；已过期红、当天橙、其余随正文色（无 due 返回空）；颜色走 CSS 变量适配暗夜
  function dueBadge(due) {
    if (!due) return '';
    var t = S.todayStr();
    var cls = due < t ? ' overdue' : (due === t ? ' today' : '');
    return '<span class="due-badge' + cls + '">📅 ' + due.slice(5) + '</span>';
  }

  /* ---------- 渲染：便签页 ---------- */
  function renderNotes() {
    var wrap = $('notesWrap');
    if (!S.notes.length) {
      wrap.innerHTML = '<div class="empty-tip"><div class="empty-art">🗒️</div>' +
        '还没有便签<br>点右下角「＋ 便签」随手记一张</div>';
      return;
    }
    var q = state.qNotes.trim().toLowerCase();
    var arr = S.notes.slice();
    if (q) arr = arr.filter(function (n) { return n.text.toLowerCase().indexOf(q) >= 0; });
    if (!arr.length) {
      wrap.innerHTML = '<div class="empty-tip"><div class="empty-art">🔍</div>没有匹配「' + esc(state.qNotes.trim()) + '」的便签</div>';
      return;
    }
    arr.sort(function (a, b) {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.ts - a.ts;
    });
    var html = '<div class="notes-grid">';
    arr.forEach(function (n) {
      var d = n.ts ? new Date(n.ts) : null;
      var dateTxt = d ? (d.getMonth() + 1) + '月' + d.getDate() + '日' : '';
      html += '<div class="note-card note-' + n.color + (n.pinned ? ' pinned' : '') + '" data-nid="' + n.id + '">' +
        (n.pinned ? '<span class="pin-mark">📌</span>' : '') +
        '<div class="note-text">' + hl(n.text, q) + '</div>' +
        (dateTxt ? '<div class="note-date">' + dateTxt + '</div>' : '') +
        '</div>';
    });
    html += '</div>';
    wrap.innerHTML = html;
  }

  /* ---------- 渲染：四象限页 ----------
   * chips 行渲染到独立容器 #quadRoleBar（在 .quad-grid 之外）——旧版直接塞进 grid
   * 导致 chips 被压成一个网格单元、与象限卡片挤在一起错乱，此为布局修复关键。
   * 视图：todo（未完成，默认）/ done（已完成）；角色筛选 ''=全部（象限内按角色分区小标题）
   * / '__none__'=未分配 / 角色ID=该角色平铺。
   */
  function renderQuad() {
    var rf = state.roleQuad;
    var doneView = state.quadView === 'done';
    $('quadSeg').querySelectorAll('[data-qv]').forEach(function (b) {
      b.classList.toggle('on', b.dataset.qv === state.quadView);
    });
    $('quadRoleBar').innerHTML = roleChipsHtml(rf, !doneView); // 已完成视图不显示未完成数角标
    var grouped = !rf; // 「全部」视图：象限内按角色分区
    var agg = S.quadrantItems(rf, doneView);
    var groups = grouped ? S.quadrantGroups(rf, doneView) : null;
    var html = '';
    QUADS.forEach(function (qd) {
      var cellGroups = groups ? groups[qd.q] : [{ key: 'all', title: '', color: '', on: 1, items: agg[qd.q] }];
      var total = 0;
      cellGroups.forEach(function (g) { total += g.items.length; });
      html += '<div class="quad-cell q' + qd.q + '">' +
        '<div class="qc-head"><b>' + qd.icon + ' <span class="qc-name" data-q="' + qd.q + '" title="点击改名">' + esc(S.quadTitle(qd.q)) + '</span>' +
        '<span class="qc-edit" data-q="' + qd.q + '">✎</span></b>' +
        '<span class="qc-count">' + total + '</span></div><div class="qc-items">';
      if (!total) html += '<div class="qc-empty">' + (doneView ? '无已完成' : '暂无') + '</div>';
      cellGroups.forEach(function (g) {
        var open = grouped && g.title;
        if (open) {
          html += '<div class="q-group"><div class="qg-head">' +
            (g.color ? '<i class="rp-dot" style="background:' + g.color + '"></i>' : '') +
            '<span class="qg-name">' + esc(g.title) + '</span>' +
            (g.del || g.on ? '' : '<span class="qg-off">已停用</span>') +
            '<i class="n">' + g.items.length + '</i></div>';
        }
        g.items.forEach(function (r) { html += quadRowHtml(r, doneView); });
        if (open) html += '</div>';
      });
      html += '</div></div>';
    });
    $('quadWrap').innerHTML = html;
  }
  // 四象限条目行：角色由「全部」视图的分区小标题或筛选 chips 表达，行内不再重复徽标
  function quadRowHtml(r, doneView) {
    var it = r.item;
    return '<div class="q-row" data-lid="' + r.listId + '" data-iid="' + it.id + '">' +
      '<span class="td-check" data-act="qtoggle">' + (doneView && it.done ? '✓' : '') + '</span>' +
      '<span class="q-main"><span class="q-list">' + esc(r.listName) + '</span>' +
      '<span class="q-text' + (it.done ? ' did' : '') + '">' + esc(it.text) + dueBadge(it.due) + '</span></span></div>';
  }

  /* ---------- 四象限标题编辑 ---------- */
  function sheetEditQuadTitle(q) {
    var def = QUADS.filter(function (x) { return x.q === q; })[0];
    openSheet(
      '<div class="f-title">编辑象限标题</div>' +
      '<div class="f-sub">默认「' + esc(def.name) + '」，最多 8 字；改完自动同步到其他设备</div>' +
      '<div class="f-field"><input id="fQName" class="f-input" maxlength="8" value="' + esc(S.quadTitle(q)) + '"></div>' +
      '<div class="f-acts2"><button id="fQReset" class="btn">恢复默认</button>' +
      '<button id="fQDel" class="btn danger" style="display:none">删除</button></div>' +
      '<button id="fSave" class="btn primary block f-submit">保存</button>'
    );
    $('fQName').focus();
    $('fQReset').addEventListener('click', function () {
      S.quadTitleSet(q, '');
      closeSheet();
      toast('已恢复默认标题');
    });
    $('fSave').addEventListener('click', function () {
      S.quadTitleSet(q, $('fQName').value.trim());
      closeSheet();
      toast('已保存标题');
    });
  }

  /* ---------- 渲染：我的页 ---------- */
  function renderMe() {
    var server = window.XJ ? window.XJ.getServer() : '';
    var syncOn = window.XJSync && window.XJSync.state.on;
    $('meServer').textContent = server || '（本机模式）';
    $('meSyncState').textContent = syncOn ? '已连接，自动同步中' : '本地模式（未连接数据中心）';
    $('meVer').textContent = VERSION;
    $('dataVer').textContent = S.metaLists.ver || '';
  }

  function render() {
    normRolePrefs(); // 偏好指向的角色已被删（跨端同步）→ 回落「全部」
    document.querySelectorAll('.tabbar button').forEach(function (b) {
      b.classList.toggle('on', b.dataset.tab === state.tab);
    });
    document.querySelectorAll('.view').forEach(function (v) {
      v.classList.toggle('active', v.id === 'view-' + state.tab);
    });
    var fab = $('fab');
    if (state.tab === 'lists') { fab.style.display = ''; fab.textContent = '＋ 清单'; }
    else if (state.tab === 'notes') { fab.style.display = ''; fab.textContent = '＋ 便签'; }
    else fab.style.display = 'none';
    if (state.tab === 'lists') renderLists();
    else if (state.tab === 'notes') renderNotes();
    else if (state.tab === 'quad') renderQuad();
    else renderMe();
    if (window.XJWidget) window.XJWidget.push(); // 数据/视图变化 → 刷新桌面小组件（widget-data.js 提供推送）
  }

  /* ---------- 表单弹层 ---------- */
  function emojiChips(sel) {
    var html = '<div class="emoji-chips">';
    S.EMOJIS.forEach(function (e) {
      html += '<button type="button" data-emoji="' + e + '"' + (e === sel ? ' class="on"' : '') + '>' + e + '</button>';
    });
    return html + '</div>';
  }
  function colorChips(sel) {
    var html = '<div class="color-chips">';
    S.COLORS.forEach(function (c) {
      html += '<button type="button" data-color="' + c + '" class="swatch note-' + c + (c === sel ? ' on' : '') + '"></button>';
    });
    return html + '</div>';
  }
  function quadChips(sel) {
    var html = '<div class="quad-chips">';
    QUADS.forEach(function (qd) {
      html += '<button type="button" data-q="' + qd.q + '" class="qchip q' + qd.q + (qd.q === sel ? ' on' : '') + '">' + esc(S.quadTitle(qd.q)) + '</button>';
    });
    return html + '</div>';
  }
  // 角色选择 chips（未分配 + 全部有效角色，含停用）
  function rolePickHtml(sel) {
    var html = '<div class="quad-chips role-pick">';
    html += '<button type="button" data-rid="" class="qchip' + (!sel ? ' on' : '') + '">未分配</button>';
    S.rolesActive(true).forEach(function (r) {
      html += '<button type="button" data-rid="' + r.id + '" class="qchip' + (r.id === sel ? ' on' : '') + '">' +
        '<i class="rp-dot" style="background:' + r.color + '"></i>' + esc(r.name) + '</button>';
    });
    return html + '</div>';
  }

  function sheetNewList() {
    openSheet(
      '<div class="f-title">新建清单</div>' +
      '<div class="f-sub">例如：买菜、装修待办、旅行清单…</div>' +
      '<div class="f-field"><label>清单名称</label><input id="fName" class="f-input" maxlength="20" placeholder="清单名称"></div>' +
      '<div class="f-field"><label>图标</label>' + emojiChips('📋') + '</div>' +
      '<button id="fSave" class="btn primary block f-submit">创建</button>'
    );
    var picked = '📋';
    $('sheetBody').addEventListener('click', function (e) {
      var b = e.target.closest('[data-emoji]');
      if (!b) return;
      picked = b.dataset.emoji;
      $('sheetBody').querySelectorAll('[data-emoji]').forEach(function (x) { x.classList.toggle('on', x === b); });
    });
    $('fName').focus();
    function save() {
      var name = $('fName').value.trim();
      if (!name) { toast('请输入清单名称'); return; }
      S.listAdd(name, picked);
      closeSheet();
      toast('已创建「' + name + '」');
    }
    $('fSave').addEventListener('click', save);
    $('fName').addEventListener('keydown', function (e) { if (e.key === 'Enter') save(); });
  }

  function sheetEditList(lid) {
    var l = S.list(lid);
    if (!l) return;
    var doneN = l.items.filter(function (it) { return it.done; }).length;
    openSheet(
      '<div class="f-title">编辑清单</div>' +
      '<div class="f-sub">' + esc(l.name) + ' · 共 ' + l.items.length + ' 项，已完成 ' + doneN + ' 项</div>' +
      '<div class="f-field"><label>清单名称</label><input id="fName" class="f-input" maxlength="20" value="' + esc(l.name) + '"></div>' +
      '<div class="f-field"><label>图标</label>' + emojiChips(l.emoji) + '</div>' +
      '<div class="f-acts2">' +
      '<button id="fClearDone" class="btn">清空已完成' + (doneN ? '（' + doneN + '）' : '') + '</button>' +
      '<button id="fDelList" class="btn danger">删除清单</button></div>' +
      '<button id="fSave" class="btn primary block f-submit">保存</button>'
    );
    var picked = l.emoji;
    $('sheetBody').addEventListener('click', function (e) {
      var b = e.target.closest('[data-emoji]');
      if (!b) return;
      picked = b.dataset.emoji;
      $('sheetBody').querySelectorAll('[data-emoji]').forEach(function (x) { x.classList.toggle('on', x === b); });
    });
    $('fSave').addEventListener('click', function () {
      var name = $('fName').value.trim();
      if (!name) { toast('请输入清单名称'); return; }
      S.listUpdate(lid, { name: name, emoji: picked });
      closeSheet();
      toast('已保存');
    });
    $('fClearDone').addEventListener('click', function () {
      if (!doneN) { toast('没有已完成的条目'); return; }
      S.clearDone(lid);
      closeSheet();
      toast('已清空 ' + doneN + ' 项');
    });
    $('fDelList').addEventListener('click', function () {
      closeModal();
      confirmDo('删除清单', '将删除「' + l.name + '」及其全部条目，并同步到其他设备，确定？', true, function () {
        S.listRemove(lid);
        if (folded[lid]) { delete folded[lid]; saveFold(); } // 清理孤儿折叠记录
        closeSheet();
        toast('已删除');
      });
    });
    $('fName').focus();
  }

  function sheetAddItem(lid) {
    openSheet(
      '<div class="f-title">添加条目</div>' +
      '<div class="f-sub">添加到「' + esc(S.list(lid).name) + '」</div>' +
      '<div class="f-field"><input id="fText" class="f-input" maxlength="100" placeholder="要做什么？"></div>' +
      '<div class="f-field"><label>象限</label>' + quadChips(1) + '</div>' +
      '<div class="f-field"><label>角色</label>' + rolePickHtml('') + '</div>' +
      '<button id="fSave" class="btn primary block f-submit">添加</button>'
    );
    var picked = 1, pickedRole = '';
    $('sheetBody').addEventListener('click', function (e) {
      var b = e.target.closest('[data-q]');
      if (b) {
        picked = +b.dataset.q;
        $('sheetBody').querySelectorAll('[data-q]').forEach(function (x) { x.classList.toggle('on', x === b); });
        return;
      }
      var rb = e.target.closest('[data-rid]');
      if (rb) {
        pickedRole = rb.dataset.rid;
        $('sheetBody').querySelectorAll('[data-rid]').forEach(function (x) { x.classList.toggle('on', x === rb); });
      }
    });
    $('fText').focus();
    function save() {
      var t = $('fText').value.trim();
      if (!t) { toast('请输入内容'); return; }
      S.itemAdd(lid, t, picked, pickedRole);
      $('fText').value = '';
      $('fText').focus();
      toast('已添加');
    }
    $('fSave').addEventListener('click', save);
    $('fText').addEventListener('keydown', function (e) { if (e.key === 'Enter') save(); });
  }

  function sheetEditItem(lid, iid) {
    var l = S.list(lid);
    var it = null;
    if (l) l.items.forEach(function (x) { if (x.id === iid) it = x; });
    if (!it) return;
    var curQ = [0, 1, 2, 3].indexOf(it.q) >= 0 ? it.q : 1;
    openSheet(
      '<div class="f-title">编辑条目</div>' +
      '<div class="f-field"><input id="fText" class="f-input" maxlength="100" value="' + esc(it.text) + '"></div>' +
      '<div class="f-field"><label>象限</label>' + quadChips(curQ) + '</div>' +
      '<div class="f-field"><label>角色</label>' + rolePickHtml(it.roleId) + '</div>' +
      '<div class="f-field"><label>截止日期</label><input type="date" id="ei_due" class="f-input" value="' + esc(it.due || '') + '"></div>' +
      '<div class="f-acts2"><button id="fToggle" class="btn">' + (it.done ? '标为未完成' : '标为已完成') + '</button>' +
      '<button id="fDel" class="btn danger">删除</button></div>' +
      '<button id="fSave" class="btn primary block f-submit">保存</button>'
    );
    var picked = curQ, pickedRole = it.roleId || '';
    $('sheetBody').addEventListener('click', function (e) {
      var b = e.target.closest('[data-q]');
      if (b) {
        picked = +b.dataset.q;
        $('sheetBody').querySelectorAll('[data-q]').forEach(function (x) { x.classList.toggle('on', x === b); });
        return;
      }
      var rb = e.target.closest('[data-rid]');
      if (rb) {
        pickedRole = rb.dataset.rid;
        $('sheetBody').querySelectorAll('[data-rid]').forEach(function (x) { x.classList.toggle('on', x === rb); });
      }
    });
    $('fSave').addEventListener('click', function () {
      var t = $('fText').value.trim();
      if (!t) { toast('请输入内容'); return; }
      S.itemUpdate(lid, iid, t);
      if (picked !== curQ) S.itemSetQuadrant(lid, iid, picked);
      if (pickedRole !== (it.roleId || '')) S.itemSetRole(lid, iid, pickedRole);
      var newDue = $('ei_due').value || '';
      if (newDue !== (it.due || '')) S.itemSetDue(lid, iid, newDue); // 留空 = 清除截止日
      closeSheet();
      toast('已保存');
    });
    $('fToggle').addEventListener('click', function () {
      S.itemToggle(lid, iid);
      closeSheet();
    });
    $('fDel').addEventListener('click', function () {
      S.itemRemove(lid, iid);
      closeSheet();
      toast('已删除');
    });
  }

  /* ---------- 四象限：条目菜单（移动象限 / 删除） ---------- */
  function sheetQuadMenu(lid, iid) {
    var l = S.list(lid);
    var it = null;
    if (l) l.items.forEach(function (x) { if (x.id === iid) it = x; });
    if (!it) return;
    var curQ = [0, 1, 2, 3].indexOf(it.q) >= 0 ? it.q : 1;
    var html = '<div class="f-title">移动到象限</div>' +
      '<div class="f-sub">' + esc(it.text) + '</div><div class="quad-menu">';
    QUADS.forEach(function (qd) {
      html += '<button type="button" data-q="' + qd.q + '" class="qm-btn q' + qd.q + (qd.q === curQ ? ' cur' : '') + '">' +
        qd.icon + ' ' + esc(S.quadTitle(qd.q)) + (qd.q === curQ ? ' · 当前' : '') + '</button>';
    });
    html += '</div><button id="fDel" class="btn danger block f-submit">删除条目</button>';
    openSheet(html);
    $('sheetBody').addEventListener('click', function (e) {
      var b = e.target.closest('[data-q]');
      if (!b) return;
      S.itemSetQuadrant(lid, iid, +b.dataset.q);
      closeSheet();
      toast('已移至' + S.quadTitle(+b.dataset.q));
    });
    $('fDel').addEventListener('click', function () {
      S.itemRemove(lid, iid);
      closeSheet();
      toast('已删除');
    });
  }

  function sheetNewNote() {
    openSheet(
      '<div class="f-title">新便签</div>' +
      '<div class="f-sub">随手记：购物灵感、家庭安排、想吃的菜…</div>' +
      '<div class="f-field"><textarea id="fText" class="f-textarea" maxlength="500" placeholder="写点什么…"></textarea></div>' +
      '<div class="f-field"><label>颜色</label>' + colorChips('yellow') + '</div>' +
      '<button id="fSave" class="btn primary block f-submit">保存</button>'
    );
    var picked = 'yellow';
    $('sheetBody').addEventListener('click', function (e) {
      var b = e.target.closest('[data-color]');
      if (!b) return;
      picked = b.dataset.color;
      $('sheetBody').querySelectorAll('[data-color]').forEach(function (x) { x.classList.toggle('on', x === b); });
    });
    $('fText').focus();
    $('fSave').addEventListener('click', function () {
      var t = $('fText').value.trim();
      if (!t) { toast('写点内容再保存'); return; }
      S.noteAdd(t, picked);
      closeSheet();
      toast('已保存便签');
    });
  }

  function sheetEditNote(nid) {
    var n = S.note(nid);
    if (!n) return;
    openSheet(
      '<div class="f-title">编辑便签</div>' +
      '<div class="f-field"><textarea id="fText" class="f-textarea" maxlength="500">' + esc(n.text) + '</textarea></div>' +
      '<div class="f-field"><label>颜色</label>' + colorChips(n.color) + '</div>' +
      '<div class="f-acts2"><button id="fPin" class="btn">' + (n.pinned ? '取消置顶' : '📌 置顶') + '</button>' +
      '<button id="fDel" class="btn danger">删除</button></div>' +
      '<button id="fSave" class="btn primary block f-submit">保存</button>'
    );
    var picked = n.color;
    $('sheetBody').addEventListener('click', function (e) {
      var b = e.target.closest('[data-color]');
      if (!b) return;
      picked = b.dataset.color;
      $('sheetBody').querySelectorAll('[data-color]').forEach(function (x) { x.classList.toggle('on', x === b); });
    });
    $('fSave').addEventListener('click', function () {
      var t = $('fText').value.trim();
      if (!t) { toast('写点内容再保存'); return; }
      S.noteUpdate(nid, { text: t, color: picked });
      closeSheet();
      toast('已保存');
    });
    $('fPin').addEventListener('click', function () {
      S.noteUpdate(nid, { pinned: !n.pinned });
      closeSheet();
      toast(n.pinned ? '已取消置顶' : '已置顶');
    });
    $('fDel').addEventListener('click', function () {
      closeModal();
      confirmDo('删除便签', '删除后并同步到其他设备，确定？', true, function () {
        S.noteRemove(nid);
        closeSheet();
        toast('已删除');
      });
    });
  }

  /* ---------- 角色管理 ---------- */
  function sheetRoles() {
    var roles = S.rolesActive(true);
    var html = '<div class="f-title">待办角色</div>' +
      '<div class="f-sub">给家庭成员分配待办：爸爸/妈妈/孩子…可排序、停用；删除后旧条目保留原角色名称</div>' +
      '<div class="role-list">';
    if (!roles.length) html += '<div class="role-empty">还没有角色，点下方「新增角色」</div>';
    roles.forEach(function (r, i) {
      var n = S.itemCountByRole(r.id);
      html += '<div class="role-row" data-rid="' + r.id + '">' +
        '<i class="rp-dot" style="background:' + r.color + '"></i>' +
        '<span class="rr-main"><b>' + esc(r.name) + '</b>' +
        '<i>' + n + ' 条待办' + (r.on ? '' : ' · 已停用') + '</i></span>' +
        '<span class="rr-acts">' +
        '<button type="button" data-act="up"' + (i === 0 ? ' disabled' : '') + '>↑</button>' +
        '<button type="button" data-act="down"' + (i === roles.length - 1 ? ' disabled' : '') + '>↓</button>' +
        '<button type="button" data-act="on">' + (r.on ? '停用' : '启用') + '</button>' +
        '<button type="button" data-act="edit">改</button>' +
        '<button type="button" data-act="del" class="danger">删</button>' +
        '</span></div>';
    });
    html += '</div><button id="fAddRole" class="btn primary block f-submit">＋ 新增角色</button>';
    openSheet(html);
    $('sheetBody').addEventListener('click', function (e) {
      if (e.target.closest('#fAddRole')) { sheetRoleEdit(null); return; }
      var b = e.target.closest('[data-act]');
      if (!b) return;
      var row = b.closest('.role-row');
      if (!row) return;
      var rid = row.dataset.rid;
      var r = S.role(rid);
      if (!r || r.del) return;
      var act = b.dataset.act;
      if (act === 'up') { S.roleMove(rid, -1); sheetRoles(); }
      else if (act === 'down') { S.roleMove(rid, 1); sheetRoles(); }
      else if (act === 'on') { S.roleUpdate(rid, { on: !r.on }); sheetRoles(); }
      else if (act === 'edit') sheetRoleEdit(rid);
      else if (act === 'del') sheetRoleDel(rid);
    });
  }

  /* 删除角色：有关联待办时四选（保留原角色名称 / 迁移到其他角色 / 转为未分配 / 取消删除）；
   * 无关联待办时仅「确认删除 / 取消」。保留原名 = 条目保留 roleId+roleName 快照（roleRemove 逻辑删除墓碑），
   * 迁移/转未分配 = 先 roleTransfer 批量改挂条目再 roleRemove。 */
  function sheetRoleDel(rid) {
    var r = S.role(rid);
    if (!r || r.del) return;
    var n = S.itemCountByRole(rid);
    var others = S.rolesActive(true).filter(function (x) { return x.id !== rid; });
    var html = '<div class="f-title">删除角色「' + esc(r.name) + '」</div>' +
      '<div class="f-sub">' + (n
        ? '该角色下有 ' + n + ' 条待办，请选择处理方式（结果同步到其他设备）'
        : '该角色下没有待办，删除后同步到其他设备') + '</div>';
    if (n) {
      html += '<div class="del-opts">' +
        '<button type="button" class="btn block" data-delact="keep">保留原角色名称<span class="do-sub">待办保留为文字标签，不再随角色变化</span></button>' +
        '<button type="button" class="btn block" data-delact="move"' + (others.length ? '' : ' disabled') + '>迁移到其他角色<span class="do-sub">' + (others.length ? '把待办转挂到另一个角色' : '没有其他可用角色') + '</span></button>' +
        '<button type="button" class="btn block" data-delact="none">转为未分配<span class="do-sub">待办清除角色标记，归入「未分配」</span></button>' +
        '</div>';
    } else {
      html += '<div class="del-opts"><button type="button" class="btn block danger" data-delact="keep">确认删除<span class="do-sub">不涉及任何待办</span></button></div>';
    }
    html += '<button id="fCancelDel" class="btn block">取消删除</button>';
    openSheet(html);
    $('sheetBody').addEventListener('click', function (e) {
      if (e.target.closest('#fCancelDel')) { closeSheet(); return; }
      var b = e.target.closest('[data-delact]');
      if (!b || b.disabled) return;
      var act = b.dataset.delact;
      if (act === 'keep') {
        S.roleRemove(rid); // 逻辑删除，条目快照原样保留
        closeSheet();
        toast('已删除，待办保留原角色名称');
      } else if (act === 'none') {
        S.roleTransfer(rid, '');
        S.roleRemove(rid);
        closeSheet();
        toast('已删除，待办转为未分配');
      } else if (act === 'move') {
        sheetRoleDelTarget(rid, others);
      }
    });
  }
  // 「迁移到其他角色」二级选择：选目标角色 → 迁移条目 → 删除角色
  function sheetRoleDelTarget(rid, others) {
    var r = S.role(rid);
    if (!r || r.del) return;
    var html = '<div class="f-title">迁移到其他角色</div>' +
      '<div class="f-sub">「' + esc(r.name) + '」的全部待办将转挂到所选角色，然后删除该角色</div><div class="quad-chips role-pick">';
    others.forEach(function (o) {
      html += '<button type="button" data-rid="' + o.id + '" class="qchip"><i class="rp-dot" style="background:' + o.color + '"></i>' + esc(o.name) + '</button>';
    });
    html += '</div><button id="fBackDel" class="btn block">返回</button>';
    openSheet(html);
    $('sheetBody').addEventListener('click', function (e) {
      if (e.target.closest('#fBackDel')) { sheetRoleDel(rid); return; }
      var b = e.target.closest('[data-rid]');
      if (!b) return;
      S.roleTransfer(rid, b.dataset.rid);
      S.roleRemove(rid);
      closeSheet();
      toast('已迁移待办并删除角色');
    });
  }

  function sheetRoleEdit(rid) {
    var r = rid ? S.role(rid) : null;
    var sel = r ? r.color : S.ROLE_COLORS[0];
    var chips = '<div class="color-chips">';
    S.ROLE_COLORS.forEach(function (c) {
      chips += '<button type="button" data-rcolor="' + c + '" class="swatch' + (c === sel ? ' on' : '') + '" style="background:' + c + '"></button>';
    });
    chips += '</div>';
    openSheet(
      '<div class="f-title">' + (r ? '编辑角色' : '新增角色') + '</div>' +
      '<div class="f-field"><label>名称</label><input id="fRName" class="f-input" maxlength="10" placeholder="如：爸爸 / 妈妈 / 孩子" value="' + (r ? esc(r.name) : '') + '"></div>' +
      '<div class="f-field"><label>颜色</label>' + chips + '</div>' +
      '<button id="fSave" class="btn primary block f-submit">保存</button>'
    );
    var picked = sel;
    $('sheetBody').addEventListener('click', function (e) {
      var b = e.target.closest('[data-rcolor]');
      if (!b) return;
      picked = b.dataset.rcolor;
      $('sheetBody').querySelectorAll('[data-rcolor]').forEach(function (x) { x.classList.toggle('on', x === b); });
    });
    $('fRName').focus();
    $('fSave').addEventListener('click', function () {
      var name = $('fRName').value.trim();
      if (!name) { toast('请输入角色名称'); return; }
      if (r) S.roleUpdate(rid, { name: name, color: picked });
      else S.roleAdd(name, picked);
      sheetRoles();
      toast('已保存');
    });
  }

  /* ---------- 备份 ---------- */
  function exportBackup() {
    var name = 'memo-todo_' + S.todayStr().replace(/-/g, '') + '_v' + VERSION + '.json';
    var json = JSON.stringify(S.exportJSON(), null, 2);
    if (window.AndroidBridge && window.AndroidBridge.saveBackup) {
      try {
        window.AndroidBridge.saveBackup(json, name);
        toast('已保存到 bak 目录：' + name);
        return;
      } catch (e) { /* 回退浏览器下载 */ }
    }
    var blob = new Blob([json], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
    toast('已下载备份文件');
  }

  function bindImport() {
    $('importInput').addEventListener('change', function () {
      var file = this.files[0];
      this.value = '';
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        var obj = null;
        try { obj = JSON.parse(reader.result); } catch (e) { /* 忽略 */ }
        if (!obj || (!Array.isArray(obj.lists) && !Array.isArray(obj.notes) &&
          !Array.isArray(obj.roles) && !(obj.quadTitles && typeof obj.quadTitles === 'object'))) {
          toast('备份文件格式不对');
          return;
        }
        confirmDo('导入备份', '将按 id 并集合并到现有数据（不覆盖已有内容），确定？', false, function () {
          S.importJSON(obj);
          toast('导入完成');
        });
      };
      reader.readAsText(file, 'utf-8');
    });
  }

  /* ---------- 事件绑定 ---------- */
  function bindSearch(inputId, clearId, stateKey) {
    $(inputId).addEventListener('input', function () {
      state[stateKey] = this.value;
      $(clearId).style.display = this.value ? '' : 'none';
      if (stateKey === 'qLists') renderLists();
      else renderNotes();
    });
    $(clearId).addEventListener('click', function () {
      $(inputId).value = '';
      state[stateKey] = '';
      $(clearId).style.display = 'none';
      if (stateKey === 'qLists') renderLists();
      else renderNotes();
    });
  }

  function bind() {
    document.querySelectorAll('.tabbar button').forEach(function (b) {
      b.addEventListener('click', function () {
        state.tab = b.dataset.tab;
        render();
      });
    });

    $('fab').addEventListener('click', function () {
      if (state.tab === 'lists') sheetNewList();
      else if (state.tab === 'notes') sheetNewNote();
    });

    $('btnHome').addEventListener('click', function () {
      if (window.XJ) location.href = '../../index.html';
    });

    // 清单页事件委托
    $('listsWrap').addEventListener('click', function (e) {
      var card = e.target.closest('.list-card');
      if (!card) return;
      var lid = card.dataset.lid;
      var act = e.target.closest('[data-act]');
      if (!act) return;
      var a = act.dataset.act;
      if (a === 'toggle') {
        var row = act.closest('.td-row');
        S.itemToggle(lid, row.dataset.iid);
      } else if (a === 'addItem') {
        sheetAddItem(lid);
      } else if (a === 'head') {
        if (e.target.closest('.lc-more')) sheetEditList(lid);
        else toggleFold(lid); // 单击头部 = 折叠/展开
      }
    });
    // 条目文本点击 = 编辑
    $('listsWrap').addEventListener('click', function (e) {
      var txt = e.target.closest('.td-text');
      if (!txt) return;
      var card = txt.closest('.list-card');
      var row = txt.closest('.td-row');
      sheetEditItem(card.dataset.lid, row.dataset.iid);
    });

    // 搜索框（清单条目 / 便签）
    bindSearch('qLists', 'qListsClear', 'qLists');
    bindSearch('qNotes', 'qNotesClear', 'qNotes');

    // 角色筛选条（清单 / 四象限）；四象限的 chips 在独立容器 quadRoleBar（grid 之外）
    bindRoleChips('listsWrap', 'roleLists');
    bindRoleChips('quadRoleBar', 'roleQuad');

    // 四象限视图切换：待办 / 已完成
    $('quadSeg').addEventListener('click', function (e) {
      var b = e.target.closest('[data-qv]');
      if (!b) return;
      state.quadView = b.dataset.qv;
      render();
    });

    // 便签页：点卡片编辑
    $('notesWrap').addEventListener('click', function (e) {
      var card = e.target.closest('.note-card');
      if (card) sheetEditNote(card.dataset.nid);
    });

    // 四象限页：点标题改名；点圆圈完成，点条目弹菜单
    $('quadWrap').addEventListener('click', function (e) {
      var t = e.target.closest('.qc-name,.qc-edit');
      if (t) { sheetEditQuadTitle(+t.dataset.q); return; }
      var row = e.target.closest('.q-row');
      if (!row) return;
      if (e.target.closest('[data-act="qtoggle"]')) S.itemToggle(row.dataset.lid, row.dataset.iid);
      else sheetQuadMenu(row.dataset.lid, row.dataset.iid);
    });

    // 我的页
    $('opHome').addEventListener('click', function () {
      if (window.XJ) location.href = '../../index.html';
    });
    $('opRoles').addEventListener('click', sheetRoles);
    $('opExport').addEventListener('click', exportBackup);
    $('opImport').addEventListener('click', function () { $('importInput').click(); });
    $('opClear').addEventListener('click', function () {
      confirmDo('清空数据', '将删除全部清单与便签并同步到其他设备，确定？', true, function () {
        S.clearAll();
        toast('已清空');
      });
    });

    bindImport();

    // 弹层关闭
    $('sheetMask').addEventListener('click', function (e) {
      if (e.target === this) closeSheet();
    });
    $('modalCancel').addEventListener('click', closeModal);
    $('modalOk').addEventListener('click', function () {
      var cb = confirmCb;
      closeModal();
      if (cb) cb();
    });
  }

  function init() {
    bind();
    // 小组件深链：?tab=quad 切四象限页；?open=<itemId> 打开该条目编辑弹层；参数异常一律静默忽略
    var jumpList = '', jumpItem = '';
    try {
      var sp = new URLSearchParams(location.search);
      if (sp.get('tab') === 'quad') state.tab = 'quad';
      var oid = sp.get('open') || '';
      if (oid) {
        S.lists.forEach(function (l) {
          l.items.forEach(function (x) { if (x.id === oid) jumpList = l.id; });
        });
        jumpItem = jumpList ? oid : '';
      }
    } catch (e) { /* 忽略 */ }
    render();
    if (jumpItem) setTimeout(function () { sheetEditItem(jumpList, jumpItem); }, 350); // 延时 350ms 等首屏渲染稳定
    S.onChange = render;
    if (window.XJSync) {
      window.XJSync.onChange = render;
      window.XJSync.init();
    }
    window.addEventListener('focus', render);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) render();
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
