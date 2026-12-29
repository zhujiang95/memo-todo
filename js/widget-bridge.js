/* ===== memo-todo · 桌面小组件桥（req9.2/9.3，2026-12-27；2026-12-29 桌面直操作回放）=====
 * 深链入口（小组件 → MainActivity → index.html?wt=...）：
 *   wt=cfg               待办小组件设置（角色/已完成/透明度/数量/排序/截止时间）
 *   wt=quadcfg           四象限小组件设置（角色/已完成/每象限条数/排序/透明度/时间重复/农历节日/点击行为）
 *   wt=openitem&tid=<id> 打开条目详情编辑（组件行标题/时间点击，按 cfg.quad.click 可选 wt=quad）
 *   wt=refresh           刷新：重建 widget_data.json 并推送（应用在后台时不打扰前台输入）
 *   wt=quad / wt=list    打开四象限/清单页（app.js 默认行为，无需处理）
 *   （wt=toggle / wt=quadadd 已随 2.1.3 桌面直操作退役：勾选走组件广播、新增走桌面弹窗）
 * 桌面操作队列回放（不依赖 wt，模块页每次加载都执行）：
 *   Android 侧桌面直操作（复选框勾选 / 弹窗新增）写入 files/widget_ops.json，
 *   本脚本读队列回放进 localStorage（幂等：toggle 按 done 目标态、add 按条目 id 已存在跳过），
 *   完成后 clearWidgetOps 清队列并推送桌面组件。localStorage 仍是唯一权威数据源。
 * 配置存 localStorage xj_widget_cfg（结构与 mini-family/js/widget-data.js 契约一致），
 * 保存后 XJWidget.push() 立即刷新桌面；ES5、无框架依赖、不侵入 app.js。
 */
(function () {
  'use strict';

  function qp(k) {
    var m = new RegExp('(?:^|[?&])' + k + '=([^&]*)').exec(location.search || '');
    return m ? decodeURIComponent(m[1]) : '';
  }

  var S = window.MT && MT.store;
  var toastTimer = null;

  // ---------- 桌面操作队列回放（store.js 已同步加载完成，可直接执行） ----------
  function findItem(tid) {
    var hit = null, lid = '';
    S.lists.forEach(function (l) {
      if (hit) return;
      (l.items || []).forEach(function (it) {
        if (!hit && it.id === tid) { hit = it; lid = l.id; }
      });
    });
    return hit ? { it: hit, lid: lid } : null;
  }
  function replayWidgetOps() {
    if (!(window.AndroidBridge && AndroidBridge.readWidgetOps) || !S) return;
    var ops;
    try { ops = JSON.parse(AndroidBridge.readWidgetOps() || '[]'); } catch (e) { ops = []; }
    if (!ops || !ops.length) return;
    var changed = false;
    ops.forEach(function (op) {
      if (!op) return;
      if (op.op === 'toggle' && op.tid) {
        // 幂等：条目不存在（已删）或 done 已是目标态则跳过
        var f = findItem(op.tid);
        if (f && (!!f.it.done !== !!op.done)) { S.itemToggle(f.lid, op.tid); changed = true; }
      } else if (op.op === 'add' && op.text) {
        // 幂等：桌面弹窗与 APP 共享 localStorage，正常情况下条目已存在（按 op.id 查）
        if (op.id && findItem(op.id)) return;
        if (!S.lists.length) S.listAdd('快捷添加', '📋');
        var lid = S.lists.length ? S.lists[0].id : '';
        if (!lid) return;
        var l = S.list(lid);
        var before = l.items.length;
        S.itemAdd(lid, op.text, op.q, op.roleId || '');
        var after = S.list(lid);
        if (after && after.items.length > before) {
          var nid = after.items[after.items.length - 1].id;
          if (op.time && (op.time.due || op.time.tmode || op.time.rep)) {
            S.itemSetTime(lid, nid, op.time);
          }
          changed = true;
        }
      }
    });
    try { AndroidBridge.clearWidgetOps(); } catch (e) { /* 清失败下轮重放（幂等无害） */ }
    if (changed && window.XJWidget && XJWidget.push) XJWidget.push(); // 回放后重建桌面快照
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', replayWidgetOps);
  } else {
    replayWidgetOps();
  }

  var WT = qp('wt');
  if (!WT) return; // 普通打开：回放完成后不注入其他行为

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
  // quad.count = 每象限条数（1..4）；click：'detail' 行点击进详情 / 'quad' 进四象限页；
  // showTime：组件是否显示时间与重复行；showLunar：时间选择面板是否显示农历/节日
  var WCFG_DEF = {
    todo: { role: 'all', showDone: false, count: 6, sort: 'due', showDue: true, opacity: 3 },
    quad: { role: 'all', showDone: false, count: 3, q: 0, sort: 'due', showTime: true, opacity: 3, click: 'detail', showLunar: true }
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
    // [{id:'', name:'未分配'}] + 全局角色（xj_roles_v1，2026-12-28 起；原 mt_roles_v1）
    var out = [{ id: '', name: '未分配' }];
    var roles = window.XJRoles ? window.XJRoles.list(true)
      : (readJSON('xj_roles_v1', []) || []);
    roles.forEach(function (r) {
      if (r && r.name && !r.del) out.push({ id: r.id, name: r.name });
    });
    return out;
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

  // ---------- 组件设置 ----------
  // todo：角色/已完成/显示数量(3..10)/排序/透明度/显示截止时间
  // quad：角色/已完成/每象限条数(1..4)/排序/透明度/显示时间与重复/农历节日/点击行为
  function widgetSettings(sec) {
    var c = cfg(sec);
    var isQuad = sec === 'quad';
    var roles = roleOptions();
    var roleSel = '<option value="all"' + (c.role === 'all' ? ' selected' : '') + '>全部角色</option>' +
      '<option value="__none__"' + (c.role === '__none__' ? ' selected' : '') + '>仅未分配</option>' +
      roles.map(function (r) {
        return '<option value="' + esc(r.id) + '"' + (c.role === r.id ? ' selected' : '') + '>' + esc(r.name) + '</option>';
      }).join('');
    var counts = isQuad ? [1, 2, 3, 4] : [3, 4, 5, 6, 7, 8, 9, 10];
    var countSel = counts.map(function (n) {
      return '<option value="' + n + '"' + (parseInt(c.count, 10) === n ? ' selected' : '') + '>' + n + ' 条</option>';
    }).join('');
    var sortSel = '<option value="due"' + (c.sort === 'due' ? ' selected' : '') + '>时间优先（截止日早在前）</option>' +
      '<option value="default"' + (c.sort === 'default' ? ' selected' : '') + '>最新添加</option>';
    var opaSel = '<option value="1"' + (parseInt(c.opacity, 10) === 1 ? ' selected' : '') + '>较透（15%）</option>' +
      '<option value="2"' + (parseInt(c.opacity, 10) === 2 ? ' selected' : '') + '>中（45%）</option>' +
      '<option value="3"' + (parseInt(c.opacity, 10) === 3 ? ' selected' : '') + '>较低（70%）</option>' +
      '<option value="4"' + (parseInt(c.opacity, 10) === 4 ? ' selected' : '') + '>不透明</option>';
    var clickSel = '<option value="detail"' + ((c.click || 'detail') === 'detail' ? ' selected' : '') + '>打开条目详情</option>' +
      '<option value="quad"' + (c.click === 'quad' ? ' selected' : '') + '>打开四象限页</option>';
    openOverlay(isQuad ? '四象限组件设置' : '待办组件设置',
      '<div class="wtb-field"><label>角色筛选</label><select id="wtb-set-role">' + roleSel + '</select></div>' +
      '<label class="wtb-switch"><input id="wtb-set-done" type="checkbox"' + (c.showDone ? ' checked' : '') + '><span>显示已完成事项</span></label>' +
      (isQuad
        ? '<label class="wtb-switch"><input id="wtb-set-time" type="checkbox"' + (c.showTime !== false ? ' checked' : '') + '><span>显示时间与重复规则</span></label>' +
        '<div class="wtb-field"><label>每象限显示条数</label><select id="wtb-set-count">' + countSel + '</select></div>' +
        '<div class="wtb-field"><label>点击事项</label><select id="wtb-set-click">' + clickSel + '</select></div>' +
        '<label class="wtb-switch"><input id="wtb-set-lunar" type="checkbox"' + (c.showLunar !== false ? ' checked' : '') + '><span>新增时显示农历与节日</span></label>'
        : '<label class="wtb-switch"><input id="wtb-set-due" type="checkbox"' + (c.showDue ? ' checked' : '') + '><span>显示截止时间</span></label>' +
        '<div class="wtb-field"><label>显示数量</label><select id="wtb-set-count">' + countSel + '</select></div>') +
      '<div class="wtb-field"><label>排序方式</label><select id="wtb-set-sort">' + sortSel + '</select></div>' +
      '<div class="wtb-field"><label>组件透明度</label><select id="wtb-set-opa">' + opaSel + '</select></div>' +
      '<div class="wtb-tip">保存后桌面组件立即生效；不同尺寸组件共用本配置（组件会按桌面空间自动减少条数）</div>',
      function () {
        var roleVal = document.getElementById('wtb-set-role').value;
        var patch = {
          role: roleVal,
          showDone: document.getElementById('wtb-set-done').checked,
          count: parseInt(document.getElementById('wtb-set-count').value, 10) || (isQuad ? 3 : 6),
          sort: document.getElementById('wtb-set-sort').value,
          opacity: parseInt(document.getElementById('wtb-set-opa').value, 10) || 3
        };
        if (isQuad) {
          patch.showTime = document.getElementById('wtb-set-time').checked;
          patch.click = document.getElementById('wtb-set-click').value === 'quad' ? 'quad' : 'detail';
          patch.showLunar = document.getElementById('wtb-set-lunar').checked;
        } else {
          patch.showDue = document.getElementById('wtb-set-due').checked;
        }
        saveCfg(sec, patch);
        if (isQuad) {
          // req9.3-⑥ 与应用内四象限页保持一致：组件角色筛选同步写应用内象限页偏好（mt_ui_role.quad）
          try {
            var uiRole = {};
            try { uiRole = JSON.parse(localStorage.getItem('mt_ui_role') || '{}') || {}; } catch (e2) { uiRole = {}; }
            if (typeof uiRole !== 'object' || !uiRole) uiRole = {};
            uiRole.quad = roleVal;
            localStorage.setItem('mt_ui_role', JSON.stringify(uiRole));
          } catch (e3) { /* 偏好同步失败不影响组件配置保存 */ }
        }
        toast('已保存，桌面组件将更新');
      });
  }

  // ---------- 打开条目详情（组件行标题/时间点击，cfg.quad.click='detail' 时） ----------
  function openItem(tid) {
    if (window.MT && MT.ui && MT.ui.editItem) MT.ui.editItem(tid);
    else toast('页面尚未就绪，请稍后再试');
  }

  // ---------- 刷新：重建 payload 并推送（wt=refresh；MainActivity 常驻时静默执行不弹页面） ----------
  function doRefresh() {
    if (window.XJWidget && XJWidget.push) {
      XJWidget.push();
      toast('桌面组件数据已刷新');
    } else toast('刷新不可用');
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
      case 'cfg': widgetSettings('todo'); break;
      case 'quadcfg': widgetSettings('quad'); break;
      case 'openitem': openItem(qp('tid')); break;
      case 'refresh': doRefresh(); break;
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
