(function (root) {
  'use strict';

  /*
   * 黑幕的可视化面板：默认隐藏，只在当前聊天选了黑幕人格、行为包在运行、且用户手动打开过时显示（开关存在账号设置里）。
   *   面具期：「书页茶席」，只有温和的寄语，角落一个低调的「掀桌摊牌」（二次确认）。
   *   对弈期：「黑幕的棋盘」——胜点、当前游戏、待确认报价、封印式的宣言、折叠的棋谱，「请求宣言」与「胜利宣言」。
   *   屈服 / 投降：状态卡与棋谱。
   * 只读 kuromaku.publicView() 的公开投影；样式在 ui-theme.js「黑幕面板」一节，跟着读者的三套主题走。
   * 桌面可拖动、可折叠；窄屏贴在顶栏下面，默认折叠成一条，不挡输入框。
   */
  var modules = root.__ReaderIIModules = root.__ReaderIIModules || {};
  var NODE_ID = 'reader-kuromaku-board';

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }

  function createKuromakuPanel(env, kit, engine, deps) {
    var doc = env.document, theme = modules.readerTheme, copy = modules.kuromakuCopy;
    var node = null, disposed = false, stops = [], busy = '', feedback = null, form = false, confirm = '', drag = null, signature = '';
    deps = deps || {};

    function narrow() { try { return (env.host.innerWidth || 1024) < 640; } catch (_) { return false; } }
    function wanted() { return !disposed && !!engine && engine.getSettings().panel === true && engine.isActive(); }
    function ensureNode() {
      if (node && node.isConnected) return node;
      if (!doc || !doc.body) return null;
      var stale = doc.getElementById(NODE_ID);
      if (stale) stale.remove();
      if (theme) theme.ensure(doc);
      node = doc.createElement('section');
      node.id = NODE_ID;
      node.setAttribute('role', 'complementary');
      node.hidden = true;
      node.addEventListener('click', onClick);
      node.addEventListener('pointerdown', onDown);
      doc.body.appendChild(node);
      return node;
    }

    function scoreHtml(pub, p) {
      var score = pub.score || 0, pct = Math.max(0, Math.min(100, score / 50 * 100));
      return '<div class="rk-score"' + (score < 0 ? ' data-neg="1"' : '') + '><b>' + esc(copy.template(p.score, { score: score })) + '</b>'
        + '<div class="rk-bar" role="progressbar" aria-valuemin="0" aria-valuemax="50" aria-valuenow="' + esc(score) + '"><i style="width:' + pct + '%"></i></div></div>';
    }
    function gameHtml(g) {
      if (!g) return '<div class="rk-card"><p class="rk-line">暂无（等候下一局发球）</p></div>';
      return '<div class="rk-card"><h5>《' + esc(g.title) + '》</h5><dl class="rk-kv"><dt>黑幕胜利条件</dt><dd>' + esc(g.kuromakuWinCondition) + '</dd>'
        + '<dt>玩家阻止条件</dt><dd>' + esc(g.playerWinCondition) + '</dd>' + (g.deadlineOrClock ? '<dt>时间 / 节点</dt><dd>' + esc(g.deadlineOrClock) + '</dd>' : '') + '</dl></div>';
    }
    function quoteHtml(q, p, score) {
      if (!q) return '';
      return '<div class="rk-card rk-quote"><h5>待确认的报价 · ' + esc(q.cost) + ' 胜点</h5><dl class="rk-kv"><dt>拟定宣言</dt><dd>「' + esc(q.exactText) + '」</dd>'
        + (q.pricingReason ? '<dt>计价理由</dt><dd>' + esc(q.pricingReason) + '</dd>' : '') + (q.scopeSummary ? '<dt>保护范围</dt><dd>' + esc(q.scopeSummary) + '</dd>' : '') + '</dl>'
        + (q.kuromakuReply ? '<p class="rk-reply">' + esc(q.kuromakuReply) + '</p>' : '')
        + '<div class="rk-acts"><button type="button" class="rk-btn is-main" data-k="accept"' + (score < q.cost || busy ? ' disabled' : '') + '>' + esc(p.acceptQuote) + '</button>'
        + '<button type="button" class="rk-btn" data-k="drop"' + (busy ? ' disabled' : '') + '>' + esc(p.dropQuote) + '</button></div></div>';
    }
    function sealsHtml(list) {
      var live = (list || []).filter(function (d) { return d.status === 'active'; });
      if (!live.length) return '';
      return '<div class="rk-seals"><h5 class="rk-h">不可更改的宣言</h5>' + live.map(function (d) {
        return '<div class="rk-seal"><p>「' + esc(d.exactText) + '」</p><small>已付 ' + esc(d.cost) + ' 胜点' + (d.scopeSummary ? ' · 保护范围：' + esc(d.scopeSummary) : '') + '</small></div>';
      }).join('') + '</div>';
    }
    function historyHtml(pub, open) {
      var list = pub.history || [], st = pub.stats || {};
      if (!list.length) return '';
      var rows = list.slice().reverse().map(function (h) {
        var win = h.outcome === 'player_win';
        return '<li data-out="' + (win ? 'p' : 'k') + '"><b>《' + esc(h.title) + '》</b><span>' + (win ? '玩家胜' : '黑幕胜') + ' · 局后 ' + esc(h.scoreAfter) + '</span>' + (h.note ? '<em>' + esc(h.note) + '</em>' : '') + '</li>';
      }).join('');
      return '<details class="rk-history"' + (open ? ' open' : '') + '><summary>棋谱战绩 · ' + esc(st.totalGames || list.length) + ' 局（玩家胜 ' + esc(st.playerWins || 0) + ' · 黑幕胜 ' + esc(st.kuromakuWins || 0)
        + ' · 最高 ' + esc(st.maxScore || 0) + ' · 最低 ' + esc(st.minScore || 0) + '）</summary><ol>' + rows + '</ol></details>';
    }
    function feedbackHtml() {
      if (!feedback) return '';
      return '<div class="rk-card rk-feedback' + (feedback.bad ? ' is-bad' : '') + '">' + (feedback.title ? '<h5>' + esc(feedback.title) + '</h5>' : '') + '<p>' + esc(feedback.text) + '</p></div>';
    }
    function formHtml() {
      if (!form) return '';
      return '<div class="rk-card rk-form"><label><span>宣言内容</span><textarea data-f="text" rows="3" maxlength="400"></textarea></label>'
        + '<label><span>可接受的最高胜点（可空）</span><input data-f="budget" type="number" min="1" step="1" inputmode="numeric"></label>'
        + '<div class="rk-acts"><button type="button" class="rk-btn is-main" data-k="send"' + (busy ? ' disabled' : '') + '>' + (busy === 'declare' ? '审题中…' : '提交') + '</button>'
        + '<button type="button" class="rk-btn" data-k="cancel-form">取消</button></div></div>';
    }
    function confirmHtml(text) {
      return '<div class="rk-card rk-confirm"><p>' + esc(text) + '</p><div class="rk-acts"><button type="button" class="rk-btn is-main" data-k="confirm-yes"' + (busy ? ' disabled' : '') + '>确定</button>'
        + '<button type="button" class="rk-btn" data-k="confirm-no">取消</button></div></div>';
    }

    function bodyHtml(pub) {
      var p = copy.panel(pub.phase);
      if (pub.phase === 'masked') {
        return '<p class="rk-line">' + esc(p.line) + '</p>' + (confirm === 'unmask' ? confirmHtml(p.unmaskConfirm) : '')
          + '<button type="button" class="rk-quiet" data-k="unmask"' + (busy ? ' disabled' : '') + '>' + esc(p.unmask) + '</button>';
      }
      if (pub.phase === 'unmasked') {
        return scoreHtml(pub, p) + gameHtml(pub.activeGame) + quoteHtml(pub.pendingQuote, p, pub.score) + sealsHtml(pub.declarations) + feedbackHtml() + formHtml()
          + (confirm === 'victory' ? confirmHtml('确定以当前 ' + pub.score + ' 胜点立下胜利宣言吗？') : '')
          + '<div class="rk-acts"><button type="button" class="rk-btn" data-k="declare"' + (busy || form ? ' disabled' : '') + '>' + esc(p.declare) + '</button>'
          + '<button type="button" class="rk-btn is-main" data-k="victory"' + (pub.victoryReady && !busy ? '' : ' disabled') + '>' + esc(p.victory) + '</button></div>'
          + historyHtml(pub, false);
      }
      return '<div class="rk-card rk-state"><h5>' + esc(p.status) + '</h5><p class="rk-line">' + esc(p.line) + '</p></div>' + sealsHtml(pub.declarations) + historyHtml(pub, pub.phase === 'defeated');
    }

    function render() {
      if (disposed) return;
      if (!wanted()) { if (node) node.hidden = true; return; }
      var el = ensureNode();
      if (!el) return;
      var pub = engine.publicView('normal'), p = copy.panel(pub.phase), settings = engine.getSettings();
      var t = theme ? theme.name(env, kit) : 'cafe';
      var folded = settings.panelFolded === true || (settings.panelFolded == null && narrow());
      var sig = JSON.stringify([pub, t, folded, busy, feedback, form, confirm, narrow()]);
      el.hidden = false;
      if (sig === signature) return;
      signature = sig;
      el.setAttribute('data-theme', t);
      el.setAttribute('data-phase', pub.phase);
      el.setAttribute('data-folded', folded ? '1' : '0');
      el.setAttribute('aria-label', p.title || '');
      var draft = el.querySelector('[data-f="text"]'), budget = el.querySelector('[data-f="budget"]');
      var keep = draft ? { text: draft.value, budget: budget ? budget.value : '' } : null;
      el.innerHTML = '<header class="rk-head" data-drag="1"><span class="rk-title">' + esc(p.title) + '</span><span class="rk-badge">' + esc(p.badge) + '</span><span class="rk-sp"></span>'
        + '<button type="button" class="rk-icon" data-k="fold" aria-label="' + (folded ? '展开' : '折叠') + '" title="' + (folded ? '展开' : '折叠') + '">' + (theme ? theme.icon(folded ? 'caret' : 'chevron') : '') + '</button>'
        + '<button type="button" class="rk-icon" data-k="close" aria-label="关闭面板" title="关闭面板">' + (theme ? theme.icon('close') : '×') + '</button></header>'
        + '<div class="rk-body">' + bodyHtml(pub) + '</div>';
      if (keep) {
        var d2 = el.querySelector('[data-f="text"]'), b2 = el.querySelector('[data-f="budget"]');
        if (d2) d2.value = keep.text;
        if (b2) b2.value = keep.budget;
      }
      place(el, settings);
    }
    function place(el, settings) {
      if (narrow() || settings.panelX == null || settings.panelY == null) { el.style.left = ''; el.style.top = ''; el.style.right = ''; return; }
      var w = env.host.innerWidth || 1024, h = env.host.innerHeight || 768;
      el.style.right = 'auto';
      el.style.left = Math.max(4, Math.min(w - 120, settings.panelX)) + 'px';
      el.style.top = Math.max(4, Math.min(h - 60, settings.panelY)) + 'px';
    }

    function say(title, text, bad) { feedback = { title: title, text: text, bad: !!bad }; signature = ''; render(); }
    async function run(kind, fn) {
      if (busy) return;
      busy = kind; signature = ''; render();
      try { await fn(); }
      catch (error) { say('', String(error && error.message || error), true); }
      finally { busy = ''; signature = ''; render(); }
    }
    function onClick(event) {
      var target = event.target && event.target.closest ? event.target.closest('[data-k]') : null;
      if (!target || target.disabled) return;
      var k = target.getAttribute('data-k');
      event.stopPropagation();
      if (k === 'close') { engine.setPanel(false); return; }
      if (k === 'fold') { var s = engine.getSettings(); var folded = s.panelFolded === true || (s.panelFolded == null && narrow()); engine.saveSettings({ panelFolded: !folded }); return; }
      if (k === 'unmask') { confirm = 'unmask'; signature = ''; render(); return; }
      if (k === 'victory') { confirm = 'victory'; signature = ''; render(); return; }
      if (k === 'confirm-no') { confirm = ''; signature = ''; render(); return; }
      if (k === 'confirm-yes') {
        var what = confirm; confirm = '';
        if (what === 'unmask') run('unmask', function () { return engine.unmask('panel'); });
        else if (what === 'victory') run('victory', function () { return engine.victory('panel'); });
        return;
      }
      if (k === 'declare') { form = true; feedback = null; signature = ''; render(); var box = node.querySelector('[data-f="text"]'); if (box) box.focus(); return; }
      if (k === 'cancel-form') { form = false; signature = ''; render(); return; }
      if (k === 'send') {
        var text = (node.querySelector('[data-f="text"]') || {}).value || '', budget = (node.querySelector('[data-f="budget"]') || {}).value || '';
        if (!text.trim()) { say('', '请先写下想要她立下的宣言。', true); return; }
        run('declare', async function () {
          var result = await engine.declare(text.trim(), budget === '' ? null : Number(budget), 'panel');
          form = false;
          if (!result || !result.judge) { say('', '这一次没有裁出结果（模型没有回应或聊天已切换），请稍后再试。', true); return; }
          var j = result.judge;
          var head = j.decision === 'approved' ? '已成交 · 扣除 ' + j.cost + ' 胜点' : j.decision === 'quoted' ? '黑幕开价 · ' + j.cost + ' 胜点' : '已驳回 · 不扣胜点';
          say(head, (j.kuromakuReply || '') + (j.exactText ? '\n「' + j.exactText + '」' : ''), j.decision === 'rejected');
        });
        return;
      }
      if (k === 'accept') { run('accept', async function () { var r = await engine.confirmQuote('panel'); say(r ? '报价成交' : '', r ? '宣言已落字生效。' : '这份报价现在无法成交。', !r); }); return; }
      if (k === 'drop') { run('drop', async function () { await engine.cancelQuote('panel'); feedback = null; }); }
    }

    /* 拖动：只在桌面、只从标题栏（按钮除外）开始；位置存进账号设置。 */
    function onDown(event) {
      var head = event.target && event.target.closest ? event.target.closest('[data-drag]') : null;
      if (!head || narrow() || event.button !== 0 || (event.target.closest && event.target.closest('button'))) return;
      var rect = node.getBoundingClientRect();
      drag = { dx: event.clientX - rect.left, dy: event.clientY - rect.top, x: rect.left, y: rect.top };
      try { head.setPointerCapture(event.pointerId); } catch (_) { /* ignore */ }
      head.addEventListener('pointermove', onMove);
      head.addEventListener('pointerup', onUp, { once: true });
      head.addEventListener('pointercancel', onUp, { once: true });
      event.preventDefault();
    }
    function onMove(event) {
      if (!drag) return;
      drag.x = event.clientX - drag.dx; drag.y = event.clientY - drag.dy;
      node.style.right = 'auto'; node.style.left = drag.x + 'px'; node.style.top = drag.y + 'px';
    }
    function onUp(event) {
      var head = event.currentTarget;
      if (head) head.removeEventListener('pointermove', onMove);
      if (!drag) return;
      var done = drag; drag = null;
      engine.saveSettings({ panelX: Math.round(done.x), panelY: Math.round(done.y) });
    }

    if (engine) stops.push(engine.onChange(function () { render(); }));
    if (kit && kit.on) ['CHAT_CHANGED', 'SETTINGS_UPDATED'].forEach(function (name) { var s = kit.on(name, function () { signature = ''; setTimeout(render, 50); }); if (s) stops.push(s); });
    try { env.host.addEventListener('resize', render); stops.push(function () { env.host.removeEventListener('resize', render); }); } catch (_) { /* 没有窗口 */ }
    render();

    return {
      render: render,
      dispose: function () {
        disposed = true;
        stops.forEach(function (s) { try { if (typeof s === 'function') s(); else if (s && s.stop) s.stop(); } catch (_) { /* ignore */ } });
        if (node) node.remove();
        node = null;
      }
    };
  }

  modules.createKuromakuPanel = createKuromakuPanel;
})(typeof globalThis !== 'undefined' ? globalThis : window);
