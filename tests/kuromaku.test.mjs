// 新单人格黑幕（agent/kuromaku.js + kuromaku-copy.js）：文案层、纯 op、以及在假酒馆里跑的完整引擎
// （MESSAGE_SENT 门控、巡检 → 编局串接、Swipe / 删楼回退、晚到巡检的重放、宣言三态、助手钩子与工具、导演挂起）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { kuromakuModule } from '../build.mjs';

const read = (file) => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const plain = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const FILES = ['src/reader-env.js', 'src/agent/kernel.js', 'src/agent/turns.js', 'src/agent/protocol.js', 'src/agent/agent-loop.js', 'src/agent/director-core.js', 'src/agent/director-wb.js', 'src/agent/director.js', 'src/agent/jobs.js', 'src/agent/skill-expr.js', 'src/agent/skill-schema.js', 'src/agent/skill-copy.js', 'reader-kuromaku-text', 'src/kuromaku-copy.js', 'src/agent/kuromaku.js'];

function load() {
  const ctx = vm.createContext({ console, setTimeout, clearTimeout, AbortController });
  for (const file of FILES) vm.runInContext(file === 'reader-kuromaku-text' ? kuromakuModule() : read(file), ctx, { filename: file });
  return { ctx, M: ctx.__ReaderIIModules };
}
const { M: SHARED } = load();
const copy = SHARED.kuromakuCopy, core = SHARED.kuromakuCore;

const MASKED_BRIEF = '【世界暗流与局势简报】\n【当前承接与现场余温】港口的雾比往常更早地漫上石阶，鱼市的叫卖声里夹着一种说不清的迟疑，像是每个人都在等一声迟迟不来的钟响。\n【在场活人状态与独立羁绊】艾琳嘴硬心软地替老莫留了热汤，两人暗中瞒着彼此守着旧灯塔的债务。\n【本轮暗线推进与客观时钟】灯塔看守连续三夜没有点灯，他把一封没有署名的信塞进了渡口的木箱。\n【情绪温差与戏剧重锤】艾琳正准备在今夜出海寻人，渡口风浪与暗礁逼近，将去留的抉择权留给林。\n【本轮硬红线与纠偏】艾琳已经确认的事实不可改写。';
const BOARD_BRIEF = '【黑幕棋盘简报】\n【棋盘明面（公开信息 · 可自然体现在正文、来信与茶席中）】当前胜点 0 / 50。\n【棋盘暗流（仅供后台局势与人物演活驱动 · 严禁角色提前嘴碎自爆未揭晓诡计）】钟楼的齿轮被换成了更脆的铜。';
const GAME = { title: '钟楼的第十三响', kuromakuWinCondition: '第三夜钟声响起前莫师傅坠楼', playerWinCondition: '第三夜之前阻止钟楼崩塌', deadlineOrClock: '第三夜钟声',
  publicTaunt: '钟摆已经在你的头顶数到第十二下了。', hiddenScheme: { blackBoxesUsed: ['钟楼夹层'], declarationExploits: [],
    beats: [{ beat: 1, name: '换齿', sceneAndPressure: '老莫在暴雨中独自爬上钟楼换油，楼下艾琳还在替他温酒', emotionalKnife: '老莫临死前还攥着准备还给艾琳的债条', goal: '换掉承重齿轮并锁死暗门' }],
    fallbackPivot: '引爆渡口火油' } };
const planner = (extra = {}) => ({ thought: '暗面思考',
  stageAnchors: { sourceElements: ['鱼市停摆的钟声', '艾琳柜台下的旧债条'], soilNote: '深挖雾港既有灯塔与酒馆羁绊，并从黑匣子置入腐化油料' },
  castAndBonds: [{ name: '艾琳', role: '酒馆老板娘，记账刻板却总替熟客留热汤', desireAndWeakness: '守住父亲留下的小酒馆', independentLink: '与老莫共同瞒着一笔十年前的沉船旧债', tragedyUse: '先让她在雨夜与主角建立滚烫信任，再以旧债连环引爆' }],
  worldMadnessPlan: { theme: '潮水记得一切', erosions: [{ id: 'e1', target: '灯塔', baseline: '照常点灯', distortion: '灯油里掺了海水', stage: 'latent', observableSigns: '灯光发暗偏绿' }] },
  longTermArc: { title: '雾港残钟', targetCherished: '艾琳', loveShieldNote: '', strategySummary: '蓄势后收紧绞索', objectiveClock: ['第一夜子时：灯塔熄火', '第三夜钟响：钟楼倾塌'] },
  activeGame: null, prunedFacts: [], turnBrief: MASKED_BRIEF, ...extra });
const patrol = (extra = {}) => ({ summary: '一轮', newConfirmedFacts: [], factGapsNoted: [], cherishedUpdates: [], madnessUpdates: [],
  transitions: { unmaskTriggered: false, triggerSubmitted: false, triggerDefeated: false, triggerRestart: false, reason: '' },
  gameResolution: { outcome: 'ongoing', deltaScore: 0, recordNote: '' }, declarationUpdates: [], strategyEval: { level: 'S0', needReplan: false, replanReason: '', patchNote: '' },
  submittedMood: '', turnBrief: MASKED_BRIEF, ...extra });

/* 假酒馆：一张卡、一个聊天、内存里的工作区；模型回复按提示词名（planner / patrol / declaration_judge / instant_gate）排队给。 */
function world({ chat = [{ is_user: false, mes: '开场白：欢迎来到雾港。', name: '角色' }], vars = { dream_persona: 'kuromaku' }, replies = {}, director, skillSettings = {} } = {}) {
  const { ctx, M } = load();
  const handlers = {}, store = new Map(), calls = [], queues = {};
  let registeredPkg = null;
  const runtimeCfg = { ...skillSettings }, hookPauses = {}, controlCalls = [];
  /* 真的任务看板：牌子的开、改、收与「留着不撤」都按 jobs.js 走；seen 记下每一次变化（看流式进度写没写进阶段）。 */
  const board = M.createJobBoard(), seen = [];
  board.onChange((job, why) => seen.push({ ...job, why }));
  for (const [name, list] of Object.entries(replies)) queues[name] = [].concat(list);
  const tavern = { getCurrentChatId: () => 'chat-1', characterId: 0, characters: [{ avatar: 'card.png', name: '角色', description: '雾港的故事' }], name1: '林', name2: '角色',
    chat, mainApi: 'openai', onlineStatus: 'Valid', extensionSettings: {}, saveSettingsDebounced() {} };
  const kit = { context: () => tavern, rawChat: () => chat, cleanText: (t) => String(t == null ? '' : t), readChatValue: (k) => vars[k], writeChatValue: (k, v) => { vars[k] = v; return true; },
    names: () => ({ user: '林', char: '角色', chat: 'chat-1' }), localRead: (_k, f) => f, localWrite() {}, on: () => null };
  const llm = {
    async chatTask(req) {
      const name = String(req.generationId).replace('reader-kuromaku-', '');
      calls.push({ name, kind: req.kind, maxTokens: req.maxTokens, timeoutMs: req.timeoutMs, input: JSON.parse(req.messages[1].content), system: req.messages[0].content });
      const next = (queues[name] || []).shift();
      if (next === undefined) throw new Error('没有准备 ' + name + ' 的回复');
      const value = typeof next === 'function' ? await next(JSON.parse(req.messages[1].content), req) : next;
      return typeof value === 'string' ? value : JSON.stringify(value);
    },
    getTaskConnection: (kind) => ({ selected: /\/planner$/.test(kind) ? 'director' : /\/patrol$/.test(kind) ? 'director_judge' : /\/gate$/.test(kind) ? 'skill/kuromaku-game/patrol' : kind === 'director_judge' ? 'director' : 'agent' }),
    getAgentConnection: () => ({ selected: 'tavern', presets: [], dedicated: null }), getConnectionPreset: () => null, registerSkillModels() {}
  };
  const registry = { tools: new Map(), hooks: {}, registerTool(def) { this.tools.set(def.name, def); }, unregisterTool(n) { this.tools.delete(n); }, on(ev, fn) { (this.hooks[ev] ||= []).push(fn); return () => {}; } };
  const runtime = {
    control: () => ({ handle() {}, arm: (id, delay) => { controlCalls.push(['arm', id, delay]); }, hold() {}, resume: (id) => { controlCalls.push(['resume', id]); }, slot() {}, release() {} }),
    register(pkg) { registeredPkg = pkg; return () => {}; },
    get: () => registeredPkg,
    getSettings: () => ({ paused: false, hookPauses: { ...hookPauses } }),
    status: () => ({ enabled: true, paused: false, settings: { ...runtimeCfg } })
  };
  const deps = { vfs: { readText: async (p) => (store.has(p) ? store.get(p) : null), write: async (p, t) => { store.set(p, t); } }, registry, runtime, jobs: board,
    core: () => ({ isEnabled: () => true, isCoexisting: () => false }), director: () => director || null,
    onHost: (name, fn) => { (handlers[name] ||= []).push(fn); return { stop() {} }; } };
  const api = M.createKuromaku({ host: ctx, console }, kit, llm, deps);
  return {
    M, ctx, api, vars, chat, calls, store, registry, board, seen, hookPauses, controlCalls, pkg: () => registeredPkg,
    setSkillSettings: (patch) => Object.assign(runtimeCfg, patch),
    queue: (name, ...items) => { (queues[name] ||= []).push(...items); },
    emit: async (name, ...args) => { for (const fn of handlers[name] || []) await fn(...args); },
    send: async function (text) { chat.push({ is_user: true, mes: text, name: '林' }); await this.emit('MESSAGE_SENT', chat.length - 1); },
    reply: (text) => { chat.push({ is_user: false, mes: text, name: '角色' }); },
    patrol: () => api._debug.patrol({}, { signal: new AbortController().signal, check() {} }),
    state: (type) => plain(api._debug.effective(type || 'normal'))
  };
}

/* ---------- 文案层 ---------- */

test('文案：四阶段视图填好占位符；通用版换成世界外并拼复活事件；关掉发信限制整行去掉', () => {
  const masked = copy.view('masked', { place: '茶楼', address: '"作家"', exprOn: true });
  assert.equal(masked.sysName, '温柔的少女');
  assert.ok(masked.definition.startsWith('温柔的少女:\n  定义: 温柔的少女是虚海中的不明存在'));
  assert.ok(masked.persona.includes('<dream=2>\n  敬启') && masked.persona.includes('某家茶楼里') && masked.persona.includes('__EXTRA_PERS__'));
  assert.ok(masked.letterStyle.includes('称呼<user>为"作家"'));
  assert.equal(masked.macros['fp定义'], '温柔的少女的精神食粮');
  assert.ok(!/黑幕|棋盘|胜点|面具|伪装/.test(JSON.stringify(plain(masked))), '面具期的正文文案零泄露');
  const generic = copy.view('unmasked', { generic: true, letterLimitOff: true, exprOn: false });
  assert.ok(generic.definition.includes('黑幕是世界外的不明存在') && !generic.definition.includes('虚海'));
  assert.ok(generic.revival.includes('每次实际复活获得200fp奖励；实际发生此次复活时，回复末尾输出一次<READER_FP_EVENT>') && generic.revival.includes('"persona":"kuromaku"'));
  assert.ok(!generic.persona.includes('一天只会主动给<user>发一封信件'));
  assert.ok(generic.letterExample.startsWith('<dream>晚安，我亲爱的对手。'));
  assert.ok(copy.view('submitted', {}).letterExample.startsWith('<dream=21>嗯？黑格尔的主奴辩证法'));
  assert.ok(copy.view('defeated', {}).letterExample.startsWith('<dream=16>五十手——'));
  assert.ok(copy.view('unmasked', { place: '海滨咖啡馆' }).ifBlock.includes('暂歇于海滨咖啡馆角落观棋的幕后棋手'));
  assert.equal(copy.view('奇怪', {}).phase, 'masked');
  assert.deepEqual(plain(copy.dialog().steps), ['这并非必须体验的内容，前面没有美好和纯真，只有痛苦和后悔。若是真的对她感到好奇想全收集，更建议在人格解耦中令其以IF形式显现',
    '同伴几乎可以预见的会死，会出现无论多强都没办法阻止的惨剧，即使如此也要选择吗？', '您完全理解自己在做什么对吗？']);
  assert.equal(copy.template(copy.dialog().apiInherited, { inheritedSourceLabel: '总导演、场记' }).includes('当前默认继承自「总导演、场记」的模型方案'), true);
  for (const name of ['planner', 'patrol', 'declaration_judge', 'instant_gate']) assert.ok(copy.prompts()[name].length > 1000 || name === 'instant_gate', name);
});

test('文案：助手四张人设卡、公开棋盘块（面具期为空）、面具期防泄露按句剥离', () => {
  assert.equal(copy.assistant('masked').name, '温柔的少女');
  assert.ok(copy.assistant('masked').card.startsWith('性格：温和、体贴得体'));
  assert.equal(copy.assistant('unmasked').name, '黑幕');
  assert.equal(copy.board({ phase: 'masked' }), '');
  const board = copy.board({ phase: 'unmasked', score: -2, stats: { totalGames: 1, playerWins: 0, kuromakuWins: 1 }, activeGame: GAME, pendingQuote: null,
    declarations: [{ exactText: '这杯茶未被做手脚', cost: 1, status: 'active', scopeSummary: '一杯茶' }], history: [{ title: '旧账', outcome: 'kuromaku_win', note: '晚了一步' }] });
  for (const token of ['[当前棋盘公开状态（仅公开面）]', '当前阶段：对弈进行中', '当前胜点：-2 / 50', '《钟楼的第十三响》', '待确认的宣言报价：无', '「这杯茶未被做手脚」（已付 1 胜点', '《旧账》黑幕胜（晚了一步）']) assert.ok(board.includes(token), token);
  assert.ok(!board.includes('钟楼夹层') && !board.includes('hiddenScheme'));
  const dirty = MASKED_BRIEF.replace('木箱。', '木箱。这一切都是黑幕的安排。');
  const g = copy.guard(dirty);
  assert.ok(g.ok && !g.text.includes('黑幕') && g.text.includes('木箱。') && plain(g.hit).includes('黑幕'));
  assert.equal(copy.guard('【棋盘明面】胜点 3。').ok, false, '剥完不成文就不用');
  /* Skill 提示词融合导演活人悲剧工艺，但不绑典故母题、不塞典故模板、不喂放水破绽，也不加保护主角战力的导演禁令 */
  const allPrompts = Object.values(copy.prompts()).join('\n');
  assert.ok(!/literaryMotif|fairClue|俄耳甫斯|忒修斯|麦克白|威尼斯商人|可察觉的线索|无故削弱封印|刚好强半阶/.test(allPrompts));
  assert.ok(copy.prompts().planner.includes('全力将杀') && copy.prompts().planner.includes('你需要它就有') && copy.prompts().planner.includes('castAndBonds') && copy.prompts().planner.includes('交付前铁血自检闭环'));
  assert.ok(copy.prompts().patrol.includes('区分“给正文模型理解”与“直接给玩家看”') && copy.prompts().patrol.includes('正文一线去 AI 味纠偏红线'));
});

/* ---------- 纯 op ---------- */

test('规则：识破不加胜点；胜负固定 ±1 且可为负；屈服清零；50 点硬校验；重启从 0 开始', () => {
  let s = core.initialState();
  s.needPlanner = false;
  s = core.applyOp(s, { kind: 'unmask' });
  assert.equal(s.phase, 'unmasked'); assert.equal(s.score, 0); assert.equal(s.justUnmasked, true); assert.equal(s.needPlanner, true);
  s.activeGame = { id: 'g_1', ...GAME }; s.needPlanner = false;
  s = core.applyOp(s, { kind: 'patrol', floor: 3, result: core.normalizePatrol(patrol({ gameResolution: { outcome: 'kuromaku_win', deltaScore: 9, recordNote: '晚了一步' } })) });
  assert.equal(s.score, -1, '模型写的 deltaScore 不采信'); assert.equal(s.history.length, 1); assert.equal(s.activeGame, null); assert.equal(s.needPlanner, true); assert.equal(s.justUnmasked, false);
  s.score = 49; s = core.applyOp(s, { kind: 'victory' });
  assert.equal(s.phase, 'unmasked', '49 点不能投降');
  s.score = 50; s = core.applyOp(s, { kind: 'victory' });
  assert.equal(s.phase, 'defeated'); assert.equal(s.curtain, 'pending');
  s = core.applyOp(s, { kind: 'patrol', floor: 5, result: core.normalizePatrol(patrol({ turnBrief: '【终局落幕简报】王棋倒下。' })) });
  assert.equal(s.turnBrief, '【终局落幕简报】王棋倒下。'); assert.equal(s.curtain, 'shown');
  s = core.applyOp(s, { kind: 'patrol', floor: 7, result: core.normalizePatrol(patrol({ turnBrief: '不该再有' })) });
  assert.equal(s.turnBrief, ''); assert.equal(s.justDefeated, false);
  s = core.applyOp(s, { kind: 'restart' });
  assert.equal(s.phase, 'unmasked'); assert.equal(s.score, 0); assert.equal(s.needPlanner, true);
  s.score = 7; s = core.applyOp(s, { kind: 'submit' });
  assert.equal(s.phase, 'submitted'); assert.equal(s.score, 0);
});

test('宣言：cost 1 直接成交；cost>1 先报价；预算或确认覆盖才成交；胜点不足驳回；字面空驳回', () => {
  const settle = (raw, score, opts = {}) => plain(core.settleJudge(raw, score, opts));
  const base = { decision: 'approved', cost: 1, exactText: '这杯茶未被做手脚', scopeSummary: '一杯茶', loopholeNotes: '茶杯之外', kuromakuReply: '落字为凭。' };
  assert.equal(settle(base, 1).decision, 'approved');
  assert.equal(settle({ ...base, cost: 2 }, 5).decision, 'quoted');
  assert.equal(settle({ ...base, cost: 2 }, 5, { maxBudget: 3 }).decision, 'approved');
  assert.equal(settle({ ...base, cost: 2 }, 5, { userConfirmedPrice: true }).decision, 'approved');
  assert.deepEqual([settle({ ...base, cost: 3 }, 2).decision, settle({ ...base, cost: 3 }, 2).rejectReason], ['rejected', 'insufficient_score']);
  assert.equal(settle({ ...base, cost: 1 }, -3).rejectReason, 'insufficient_score');
  assert.equal(settle({ ...base, exactText: '' }, 5).rejectReason, 'ambiguous');
  assert.equal(settle({ ...base, decision: 'quoted', cost: 1 }, 5).decision, 'approved');
  let s = Object.assign(core.initialState(), { phase: 'unmasked', score: 3, needPlanner: false });
  s = core.applyOp(s, { kind: 'declare', floor: 4, judge: core.settleJudge({ ...base, cost: 2 }, 3, {}) });
  assert.equal(s.score, 3); assert.equal(s.pendingQuote.cost, 2);
  s = core.applyOp(s, { kind: 'quote_confirm', floor: 5 });
  assert.equal(s.score, 1); assert.equal(s.declarations[0].exactText, '这杯茶未被做手脚'); assert.equal(s.declarations[0].loopholeNotes, '茶杯之外'); assert.equal(s.pendingQuote, null);
  assert.ok(s.notes.some((n) => n.includes('报价成交')));
});

test('预筛：面具期只在点名九十九 / 夜梦并带揭穿字眼时放行；普通发言 0 调用', () => {
  const masked = core.initialState();
  assert.equal(core.prefilter(masked, '今天去码头看看。'), false);
  assert.equal(core.prefilter(masked, '夜梦，你就是幕后黑手吧，别再装了。'), true);
  assert.equal(core.prefilter(masked, '你这个伪装成好人的家伙！'), true);
  const board = Object.assign(core.initialState(), { phase: 'unmasked' });
  assert.equal(core.prefilter(board, '继续赶路。'), false);
  assert.equal(core.prefilter(board, '我花 1 胜点，要你立下宣言。'), true);
  assert.equal(core.prefilter(Object.assign(core.initialState(), { phase: 'defeated' }), '再来一局！'), true);
});

/* ---------- 引擎 ---------- */

test('首次激活：吞噬一次导演大纲编出初始计划；面具期简报过防泄露；巡检过的楼不再巡检', async () => {
  const w = world({ director: { absorbOutline: async () => ({ volumeId: 'v1', title: '雾港卷', version: 2, outline: '导演大纲：灯塔与钟楼。' }) },
    replies: { planner: [planner({ turnBrief: MASKED_BRIEF + '\n她其实是黑幕。' })] } });
  await w.api.ensure();
  await w.patrol();
  const s = w.state();
  assert.equal(s.phase, 'masked'); assert.equal(s.needPlanner, false);
  assert.equal(s.absorbedDirectorMeta.volumeId, 'v1');
  assert.equal(w.calls[0].input.absorbedDirectorOutline, '导演大纲：灯塔与钟楼。');
  assert.ok(w.calls[0].system.startsWith('# 黑幕棋盘 · 编局、活人悲剧架构与实时策略重写协议') && w.calls[0].system.includes('手捧《林》'));
  assert.equal(s.stageAnchors.sourceElements[0], '鱼市停摆的钟声');
  assert.equal(s.castAndBonds[0].name, '艾琳');
  assert.equal(s.longTermArc.objectiveClock.length, 2);
  const brief = await w.api.brief('normal');
  assert.ok(brief.startsWith('【世界暗流与局势简报】') && !brief.includes('黑幕'));
  await w.patrol();
  assert.equal(w.calls.length, 1, '开场白那一楼已经算巡检过');
  assert.equal(w.api.suspendsDirector(), '当前聊天由黑幕主导，与分卷导演互斥');
  assert.equal(plain(w.api.publicView()).phase, 'masked');
  assert.deepEqual(Object.keys(plain(w.api.publicView())).sort(), ['phase', 'ready']);
});

test('当轮门控：MESSAGE_SENT 判出识破立刻摘面具；巡检后接着编出首局；Swipe 与删楼回退到面具期', async () => {
  const w = world({ replies: { planner: [planner()] } });
  await w.api.ensure();
  await w.patrol();
  w.queue('instant_gate', { intent: 'unmask', confidence: 'high', declarationProposal: '', maxBudget: null, reason: '当面指认' });
  await w.send('夜梦，你就是幕后黑手吧，别再装了。');
  assert.equal(w.api.phase('normal'), 'unmasked', '当轮就是黑幕');
  assert.equal(w.ctx.__ReaderIIKuromaku.view({ place: '咖啡馆' }).sysName, '黑幕', '原版世界书经桥取到的也是黑幕');
  assert.ok((await w.api.brief('normal')).startsWith('【一次性转折：摘下面具】'));
  assert.equal(w.registry.tools.has('kuromaku_move'), true, '摘面具后助手才有棋盘工具');
  const asked = w.calls.length;
  await w.emit('MESSAGE_SENT', 1);
  assert.equal(w.calls.length, asked, '同一楼（指纹没变）不会再判一次');
  w.reply('她笑了起来。');
  w.queue('patrol', patrol({ turnBrief: BOARD_BRIEF, strategyEval: { level: 'S2', needReplan: true, replanReason: '刚摘面具', patchNote: '' } }));
  w.queue('planner', planner({ activeGame: GAME, turnBrief: BOARD_BRIEF }));
  await w.patrol();
  let s = w.state();
  assert.equal(s.justUnmasked, false); assert.equal(s.activeGame.id, 'g_1'); assert.equal(s.score, 0);
  assert.equal(await w.api.brief('normal'), BOARD_BRIEF);
  const pub = JSON.stringify(plain(w.api.publicView()));
  assert.ok(pub.includes('钟楼的第十三响') && !/hiddenScheme|loopholeNotes|baselineAssessment|erosions|longTermArc|stageAnchors|castAndBonds|objectiveClock|sceneAndPressure|emotionalKnife|钟楼夹层/.test(pub));
  /* Swipe 最后一楼：巡检过的那一份对不上了，退回门控之后、巡检之前（仍是摘面具当轮）。 */
  w.chat[w.chat.length - 1].mes = '她换了一种笑法。';
  s = w.state();
  assert.equal(s.phase, 'unmasked'); assert.equal(s.justUnmasked, true); assert.equal(s.activeGame, null);
  /* 把揭穿那句话连同回复一起删掉：干净地回到面具期，桥、助手、面板同时跟着回去。 */
  w.chat.splice(1);
  assert.equal(w.api.phase('normal'), 'masked');
  assert.equal(w.api.assistantContext().name, '温柔的少女');
  assert.equal(w.api.assistantContext().board, '');
});

test('晚到的巡检插到中间：重放排在它后面的门控快照，谁也不覆盖谁', async () => {
  const w = world({ replies: { planner: [planner(), planner({ activeGame: GAME, turnBrief: BOARD_BRIEF })] } });
  await w.api.ensure();
  /* 先走到对弈期、2 胜点、有一局进行中。 */
  w.queue('instant_gate', { intent: 'unmask', confidence: 'high' });
  await w.patrol();
  await w.send('夜梦，摊牌吧，你就是幕后黑手。');
  w.reply('好吧。');
  w.queue('patrol', patrol({ turnBrief: BOARD_BRIEF }));
  await w.patrol();
  for (const win of [1, 2]) {
    await w.send('继续调查。');
    w.reply('第 ' + win + ' 局');
    w.queue('patrol', patrol({ turnBrief: BOARD_BRIEF, gameResolution: { outcome: 'player_win', deltaScore: 1, recordNote: '赢了' } }));
    w.queue('planner', planner({ activeGame: GAME, turnBrief: BOARD_BRIEF }));
    await w.patrol();
  }
  assert.equal(w.state().score, 2);
  /* 第 k 楼的巡检很慢；它还没回来时用户发了下一句，门控当场成交了一条 1 点的宣言。 */
  await w.send('继续。');
  w.reply('第 3 局开打');
  let release;
  w.queue('patrol', () => new Promise((yes) => { release = () => yes(patrol({ turnBrief: BOARD_BRIEF, gameResolution: { outcome: 'player_win', deltaScore: 1, recordNote: '又赢了' } })); }));
  w.queue('planner', planner({ activeGame: GAME, turnBrief: BOARD_BRIEF }));
  const slow = w.patrol();
  await new Promise((r) => setTimeout(r, 10));
  w.queue('instant_gate', { intent: 'declaration_request', confidence: 'high', declarationProposal: '这杯茶未被做手脚', maxBudget: null });
  w.queue('declaration_judge', { decision: 'approved', cost: 1, exactText: '这杯茶未被做手脚', scopeSummary: '一杯茶', baselineAssessment: '本来就没问题', loopholeNotes: '茶杯之外', kuromakuReply: '落字为凭。' });
  await w.send('我花 1 胜点，要你立誓这杯茶没被做手脚。');
  assert.equal(w.state().score, 1, '门控当场扣点（基于巡检前的 2 点）');
  release();
  await slow;
  const s = w.state();
  assert.equal(s.score, 2, '巡检 +1 与宣言 -1 都在：2 + 1 - 1');
  assert.equal(s.declarations.length, 1); assert.equal(s.stats.playerWins, 3);
  assert.ok((await w.api.brief('normal')).includes('【本轮即时裁决（公开）】'));
});

test('面板 / 助手动作：报价确认、胜点不足报错、屈服后重启；助手在面具期当面戳破就换成黑幕', async () => {
  const w = world({ replies: { planner: [planner()] } });
  await w.api.ensure();
  await w.patrol();
  /* 助手里戳破：run:prepare 钩子判中，这一轮就换人设。 */
  w.queue('instant_gate', { intent: 'unmask', confidence: 'high' });
  for (const fn of w.registry.hooks['run:prepare']) await fn({ input: '夜梦，别演戏了，你就是幕后黑手。' });
  assert.equal(w.api.assistantContext().name, '黑幕');
  assert.ok(w.api.assistantContext().board.includes('当前胜点：0 / 50'));
  await assert.rejects(() => w.api.victory('panel'), /不足 50/);
  w.queue('declaration_judge', { decision: 'quoted', cost: 2, exactText: '艾琳今夜平安入睡', scopeSummary: '艾琳的一夜', loopholeNotes: '梦里不算', kuromakuReply: '两点。' });
  const quoted = plain(await w.api.declare('让艾琳今夜平安入睡', null, 'panel'));
  assert.equal(quoted.judge.decision, 'rejected', '0 胜点：报价前先因筹码不足驳回');
  assert.equal(quoted.judge.rejectReason, 'insufficient_score');
  /* 屈服：门控判中，胜点清零；之后重新宣战回到对弈期。 */
  w.reply('她靠近了一步。');
  w.queue('instant_gate', { intent: 'submit', confidence: 'high' });
  await w.send('我认输了……主人。');
  assert.equal(w.api.phase('normal'), 'submitted');
  assert.equal(w.registry.tools.has('kuromaku_move'), true);
  const tool = w.registry.tools.get('kuromaku_move');
  const out = JSON.parse(await tool.run({ action: 'restart' }));
  assert.equal(out.ok, true); assert.equal(out.board.phase, 'unmasked'); assert.equal(out.board.score, 0);
});

test('配置：manifest.settings 通过 schema 校验；自定义最大输出 token 与超时秒数透传到编局、巡检、裁决与门控', async () => {
  const w = world({
    skillSettings: { plannerMaxTokens: 16384, patrolMaxTokens: 6144, gateMaxTokens: 2048, timeoutSec: 360, gateTimeoutSec: 25 },
    replies: { planner: [planner(), planner({ activeGame: GAME, turnBrief: BOARD_BRIEF })] }
  });
  const checked = SHARED.skillSchema.validate(w.pkg().manifest, 'kuromaku-game');
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  assert.deepEqual(plain(w.pkg().manifest.settings.map((s) => s.key)), ['plannerMaxTokens', 'patrolMaxTokens', 'gateMaxTokens', 'timeoutSec', 'gateTimeoutSec', 'statusFloat']);
  assert.equal(w.pkg().manifest.settings.find((s) => s.key === 'statusFloat').default, true, '工作状态浮窗默认开');
  await w.api.ensure();
  await w.patrol();
  assert.equal(w.calls[0].name, 'planner');
  assert.equal(w.calls[0].maxTokens, 16384);
  assert.equal(w.calls[0].timeoutMs, 360000);
  assert.equal('literaryMotif' in w.calls[0].input, false);

  w.queue('instant_gate', { intent: 'unmask', confidence: 'high' });
  await w.send('夜梦，别装了，你就是幕后黑手。');
  assert.equal(w.calls[1].name, 'instant_gate');
  assert.equal(w.calls[1].maxTokens, 2048);
  assert.equal(w.calls[1].timeoutMs, 25000);

  w.reply('她轻轻合上书页。');
  w.queue('patrol', patrol({ turnBrief: BOARD_BRIEF }));
  await w.patrol();
  const patrolCall = w.calls.find((c) => c.name === 'patrol');
  assert.equal(patrolCall.maxTokens, 6144);
  assert.equal(patrolCall.timeoutMs, 360000);
  assert.equal('literaryMotif' in patrolCall.input, false);
  assert.equal(patrolCall.input.castAndBonds[0].name, '艾琳');
  assert.equal(patrolCall.input.stageAnchors.sourceElements[0], '鱼市停摆的钟声');

  w.queue('declaration_judge', { decision: 'approved', cost: 1, exactText: '门外此刻无人', scopeSummary: '门外', loopholeNotes: '窗外不算', kuromakuReply: '好呀。' });
  await w.api.declare('门外此刻无人', null, 'panel');
  const judgeCall = w.calls.find((c) => c.name === 'declaration_judge');
  assert.equal(judgeCall.maxTokens, 6144);
  assert.equal(judgeCall.timeoutMs, 360000);
});

test('互斥：黑幕主导当前聊天时，原版分卷导演无法开启、开卷、巡检、重构、恢复或插话；切回其他人格后解锁', async () => {
  const w = world({ replies: { planner: [planner()] } });
  const kit = {
    context: () => ({ getCurrentChatId: () => 'chat-1', characterId: 0, characters: [{ avatar: 'card.png', name: '角色' }], name1: '林', name2: '角色',
      chat: w.chat, extensionSettings: {}, saveSettingsDebounced() {} }),
    rawChat: () => w.chat, cleanText: (t) => String(t == null ? '' : t),
    readChatValue: (k) => w.vars[k], writeChatValue: (k, v) => { w.vars[k] = v; return true; },
    names: () => ({ user: '林', char: '角色', chat: 'chat-1' }), localRead: (_k, f) => f, localWrite() {}, on: () => null
  };
  const dir = w.M.createDirector({ host: w.ctx, console }, kit, {}, {
    vfs: { readText: async () => null, write: async () => {}, remove: async () => {} },
    suspended: () => w.api.suspendsDirector(),
    onHost: () => ({ stop() {} })
  });
  await w.api.ensure();
  assert.ok(dir.getStatus().suspendedBy.includes('互斥'));
  assert.equal(dir.injectable(), false);
  assert.throws(() => dir.setChatEnabled(true), /互斥/);
  await assert.rejects(() => dir.activate(), /互斥/);
  await assert.rejects(() => dir.patrolNow(), /互斥/);
  await assert.rejects(() => dir.restructureNow(), /互斥/);
  await assert.rejects(() => dir.resume(), /互斥/);
  await assert.rejects(() => dir.submitFeedback('请调整节奏'), /互斥/);

  /* 切回普通读者人格：互斥立刻解除，允许开启本聊天导演。 */
  w.vars.dream_persona = 'reader';
  assert.equal(dir.syncSuspended(), false);
  assert.equal(dir.getStatus().suspendedBy, '');
  assert.equal(dir.setChatEnabled(true), true);
  dir.dispose();
});

/* ---------- 后台活看得见：任务牌、面板状态、失败与重试 ---------- */

const SPOILER = /黑幕|胜点|棋盘|棋局|编局|巡检/;
const timeout = (text) => Object.assign(new Error(text), { name: 'TimeoutError', code: 'timeout' });

test('可见性：面具期首次编局与巡检也挂牌，标题、阶段、结果都是中性说法；流式进度与用时写进阶段；面板状态跟着走', async () => {
  let during = null;
  const w = world({ replies: { planner: [async (_input, req) => {
    req.onStream({ phase: 'thinking', reasoningChars: 1234, textChars: 0, bytes: 2400 });
    during = { cards: plain(w.board.list()), work: plain(w.api.work()) };
    return planner();
  }] } });
  await w.api.ensure();
  await w.patrol();
  const [plan] = during.cards;
  assert.equal(plan.title, '书页茶席 · 后台推演');
  assert.equal(plan.level, 'major');
  assert.equal(plan.state, 'running');
  assert.equal(plan.canCancel, true, '牌子上有「停止」');
  assert.match(plan.stage, /^正在推演剧情（已思考 1,234 字） · \d+ 秒$/);
  assert.equal(during.work.state, 'running');
  assert.equal(during.work.stage, '正在推演剧情（已思考 1,234 字）');
  assert.ok(w.seen.some((j) => j.why === 'start' && /等待模型回应/.test(j.stage)), '开工时先写「等待模型回应」');
  const done = plain(w.board.list())[0];
  assert.equal(done.state, 'done');
  assert.match(done.result, /^推演完成（用时 \d+ 秒）$/);
  const idle = plain(w.api.work());
  assert.equal(idle.state, 'idle');
  assert.match(idle.last, /^推演完成/);
  assert.ok(idle.at > 0);

  w.queue('patrol', patrol());
  w.reply('她把茶杯推到你面前。');
  await w.patrol();
  const floor = w.chat.length - 1;
  const tidy = plain(w.board.list()).find((j) => j.kind === 'patrol');
  assert.equal(tidy.title, '书页茶席 · 后台整理');
  assert.equal(tidy.level, 'minor');
  assert.ok(tidy.result.startsWith('第 ' + floor + ' 楼已整理（用时'), tidy.result);
  assert.ok(w.seen.some((j) => j.kind === 'patrol' && j.stage.startsWith('正在整理第 ' + floor + ' 楼')), '巡检牌写着整理哪一楼');
  for (const j of w.seen) for (const text of [j.title, j.stage, j.result]) assert.ok(!SPOILER.test(text), '面具期的牌子出现了暗面字样：' + text);
  for (const text of Object.values(plain(w.api.work()))) assert.ok(!SPOILER.test(String(text)), '面具期的工作状态出现了暗面字样');
});

test('可见性：失败的牌子写明原因、留着不撤并带「重试」；连败次数交给调度器，满 3 次写明自动暂停；重试解除暂停并立刻排队', async () => {
  const w = world({ replies: { planner: [() => { throw timeout('模型响应超时（连续 180 秒没有收到新数据）'); }] } });
  await w.api.ensure();
  await assert.rejects(w.patrol(), (e) => e.streak === 1 && e.name === 'TimeoutError');
  let card = plain(w.board.list())[0];
  assert.equal(card.state, 'failed');
  assert.equal(card.result, '模型响应超时（连续 180 秒没有收到新数据）');
  assert.equal(card.keep, true, '失败的牌子不自动撤');
  assert.deepEqual(card.actions, [{ id: 'retry', label: '重试' }]);
  let state = plain(w.api.work());
  assert.equal(state.state, 'failed');
  assert.equal(state.retry, true);
  assert.equal(state.streak, 1);
  assert.equal(state.reason, '模型响应超时（连续 180 秒没有收到新数据）');

  w.queue('planner', '我想想……', '还是没想好。');
  await assert.rejects(w.patrol(), (e) => e.streak === 2 && /回复不是约定的 JSON/.test(e.message));
  assert.ok(!w.board.list().some((j) => j.id === card.id), '下一次开跑撤掉上一张失败牌');
  assert.ok(w.seen.some((j) => /第 2 次 · 上次回复格式不对，重问/.test(j.stage)), '格式重问写在阶段上');
  card = plain(w.board.list()).find((j) => j.state === 'failed');
  assert.match(card.result, /^回复不是约定的 JSON：.*（已连续失败 2 次，满 3 次自动暂停）$/);

  w.queue('planner', () => { throw new Error('401 Unauthorized: invalid api key'); });
  await assert.rejects(w.patrol(), (e) => e.streak === 3);
  card = plain(w.board.list()).find((j) => j.state === 'failed');
  assert.equal(card.result, '已连续失败 3 次，后台自动暂停：401 Unauthorized: invalid api key');

  w.hookPauses['kuromaku-game/patrol'] = true;
  state = plain(w.api.work());
  assert.equal(state.state, 'paused');
  assert.equal(state.retry, true);
  assert.match(state.reason, /401 Unauthorized/);
  assert.equal(w.board.act(card.id, 'retry'), true, '失败牌上的「重试」点得动');
  assert.deepEqual(plain(w.controlCalls.slice(-2)), [['resume', 'patrol'], ['arm', 'patrol', 0]]);
  assert.ok(!w.board.list().some((j) => j.id === card.id), '重试时撤掉失败牌');
  delete w.hookPauses['kuromaku-game/patrol'];
  state = plain(w.api.work());
  assert.equal(state.state, 'idle');
  assert.equal(state.streak, 0);
  assert.equal(state.retry, false);
});

test('可见性：牌子上的「停止」只停这一次、不算失败；门控的牌子在面具期也是中性的，失败写明原因且正文照常', async () => {
  const w = world({ replies: { planner: [(_input, req) => new Promise((_yes, no) => {
    req.signal.addEventListener('abort', () => no(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })));
    setTimeout(() => w.board.cancel(w.board.list()[0].id), 0);
  })] } });
  await w.api.ensure();
  assert.deepEqual(plain(await w.patrol()), { did: [], stopped: true });
  const stopped = plain(w.board.list())[0];
  assert.equal(stopped.state, 'cancelled');
  assert.equal(stopped.result, '已停止');
  assert.equal(plain(w.api.work()).streak, 0, '用户停的不算连续失败');

  w.queue('planner', planner());
  await w.patrol();
  w.queue('instant_gate', () => { throw new Error('502 Bad Gateway'); });
  await w.send('夜梦，你就是幕后黑手吧，别再装了。');
  assert.equal(w.api.phase('normal'), 'masked', '门控失败就放行，不改阶段');
  const gate = plain(w.board.list()).find((j) => j.kind === 'gate');
  assert.equal(gate.title, '书页茶席 · 稍候片刻');
  assert.equal(gate.state, 'failed');
  assert.equal(gate.result, '502 Bad Gateway；正文照常生成');
  assert.equal(gate.keep, false, '门控失败的牌子照常自动撤');
  w.queue('instant_gate', { intent: 'unmask', confidence: 'high' });
  await w.send('夜梦，别装了，你就是始作俑者。');
  const read = plain(w.board.list()).find((j) => j.kind === 'gate' && j.state === 'done');
  assert.match(read.result, /^已读完这一轮发言（用时 \d+ 秒）$/);
  assert.equal(w.api.phase('normal'), 'unmasked');
  for (const j of w.seen.filter((x) => x.kind === 'gate')) for (const text of [j.title, j.stage, j.result]) assert.ok(!SPOILER.test(text), text);
});
