(function (root) {
  'use strict';

  /*
   * 新单人格黑幕（「温柔的少女」→ 摘面具为「黑幕」）的后台运行时，也是内置行为包 kuromaku-game 的实现。
   *
   * 状态：ws:/skills-data/kuromaku-game/chats/<聊天哈希>/state.json。里面是一串「楼层快照」：每次变化都是一个确定性的 op
   * （patrol 巡检 / planner 编局 / unmask / declare / quote_confirm / quote_cancel / submit / victory / restart / replan），
   * 连同变化后的完整状态锚在某一楼（正文指纹 + 前文指纹，与导演同一套，见 turns.js）。排序键是 (楼层, 次序, 序号)：
   * 次序 0 = 这一楼本身（巡检、门控），1 = 读完这一楼之后用户在面板或助手里做的事，2 = 由「1」引出的编局。
   * 取状态 = 与当前聊天对得上、楼层不超过本次生成该看的楼层、排序键最大的那一条。删楼、改楼、Swipe、分支因此自动回退。
   * 提交走每个聊天一把锁；晚到的提交插到中间时，排在它后面、仍对得上的快照按各自的 op 重放（rebase），谁也不覆盖谁。
   *
   * 时机：
   *   · 门控在 MESSAGE_SENT（酒馆会等它，且在世界书与读者核心渲染之前）：本地预筛命中才调 instant_gate，阶段当轮就生效，
   *     读者核心（通用版模板 / 原版世界书经桥）当轮就按新阶段渲染。改过的用户楼重新生成时在 GENERATION_AFTER_COMMANDS 补判。
   *   · 巡检是运行时托管的代码型钩子：收楼后去抖排队；需要重编（S2、分出胜负、摘面具、重启）时同一任务里接着跑编局。
   *   · 简报经槽位「kuromaku」注入；面具期的简报在落盘前过一遍防泄露（kuromaku-copy.js 的 guard）。
   * 对外：globalThis.__ReaderIIKuromaku 是给原版读者世界书 EJS 的只读桥（阶段 + 填好占位符的公开文案，不含任何暗面字段）。
   */
  var modules = root.__ReaderIIModules = root.__ReaderIIModules || {};
  var NAME = 'kuromaku-game';
  var DATA_ROOT = 'ws:/skills-data/' + NAME + '/chats/';
  var CHAT_REF_KEY = 'reader_ii_kuromaku_ref';
  var SETTINGS_LOCAL_KEY = 'reader_ii_kuromaku_settings_v1';
  var BRIDGE_KEY = '__ReaderIIKuromaku';
  var SLOT_KEY = 'kuromaku';
  var RING = 24, MARKS = 40, GATED = 40;
  var JUDGE_WAIT_MS = 20000;
  var DEFAULT_LIMITS = { plannerMaxTokens: 12288, patrolMaxTokens: 6144, gateMaxTokens: 1024, timeoutSec: 180, gateTimeoutSec: 15 };
  var FACTS_SOFT = 20, FACTS_HARD = 30, MADNESS_SOFT = 10, CHERISHED_MAX = 16, GAPS_MAX = 12, NOTES_MAX = 6, CAST_MAX = 10;
  var VICTORY = 50;
  var SILENT_LINE = '（静默模式：她本轮不主动现身或来信，以上暗流照常由世界自然推进。）';
  var PHASES = ['masked', 'unmasked', 'submitted', 'defeated'];
  var REARM = ['GENERATION_ENDED', 'GENERATION_STOPPED', 'MESSAGE_RECEIVED', 'MESSAGE_SWIPED', 'MESSAGE_DELETED', 'MESSAGE_EDITED'];

  function clone(value) { return value == null ? value : JSON.parse(JSON.stringify(value)); }
  function obj(value) { return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
  function arr(value) { return Array.isArray(value) ? value : []; }
  function str(value, limit) { var s = value == null ? '' : String(value).trim(); return limit && s.length > limit ? s.slice(0, limit) : s; }
  function int(value, fallback) { var n = Math.trunc(Number(value)); return Number.isFinite(n) ? n : fallback; }
  function clamp(value, min, max, fallback) { var n = Math.trunc(Number(value)); return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback; }
  function strings(value, limit, each) { return arr(value).map(function (item) { return str(item, each || 400); }).filter(Boolean).slice(0, limit || 20); }
  function pick(list, value, fallback) { return list.indexOf(value) >= 0 ? value : fallback; }

  /* ---------- 状态与 op（纯函数，重放时逐条再跑一遍，所以不读外部任何东西） ---------- */

  function initialState() {
    return { version: 1, phase: 'masked', score: 0, justUnmasked: false, justDefeated: false, justRestarted: false,
      needPlanner: true, planReason: 'init', replanReason: '',
      stats: { totalGames: 0, playerWins: 0, kuromakuWins: 0, maxScore: 0, minScore: 0 },
      stageAnchors: null, castAndBonds: [], worldMadnessPlan: { theme: '', erosions: [] }, longTermArc: null, activeGame: null, pendingQuote: null,
      declarations: [], factsLedger: [], factsArchive: [], factGaps: [], cherishedThings: [], history: [], submittedMood: '',
      absorbedDirectorMeta: null, turnBrief: '', notes: [], lastLevel: '', gameSeq: 0, declSeq: 0, curtain: '' };
  }

  function normalizeState(raw) {
    var base = initialState(), s = Object.assign(base, clone(obj(raw)));
    delete s.literaryMotif;
    s.phase = pick(PHASES, s.phase, 'masked');
    s.score = int(s.score, 0);
    s.stats = Object.assign(initialState().stats, obj(s.stats));
    s.worldMadnessPlan = { theme: str(obj(s.worldMadnessPlan).theme, 600), erosions: arr(obj(s.worldMadnessPlan).erosions) };
    ['castAndBonds', 'declarations', 'factsLedger', 'factsArchive', 'factGaps', 'cherishedThings', 'history', 'notes'].forEach(function (k) { s[k] = arr(s[k]); });
    return s;
  }

  function pushNote(s, line) {
    if (!line) return;
    s.notes = s.notes.concat([String(line)]).slice(-NOTES_MAX);
  }
  function track(s) {
    s.stats.maxScore = Math.max(s.stats.maxScore, s.score);
    s.stats.minScore = Math.min(s.stats.minScore, s.score);
  }
  function endGame(s) { s.activeGame = null; s.pendingQuote = null; }

  function toPhase(s, phase, flags) {
    s.phase = phase;
    s.justUnmasked = !!(flags && flags.unmasked);
    s.justDefeated = !!(flags && flags.defeated);
    s.justRestarted = !!(flags && flags.restarted);
  }

  function opUnmask(s) {
    if (s.phase !== 'masked') return s;
    toPhase(s, 'unmasked', { unmasked: true });
    s.score = 0; endGame(s); s.needPlanner = true; s.planReason = 'unmask'; track(s);
    return s;
  }
  function opSubmit(s) {
    if (s.phase !== 'unmasked') return s;
    toPhase(s, 'submitted');
    s.score = 0; endGame(s); s.needPlanner = false; s.turnBrief = ''; s.submittedMood = s.submittedMood || '';
    return s;
  }
  function opVictory(s) {
    if (s.phase !== 'unmasked' || s.score < VICTORY) return s;
    toPhase(s, 'defeated', { defeated: true });
    endGame(s); s.needPlanner = false; s.turnBrief = ''; s.curtain = 'pending';
    return s;
  }
  function opRestart(s) {
    if (s.phase !== 'submitted' && s.phase !== 'defeated') return s;
    toPhase(s, 'unmasked', { restarted: true });
    s.score = 0; endGame(s); s.needPlanner = true; s.planReason = 'restart'; s.submittedMood = ''; s.curtain = ''; track(s);
    return s;
  }

  function approveDeclaration(s, d, floor) {
    s.score -= d.cost;
    s.declSeq += 1;
    s.declarations = s.declarations.concat([{ id: 'd' + s.declSeq, exactText: d.exactText, scopeSummary: d.scopeSummary, cost: d.cost, status: 'active',
      baselineAssessment: d.baselineAssessment, loopholeNotes: d.loopholeNotes, createdAtFloor: floor }]);
    s.pendingQuote = null;
    track(s);
  }

  function opDeclare(s, op) {
    var j = op.judge, floor = op.floor;
    if (s.phase !== 'unmasked' || !j) return s;
    if (j.decision === 'approved' && s.score >= j.cost) {
      approveDeclaration(s, j, floor);
      pushNote(s, '- 宣言请求：已成交，扣除 ' + j.cost + ' 胜点；精确字面：「' + j.exactText + '」（当前胜点 ' + s.score + ' / 50）');
    } else if (j.decision === 'quoted' && s.score >= j.cost) {
      s.pendingQuote = { id: 'q' + (s.declSeq + 1) + '-' + floor, cost: j.cost, pricingReason: j.pricingReason, exactText: j.exactText, scopeSummary: j.scopeSummary,
        baselineAssessment: j.baselineAssessment, loopholeNotes: j.loopholeNotes, kuromakuReply: j.kuromakuReply, createdAtFloor: floor };
      pushNote(s, '- 宣言请求：黑幕开价 ' + j.cost + ' 胜点，待用户确认；拟定字面：「' + j.exactText + '」');
    } else {
      pushNote(s, '- 宣言请求：已驳回（' + ({ insufficient_score: '胜点不足', wish_machine: '非许愿机原则', too_broad: '范围过大', ambiguous: '字面不清' }[j.rejectReason] || '不合规则') + '），不扣胜点');
    }
    if (j.kuromakuReply && j.consistent !== false) pushNote(s, '- 黑幕的回应：' + j.kuromakuReply);
    return s;
  }
  function opQuoteConfirm(s, op) {
    var q = s.pendingQuote;
    if (s.phase !== 'unmasked' || !q || s.score < q.cost) return s;
    approveDeclaration(s, q, op.floor);
    pushNote(s, '- 报价成交：扣除 ' + q.cost + ' 胜点，宣言生效；精确字面：「' + q.exactText + '」（当前胜点 ' + s.score + ' / 50）');
    return s;
  }
  function opQuoteCancel(s) {
    if (!s.pendingQuote) return s;
    pushNote(s, '- 报价作废：用户放弃了「' + s.pendingQuote.exactText + '」的报价，未扣胜点');
    s.pendingQuote = null;
    return s;
  }

  function mergeFacts(s, list) {
    var seen = new Set(s.factsLedger);
    list.forEach(function (fact) { if (!seen.has(fact)) { seen.add(fact); s.factsLedger.push(fact); } });
    if (s.factsLedger.length > FACTS_HARD) {
      s.factsArchive = s.factsArchive.concat(s.factsLedger.slice(0, s.factsLedger.length - FACTS_HARD)).slice(-200);
      s.factsLedger = s.factsLedger.slice(-FACTS_HARD);
    }
  }

  function opPatrol(s, op) {
    var r = op.result, guard = modules.kuromakuCopy.guard;
    mergeFacts(s, r.newConfirmedFacts);
    s.factGaps = s.factGaps.concat(r.factGapsNoted).filter(function (v, i, a) { return a.indexOf(v) === i; }).slice(-GAPS_MAX);
    r.cherishedUpdates.forEach(function (c) {
      var old = s.cherishedThings.find(function (x) { return x.name === c.name; });
      if (old) Object.assign(old, { kind: c.kind || old.kind, status: c.status || old.status, note: c.note || old.note, loveShield: !!(old.loveShield || c.loveShield) });
      else s.cherishedThings.push(c);
    });
    s.cherishedThings = s.cherishedThings.slice(-CHERISHED_MAX);
    r.madnessUpdates.forEach(function (m) {
      var e = s.worldMadnessPlan.erosions.find(function (x) { return x.id === m.id; });
      if (e) { e.stage = m.stage || e.stage; if (m.note) e.note = m.note; }
    });
    var replan = r.needReplan, reason = r.replanReason, wasUnmasked = s.justUnmasked, wasRestarted = s.justRestarted;
    var tag = s.justUnmasked ? 'unmask' : s.justRestarted ? 'restart' : s.needPlanner && s.planReason === 'init' ? 'init' : 'replan';
    /* 本轮的胜负（只在对弈期、有进行中的游戏时）：只认 outcome，固定 ±1，不采信模型写的 deltaScore。 */
    if (s.phase === 'unmasked' && s.activeGame && (r.outcome === 'player_win' || r.outcome === 'kuromaku_win')) {
      var win = r.outcome === 'player_win';
      s.score += win ? 1 : -1;
      s.stats.totalGames += 1;
      if (win) s.stats.playerWins += 1; else s.stats.kuromakuWins += 1;
      s.history = s.history.concat([{ id: s.activeGame.id, title: s.activeGame.title, outcome: r.outcome, note: r.recordNote, scoreAfter: s.score, floor: op.floor }]);
      endGame(s); track(s);
      replan = true; reason = reason || r.recordNote || r.outcome; tag = 'replan';
    }
    r.declarationUpdates.forEach(function (u) {
      var d = s.declarations.find(function (x) { return x.id === u.id; });
      if (d && d.status === 'active' && (u.status === 'fulfilled' || u.status === 'expired')) d.status = u.status;
    });
    /* 这一轮正文已经演完了上一次的一次性转折（门控或面板在本轮之前切的阶段）。 */
    if (wasUnmasked) s.justUnmasked = false;
    if (wasRestarted) s.justRestarted = false;
    /* 本轮之前已经切过阶段的，这里不会再切：每个转换都只认自己的来源阶段。 */
    var t = r.transitions;
    if (t.unmaskTriggered && s.phase === 'masked') { opUnmask(s); replan = true; tag = 'unmask'; }
    else if (t.triggerSubmitted && s.phase === 'unmasked') { opSubmit(s); replan = false; }
    else if (t.triggerDefeated && s.phase === 'unmasked' && s.score >= VICTORY) { opVictory(s); replan = false; }
    else if (t.triggerRestart && (s.phase === 'submitted' || s.phase === 'defeated')) { opRestart(s); replan = true; tag = 'restart'; }
    if (s.phase === 'submitted') s.submittedMood = r.submittedMood || s.submittedMood;
    s.lastLevel = r.level;
    s.notes = [];
    if (s.phase === 'defeated') {
      /* 投降：只在刚投降之后的那一份简报里收尾（交接 02 情况 D），之后停止一切后台干涉。 */
      s.needPlanner = false;
      if (s.curtain === 'pending') { s.turnBrief = str(r.turnBrief, 10000); s.curtain = 'shown'; }
      else { s.turnBrief = ''; s.justDefeated = false; s.curtain = ''; }
      return s;
    }
    if (s.phase === 'unmasked' && !s.activeGame) replan = true;
    if (s.phase === 'masked' && s.needPlanner) replan = true;
    if (replan && s.phase !== 'submitted') {
      s.needPlanner = true;
      s.planReason = tag;
      s.replanReason = str(reason, 900);
      return s;
    }
    s.needPlanner = false;
    var brief = str(r.turnBrief, 10000);
    if (s.phase === 'masked') { var g = guard(brief); s.turnBrief = g.ok ? g.text : s.turnBrief; }
    else s.turnBrief = brief;
    return s;
  }

  function opPlanner(s, op) {
    var r = op.result, guard = modules.kuromakuCopy.guard;
    if (s.phase === 'submitted' || s.phase === 'defeated') { s.needPlanner = false; return s; }
    if (r.stageAnchors) s.stageAnchors = r.stageAnchors;
    if (r.castAndBonds && r.castAndBonds.length) s.castAndBonds = r.castAndBonds;
    if (r.worldMadnessPlan) s.worldMadnessPlan = r.worldMadnessPlan;
    if (r.longTermArc) s.longTermArc = r.longTermArc;
    if (r.prunedFacts.length) {
      var drop = new Set(r.prunedFacts);
      s.factsArchive = s.factsArchive.concat(s.factsLedger.filter(function (f) { return drop.has(f); })).slice(-200);
      s.factsLedger = s.factsLedger.filter(function (f) { return !drop.has(f); });
    }
    if (s.factsLedger.length > FACTS_SOFT * 2) mergeFacts(s, []);
    if (s.phase === 'unmasked') {
      var g = r.activeGame;
      if (g && s.activeGame && op.reason === 'replan') {
        /* 只是重写策略：公开胜利条件不变，只换暗面布局。 */
        s.activeGame = Object.assign({}, s.activeGame, { hiddenScheme: g.hiddenScheme || s.activeGame.hiddenScheme });
      } else if (g) {
        s.gameSeq += 1;
        s.activeGame = Object.assign({}, g, { id: 'g_' + s.gameSeq, startedAtFloor: op.floor });
      }
    } else s.activeGame = null;
    if (op.absorbed) s.absorbedDirectorMeta = op.absorbed;
    var brief = str(r.turnBrief, 10000);
    if (s.phase === 'masked') { var guarded = guard(brief); if (guarded.ok) s.turnBrief = guarded.text; }
    else if (brief) s.turnBrief = brief;
    s.needPlanner = false; s.planReason = ''; s.replanReason = '';
    return s;
  }

  function applyOp(state, op) {
    var s = normalizeState(state);
    switch (op && op.kind) {
      case 'patrol': return opPatrol(s, op);
      case 'planner': return opPlanner(s, op);
      case 'unmask': return opUnmask(s);
      case 'submit': return opSubmit(s);
      case 'victory': return opVictory(s);
      case 'restart': return opRestart(s);
      case 'declare': return opDeclare(s, op);
      case 'quote_confirm': return opQuoteConfirm(s, op);
      case 'quote_cancel': return opQuoteCancel(s);
      case 'replan':
        if (s.phase === 'masked' || s.phase === 'unmasked') { s.needPlanner = true; s.planReason = 'replan'; s.replanReason = str(op.reason, 300); }
        return s;
      default: return s;
    }
  }

  function milestone(prev, next) {
    return prev.phase !== next.phase || prev.score !== next.score || prev.declarations.length !== next.declarations.length || prev.history.length !== next.history.length;
  }

  /* ---------- 模型回复的整理（类型、长度、枚举都收紧；拿不准的一律按「没有发生」处理） ---------- */

  function parseJson(raw) {
    var text = String(raw || '').split(String.fromCharCode(0xFEFF)).join('').trim();
    var fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
    if (fence) text = fence[1].trim();
    var a = text.indexOf('{'), b = text.lastIndexOf('}');
    if (a < 0 || b <= a) throw new Error('回复里没有 JSON 对象');
    return JSON.parse(text.slice(a, b + 1));
  }

  function normalizeGame(g) {
    g = obj(g);
    if (!str(g.title) || !str(g.kuromakuWinCondition) || !str(g.playerWinCondition)) return null;
    var h = obj(g.hiddenScheme);
    return { title: str(g.title, 100), kuromakuWinCondition: str(g.kuromakuWinCondition, 600), playerWinCondition: str(g.playerWinCondition, 600),
      deadlineOrClock: str(g.deadlineOrClock, 300), publicTaunt: str(g.publicTaunt, 600),
      hiddenScheme: { blackBoxesUsed: strings(h.blackBoxesUsed, 12, 600), declarationExploits: strings(h.declarationExploits, 10, 600),
        beats: arr(h.beats).slice(0, 8).map(function (b, i) {
          b = obj(b);
          return { beat: int(b.beat, i + 1), name: str(b.name, 80), sceneAndPressure: str(b.sceneAndPressure, 1200),
            emotionalKnife: str(b.emotionalKnife, 900), goal: str(b.goal, 900) };
        }),
        fallbackPivot: str(h.fallbackPivot, 1000) } };
  }

  function normalizePlanner(raw) {
    var r = obj(raw), plan = obj(r.worldMadnessPlan), arc = obj(r.longTermArc), anchors = obj(r.stageAnchors);
    var src = strings(anchors.sourceElements, 8, 500), soil = str(anchors.soilNote, 1000);
    return {
      stageAnchors: src.length || soil ? { sourceElements: src, soilNote: soil } : null,
      castAndBonds: arr(r.castAndBonds).slice(0, CAST_MAX).map(function (c) {
        c = obj(c);
        return { name: str(c.name, 80), role: str(c.role, 400), desireAndWeakness: str(c.desireAndWeakness, 500),
          independentLink: str(c.independentLink, 500), tragedyUse: str(c.tragedyUse, 700) };
      }).filter(function (c) { return c.name; }),
      worldMadnessPlan: r.worldMadnessPlan ? { theme: str(plan.theme, 600), erosions: arr(plan.erosions).slice(0, MADNESS_SOFT + 2).map(function (e, i) {
        e = obj(e);
        return { id: str(e.id, 20) || 'e' + (i + 1), target: str(e.target, 240), baseline: str(e.baseline, 600), distortion: str(e.distortion, 1000),
          stage: pick(['latent', 'creeping', 'overt', 'purged'], e.stage, 'latent'), observableSigns: str(e.observableSigns, 600) };
      }).filter(function (e) { return e.target; }) } : null,
      longTermArc: str(arc.title) || str(arc.strategySummary) ? { title: str(arc.title, 100), targetCherished: str(arc.targetCherished, 300),
        loveShieldNote: str(arc.loveShieldNote, 600), strategySummary: str(arc.strategySummary, 2600),
        objectiveClock: strings(arc.objectiveClock, 8, 500) } : null,
      activeGame: r.activeGame ? normalizeGame(r.activeGame) : null,
      prunedFacts: strings(r.prunedFacts, 40, 600),
      turnBrief: str(r.turnBrief, 10000)
    };
  }

  function normalizePatrol(raw) {
    var r = obj(raw), t = obj(r.transitions), g = obj(r.gameResolution), e = obj(r.strategyEval);
    return {
      summary: str(r.summary, 200),
      newConfirmedFacts: strings(r.newConfirmedFacts, 12, 500),
      factGapsNoted: strings(r.factGapsNoted, 8, 500),
      cherishedUpdates: arr(r.cherishedUpdates).slice(0, 10).map(function (c) {
        c = obj(c);
        return { name: str(c.name, 80), kind: pick(['person', 'bond', 'place', 'item', 'belief'], c.kind, 'person'), loveShield: c.loveShield === true,
          status: pick(['intact', 'threatened', 'saved', 'shattered'], c.status, 'intact'), note: str(c.note, 400) };
      }).filter(function (c) { return c.name; }),
      madnessUpdates: arr(r.madnessUpdates).slice(0, 12).map(function (m) { m = obj(m); return { id: str(m.id, 20), stage: pick(['latent', 'creeping', 'overt', 'purged'], m.stage, ''), note: str(m.note, 400) }; }).filter(function (m) { return m.id; }),
      transitions: { unmaskTriggered: t.unmaskTriggered === true, triggerSubmitted: t.triggerSubmitted === true, triggerDefeated: t.triggerDefeated === true,
        triggerRestart: t.triggerRestart === true, reason: str(t.reason, 400) },
      outcome: pick(['none', 'ongoing', 'player_win', 'kuromaku_win'], g.outcome, 'none'), recordNote: str(g.recordNote, 240),
      declarationUpdates: arr(r.declarationUpdates).map(function (u) { u = obj(u); return { id: str(u.id, 20), status: str(u.status, 20) }; }).filter(function (u) { return u.id; }),
      level: pick(['S0', 'S1', 'S2'], e.level, 'S0'), needReplan: e.needReplan === true || e.level === 'S2', replanReason: str(e.replanReason, 900),
      submittedMood: pick(['merciful', 'playful', 'cruel'], r.submittedMood, ''),
      turnBrief: str(r.turnBrief, 10000)
    };
  }

  /* 宣言裁决的硬规则（交接 00 第二节）：模型给判断，程序定三态。 */
  function settleJudge(raw, score, opts) {
    var r = obj(raw), cost = Math.max(1, int(r.cost, 1)), exact = str(r.exactText, 400);
    var decision = pick(['approved', 'quoted', 'rejected'], r.decision, 'rejected');
    var reason = pick(['insufficient_score', 'wish_machine', 'too_broad', 'ambiguous'], r.rejectReason, decision === 'rejected' ? 'ambiguous' : '');
    var agreed = opts.userConfirmedPrice === true || (Number.isFinite(opts.maxBudget) && cost <= opts.maxBudget);
    var want = decision;
    if (decision !== 'rejected') {
      if (!exact) { decision = 'rejected'; reason = 'ambiguous'; }
      else if (score < cost) { decision = 'rejected'; reason = 'insufficient_score'; }
      else decision = cost === 1 || agreed ? 'approved' : 'quoted';
    }
    return { decision: decision, rejectReason: decision === 'rejected' ? reason : '', cost: cost, pricingReason: str(r.pricingReason, 300), exactText: decision === 'rejected' ? '' : exact,
      scopeSummary: decision === 'rejected' ? '' : str(r.scopeSummary, 200), baselineAssessment: str(r.baselineAssessment, 600), loopholeNotes: str(r.loopholeNotes, 800),
      kuromakuReply: str(r.kuromakuReply, 600), consistent: want === decision };
  }

  function normalizeGate(raw) {
    var r = obj(raw), budget = r.maxBudget == null || r.maxBudget === '' ? null : Number(r.maxBudget);
    return { intent: pick(['none', 'unmask', 'declaration_request', 'confirm_quote', 'cancel_quote', 'submit', 'victory_claim', 'restart'], r.intent, 'none'),
      confidence: r.confidence === 'high' ? 'high' : 'low', declarationProposal: str(r.declarationProposal, 400),
      maxBudget: Number.isFinite(budget) ? budget : (/无论|多少|几点/.test(String(r.maxBudget || '')) ? Infinity : null), reason: str(r.reason, 80) };
  }

  /* 本地预筛：宁可多放行（再由 instant_gate 判），也不让 95% 的普通发言去调模型。 */
  var NAME_RE = /九十九|夜梦|读者|温柔的少女/;
  var YOU_RE = /你|妳/;
  var BLUNT_RE = /幕后黑手|真面目|别装了|别再装|演戏|摊牌|掀桌|伪装|面具|始作俑者|罪魁祸首/;
  var ACCUSE_RE = /幕后|黑手|黑幕|伪装|面具|演戏|别装|装了|装下去|搞的鬼|操纵|一手策划|始作俑者|真面目|罪魁|主谋|摊牌|掀桌|识破|看穿|揭穿/;
  var DECLARE_RE = /宣言|立誓|发誓|起誓|立约|契约|承诺|保证|担保|胜点|一点|两点|几点/;
  var QUOTE_RE = /接受|同意|成交|就这么定|付|好的|可以|行吧|没问题|算了|放弃|不要了|拒绝|太贵|不买|取消/;
  var SUBMIT_RE = /主人|屈服|臣服|投降|认输|求饶|求求|奴隶|服从|跪/;
  var VICTORY_RE = /胜利|赢|投降|认输|收手|五十|50|宣言/;
  var RESTART_RE = /反抗|宣战|撕毁|不再|不当|不做|重新|再来|再开|重开|棋局|挑战|决斗|再下|一局|摆开/;
  function prefilter(state, text) {
    var t = String(text || '');
    if (!t.trim() || !state) return false;
    if (state.phase === 'masked') return NAME_RE.test(t) && ACCUSE_RE.test(t) || YOU_RE.test(t) && BLUNT_RE.test(t);
    if (state.phase === 'unmasked') return DECLARE_RE.test(t) || (!!state.pendingQuote && QUOTE_RE.test(t)) || SUBMIT_RE.test(t) || (state.score >= VICTORY && VICTORY_RE.test(t));
    return RESTART_RE.test(t);
  }

  function withTimeout(promise, ms, controller) {
    var timer;
    return Promise.race([promise, new Promise(function (_yes, no) {
      timer = setTimeout(function () { if (controller) controller.abort(); no(Object.assign(new Error('超时'), { name: 'TimeoutError' })); }, ms);
      if (timer && timer.unref) timer.unref();
    })]).finally(function () { clearTimeout(timer); });
  }

  /* ---------- 运行时 ---------- */

  function createKuromaku(env, kit, llm, deps) {
    var host = env.host, copy = modules.kuromakuCopy, turns = modules.skillTurns, kernel = modules.agentKernel;
    var listeners = new Set(), stops = [], disposed = false, generating = false;
    var session = null, lastPhase = Object.create(null), skew = Object.create(null), claimed = Object.create(null);
    var assistantToolOn = false;

    function owner() { return kernel.chatOwner(kit.context()); }
    function hash(key) { return modules.directorCore.hashId(String(key)); }
    function view() { return turns.createChatView(kit.rawChat(), kit.cleanText); }
    function tell(reason) { listeners.forEach(function (fn) { try { fn(reason); } catch (_) { /* 界面自己的错 */ } }); }
    function warn(label, error) { env.console.warn('[ReaderII] 黑幕 · ' + label, error); }

    /* 账号级设置：是否已确认过后台模型；悬浮球开关（panel）、吸在哪边与纵向位置（ballSide / ballY）、面板是否收成球（panelFolded，默认收着）。 */
    function getSettings() {
      var ctx = kit.context(), bag = ctx && ctx.extensionSettings && ctx.extensionSettings.reader_ii;
      return Object.assign({ apiReviewed: false, panel: false, ballSide: 'right', ballY: null, panelFolded: true },
        bag && modules.isObject(bag.kuromaku) ? bag.kuromaku : kit.localRead(SETTINGS_LOCAL_KEY, {}));
    }
    function saveSettings(patch) {
      var next = Object.assign(getSettings(), patch || {}), ctx = kit.context();
      kit.localWrite(SETTINGS_LOCAL_KEY, next);
      if (ctx && ctx.extensionSettings) {
        ctx.extensionSettings.reader_ii = Object.assign({}, ctx.extensionSettings.reader_ii, { kuromaku: next });
        if (typeof ctx.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
      }
      tell('settings');
      return next;
    }

    /* ---------- 这个聊天能不能跑 ---------- */
    function persona() { return String(kit.readChatValue('dream_persona') || 'reader'); }
    function readerMode() {
      var core = null;
      try { core = deps.core && deps.core(); } catch (_) { core = null; }
      try { if (core && typeof core.isCoexisting === 'function' && core.isCoexisting()) return 'coexist'; } catch (_) { /* 当作没有 */ }
      try { if (core && typeof core.isEnabled === 'function' && core.isEnabled()) return 'generic'; } catch (_) { /* 当作没有 */ }
      try { if (host.ReaderCore && host.ReaderCore.__reader_core_api !== true) return 'coexist'; } catch (_) { /* 同源 */ }
      return '';
    }
    function packageOn() {
      var rt = deps.runtime;
      if (!rt || typeof rt.status !== 'function') return true;
      try {
        var cfg = rt.getSettings(), levels = rt.status(NAME);
        return !!levels && levels.enabled && !levels.paused && !cfg.paused;
      } catch (_) { return true; }
    }
    function reason(skipPackage) {
      if (disposed) return 'disposed';
      if (!owner().key) return 'nochat';
      if (persona() !== 'kuromaku') return 'persona';
      var mode = readerMode();
      if (!mode) return 'reader';
      if (mode === 'coexist' && skew[owner().key] === true && !claimed[owner().key]) return 'skew';
      if (!skipPackage && !packageOn()) return 'off';
      return '';
    }
    function activeHere() { return !reason(); }

    /* ---------- 存储 ---------- */
    function emptyData(key) { return { version: 1, chat: key, seq: 0, base: null, entries: [], gated: [] }; }
    function dirOf(key) { return DATA_ROOT + hash(key); }
    async function readData(path) {
      try {
        var text = await deps.vfs.readText(path);
        var value = text ? JSON.parse(text) : null;
        return modules.isObject(value) && Array.isArray(value.entries) ? value : null;
      } catch (_) { return null; }
    }
    function ensure() {
      var who = owner();
      if (!who.key) return Promise.resolve(null);
      if (session && session.key === who.key) return session.loading;
      var s = session = { key: who.key, dir: dirOf(who.key), data: emptyData(who.key), loaded: false, lock: Promise.resolve(), revision: 0 };
      s.loading = (async function () {
        var data = await readData(s.dir + '/state.json');
        if (!data) {
          /* 分支聊天：聊天变量里的指针还指着原来那份档，就抄一份过来，各自往下演。 */
          var ref = kit.readChatValue(CHAT_REF_KEY), mine = hash(who.key);
          if (modules.isObject(ref) && typeof ref.hash === 'string' && ref.hash !== mine && /^[a-f0-9]{16}$/.test(ref.hash)) {
            var inherited = await readData(DATA_ROOT + ref.hash + '/state.json');
            if (inherited && session === s) { data = inherited; data.chat = who.key; await deps.vfs.write(s.dir + '/state.json', JSON.stringify(data)); }
          }
        }
        if (session !== s) return s;
        if (data) s.data = Object.assign(emptyData(who.key), data);
        s.loaded = true;
        var ref2 = kit.readChatValue(CHAT_REF_KEY);
        if (s.data.base && !(modules.isObject(ref2) && ref2.hash === hash(who.key))) kit.writeChatValue(CHAT_REF_KEY, { hash: hash(who.key) });
        var now = effective('normal');
        if (now) lastPhase[who.key] = now.phase;
        tell('load');
        return s;
      })().catch(function (error) { warn('读取状态', error); s.loaded = true; return s; });
      return s.loading;
    }
    function ready() { var who = owner(); return !!(session && session.key === who.key && session.loaded); }
    async function persist(s) {
      s.revision += 1;
      await deps.vfs.write(s.dir + '/state.json', JSON.stringify(s.data));
      var ref = kit.readChatValue(CHAT_REF_KEY);
      if (!(modules.isObject(ref) && ref.hash === hash(s.key))) kit.writeChatValue(CHAT_REF_KEY, { hash: hash(s.key) });
    }

    /* ---------- 取快照 ---------- */
    function keyOf(e) { return [e.floor, e.rank || 0, e.seq || 0]; }
    function before(a, b) {
      var x = keyOf(a), y = keyOf(b);
      for (var i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
      return false;
    }
    function matches(e, v, maxFloor) { return turns.snapshotMatches(e, v, maxFloor); }
    function chain(data, v, maxFloor) {
      var list = data.entries.filter(function (e) { return matches(e, v, maxFloor); });
      list.sort(function (a, b) { return before(a, b) ? -1 : before(b, a) ? 1 : 0; });
      return list;
    }
    function latest(data, v, maxFloor) {
      var list = chain(data, v, maxFloor);
      return list.length ? list[list.length - 1] : data.base;
    }
    function effective(type, v) {
      if (!ready()) return null;
      v = v || view();
      var at = turns.injectionAnchor(v, type || 'normal');
      var e = latest(session.data, v, at.maxFloor);
      return e ? normalizeState(e.state) : null;
    }
    function currentPhase(type) {
      var who = owner();
      if (!who.key) return 'masked';
      if (!ready()) { ensure(); return lastPhase[who.key] || 'masked'; }
      var s = effective(type);
      var phase = s ? s.phase : 'masked';
      lastPhase[who.key] = phase;
      return phase;
    }

    /*
     * 提交：在锁里重读当前聊天视图，核对锚定楼层还在（expect 是开工时那一楼的指纹）；按排序键插进去，
     * 再把排在它后面、仍对得上当前聊天的快照按各自的 op 重放一遍。只有锚定楼层本身被删 / 改 / 重掷才作废这次结果。
     */
    function locked(s, fn) {
      var run = s.lock.then(fn, fn);
      s.lock = run.catch(function () {});
      return run;
    }
    function trim(data) {
      var keep = data.entries.filter(function (e) { return e.mark; }).sort(function (a, b) { return a.seq - b.seq; }).slice(-MARKS);
      var rest = data.entries.filter(function (e) { return !e.mark; }).sort(function (a, b) { return a.seq - b.seq; }).slice(-RING);
      data.entries = keep.concat(rest).sort(function (a, b) { return a.seq - b.seq; });
    }
    async function commit(floor, rank, origin, op, expect) {
      var s = await ensure();
      if (!s) return null;
      return locked(s, async function () {
        if (session !== s || owner().key !== s.key) return null;
        var v = view(), anchor = turns.anchorOf(v, floor);
        if (floor >= 0 && (!anchor.contentHash || expect && (expect.contentHash !== anchor.contentHash || expect.tailHash !== anchor.tailHash))) return null;
        var data = s.data;
        if (!data.base) data.base = { floor: -1, contentHash: '', tailHash: '', rank: 0, seq: 0, at: Date.now(), origin: 'init', op: { kind: 'init' }, state: initialState() };
        var entry = { floor: floor, contentHash: anchor.contentHash, tailHash: anchor.tailHash, rank: rank, seq: ++data.seq, at: Date.now(), origin: origin, op: op, state: null };
        var list = chain(data, v, Infinity).concat([entry]).sort(function (a, b) { return before(a, b) ? -1 : before(b, a) ? 1 : 0; });
        var index = list.indexOf(entry), prev = index > 0 ? list[index - 1] : data.base;
        for (var i = index; i < list.length; i++) {
          var p = i === index ? prev : list[i - 1], prior = normalizeState(p.state);
          list[i].state = applyOp(prior, list[i].op);
          list[i].mark = list[i].mark || milestone(prior, normalizeState(list[i].state));
        }
        data.entries.push(entry);
        trim(data);
        await persist(s);
        var phaseNow = effective('normal', v);
        if (phaseNow) lastPhase[s.key] = phaseNow.phase;
        tell('commit');
        syncAssistantTool();
        return entry;
      });
    }
    async function ensureBase() {
      var s = await ensure();
      if (!s || s.data.base) return s;
      return locked(s, async function () {
        if (!s.data.base) {
          s.data.base = { floor: -1, contentHash: '', tailHash: '', rank: 0, seq: 0, at: Date.now(), origin: 'init', op: { kind: 'init' }, state: initialState() };
          await persist(s);
        }
        return s;
      });
    }

    /* ---------- 模型与可调限额 ---------- */
    function limits() {
      var rt = null;
      try { rt = deps.runtime && typeof deps.runtime.status === 'function' ? deps.runtime.status(NAME) : null; } catch (_) { rt = null; }
      var raw = Object.assign({}, getSettings(), rt && modules.isObject(rt.settings) ? rt.settings : {});
      return {
        plannerMaxTokens: clamp(raw.plannerMaxTokens, 1024, 65536, DEFAULT_LIMITS.plannerMaxTokens),
        patrolMaxTokens: clamp(raw.patrolMaxTokens, 512, 65536, DEFAULT_LIMITS.patrolMaxTokens),
        gateMaxTokens: clamp(raw.gateMaxTokens, 128, 32768, DEFAULT_LIMITS.gateMaxTokens),
        timeoutMs: clamp(raw.timeoutSec, 15, 900, DEFAULT_LIMITS.timeoutSec) * 1000,
        gateTimeoutMs: clamp(raw.gateTimeoutSec, 3, 300, DEFAULT_LIMITS.gateTimeoutSec) * 1000
      };
    }
    function prompt(name) {
      var item = deps.runtime && deps.runtime.get ? deps.runtime.get(NAME) : null;
      var file = item && item.files && item.files['prompts/' + name + '.md'];
      var body = typeof file === 'string' && file.trim() ? file : copy.prompts()[name] || '';
      return body.split('${user.name}').join(kit.names().user);
    }
    async function ask(role, name, input, opts) {
      opts = opts || {};
      var cfg = limits();
      var maxTokens = opts.maxTokens || (role === 'planner' ? cfg.plannerMaxTokens : role === 'gate' ? cfg.gateMaxTokens : cfg.patrolMaxTokens);
      var timeoutMs = opts.timeoutMs || (role === 'gate' ? cfg.gateTimeoutMs : cfg.timeoutMs);
      var messages = [{ role: 'system', content: prompt(name) }, { role: 'user', content: JSON.stringify(input, null, 1) }];
      var problem = '';
      for (var attempt = 0; attempt < (opts.retries == null ? 2 : opts.retries + 1); attempt++) {
        var raw = await llm.chatTask({ kind: 'skill/' + NAME + '/' + role, messages: messages, maxTokens: maxTokens, timeoutMs: timeoutMs,
          retries: 0, signal: opts.signal, generationId: 'reader-kuromaku-' + name });
        try { return parseJson(raw); } catch (error) {
          problem = error.message;
          messages = messages.concat([{ role: 'assistant', content: String(raw || '') }, { role: 'user', content: modules.promptText('prompt.retry.format', { error: problem }, NAME) + '\n' + problem }]);
        }
      }
      throw new Error('回复不是约定的 JSON：' + problem);
    }

    /* 这一角色最终落到哪个连接上：用于第 4 步引导的「情况 A / B」与继承来源的说法。 */
    var HOP = { director: '总导演', director_judge: '场记', agent: '主助手', tavern: '酒馆当前连接', default: '默认独立方案' };
    function tavernUsable() { var ctx = kit.context() || {}; return !!ctx.mainApi && ctx.onlineStatus !== 'no_connection'; }
    function route(role) {
      var hops = [], selected = '', guard = 0, usable = false;
      try {
        selected = llm.getTaskConnection('skill/' + NAME + '/' + role).selected;
        while (guard++ < 8) {
          if (selected === 'director' || selected === 'director_judge') { hops.push(HOP[selected]); selected = llm.getTaskConnection(selected).selected; continue; }
          var m = /^skill\/kuromaku-game\/(\w+)$/.exec(selected);
          if (m) { hops.push(m[1]); selected = llm.getTaskConnection(selected).selected; continue; }
          break;
        }
        if (selected === 'agent') {
          hops.push(HOP.agent);
          var agent = llm.getAgentConnection();
          usable = agent.selected === 'tavern' ? tavernUsable() : agent.selected === 'default' ? agent.presets.length > 0 || tavernUsable() : !!(agent.dedicated && agent.dedicated.apiurl) || agent.presets.length > 0;
        } else if (selected === 'tavern') { hops.push(HOP.tavern); usable = tavernUsable(); }
        else if (selected === 'default') { hops.push(HOP.default); usable = llm.getAgentConnection().presets.length > 0; }
        else { var preset = llm.getConnectionPreset(selected); hops.push(preset ? preset.name || preset.model : '独立方案'); usable = !!(preset && preset.apiurl); }
      } catch (_) { usable = false; }
      return { usable: usable, label: hops[0] || HOP.agent, hops: hops };
    }
    function readiness() {
      var planner = route('planner'), patrol = route('patrol');
      var labels = [planner.label, patrol.label].filter(function (v, i, a) { return v && a.indexOf(v) === i; });
      return { usable: planner.usable && patrol.usable, inheritedSourceLabel: labels.join('、'), planner: planner, patrol: patrol, gate: route('gate') };
    }

    /* ---------- 喂给模型的材料 ---------- */
    function storyFloors(v, maxFloor, count, clip) {
      return v.recent(maxFloor, count).map(function (item) { return { floor: item.floor, role: item.role, name: item.name, text: modules.directorCore.clipMiddle(item.text, clip) }; });
    }
    function cardInfo() {
      var ctx = kit.context() || {}, c = ctx.characters && ctx.characters[ctx.characterId] || {};
      return { name: kit.names().char, description: modules.directorCore.clipMiddle(str(c.description || c.data && c.data.description), 4000),
        scenario: modules.directorCore.clipMiddle(str(c.scenario || c.data && c.data.scenario), 1500) };
    }
    function historyBrief(s) { return { summary: Object.assign({}, s.stats), recent: s.history.slice(-8) }; }
    function boardForModel(s) {
      return { phase: s.phase, score: s.score, activeGame: s.activeGame, pendingQuote: s.pendingQuote,
        declarations: s.declarations.filter(function (d) { return d.status === 'active'; }), history: historyBrief(s) };
    }

    function patrolInput(s, v, floor) {
      var userFloor = v.previousVisible(floor);
      return Object.assign(boardForModel(s), {
        user: kit.names().user, justUnmasked: s.justUnmasked, justRestarted: s.justRestarted, justDefeated: s.justDefeated,
        stageAnchors: s.stageAnchors, castAndBonds: s.castAndBonds,
        factsLedger: s.factsLedger, factGaps: s.factGaps, cherishedThings: s.cherishedThings, worldMadnessPlan: s.worldMadnessPlan,
        longTermArc: s.longTermArc, submittedMood: s.submittedMood, previousBrief: s.turnBrief,
        earlier: storyFloors(v, userFloor >= 0 ? v.previousVisible(userFloor) : -1, 3, 1500),
        latestTurn: { user: userFloor >= 0 && v.role(userFloor) === 'user' ? modules.directorCore.clipMiddle(v.text(userFloor), 2500) : '',
          ai: modules.directorCore.clipMiddle(v.text(floor), 7000) }
      });
    }
    function plannerInput(s, v, absorbed) {
      return Object.assign(boardForModel(s), {
        user: kit.names().user, reason: s.planReason || 'replan', replanReason: s.replanReason, justUnmasked: s.justUnmasked,
        stageAnchors: s.stageAnchors, castAndBonds: s.castAndBonds,
        worldMadnessPlan: s.worldMadnessPlan, longTermArc: s.longTermArc,
        factsLedger: s.factsLedger, factGaps: s.factGaps, cherishedThings: s.cherishedThings,
        absorbedDirectorOutline: absorbed ? absorbed.outline : undefined, card: cardInfo(), recentStory: storyFloors(v, v.lastVisible(), 12, 2000)
      });
    }

    /* ---------- 导演：一次性吞噬既有大纲；运行期严格互斥 ---------- */
    function director() { try { return deps.director ? deps.director() : null; } catch (_) { return null; } }
    async function absorbOutline(s) {
      if (s.absorbedDirectorMeta) return null;
      var d = director();
      if (!d || typeof d.absorbOutline !== 'function') return null;
      try {
        var outline = await d.absorbOutline();
        return outline && outline.outline ? { outline: modules.directorCore.clipMiddle(outline.outline, 9000), meta: { volumeId: outline.volumeId, title: outline.title, version: outline.version, at: Date.now() } } : null;
      } catch (error) { warn('读取导演大纲', error); return null; }
    }
    function suspendsDirector() {
      if (!activeHere()) return '';
      var s = effective('normal');
      return s && s.phase === 'defeated' ? '' : '当前聊天由黑幕主导，与分卷导演互斥';
    }

    /* ---------- 巡检与编局（运行时托管的代码型钩子） ---------- */
    function patrolled(v, floor) {
      return ready() && session.data.entries.some(function (e) { return e.floor === floor && (e.rank || 0) === 0 && (e.origin === 'patrol' || e.origin === 'planner') && matches(e, v, Infinity); });
    }
    function hasWork() {
      if (!activeHere()) return false;
      if (!ready()) { ensure(); return true; }
      if (!session.data.base) return true;
      var v = view(), s = normalizeState(latest(session.data, v, v.lastVisible()).state), tail = v.lastAssistant();
      if (s.phase === 'defeated' && !s.justDefeated) return false;
      if (s.needPlanner && s.phase !== 'submitted' && s.phase !== 'defeated') return true;
      return tail >= 0 && !patrolled(v, tail);
    }
    function job(phase, title) {
      if (phase === 'masked' || !deps.jobs) return null;
      try { return deps.jobs.start({ owner: NAME, kind: 'patrol', title: title, level: 'minor', open: function () { if (deps.open) deps.open(NAME); } }); } catch (_) { return null; }
    }
    async function runPatrol(ctx, ops) {
      var signal = ops && ops.signal, check = ops && ops.check || function () {};
      var s = await ensureBase();
      if (!s) return { skipped: 'nochat' };
      var card = null, did = [];
      try {
        for (var round = 0; round < 3; round++) {
          check();
          if (!activeHere()) break;
          var v = view(), tail = v.lastAssistant(), top = normalizeState(latest(s.data, v, v.lastVisible()).state);
          if (top.phase === 'defeated' && !top.justDefeated) break;
          if (top.needPlanner && top.planReason === 'init' && top.phase === 'masked') {
            /* 首次激活：先编局（可吞噬一次导演大纲），锚在当前最后一个 AI 楼，那一楼就算巡检过了。 */
            card = card || job(top.phase, '黑幕 · 编局');
            var absorbed = await absorbOutline(top);
            var planned = normalizePlanner(await ask('planner', 'planner', plannerInput(top, v, absorbed), { signal: signal }));
            check();
            await commit(tail, 0, 'planner', { kind: 'planner', result: planned, reason: 'init', floor: tail, absorbed: absorbed ? absorbed.meta : null, at: Date.now() }, tail >= 0 ? turns.anchorOf(v, tail) : null);
            did.push('planner');
            continue;
          }
          if (tail >= 0 && !patrolled(v, tail) && (top.phase !== 'defeated' || top.justDefeated)) {
            var expect = turns.anchorOf(v, tail), prior = normalizeState(latest(s.data, v, tail - 1).state);
            card = card || job(prior.phase, '黑幕 · 巡检');
            if (card) card.update({ stage: '巡检第 ' + tail + ' 楼' });
            var result = normalizePatrol(await ask('patrol', 'patrol', patrolInput(prior, v, tail), { signal: signal }));
            check();
            var entry = await commit(tail, 0, 'patrol', { kind: 'patrol', result: result, floor: tail, at: Date.now() }, expect);
            did.push(entry ? 'patrol' : 'stale');
            if (!entry) break;
            continue;
          }
          var head = latest(s.data, v, v.lastVisible()), now = normalizeState(head.state);
          if (now.needPlanner && (now.phase === 'masked' || now.phase === 'unmasked')) {
            card = card || job(now.phase, '黑幕 · 编局');
            if (card) card.update({ stage: '编局' });
            var absorb2 = now.planReason === 'init' ? await absorbOutline(now) : null;
            var plan = normalizePlanner(await ask('planner', 'planner', plannerInput(now, v, absorb2), { signal: signal }));
            check();
            var rank = (head.rank || 0) === 1 ? 2 : head.rank || 0;
            var committed = await commit(head.floor, rank, 'planner', { kind: 'planner', result: plan, reason: now.planReason === 'replan' && now.activeGame ? 'replan' : now.planReason || 'replan',
              floor: head.floor, absorbed: absorb2 ? absorb2.meta : null, at: Date.now() }, head.floor >= 0 ? { contentHash: head.contentHash, tailHash: head.tailHash } : null);
            did.push(committed ? 'planner' : 'stale');
            if (!committed) break;
            continue;
          }
          break;
        }
        if (card) card.done(did.join(' → ') || '无事');
      } catch (error) {
        if (card) { if (signal && signal.aborted) card.cancelled('已停止'); else card.fail(String(error && error.message || error)); }
        throw error;
      }
      var after = effective('normal');
      return { did: did, phase: after ? after.phase : 'masked', score: after && after.phase !== 'masked' ? after.score : undefined };
    }

    /* ---------- 门控：MESSAGE_SENT（与改楼后重新生成时的补判） ---------- */
    function gated(v, floor) {
      return ready() && session.data.gated.some(function (g) { return g.floor === floor && matches(g, v, Infinity); });
    }
    async function remember(v, floor, intent) {
      var s = session;
      if (!s) return;
      await locked(s, async function () {
        var a = turns.anchorOf(v, floor);
        s.data.gated = s.data.gated.filter(function (g) { return !(g.floor === floor && g.contentHash === a.contentHash); }).concat([Object.assign(a, { intent: intent })]).slice(-GATED);
        await persist(s);
      });
    }
    async function judge(state, proposal, opts, signal) {
      var v = view();
      var raw = await ask('patrol', 'declaration_judge', Object.assign(boardForModel(state), {
        user: kit.names().user, currentScore: state.score, userConfirmedPrice: opts.userConfirmedPrice === true,
        maxBudget: Number.isFinite(opts.maxBudget) ? opts.maxBudget : opts.maxBudget === Infinity ? '不设上限' : null, declarationProposal: proposal,
        factsLedger: state.factsLedger, cherishedThings: state.cherishedThings, recentStory: storyFloors(v, v.lastVisible(), 4, 1500)
      }), { signal: signal });
      return settleJudge(raw, state.score, opts);
    }
    async function gateFloor(floor, source) {
      if (!activeHere()) return null;
      var s = await ensureBase();
      if (!s || !activeHere()) return null;
      var v = view();
      if (floor < 0 || v.role(floor) !== 'user' || gated(v, floor)) return null;
      var state = normalizeState(latest(s.data, v, floor).state), text = v.text(floor);
      if (!prefilter(state, text)) return null;
      if (!route('gate').usable) return null;
      var cfg = limits(), controller = new AbortController(), result;
      try {
        result = normalizeGate(await withTimeout(ask('gate', 'instant_gate', { phase: state.phase, currentScore: state.score, hasPendingQuote: !!state.pendingQuote,
          pendingQuote: state.pendingQuote ? { cost: state.pendingQuote.cost, exactText: state.pendingQuote.exactText } : null, userInput: text },
          { signal: controller.signal, maxTokens: cfg.gateMaxTokens, timeoutMs: cfg.gateTimeoutMs, retries: 0 }), cfg.gateTimeoutMs, controller));
      } catch (error) { if (error && error.name !== 'TimeoutError') warn('门控', error); return null; }
      await remember(v, floor, result.intent);
      if (result.confidence !== 'high' || result.intent === 'none') return null;
      var expect = turns.anchorOf(v, floor);
      return act(result, state, floor, 0, source || 'gate', expect, true);
    }
    /* 把一次判定落成 op（门控、面板、助手共用）。wait 为真时宣言裁决最多等门控超时与 JUDGE_WAIT_MS 的较大值，超时就在后台裁完再落盘。 */
    async function act(intent, state, floor, rank, source, expect, wait) {
      var kind = { unmask: 'unmask', submit: 'submit', victory_claim: 'victory', restart: 'restart', confirm_quote: 'quote_confirm', cancel_quote: 'quote_cancel' }[intent.intent];
      if (kind === 'unmask' && state.phase !== 'masked') return null;
      if ((kind === 'submit' || kind === 'quote_confirm' || kind === 'quote_cancel') && state.phase !== 'unmasked') return null;
      if (kind === 'victory' && !(state.phase === 'unmasked' && state.score >= VICTORY)) return null;
      if (kind === 'restart' && state.phase !== 'submitted' && state.phase !== 'defeated') return null;
      if ((kind === 'quote_confirm' || kind === 'quote_cancel') && !state.pendingQuote) return null;
      if (kind) {
        var entry = await commit(floor, rank, source, { kind: kind, floor: floor, at: Date.now() }, expect);
        if (entry && (kind === 'unmask' || kind === 'restart')) armPatrol(300);
        return entry ? { kind: kind } : null;
      }
      if (intent.intent !== 'declaration_request' || state.phase !== 'unmasked' || !intent.declarationProposal) return null;
      var verdict = judge(state, intent.declarationProposal, { maxBudget: intent.maxBudget, userConfirmedPrice: intent.userConfirmedPrice === true }).then(function (j) {
        return commit(floor, rank, source, { kind: 'declare', judge: j, floor: floor, at: Date.now() }, expect).then(function (entry) { return entry ? { kind: 'declare', judge: publicJudge(j) } : null; });
      });
      if (!wait) return verdict;
      var waitCfg = limits();
      try { return await withTimeout(verdict, Math.min(waitCfg.timeoutMs, Math.max(waitCfg.gateTimeoutMs, JUDGE_WAIT_MS))); }
      catch (error) { verdict.catch(function (e) { warn('宣言裁决', e); }); return null; }
    }
    function publicJudge(j) {
      return { decision: j.decision, rejectReason: j.rejectReason, cost: j.cost, pricingReason: j.pricingReason, exactText: j.exactText, scopeSummary: j.scopeSummary, kuromakuReply: j.consistent === false ? '' : j.kuromakuReply };
    }

    /* ---------- 面板与助手的动作（锚在当前最后一楼，次序 1：读完这一楼之后做的事） ---------- */
    async function tailAction(fn) {
      if (!activeHere()) throw new Error(reasonText(reason()) || '黑幕没有在这个聊天里运行');
      var s = await ensureBase();
      var v = view(), floor = v.lastVisible(), state = normalizeState(latest(s.data, v, floor).state);
      return fn(state, floor, floor >= 0 ? turns.anchorOf(v, floor) : null);
    }
    var actions = {
      unmask: function (source) { return tailAction(function (st, floor, expect) { return act({ intent: 'unmask' }, st, floor, 1, source || 'panel', expect); }); },
      declare: function (text, maxBudget, source) {
        return tailAction(function (st, floor, expect) {
          if (st.phase !== 'unmasked') throw new Error('现在不在对弈期');
          return act({ intent: 'declaration_request', declarationProposal: str(text, 400), maxBudget: maxBudget == null || maxBudget === '' ? null : Number(maxBudget) }, st, floor, 1, source || 'panel', expect, false);
        });
      },
      confirmQuote: function (source) { return tailAction(function (st, floor, expect) { if (st.pendingQuote && st.score < st.pendingQuote.cost) throw new Error('当前胜点不足以成交这份报价'); return act({ intent: 'confirm_quote' }, st, floor, 1, source || 'panel', expect); }); },
      cancelQuote: function (source) { return tailAction(function (st, floor, expect) { return act({ intent: 'cancel_quote' }, st, floor, 1, source || 'panel', expect); }); },
      victory: function (source) { return tailAction(function (st, floor, expect) { if (st.score < VICTORY) throw new Error('当前胜点不足 50'); return act({ intent: 'victory_claim' }, st, floor, 1, source || 'panel', expect); }); },
      restart: function (source) { return tailAction(function (st, floor, expect) { return act({ intent: 'restart' }, st, floor, 1, source || 'assistant', expect); }); },
      replan: function () { return tailAction(function (st, floor, expect) { return commit(floor, 1, 'panel', { kind: 'replan', reason: '用户要求重新编局', floor: floor, at: Date.now() }, expect).then(function (e) { armPatrol(100); return !!e; }); }); }
    };

    /* ---------- 公开投影（面板、助手、Skill 页数据卡只看得到这些） ---------- */
    function publicView(type) {
      var s = effective(type || 'normal');
      if (!s) return { phase: currentPhase(type), score: 0, ready: ready() };
      if (s.phase === 'masked') return { phase: 'masked', ready: true };
      var g = s.activeGame, q = s.pendingQuote;
      return { phase: s.phase, ready: true, score: s.score, stats: Object.assign({}, s.stats), victoryReady: s.phase === 'unmasked' && s.score >= VICTORY,
        activeGame: g ? { id: g.id, title: g.title, kuromakuWinCondition: g.kuromakuWinCondition, playerWinCondition: g.playerWinCondition, deadlineOrClock: g.deadlineOrClock, publicTaunt: g.publicTaunt } : null,
        pendingQuote: q ? { id: q.id, cost: q.cost, pricingReason: q.pricingReason, exactText: q.exactText, scopeSummary: q.scopeSummary, kuromakuReply: q.kuromakuReply } : null,
        declarations: s.declarations.map(function (d) { return { id: d.id, exactText: d.exactText, scopeSummary: d.scopeSummary, cost: d.cost, status: d.status, createdAtFloor: d.createdAtFloor }; }),
        history: s.history.map(function (h) { return { id: h.id, title: h.title, outcome: h.outcome, note: h.note, scoreAfter: h.scoreAfter, floor: h.floor }; }),
        notes: s.notes.slice() };
    }

    /* ---------- 正文：槽位与桥 ---------- */
    function silent() { var v = kit.readChatValue('dream_silent_mode'); return v === true || v === 'on' || v === '1' || v === 'true'; }
    function briefText(s) {
      if (!s) return '';
      if (s.phase === 'masked') return s.turnBrief ? copy.guard(s.turnBrief).text : '';
      var parts = [];
      if (s.justUnmasked) parts.push(copy.unmaskGuide());
      if (s.turnBrief) parts.push(s.turnBrief);
      if (s.notes.length) parts.push('【本轮即时裁决（公开）】\n' + s.notes.join('\n'));
      if (parts.length && silent()) parts.push(SILENT_LINE);
      return parts.join('\n\n');
    }
    var slotProvider = {
      label: '黑幕简报', position: 4, depth: 1, order: 280, role: 0,
      active: function () { return activeHere(); },
      brief: async function (type) {
        await ensure();
        if (!activeHere()) return '';
        return briefText(effective(type));
      }
    };
    function registerSlot() {
      try { if (deps.runtime && deps.runtime.control) deps.runtime.control(NAME).slot(SLOT_KEY, slotProvider); } catch (error) { warn('槽位', error); }
    }

    /* 原版读者世界书经桥取文案：opts 是它的地点、称呼、发信限制、来信序号开关；只回公开文案。 */
    var bridge = {
      version: 1,
      active: function () { return !disposed; },
      phase: function (type) { return currentPhase(type); },
      view: function (opts) {
        var o = obj(opts);
        return copy.view(currentPhase(generationType()), { place: str(o.place) || '咖啡馆', address: str(o.address) || undefined, letterLimitOff: o.letterLimitOff === true, exprOn: o.exprOn !== false });
      },
      claim: function () { var who = owner(); if (who.key) { claimed[who.key] = true; skew[who.key] = false; } return true; }
    };
    var genType = 'normal';
    function generationType() { return generating ? genType : 'normal'; }

    /* ---------- 助手：分阶段人设、公开棋盘、戳破面具的钩子、非面具期的工具 ---------- */
    function assistantContext() {
      var phase = persona() === 'kuromaku' ? currentPhase('normal') : 'masked';
      var card = copy.assistant(phase), out = { phase: phase, name: card.name, card: card.card, board: '' };
      if (phase !== 'masked' && activeHere()) out.board = copy.board(publicView('normal'));
      return out;
    }
    async function beforeAssistantRun(payload) {
      if (!activeHere() || !payload || typeof payload.input !== 'string') { syncAssistantTool(); return; }
      var s = await ensureBase(), v = view(), state = normalizeState(latest(s.data, v, v.lastVisible()).state);
      if (state.phase === 'masked' && prefilter(state, payload.input) && route('gate').usable) {
        try {
          var cfg = limits(), controller = new AbortController();
          var verdict = normalizeGate(await withTimeout(ask('gate', 'instant_gate', { phase: 'masked', currentScore: state.score, hasPendingQuote: false, userInput: payload.input },
            { signal: controller.signal, maxTokens: cfg.gateMaxTokens, timeoutMs: cfg.gateTimeoutMs, retries: 0 }), cfg.gateTimeoutMs, controller));
          if (verdict.intent === 'unmask' && verdict.confidence === 'high') await actions.unmask('assistant');
        } catch (error) { if (error && error.name !== 'TimeoutError') warn('助手门控', error); }
      }
      syncAssistantTool();
    }
    var TOOL = {
      name: 'kuromaku_move', toolset: 'core', effect: 'write', scope: 'chat', source: 'builtin',
      summary: '黑幕棋盘的公开动作：消耗胜点请求宣言（declare）、确认或放弃待定报价（confirm_quote / cancel_quote）、胜点达到 50 后的胜利宣言（victory）、屈服或投降之后的重新宣战（restart）。按棋盘规则当场裁决，返回公开结果。',
      params: [{ name: 'action', type: 'string', required: true, desc: 'declare | confirm_quote | cancel_quote | victory | restart' },
        { name: 'text', type: 'string', desc: '宣言请求的原意（declare 时必填）' }, { name: 'maxBudget', type: 'number', desc: '用户明确给出的胜点预算上限（可空）' }],
      run: async function (args) {
        var a = obj(args), done;
        if (a.action === 'declare') done = await actions.declare(a.text, a.maxBudget, 'assistant');
        else if (a.action === 'confirm_quote') done = await actions.confirmQuote('assistant');
        else if (a.action === 'cancel_quote') done = await actions.cancelQuote('assistant');
        else if (a.action === 'victory') done = await actions.victory('assistant');
        else if (a.action === 'restart') done = await actions.restart('assistant');
        else throw new Error('未知动作：' + a.action);
        var pub = publicView('normal');
        return JSON.stringify({ ok: !!done, result: done && done.judge ? done.judge : done ? done.kind : '本次动作不符合当前棋盘规则，未生效', board: pub.phase === 'masked' ? null : { phase: pub.phase, score: pub.score, pendingQuote: pub.pendingQuote, activeGame: pub.activeGame } });
      }
    };
    function syncAssistantTool() {
      var registry = deps.registry;
      if (!registry) return;
      var want = activeHere() && ready() && currentPhase('normal') !== 'masked';
      try {
        if (want && !assistantToolOn) { registry.registerTool(TOOL); assistantToolOn = true; }
        else if (!want && assistantToolOn) { registry.unregisterTool(TOOL.name); assistantToolOn = false; }
      } catch (error) { warn('助手工具', error); }
    }

    /* ---------- 第 4 步引导（切到黑幕之后） ---------- */
    function apiGuide() {
      if (getSettings().apiReviewed) return null;
      var d = copy.dialog(), r = readiness();
      return { title: d.apiTitle, text: r.usable ? copy.template(d.apiInherited, { inheritedSourceLabel: r.inheritedSourceLabel }) : d.apiMissing,
        go: d.apiGo, later: d.apiLater, missing: !r.usable };
    }
    function openModels() { if (deps.open) deps.open(NAME, { section: 'config' }); return true; }
    function markReviewed() { if (!getSettings().apiReviewed) saveSettings({ apiReviewed: true }); return true; }

    /* ---------- 内置行为包 ---------- */
    var hookImpl = {
      ownJob: true, debounceMs: 1500,
      ready: async function () { await ensure(); return hasWork(); },
      idle: function () { return !generating; },
      run: function (ctx, ops) { return runPatrol(ctx, ops); }
    };
    function armPatrol(delay) {
      try { if (deps.runtime && deps.runtime.control) deps.runtime.control(NAME).arm('patrol', delay); } catch (error) { warn('排队巡检', error); }
    }
    var REASONS = { nochat: '没有打开的聊天', persona: '当前聊天没有选择黑幕人格', reader: '这个聊天没有在用读者（Reader-II 未启用，也没有原版读者）',
      skew: '原版读者世界书需要更新到支持 Reader-II 新黑幕的版本', off: '行为包已关闭或暂停', disposed: '已停止' };
    function reasonText(code) { return REASONS[code] || ''; }
    function packageDef() {
      var prompts = copy.prompts();
      var description = '新黑幕人格（温柔的少女 / 黑幕）的后台对弈：收楼后巡检裁定与编局，发言当轮的意图门控与宣言审题。只在当前聊天选择黑幕人格时运行。';
      var manifest = {
        schema: 'reader-ii-skill/1', name: NAME, title: '黑幕', version: modules.READER_AGENT_VERSION || '1', description: description, scope: 'chat',
        defaults: { enabled: true }, assistantKnowledge: false, anchors: 'keep',
        settings: [
          { key: 'plannerMaxTokens', type: 'number', label: '编局最大输出（tokens）', default: DEFAULT_LIMITS.plannerMaxTokens, min: 1024, max: 65536 },
          { key: 'patrolMaxTokens', type: 'number', label: '巡检与裁决最大输出（tokens）', default: DEFAULT_LIMITS.patrolMaxTokens, min: 512, max: 65536 },
          { key: 'gateMaxTokens', type: 'number', label: '当轮门控最大输出（tokens）', default: DEFAULT_LIMITS.gateMaxTokens, min: 128, max: 32768 },
          { key: 'timeoutSec', type: 'number', label: '后台请求超时（秒）', default: DEFAULT_LIMITS.timeoutSec, min: 15, max: 900, hint: '用于编局、每轮巡检与宣言审题裁决' },
          { key: 'gateTimeoutSec', type: 'number', label: '当轮门控超时（秒）', default: DEFAULT_LIMITS.gateTimeoutSec, min: 3, max: 300, hint: '发言当轮命中关键词时的快速意图判定上限，超时自动放行不阻塞出文' }
        ],
        models: { planner: { follow: 'director' }, patrol: { follow: 'director_judge' }, gate: { follow: 'patrol' } },
        hooks: [{ id: 'patrol', label: '巡检与编局', on: 'after_reply', mode: 'background', per: 'round', debounceMs: 1500, concurrency: 'queue', failLimit: 3,
            rearm: REARM, hold: ['GENERATION_STARTED'], steps: [] },
          { id: 'gate', label: '当轮门控', on: 'user_message', mode: 'blocking', steps: [] }],
        actions: [{ id: 'patrol', label: '立即巡检', steps: [] }, { id: 'replan', label: '重新编局', steps: [] }]
      };
      var files = { 'skill.json': JSON.stringify(manifest, null, 2), 'SKILL.md': '---\nname: ' + NAME + '\ndescription: ' + description + '\n---\n' + description + '\n' };
      Object.keys(prompts).forEach(function (key) { files['prompts/' + key + '.md'] = prompts[key]; });
      return {
        manifest: manifest, builtin: true, hostManaged: true, files: files,
        status: function () {
          var s = ready() ? effective('normal') : null;
          var why = reason(true);
          return { kuromaku: { phase: s ? s.phase : currentPhase('normal'), score: s && s.phase !== 'masked' ? s.score : null, reason: why, reasonText: reasonText(why),
            panel: getSettings().panel, apiReviewed: getSettings().apiReviewed } };
        },
        /*
         * 不进调度器、当场生效的动作：面板显隐只是界面开关，不该排在后台巡检后面、也不必挂任务牌留运行记录。
         * （Skill 页现在用「面板显隐」开关；这里留着给 /skill run kuromaku-game panel 和旧的覆盖清单。）
         */
        direct: {
          panel: function (_input, options) {
            var on = !getSettings().panel;
            if (options && options.dryRun) return { panel: on, dryRun: true };
            saveSettings(on ? { panel: true, panelFolded: true } : { panel: false });
            return { panel: on };
          }
        },
        run: function (id, input, options) {
          if (options && options.dryRun) return { action: id, dryRun: true, phase: currentPhase('normal') };
          if (id === 'patrol') { armPatrol(0); return { queued: true }; }
          if (id === 'replan') return actions.replan();
          throw new Error('未知动作 ' + id);
        },
        data: async function () {
          await ensure();
          return { 'board.json': JSON.stringify(publicView('normal'), null, 2) };
        },
        clearData: async function () {
          var s = await ensure();
          if (!s) return;
          await locked(s, async function () { s.data = emptyData(s.key); await persist(s); });
          tell('clear');
        }
      };
    }

    /* ---------- 宿主事件 ---------- */
    function onHost(name, fn) {
      var stop = deps.onHost ? deps.onHost(name, fn) : kit.on(name, fn);
      if (stop) stops.push(stop);
    }
    onHost('CHAT_CHANGED', function () { generating = false; ensure(); syncAssistantTool(); tell('chat'); });
    onHost('GENERATION_STARTED', function (type, _o, dry) { if (!dry) { generating = true; genType = type || 'normal'; } });
    onHost('GENERATION_ENDED', function () { generating = false; tell('generated'); });
    onHost('GENERATION_STOPPED', function () { generating = false; });
    onHost('GENERATION_AFTER_COMMANDS', async function (type, _o, dry) {
      if (dry) return;
      genType = type || 'normal';
      if (persona() !== 'kuromaku') return;
      await ensure();
      if ((type === 'regenerate' || type === 'swipe') && activeHere()) {
        var v = view(), floor = turns.injectionAnchor(v, type).maxFloor;
        if (floor >= 0 && v.role(floor) === 'user') await gateFloor(floor, 'gate');
      }
    });
    onHost('MESSAGE_SENT', async function (floor) {
      if (persona() !== 'kuromaku') return;
      var v = view(), at = Number.isInteger(Number(floor)) ? Number(floor) : v.lastVisible();
      await gateFloor(at, 'gate');
    });
    ['MESSAGE_DELETED', 'MESSAGE_SWIPED', 'MESSAGE_EDITED', 'MESSAGE_RECEIVED'].forEach(function (name) { onHost(name, function () { syncAssistantTool(); tell('floors'); }); });
    /* 共存：本聊天加载的原版读者核心认不认识这座桥（原版条目在被提示词模板渲染之前还是 EJS 原文）。 */
    onHost('WORLDINFO_ENTRIES_LOADED', function (data) {
      var who = owner();
      if (!who.key || !data) return;
      [data.globalLore, data.characterLore, data.chatLore, data.personaLore].forEach(function (list) {
        arr(list).forEach(function (entry) {
          var text = entry && typeof entry.content === 'string' ? entry.content : '';
          if (!/\/\*\s*DREAM_WORLDBOOK\s+reader-core\b/.test(text) || entry.disable === true || entry.enabled === false) return;
          skew[who.key] = text.indexOf(BRIDGE_KEY) < 0;
        });
      });
    });
    if (deps.registry && typeof deps.registry.on === 'function') stops.push({ stop: deps.registry.on('run:prepare', beforeAssistantRun) });

    copy.setPhaseSource(function (type) { return currentPhase(type || generationType()); });
    try { host[BRIDGE_KEY] = bridge; } catch (error) { warn('桥', error); }
    if (llm.registerSkillModels) llm.registerSkillModels(NAME, packageDef().manifest.models);
    var removePackage = null;
    if (deps.runtime) {
      try {
        deps.runtime.control(NAME).handle('patrol', hookImpl);
        removePackage = deps.runtime.register(packageDef());
      } catch (error) { warn('登记行为包', error); }
    }
    registerSlot();
    ensure();

    return {
      name: NAME,
      ensure: ensure, isActive: activeHere, reason: reason, reasonText: function () { return reasonText(reason()); },
      phase: currentPhase, publicView: publicView, brief: function (type) { return ensure().then(function () { return activeHere() ? briefText(effective(type)) : ''; }); },
      actions: actions, unmask: actions.unmask, declare: actions.declare, confirmQuote: actions.confirmQuote, cancelQuote: actions.cancelQuote,
      victory: actions.victory, restart: actions.restart,
      assistantContext: assistantContext, suspendsDirector: suspendsDirector, readiness: readiness,
      apiGuide: apiGuide, openModels: openModels, markReviewed: markReviewed,
      getSettings: getSettings, saveSettings: saveSettings, registerSlot: registerSlot,
      setPanel: function (on) { return saveSettings({ panel: on !== false }); },
      onChange: function (fn) { listeners.add(fn); return function () { listeners.delete(fn); }; },
      /* 测试与排错用：当前聊天的原始数据（含暗面字段，不给界面）。 */
      _debug: { data: function () { return session && clone(session.data); }, effective: effective, gate: gateFloor, patrol: runPatrol, applyOp: applyOp },
      dispose: function () {
        disposed = true;
        stops.forEach(function (s) { try { if (s && s.stop) s.stop(); else if (typeof s === 'function') s(); } catch (_) { /* ignore */ } });
        try { if (deps.runtime) deps.runtime.control(NAME).release(SLOT_KEY); } catch (_) { /* ignore */ }
        if (removePackage) try { removePackage(); } catch (_) { /* ignore */ }
        if (assistantToolOn && deps.registry) try { deps.registry.unregisterTool(TOOL.name); } catch (_) { /* ignore */ }
        copy.setPhaseSource(null);
        try { if (host[BRIDGE_KEY] === bridge) delete host[BRIDGE_KEY]; } catch (_) { /* ignore */ }
        listeners.clear();
      }
    };
  }

  modules.createKuromaku = createKuromaku;
  modules.kuromakuCore = { applyOp: applyOp, initialState: initialState, normalizeState: normalizeState, settleJudge: settleJudge, normalizePatrol: normalizePatrol,
    normalizePlanner: normalizePlanner, normalizeGate: normalizeGate, prefilter: prefilter, parseJson: parseJson, NAME: NAME, VICTORY: VICTORY, DEFAULT_LIMITS: DEFAULT_LIMITS };
})(typeof globalThis !== 'undefined' ? globalThis : window);
