/* ===== memo-todo · 桌面小组件桥（req9.2/9.3，2026-12-27）=====
 * 深链入口（小组件 → MainActivity → index.html?wt=...）：
 *   wt=toggle&tid=<id>   勾选/取消待办（组件行点击），toast 后留在当前页
 *   wt=add [&q=0..3]     快捷新增（可填标题/角色/象限/截止日）
 *   wt=cfg               待办小组件设置（角色/已完成/透明度/数量/排序/截止时间）
 *   wt=quadadd&q=0..3    四象限快捷新增（预设象限）
 *   wt=quadcfg           四象限小组件设置
 *   wt=quad / wt=list    打开四象限/清单页（app.js 默认行为，无需处理）
 * 配置存 localStorage xj_widget_cfg（结构与 mini-family/js/widget-data.js 契约一致），
 * 保存后 XJWidget.push() 立即刷新桌面；ES5、无框架依赖、不侵入 app.js。
 */
(function () {
  'use strict';

  function qp(k) {
    var m = new RegExp('(?:^|[?&])' + k + '=([^&]*)').exec(location.search || '');
    return m ? decodeURIComponent(m[1]) : '';
  }
  var WT = qp('wt');
  if (!WT) return; // 普通打开：不注入任何行为

  var S = window.MT && MT.store;
  var toastTimer = null;

  function toast(msg) {
    var t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2000);
  }

  function readJSON(key, fb) {
    try {
      var r = localStorage.getItem(key);
      return r ? JSON.parse(r) : fb;
    } catch (e) { return fb; }
  }
  function writeJSON(key, v) {
    try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { toast('保存失败：本地存储不可写'); }
  }

  // ---------- 组件配置（与 widget-data.js WCFG_DEF 同源；缺失字段落默认值） ----------
  var WCFG_DEF = {
    todo: { role: 'all', showDone: false, count: 6, sort: 'due', showDue: true, opacity: 3 },
    quad: { role: 'all', showDone: false, count: 6, q: 0, sort: 'due', showDue: true, opacity: 3 }
  };
  function cfg(sec) {
    var all = readJSON('xj_widget_cfg', null) || {};
    var cur = all[sec] || {};
    var out = {}, v;
    for (var k in WCFG_DEF[sec]) {
      v = cur[k];
      out[k] = (v === undefined || v === null || v === '') ? WCFG_DEF[sec][k] : v;
    }
    return out;
  }
  function saveCfg(sec, patch) {
    var all = readJSON('xj_widget_cfg', null) || {};
    all[sec] = Object.assign({}, all[sec] || {}, patch);
    writeJSON('xj_widget_cfg', all);
    if (window.XJWidget && XJWidget.push) XJWidget.push(); // 立即刷新桌面
  }

  function roleOptions() {
    // [{id:'', name:'未分配'}] + 启用角色（mt_roles_v1：{id,name,del,on}）
    var out = [{ id: '', name: '未分配' }];
    var roles = readJSON('mt_roles_v1', []) || [];
    roles.forEach(function (r) {
      if (r && r.name && !r.del) out.push({ id: r.id, name: r.name });
    });
    return out;
  }
  function quadTitle(q) {
    var cfgs = readJSON('mt_quad_v1', null);
    if (cfgs && cfgs[q] && cfgs[q].name) return cfgs[q].name;
    return ['重要且紧急', '重要不紧急', '紧急不重要', '不紧急不重要'][q];
  }

  // ---------- 自绘弹层（不依赖 app.js 的 sheet，避免耦合） ----------
  function openOverlay(title, bodyHtml, onSave) {
    var mask = document.createElement('div');
    mask.className = 'wtb-mask';
    mask.innerHTML =
      '<div class="wtb-sheet" role="dialog">' +
      '<div class="wtb-head"><span>' + esc(title) + '</span><button type="button" class="wtb-x">✕</button></div>' +
      '<div class="wtb-body">' + bodyHtml + '</div>' +
      '<div class="wtb-foot"><button type="button" class="wtb-cancel">取消</button>' +
      '<button type="button" class="wtb-save">保存</button></div>' +
      '</div>';
    document.body.appendChild(mask);
    function close() { mask.remove(); }
    mask.querySelector('.wtb-x').addEventListener('click', close);
    mask.querySelector('.wtb-cancel').addEventListener('click', close);
    mask.querySelector('.wtb-save').addEventListener('click', function () {
      if (onSave(close) !== false) close();
    });
    mask.addEventListener('click', function (e) { if (e.target === mask) close(); });
    return mask;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ---------- 快捷新增（精简表单：标题/角色/象限/截止日；优先级与详情补充走完整编辑页） ----------
  function quickAdd(presetQ) {
    if (!S) { toast('应用尚未就绪，请稍后再试'); return; }
    var roles = roleOptions();
    var q = Math.min(3, Math.max(0, parseInt(presetQ, 10) || 0));
    var roleSel = roles.map(function (r) {
      return '<option value="' + esc(r.id) + '">' + esc(r.name) + '</option>';
    }).join('');
    var quadSel = [0, 1, 2, 3].map(function (i) {
      return '<option value="' + i + '"' + (i === q ? ' selected' : '') + '>' + esc(i + 1) + ' · ' + esc(quadTitle(i)) + '</option>';
    }).join('');
    var today = new Date();
    var todayStr = today.getFullYear() + '-' + pad(today.getMonth() + 1) + '-' + pad(today.getDate());
    function pad(n) { return n < 10 ? '0' + n : '' + n; }
    openOverlay('快捷新增待办',
      '<div class="wtb-field"><label>标题 *</label>' +
      '<input id="wtb-title" type="text" maxlength="60" placeholder="要做什么？第一行即标题"></div>' +
      '<div class="wtb-row2">' +
      '<div class="wtb-field"><label>象限</label><select id="wtb-q">' + quadSel + '</select></div>' +
      '<div class="wtb-field"><label>角色</label><select id="wtb-role"><option value="">未分配</option>' + roleSel + '</select></div>' +
      '</div>' +
      '<div class="wtb-field"><label>截止日（可空）</label><input id="wtb-due" type="date" min="2000-01-01"></div>' +
      '<div class="wtb-tip">优先级、备注等进应用后在详情里补充</div>',
      function (close) {
        var title = (document.getElementById('wtb-title').value || '').trim();
        if (!title) { toast('请先填写标题'); return false; }
        var qv = parseInt(document.getElementById('wtb-q').value, 10) || 0;
        var roleId = document.getElementById('wtb-role').value;
        var due = document.getElementById('wtb-due').value || '';
        var target = S.lists.length ? S.lists[0].id : S.listAdd('快捷添加', '📋');
        S.itemAdd(target, title, qv, roleId, due); // 角色快照由 resolveRole 处理
        toast('已添加到「' + quadTitle(qv) + '」');
        if (window.XJWidget && XJWidget.push) XJWidget.push();
      });
    var t = document.getElementById('wtb-title');
    if (t) t.focus();
  }

  // ---------- 组件设置 ----------
  function widgetSettings(sec) {
    var c = cfg(sec);
    var isQuad = sec === 'quad';
    var roles = roleOptions();
    var roleSel = '<option value="all"' + (c.role === 'all' ? ' selected' : '') + '>全部角色</option>' +
      '<option value="__none__"' + (c.role === '__none__' ? ' selected' : '') + '>仅未分配</option>' +
      roles.map(function (r) {
        return '<option value="' + esc(r.id) + '"' + (c.role === r.id ? ' selected' : '') + '>' + esc(r.name) + '</option>';
      }).join('');
    var countSel = [3, 4, 5, 6, 7, 8, 9, 10].map(function (n) {
      return '<option value="' + n + '"' + (parseInt(c.count, 10) === n ? ' selected' : '') + '>' + n + ' 条</option>';
    }).join('');
    var sortSel = '<option value="due"' + (c.sort === 'due' ? ' selected' : '') + '>截止日优先</option>' +
      '<option value="default"' + (c.sort === 'default' ? ' selected' : '') + '>添加顺序</option>';
    var opaSel = '<option value="1"' + (parseInt(c.opacity, 10) === 1 ? ' selected' : '') + '>较透（15%）</option>' +
      '<option value="2"' + (parseInt(c.opacity, 10) === 2 ? ' selected' : '') + '>中（45%）</option>' +
      '<option value="3"' + (parseInt(c.opacity, 10) === 3 ? ' selected' : '') + '>较低（70%）</option>' +
      '<option value="4"' + (parseInt(c.opacity, 10) === 4 ? ' selected' : '') + '>不透明</option>';
    var quadSel = isQuad ? ('<div class="wtb-field"><label>展示象限</label><select id="wtb-set-q">' +
      [0, 1, 2, 3].map(function (i) {
        return '<option value="' + i + '"' + (parseInt(c.q, 10) === i ? ' selected' : '') + '>' + esc(i + 1) + ' · ' + esc(quadTitle(i)) + '</option>';
      }).join('') + '</select></div>') : '';
    openOverlay(isQuad ? '四象限组件设置' : '待办组件设置',
      '<div class="wtb-field"><label>角色筛选</label><select id="wtb-set-role">' + roleSel + '</select></div>' +
      quadSel +
      '<label class="wtb-switch"><input id="wtb-set-done" type="checkbox"' + (c.showDone ? ' checked' : '') + '><span>显示已完成事项</span></label>' +
      '<label class="wtb-switch"><input id="wtb-set-due" type="checkbox"' + (c.showDue ? ' checked' : '') + '><span>显示截止时间</span></label>' +
      '<div class="wtb-field"><label>显示数量</label><select id="wtb-set-count">' + countSel + '</select></div>' +
      '<div class="wtb-field"><label>排序方式</label><select id="wtb-set-sort">' + sortSel + '</select></div>' +
      '<div class="wtb-field"><label>组件透明度</label><select id="wtb-set-opa">' + opaSel + '</select></div>' +
      '<div class="wtb-tip">保存后桌面组件立即生效；不同尺寸组件共用本配置</div>',
      function () {
        saveCfg(sec, {
          role: document.getElementById('wtb-set-role').value,
          showDone: document.getElementById('wtb-set-done').checked,
          showDue: document.getElementById('wtb-set-due').checked,
          count: parseInt(document.getElementById('wtb-set-count').value, 10) || 6,
          sort: document.getElementById('wtb-set-sort').value,
          opacity: parseInt(document.getElementById('wtb-set-opa').value, 10) || 3,
          q: isQuad ? (parseInt(document.getElementById('wtb-set-q').value, 10) || 0) : undefined
        });
        toast('已保存，桌面组件将更新');
      });
  }

  // ---------- 勾选/取消 ----------
  function doToggle(tid) {
    if (!S) { toast('应用尚未就绪，请稍后再试'); return; }
    var hit = null, listId = '';
    S.lists.forEach(function (l) {
      if (hit) return;
      (l.items || []).forEach(function (it) {
        if (!hit && it.id === tid) { hit = it; listId = l.id; }
      });
    });
    if (!hit) { toast('该待办不存在（可能已被删除）'); return; }
    var wasDone = !!hit.done;
    S.itemToggle(listId, tid);
    toast(wasDone ? '已取消完成' : '已完成 ✔');
    if (window.XJWidget && XJWidget.push) XJWidget.push();
  }

  // ---------- 样式（沿用模块主题变量，暗夜自动适配） ----------
  var css = document.createElement('style');
  css.textContent =
    '.wtb-mask{position:fixed;inset:0;background:rgba(20,30,24,.45);z-index:999;display:flex;align-items:flex-end;justify-content:center}' +
    '.wtb-sheet{width:100%;max-width:420px;background:var(--surface,#fcfefa);color:var(--ink,#25332b);border-radius:20px 20px 0 0;padding:16px 16px max(16px,env(safe-area-inset-bottom));box-shadow:var(--shadow,0 6px 24px rgba(38,68,54,.10));max-height:82vh;overflow-y:auto}' +
    '.wtb-head{display:flex;align-items:center;justify-content:space-between;font-size:15px;font-weight:600;margin-bottom:10px}' +
    '.wtb-x{border:none;background:none;font-size:15px;color:var(--muted,#8fa096);padding:4px 6px}' +
    '.wtb-body{display:flex;flex-direction:column;gap:10px}' +
    '.wtb-field{display:flex;flex-direction:column;gap:5px}' +
    '.wtb-field label{font-size:12px;color:var(--ink-2,#5c6e63)}' +
    '.wtb-field input,.wtb-field select{border:1px solid var(--line,#dde7dd);border-radius:10px;padding:10px 12px;font-size:14px;color:var(--ink,#25332b);background:var(--bg,#eff3ec);color-scheme:inherit}' +
    '.wtb-row2{display:flex;gap:10px}.wtb-row2 .wtb-field{flex:1;min-width:0}' +
    '.wtb-switch{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--ink,#25332b);padding:4px 0}' +
    '.wtb-switch input{width:18px;height:18px;accent-color:var(--primary,#3d7f5f)}' +
    '.wtb-tip{font-size:11px;color:var(--muted,#8fa096);line-height:1.6}' +
    '.wtb-foot{display:flex;gap:10px;margin-top:14px}' +
    '.wtb-foot button{flex:1;padding:11px 0;border-radius:12px;font-size:14px;border:1px solid var(--line,#dde7dd);background:var(--bg,#eff3ec);color:var(--ink,#25332b)}' +
    '.wtb-save{background:var(--primary,#3d7f5f)!important;border-color:var(--primary,#3d7f5f)!important;color:#fff!important}';
  document.head.appendChild(css);

  // ---------- 分发 ----------
  function run() {
    switch (WT) {
      case 'toggle': doToggle(qp('tid')); break;
      case 'add': quickAdd(qp('q')); break;
      case 'cfg': widgetSettings('todo'); break;
      case 'quadadd': quickAdd(qp('q')); break;
      case 'quadcfg': widgetSettings('quad'); break;
      default: break; // list/quad：app.js 默认行为
    }
  }
  // store.js/app.js 已按顺序加载完成（本脚本排在其后），直接执行；再等一拍让首屏渲染稳定
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { setTimeout(run, 60); });
  } else {
    setTimeout(run, 60);
  }
})();
