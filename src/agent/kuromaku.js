(function (root) {
  'use strict';

  /*
   * 新单人格黑幕（「温柔的少女」→ 摘面具为「黑幕」）的后台运行时，也是内置行为包 kuromaku-game 的实现。
   *
   * 存储：ws:/skills-data/kuromaku-game/chats/<聊天哈希>/ 这个目录对助手与别的包遮蔽（providers.js 的私有目录），
   * 引擎经 deps.files（私有存取口）读写；测试与旧宿主没有它时退回 deps.vfs。目录里：
   *   state.json        一串「楼层快照」：每次变化都是一个确定性的 op（patrol 巡检 / planner 编局 / unmask / declare / quote_confirm /
   *                     quote_cancel / submit / victory / restart / replan），连同变化后的完整状态锚在某一楼（正文指纹 + 前文指纹，与导演同一套，见 turns.js）。
   *                     排序键是 (楼层, 次序, 序号)：次序 0 = 这一楼本身（巡检、门控），1 = 读完这一楼之后用户在面板或助手里做的事，2 = 编局交付。
   *                     取状态 = 与当前聊天对得上、楼层不超过本次生成该看的楼层、排序键最大的那一条。删楼、改楼、Swipe、分支因此自动回退。
   *   scripts/v<N>.md   各版整卷剧本。快照里只记版本号、幕号、补丁与索引（script），回滚时版本号自然指回旧版；没有任何快照引用的版本随手删掉。
   *   plan-draft.json   剧本编局进行到一半的断点（agent 会话、草稿工作台、交付但还没落盘的结果）。换页、断流、停下之后沿它接着跑。
   * 提交走每个聊天一把锁；晚到的提交插到中间时，排在它后面、仍对得上的快照按各自的 op 重放（rebase），谁也不覆盖谁。
   *
   * 时机：
   *   · 门控在 MESSAGE_SENT（酒馆会等它，且在世界书与读者核心渲染之前）：本地预筛命中才调 instant_gate，阶段当轮就生效。
   *   · 巡检是运行时托管的代码型钩子：收楼后去抖排队，对照剧本判这一幕走到哪、S0 / S1 / S2，每轮都写简报（S2 也写）。
   *   · 剧本编局是引擎自己管的后台任务（多轮 agent，借总导演的只读工具与勘察材料），不进调度器，所以编局的几分钟里巡检照常跑；
   *     交付时提交到那一刻最新的 AI 楼（次序 2）。首编、下一卷、重写（S2）、摘面具、重启、旧档补编都走它。
   *   · 简报经槽位「kuromaku」注入；面具期的简报在落盘前过一遍防泄露（kuromaku-copy.js 的 guard）。
   * 一局 = 一卷：面具期只有卷；摘面具后每一卷就是一局，公开胜负条件就是这一卷的卷末，结卷时胜点 ±1。
   * 对外：globalThis.__ReaderIIKuromaku 是给原版读者世界书 EJS 的只读桥（阶段 + 填好占位符的公开文案，不含任何暗面字段）。
   */
  var modules = root.__ReaderIIModules = root.__ReaderIIModules || {};
  var NAME = 'kuromaku-game';
  var DATA_ROOT = 'ws:/skills-data/' + NAME + '/chats/';
  var CHAT_REF_KEY = 'reader_ii_kuromaku_ref';
  var SETTINGS_LOCAL_KEY = 'reader_ii_kuromaku_settings_v1';
  var BRIDGE_KEY = '__ReaderIIKuromaku';
  var SLOT_KEY = 'kuromaku';
  /* 新角色条目上的记号（extra 里），与导演的 reader_ii_director 分开：导演完结分流不会动它们。 */
  var ENTRY_MARK = 'reader_ii_kuromaku';
  var RING = 24, MARKS = 40, GATED = 40;
  var JUDGE_WAIT_MS = 20000;
  var DEFAULT_LIMITS = { plannerMaxTokens: 12288, patrolMaxTokens: 6144, gateMaxTokens: 1024, timeoutSec: 180, gateTimeoutSec: 15 };
  /* 巡检钩子连续失败满这么多次，运行时自动暂停它（清单 hooks[].failLimit 同一个数）；编局连续失败满这么多次也不再自动重来。任务牌流式进度最多每 400 毫秒改一次，计时每秒走一格。 */
  var FAIL_LIMIT = 3, STREAM_EMIT_MS = 400, TICK_MS = 1000;
  /* 模型信息（上下文窗口）缓存多久：同导演（director.js 的 MODEL_CACHE_MS）。 */
  var MODEL_CACHE_MS = 10 * 60 * 1000;
  /* 任务牌的说法：[标题后半, 阶段动作]。面具期一律中性（不出现「黑幕 / 胜点 / 棋盘 / 棋局」，也不说「编局 / 巡检」）。 */
  var WORK_WORDS = {
    planner: { masked: ['后台推演', '推演剧情'], open: ['编局', '编局'] },
    patrol: { masked: ['后台整理', '整理第 {floor} 楼'], open: ['巡检', '巡检第 {floor} 楼'] },
    gate: { masked: ['稍候片刻', '读取这一轮发言'], open: ['当轮门控', '判定这一轮发言'] },
    judge: { masked: ['后台审阅', '审阅请求'], open: ['宣言裁决', '审题'] },
    entry: { masked: ['整理人物', '整理人物资料'], open: ['新角色建档', '给新角色建档'] }
  };
  var WORK_ORDER = { planner: 0, judge: 1, patrol: 2, gate: 3, entry: 4 };
  /* 编局牌子上「此刻在做什么」：三种说法在哪个阶段都一样中性，不写槽位名与路径。 */
  var ACTIVITY = { read: '翻阅资料', write: '写草稿', check: '自检' };
  var STALE_TEXT = '楼层在等待期间被改动，这次结果作废（会按新内容重来）';
  var GATE_LABEL = { none: '普通发言', unmask: '摘下面具', declaration_request: '宣言请求', confirm_quote: '确认报价', cancel_quote: '放弃报价', submit: '屈服', victory_claim: '胜利宣言', restart: '重新宣战' };
  /* 交接 00：事实账本活跃 20 条、侵蚀活跃 10 条由编局修剪（提示词里写明）；下面几个是快照里账本的存量上限（12-02 起就有）。 */
  /* 账本存量：事实超出就归档；缝隙与事实同一个上限；珍视之物不设上限（12-04 用户定）。 */
  var FACTS_SOFT = 20, FACTS_HARD = 30, GAPS_MAX = FACTS_HARD, NOTES_MAX = 6;
  var VICTORY = 50;
  var SILENT_LINE = '（静默模式：她本轮不主动现身或来信，以上暗流照常由世界自然推进。）';
  var PHASES = ['masked', 'unmasked', 'submitted', 'defeated'];
  var REARM = ['GENERATION_ENDED', 'GENERATION_STOPPED', 'MESSAGE_RECEIVED', 'MESSAGE_SWIPED', 'MESSAGE_DELETED', 'MESSAGE_EDITED'];
  /* ---------- 剧本编局的固定格式（与 planner.md 之后的运行说明、程序质检一一对应） ---------- */
  var SLOTS = ['notes.md', 'script.md', 'index.json', 'first_brief.md', 'self_check.md'];
  var NOTE_SLOT = 'rewrite_note.md';
  var TASK_LABEL = { init: '首编', next: '下一卷', rewrite: '重写', unmask: '摘面具', restart: '重启', upgrade: '首编' };
  var BOARDS = ['A', 'B', 'C', 'D', 'E'];
  var ACT_LABELS = ['行动预判', '本幕落点', '退路'];
  var MASKED_COLUMNS = ['【当前承接与现场余温】', '【在场活人状态与独立羁绊】', '【本轮暗线推进与客观时钟】', '【情绪温差与戏剧重锤】', '【本轮硬红线与纠偏】'];
  var GAME_FIELDS = ['id', 'title', 'kuromakuWinCondition', 'playerWinCondition', 'deadlineOrClock', 'publicTaunt', 'startedAtFloor', 'volumeNo'];

  function clone(value) { return value == null ? value : JSON.parse(JSON.stringify(value)); }
  function obj(value) { return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
  function arr(value) { return Array.isArray(value) ? value : []; }
  /* limit 只用在宣言裁决与门控（交接里的字段约束）；编局与巡检的输出一律不截。 */
  function str(value, limit) { var s = value == null ? '' : String(value).trim(); return limit && s.length > limit ? s.slice(0, limit) : s; }
  function texts(value) { return arr(value).map(function (item) { return str(item); }).filter(Boolean); }
  function int(value, fallback) { var n = Math.trunc(Number(value)); return Number.isFinite(n) ? n : fallback; }
  function clamp(value, min, max, fallback) { var n = Math.trunc(Number(value)); return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback; }
  function pick(list, value, fallback) { return list.indexOf(value) >= 0 ? value : fallback; }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function fmtCount(value) { var f = modules.directorCore && modules.directorCore.formatCount; return f ? f(value) : String(Math.max(0, Math.trunc(Number(value) || 0))); }
  function fmtElapsed(ms) { var s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? s + ' 秒' : Math.floor(s / 60) + ' 分 ' + pad2(s % 60) + ' 秒'; }
  function abortError(text) { return Object.assign(new Error(text || '已停止'), { name: 'AbortError' }); }
  /* 面具期面向用户的状态句（含报错原文）最后再过一道：万一夹带了暗面字样，换成中性说法。 */
  var SPOILER_RE = /黑幕|胜点|棋盘|棋局|编局|巡检|kuromaku[\w-]*/gi;
  function neutral(text) { return String(text == null ? '' : text).replace(SPOILER_RE, function (w) { return w === '胜点' ? '点数' : '后台'; }); }

  /* ---------- 状态与 op（纯函数，重放时逐条再跑一遍，所以不读外部任何东西） ---------- */

  function initialState() {
    return { version: 2, phase: 'masked', score: 0, justUnmasked: false, justDefeated: false, justRestarted: false,
      needPlanner: true, planReason: 'init', replanReason: '',
      stats: { totalGames: 0, playerWins: 0, kuromakuWins: 0, maxScore: 0, minScore: 0 },
      stageAnchors: null, castAndBonds: [], worldMadnessPlan: { theme: '', erosions: [] }, longTermArc: null, activeGame: null, pendingQuote: null,
      declarations: [], factsLedger: [], factsArchive: [], factGaps: [], cherishedThings: [], history: [], submittedMood: '',
      absorbedDirectorMeta: null, turnBrief: '', notes: [], lastLevel: '', gameSeq: 0, declSeq: 0, curtain: '',
      script: null, volumeNo: 1, volumes: [] };
  }

  /* activeGame 只留公开字段（旧档里的 hiddenScheme 由剧本的幕取代）。 */
  function publicGame(g) {
    if (!g || typeof g !== 'object') return null;
    var out = {};
    GAME_FIELDS.forEach(function (key) { if (g[key] !== undefined && g[key] !== null) out[key] = g[key]; });
    return out;
  }

  /* 快照里的剧本：只有版本号、幕表、幕号、补丁、已用退路，正文在 scripts/v<N>.md。 */
  function normalizeScript(raw) {
    var r = obj(raw), version = int(r.version, 0);
    if (!version) return null;
    var acts = arr(r.acts).map(function (a, i) { a = obj(a); return { n: i + 1, title: str(a.title), landing: str(a.landing) }; });
    return { version: version, title: str(r.title), acts: acts, endings: texts(r.endings), seeds: str(r.seeds), kind: str(r.kind),
      cursor: Math.max(1, Math.min(Math.max(1, acts.length), int(r.cursor, 1))),
      patches: arr(r.patches).map(function (p) { p = obj(p); return { act: int(p.act, 1), text: str(p.text), floor: int(p.floor, -1) }; }).filter(function (p) { return p.text; }),
      usedFallbacks: arr(r.usedFallbacks).map(function (n) { return int(n, 0); }).filter(function (n, i, a) { return n > 0 && a.indexOf(n) === i; }),
      lastRewriteTurn: int(r.lastRewriteTurn, -1) };
  }

  function normalizeState(raw) {
    var base = initialState(), s = Object.assign(base, clone(obj(raw)));
    delete s.literaryMotif;
    s.version = 2;
    s.phase = pick(PHASES, s.phase, 'masked');
    s.score = int(s.score, 0);
    s.stats = Object.assign(initialState().stats, obj(s.stats));
    s.worldMadnessPlan = { theme: str(obj(s.worldMadnessPlan).theme), erosions: arr(obj(s.worldMadnessPlan).erosions) };
    ['castAndBonds', 'declarations', 'factsLedger', 'factsArchive', 'factGaps', 'cherishedThings', 'history', 'notes', 'volumes'].forEach(function (k) { s[k] = arr(s[k]); });
    s.activeGame = publicGame(s.activeGame);
    s.script = normalizeScript(s.script);
    s.volumeNo = Math.max(1, int(s.volumeNo, 1));
    return s;
  }

  /*
   * 这份状态要不要编局、编哪一种：init 首编 / next 下一卷 / rewrite 重写 / unmask 摘面具 / restart 重启 / upgrade 旧档补编；不用编局时是 null。
   * 摘面具后没有进行中的局：这一次编局要写出本局公开面，所以只会是 unmask、restart、next 三种之一。
   */
  function plannerTask(s) {
    if (!s || (s.phase !== 'masked' && s.phase !== 'unmasked')) return null;
    var r = s.needPlanner ? s.planReason : '';
    if (s.phase === 'unmasked' && !s.activeGame) return r === 'unmask' || r === 'restart' || r === 'next' ? r : s.script ? 'unmask' : 'next';
    if (!s.needPlanner) return s.script ? null : 'upgrade';
    if (r === 'init' || r === 'next') return r;
    return s.script ? 'rewrite' : 'upgrade';
  }
  function needsPublic(s) { return !!s && s.phase === 'unmasked' && !s.activeGame; }
  /* 一次编局对应的局面：任务、阶段、第几卷、基于哪一版剧本。局面变了（摘面具、结卷、剧本换版、回滚），在跑的编局作废重来。 */
  function planSig(s) { var kind = plannerTask(s); return kind ? [kind, s.phase, s.volumeNo, s.script ? s.script.version : 0].join('|') : ''; }

  function pushNote(s, line) {
    if (!line) return;
    s.notes = s.notes.concat([String(line)]).slice(-NOTES_MAX);
  }
  function track(s) {
    s.stats.maxScore = Math.max(s.stats.maxScore, s.score);
    s.stats.minScore = Math.min(s.stats.minScore, s.score);
  }
  /* 一局结束（结卷分胜负、屈服、投降、重启）：宣言只在当局游戏内有效，还生效的一律失效。局与局之间立下的宣言归下一局。 */
  function endGame(s) {
    s.activeGame = null; s.pendingQuote = null;
    s.declarations.forEach(function (d) { if (d.status === 'active') d.status = 'expired'; });
  }

  function toPhase(s, phase, flags) {
    s.phase = phase;
    s.justUnmasked = !!(flags && flags.unmasked);
    s.justDefeated = !!(flags && flags.defeated);
    s.justRestarted = !!(flags && flags.restarted);
  }

  /* 要编局：摘面具、结卷、重启这三种由各自的 op 直接定；重写（S2、面板「重新编局」）不盖过已经排着的那几种。 */
  function requestPlanner(s, reason, why) {
    var keep = s.needPlanner && s.planReason && s.planReason !== 'rewrite' && s.planReason !== 'replan';
    s.needPlanner = true;
    if (!keep) s.planReason = reason;
    if (why) s.replanReason = str(why);
  }

  /* 这一卷留档（结卷、或重启时中断），卷号 +1，剧本清空。 */
  function archiveVolume(s, result, note, floor) {
    var sc = s.script;
    s.volumes = s.volumes.concat([{ no: s.volumeNo, title: sc ? sc.title : '', result: result, note: str(note), seeds: sc ? sc.seeds : '', endedAtFloor: floor == null ? -1 : floor }]);
    s.volumeNo += 1;
    s.script = null;
  }

  /* 结卷：面具期只留档；摘面具后这就是本局分出胜负，胜点只在这里动一次（固定 ±1，不采信模型写的分数）。然后编下一卷（下一局）。 */
  function endVolume(s, result, note, floor) {
    if (s.phase === 'unmasked') {
      var win = result === 'player_escaped', g = s.activeGame, sc = s.script;
      s.score += win ? 1 : -1;
      s.stats.totalGames += 1;
      if (win) s.stats.playerWins += 1; else s.stats.kuromakuWins += 1;
      s.history = s.history.concat([{ id: g && g.id ? g.id : 'v' + s.volumeNo, title: g && g.title ? g.title : sc ? sc.title : '', outcome: win ? 'player_win' : 'kuromaku_win',
        note: str(note), scoreAfter: s.score, floor: floor }]);
      endGame(s); track(s);
    }
    archiveVolume(s, result, note, floor);
    s.needPlanner = true; s.planReason = 'next'; s.replanReason = str(note);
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
  function opRestart(s, op) {
    if (s.phase !== 'submitted' && s.phase !== 'defeated') return s;
    /* 重启写新的一卷：屈服或投降时还没演完的那一卷留档为中断。 */
    if (s.script) archiveVolume(s, 'interrupted', '', op && op.floor);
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

  /* 巡检的账本部分（新旧两种输出共用）：已确定的事实、缝隙、珍视之物与爱之护盾、侵蚀进度。 */
  function applyLedger(s, r) {
    mergeFacts(s, arr(r.newConfirmedFacts));
    s.factGaps = s.factGaps.concat(arr(r.factGapsNoted)).filter(function (v, i, a) { return a.indexOf(v) === i; }).slice(-GAPS_MAX);
    arr(r.cherishedUpdates).forEach(function (c) {
      var old = s.cherishedThings.find(function (x) { return x.name === c.name; });
      if (old) Object.assign(old, { kind: c.kind || old.kind, status: c.status || old.status, note: c.note || old.note, loveShield: !!(old.loveShield || c.loveShield) });
      else s.cherishedThings.push(c);
    });
    arr(r.madnessUpdates).forEach(function (m) {
      var e = s.worldMadnessPlan.erosions.find(function (x) { return x.id === m.id; });
      if (e) { e.stage = m.stage || e.stage; if (m.note) e.note = m.note; }
    });
  }

  /*
   * 巡检（新格式，result.v === 2）：账本 → 对照剧本推进幕号（落点成真 +1、被挡下记退路、退路也被封死就重写）、S1 补丁 →
   * 结卷 → 宣言履约 → 阶段跃迁 → 简报。简报每轮都用，S2 也用（重写要好几分钟，这段时间里由它接住局面）。
   * op.scriptVersion 是巡检看的那一版剧本：重放时对不上（中间换了版），幕号、补丁与结卷这几项不认。
   */
  function opPatrol(s, op) {
    var r = op.result;
    if (!r || r.v !== 2) return opPatrolLegacy(s, op);
    var guard = modules.kuromakuCopy.guard;
    applyLedger(s, r);
    var wasUnmasked = s.justUnmasked, wasRestarted = s.justRestarted;
    var playing = s.phase === 'masked' || s.phase === 'unmasked';
    var sc = playing && s.script && op.scriptVersion === s.script.version ? s.script : null;
    var rewrite = '', ended = false;
    if (sc) {
      var at = sc.cursor, progress = obj(r.act).progress;
      if (r.level === 'S1' && r.patch) sc.patches.push({ act: at, text: r.patch, floor: op.floor });
      if (progress === 'landed') { if (sc.cursor < sc.acts.length) sc.cursor += 1; }
      else if (progress === 'blocked') {
        if (sc.usedFallbacks.indexOf(at) < 0) sc.usedFallbacks.push(at);
        else rewrite = '第 ' + at + ' 幕的退路也被挡下了';
      } else if (progress === 'broken') rewrite = '第 ' + at + ' 幕连退路也被封死了';
      var end = obj(r.volumeEnd);
      if (end.result === 'tragedy_landed' || end.result === 'player_escaped') { endVolume(s, end.result, end.recordNote, op.floor); ended = true; }
      if (!ended && (r.level === 'S2' || rewrite)) requestPlanner(s, 'rewrite', r.rewriteReason || rewrite);
    }
    arr(r.declarationUpdates).forEach(function (u) {
      var d = s.declarations.find(function (x) { return x.id === u.id; });
      if (d && d.status === 'active' && (u.status === 'fulfilled' || u.status === 'expired')) d.status = u.status;
    });
    /* 这一轮正文已经演完了上一次的一次性转折（门控或面板在本轮之前切的阶段）。 */
    if (wasUnmasked) s.justUnmasked = false;
    if (wasRestarted) s.justRestarted = false;
    /* 本轮之前已经切过阶段的，这里不会再切：每个转换都只认自己的来源阶段。 */
    var t = obj(r.transitions);
    if (t.unmaskTriggered && s.phase === 'masked') opUnmask(s);
    else if (t.triggerSubmitted && s.phase === 'unmasked') opSubmit(s);
    else if (t.triggerDefeated && s.phase === 'unmasked' && s.score >= VICTORY) opVictory(s);
    else if (t.triggerRestart && (s.phase === 'submitted' || s.phase === 'defeated')) opRestart(s, op);
    if (s.phase === 'submitted') s.submittedMood = r.submittedMood || s.submittedMood;
    s.lastLevel = r.level;
    s.notes = [];
    if (s.phase === 'defeated') {
      /* 投降：只在刚投降之后的那一份简报里收尾（交接 02 情况 D），之后停止一切后台干涉。 */
      s.needPlanner = false;
      if (s.curtain === 'pending') { s.turnBrief = str(r.turnBrief); s.curtain = 'shown'; }
      else { s.turnBrief = ''; s.justDefeated = false; s.curtain = ''; }
      return s;
    }
    var brief = str(r.turnBrief);
    if (s.phase === 'masked') { var g = guard(brief); if (g.ok) s.turnBrief = g.text; }
    else s.turnBrief = brief;
    return s;
  }

  /* 旧格式的巡检（12-02 起的 JSON 编局时代，result 没有 v）：只在重放旧档里的快照时用到，按当时的规则走。 */
  function opPatrolLegacy(s, op) {
    var r = op.result, guard = modules.kuromakuCopy.guard;
    applyLedger(s, r);
    var replan = r.needReplan, reason = r.replanReason, wasUnmasked = s.justUnmasked, wasRestarted = s.justRestarted;
    var tag = s.justUnmasked ? 'unmask' : s.justRestarted ? 'restart' : s.needPlanner && s.planReason === 'init' ? 'init' : 'replan';
    if (s.phase === 'unmasked' && s.activeGame && (r.outcome === 'player_win' || r.outcome === 'kuromaku_win')) {
      var win = r.outcome === 'player_win';
      s.score += win ? 1 : -1;
      s.stats.totalGames += 1;
      if (win) s.stats.playerWins += 1; else s.stats.kuromakuWins += 1;
      s.history = s.history.concat([{ id: s.activeGame.id, title: s.activeGame.title, outcome: r.outcome, note: r.recordNote, scoreAfter: s.score, floor: op.floor }]);
      endGame(s); track(s);
      replan = true; reason = reason || r.recordNote || r.outcome; tag = 'replan';
    }
    arr(r.declarationUpdates).forEach(function (u) {
      var d = s.declarations.find(function (x) { return x.id === u.id; });
      if (d && d.status === 'active' && (u.status === 'fulfilled' || u.status === 'expired')) d.status = u.status;
    });
    if (wasUnmasked) s.justUnmasked = false;
    if (wasRestarted) s.justRestarted = false;
    var t = obj(r.transitions);
    if (t.unmaskTriggered && s.phase === 'masked') { opUnmask(s); replan = true; tag = 'unmask'; }
    else if (t.triggerSubmitted && s.phase === 'unmasked') { opSubmit(s); replan = false; }
    else if (t.triggerDefeated && s.phase === 'unmasked' && s.score >= VICTORY) { opVictory(s); replan = false; }
    else if (t.triggerRestart && (s.phase === 'submitted' || s.phase === 'defeated')) { opRestart(s, op); replan = true; tag = 'restart'; }
    if (s.phase === 'submitted') s.submittedMood = r.submittedMood || s.submittedMood;
    s.lastLevel = r.level;
    s.notes = [];
    if (s.phase === 'defeated') {
      s.needPlanner = false;
      if (s.curtain === 'pending') { s.turnBrief = str(r.turnBrief); s.curtain = 'shown'; }
      else { s.turnBrief = ''; s.justDefeated = false; s.curtain = ''; }
      return s;
    }
    if (s.phase === 'unmasked' && !s.activeGame) replan = true;
    if (s.phase === 'masked' && s.needPlanner) replan = true;
    if (replan && s.phase !== 'submitted') {
      s.needPlanner = true;
      s.planReason = tag;
      s.replanReason = str(reason);
      return s;
    }
    s.needPlanner = false;
    var brief = str(r.turnBrief);
    if (s.phase === 'masked') { var g = guard(brief); s.turnBrief = g.ok ? g.text : s.turnBrief; }
    else s.turnBrief = brief;
    return s;
  }

  function prune(s, list) {
    if (!list.length) return;
    var drop = new Set(list);
    s.factsArchive = s.factsArchive.concat(s.factsLedger.filter(function (f) { return drop.has(f); })).slice(-200);
    s.factsLedger = s.factsLedger.filter(function (f) { return !drop.has(f); });
  }

  /*
   * 编局交付（op.v === 2）：剧本正文已经存成 scripts/v<version>.md，这里只把索引映射回状态字段，并换上新的幕表（幕号从 1 起）。
   * 交付时的局面（阶段、第几卷）对不上就不认：那是为别的局面写的剧本。
   */
  function opPlanner(s, op) {
    if (op.v !== 2) return opPlannerLegacy(s, op);
    if (s.phase !== op.phase || s.volumeNo !== op.volumeNo) return s;
    var ix = obj(op.index), guard = modules.kuromakuCopy.guard;
    s.castAndBonds = arr(ix.cast).map(function (c) {
      return { name: c.name, source: c.source, role: c.role, desireAndWeakness: c.desireAndWeakness, independentLink: c.independentLink, tragedyUse: c.tragedyUse };
    });
    s.worldMadnessPlan = { theme: '', erosions: clone(arr(ix.erosions)) };
    s.longTermArc = { title: str(ix.title), targetCherished: str(ix.targetCherished), loveShieldNote: str(ix.loveShieldNote), strategySummary: str(op.strategySummary),
      objectiveClock: texts(ix.objectiveClock) };
    s.stageAnchors = null;
    prune(s, texts(ix.prunedFacts));
    if (s.factsLedger.length > FACTS_SOFT * 2) mergeFacts(s, []);
    s.script = { version: op.version, title: str(ix.title), acts: clone(arr(ix.acts)), endings: texts(ix.endings), seeds: str(op.seeds), kind: str(op.reason),
      cursor: 1, patches: [], usedFallbacks: [], lastRewriteTurn: op.floor };
    if (s.phase === 'unmasked') {
      var g = publicGame(ix.publicGame);
      if (!s.activeGame && g && g.title) {
        s.gameSeq += 1;
        s.activeGame = Object.assign(g, { id: 'g_' + s.gameSeq, startedAtFloor: op.floor, volumeNo: s.volumeNo });
      }
    } else s.activeGame = null;
    if (op.absorbed) s.absorbedDirectorMeta = op.absorbed;
    var brief = str(op.brief);
    if (s.phase === 'masked') { var guarded = guard(brief); if (guarded.ok) s.turnBrief = guarded.text; }
    else if (brief) s.turnBrief = brief;
    s.needPlanner = false; s.planReason = ''; s.replanReason = '';
    return s;
  }

  /* 旧格式的编局（一次 JSON）：只在重放旧档时用到。 */
  function opPlannerLegacy(s, op) {
    var r = obj(op.result), guard = modules.kuromakuCopy.guard;
    if (s.phase === 'submitted' || s.phase === 'defeated') { s.needPlanner = false; return s; }
    if (r.stageAnchors) s.stageAnchors = r.stageAnchors;
    if (r.castAndBonds && r.castAndBonds.length) s.castAndBonds = r.castAndBonds;
    if (r.worldMadnessPlan) s.worldMadnessPlan = r.worldMadnessPlan;
    if (r.longTermArc) s.longTermArc = r.longTermArc;
    prune(s, arr(r.prunedFacts));
    if (s.factsLedger.length > FACTS_SOFT * 2) mergeFacts(s, []);
    if (s.phase === 'unmasked') {
      var g = r.activeGame;
      if (g && !(s.activeGame && op.reason === 'replan')) {
        s.gameSeq += 1;
        s.activeGame = Object.assign(publicGame(g) || {}, { id: 'g_' + s.gameSeq, startedAtFloor: op.floor });
      }
    } else s.activeGame = null;
    if (op.absorbed) s.absorbedDirectorMeta = op.absorbed;
    var brief = str(r.turnBrief);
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
      case 'restart': return opRestart(s, op);
      case 'declare': return opDeclare(s, op);
      case 'quote_confirm': return opQuoteConfirm(s, op);
      case 'quote_cancel': return opQuoteCancel(s);
      case 'replan':
        if (s.phase === 'masked' || s.phase === 'unmasked') requestPlanner(s, 'rewrite', op.reason);
        return s;
      default: return s;
    }
  }

  function milestone(prev, next) {
    return prev.phase !== next.phase || prev.score !== next.score || prev.declarations.length !== next.declarations.length || prev.history.length !== next.history.length
      || (prev.script ? prev.script.version : 0) !== (next.script ? next.script.version : 0) || prev.volumeNo !== next.volumeNo;
  }

  /* ---------- 模型回复的整理（类型与枚举收紧，拿不准的一律按「没有发生」处理；编局与巡检的文字一律不截） ---------- */

  function parseJson(raw) {
    var text = String(raw || '').split(String.fromCharCode(0xFEFF)).join('').trim();
    var fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
    if (fence) text = fence[1].trim();
    var a = text.indexOf('{'), b = text.lastIndexOf('}');
    if (a < 0 || b <= a) throw new Error('回复里没有 JSON 对象');
    return JSON.parse(text.slice(a, b + 1));
  }

  var STAGES = ['latent', 'creeping', 'overt', 'purged'];
  function normalizePatrol(raw) {
    var r = obj(raw), t = obj(r.transitions), a = obj(r.act), e = obj(r.volumeEnd), ev = obj(r.strategyEval);
    return {
      v: 2,
      summary: str(r.summary),
      newConfirmedFacts: texts(r.newConfirmedFacts),
      factGapsNoted: texts(r.factGapsNoted),
      cherishedUpdates: arr(r.cherishedUpdates).map(function (c) {
        c = obj(c);
        return { name: str(c.name), kind: pick(['person', 'bond', 'place', 'item', 'belief'], c.kind, 'person'), loveShield: c.loveShield === true,
          status: pick(['intact', 'threatened', 'saved', 'shattered'], c.status, 'intact'), note: str(c.note) };
      }).filter(function (c) { return c.name; }),
      madnessUpdates: arr(r.madnessUpdates).map(function (m) { m = obj(m); return { id: str(m.id), stage: pick(STAGES, m.stage, ''), note: str(m.note) }; }).filter(function (m) { return m.id; }),
      transitions: { unmaskTriggered: t.unmaskTriggered === true, triggerSubmitted: t.triggerSubmitted === true, triggerDefeated: t.triggerDefeated === true,
        triggerRestart: t.triggerRestart === true, reason: str(t.reason) },
      declarationUpdates: arr(r.declarationUpdates).map(function (u) { u = obj(u); return { id: str(u.id), status: str(u.status) }; }).filter(function (u) { return u.id; }),
      act: { progress: pick(['ongoing', 'landed', 'blocked', 'broken'], a.progress, 'ongoing'), matchedPrediction: Math.max(0, int(a.matchedPrediction, 0)) },
      volumeEnd: { result: pick(['none', 'tragedy_landed', 'player_escaped'], e.result, 'none'), recordNote: str(e.recordNote) },
      level: pick(['S0', 'S1', 'S2'], ev.level, 'S0'), patch: str(ev.patch), rewriteReason: str(ev.rewriteReason),
      submittedMood: pick(['merciful', 'playful', 'cruel'], r.submittedMood, ''),
      turnBrief: str(r.turnBrief)
    };
  }

  /* index.json → 状态机用的瘦索引。人物来源认 worldbook / story / new（也认中文写法）；template 是 { book, entry } 或 null。 */
  function castSource(value) {
    var v = str(value).toLowerCase();
    return /worldbook|世界书/.test(v) ? 'worldbook' : /\bnew\b|新增/.test(v) ? 'new' : 'story';
  }
  function normalizeScriptIndex(raw) {
    var r = obj(raw), core = modules.directorCore, g = obj(r.publicGame);
    var game = str(g.title) || str(g.kuromakuWinCondition) || str(g.playerWinCondition) ? { title: str(g.title), kuromakuWinCondition: str(g.kuromakuWinCondition),
      playerWinCondition: str(g.playerWinCondition), deadlineOrClock: str(g.deadlineOrClock), publicTaunt: str(g.publicTaunt) } : null;
    return {
      title: str(r.title).replace(/[《》]/g, ''),
      acts: arr(r.acts).map(function (a, i) { a = obj(a); return { n: i + 1, title: str(a.title), landing: str(a.landing) }; }),
      cast: arr(r.cast).map(function (c) {
        c = obj(c);
        return { name: str(c.name), source: castSource(c.source), role: str(c.role), desireAndWeakness: str(c.desireAndWeakness), independentLink: str(c.independentLink),
          tragedyUse: str(c.tragedyUse), template: core ? core.templateRef(c.template) : null };
      }).filter(function (c) { return c.name; }),
      targetCherished: str(r.targetCherished), loveShieldNote: str(r.loveShieldNote),
      erosions: arr(r.erosions).map(function (e, i) {
        e = obj(e);
        return { id: str(e.id) || 'e' + (i + 1), target: str(e.target), baseline: str(e.baseline), distortion: str(e.distortion),
          stage: pick(STAGES, e.stage, 'latent'), observableSigns: str(e.observableSigns) };
      }).filter(function (e) { return e.target; }),
      objectiveClock: texts(r.objectiveClock), endings: texts(r.endings), prunedFacts: texts(r.prunedFacts), publicGame: game
    };
  }

  /* ---------- 剧本交付质检（纯函数；draft_check 的报告与交付解析共用） ---------- */

  var BOARD_RE = /^[ \t]*#{1,6}[ \t]*(?:\*\*)?[ \t]*板块[ \t]*([A-Ea-eＡ-Ｅａ-ｅ])/;
  function boardLetter(ch) { var c = String(ch).toUpperCase(), code = c.charCodeAt(0); return code > 0xFF00 ? String.fromCharCode(code - 0xFEE0).toUpperCase() : c; }
  /* 某个板块的正文（从它的「### 板块 X」到下一个板块标题）。 */
  function sectionOf(text, letter) {
    var out = [], on = false;
    str(text).split('\n').forEach(function (line) {
      var m = BOARD_RE.exec(line);
      if (m) on = boardLetter(m[1]) === letter;
      if (on) out.push(line);
    });
    return out.join('\n');
  }
  function cleanTitle(t) { return str(t).replace(/\*\*/g, '').replace(/^[\s:：·.\-—–|｜]+/, '').replace(/[\s#*]+$/, '').trim(); }
  /* 板块 D 的各幕：「#### Phase N：幕名」到下一幕（或下一个板块）为止。 */
  function actsOf(text) {
    var src = str(text), re = /^[ \t]*#{1,6}[ \t]*(?:\*\*)?[ \t]*Phase[ \t]*(\d{1,2})([^\n]*)$/gim, heads = [], m;
    while ((m = re.exec(src))) heads.push({ n: Number(m[1]), title: cleanTitle(m[2]), at: m.index, end: m.index + m[0].length });
    return heads.map(function (h, i) {
      var stop = src.length;
      if (i + 1 < heads.length) stop = heads[i + 1].at;
      else {
        var board = /\n[ \t]*#{1,6}[ \t]*(?:\*\*)?[ \t]*板块/g;
        board.lastIndex = h.end;
        var b = board.exec(src);
        if (b) stop = b.index + 1;
      }
      return { n: h.n, title: h.title, body: src.slice(h.end, stop) };
    });
  }
  /* 小标题里有没有这个词：行首（列表符、编号、标题记号、加粗之后）不远处出现，才算小标题。 */
  function hasLabel(body, word) {
    return new RegExp('^[ \\t>]*(?:#{1,6}[ \\t]*|[-*•+][ \\t]*|\\d{1,2}[.、．)）][ \\t]*|\\*\\*|【)*[^\\n]{0,12}?' + word, 'm').test(str(body));
  }
  /* 一个带小标题的条目（及它下面缩进的内容），到下一个同级条目为止。 */
  function labeledBlock(text, label) {
    var lines = str(text).split('\n'), out = [], depth = -1;
    for (var i = 0; i < lines.length; i += 1) {
      var line = lines[i], indent = /^\s*/.exec(line)[0].length;
      if (depth < 0) {
        if (hasLabel(line, label)) { depth = indent; out.push(line); }
        continue;
      }
      if (line.trim() && indent <= depth && /^\s*(?:#{1,6}\s|[-*•+]\s|\d{1,2}[.、．)）]|\*\*)/.test(line)) break;
      out.push(line);
    }
    return out.join('\n').trim();
  }
  function parseIndexText(text) {
    var source = str(text), kernel = modules.agentKernel;
    if (!source) return { ok: false, error: '是空的。' };
    try {
      var parsed = kernel && kernel.extractJson ? kernel.extractJson(source) : { ok: true, value: JSON.parse(source) };
      if (parsed.ok && parsed.value && typeof parsed.value === 'object') return { ok: true, value: parsed.value };
      return { ok: false, error: '不是合法的 JSON：' + str(parsed.error) };
    } catch (error) { return { ok: false, error: '不是合法的 JSON：' + str(error && error.message) }; }
  }

  /*
   * files：槽位 → 正文。ctx: { phase, needsPublic（这次要开新局）, lore（当前生效世界书的条目名、关键词与正文拼成的一段；读不到时为 null，不查冒称） }。
   * 硬失败：板块 A–E 不齐；没有幕标题或编号不连续；某一幕缺「行动预判 / 本幕落点 / 退路」；板块 A 没有「悲剧卷末」、板块 E 没有「结卷判定」；
   *   index.json 不合法、acts 与幕数对不上、cast 为空、标了 worldbook 的人在世界书里找不到；简报为空（面具期另查禁词与五栏）；该开新局却没写公开面。
   * 软失败：self_check.md 里有未修正的项。返回 { ok, hard, soft, issues, delivery }。
   */
  function inspectDelivery(files, ctx) {
    var f = obj(files), c = obj(ctx), copy = modules.kuromakuCopy, core = modules.directorCore;
    var script = str(f['script.md']), brief = str(f['first_brief.md']), hard = [], soft = [];
    var boards = core ? core.outlineSections(script) : [];
    var missing = BOARDS.filter(function (l) { return boards.indexOf(l) < 0; });
    if (!script) hard.push('script.md 是空的。');
    else if (missing.length) hard.push('script.md 缺少板块 ' + missing.join('、') + '（每个板块以单独一行「### 板块 X：……」开头）。');
    var acts = actsOf(script);
    if (script && !acts.length) hard.push('板块 D 没有「#### Phase N：幕名」幕标题。');
    else if (acts.some(function (a, i) { return a.n !== i + 1; })) hard.push('幕标题的 Phase 编号要从 1 起连续：现在是 ' + acts.map(function (a) { return a.n; }).join('、') + '。');
    acts.forEach(function (a) {
      var lack = ACT_LABELS.filter(function (w) { return !hasLabel(a.body, w); });
      if (lack.length) hard.push('Phase ' + a.n + ' 缺少小标题：' + lack.join('、') + '。');
    });
    if (script && boards.indexOf('A') >= 0 && sectionOf(script, 'A').indexOf('悲剧卷末') < 0) hard.push('板块 A 里没有「悲剧卷末」。');
    if (script && boards.indexOf('E') >= 0 && sectionOf(script, 'E').indexOf('结卷判定') < 0) hard.push('板块 E 里没有「结卷判定」。');
    var parsed = parseIndexText(f['index.json']), index = null;
    if (!parsed.ok) hard.push('index.json ' + parsed.error);
    else {
      index = normalizeScriptIndex(parsed.value);
      if (acts.length && index.acts.length !== acts.length) hard.push('index.json 的 acts 有 ' + index.acts.length + ' 项，script.md 有 ' + acts.length + ' 幕，两边要一一对应。');
      if (!index.cast.length) hard.push('index.json 的 cast 是空的：板块 B 的核心人物要列进去。');
      if (typeof c.lore === 'string') {
        index.cast.forEach(function (p) {
          if (p.source === 'worldbook' && c.lore.indexOf(p.name) < 0) {
            hard.push('「' + p.name + '」标了 worldbook，但当前生效的世界书里找不到这个名字（条目名、关键词、正文都没有）。确实不是世界书里的人，就改标 story 或 new。');
          }
        });
      }
      if (c.needsPublic && !(index.publicGame && index.publicGame.title && index.publicGame.kuromakuWinCondition && index.publicGame.playerWinCondition)) {
        hard.push('这次要开新局：index.json 的 publicGame 要写齐 title、kuromakuWinCondition、playerWinCondition。');
      }
    }
    if (!brief) hard.push('first_brief.md 是空的。');
    else if (c.phase === 'masked') {
      var hit = copy ? copy.leaks(brief) : [];
      if (hit.length) hard.push('first_brief.md 里出现了面具期不能出现的词：' + hit.join('、') + '。');
      var lack = MASKED_COLUMNS.filter(function (col) { return brief.indexOf(col) < 0; });
      if (lack.length) hard.push('first_brief.md 缺少这几栏：' + lack.join('') + '。');
    }
    var unfixed = core ? core.inspectSelfCheck(f['self_check.md']) : [];
    if (unfixed.length) soft.push('self_check.md 里还有没修正的项：' + unfixed.join('；') + '。改好正文后，把这几行改成「通过」或「已修正：改了什么」。');
    var issues = hard.concat(soft), a = sectionOf(script, 'A');
    return {
      ok: !issues.length, hard: hard, soft: soft, issues: issues, acts: acts.length,
      delivery: issues.length ? null : {
        script: script, index: index, brief: brief, note: str(f[NOTE_SLOT]),
        strategySummary: [labeledBlock(a, '卷核'), labeledBlock(a, '悲剧卷末')].filter(Boolean).join('\n'),
        seeds: labeledBlock(sectionOf(script, 'E'), '跨卷种子')
      }
    };
  }

  /* draft_check 给模型看的报告。 */
  function qaReport(result, files) {
    var f = obj(files);
    var sizes = SLOTS.concat([NOTE_SLOT]).filter(function (name) { return typeof f[name] === 'string'; }).map(function (name) { return name + ' ' + fmtCount(f[name].length) + ' 字'; });
    return (result.ok ? '格式与完整性检查：通过。' : '格式与完整性检查：未通过\n' + result.issues.map(function (x, i) { return (i + 1) + '. ' + x; }).join('\n'))
      + (sizes.length ? '\n各槽位字数：' + sizes.join(' · ') : '');
  }

  /* 附在 planner.md 之后的运行说明（槽位、标题格式、交付约定都与上面的质检一一对应）。 */
  function runtimeNotes(kind, phase, userName, hasScript) {
    var rewriting = kind === 'rewrite' || kind === 'unmask';
    return [
      '## 运行说明', '',
      '- 本次任务：' + (TASK_LABEL[kind] || TASK_LABEL.init) + '。当前阶段：' + phase + '。',
      '- 主角实名「' + userName + '」，剧本与简报里直接写这个名字。',
      '- 勘察资料在用户消息里，包括：主角、角色卡、剧情摘要、变量索引、世界书目录、近期正文，以及黑幕的后台状态。' + (rewriting && hasScript ? '重写和摘面具时，还有当前剧本。' : ''),
      '- 只读工具 ls / read / grep 可以查这几处：',
      '  - wb:/：世界书条目原文',
      '  - chat:/：全部楼层',
      '  - card:/：角色卡',
      '  - var:/：变量',
      '  目录里只有条目名和摘要。人物条目的原文、更早的楼层，需要时自己去读。',
      '- 草稿工作台有四个工具：draft_read / draft_write / draft_edit / draft_check。槽位是固定的文件名：',
      '  - notes.md：构思笔记。不交付，断点之间一直保留。',
      '  - script.md：剧本。',
      '  - index.json：索引。',
      '  - first_brief.md：首轮简报。',
      '  - self_check.md：自检结论。'
    ].concat(rewriting ? ['  - rewrite_note.md：重写说明。只在重写和摘面具时用。'] : []).concat([
      '  内容长的，分几次用 append 写入。draft_check 会报告格式与完整性检查的结果。',
      '- 工作顺序：',
      '  1. 查清人物与前文；',
      '  2. 分块写 script.md；',
      '  3. 写 index.json 和 first_brief.md；',
      '  4. 按自检逐条审视，结论写进 self_check.md，有问题就用 draft_edit 改；',
      '  5. draft_check 通过后，回复一句交付确认。',
      '',
      '### 各槽位的格式',
      '',
      'script.md',
      '- 五个板块，各以单独一行「### 板块 A：……」到「### 板块 E：……」开头。',
      '- 板块 D 的每一幕，以单独一行「#### Phase N：幕名」开头，N 从 1 开始连续编号。每一幕都要有「行动预判」「本幕落点」「退路」三个小标题。',
      '- 重写和摘面具时，板块 D 从接下来要演的那一幕写起，编号从 1 开始。',
      '- 本局公开面不写在这里，写进 index.json 的 publicGame。',
      '',
      'index.json 必须是合法 JSON：',
      '{',
      '  "title": "本卷剧本代号",',
      '  "acts": [{ "n": 1, "title": "幕名", "landing": "本幕落点，一句话" }],',
      '  "cast": [{ "name": "", "source": "worldbook|story|new", "role": "公开身份与锋芒", "desireAndWeakness": "", "independentLink": "", "tragedyUse": "", "template": null }],',
      '  "targetCherished": "",',
      '  "loveShieldNote": "",',
      '  "erosions": [{ "id": "e1", "target": "", "baseline": "", "distortion": "", "stage": "latent|creeping|overt", "observableSigns": "" }],',
      '  "objectiveClock": ["节点"],',
      '  "endings": ["卷末形态，一句话"],',
      '  "prunedFacts": [],',
      '  "publicGame": null',
      '}',
      '各字段的要求：',
      '- acts 与板块 D 的幕一一对应；cast 对应板块 B 的核心人物。',
      '- source 为 new 的人物会写进世界书。template 填世界书里一条已有的角色条目：{ "book": "书名", "entry": "条目名" }。选定位最接近的那条，新条目会照它的写法写。世界书里没有角色条目时，填 null。',
      '- prunedFacts 里逐字照抄要归档的事实原文；没有要归档的，就留空数组。',
      '- publicGame 只在开新局时填，也就是摘面具、摘面具后的下一卷、重启这三种情况。格式是 { "title", "kuromakuWinCondition", "playerWinCondition", "deadlineOrClock", "publicTaunt" }。其余时候为 null。',
      '',
      'first_brief.md：下一轮简报，按方法论里「首轮简报」一节写。',
      '',
      'self_check.md：方法论里的自检，每项一行，写「通过」，或「已修正：改了什么」。'
    ]).concat(rewriting ? ['', 'rewrite_note.md：一句话，说明为什么改、改了哪几幕。'] : []).join('\n');
  }

  /* agent 循环里几句与交付方式有关的系统提示：黑幕的交付就是工作台里的各槽位，回复只要一句确认。其余照通用的 prompt.agent.*。 */
  var PLANNER_NOTES = {
    workspace: '草稿工作台的槽位：',
    final: '【系统提示 · 收尾】工具已停用（reason 为 no_progress 表示重复或无效的调用被拦下，step_limit 表示工具轮数已用完；下方附各槽位字数）。工作台里写好的内容就是交付，回复一句交付确认。',
    grace: '【系统提示 · 收尾轮】工具轮数已用完。接下来几轮只能用草稿工作台的工具（draft_read / draft_write / draft_edit / draft_check），把各槽位补齐、改好；draft_check 通过后回复一句交付确认。剩余轮数与各槽位字数见下：',
    retry: '【交付质检未通过】问题见下。在工作台里用 draft_edit / draft_write 改好对应的槽位，draft_check 通过后回复一句交付确认。'
  };
  function plannerNote(id, values) {
    if (Object.prototype.hasOwnProperty.call(PLANNER_NOTES, id)) return PLANNER_NOTES[id];
    return modules.promptText ? modules.promptText('prompt.agent.' + id, values) : '';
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
      timer = setTimeout(function () { if (controller) controller.abort(); no(Object.assign(new Error('模型响应超时（' + Math.round(ms / 1000) + ' 秒）'), { name: 'TimeoutError', code: 'timeout' })); }, ms);
      if (timer && timer.unref) timer.unref();
    })]).finally(function () { clearTimeout(timer); });
  }

  /* ---------- 运行时 ---------- */

  function createKuromaku(env, kit, llm, deps) {
    var host = env.host, copy = modules.kuromakuCopy, turns = modules.skillTurns, kernel = modules.agentKernel;
    /* 自己目录的读写走私有存取口；没有（测试、旧宿主）时退回工作区挂载。 */
    var fs = deps.files || deps.vfs;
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
    function emptyData(key) { return { version: 1, chat: key, seq: 0, base: null, entries: [], gated: [], scriptSeq: 0, scriptFiles: [], newCast: [] }; }
    function dirOf(key) { return DATA_ROOT + hash(key); }
    async function readData(path) {
      try {
        var text = await fs.readText(path);
        var value = text ? JSON.parse(text) : null;
        return modules.isObject(value) && Array.isArray(value.entries) ? value : null;
      } catch (_) { return null; }
    }
    function scriptPath(dir, version) { return dir + '/scripts/v' + version + '.md'; }
    /* 快照（含基线）引用到的剧本版本。 */
    function referencedScripts(data) {
      var keep = Object.create(null);
      [data.base].concat(arr(data.entries)).forEach(function (e) {
        var sc = e && e.state && e.state.script;
        if (sc && sc.version) keep[sc.version] = true;
      });
      return keep;
    }
    /* 分支聊天：聊天变量里的指针还指着原来那份档，就把它连同剧本各版一起抄过来，各自往下演（编局断点不抄，需要时这边自己编）。 */
    async function inherit(s, who) {
      var ref = kit.readChatValue(CHAT_REF_KEY), mine = hash(who.key);
      if (!(modules.isObject(ref) && typeof ref.hash === 'string' && ref.hash !== mine && /^[a-f0-9]{16}$/.test(ref.hash))) return null;
      var from = DATA_ROOT + ref.hash, data = await readData(from + '/state.json');
      if (!data || session !== s) return null;
      data.chat = who.key;
      var keep = referencedScripts(data), versions = arr(data.scriptFiles).filter(function (n) { return keep[n]; });
      for (var i = 0; i < versions.length; i += 1) {
        var text = null;
        try { text = await fs.readText(scriptPath(from, versions[i])); } catch (_) { text = null; }
        if (typeof text === 'string') await fs.write(scriptPath(s.dir, versions[i]), text);
      }
      data.scriptFiles = versions;
      await fs.write(s.dir + '/state.json', JSON.stringify(data));
      return data;
    }
    function ensure() {
      var who = owner();
      if (!who.key) return Promise.resolve(null);
      if (session && session.key === who.key) return session.loading;
      var s = session = { key: who.key, dir: dirOf(who.key), data: emptyData(who.key), loaded: false, lock: Promise.resolve(), revision: 0, scripts: Object.create(null) };
      s.loading = (async function () {
        var data = await readData(s.dir + '/state.json');
        if (!data) data = await inherit(s, who);
        if (session !== s) return s;
        if (data) s.data = Object.assign(emptyData(who.key), data);
        s.loaded = true;
        var ref2 = kit.readChatValue(CHAT_REF_KEY);
        if (s.data.base && !(modules.isObject(ref2) && ref2.hash === hash(who.key))) kit.writeChatValue(CHAT_REF_KEY, { hash: hash(who.key) });
        var now = effective('normal');
        if (now) lastPhase[who.key] = now.phase;
        tell('load');
        /* 换页、换聊天回来：上一次没编完的剧本沿断点接着编（局面还对得上的话）。 */
        if (activeHere()) kickPlanner(false);
        return s;
      })().catch(function (error) { warn('读取状态', error); s.loaded = true; return s; });
      return s.loading;
    }
    function ready() { var who = owner(); return !!(session && session.key === who.key && session.loaded); }
    async function persist(s) {
      s.revision += 1;
      await fs.write(s.dir + '/state.json', JSON.stringify(s.data));
      var ref = kit.readChatValue(CHAT_REF_KEY);
      if (!(modules.isObject(ref) && ref.hash === hash(s.key))) kit.writeChatValue(CHAT_REF_KEY, { hash: hash(s.key) });
    }
    async function readScript(s, version) {
      if (!version) return '';
      if (typeof s.scripts[version] === 'string') return s.scripts[version];
      var text = '';
      try { text = await fs.readText(scriptPath(s.dir, version)) || ''; } catch (_) { text = ''; }
      if (text) s.scripts[version] = text;
      return text;
    }
    /* 删掉不再被任何快照引用的剧本版本（先落盘、再删文件）。 */
    function sweepScripts(s) {
      var keep = referencedScripts(s.data), all = arr(s.data.scriptFiles);
      s.data.scriptFiles = all.filter(function (n) { return keep[n]; });
      return all.filter(function (n) { return !keep[n]; });
    }
    async function dropScripts(s, list) {
      for (var i = 0; i < list.length; i += 1) {
        delete s.scripts[list[i]];
        try { if (typeof fs.remove === 'function') await fs.remove(scriptPath(s.dir, list[i])); } catch (_) { /* 本来就没有 */ }
      }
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
    function topOf(data, v) { var e = latest(data, v, v.lastVisible()); return normalizeState(e ? e.state : initialState()); }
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
     * prepare(data, view) 在锁里、插入之前跑（编局用它核对局面并写剧本文件）：返回 op 就用它，返回假值就作废。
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
    async function commit(floor, rank, origin, op, expect, prepare) {
      var s = await ensure();
      if (!s) return null;
      return locked(s, async function () {
        if (session !== s || owner().key !== s.key) return null;
        var v = view(), anchor = turns.anchorOf(v, floor);
        if (floor >= 0 && (!anchor.contentHash || expect && (expect.contentHash !== anchor.contentHash || expect.tailHash !== anchor.tailHash))) return null;
        var data = s.data;
        if (!data.base) data.base = { floor: -1, contentHash: '', tailHash: '', rank: 0, seq: 0, at: Date.now(), origin: 'init', op: { kind: 'init' }, state: initialState() };
        if (prepare) { op = await prepare(data, v); if (!op) return null; }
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
        var garbage = sweepScripts(s);
        await persist(s);
        await dropScripts(s, garbage);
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
    /*
     * ---------- 后台活看得见：任务牌 + 面板状态 ----------
     * 编局、巡检、门控、宣言裁决、新角色建档每干一件活就在任务看板（jobs.js）上挂一张牌，状态浮窗与面板都读它：在做什么、
     * 流式收到多少、用了多久、成了还是败了、败在哪。面具期的标题、阶段与结果一律中性（WORK_WORDS + ACTIVITY + neutral），报错原文照实写。
     * 巡检与编局失败的牌留在浮窗里不自动撤（带「重试」），下一次开跑、重试、恢复或换聊天时撤掉。
     * 巡检连续失败次数按聊天自己记，抛给调度器的错误带 streak（与调度器同一口径），满 FAIL_LIMIT 次运行时自动暂停这个钩子；
     * 编局另记自己的连续失败，满 FAIL_LIMIT 次就不再自动重来，等「重试」。
     */
    var tasks = [], workers = new Set(), ticker = null, sticky = { patrol: null, planner: null };
    var streaks = Object.create(null), failures = Object.create(null), planFailures = Object.create(null), lasts = Object.create(null);
    function tellWork() { workers.forEach(function (fn) { try { fn('work'); } catch (_) { /* 界面自己的错 */ } }); }
    function maskedTitle() { try { return copy.panel('masked').title || '书页茶席'; } catch (_) { return '书页茶席'; } }
    function words(t) { return WORK_WORDS[t.role][t.phase === 'masked' ? 'masked' : 'open']; }
    function workTitle(t) { return (t.phase === 'masked' ? maskedTitle() : '黑幕') + ' · ' + words(t)[0]; }
    function progressText(t) {
      var p = t.progress, bits = t.attempt > 1 ? ['第 ' + t.attempt + ' 次'] : [];
      if (!p || !(p.bytes || p.reasoningChars || p.textChars)) bits.push(t.attempt > 1 ? '上次回复格式不对，重问' : '等待模型回应');
      else if (p.phase === 'thinking' || p.reasoningChars > 0 && !p.textChars) bits.push('已思考 ' + fmtCount(p.reasoningChars) + ' 字');
      else if (p.textChars > 0) bits.push('已输出 ' + fmtCount(p.textChars) + ' 字');
      else bits.push('已接收 ' + fmtCount(p.bytes) + ' 字节');
      return bits.join(' · ');
    }
    function stageCore(t) {
      var text = '正在' + (t.activity || words(t)[1].replace('{floor}', t.floor)) + '（' + progressText(t) + '）';
      return t.phase === 'masked' ? neutral(text) : text;
    }
    function stageOf(t) { return stageCore(t) + ' · ' + fmtElapsed(Date.now() - t.startedAt); }
    function took(t) { return '用时 ' + fmtElapsed(Date.now() - t.startedAt); }
    function begin(role, phase, opts) {
      var o = opts || {};
      var t = { chat: owner().key, role: role, phase: phase, floor: o.floor == null ? '' : o.floor, startedAt: Date.now(), attempt: 1, progress: null, activity: o.activity || '',
        card: null, emitAt: 0, controller: o.controller || null, stopped: false, ended: false };
      if (deps.jobs && typeof deps.jobs.start === 'function') {
        try {
          t.card = deps.jobs.start({ owner: NAME, kind: role, title: workTitle(t), stage: stageOf(t), level: role === 'planner' || role === 'judge' ? 'major' : 'minor',
            cancel: t.controller ? function () { t.stopped = true; t.controller.abort(); } : null,
            open: function () { if (deps.open) deps.open(NAME); } });
        } catch (_) { t.card = null; }
      }
      tasks.push(t);
      tick();
      tellWork();
      return t;
    }
    function restage(t) { if (t && t.card && !t.ended) { try { t.card.update({ stage: stageOf(t) }); } catch (_) { /* 看板自己的错 */ } } }
    function streamed(t, p) {
      if (!t || t.ended) return;
      t.progress = { phase: str(p && p.phase), reasoningChars: Number(p && p.reasoningChars) || 0, textChars: Number(p && p.textChars) || Number(p && p.toolChars) || 0,
        bytes: Number(p && p.bytes) || 0 };
      var now = Date.now();
      if (now - t.emitAt < STREAM_EMIT_MS) return;
      t.emitAt = now;
      restage(t);
    }
    /* 有活在跑就每秒走一格：牌子上的用时（不流式的连接没有进度，也看得出它还在等），面板跟着刷新。 */
    function tick() {
      if (ticker || disposed || !tasks.length) return;
      ticker = setTimeout(function () {
        ticker = null;
        tasks.forEach(restage);
        if (tasks.length) { tellWork(); tick(); }
      }, TICK_MS);
      if (ticker && ticker.unref) ticker.unref();
    }
    function finishTask(t, state, text, extra) {
      if (!t || t.ended) return '';
      t.ended = true;
      tasks = tasks.filter(function (x) { return x !== t; });
      var line = str(text, 280) || (state === 'done' ? '完成' : state === 'failed' ? '失败' : '已停止');
      if (t.phase === 'masked') line = neutral(line);
      if (state === 'done' || state === 'failed') lasts[t.chat] = { ok: state === 'done', at: Date.now(), text: line, role: t.role };
      if (t.card) {
        try {
          if (state === 'done') t.card.done(line);
          else if (state === 'failed') t.card.fail(line, extra);
          else t.card.cancelled(line);
        } catch (_) { /* 看板自己的错 */ }
      }
      tellWork();
      return line;
    }
    function doneText(t) {
      var masked = t.phase === 'masked';
      var what = t.role === 'planner' ? (masked ? '推演完成' : '编局完成') : t.role === 'patrol' ? '第 ' + t.floor + ' 楼' + (masked ? '已整理' : '巡检完成') : '完成';
      return what + '（' + took(t) + '）';
    }
    /* 失败原因：报错原文照实写；连接本身就不可用的，补一句走的是哪条连接。 */
    function explain(role, error) {
      if (error && error.name === 'AbortError') return '已停止';
      var text = str(error && error.message || error, 220).replace(/\s+/g, ' ') || '未知错误';
      if (error && (error.name === 'TimeoutError' || error.code === 'timeout') && text.indexOf('超时') < 0) text = '连接超时：' + text;
      var r = null;
      try { r = route(role); } catch (_) { r = null; }
      if (r && !r.usable) text += '（模型连接不可用：' + (r.hops.join(' → ') || r.label) + '）';
      return text;
    }
    function withStreak(error, n) {
      var e = error && typeof error === 'object' ? error : new Error(String(error));
      try { e.streak = n; } catch (_) { /* 冻结的错误对象 */ }
      return e;
    }
    function hookPaused() {
      try {
        var cfg = deps.runtime && typeof deps.runtime.getSettings === 'function' ? deps.runtime.getSettings() : null;
        return !!(cfg && cfg.hookPauses && cfg.hookPauses[NAME + '/patrol']);
      } catch (_) { return false; }
    }
    function dropSticky(chat, role) {
      (role ? [role] : ['patrol', 'planner']).forEach(function (r) {
        var hold = sticky[r];
        if (!hold || chat && hold.chat !== chat) return;
        sticky[r] = null;
        try { if (deps.jobs && typeof deps.jobs.dismiss === 'function') deps.jobs.dismiss(hold.id); } catch (_) { /* 已撤 */ }
      });
    }
    function forgetFailures() {
      streaks = Object.create(null); failures = Object.create(null); planFailures = Object.create(null);
      planStreak = Object.create(null); planStopped = Object.create(null);
      Object.keys(lasts).forEach(function (k) { if (lasts[k] && !lasts[k].ok) delete lasts[k]; });
      dropSticky();
    }
    /* 「重试」（失败牌、面板）：连续失败从头计，解除自动暂停，立刻排一次巡检；停下或失败的编局沿断点接着编（工具轮数重新算）。 */
    function retry() {
      var key = owner().key;
      if (!key) return false;
      forgetFailures();
      try { if (deps.runtime && deps.runtime.control) deps.runtime.control(NAME).resume('patrol'); } catch (error) { warn('恢复巡检', error); }
      armPatrol(0);
      kickPlanner(true, { fresh: true });
      tellWork();
      return true;
    }
    /* 面板与自定义前端看的工作状态（公开投影；面具期每一句都是中性的）。 */
    function workView() {
      var key = owner().key, masked = currentPhase('normal') === 'masked', paused = hookPaused();
      var mine = tasks.filter(function (t) { return t.chat === key; }).sort(function (a, b) { return WORK_ORDER[a.role] - WORK_ORDER[b.role] || a.startedAt - b.startedAt; });
      var t = mine[0], fail = key ? failures[key] || planFailures[key] : null, last = key ? lasts[key] : null, halted = !!(key && planStopped[key]);
      var out = { state: 'idle', title: '', stage: '', since: 0, more: Math.max(0, mine.length - 1), reason: '', at: 0,
        streak: key ? Math.max(streaks[key] || 0, planStreak[key] || 0) : 0, limit: FAIL_LIMIT, paused: paused, retry: false, last: '' };
      if (t) { out.state = 'running'; out.title = workTitle(t); out.stage = stageCore(t); out.since = t.startedAt; }
      else if (paused) { out.state = 'paused'; out.reason = fail ? fail.reason : ''; out.at = fail ? fail.at : 0; }
      else if (fail) { out.state = 'failed'; out.reason = fail.reason; out.at = fail.at; }
      else if (halted) { out.state = 'stopped'; out.at = planStopped[key]; }
      else if (last && !last.ok) { out.state = 'failed'; out.reason = last.text; out.at = last.at; }
      else if (last) { out.at = last.at; out.last = last.text; }
      out.retry = !!key && !t && (paused || !!fail || halted) && !reason();
      if (masked) ['title', 'stage', 'reason', 'last'].forEach(function (k) { out[k] = neutral(out[k]); });
      return out;
    }

    async function ask(role, name, input, opts) {
      opts = opts || {};
      var cfg = limits(), task = opts.task || null;
      var maxTokens = opts.maxTokens || (role === 'planner' ? cfg.plannerMaxTokens : role === 'gate' ? cfg.gateMaxTokens : cfg.patrolMaxTokens);
      var timeoutMs = opts.timeoutMs || (role === 'gate' ? cfg.gateTimeoutMs : cfg.timeoutMs);
      var messages = [{ role: 'system', content: opts.system || prompt(name) }, { role: 'user', content: JSON.stringify(input, null, 1) }];
      var problem = '';
      for (var attempt = 0; attempt < (opts.retries == null ? 2 : opts.retries + 1); attempt++) {
        if (task) { task.attempt = attempt + 1; task.progress = null; restage(task); }
        /* 一律流式：能流式的连接边收边报进度（思考、输出了多少字），timeoutMs 变成空闲超时；别的连接照旧整份返回。 */
        var raw = await llm.chatTask({ kind: 'skill/' + NAME + '/' + role, messages: messages, maxTokens: maxTokens, timeoutMs: timeoutMs,
          retries: 0, signal: opts.signal, generationId: 'reader-kuromaku-' + name, stream: true,
          onStream: function (progress) { streamed(task, progress); } });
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
    function activeDeclarations(s) { return s.declarations.filter(function (d) { return d.status === 'active'; }); }
    function boardForModel(s) {
      return { phase: s.phase, score: s.score, activeGame: publicGame(s.activeGame), pendingQuote: s.pendingQuote,
        declarations: activeDeclarations(s), history: historyBrief(s) };
    }
    function actInfo(sc) {
      if (!sc) return null;
      var a = sc.acts[sc.cursor - 1] || { title: '', landing: '' };
      return { n: sc.cursor, total: sc.acts.length, title: a.title, landing: a.landing };
    }

    /* 巡检的输入：沿用原来的 JSON，另加 act（幕号、总幕数、幕名、本幕落点）、patches（本幕补丁）、usedFallbacks（已用退路）。 */
    function patrolInput(s, v, floor) {
      var userFloor = v.previousVisible(floor), sc = s.script;
      return Object.assign(boardForModel(s), {
        user: kit.names().user, justUnmasked: s.justUnmasked, justRestarted: s.justRestarted, justDefeated: s.justDefeated,
        stageAnchors: s.stageAnchors, castAndBonds: s.castAndBonds,
        factsLedger: s.factsLedger, factGaps: s.factGaps, cherishedThings: s.cherishedThings, worldMadnessPlan: s.worldMadnessPlan,
        longTermArc: s.longTermArc, submittedMood: s.submittedMood, previousBrief: s.turnBrief,
        act: actInfo(sc),
        patches: sc ? sc.patches.filter(function (p) { return p.act === sc.cursor; }).map(function (p) { return p.text; }) : [],
        usedFallbacks: sc ? sc.usedFallbacks.slice() : [],
        earlier: storyFloors(v, userFloor >= 0 ? v.previousVisible(userFloor) : -1, 3, 1500),
        latestTurn: { user: userFloor >= 0 && v.role(userFloor) === 'user' ? modules.directorCore.clipMiddle(v.text(userFloor), 2500) : '',
          ai: modules.directorCore.clipMiddle(v.text(floor), 7000) }
      });
    }
    /* 巡检的 System：patrol.md 加整份剧本。两次重写之间逐字节不变，连接支持前缀缓存的话能省钱。 */
    function patrolSystem(s, text) {
      var head = prompt('patrol');
      if (s.script && text) return head + '\n\n---\n\n## 后台剧本（第 ' + s.script.version + ' 版）\n\n' + text;
      return head + '\n\n---\n\n## 后台剧本\n\n（编局进行中，暂无剧本）';
    }

    /* ---------- 导演：一次性吞噬既有大纲；运行期严格互斥；剧本编局借它的只读工具与勘察材料 ---------- */
    function director() { try { return deps.director ? deps.director() : null; } catch (_) { return null; } }
    function planningKit() {
      var d = director();
      try { return d && typeof d.planningKit === 'function' ? d.planningKit() : null; } catch (_) { return null; }
    }
    /* 首编时吞噬导演已编好的活跃卷大纲：按预算尽量给全（超过预算才掐中间），只用这一次，写进剧本里。 */
    async function absorbOutline(s, budget) {
      if (s.absorbedDirectorMeta) return null;
      var d = director();
      if (!d || typeof d.absorbOutline !== 'function') return null;
      try {
        var outline = await d.absorbOutline();
        if (!outline || !outline.outline) return null;
        var text = String(outline.outline);
        return { outline: budget > 0 && text.length > budget ? modules.directorCore.clipMiddle(text, budget) : text,
          meta: { volumeId: outline.volumeId, title: outline.title, version: outline.version, at: Date.now() } };
      } catch (error) { warn('读取导演大纲', error); return null; }
    }
    function suspendsDirector() {
      if (!activeHere()) return '';
      var s = effective('normal');
      return s && s.phase === 'defeated' ? '' : '当前聊天由黑幕主导，与分卷导演互斥';
    }

    /* ---------- 巡检（运行时托管的代码型钩子；编局不在这里跑，只在这里按需启动） ---------- */
    function patrolled(v, floor) {
      return ready() && session.data.entries.some(function (e) { return e.floor === floor && (e.rank || 0) === 0 && (e.origin === 'patrol' || e.origin === 'planner') && matches(e, v, Infinity); });
    }
    function hasWork() {
      if (!activeHere()) return false;
      if (!ready()) { ensure(); return true; }
      if (!session.data.base) return true;
      var v = view(), s = topOf(session.data, v), tail = v.lastAssistant();
      if (s.phase === 'defeated' && !s.justDefeated) return false;
      if (plannerWanted(s)) return true;
      return tail >= 0 && !patrolled(v, tail);
    }
    /*
     * 一次巡检任务里每发一次模型请求挂一张牌。牌上的「停止」只停这一次（不算失败）；调度器那边的中止（换聊天、暂停）照常往上抛。
     * 真失败：牌子留着带「重试」，错误带上连续失败次数交给调度器。巡检开工前、每提交一楼之后都看一眼要不要起编局（编局自己在后台跑）。
     */
    async function runPatrol(ctx, ops) {
      var outer = ops && ops.signal, check = ops && ops.check || function () {};
      var s = await ensureBase();
      if (!s) return { skipped: 'nochat' };
      var key = s.key, did = [], t = null, ctl = new AbortController(), signal = ctl.signal;
      function link() { ctl.abort(); }
      if (outer) { if (outer.aborted) ctl.abort(); else if (outer.addEventListener) outer.addEventListener('abort', link); }
      dropSticky(key, 'patrol');
      kickPlanner(false);
      try {
        for (var round = 0; round < 3; round++) {
          check();
          if (!activeHere()) break;
          var v = view(), tail = v.lastAssistant(), top = topOf(s.data, v);
          if (top.phase === 'defeated' && !top.justDefeated) break;
          if (tail >= 0 && !patrolled(v, tail)) {
            var expect = turns.anchorOf(v, tail), prior = normalizeState(latest(s.data, v, tail - 1).state);
            t = begin('patrol', prior.phase, { controller: ctl, floor: tail });
            var text = prior.script ? await readScript(s, prior.script.version) : '';
            var result = normalizePatrol(await ask('patrol', 'patrol', patrolInput(prior, v, tail), { signal: signal, task: t, system: patrolSystem(prior, text) }));
            check();
            var entry = await commit(tail, 0, 'patrol', { kind: 'patrol', result: result, floor: tail, scriptVersion: prior.script ? prior.script.version : 0, at: Date.now() }, expect);
            finishTask(t, entry ? 'done' : 'cancelled', entry ? doneText(t) : STALE_TEXT);
            t = null;
            did.push(entry ? 'patrol' : 'stale');
            if (!entry) break;
            kickPlanner(false);
            continue;
          }
          break;
        }
      } catch (error) {
        if (signal.aborted || error && error.name === 'AbortError') {
          finishTask(t, 'cancelled', '已停止');
          if (t && t.stopped && !(outer && outer.aborted)) return { did: did, stopped: true };
          throw withStreak(error, streaks[key] || 0);
        }
        var n = (streaks[key] || 0) + 1, why = explain(t ? t.role : 'patrol', error), halt = n >= FAIL_LIMIT;
        streaks[key] = n;
        failures[key] = { at: Date.now(), reason: why, streak: n };
        if (!t) t = begin('patrol', currentPhase('normal'), {});
        var card = t.card;
        finishTask(t, 'failed', halt ? '已连续失败 ' + n + ' 次，后台自动暂停：' + why : why + (n > 1 ? '（已连续失败 ' + n + ' 次，满 ' + FAIL_LIMIT + ' 次自动暂停）' : ''),
          { keep: true, actions: [{ id: 'retry', label: '重试', run: function () { retry(); } }] });
        if (card) sticky.patrol = { chat: key, id: card.id };
        throw withStreak(error, n);
      } finally {
        if (outer && outer.removeEventListener) outer.removeEventListener('abort', link);
      }
      streaks[key] = 0;
      failures[key] = null;
      tellWork();
      var after = effective('normal');
      return { did: did, phase: after ? after.phase : 'masked', score: after && after.phase !== 'masked' ? after.score : undefined };
    }

    /*
     * ---------- 剧本编局（引擎自己管的后台任务） ----------
     * 局面（planSig）需要编局、这个聊天没有在跑的编局、没被用户停下、没连败到上限时起一个：多轮 agent（runSkillAgent），借总导演的只读工具，
     * 把剧本分块写进草稿工作台，经 draft_check 与交付质检（最多打回 DIRECTOR_MAX_REVISIONS 次），交付整卷剧本、索引与首轮简报。
     * 断点存进 plan-draft.json：换页、断流、停下、失败之后，同一局面沿断点接着跑；局面变了就丢掉重来。
     * 交付后提交到那一刻最新的 AI 楼（次序 2）；锁里再核一次局面，对不上就作废重来。
     */
    var plans = Object.create(null), planStreak = Object.create(null), planStopped = Object.create(null);
    function planningWanted(s, key) { return !!planSig(s) && !plans[key] && !planStopped[key] && (planStreak[key] || 0) < FAIL_LIMIT; }
    function plannerWanted(s) { var key = owner().key; return !!key && planningWanted(s, key); }
    function abortPlanner(key, why) {
      var run = plans[key];
      if (run && !run.controller.signal.aborted) { run.reason = why; run.controller.abort(); }
    }
    function kickPlanner(manual, options) {
      var key = owner().key, o = options || {};
      if (!key || disposed || !ready() || !session.data.base) return false;
      var run = plans[key], s = topOf(session.data, view()), sig = planSig(s);
      if (run) {
        if (!activeHere() || sig !== run.sig) { run.stale = !!sig && activeHere(); abortPlanner(key, run.stale ? 'stale' : 'off'); }
        return false;
      }
      if (!sig || !activeHere()) return false;
      if (!manual && (planStopped[key] || (planStreak[key] || 0) >= FAIL_LIMIT)) return false;
      if (manual) planStopped[key] = false;
      run = { chat: key, sig: sig, kind: plannerTask(s), controller: new AbortController(), stale: false, again: false, fresh: !!o.fresh, reason: '' };
      plans[key] = run;
      var sess = session;
      run.promise = runPlanner(sess, run, s).catch(function (error) { warn('编局', error); }).then(function () {
        if (plans[key] === run) delete plans[key];
        tellWork();
        if (run.again && !disposed && owner().key === key) setTimeout(function () { kickPlanner(false); }, 0);
      });
      tellWork();
      return true;
    }
    function draftPath(s) { return s.dir + '/plan-draft.json'; }
    async function loadDraft(s) {
      try { var text = await fs.readText(draftPath(s)); var d = text ? JSON.parse(text) : null; return d && typeof d === 'object' && d.sig ? d : null; } catch (_) { return null; }
    }
    function saveDraft(s, d) { d.updatedAt = Date.now(); return fs.write(draftPath(s), JSON.stringify(d)); }
    async function removeDraft(s) {
      try { if (typeof fs.remove === 'function') await fs.remove(draftPath(s)); else await fs.write(draftPath(s), ''); } catch (_) { /* 本来就没有 */ }
    }
    function plannerState(kind, s, v, absorbedText) {
      var out = { task: TASK_LABEL[kind], phase: s.phase, score: s.score, volumeNo: s.volumeNo, publicGame: publicGame(s.activeGame),
        declarations: activeDeclarations(s).map(function (d) {
          return { id: d.id, exactText: d.exactText, scopeSummary: d.scopeSummary, cost: d.cost, baselineAssessment: d.baselineAssessment, loopholeNotes: d.loopholeNotes, createdAtFloor: d.createdAtFloor };
        }),
        factsLedger: s.factsLedger, factGaps: s.factGaps, cherishedThings: s.cherishedThings, worldErosions: s.worldMadnessPlan.erosions,
        history: historyBrief(s), volumes: s.volumes };
      if ((kind === 'rewrite' || kind === 'unmask') && s.script) {
        var to = v.lastVisible();
        out.replanReason = s.replanReason;
        out.act = actInfo(s.script);
        out.patches = s.script.patches;
        out.usedFallbacks = s.script.usedFallbacks;
        out.floorsSinceScript = to > s.script.lastRewriteTurn ? { from: s.script.lastRewriteTurn + 1, to: to } : null;
      }
      if (kind === 'upgrade') out.existingPlan = { castAndBonds: s.castAndBonds, longTermArc: s.longTermArc, worldMadnessPlan: s.worldMadnessPlan, stageAnchors: s.stageAnchors };
      if (absorbedText) out.absorbedDirectorOutline = absorbedText;
      return out;
    }
    function fallbackMaterials() {
      var v = view(), c = cardInfo(), user = kit.names().user;
      return '### 角色卡\n【' + c.name + '】\n' + (c.description || '（没有描述）') + (c.scenario ? '\n场景：' + c.scenario : '')
        + '\n\n### 近期正文\n' + storyFloors(v, v.lastVisible(), 12, 2000).map(function (f) { return '[#' + f.floor + ' ' + (f.role === 'user' ? user : f.name || '角色') + ']\n' + f.text; }).join('\n\n');
    }
    /* 当前生效世界书（聊天、卡主书与附书、全局）里启用条目的名字、关键词与正文：查「标了 worldbook 却找不到」的冒称。读不到时返回 null（不查）。 */
    async function worldbookText() {
      try {
        if (typeof kit.worldbookScopes !== 'function' || typeof kit.readWorldbook !== 'function') return null;
        if (typeof kit.prepareWorldbooks === 'function') await kit.prepareWorldbooks();
        var sc = kit.worldbookScopes() || {}, names = [], parts = [];
        [sc.chat, sc.character_primary].concat(arr(sc.character_additional), arr(sc.global)).forEach(function (n) { if (n && names.indexOf(n) < 0) names.push(n); });
        for (var i = 0; i < names.length; i += 1) {
          var entries = await kit.readWorldbook(names[i], { optional: true });
          arr(entries).forEach(function (e) {
            if (!e || e.enabled === false) return;
            parts.push(str(e.name), arr(obj(e.strategy).keys).map(String).join(' '), str(e.content));
          });
        }
        return parts.join('\n');
      } catch (_) { return null; }
    }
    function slotsFor(kind) { return kind === 'rewrite' || kind === 'unmask' ? SLOTS.concat([NOTE_SLOT]) : SLOTS.slice(); }
    function activityOf(t, p) {
      if (!t || !p || p.phase !== 'tool') return;
      var name = str(p.toolName);
      t.activity = /^draft_check/.test(name) ? ACTIVITY.check : /^draft_/.test(name) ? ACTIVITY.write : ACTIVITY.read;
    }
    function activityLog(t, key, data) {
      var label = str(data && data.label);
      if (key === 'tool_start') t.activity = ACTIVITY.read;
      else if (key === 'draft_ok' || key === 'draft_same') t.activity = /^draft_check/.test(label) ? ACTIVITY.check : ACTIVITY.write;
      else if (key === 'grace') t.activity = ACTIVITY.write;
      else return;
      restage(t);
    }
    function plannerFailText(error, n) {
      var base = error && error.code === 'qa_failed' ? '自检没有通过（自动重写 ' + (modules.DIRECTOR_MAX_REVISIONS || 0) + ' 次后仍有问题）' : explain('planner', error);
      return n >= FAIL_LIMIT ? '已连续失败 ' + n + ' 次，不再自动重来：' + base : base + (n > 1 ? '（已连续失败 ' + n + ' 次，满 ' + FAIL_LIMIT + ' 次不再自动重来）' : '');
    }
    async function runPlanner(s, run, top) {
      var key = s.key, signal = run.controller.signal, draft = null;
      var t = begin('planner', top.phase, { controller: run.controller, activity: ACTIVITY.read });
      run.task = t;
      dropSticky(key, 'planner');
      planFailures[key] = null;
      function guard() { if (disposed || session !== s || owner().key !== key) throw abortError('聊天已切换'); }
      try {
        draft = await loadDraft(s);
        if (draft && draft.sig !== run.sig) { await removeDraft(s); draft = null; }
        if (!draft) {
          draft = { v: 1, sig: run.sig, kind: run.kind, phase: top.phase, volumeNo: top.volumeNo, baseVersion: top.script ? top.script.version : 0, needsPublic: needsPublic(top),
            startedAt: Date.now(), state: 'running', error: '', issues: [], cp: null, user: '', absorbed: null, delivered: null };
        } else {
          draft.state = 'running'; draft.error = '';
          if (run.fresh && draft.cp) draft.cp.stepRounds = 0;
        }
        if (!draft.delivered) {
          var kit2 = planningKit(), cfg = kit2 && typeof kit2.toolConfig === 'function' ? kit2.toolConfig() || {} : {};
          var lim = limits(), names = kit.names();
          var system = prompt('planner') + '\n\n' + runtimeNotes(run.kind, top.phase, names.user, !!top.script);
          var model = null;
          try { model = typeof llm.resolveTaskModel === 'function' ? await llm.resolveTaskModel('skill/' + NAME + '/planner', { cacheMs: MODEL_CACHE_MS, signal: signal }) : null; }
          catch (error) { if (signal.aborted || error && error.name === 'AbortError') throw error; model = null; }
          /* 模型窗口按导演的取法：连接报出的上下文窗口，没有就 32768。 */
          var windowSize = model && model.contextWindow || 32768;
          guard();
          if (!draft.cp) {
            var budget = modules.directorCore.reconBudget(windowSize, kernel.tokenEstimate(system), lim.plannerMaxTokens);
            var absorbed = run.kind === 'init' ? await absorbOutline(top, budget) : null;
            draft.absorbed = absorbed ? absorbed.meta : null;
            var materials = kit2 && typeof kit2.materials === 'function' ? str((await kit2.materials(budget, signal) || {}).text) : fallbackMaterials();
            guard();
            var current = (run.kind === 'rewrite' || run.kind === 'unmask') && top.script ? await readScript(s, top.script.version) : '';
            draft.user = ['## 勘察资料', '', materials || '（没有）', '', '---', '', '## 黑幕后台状态', '',
              JSON.stringify(plannerState(run.kind, top, view(), absorbed && absorbed.outline), null, 1)]
              .concat(current ? ['', '---', '', '## 当前剧本（第 ' + top.script.version + ' 版）', '', current] : []).join('\n');
            await saveDraft(s, draft);
          }
          var lore = await worldbookText();
          var qa = { phase: top.phase, needsPublic: draft.needsPublic, lore: lore };
          guard();
          var out = await modules.runSkillAgent({
            llm: llm, kind: 'skill/' + NAME + '/planner', generationId: 'reader-kuromaku-planner',
            messages: draft.cp && Array.isArray(draft.cp.messages) && draft.cp.messages.length ? [{ role: 'system', content: system }]
              : [{ role: 'system', content: system }, { role: 'user', content: draft.user }],
            checkpoint: draft.cp || {}, tools: kit2 && typeof kit2.tools === 'function' ? kit2.tools() : [],
            maxRounds: cfg.maxSteps, resultCap: cfg.resultCap, protocol: cfg.toolProtocol,
            maxTokens: lim.plannerMaxTokens, timeoutMs: lim.timeoutMs, contextWindow: windowSize, cacheMs: MODEL_CACHE_MS, stream: true,
            signal: signal, workspace: slotsFor(run.kind), guard: guard,
            onCheckpoint: function (cp) { if (session !== s) return null; draft.cp = cp; return saveDraft(s, draft); },
            onRequest: function () { t.progress = null; restage(t); },
            onStream: function (progress) { activityOf(t, progress); streamed(t, progress); },
            log: function (k, data) { activityLog(t, k, data); },
            check: function (files) { return qaReport(inspectDelivery(files, qa), files); },
            parseDelivery: function (_text, files) {
              t.activity = ACTIVITY.check; restage(t);
              var checked = inspectDelivery(files, qa);
              draft.issues = checked.issues;
              if (!checked.ok) throw Object.assign(new Error(checked.issues.map(function (x, i) { return (i + 1) + '. ' + x; }).join('\n')), { code: 'qa_failed' });
              return checked.delivery;
            },
            maxRevisions: modules.DIRECTOR_MAX_REVISIONS, note: plannerNote
          });
          draft.delivered = out.parsed;
          draft.cp = null;
          await saveDraft(s, draft);
        }
        t.activity = ACTIVITY.check; restage(t);
        var outcome = await commitPlan(s, draft);
        if (outcome === 'stale') { await removeDraft(s); finishTask(t, 'cancelled', STALE_TEXT); run.again = true; return; }
        if (!outcome) { finishTask(t, 'cancelled', STALE_TEXT); run.again = true; return; }
        await removeDraft(s);
        planStreak[key] = 0;
        finishTask(t, 'done', doneText(t));
        noteNewCast(s, draft.delivered, outcome.op).catch(function (error) { warn('新角色建档', error); });
      } catch (error) {
        var aborted = signal.aborted || !!(error && error.name === 'AbortError');
        if (draft && session === s) {
          draft.state = aborted ? 'paused' : 'failed';
          draft.error = aborted ? '' : str(error && error.message || error);
          try { await saveDraft(s, draft); } catch (_) { /* 断点存不下只影响续跑 */ }
        }
        if (aborted) {
          if (t.stopped) planStopped[key] = Date.now();
          finishTask(t, 'cancelled', run.stale ? STALE_TEXT : '已停止');
          if (run.stale) run.again = true;
          return;
        }
        var n = (planStreak[key] || 0) + 1, why = plannerFailText(error, n);
        planStreak[key] = n;
        planFailures[key] = { at: Date.now(), reason: why, streak: n };
        var card = t.card;
        finishTask(t, 'failed', why, { keep: true, actions: [{ id: 'retry', label: '重试', run: function () { retry(); } }] });
        if (card) sticky.planner = { chat: key, id: card.id };
        warn('编局', error);
      }
    }
    /*
     * 交付落在哪一楼：那一刻最新的 AI 楼；但触发这次编局的快照（门控摘面具、面板重启、重新编局）可能锚在更后面的用户楼上，
     * 编局必须排在它后面才接得上（否则重放时它落在触发之前，局面对不上被丢掉），所以取两者中靠后的那一楼，次序 2。
     */
    async function commitPlan(s, draft) {
      var v = view(), head = latest(s.data, v, v.lastVisible()), floor = Math.max(v.lastAssistant(), head ? head.floor : -1);
      var expect = floor >= 0 ? turns.anchorOf(v, floor) : null, d = draft.delivered, stale = false;
      var entry = await commit(floor, 2, 'planner', null, expect, async function (data, cv) {
        if (planSig(topOf(data, cv)) !== draft.sig) { stale = true; return null; }
        var version = (Number(data.scriptSeq) || 0) + 1;
        await fs.write(scriptPath(s.dir, version), d.script);
        data.scriptSeq = version;
        data.scriptFiles = arr(data.scriptFiles).concat([version]);
        s.scripts[version] = d.script;
        return { kind: 'planner', v: 2, reason: draft.kind, phase: draft.phase, volumeNo: draft.volumeNo, version: version, index: d.index,
          strategySummary: d.strategySummary, seeds: d.seeds, brief: d.brief, note: d.note, absorbed: draft.absorbed || null, floor: floor, at: Date.now() };
      });
      if (stale) return 'stale';
      return entry ? { entry: entry, op: entry.op } : null;
    }

    /*
     * ---------- 新增的核心人物建档（照导演的建档：同一套模板库、参考条目与权限） ----------
     * 只给 cast 里 source 为 new 的核心人物建档；交给建档模型的要点只有公开身份与锋芒、诉求与软肋、独立联系三项，再加最近的正文。
     * 面具期的条目过防泄露（命中就打回重写），改动记录里的来源用中性名称。交付后自动写入还是等用户点，看黑幕自己的开关 autoCast（默认自动）。
     */
    var wbKit = null;
    function worldbookKit() {
      if (wbKit || !modules.createDirectorWorldbook) return wbKit;
      wbKit = modules.createDirectorWorldbook(env, kit, llm, {
        vfs: deps.vfs, permissions: deps.permissions, journal: deps.journal, markerKey: ENTRY_MARK,
        titles: { write: function (name) { return (currentPhase('normal') === 'masked' ? maskedTitle() : '黑幕') + ' · 新角色建档：' + name; }, triage: '', restore: '' },
        rename: function (name, taken) {
          var alternative = name + '（建档）', final = alternative;
          for (var n = 2; taken[final]; n += 1) final = alternative + n;
          return final;
        }
      });
      return wbKit;
    }
    /* 建档用哪份模板（模板库里没有参考条目时）沿用导演的设置。 */
    function wbSettings() {
      var d = director();
      try { return Object.assign({ wbTemplateId: '' }, d && typeof d.getSettings === 'function' ? d.getSettings() : {}); }
      catch (_) { return { wbTemplateId: '' }; }
    }
    /* 「新增核心角色自动写入世界书」（autoCast，默认开）：黑幕自己的开关，与导演的建档策略无关。 */
    function castAuto() {
      var rt = null;
      try { rt = deps.runtime && typeof deps.runtime.status === 'function' ? deps.runtime.status(NAME) : null; } catch (_) { rt = null; }
      var raw = Object.assign({}, getSettings(), rt && modules.isObject(rt.settings) ? rt.settings : {});
      return raw.autoCast !== false;
    }
    function castBrief(item) {
      return [['公开身份与锋芒', item.role], ['诉求与软肋', item.desireAndWeakness], ['独立联系', item.independentLink]]
        .filter(function (row) { return str(row[1]); }).map(function (row) { return row[0] + '：' + row[1]; }).join('\n');
    }
    async function updateCast(s, id, patch) {
      await locked(s, async function () {
        var item = arr(s.data.newCast).filter(function (c) { return c.id === id; })[0];
        if (!item) return;
        Object.assign(item, patch);
        await persist(s);
      });
      tell('cast');
    }
    /* 交付后：剧本里新增的核心人物记下来；开着自动写入就挨个写进世界书，关着就列在后台剧本里等用户点。 */
    async function noteNewCast(s, delivery, op) {
      if (!delivery || !delivery.index) return;
      var known = Object.create(null);
      arr(s.data.newCast).forEach(function (c) { known[c.name] = true; });
      var add = delivery.index.cast.filter(function (c) { return c.source === 'new' && !known[c.name]; }).map(function (c) {
        return { id: 'nc-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7), name: c.name, role: c.role, desireAndWeakness: c.desireAndWeakness,
          independentLink: c.independentLink, template: c.template, volumeNo: op.volumeNo, version: op.version, status: 'pending', error: '', at: Date.now() };
      });
      if (!add.length) return;
      await locked(s, async function () { s.data.newCast = arr(s.data.newCast).concat(add); await persist(s); });
      tell('cast');
      if (!castAuto()) return;
      for (var i = 0; i < add.length; i += 1) {
        if (disposed || session !== s) break;
        try { await writeCast(add[i].id, { auto: true }); } catch (_) { /* 记在条目上了 */ }
      }
    }
    async function writeCast(id, options) {
      var o = options || {}, s = await ensure();
      var item = s && arr(s.data.newCast).filter(function (c) { return c.id === id; })[0];
      if (!item) throw new Error('这位角色已经不在待建档的列表里');
      if (item.status === 'writing') return { ok: false, busy: true };
      var wbk = worldbookKit(), cfg = wbSettings();
      if (!wbk) throw new Error('建档模块没有加载');
      var template = wbk.pickTemplate(cfg.wbTemplateId);
      if (!template) throw new Error('没有可用的条目模板');
      /* 自动写入：开关本身就是用户的同意，「每次写入前询问」不再拦它；只读档位与禁止规则（deny）照样拦下，写不进去就别白请一次模型。 */
      if (o.auto) {
        var permission = wbk.checkPermission(template.output.targetWorldbook, item.name);
        if (permission.decision === 'deny') {
          await updateCast(s, id, { error: permission.reason });
          return { ok: false, waiting: true };
        }
      }
      var phase = currentPhase('normal'), controller = new AbortController(), lim = limits();
      var t = begin('entry', phase, { controller: controller });
      await updateCast(s, id, { status: 'writing', error: '' });
      try {
        var v = view(), names = kit.names();
        var recent = v.recent(v.lastVisible(), 3).map(function (f) {
          return '[#' + f.floor + ' ' + (f.role === 'user' ? names.user : f.name || '角色') + ']\n' + modules.directorCore.clipMiddle(f.text, f.role === 'user' ? 500 : 1200);
        }).join('\n\n');
        var drafted = await wbk.draftEntry({
          character: { name: item.name, kind: 'npc', brief: castBrief(item), keywords: [], template: item.template },
          template: template, outline: null, recent: recent, userName: names.user, preferences: '',
          signal: controller.signal, maxTokens: lim.plannerMaxTokens, timeoutMs: lim.timeoutMs,
          chatKey: s.key, volumeId: 'kuromaku:' + item.volumeNo, floorAnchor: Math.max(0, v.lastAssistant()),
          kind: 'skill/' + NAME + '/planner', generationId: 'reader-kuromaku-entry', maxRevisions: modules.DIRECTOR_MAX_REVISIONS,
          guard: phase === 'masked' ? function (text) { var hit = copy.leaks(text); return hit.length ? '条目里出现了不能出现的词：' + hit.join('、') : ''; } : null
        });
        var result = await wbk.writeEntry({ book: drafted.book, entry: drafted.entry, confirmed: true });
        await updateCast(s, id, { status: 'done', error: '', book: result.book, entryName: result.name, reference: drafted.reference || '', doneAt: Date.now() });
        finishTask(t, 'done', result.skipped ? '「' + result.name + '」之前已经建过档' : '「' + result.name + '」已写入《' + result.book + '》');
        return { ok: true, book: result.book, name: result.name, notes: result.notes, skipped: result.skipped };
      } catch (error) {
        var aborted = controller.signal.aborted || !!(error && error.name === 'AbortError');
        await updateCast(s, id, { status: aborted || error && error.code === 'needs_confirm' ? 'pending' : 'failed', error: aborted ? '' : explain('planner', error) });
        finishTask(t, aborted ? 'cancelled' : 'failed', aborted ? '已停止' : explain('planner', error));
        if (o.auto || aborted) return { ok: false };
        throw error;
      }
    }
    async function skipCast(id) {
      var s = await ensure();
      if (!s) return false;
      await updateCast(s, id, { status: 'skipped' });
      return true;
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
      var v = view(), controller = new AbortController();
      function link() { controller.abort(); }
      if (signal) { if (signal.aborted) controller.abort(); else if (signal.addEventListener) signal.addEventListener('abort', link); }
      var t = begin('judge', state.phase, { controller: controller });
      try {
        var raw = await ask('patrol', 'declaration_judge', Object.assign(boardForModel(state), {
          user: kit.names().user, currentScore: state.score, userConfirmedPrice: opts.userConfirmedPrice === true,
          maxBudget: Number.isFinite(opts.maxBudget) ? opts.maxBudget : opts.maxBudget === Infinity ? '不设上限' : null, declarationProposal: proposal,
          factsLedger: state.factsLedger, cherishedThings: state.cherishedThings, recentStory: storyFloors(v, v.lastVisible(), 4, 1500)
        }), { signal: controller.signal, task: t });
        var verdict = settleJudge(raw, state.score, opts);
        finishTask(t, 'done', (verdict.decision === 'approved' ? '已成交 · ' + verdict.cost + ' 胜点' : verdict.decision === 'quoted' ? '开价 ' + verdict.cost + ' 胜点，待确认' : '已驳回')
          + '（' + took(t) + '）');
        return verdict;
      } catch (error) {
        if (t.stopped || controller.signal.aborted) finishTask(t, 'cancelled', '已停止');
        else finishTask(t, 'failed', explain('patrol', error));
        throw error;
      } finally {
        if (signal && signal.removeEventListener) signal.removeEventListener('abort', link);
      }
    }
    /* 当轮门控（发言时与助手开跑前）：短的硬超时兜底，牌子上的「停止」就是当场放行；失败不拦正文。 */
    async function askGate(input, phase) {
      var cfg = limits(), controller = new AbortController(), r = route('gate');
      var t = begin('gate', phase, { controller: controller });
      if (!r.usable) {
        finishTask(t, 'failed', '模型连接不可用（' + (r.hops.join(' → ') || r.label) + '），这一轮没有读取；正文照常生成');
        return null;
      }
      try {
        var verdict = normalizeGate(await withTimeout(ask('gate', 'instant_gate', input,
          { signal: controller.signal, maxTokens: cfg.gateMaxTokens, timeoutMs: cfg.gateTimeoutMs, retries: 0, task: t }), cfg.gateTimeoutMs, controller));
        finishTask(t, 'done', (phase === 'masked' ? '已读完这一轮发言' : '判定：' + (GATE_LABEL[verdict.intent] || verdict.intent)
          + (verdict.intent !== 'none' && verdict.confidence !== 'high' ? '（把握不足，不处理）' : '')) + '（' + took(t) + '）');
        return verdict;
      } catch (error) {
        if (t.stopped) finishTask(t, 'cancelled', '已放行，正文照常生成');
        else finishTask(t, 'failed', explain('gate', error) + '；正文照常生成');
        throw error;
      }
    }
    async function gateFloor(floor, source) {
      if (!activeHere()) return null;
      var s = await ensureBase();
      if (!s || !activeHere()) return null;
      var v = view();
      if (floor < 0 || v.role(floor) !== 'user' || gated(v, floor)) return null;
      var state = normalizeState(latest(s.data, v, floor).state), text = v.text(floor);
      if (!prefilter(state, text)) return null;
      var result;
      try {
        result = await askGate({ phase: state.phase, currentScore: state.score, hasPendingQuote: !!state.pendingQuote,
          pendingQuote: state.pendingQuote ? { cost: state.pendingQuote.cost, exactText: state.pendingQuote.exactText } : null, userInput: text }, state.phase);
      } catch (error) { if (error && error.name !== 'TimeoutError' && error.name !== 'AbortError') warn('门控', error); return null; }
      if (!result) return null;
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
        if (entry && (kind === 'unmask' || kind === 'restart')) { armPatrol(300); kickPlanner(false); }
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
      replan: function () {
        return tailAction(function (st, floor, expect) {
          return commit(floor, 1, 'panel', { kind: 'replan', reason: '用户要求重新编局', floor: floor, at: Date.now() }, expect).then(function (e) {
            if (e) kickPlanner(true);
            armPatrol(100);
            return !!e;
          });
        });
      }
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

    /*
     * 「查看后台剧本」（界面先过防剧透确认框才会来取）：当前这一版剧本全文、幕号、补丁与已用退路，编局进度，待建档的新角色，已结卷的档案。
     * 这是暗面数据，只给确认过的界面，不进公开投影、不进助手。
     */
    async function backstage() {
      var s = await ensure();
      if (!s) return null;
      var st = effective('normal');
      if (!st) return null;
      var sc = st.script, text = sc ? await readScript(s, sc.version) : '', kind = plannerTask(st), run = plans[s.key];
      var draft = !run && kind ? await loadDraft(s) : null;
      return {
        phase: st.phase, volumeNo: st.volumeNo, title: sc ? sc.title : '',
        script: sc ? { version: sc.version, title: sc.title, text: text, cursor: sc.cursor, total: sc.acts.length, act: actInfo(sc), acts: clone(sc.acts),
          patches: clone(sc.patches), usedFallbacks: sc.usedFallbacks.slice(), kind: sc.kind, lastRewriteTurn: sc.lastRewriteTurn } : null,
        planning: kind ? { kind: kind, label: TASK_LABEL[kind], running: !!run, reason: st.replanReason, stopped: !!planStopped[s.key],
          error: draft && draft.state === 'failed' ? draft.error : '', issues: draft ? arr(draft.issues) : [] } : null,
        cast: arr(s.data.newCast).filter(function (c) { return c.status !== 'done' && c.status !== 'skipped'; }).map(function (c) {
          return { id: c.id, name: c.name, role: c.role, status: c.status, error: c.error, template: c.template, volumeNo: c.volumeNo };
        }),
        volumes: clone(st.volumes)
      };
    }
    /* 从面板打开 Skill 页的「数据」卡并展开后台剧本（确认句已经在调用方那边过了）。 */
    function openBackstage() { if (deps.open) deps.open(NAME, { section: 'data', backstage: true }); return true; }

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
      if (state.phase === 'masked' && prefilter(state, payload.input)) {
        try {
          var verdict = await askGate({ phase: 'masked', currentScore: state.score, hasPendingQuote: false, userInput: payload.input }, 'masked');
          if (verdict && verdict.intent === 'unmask' && verdict.confidence === 'high') await actions.unmask('assistant');
        } catch (error) { if (error && error.name !== 'TimeoutError' && error.name !== 'AbortError') warn('助手门控', error); }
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
      run: function (ctx, ops) { return runPatrol(ctx, ops); },
      /* Skill 页点「恢复」：连续失败从头计、撤掉失败牌，按现状补跑一次。 */
      resume: function () { forgetFailures(); tellWork(); armPatrol(300); }
    };
    function armPatrol(delay) {
      try { if (deps.runtime && deps.runtime.control) deps.runtime.control(NAME).arm('patrol', delay); } catch (error) { warn('排队巡检', error); }
    }
    var REASONS = { nochat: '没有打开的聊天', persona: '当前聊天没有选择黑幕人格', reader: '这个聊天没有在用读者（Reader-II 未启用，也没有原版读者）',
      skew: '原版读者世界书需要更新到支持 Reader-II 新黑幕的版本', off: '行为包已关闭或暂停', disposed: '已停止' };
    function reasonText(code) { return REASONS[code] || ''; }
    function packageDef() {
      var prompts = copy.prompts();
      var description = '新黑幕人格（温柔的少女 / 黑幕）的后台对弈：整卷剧本编局，收楼后对照剧本巡检、裁定与写简报，发言当轮的意图门控与宣言审题。只在当前聊天选择黑幕人格时运行。';
      var manifest = {
        schema: 'reader-ii-skill/1', name: NAME, title: '黑幕', version: modules.READER_AGENT_VERSION || '1', description: description, scope: 'chat',
        defaults: { enabled: true }, assistantKnowledge: false, anchors: 'keep',
        settings: [
          { key: 'plannerMaxTokens', type: 'number', label: '编局最大输出（tokens）', default: DEFAULT_LIMITS.plannerMaxTokens, min: 1024, max: 65536 },
          { key: 'patrolMaxTokens', type: 'number', label: '巡检与裁决最大输出（tokens）', default: DEFAULT_LIMITS.patrolMaxTokens, min: 512, max: 65536 },
          { key: 'gateMaxTokens', type: 'number', label: '当轮门控最大输出（tokens）', default: DEFAULT_LIMITS.gateMaxTokens, min: 128, max: 32768 },
          { key: 'timeoutSec', type: 'number', label: '后台请求超时（秒）', default: DEFAULT_LIMITS.timeoutSec, min: 15, max: 900, hint: '用于编局、每轮巡检与宣言审题裁决；能流式接收的连接按「连续这么久没有收到新数据」计' },
          { key: 'gateTimeoutSec', type: 'number', label: '当轮门控超时（秒）', default: DEFAULT_LIMITS.gateTimeoutSec, min: 3, max: 300, hint: '发言当轮命中关键词时的快速意图判定上限，超时自动放行不阻塞出文' },
          { key: 'autoCast', type: 'switch', label: '新增核心角色自动写入世界书', default: true, hint: '剧本里新增的核心人物，交付后直接照世界书里的参考条目（或模板库）写好资料、写进世界书，不用再去后台剧本里点；写进去的能在「设置 → 改动记录」里撤销，只读档位与禁止规则照样拦得住。关掉后列在「查看后台剧本」里，由你点写入或忽略' },
          { key: 'statusFloat', type: 'switch', label: '工作状态浮窗', default: true, hint: '悬浮球不在页面上时，后台干活在页面的状态浮窗里挂一张进度牌：在做什么、用了多久、成败与失败原因。悬浮球在的时候不重复挂，状态看球与面板；关掉后浮窗里一直不挂' }
        ],
        models: { planner: { follow: 'director' }, patrol: { follow: 'director_judge' }, gate: { follow: 'patrol' } },
        hooks: [{ id: 'patrol', label: '巡检与编局', on: 'after_reply', mode: 'background', per: 'round', debounceMs: 1500, concurrency: 'queue', failLimit: FAIL_LIMIT,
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
          abortPlanner(s.key, 'clear');
          await locked(s, async function () {
            var old = arr(s.data.scriptFiles);
            s.data = emptyData(s.key);
            await persist(s);
            await dropScripts(s, old);
            await removeDraft(s);
          });
          tell('clear');
        }
      };
    }

    /* ---------- 宿主事件 ---------- */
    function onHost(name, fn) {
      var stop = deps.onHost ? deps.onHost(name, fn) : kit.on(name, fn);
      if (stop) stops.push(stop);
    }
    onHost('CHAT_CHANGED', function () {
      generating = false;
      var key = owner().key;
      Object.keys(plans).forEach(function (k) { if (k !== key) abortPlanner(k, 'chat'); });
      dropSticky(); ensure(); syncAssistantTool(); tell('chat'); tellWork();
    });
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
    /* 运行时的设置变了（自动暂停写进 hookPauses、Skill 页点了恢复、包被关掉）：面板上的工作状态跟着变；包停了，在跑的编局也停下（断点留着）。 */
    if (deps.runtime && typeof deps.runtime.on === 'function') {
      try {
        stops.push(deps.runtime.on('change', function () {
          var key = owner().key;
          if (key && plans[key] && !activeHere()) abortPlanner(key, 'off');
          tellWork();
        }));
      } catch (_) { /* 没有事件 */ }
    }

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
      /* 后台活的状态（面板顶上那一行与自定义前端的 work）：单独一路通知，流式进度与每秒计时不去惊动 onChange 的订阅者。 */
      work: workView, retry: retry,
      onWork: function (fn) { workers.add(fn); return function () { workers.delete(fn); }; },
      /* 「查看后台剧本」与新角色建档（界面先过防剧透确认框）。 */
      backstage: backstage, openBackstage: openBackstage, writeCast: function (id) { return writeCast(id, { auto: false }); }, skipCast: skipCast,
      /* 测试与排错用：当前聊天的原始数据（含暗面字段，不给界面）。 */
      _debug: {
        data: function () { return session && clone(session.data); }, effective: effective, gate: gateFloor, patrol: runPatrol, applyOp: applyOp,
        kick: function (manual) { return kickPlanner(!!manual); },
        planning: function () { var run = plans[owner().key]; return run ? run.promise : Promise.resolve(null); },
        draft: function () { return session ? loadDraft(session) : Promise.resolve(null); },
        script: function (version) { return session ? readScript(session, version) : Promise.resolve(''); },
        writeCast: writeCast
      },
      dispose: function () {
        disposed = true;
        Object.keys(plans).forEach(function (k) { abortPlanner(k, 'disposed'); });
        if (ticker) { clearTimeout(ticker); ticker = null; }
        workers.clear();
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
    normalizeScriptIndex: normalizeScriptIndex, inspectDelivery: inspectDelivery, qaReport: qaReport, runtimeNotes: runtimeNotes, plannerTask: plannerTask, planSig: planSig,
    normalizeGate: normalizeGate, prefilter: prefilter, parseJson: parseJson, NAME: NAME, VICTORY: VICTORY, DEFAULT_LIMITS: DEFAULT_LIMITS, SLOTS: SLOTS, TASK_LABEL: TASK_LABEL };
})(typeof globalThis !== 'undefined' ? globalThis : window);
