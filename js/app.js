/* ===== 备忘待办 memo-todo · 页面交互 =====
 * 四个标签页：清单（分组清单勾选）/ 便签（自由卡片）/ 四象限（条目按象限聚合，待办/已完成双视图，
 *   「全部」视图象限内按角色分区小标题）/ 我的（同步说明与备份）。
 * 四象限页（2026-12-28 桌面小组件配套改版）：条目行=圆形复选框+标题+时间行（时间点/时间段/
 *   全天 + 重复规则，无时间不显示行）；行点击进详情编辑；象限标题/颜色/顺序/启停可自定义并同步。
 * 快速记录面板：输入「把事情记录下来~」+ 角色/时间/象限入口 + 语音输入 + 四象限选择列表；
 * 时间选择面板：月历（农历/节日懒加载 lunar.js）+ 时间点/时间段/全天 + 重复规则（含自定义）。
 * 底部 FAB 随标签页切换动作：清单页=新建清单，便签页=新建便签，四象限页=快速记录，我的页隐藏。
 */
(function () {
  'use strict';

  var VERSION = window.MT.version;
  var S = window.MT.store;

  var state = { tab: 'lists', qLists: '', qNotes: '', roleLists: '', roleQuad: '', quadView: 'todo' }; // tab: lists | notes | quad | me；roleXxx：待办角色筛选（'' 全部 / '__none__' 未分配 / 角色ID）；quadView：四象限视图 todo | done

  /* ---------- 四象限定义（0~3，与 store 的 item.q 对应；标题/颜色/顺序/启停可自定义见 quadMetaSet） ---------- */
  var QUADS = [
    { q: 0, name: '重要且紧急', icon: '🔥', num: 'Ⅰ' },
    { q: 1, name: '重要不紧急', icon: '⭐', num: 'Ⅱ' },
    { q: 2, name: '紧急不重要', icon: '⚡', num: 'Ⅲ' },
    { q: 3, name: '不紧急不重要', icon: '🍂', num: 'Ⅳ' }
  ];
  // 象限标题色板（首位 '' = 主题默认色；与 Android 四色格底呼应）
  var QUAD_COLORS = ['', '#E0604A', '#E0A34A', '#7AA2E8', '#3FAE78', '#9A6FE0', '#E06F9A'];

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
  function toast(msg, ms) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, ms || 1800);
  }

  /** 勾选统一入口：重复事项完成时提示下一次已生成（与小组件路径文案一致） */
  function toggleItemHint(lid, iid) {
    var lid0 = lid, it = null;
    var list = S.list(lid0);
    var rows = list && list.items || [];
    for (var i = 0; i < rows.length; i++) if (rows[i].id === iid) { it = rows[i]; break; }
    var hint = it && !it.done && it.rep;
    S.itemToggle(lid0, iid);
    if (hint) toast('已完成 ✔ 下一次已生成');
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
            dueBadge(it) +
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
  // 截止日徽标：📅 MM-DD；过期红（v1.6.7 按 MT.remindState 锚点判，已完成不再标红）/
  //   当天橙 / 其余随正文色；颜色走 CSS 变量适配暗夜（无 due 返回空）
  function dueBadge(it) {
    if (!it || !it.due) return '';
    var rst = window.MT.remindState ? MT.remindState(it) : '';
    var cls = rst === 'overdue' ? ' overdue' : (it.due === S.todayStr() ? ' today' : '');
    return '<span class="due-badge' + cls + '">📅 ' + it.due.slice(5) + '</span>';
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
   * 象限按 quadTitles.sort 顺序渲染；停用（on=0）象限渲染为可点回启用的薄卡。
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
    S.quadOrder().forEach(function (q) {
      var qd = QUADS.filter(function (x) { return x.q === q; })[0];
      var meta = S.quadTitles ? S.quadTitles['q' + q] : null;
      var nameStyle = meta && meta.color ? ' style="color:' + esc(meta.color) + '"' : '';
      var cellGroups = groups ? groups[q] : [{ key: 'all', title: '', color: '', on: 1, items: agg[q] }];
      var total = 0;
      cellGroups.forEach(function (g) { total += g.items.length; });
      if (meta && !meta.on) { // 停用象限：薄卡占位，点击恢复启用
        html += '<div class="quad-cell off q' + q + '" data-qon="' + q + '" title="点击启用">' +
          '<div class="qc-head"><b>' + qd.num + ' ' + esc(S.quadTitle(q)) + '</b>' +
          '<span class="qc-off-tag">已停用 · 点此启用</span></div></div>';
        return;
      }
      html += '<div class="quad-cell q' + q + '">' +
        '<div class="qc-head"><b>' + qd.num + ' <span class="qc-name" data-q="' + q + '" title="点击改名/换色"' + nameStyle + '>' + esc(S.quadTitle(q)) + '</span>' +
        '<span class="qc-edit" data-q="' + q + '" title="标题/颜色/顺序">✎</span>' +
        '<span class="qc-add" data-qadd="' + q + '" title="添加到本象限">＋</span></b>' +
        '<span class="qc-count">' + total + '</span></div><div class="qc-items">';
      if (!total) html += '<div class="qc-empty">' + (doneView ? '无已完成' : '暂无事项') + '</div>';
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
  // 四象限条目行：圆形复选框 + 标题（单行省略）+ 时间行（单行省略；无时间不显示行；
  // 角色由「全部」视图的分区小标题或筛选 chips 表达，行内不再重复徽标）
  function quadRowHtml(r, doneView) {
    var it = r.item;
    var line = window.MT.fmtTimeLine ? MT.fmtTimeLine(it, S.todayStr()) : '';
    // v1.6.7 过期三态（MT.remindState 纯时间推导）：已过期红+「已过期」徽标 / 当天橙 / 其余随正文。
    // 含「当天过点未完成」（09:00 的事项 10:00 看）——旧规则只看日期，漏掉当天过点；
    // 重复项按存储 due 判，历史发生日未完成即过期，完成时自动生成下一次解除
    var rst = window.MT.remindState ? MT.remindState(it) : '';
    var tCls = '';
    if (line && !it.done) {
      if (rst === 'overdue') tCls = ' overdue';
      else if (it.due === S.todayStr()) tCls = ' today';
    }
    return '<div class="q-row" data-lid="' + r.listId + '" data-iid="' + it.id + '">' +
      '<span class="td-check" data-act="qtoggle">' + (doneView && it.done ? '✓' : '') + '</span>' +
      '<span class="q-main"><span class="q-list">' + esc(r.listName) + '</span>' +
      '<span class="q-text' + (it.done ? ' did' : '') + '">' + esc(it.text) + '</span>' +
      (line ? '<span class="q-time' + tCls + '">' + (tCls === ' overdue' ? '<i class="ov-tag">已过期</i>' : '') + esc(line) + '</span>' : '') +
      '</span></div>';
  }

  /* ---------- 四象限标题/外观编辑（标题+颜色+显示顺序+启停，quadTitles 随同步走） ---------- */
  function sheetEditQuadTitle(q) {
    var def = QUADS.filter(function (x) { return x.q === q; })[0];
    var meta = S.quadTitles ? S.quadTitles['q' + q] : {};
    var colorHtml = QUAD_COLORS.map(function (c) {
      var on = ((meta && meta.color) || '') === c;
      return '<button type="button" data-qc="' + c + '" class="qc-color' + (on ? ' on' : '') + '">' +
        (c ? '<i style="background:' + c + '"></i>' : '<i class="none">默认</i>') + '</button>';
    }).join('');
    var sortSel = [0, 1, 2, 3].map(function (i) {
      return '<option value="' + i + '"' + ((meta && meta.sort) === i ? ' selected' : '') + '>第 ' + (i + 1) + ' 格</option>';
    }).join('');
    openSheet(
      '<div class="f-title">编辑象限 · ' + def.num + '</div>' +
      '<div class="f-sub">默认「' + esc(def.name) + '」最多 8 字；标题/颜色/位置/启停改完自动同步到其他设备与桌面小组件</div>' +
      '<div class="f-field"><input id="fQName" class="f-input" maxlength="8" value="' + esc(S.quadTitle(q)) + '" placeholder="' + esc(def.name) + '"></div>' +
      '<div class="f-field"><label>标题颜色</label><div class="qc-colors">' + colorHtml + '</div></div>' +
      '<div class="f-row2">' +
      '<div class="f-field"><label>显示位置</label><select id="fQSort" class="f-input">' + sortSel + '</select></div>' +
      '<label class="f-switch"><input id="fQOn" type="checkbox"' + (!meta || meta.on !== 0 ? ' checked' : '') + '><span>启用本象限</span></label>' +
      '</div>' +
      '<div class="f-acts2"><button id="fQReset" class="btn">恢复默认标题</button></div>' +
      '<button id="fSave" class="btn primary block f-submit">保存</button>'
    );
    var pickedColor = (meta && meta.color) || '';
    $('sheetBody').addEventListener('click', function (e) {
      var b = e.target.closest('[data-qc]');
      if (!b) return;
      pickedColor = b.dataset.qc;
      $('sheetBody').querySelectorAll('[data-qc]').forEach(function (x) { x.classList.toggle('on', x === b); });
    });
    $('fQName').focus();
    $('fQReset').addEventListener('click', function () {
      S.quadTitleSet(q, '');
      closeSheet();
      toast('已恢复默认标题');
    });
    $('fSave').addEventListener('click', function () {
      S.quadTitleSet(q, $('fQName').value.trim());
      S.quadMetaSet(q, {
        color: pickedColor,
        sort: parseInt($('fQSort').value, 10) || 0,
        on: $('fQOn').checked ? 1 : 0
      });
      closeSheet();
      toast('已保存，桌面小组件同步更新');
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
    // 提醒与通知卡（2026-12-31 提醒修复）：仅 APP 内显示；进页即刷新一次权限快照（同步桥调用）
    var card = $('meRemindCard');
    if (!(window.AndroidBridge && AndroidBridge.reminderEnv)) { card.style.display = 'none'; return; }
    if (MT.refreshReminderEnv) MT.refreshReminderEnv();
    card.style.display = '';
    var bad = [];
    if (localStorage.getItem('mt_notif_perm') === 'denied') bad.push('通知权限');
    if (localStorage.getItem('mt_channel') === 'off') bad.push('通知渠道');
    if (localStorage.getItem('mt_battery_ok') === '0') bad.push('电池白名单');
    if (localStorage.getItem('mt_alarm_exact') === '0') bad.push('精确闹钟');
    $('meRemindEnv').textContent = bad.length
      ? '⚠ 异常：' + bad.join('、') + ' 未就绪，到点可能不弹通知'
      : '✓ 权限正常（通知/渠道/电池/闹钟）';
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
    else if (state.tab === 'quad') { fab.style.display = ''; fab.textContent = '＋ 事项'; }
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

  /* ---------- 时间选择面板（快捷新增 / 条目编辑共用，2026-12-29 飞牛端样式重做） ----------
   * cur = {tmode, due, st, et, rep}；onOk(result) 回写（result 全空 = 清除时间）；
   * onBack 可选（返回上一页；缺省 = 不显示返回钮）。
   * 页内导航（page）：main 时间设置 / rep 选择重复（截图样式列表）/ wk 每周几多选 /
   *   custom 自定义重复编辑 / remind 提醒设置（开关+最多3个提醒 chips）。重复核心 8 项映射数据模型：不重复''、每天 daily、
   *   任意多天{week,1,wk[]}、每周 weekly、每周工作日{week,1,wk[1..5]}、每月 monthly、
   *   每年 yearly、自定义{unit,n,wk}。
   * 月历农历/节日：懒加载宿主 lunar.js（435KB 仅首次），独立运行无此文件静默降级。
   */
  var lastTimeRender = null; // lunar.js 就绪后重绘当前面板的入口（防重复加载用单例标记）
  function ensureLunar() {
    if (typeof Solar !== 'undefined' || ensureLunar.tried) return;
    ensureLunar.tried = true;
    var s = document.createElement('script');
    s.src = '../../js/lib/lunar.js';
    var done = function () { if (lastTimeRender) lastTimeRender(); };
    s.onload = done;
    s.onerror = done; // 独立运行 404：无农历，不提示
    document.head.appendChild(s);
  }
  function lunarMini(y, m, d) { // 单日短文案：节日 > 节气 > 初一月份 > ''
    if (typeof Solar === 'undefined') return '';
    try {
      var solar = Solar.fromYmd(y, m, d);
      var lunar = solar.getLunar();
      var names = solar.getFestivals().concat(lunar.getFestivals());
      var t = names[0] || lunar.getJieQi() || '';
      if (!t && lunar.getDayInChinese() === '初一') {
        t = (lunar.getMonth() < 0 ? '闰' : '') + lunar.getMonthInChinese() + '月';
      }
      return t;
    } catch (e) { return ''; }
  }
  var TP_WK_SHORT = ['日', '一', '二', '三', '四', '五', '六']; // 周几单字（任意多天/自定义共用）
  function openTimePanel(cur, onOk, onBack) {
    cur = cur || {};
    var today = new Date();
    var tp = {
      tmode: ['point', 'range', 'allday'].indexOf(cur.tmode) >= 0 ? cur.tmode : 'point',
      due: /^\d{4}-\d{2}-\d{2}$/.test(cur.due || '') ? cur.due : '',
      st: cur.st || '', et: cur.et || '', rep: cur.rep || '',
      remind: window.MT.remindInit ? MT.remindInit(cur) : (Array.isArray(cur.remind) ? cur.remind.slice() : [0]),
      // v1.6.7 默认提醒（MT.remindInit）：新建（cur 无 remind）默认开启+准时；
      //   cur.remind 是数组（旧事项/明确关闭）→ 原样保留不覆盖
      y: today.getFullYear(), m: today.getMonth(),
      wk: [], page: 'main' // wk：任意多天临时选择；page：main|rep|wk|custom|remind
    };
    if (tp.due) { var p = tp.due.split('-'); tp.y = +p[0]; tp.m = +p[1] - 1; }
    function pad(n) { n = String(n); return n.length < 2 ? '0' + n : n; }
    function ymd(y, m, d) { return y + '-' + pad(m + 1) + '-' + pad(d); }
    function repMode() {
      if (!tp.rep) return '';
      return typeof tp.rep === 'string' ? tp.rep : 'custom';
    }
    // 重复规则归类（选择重复页选中态/子页入口用）
    function repKind() {
      if (!tp.rep) return 'none';
      if (tp.rep === 'daily') return 'daily';
      if (tp.rep === 'weekly') return 'weekly';
      if (tp.rep === 'monthly') return 'monthly';
      if (tp.rep === 'yearly') return 'yearly';
      if (tp.rep && typeof tp.rep === 'object' && tp.rep.unit === 'week' &&
        (tp.rep.n || 1) === 1 && Array.isArray(tp.rep.wk) && tp.rep.wk.length) {
        return tp.rep.wk.join(',') === '1,2,3,4,5' ? 'workday' : 'multi';
      }
      return 'custom';
    }
    // 锚定日：重复展示用基准日（优先已选日期，缺省今天）
    function anchorDue() { return tp.due || ymd(today.getFullYear(), today.getMonth(), today.getDate()); }
    // 重复规则短文案（主页面重复行右侧 + 各行小字共用）
    function repShort(kind, bare) {
      kind = kind || repKind();
      var due = anchorDue();
      switch (kind) {
        case 'none': return '不重复';
        case 'daily': return '每天';
        case 'weekly': return '每周' + TP_WK_SHORT[new Date(due.replace(/-/g, '/')).getDay()];
        case 'workday': return '周一到周五';
        case 'monthly': return '每月' + parseInt(due.slice(8, 10), 10) + '日';
        case 'yearly': return '每年' + parseInt(due.slice(5, 7), 10) + '月' + parseInt(due.slice(8, 10), 10) + '日';
        case 'multi':
          var wk = (tp.rep && typeof tp.rep === 'object' && Array.isArray(tp.rep.wk)) ? tp.rep.wk : tp.wk;
          return (wk && wk.length) ? '每周' + wk.slice().sort(function (a, b) { return a - b; })
            .map(function (w) { return TP_WK_SHORT[w]; }).join('、') : (bare ? '选择一周中的几天' : '');
        case 'custom':
          return (tp.rep && typeof tp.rep === 'object') ? MT.repText(tp.rep) : (bare ? '隔 N 天/周/月/年' : '');
      }
      return '';
    }
    // 换月/选日/切类型重绘前，把已输入但未提交的时间收进 tp，避免丢输入
    function readInputs() {
      var stEl = document.getElementById('tpSt');
      if (stEl) tp.st = stEl.value || '';
      var etEl = document.getElementById('tpEt');
      if (etEl) tp.et = etEl.value || '';
    }
    function calHtml() {
      var days = new Date(tp.y, tp.m + 1, 0).getDate();
      var lead = new Date(tp.y, tp.m, 1).getDay();
      var html = '<div class="tp-calhead">' +
        '<span class="tp-navgrp"><button type="button" class="tp-nav" data-nav="-12" title="上一年">«</button>' +
        '<button type="button" class="tp-nav" data-nav="-1" title="上一月">‹</button></span>' +
        '<b>' + tp.y + ' 年 ' + (tp.m + 1) + ' 月</b>' +
        '<span class="tp-navgrp"><button type="button" class="tp-nav" data-nav="1" title="下一月">›</button>' +
        '<button type="button" class="tp-nav" data-nav="12" title="下一年">»</button></span></div>' +
        '<div class="tp-grid tp-weeks">' +
        ['日', '一', '二', '三', '四', '五', '六'].map(function (w) { return '<span>' + w + '</span>'; }).join('') +
        '</div><div class="tp-grid">';
      for (var i = 0; i < lead; i++) html += '<span></span>';
      for (var d = 1; d <= days; d++) {
        var ds = ymd(tp.y, tp.m, d);
        var lu = lunarMini(tp.y, tp.m + 1, d);
        html += '<button type="button" data-day="' + ds + '" class="tp-day' +
          (ds === tp.due ? ' sel' : '') + (ds === S.todayStr() ? ' today' : '') + '"><b>' + d + '</b>' +
          (lu ? '<i>' + esc(lu) + '</i>' : '<i class="ph">&nbsp;</i>') + '</button>';
      }
      return html + '</div>';
    }
    function timeInputsHtml() {
      if (tp.tmode === 'allday') return '<div class="tp-timerow muted">全天 · 不带具体时间</div>';
      if (tp.tmode === 'range') {
        return '<div class="tp-timerow"><span class="tp-tlabel">时间</span>' +
          '<input type="time" id="tpSt" value="' + esc(tp.st) + '"><span class="tp-tsep">至</span>' +
          '<input type="time" id="tpEt" value="' + esc(tp.et) + '"></div>';
      }
      return '<div class="tp-timerow"><span class="tp-tlabel">时间</span>' +
        '<input type="time" id="tpSt" value="' + esc(tp.st) + '"></div>';
    }
    function headHtml(title) {
      return '<div class="tp-head">' +
        '<button type="button" id="tpBack" class="tp-back">‹ 返回</button>' +
        '<b>' + title + '</b><span class="tp-back ph"></span></div>';
    }
    // 每周几多选 chips（wk 任意多天 / custom 按周共用；selDays=已选数组）
    function wkChips(selDays) {
      return '<div class="tp-wks">' + [0, 1, 2, 3, 4, 5, 6].map(function (w) {
        var on = Array.isArray(selDays) && selDays.indexOf(w) >= 0;
        return '<button type="button" data-wk="' + w + '" class="tp-wk' + (on ? ' on' : '') + '">' + TP_WK_SHORT[w] + '</button>';
      }).join('') + '</div>';
    }
    function mainHtml() {
      return headHtml('时间设置') +
        '<div class="tp-seg">' +
        [['point', '时间点'], ['range', '时间段'], ['allday', '全天']].map(function (o) {
          return '<button type="button" data-tmode="' + o[0] + '" class="' + (tp.tmode === o[0] ? 'on' : '') + '">' + o[1] + '</button>';
        }).join('') + '</div>' +
        '<div class="tp-cal">' + calHtml() + '</div>' +
        timeInputsHtml() +
        '<button type="button" id="tpRepRow" class="tp-row tp-rowrep">' +
        '<span class="tp-rowmain"><b>重复</b></span>' +
        '<span class="tp-rowval' + (tp.rep ? '' : ' muted') + '">' + esc(tp.rep ? repShort() : '不重复') + '</span>' +
        '<span class="tp-arrow">›</span></button>' +
        '<button type="button" id="tpRemindRow" class="tp-row">' +
        '<span class="tp-rowmain"><b>提醒</b></span>' +
        '<span class="tp-rowval' + (tp.remind.length ? '' : ' muted') + '">' +
        (tp.remind.length ? esc(tp.remind.map(MT.remindLabel).join('、')) : '不提醒') + '</span>' +
        '<span class="tp-arrow">›</span></button>' +
        '<div class="tp-acts"><button type="button" id="tpClear" class="btn">清除时间</button>' +
        '<button type="button" id="tpOk" class="btn primary">确定</button></div>';
    }
    // 选择重复页（按飞牛端截图样式：标题+小字+箭头列表）
    function repHtml() {
      function row(kind, title, sub, act) {
        var on = repKind() === kind;
        return '<button type="button" class="tp-row' + (on ? ' on' : '') + '" data-repact="' + act + '">' +
          '<span class="tp-rowmain"><b>' + title + '</b>' +
          (sub ? '<span class="tp-rowsub">' + esc(sub) + '</span>' : '') + '</span>' +
          (on ? '<span class="tp-check">✓</span>' : '') +
          '<span class="tp-arrow">›</span></button>';
      }
      var due = anchorDue();
      var wd = TP_WK_SHORT[new Date(due.replace(/-/g, '/')).getDay()];
      var multiSub = (repKind() === 'multi' && tp.rep && Array.isArray(tp.rep.wk) && tp.rep.wk.length)
        ? '每周' + tp.rep.wk.slice().sort(function (a, b) { return a - b; })
          .map(function (w) { return TP_WK_SHORT[w]; }).join('、')
        : '选择一周中的几天';
      return headHtml('选择重复') + '<div class="tp-replist">' +
        row('none', '不重复', '', 'none') +
        row('daily', '每天', '', 'daily') +
        row('multi', '任意多天', multiSub, 'wk') +
        row('weekly', '每周', '每周' + wd, 'weekly') +
        row('workday', '每周工作日', '周一到周五', 'workday') +
        row('monthly', '每月', '每月' + parseInt(due.slice(8, 10), 10) + '日', 'monthly') +
        row('yearly', '每年', '每年' + parseInt(due.slice(5, 7), 10) + '月' + parseInt(due.slice(8, 10), 10) + '日', 'yearly') +
        row('custom', '自定义', repShort('custom', true), 'custom') +
        '</div>';
    }
    // 任意多天：每周几多选（tp.wk 临时态，确定才写入 tp.rep）
    function wkHtml() {
      return headHtml('每周几') +
        '<div class="tp-tip">选择一周中的几天，每周的这些天重复</div>' +
        wkChips(tp.wk.length ? tp.wk : (tp.rep && tp.rep.wk) || []) +
        '<div class="tp-acts"><button type="button" id="tpWkOk" class="btn primary block">确定</button></div>';
    }
    // 自定义重复：每 N 天/周/月/年（按周带星期多选）
    function customHtml() {
      var r = (tp.rep && typeof tp.rep === 'object') ? tp.rep : { unit: 'week', n: 1, wk: [new Date().getDay()] };
      var unitSel = [['day', '天'], ['week', '周'], ['month', '月'], ['year', '年']].map(function (u) {
        return '<option value="' + u[0] + '"' + ((r.unit || 'week') === u[0] ? ' selected' : '') + '>' + u[1] + '</option>';
      }).join('');
      return headHtml('自定义重复') +
        '<div class="tp-tip">自定义间隔：每 N 天/周/月/年重复一次</div>' +
        '<div class="tp-custom">每 <input type="number" id="tpN" min="1" max="30" value="' + (r.n || 1) + '">' +
        '<select id="tpUnit">' + unitSel + '</select></div>' +
        '<div id="tpCustomWk">' + ((r.unit || 'week') === 'week' ? wkChips(r.wk) : '') + '</div>' +
        '<div class="tp-acts"><button type="button" id="tpCustomOk" class="btn primary block">确定</button></div>';
    }
    // 提醒设置页（按飞牛端截图：是否提醒开关 + 最多 3 个提醒 chips + 取消/保存；
    // rwc = 提醒页工作副本 {on, list}，保存写回 tp.remind，取消/返回丢弃。
    // 开关与选择独立：关 = chips 置灰；开 = 可多选（点灰 chip 直接开启并选中），
    // 空选保存 = 不提醒。上限 3 个，超出 toast 拒绝。
    var rwc = null;
    // 原生提醒环境提示行（2026-12-31）：通知权限被拒 / 精确闹钟未授权 / 电池优化未加白 /
    //   通知渠道被关闭时给出原因与设置入口，不主动反复弹窗；电池策略说明常驻（部分国产 ROM
    //   后台杀进程后到点不送通知，如实告知避免「设置了却没响」的困惑）；
    //   无 AndroidBridge（NAS 网页端）不显示，网页端由浏览器 Notification 兜底
    function remindEnvHint() {
      if (!(window.AndroidBridge && AndroidBridge.reminderEnv)) return '';
      var rows = '';
      if (localStorage.getItem('mt_notif_perm') === 'denied') {
        rows += '<div class="tp-warn">系统通知权限已被拒绝，提醒不会弹出。<button type="button" id="tpNotifSet">去开启通知</button></div>';
      }
      if (localStorage.getItem('mt_channel') === 'off') {
        rows += '<div class="tp-warn">「事项提醒」通知渠道已被关闭，提醒不会弹出。<button type="button" id="tpNotifSet2">去开启渠道</button></div>';
      }
      if (localStorage.getItem('mt_battery_ok') === '0') {
        rows += '<div class="tp-warn">本应用未加入电池优化白名单，后台/杀进程后提醒可能被系统拦截。<button type="button" id="tpBatterySet">去加白</button></div>';
      }
      if (localStorage.getItem('mt_alarm_exact') === '0') {
        rows += '<div class="tp-warn">未授权「闹钟和提醒」，到点可能延迟数分钟。<button type="button" id="tpExactSet">去授权</button></div>';
      }
      rows += '<div class="tp-tip">部分安卓机型受系统电池策略限制，后台无法保证提醒准时送达；建议允许自启动并加入电池优化白名单。</div>';
      return rows;
    }
    function remindHtml() {
      if (!rwc) rwc = { on: tp.remind.length > 0, list: tp.remind.slice() };
      return headHtml('提醒') +
        '<div class="tp-tip">到点通过系统通知提醒；最多可设置 3 个提醒。APP 关闭/重启后仍有效，开机自动恢复</div>' +
        remindEnvHint() +
        '<div class="tp-row" data-rmt="toggle">' +
        '<span class="tp-rowmain"><b>是否提醒</b></span>' +
        '<span class="tp-switch' + (rwc.on ? ' on' : '') + '"><i></i></span></div>' +
        '<div class="tp-chips">' + MT.REMIND_LEADS.map(function (lead) {
          return '<button type="button" data-rmlead="' + lead + '" class="tp-chip' +
            (rwc.list.indexOf(lead) >= 0 ? ' on' : '') + (rwc.on ? '' : ' off') + '">' +
            MT.remindLabel(lead) + '</button>';
        }).join('') + '</div>' +
        '<div class="tp-acts"><button type="button" id="tpRmCancel" class="btn">取消</button>' +
        '<button type="button" id="tpRmOk" class="btn primary">保存</button></div>';
    }
    function bindRemind(body) {
      var ns = document.getElementById('tpNotifSet');
      if (ns) ns.addEventListener('click', function () {
        try { AndroidBridge.openNotifSettings(); } catch (e) { toast('无法打开系统设置'); }
      });
      var ns2 = document.getElementById('tpNotifSet2'); // 渠道开关与应用通知同页，复用入口
      if (ns2) ns2.addEventListener('click', function () {
        try { AndroidBridge.openNotifSettings(); } catch (e) { toast('无法打开系统设置'); }
      });
      var bs = document.getElementById('tpBatterySet');
      if (bs) bs.addEventListener('click', function () {
        try { AndroidBridge.openBatterySettings(); } catch (e) { toast('无法打开系统设置'); }
      });
      var es = document.getElementById('tpExactSet');
      if (es) es.addEventListener('click', function () {
        try { AndroidBridge.openExactAlarmSettings(); } catch (e) { toast('无法打开系统设置'); }
      });
      body.querySelector('[data-rmt="toggle"]').addEventListener('click', function () {
        rwc.on = !rwc.on;
        paint();
      });
      body.querySelectorAll('[data-rmlead]').forEach(function (b) {
        b.addEventListener('click', function () {
          var lead = +b.dataset.rmlead;
          if (!rwc.on) { rwc.on = true; rwc.list = [lead]; paint(); return; } // 关着点 chip = 开启并选中
          var i = rwc.list.indexOf(lead);
          if (i >= 0) rwc.list.splice(i, 1);
          else if (rwc.list.length >= 3) { toast('最多可设置 3 个提醒'); return; }
          else rwc.list.push(lead);
          paint();
        });
      });
      document.getElementById('tpRmCancel').addEventListener('click', function () {
        rwc = null; tp.page = 'main'; paint();
      });
      document.getElementById('tpRmOk').addEventListener('click', function () {
        tp.remind = rwc.on ? rwc.list.slice().sort(function (a, b) { return a - b; }) : [];
        rwc = null; tp.page = 'main'; paint();
      });
    }
    function paint() {
      lastTimeRender = open;
      var html;
      if (tp.page === 'rep') html = repHtml();
      else if (tp.page === 'wk') html = wkHtml();
      else if (tp.page === 'custom') html = customHtml();
      else if (tp.page === 'remind') html = remindHtml();
      else html = mainHtml();
      openSheet(html);
      bindPage();
    }
    function bindPage() {
      var body = $('sheetBody');
      var back = document.getElementById('tpBack');
      if (back) back.addEventListener('click', function () {
        if (tp.page === 'main') { if (onBack) onBack(); return; }
        if (tp.page === 'remind') { rwc = null; tp.page = 'main'; paint(); return; }
        tp.page = tp.page === 'rep' ? 'main' : 'rep'; paint();
      });
      if (tp.page === 'main') { bindMain(body); return; }
      if (tp.page === 'rep') { bindRep(body); return; }
      if (tp.page === 'wk') { bindWk(body); return; }
      if (tp.page === 'remind') { bindRemind(body); return; }
      bindCustom(body);
    }
    function bindMain(body) {
      body.querySelectorAll('[data-tmode]').forEach(function (b) {
        b.addEventListener('click', function () { readInputs(); tp.tmode = b.dataset.tmode; paint(); });
      });
      body.querySelectorAll('[data-nav]').forEach(function (b) {
        b.addEventListener('click', function () {
          readInputs();
          tp.m += +b.dataset.nav; // ±1 换月 / ±12 换年
          while (tp.m < 0) { tp.m += 12; tp.y--; }
          while (tp.m > 11) { tp.m -= 12; tp.y++; }
          if (tp.y < 1900) { tp.y = 1900; tp.m = 0; }
          if (tp.y > 2199) { tp.y = 2199; tp.m = 11; }
          paint();
        });
      });
      body.querySelectorAll('[data-day]').forEach(function (b) {
        b.addEventListener('click', function () {
          readInputs();
          tp.due = tp.due === b.dataset.day ? '' : b.dataset.day;
          paint();
        });
      });
      document.getElementById('tpRepRow').addEventListener('click', function () { readInputs(); tp.page = 'rep'; paint(); });
      document.getElementById('tpRemindRow').addEventListener('click', function () {
        readInputs(); rwc = null;
        if (window.MT && MT.refreshReminderEnv) MT.refreshReminderEnv(); // 进提醒页前刷新权限/闹钟快照
        tp.page = 'remind'; paint();
      });
      $('tpClear').addEventListener('click', function () { onOk({ tmode: '', due: '', st: '', et: '', rep: '', remind: [] }); });
      $('tpOk').addEventListener('click', function () { onOk(collect()); });
    }
    function bindRep(body) {
      body.querySelectorAll('[data-repact]').forEach(function (b) {
        b.addEventListener('click', function () {
          var act = b.dataset.repact;
          if (act === 'wk') { // 任意多天：带出当前选择进多选页
            tp.wk = (tp.rep && tp.rep.wk && tp.rep.wk.slice()) || [new Date().getDay()];
            tp.page = 'wk';
          } else if (act === 'custom') {
            tp.page = 'custom';
          } else if (act === 'workday') { // 工作日 = 每周1-5（对象规则）
            tp.rep = { unit: 'week', n: 1, wk: [1, 2, 3, 4, 5] };
          } else {
            tp.rep = act === 'none' ? '' : act; // none/daily/weekly/monthly/yearly
          }
          paint();
        });
      });
    }
    function bindWk(body) {
      body.querySelectorAll('[data-wk]').forEach(function (b) {
        b.addEventListener('click', function () {
          var w = +b.dataset.wk;
          var i = tp.wk.indexOf(w);
          if (i >= 0) {
            if (tp.wk.length === 1) return; // 至少保留一天
            tp.wk.splice(i, 1);
            b.classList.remove('on');
          } else {
            tp.wk.push(w);
            b.classList.add('on');
          }
        });
      });
      document.getElementById('tpWkOk').addEventListener('click', function () {
        tp.rep = { unit: 'week', n: 1, wk: tp.wk.slice().sort(function (a, b) { return a - b; }) };
        tp.page = 'main';
        paint();
      });
    }
    function bindCustom(body) {
      var unitEl = document.getElementById('tpUnit');
      unitEl.addEventListener('change', function () {
        document.getElementById('tpCustomWk').innerHTML =
          unitEl.value === 'week' ? wkChips([new Date().getDay()]) : '';
      });
      body.querySelectorAll('[data-wk]').forEach(function (b) {
        b.addEventListener('click', function () { b.classList.toggle('on'); });
      });
      document.getElementById('tpCustomOk').addEventListener('click', function () {
        var n = Math.min(30, Math.max(1, parseInt(document.getElementById('tpN').value, 10) || 1));
        var c = { unit: unitEl.value, n: n };
        if (c.unit === 'week') {
          var wks = [];
          $('sheetBody').querySelectorAll('[data-wk].on').forEach(function (b) { wks.push(+b.dataset.wk); });
          c.wk = wks.length ? wks : [new Date().getDay()];
        }
        tp.rep = c;
        tp.page = 'main';
        paint();
      });
    }
    function collect() {
      var rep = repMode();
      if (rep === 'custom') {
        // 子页（wk/custom）确定时已写入对象规则；此处兜底旧结构
        if (!(tp.rep && typeof tp.rep === 'object')) tp.rep = { unit: 'week', n: 1, wk: [new Date().getDay()] };
      } else tp.rep = rep;
      readInputs();
      /* v1.6.6 提醒配置丢失修复：仅选时刻未选日期的一次性设置 → due 兜底为今天
       * （与四象限列表「仅时间点用今天兜底」排序口径一致）。
       * 原实现 due/rep 全空时 remind 被静默清空、remindBase 也无锚点永不排程——
       * 表现为"设置提醒成功，到点不触发，重新打开变回不提醒"。
       * 兜底后提醒有真实锚点（今天@时刻）可注册排程；时刻已过则排程按过去跳过，不延迟触发。 */
      var due = tp.due;
      if (!due && tp.tmode !== 'allday' && (tp.st || tp.et) && !tp.rep) due = S.todayStr();
      return {
        tmode: tp.tmode, due: due,
        st: tp.tmode === 'allday' ? '' : (tp.st || ''),
        et: tp.tmode === 'range' ? (tp.et || '') : '',
        rep: tp.rep,
        remind: (due || tp.rep) ? tp.remind.slice() : [] // 无日期也无重复 = 无提醒锚点，一并清空
      };
    }
    function open() { tp.page = 'main'; paint(); }
    open();
    ensureLunar(); // 首次打开触发懒加载；脚本就绪后经 lastTimeRender 重绘补农历
  }

  /* ---------- 快速记录面板（四象限小组件「＋」/页面 FAB 共用，参考截图底部弹层） ----------
   * 输入「把事情记录下来~」+ 角色/时间/象限入口 + 语音输入 + 四象限选择列表；
   * 保存到第一个清单（无清单自动建「快捷添加」），时间/重复经时间选择面板设置。
   */
  function sheetAddQuadItem(q0) {
    if (!S.lists.length) S.listAdd('快捷添加', '📋');
    var lid = S.lists[0].id;
    var qa = {
      q: [0, 1, 2, 3].indexOf(q0) >= 0 ? q0 : 1,
      roleId: '', time: null, page: 'main', text: ''
    };
    function roleName(id) {
      var r = id ? S.role(id) : null;
      return (r && !r.del) ? r.name : '未分配';
    }
    function quadBtns() {
      return '<div class="quad-chips qa-quads">' + QUADS.map(function (qd) {
        return '<button type="button" data-q="' + qd.q + '" class="qchip q' + qd.q + (qa.q === qd.q ? ' on' : '') + '">' +
          qd.num + ' · ' + esc(S.quadTitle(qd.q)) + (qa.q === qd.q ? ' ✓' : '') + '</button>';
      }).join('') + '</div>';
    }
    function entriesHtml() {
      var line = qa.time && window.MT.fmtTimeLine ? MT.fmtTimeLine(qa.time, S.todayStr()) : '';
      return '<div class="qa-entries">' +
        '<button type="button" data-ent="role"><span>👤</span><b>' + esc(roleName(qa.roleId)) + '</b></button>' +
        '<button type="button" data-ent="time"><span>🕐</span><b>' + (line ? esc(line) : '设置时间') + '</b></button>' +
        '<button type="button" data-ent="quad"><span>🎯</span><b>' + esc(S.quadTitle(qa.q)) + '</b></button>' +
        '</div>';
    }
    function mainHtml() {
      var noRole = S.rolesActive(false).length === 0;
      return '<div class="f-title">快速记录</div>' +
        '<div class="qa-inputrow">' +
        '<input id="qaText" class="f-input" maxlength="100" placeholder="把事情记录下来~" autocomplete="off" value="' + esc(qa.text) + '">' +
        (window.webkitSpeechRecognition ? '<button type="button" id="qaMic" class="qa-mic" title="语音输入">🎤</button>' : '') +
        '</div>' +
        entriesHtml() +
        '<div class="f-field"><label>四象限 · 重要程度</label>' + quadBtns() + '</div>' +
        (noRole ? '<div class="qa-tip">还没有角色：可先存「未分配」，或到首页 → 设置 → 角色管理 新增</div>' : '') +
        '<button id="qaSave" class="btn primary block f-submit">保存到「' + esc(S.list(lid).name) + '」</button>' +
        '<div class="qa-foot">备注 / 换清单等在条目详情里补充；保存后立即同步桌面小组件</div>';
    }
    function saveItem() {
      var t = qa.text.trim();
      if (!t) { toast('先写下要做的事~'); return; }
      S.itemAdd(lid, t, qa.q, qa.roleId);
      if (qa.time) {
        var l = S.list(lid);
        if (l && l.items.length) S.itemSetTime(lid, l.items[l.items.length - 1].id, qa.time);
      }
      qa.text = '';
      paint();
      var input = document.getElementById('qaText');
      if (input) input.focus();
      toast('已添加到「' + S.quadTitle(qa.q) + '」');
    }
    function bindMain() {
      var body = $('sheetBody');
      var input = document.getElementById('qaText');
      if (input) {
        input.addEventListener('input', function () { qa.text = this.value; });
        input.addEventListener('keydown', function (e) { if (e.key === 'Enter') saveItem(); });
        input.focus();
      }
      body.querySelectorAll('[data-q]').forEach(function (b) {
        b.addEventListener('click', function () { qa.q = +b.dataset.q; paint(); });
      });
      body.querySelectorAll('[data-ent]').forEach(function (b) {
        b.addEventListener('click', function () { qa.page = b.dataset.ent; paint(); });
      });
      var mic = document.getElementById('qaMic');
      if (mic) {
        mic.addEventListener('click', function () {
          try {
            var rec = new webkitSpeechRecognition();
            rec.lang = 'zh-CN';
            rec.onresult = function (ev) {
              var t = (ev.results[0] && ev.results[0][0] && ev.results[0][0].transcript) || '';
              qa.text = (qa.text + t).slice(0, 100);
              var el = document.getElementById('qaText');
              if (el) el.value = qa.text;
            };
            rec.onerror = function () { toast('语音识别不可用，请手动输入'); };
            rec.onend = function () { mic.textContent = '🎤'; };
            mic.textContent = '🔴';
            rec.start();
          } catch (e) { toast('语音识别不可用，请手动输入'); }
        });
      }
      $('qaSave').addEventListener('click', saveItem);
    }
    function paint() {
      if (qa.page === 'role') {
        openSheet('<div class="tp-head"><button type="button" id="qaBack" class="tp-back">‹ 返回</button><b>选择角色</b><span class="tp-back ph"></span></div>' +
          rolePickHtml(qa.roleId) +
          (S.rolesActive(false).length ? '' : '<div class="qa-tip">角色在首页 → 设置 → 角色管理 中统一维护</div>'));
        $('qaBack').addEventListener('click', function () { qa.page = 'main'; paint(); });
        $('sheetBody').querySelectorAll('[data-rid]').forEach(function (b) {
          b.addEventListener('click', function () { qa.roleId = b.dataset.rid; qa.page = 'main'; paint(); });
        });
      } else if (qa.page === 'quad') {
        openSheet('<div class="tp-head"><button type="button" id="qaBack" class="tp-back">‹ 返回</button><b>选择象限</b><span class="tp-back ph"></span></div>' +
          '<div class="quad-menu">' + QUADS.map(function (qd) {
            return '<button type="button" data-q="' + qd.q + '" class="qm-btn q' + qd.q + (qa.q === qd.q ? ' cur' : '') + '">' +
              qd.num + ' ' + esc(S.quadTitle(qd.q)) + (qa.q === qd.q ? ' · 当前' : '') + '</button>';
          }).join('') + '</div>');
        $('qaBack').addEventListener('click', function () { qa.page = 'main'; paint(); });
        $('sheetBody').querySelectorAll('[data-q]').forEach(function (b) {
          b.addEventListener('click', function () { qa.q = +b.dataset.q; qa.page = 'main'; paint(); });
        });
      } else if (qa.page === 'time') {
        openTimePanel(qa.time || {}, function (t) {
          qa.time = (t.tmode || t.due || t.rep) ? t : null;
          qa.page = 'main';
          paint();
        }, function () { qa.page = 'main'; paint(); });
      } else {
        openSheet(mainHtml());
        bindMain();
      }
    }
    paint();
  }

  function sheetEditItem(lid, iid) {
    var l = S.list(lid);
    var it = null;
    if (l) l.items.forEach(function (x) { if (x.id === iid) it = x; });
    if (!it) return;
    var curQ = [0, 1, 2, 3].indexOf(it.q) >= 0 ? it.q : 1;
    var line = window.MT.fmtTimeLine ? MT.fmtTimeLine(it, S.todayStr()) : '';
    /* v1.6.6 回显增强：时间按钮带出提醒状态（此前只显示时间行，设了提醒也看不见，
     * 用户误以为"配置被重置"） */
    var remindTxt = (window.MT && Array.isArray(it.remind) && it.remind.length)
      ? (line ? ' · ' : '') + '⏰ ' + it.remind.map(MT.remindLabel).join('、') : '';
    // v1.6.7 回显过期状态：锚点已过未完成 → 时间按钮前缀「⚠已过期」，进详情即可见
    var ovPre = (window.MT.remindState && MT.remindState(it) === 'overdue') ? '⚠已过期 · ' : '';
    openSheet(
      '<div class="f-title">编辑条目</div>' +
      '<div class="f-field"><input id="fText" class="f-input" maxlength="100" value="' + esc(it.text) + '"></div>' +
      '<div class="f-field"><label>时间 / 重复</label>' +
      '<button type="button" id="eiTime" class="btn block ei-time' + (line || remindTxt ? '' : ' muted') + '">' +
      (line || remindTxt ? esc(ovPre + line + remindTxt) : '未设置 · 点击设置') + '</button></div>' +
      '<div class="f-field"><label>象限</label>' + quadChips(curQ) + '</div>' +
      '<div class="f-field"><label>角色</label>' + rolePickHtml(it.roleId) + '</div>' +
      '<div class="f-acts2"><button id="fToggle" class="btn">' + (it.done ? '标为未完成' : '标为已完成') + '</button>' +
      '<button id="fDel" class="btn danger">删除</button></div>' +
      '<button id="fSave" class="btn primary block f-submit">保存</button>'
    );
    var picked = curQ, pickedRole = it.roleId || '';
    function reOpen() { sheetEditItem(lid, iid); } // 时间面板返回/确定后重读条目重绘
    $('eiTime').addEventListener('click', function () {
      openTimePanel(
        { tmode: it.tmode, due: it.due, st: it.st, et: it.et, rep: it.rep, remind: it.remind },
        function (t) {
          S.itemSetTime(lid, iid, (t.tmode || t.due || t.rep) ? t : null);
          reOpen();
          // 提醒保存成功轻提示（2026-12-31）：设了提醒给明确确认，避免「不知道有没有设置上」
          toast(t.remind && t.remind.length ? '时间已更新 · 提醒已设置 ⏰' : '时间已更新');
        },
        reOpen
      );
    });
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
      closeSheet();
      toast('已保存');
    });
    $('fToggle').addEventListener('click', function () {
      toggleItemHint(lid, iid);
      closeSheet();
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

  /* ---------- 角色（全局角色体系，2026-12-28 起） ---------- */
  // 角色已上提全局（首页 → 设置 → 角色管理）；模块内只读查看，新增/改名/停用/删除/排序
  // 统一在首页设置维护，改名后条目快照由 store 的 XJRoles 订阅自动刷新。
  function sheetRoles() {
    var roles = S.rolesActive(true);
    var html = '<div class="f-title">待办角色（全局成员）</div>' +
      '<div class="f-sub">角色已升级为全局统一管理：在<b>首页 → 设置 → 角色管理</b>中新增、改名、停用与删除，所有模块同步生效。</div>' +
      '<div class="role-list">';
    if (!roles.length) html += '<div class="role-empty">还没有角色，去首页设置的「角色管理」添加</div>';
    roles.forEach(function (r) {
      var n = S.itemCountByRole(r.id);
      html += '<div class="role-row" data-rid="' + r.id + '">' +
        '<i class="rp-dot" style="background:' + r.color + '"></i>' +
        '<span class="rr-main"><b>' + esc(r.name) + '</b>' +
        '<i>' + n + ' 条待办' + (r.on ? '' : ' · 已停用') + '</i></span>' +
        '</div>';
    });
    html += '</div><button id="fCloseRoles" class="btn block">关闭</button>';
    openSheet(html);
    $('sheetBody').addEventListener('click', function (e) {
      if (e.target.closest('#fCloseRoles')) closeSheet();
    });
  }

  /* ---------- 提醒调度日志（2026-12-31 提醒修复）----------
   * 读取原生 reminder_log.json 最近记录（环形 ≤200 条），排查「权限已开但没弹通知」：
   * set=全量下发 reg=已注册 skip=过期跳过 fire=到期触发 ok=通知已发
   * fail=失败(info=原因) cancel=撤销旧任务。
   * 仅 APP 内可用（无桥环境入口卡片整个隐藏）；一次全量重排会写多条 reg，属预期。
   * 有 reg 无 fire/ok = 闹钟没响（多为电池策略拦截）；fire 有 ok 无 = 触发了但通知没发出。
   */
  function sheetRemindLog() {
    var arr = [];
    try { arr = JSON.parse(AndroidBridge.reminderLog() || '[]'); } catch (e) { arr = []; }
    var TYPE = {
      set: ['下发', '#7AA2E8'], reg: ['注册', '#3FAE78'], skip: ['过期跳', '#999'],
      fire: ['到期触发', '#7AA2E8'], ok: ['已触发', '#3FAE78'],
      fail: ['失败', '#E0604A'], cancel: ['撤销', '#E0A34A']
    };
    function fmtTs(ts) {
      var d = new Date(ts);
      function p(x) { x = String(x); return x.length < 2 ? '0' + x : x; }
      return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    }
    var rows = '';
    // 日志自带事项内容（v2.6.6 Java 埋点带 title）；旧条目/缺失时回退 id 反查（id = lid_iid_lead[_ts]）
    function itemTextOf(rid) {
      var pp = String(rid || '').split('_');
      if (pp.length < 2) return '';
      var lid = pp[0], iid = pp[1], text = '';
      S.lists.some(function (l) {
        if (l.id !== lid) return false;
        return l.items.some(function (x) { if (x.id === iid) { text = x.text; return true; } return false; });
      });
      return text;
    }
    arr.slice(-50).reverse().forEach(function (o) { // 最近 50 条，最新在上
      var ty = TYPE[o.t] || [o.t || '?', '#999'];
      var txt = o.title || itemTextOf(o.id);
      var subs = [];
      if (!o.title && txt && o.id) subs.push(o.id);
      if (o.at) subs.push('提醒@' + fmtTs(o.at));
      if (o.info) subs.push(String(o.info));
      rows += '<div class="rl-row"><span class="rl-t">' + fmtTs(o.ts) + '</span>' +
        '<span class="rl-badge" style="background:' + ty[1] + '">' + esc(ty[0]) + '</span>' +
        '<span class="rl-main">' + esc(txt || o.id || '—') +
        (subs.length ? '<i>' + esc(subs.join(' · ')) + '</i>' : '') + '</span></div>';
    });
    // 环境快照（v2.6.6）：通知权限/精确闹钟/电池白名单/通知渠道——「不触发」的环境因素一眼可见
    var env = '';
    try { env = (window.AndroidBridge && AndroidBridge.reminderEnv) ? AndroidBridge.reminderEnv() : ''; } catch (e2) { env = ''; }
    var envHtml = '';
    if (env) {
      try {
        var ev = JSON.parse(env);
        function yn(v) { return v ? '✓' : '✕'; }
        var parts = [
          '通知权限 ' + (ev.notif === 'granted' ? '✓' : '✕ 未授权'),
          '精确闹钟 ' + yn(ev.exact),
          '电池白名单 ' + yn(ev.battery),
          '通知渠道 ' + (ev.channel === 'on' ? '✓' : ev.channel === 'off' ? '✕ 已关闭' : '—')
        ];
        envHtml = '<div class="f-sub" style="margin:0 14px 8px">环境自查：' + esc(parts.join(' · ')) +
          (ev.notif !== 'granted' || !ev.battery || ev.channel === 'off' || !ev.exact
            ? '　（✕ 项是提醒不触发的常见原因，去「提醒设置」逐项修复）' : '') + '</div>';
      } catch (e3) { /* 环境解析失败不挡日志列表 */ }
    }
    if (!rows) rows = '<div class="f-sub">暂无调度记录：给事项设一个提醒后回来看；' +
      '若一直为空，请确认 APP 已升级到 2.1.17+（旧版本无日志能力），' +
      '或在桌面小组件快捷新增后先打开一次主应用完成首次注册</div>';
    openSheet('<div class="f-title">提醒调度日志</div>' + envHtml +
      '<div class="f-sub" style="margin:0 14px 8px">最近 50 条（新→旧）。reg=注册 fire=到期触发 ok=通知已发 ' +
      'fail=失败原因 skip=过期跳过；有 reg 无 fire/ok = 闹钟没触发（多为电池策略拦截）</div>' +
      '<div class="rl-list">' + rows + '</div>' +
      '<button id="fCloseLog" class="btn block">关闭</button>');
    $('sheetBody').addEventListener('click', function (e) {
      if (e.target.closest('#fCloseLog')) closeSheet();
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
      else if (state.tab === 'quad') sheetAddQuadItem(1); // 默认预选「重要不紧急」，可在表单里换象限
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
        toggleItemHint(lid, row.dataset.iid);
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

    // 四象限页：点标题/✎ 编辑（名称/颜色/位置/启停）；点 ＋ 快捷新增；停用象限点击恢复；
    // 条目点圆圈仅切换完成（不触发跳转），点标题/时间行进详情编辑（需求七）
    $('quadWrap').addEventListener('click', function (e) {
      var t = e.target.closest('.qc-name,.qc-edit');
      if (t) { sheetEditQuadTitle(+t.dataset.q); return; }
      var qa = e.target.closest('.qc-add');
      if (qa) { sheetAddQuadItem(+qa.dataset.qadd); return; }
      var on = e.target.closest('[data-qon]');
      if (on) { S.quadMetaSet(+on.dataset.qon, { on: 1 }); toast('象限已启用'); return; }
      var row = e.target.closest('.q-row');
      if (!row) return;
      if (e.target.closest('[data-act="qtoggle"]')) toggleItemHint(row.dataset.lid, row.dataset.iid);
      else sheetEditItem(row.dataset.lid, row.dataset.iid);
    });

    // 我的页
    $('opHome').addEventListener('click', function () {
      if (window.XJ) location.href = '../../index.html';
    });
    $('opRoles').addEventListener('click', sheetRoles);
    $('opRemindLog').addEventListener('click', sheetRemindLog);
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
    S.onQuota = function () { toast('存储空间不足，最新修改可能未保存'); }; // 写入失败提示（需求四.5）
    // 供小组件桥（widget-bridge.js）复用的页面能力：快捷新增 / 条目详情 / 切四象限页
    window.MT.ui = {
      quickAddQuad: sheetAddQuadItem,
      editItem: function (tid) {
        var loc = null;
        S.lists.forEach(function (l) {
          l.items.forEach(function (x) { if (x.id === tid) loc = { lid: l.id, iid: x.id }; });
        });
        if (loc) sheetEditItem(loc.lid, loc.iid);
        else toast('该待办不存在或已删除');
      },
      openQuad: function () { state.tab = 'quad'; render(); }
    };
    if (window.XJSync) {
      window.XJSync.onChange = render;
      window.XJSync.init();
    }
    // 回前台/聚焦：先从 localStorage 重载 store（桌面快捷新增弹窗与本页同进程不同 WebView，
    // 弹窗写入只有 reload 才可见），再重绘——修复「组件＋新增后 APP 页看不到新条目」
    window.addEventListener('focus', function () { if (S.reload) S.reload(); render(); });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) { if (S.reload) S.reload(); render(); }
    });
    startRemindPoll();
    notifyMissedReminders();
    quadOverdueWatch(); // 四象限过期红实时巡检（v2.7.0，见函数头注释）
  }

  /* ---------- 错过提醒补提示（2026-12-31）----------
   * 原生闹钟对已过去的时间不排程（静默跳过）；打开页面时对过去 72h 内到点但未完成的事项
   * 做一次性聚合 toast（不补发系统通知防打扰），并计入 mt_remind_fired 防重复提示。
   * 原 24h → 72h（2026-12-31 提醒修复）：更早的过期项不再静默丢弃，隔了两天以上
   * 打开 APP 也能看到错过账单；超过 72h 的极端旧账仍丢弃（避免隔月轰炸）。
   */
  function notifyMissedReminders() {
    try {
      if (!S.reminderAlarms) return;
      var now = Date.now();
      // 含历史发生日（2026-12-31 体检）：无 due 重复任务锚点恒在未来、过期项已重排，
      // reminderAlarms 回看拿不到它们的错过发生日 → 用 reminderAlarmsIn 按天重算
      var scan = S.reminderAlarmsIn || S.reminderAlarms;
      var missed = scan.call(S, now - 72 * 864e5, now).filter(function (a) { return a.ts <= now; });
      if (!missed.length) return;
      var KEY = 'mt_remind_fired';
      var st = {};
      try { st = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { st = {}; }
      var day = new Date().toDateString();
      if (st.day !== day) st = { day: day, ids: [] };
      var pending = missed.filter(function (a) { return st.ids.indexOf(a.id) < 0; });
      if (!pending.length) return;
      pending.forEach(function (a) { st.ids.push(a.id); });
      while (st.ids.length > 200) st.ids.shift(); // 与轮询路径同口径截断，防长期膨胀
      try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) { /* 配额满忽略 */ }
      var first = pending[0] ? pending[0].title : '';
      toast('⏰ 有 ' + pending.length + ' 条错过的提醒：' + first + (pending.length > 1 ? ' 等' : ''), 5000);
    } catch (e) { /* 静默 */ }
  }

  /* ---------- 提醒轮询兜底（NAS 网页端 / 普通浏览器）----------
   * APP 内由原生 AlarmManager 系统通知负责（store.scheduleReminders 经 AndroidBridge 下发），
   * 此处只在无 AndroidBridge.setReminders 的环境生效：页面开着时每 20s 扫一次，
   * 到点（2 分钟窗口内）toast 提示并尝试浏览器 Notification；已触发 id 记当天防重。
   */
  function startRemindPoll() {
    if (!S.reminderAlarms) return;
    if (window.AndroidBridge && AndroidBridge.setReminders) return; // APP 内走系统通知
    var KEY = 'mt_remind_fired';
    function check() {
      try {
        var now = Date.now();
        var fresh = S.reminderAlarms(now - 120000).filter(function (a) {
          return a.ts <= now; // 回看 2 分钟：页面开着时刚过点的 toast 提示（不补更久旧账）
        });
        if (!fresh.length) return;
        var st = {};
        try { st = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { st = {}; }
        var day = new Date().toDateString();
        if (st.day !== day) st = { day: day, ids: [] };
        var pending = fresh.filter(function (a) { return st.ids.indexOf(a.id) < 0; });
        if (!pending.length) return;
        pending.forEach(function (a) {
          st.ids.push(a.id);
          toast('⏰ ' + a.title + '（' + a.body + '）', 4000);
        });
        while (st.ids.length > 200) st.ids.shift();
        localStorage.setItem(KEY, JSON.stringify(st));
        if (window.Notification) {
          if (Notification.permission === 'granted') {
            pending.forEach(function (a) {
              try { new Notification(a.title, { body: a.body, tag: a.id }); } catch (e) { /* 忽略 */ }
            });
          } else if (Notification.permission === 'default') {
            Notification.requestPermission();
          }
        }
      } catch (e) { /* 轮询异常静默 */ }
    }
    setInterval(check, 20000);
    setTimeout(check, 1500);
  }

  /* ---------- 四象限过期红实时巡检（v2.7.0，v2.8.0 加强）----------
   * remindState 是渲染时纯时间推导：页面停留时跨过提醒时刻或跨天，没有任何数据变更事件
   * 会触发重绘，时间行的红色不会自己出现。这里 15s 扫一次四象限当前视图的过期签名
   * （当天日期 + 视图档 + 各条目 done/overdue 归类），变化才整页重绘——平时零开销，
   * 也绝不打断输入中的弹层（sheet 是独立浮层，不受主区重绘影响）；
   * 切回前台/窗口获得焦点时立即补扫一次（防后台定时器被冻结错过跨点）。
   * render() 内已有 XJWidget.push()，重绘同时重建小组件快照，页面/组件同步生效。 */
  function quadOverdueWatch() {
    var lastSig = null;
    function scan() {
      try {
        if (state.tab !== 'quad' || document.visibilityState !== 'visible') return;
        var doneView = state.quadView === 'done';
        var sig = S.todayStr() + '|' + state.quadView + '|' + (state.roleQuad || '') + '|';
        var agg = S.quadrantItems(state.roleQuad, doneView);
        [0, 1, 2, 3].forEach(function (q) {
          agg[q].forEach(function (r) {
            sig += r.item.done ? 'D' : (window.MT.remindState && MT.remindState(r.item) === 'overdue' ? 'O' : 'W');
          });
          sig += '|';
        });
        if (lastSig === null) { lastSig = sig; return; } // 首轮记基线，避免开页多余重绘
        if (sig !== lastSig) { lastSig = sig; render(); }
      } catch (e) { /* 轮询异常静默 */ }
    }
    setInterval(scan, 15000);
    setTimeout(scan, 1500);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') scan();
    });
    window.addEventListener('focus', scan);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
