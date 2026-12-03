(function (root) {
  'use strict';

  /*
   * 新单人格黑幕（「温柔的少女」/「黑幕」）的文案层。原文在 kuromaku/文案.txt 与 kuromaku/prompts/*.md，构建时编成
   * modules.KUROMAKU_TEXT（build.mjs 的 reader-kuromaku-text）。这里只做三件事：按阶段取文案、填占位符、面具期防泄露。
   * 通用版的读者模板（reader-prompt.js 的 readerKuromaku）、共存时原版读者世界书经桥（agent/kuromaku.js 的 __ReaderIIKuromaku）、
   * 夜梦助手的人设卡与公开棋盘块、面板与弹窗，全部从这里取同一份。
   */
  var modules = root.__ReaderIIModules = root.__ReaderIIModules || {};
  var PHASES = ['masked', 'unmasked', 'submitted', 'defeated'];
  var LIMIT_LINE = '非面对面交流时，一天只会主动给<user>发一封信件';
  /* 面具期写进正文的简报里不许出现的词（交接 00 第三节 2.3 的 11 个，加「夜梦」「演戏」）。「读者」太常见，只靠提示词约束。 */
  var LEAK_WORDS = ['九十九夜梦', '夜梦', '温柔的少女', '黑幕', '幕后黑手', '棋手', '棋盘', '棋局', '胜点', '伪装', '面具', '摘下面具', '演戏'];
  /* 屈服、投降两态没有给书信范例：取该阶段第一句语言范例，序号按语气取 21 坏笑 / 16 苦笑。 */
  var LETTER_EXPR = { submitted: 21, defeated: 16 };
  var PHASE_LABEL = { unmasked: '对弈进行中', submitted: '已屈服 · 胜点归零', defeated: '完胜 · 黑幕已收手' };

  var parsed = null;
  function text() {
    if (parsed) return parsed;
    var source = modules.KUROMAKU_TEXT || {};
    parsed = { sections: source.sections || {}, prompts: source.prompts || {}, reviveEvent: String(source.reviveEvent || '') };
    return parsed;
  }
  function section(key) {
    var value = text().sections[key];
    return typeof value === 'string' ? value : '';
  }
  function phaseOf(value) { return PHASES.indexOf(value) >= 0 ? value : 'masked'; }
  function lines(value) { return String(value || '').split('\n').filter(function (line) { return line.trim(); }); }

  /*
   * 占位符：__READER_PLACE__ 地点，__USER_ADDRESS__ 称呼，__DREAM_OPEN(n)__ 来信起始（exprOn 为 false 时退回无序号的 <dream>），
   * __EXTRA_PERS__ 分类附加性格（给了 extraPers 才填；原版世界书在输出时自己填）。letterLimitOff 时整行去掉发信限制；
   * generic（通用版）把「虚海中的不明存在」换成「世界外的不明存在」。
   */
  function fill(value, o) {
    var out = String(value || '');
    o = o || {};
    out = out.split('__READER_PLACE__').join(o.place || '咖啡馆');
    out = out.split('__USER_ADDRESS__').join(o.address || '"作家先生"或"作家小姐"');
    out = out.replace(/__DREAM_OPEN\((\d{1,3})\)__/g, function (_all, id) { return o.exprOn === false ? '<dream>' : '<dream=' + id + '>'; });
    if (o.letterLimitOff) out = out.split('\n').filter(function (line) { return line.indexOf(LIMIT_LINE) < 0; }).join('\n');
    if (o.generic) out = out.split('虚海中的不明存在').join('世界外的不明存在');
    if (typeof o.extraPers === 'string') out = out.split('__EXTRA_PERS__').join(o.extraPers);
    return out;
  }

  /* 通用版的复活协议：在「每次实际复活获得200fp奖励；」后拼入 <READER_FP_EVENT> 复活事件（与 build/worldbook.mjs 同一条）。 */
  function revival(phase, o) {
    var body = fill(section(phase + '.revival'), o);
    var event = text().reviveEvent;
    if (o && o.generic && event) body = body.replace('每次实际复活获得200fp奖励；', '每次实际复活获得200fp奖励；' + event + '；');
    return body;
  }

  function letterExample(phase, o) {
    var own = section(phase + '.letterExample');
    if (own) return fill(own, o);
    var first = lines(section(phase + '.cafeExamples'))[0] || '';
    var body = first.replace(/^「/, '').replace(/」$/, '');
    return body ? fill('__DREAM_OPEN(' + (LETTER_EXPR[phase] || 2) + ')__' + body + '</dream>', o) : '';
  }

  /* 正文核心按阶段要用的全部文案（原版世界书经桥取用的就是这个对象；字段都是填好占位符的纯文本，除 __EXTRA_PERS__）。 */
  function view(phase, o) {
    phase = phaseOf(phase);
    o = o || {};
    var macros = {};
    ['系统名', 'fp定义', '爆料风格', '登神长阶系统优势', '技能获取系统优势'].forEach(function (key) { macros[key] = fill(section(phase + '.macros.' + key), o); });
    return {
      phase: phase,
      sysName: section(phase + '.sysName') || (phase === 'masked' ? '温柔的少女' : '黑幕'),
      macros: macros,
      revival: revival(phase, o),
      definition: fill(section(phase + '.definition'), o),
      persona: fill(section(phase + '.persona'), o),
      letterStyle: fill(section(phase + '.letterStyle') || section('unmasked.letterStyle'), o),
      cafeExamples: fill(section(phase + '.cafeExamples'), o),
      letterExample: letterExample(phase, o),
      ifBlock: fill(section('if.' + phase), o)
    };
  }

  function assistant(phase) {
    phase = phaseOf(phase);
    var rows = lines(section('assistant.' + phase));
    var name = '';
    var card = rows.filter(function (line) {
      var m = /^名称[：:]\s*(.+)$/.exec(line);
      if (m) { name = m[1].trim(); return false; }
      return true;
    }).join('\n');
    return { name: name || (phase === 'masked' ? '温柔的少女' : '黑幕'), card: card };
  }

  /* 「${名字}」与「${名字 || '缺省'}」两种写法（交接 01 第三部分 3.2、第四部分）。 */
  function template(value, data) {
    return String(value || '').replace(/\$\{\s*([A-Za-z_][\w]*)\s*(?:\|\|\s*'([^']*)')?\s*\}/g, function (_all, key, fallback) {
      var v = data && Object.prototype.hasOwnProperty.call(data, key) ? data[key] : undefined;
      if (v === undefined || v === null || v === '') return fallback !== undefined ? fallback : '';
      return String(v);
    });
  }

  /* 助手的公开棋盘块。pub 是 agent/kuromaku.js 的 publicView() 投影（只有公开字段）。 */
  function board(pub) {
    if (!pub || pub.phase === 'masked') return '';
    var game = pub.activeGame;
    var quote = pub.pendingQuote;
    var history = (pub.history || []).slice(-5);
    return template(section('assistant.board'), {
      phaseLabel: PHASE_LABEL[pub.phase] || '',
      score: String(pub.score),
      activeGamePublic: game ? ['《' + game.title + '》', '黑幕胜利条件：' + game.kuromakuWinCondition, '玩家阻止条件：' + game.playerWinCondition, game.deadlineOrClock ? '时限：' + game.deadlineOrClock : ''].filter(Boolean).join('；') : '',
      pendingQuotePublic: quote ? '开价 ' + quote.cost + ' 胜点 · 拟定字面「' + quote.exactText + '」' + (quote.pricingReason ? '（' + quote.pricingReason + '）' : '') : '',
      activeDeclarationsList: (pub.declarations || []).filter(function (d) { return d.status === 'active'; }).map(function (d) {
        return '  · 「' + d.exactText + '」（已付 ' + d.cost + ' 胜点' + (d.scopeSummary ? '，保护范围：' + d.scopeSummary : '') + '）';
      }).join('\n'),
      recentHistoryPublic: history.length ? history.map(function (h) {
        return '《' + h.title + '》' + (h.outcome === 'player_win' ? '玩家胜' : h.outcome === 'kuromaku_win' ? '黑幕胜' : h.outcome) + (h.note ? '（' + h.note + '）' : '');
      }).join('；') + '（总 ' + pub.stats.totalGames + ' 局 · 玩家胜 ' + pub.stats.playerWins + ' · 黑幕胜 ' + pub.stats.kuromakuWins + '）' : ''
    });
  }

  function panel(phase) {
    phase = phaseOf(phase);
    var out = {};
    Object.keys(text().sections).forEach(function (key) {
      var prefix = 'panel.' + phase + '.';
      if (key.indexOf(prefix) === 0) out[key.slice(prefix.length)] = section(key);
    });
    return out;
  }

  function dialog() {
    return { steps: lines(section('dialog.steps')), apiTitle: section('dialog.apiTitle'), apiMissing: section('dialog.apiMissing'),
      apiInherited: section('dialog.apiInherited'), apiGo: section('dialog.apiGo'), apiLater: section('dialog.apiLater') };
  }

  /*
   * 面具期防泄露：按句剥掉含禁词的部分（标题行、栏目行同样处理）。剥完太短（不足原文四成或 120 字），说明这一份已经不可用：
   * 返回 ok:false，调用方沿用上一份简报，绝不把半截或带禁词的东西注入正文。
   */
  function leaks(value) {
    var s = String(value || '');
    return LEAK_WORDS.filter(function (word) { return s.indexOf(word) >= 0; });
  }
  function guard(value) {
    var source = String(value || '').trim();
    var hit = leaks(source);
    if (!hit.length) return { ok: !!source, text: source, hit: [] };
    var kept = source.split('\n').map(function (line) {
      if (!leaks(line).length) return line;
      if (/^\s*【[^】]*】\s*$/.test(line)) return null;
      var pieces = line.match(/[^。！？；!?;…]+[。！？；!?;…]*|[。！？；!?;…]+/g) || [];
      var rest = pieces.filter(function (piece) { return !leaks(piece).length; }).join('').trim();
      return rest ? rest : null;
    }).filter(function (line) { return line !== null; }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    var ok = !leaks(kept).length && kept.length >= 120 && kept.length >= source.length * 0.4;
    return { ok: ok, text: ok ? kept : '', hit: hit };
  }

  /* 通用版读者模板取视图时问的阶段：有黑幕运行时（agent/kuromaku.js）就问它，没有就是面具期（不泄露任何东西）。 */
  var phaseSource = null;
  function currentPhase(type) {
    try { return phaseOf(phaseSource ? phaseSource(type) : 'masked'); } catch (error) { return 'masked'; }
  }

  modules.kuromakuCopy = {
    PHASES: PHASES, LEAK_WORDS: LEAK_WORDS, PHASE_LABEL: PHASE_LABEL, LIMIT_LINE: LIMIT_LINE,
    section: section, fill: fill, view: view, assistant: assistant, board: board, panel: panel, dialog: dialog, template: template,
    guard: guard, leaks: leaks,
    prompts: function () { return Object.assign({}, text().prompts); },
    unmaskGuide: function () { return section('guide.unmask'); },
    setPhaseSource: function (fn) { phaseSource = typeof fn === 'function' ? fn : null; },
    phase: currentPhase
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
