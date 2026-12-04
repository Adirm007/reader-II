// 新单人格黑幕（agent/kuromaku.js + kuromaku-copy.js）：文案层、纯 op、剧本交付质检，以及在假酒馆里跑的完整引擎
// （整卷剧本编局是多轮 agent、巡检对照剧本推进幕号、S1 补丁与 S2 重写、摘面具与一局 = 一卷、结卷、剧本版本存储与回滚、旧档升级、
//   新角色建档、MESSAGE_SENT 门控、宣言三态、助手钩子与工具、导演挂起、后台活看得见）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { kuromakuModule } from '../build.mjs';

const read = (file) => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const plain = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const FILES = ['src/reader-env.js', 'src/agent/kernel.js', 'src/agent/turns.js', 'src/agent/protocol.js', 'src/agent/agent-loop.js', 'src/agent/director-core.js', 'src/agent/director-wb.js', 'src/agent/director.js', 'src/agent/jobs.js', 'src/agent/skill-expr.js', 'src/agent/skill-schema.js', 'src/agent/skill-copy.js', 'reader-kuromaku-text', 'src/kuromaku-copy.js', 'src/agent/kuromaku.js', 'src/agent/ui-spoiler.js'];

function load() {
  const ctx = vm.createContext({ console, setTimeout, clearTimeout, AbortController });
  for (const file of FILES) vm.runInContext(file === 'reader-kuromaku-text' ? kuromakuModule() : read(file), ctx, { filename: file });
  return { ctx, M: ctx.__ReaderIIModules };
}
const { M: SHARED } = load();
const copy = SHARED.kuromakuCopy, core = SHARED.kuromakuCore;
const call = (name, args) => SHARED.agentProtocol.callBlock(name, args);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const MASKED_BRIEF = '【世界暗流与局势简报】\n【当前承接与现场余温】港口的雾比往常更早地漫上石阶，鱼市的叫卖声里夹着一种说不清的迟疑，像是每个人都在等一声迟迟不来的钟响。\n【在场活人状态与独立羁绊】艾琳嘴硬心软地替老莫留了热汤，两人暗中瞒着彼此守着旧灯塔的债务。\n【本轮暗线推进与客观时钟】灯塔看守连续三夜没有点灯，他把一封没有署名的信塞进了渡口的木箱。\n【情绪温差与戏剧重锤】艾琳正准备在今夜出海寻人，渡口风浪与暗礁逼近，将去留的抉择权留给林。\n【本轮硬红线与纠偏】艾琳已经确认的事实不可改写。';
const BOARD_BRIEF = '【黑幕棋盘简报】\n【棋盘明面（公开信息，可以自然出现在正文、来信与茶席中）】当前胜点 0 / 50。\n【棋盘暗流（只供后台驱动，角色不得提前自爆未揭晓的诡计）】钟楼的齿轮被换成了更脆的铜。';
const GAME = { title: '钟楼的第十三响', kuromakuWinCondition: '第三夜钟声响起前莫师傅坠楼', playerWinCondition: '第三夜之前阻止钟楼崩塌', deadlineOrClock: '第三夜钟声', publicTaunt: '钟摆已经在你的头顶数到第十二下了。' };

/* ---------- 剧本样例：板块 A–E、分幕（每幕八项里程序要查的三项）、索引、首轮简报、自检 ---------- */
function script({ acts = 2, thin = false, noPrediction = false, tag = '' } = {}) {
  const lines = ['### 板块 A：勘察与卷核', '- **原件与土壤**：鱼市停摆的钟声，艾琳柜台下的旧债条。' + tag, '- **林的定位**：普通的修钟匠，遇事先查清楚再动手。',
    '- **卷核**：雾港潮湿的温情，一场慢慢合拢的潮水。', '- **悲剧卷末**：第三夜钟声响起时，艾琳为了替林瞒下旧债沉入港口。',
    '### 板块 B：核心人物与独立关系网', '- [世界书] 艾琳：酒馆老板娘，记账刻板却总替熟客留热汤。', '- [新增] 莫师傅：钟楼的老匠人；既有人物里没有守钟的人。',
    '### 板块 C：后台实情与黑匣子', '- **多层黑匣子**：灯油里掺了海水；旧债条是莫师傅的徒弟写的。', '- **客观时钟**：第一夜灯塔熄火；第三夜钟楼倾塌。',
    '### 板块 D：分幕推演'];
  for (let n = 1; n <= acts; n += 1) {
    lines.push('#### Phase ' + n + '：第' + n + '幕', '1. **时间与承接**：紧接上一幕的雨夜。', '2. **场面与暗压**：鱼市照常开张，灯塔的灯发绿。');
    if (!thin) {
      if (!noPrediction) lines.push('5. **行动预判**：林会先去查灯塔（后手：看守已被换）；或去钟楼（后手：楼梯被锁）。');
      lines.push('6. **本幕落点**：林拿到旧债条。', '7. **被挡下时的退路**：债条被雨水泡烂，转向莫师傅。');
    }
  }
  lines.push('### 板块 E：卷末与结卷', '- **卷末形态**：艾琳沉港；或莫师傅替罪。', '- **结卷判定**：任一卷末形态成为既成事实；或林封死最后一幕的退路。', '- **跨卷种子**：一只停在六点的怀表。');
  return lines.join('\n');
}
const CAST = [
  { name: '艾琳', source: 'worldbook', role: '酒馆老板娘', desireAndWeakness: '守住小酒馆', independentLink: '与莫师傅共同瞒着旧债', tragedyUse: '先养温度再碾碎', template: null },
  { name: '莫师傅', source: 'new', role: '钟楼的老匠人，耳背', desireAndWeakness: '替死去的徒弟瞒下亏空', independentLink: '欠艾琳一顿热汤', tragedyUse: '被锻成刺向林的刀', template: { book: '设定集', entry: '艾琳' } }
];
function index({ acts = 2, cast = CAST, publicGame = null, title = '雾港残钟' } = {}) {
  return JSON.stringify({ title, acts: Array.from({ length: acts }, (_, i) => ({ n: i + 1, title: '第' + (i + 1) + '幕', landing: '林拿到旧债条' })), cast,
    targetCherished: '艾琳', loveShieldNote: '', erosions: [{ id: 'e1', target: '灯塔', baseline: '照常点灯', distortion: '灯油里掺了海水', stage: 'latent', observableSigns: '灯光发绿' }],
    objectiveClock: ['第一夜灯塔熄火', '第三夜钟楼倾塌'], endings: ['艾琳沉港', '莫师傅替罪'], prunedFacts: [], publicGame });
}
function files(extra = {}) {
  return { 'script.md': script(extra.script), 'index.json': index(extra.index), 'first_brief.md': extra.brief || MASKED_BRIEF, 'self_check.md': extra.self || '1. 精彩：通过\n2. 痛感：通过', ...(extra.more || {}) };
}
/* 编局 agent 的两轮回复：第一轮把各槽位写进草稿工作台（文本协议，同一轮并列多个工具块），第二轮一句交付确认。 */
function planned(extra = {}) {
  const f = files(extra);
  return [Object.keys(f).map((file) => call('draft_write', { file, content: f[file] })).join('\n'), '交付。'];
}
const patrol = (extra = {}) => ({ summary: '一轮', newConfirmedFacts: [], factGapsNoted: [], cherishedUpdates: [], madnessUpdates: [],
  transitions: { unmaskTriggered: false, triggerSubmitted: false, triggerDefeated: false, triggerRestart: false, reason: '' }, declarationUpdates: [],
  act: { progress: 'ongoing', matchedPrediction: 0 }, volumeEnd: { result: 'none', recordNote: '' },
  strategyEval: { level: 'S0', patch: '', rewriteReason: '' }, submittedMood: '', turnBrief: MASKED_BRIEF, ...extra });

const REFERENCE = '姓名: 艾琳\n身份: 雾港酒馆的老板娘\n头像: https://img.example.com/ailin.png\n<img src="https://cdn.example.com/a.png">\n<audio src="//cdn.example.com/theme.mp3"><source src="https://x.example.com/b.ogg"></audio>\n'
  + '<style>.card{background:url(https://cdn.example.com/bg.jpg)} @import url("https://fonts.example.com/f.css");</style>\n[[立绘:艾琳]]\n'
  + '好感表现:\n<% if ((getvar("stat_data.艾琳.好感") || 0) > 60) { %>\n  会把最后一碗热汤留给对方。\n<% } else { %>\n  公事公办地记账。\n<% } %>\n';
const LIBRARY = { templates: [{ id: 'mine', name: '我的模板', templateText: '名字: ${名字}\n来历: ${来历}', generationInstruction: '照着我的模板写', entryNameRule: '用名字', output: { targetWorldbook: '我的人物志', strategyType: 'selective', keywordMode: 'smart', order: 77 } }] };
const ENTRY_REPLY = (name, extra = '') => '<reader_entry_name>' + name + '</reader_entry_name>\n<reader_content>\n姓名: ' + name + '\n身份: 钟楼的老匠人，守了四十年的钟，耳背，说话嗓门大。' + extra
  + '\n好感表现:\n<% if ((getvar("stat_data.' + name + '.好感") || 0) > 60) { %>\n  把怀表递给对方。\n<% } else { %>\n  只顾着擦齿轮。\n<% } %>\n</reader_content>\n<reader_primary_keywords>\n' + name + '\n老莫\n</reader_primary_keywords>\n<reader_secondary_keywords></reader_secondary_keywords>';

/* 假酒馆：一张卡、一个聊天、内存里的工作区；模型回复按生成 id（planner / patrol / declaration_judge / instant_gate / entry）排队给。 */
function world({ chat = [{ is_user: false, mes: '开场白：欢迎来到雾港。', name: '角色' }], vars = { dream_persona: 'kuromaku' }, replies = {}, director, skillSettings = {}, store: preset, chatId = 'chat-1', wbPolicy = 'preview', files: privateFiles, permissions = null } = {}) {
  const { ctx, M } = load();
  const handlers = {}, store = new Map(Object.entries(preset || {})), calls = [], queues = {};
  let registeredPkg = null;
  /* 「新增核心角色自动写入世界书」的产品默认是开；大多数用例测的是别的，建档在后台自己跑会多出模型请求与任务牌，所以假酒馆默认关着，要测的用例自己打开。 */
  const runtimeCfg = { autoCast: false, ...skillSettings }, hookPauses = {}, controlCalls = [];
  /* 真的任务看板：牌子的开、改、收与「留着不撤」都按 jobs.js 走；seen 记下每一次变化（看流式进度写没写进阶段）。 */
  const board = M.createJobBoard(), seen = [];
  board.onChange((job, why) => seen.push({ ...job, why }));
  for (const [name, list] of Object.entries(replies)) queues[name] = [].concat(list);
  const worldbooks = { 设定集: [{ uid: 1, name: '艾琳', enabled: true, content: REFERENCE, strategy: { type: 'selective', keys: ['艾琳', '老板娘'], scan_depth: 3 },
    position: { type: 'at_depth', role: 'system', depth: 2, order: 321 }, probability: 80, recursion: { prevent_incoming: false, prevent_outgoing: true, delay_until: null } }] };
  const tavern = { getCurrentChatId: () => chatId, characterId: 0, characters: [{ avatar: 'card.png', name: '角色', description: '雾港的故事' }], name1: '林', name2: '角色',
    chat, mainApi: 'openai', onlineStatus: 'Valid', extensionSettings: {}, saveSettingsDebounced() {} };
  const kit = { context: () => tavern, rawChat: () => chat, cleanText: (t) => String(t == null ? '' : t), readChatValue: (k) => vars[k], writeChatValue: (k, v) => { vars[k] = v; return true; },
    names: () => ({ user: '林', char: '角色', chat: chatId }), localRead: (k, f) => (k === 'reader_ii_template_library_v1' ? LIBRARY : f), localWrite() {}, on: () => null, chatKey: () => chatId,
    prepareWorldbooks: async () => {}, worldbookScopes: () => ({ chat: null, character_primary: '设定集', character_additional: [], global: [], all: Object.keys(worldbooks) }),
    worldbookNames: () => Object.keys(worldbooks), readWorldbook: async (name) => plain(worldbooks[name] || null), isWorldbookActive: () => true };
  const llm = {
    async chatTask(req) {
      const name = String(req.generationId).replace('reader-kuromaku-', '');
      let input = null;
      try { input = JSON.parse(req.messages[1].content); } catch { input = null; }
      calls.push({ name, kind: req.kind, maxTokens: req.maxTokens, timeoutMs: req.timeoutMs, input, system: String(req.messages[0].content), user: String(req.messages[1] && req.messages[1].content || ''), messages: plain(req.messages) });
      const next = (queues[name] || []).shift();
      if (next === undefined) throw new Error('没有准备 ' + name + ' 的回复');
      const value = typeof next === 'function' ? await next(input, req) : next;
      if (value instanceof Error) throw value;
      return typeof value === 'string' ? value : JSON.stringify(value);
    },
    resolveTaskModel: async () => ({ contextWindow: 200000 }),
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
  const vfs = { readText: async (p) => (store.has(p) ? store.get(p) : null), write: async (p, t) => { store.set(p, String(t)); }, remove: async (p) => { store.delete(p); } };
  const dir = director === undefined ? { getSettings: () => ({ wbPolicy, wbTemplateId: '' }) } : director;
  const deps = { vfs, files: privateFiles || null, registry, runtime, jobs: board, permissions,
    core: () => ({ isEnabled: () => true, isCoexisting: () => false }), director: () => dir || null,
    onHost: (name, fn) => { (handlers[name] ||= []).push(fn); return { stop() {} }; } };
  const api = M.createKuromaku({ host: ctx, console: { warn() {}, info() {}, log() {}, error() {} } }, kit, llm, deps);
  const w = {
    M, ctx, api, vars, chat, calls, store, registry, board, seen, hookPauses, controlCalls, worldbooks, tavern, pkg: () => registeredPkg,
    setSkillSettings: (patch) => Object.assign(runtimeCfg, patch),
    queue: (name, ...items) => { (queues[name] ||= []).push(...items); },
    left: (name) => (queues[name] || []).length,
    emit: async (name, ...args) => { for (const fn of handlers[name] || []) await fn(...args); },
    send: async function (text) { chat.push({ is_user: true, mes: text, name: '林' }); await this.emit('MESSAGE_SENT', chat.length - 1); },
    reply: (text) => { chat.push({ is_user: false, mes: text, name: '角色' }); },
    patrol: () => api._debug.patrol({}, { signal: new AbortController().signal, check() {} }),
    planning: () => api._debug.planning(),
    state: (type) => plain(api._debug.effective(type || 'normal')),
    dir: () => 'ws:/skills-data/kuromaku-game/chats/' + M.directorCore.hashId(M.agentKernel.chatOwner(tavern).key),
    of: (name) => calls.filter((c) => c.name === name)
  };
  return w;
}
/* 首次激活到第一版剧本落地：巡检开场白那一楼（暂无剧本）与首编并行。 */
async function started(options = {}) {
  const w = world({ ...options, replies: { patrol: [patrol()], planner: planned(options.plan), ...(options.replies || {}) } });
  await w.api.ensure();
  await w.patrol();
  await w.planning();
  return w;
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

test('文案：助手四张人设卡、公开棋盘块（面具期为空）、面具期防泄露按句剥离；编局与巡检提示词换成整卷剧本那一版', () => {
  assert.equal(copy.assistant('masked').name, '温柔的少女');
  assert.ok(copy.assistant('masked').card.startsWith('性格：温和、体贴得体'));
  assert.equal(copy.assistant('unmasked').name, '黑幕');
  assert.equal(copy.board({ phase: 'masked' }), '');
  const board = copy.board({ phase: 'unmasked', score: -2, stats: { totalGames: 1, playerWins: 0, kuromakuWins: 1 }, activeGame: GAME, pendingQuote: null,
    declarations: [{ exactText: '这杯茶未被做手脚', cost: 1, status: 'active', scopeSummary: '一杯茶' }], history: [{ title: '旧账', outcome: 'kuromaku_win', note: '晚了一步' }] });
  for (const token of ['[当前棋盘公开状态（仅公开面）]', '当前阶段：对弈进行中', '当前胜点：-2 / 50', '《钟楼的第十三响》', '待确认的宣言报价：无', '「这杯茶未被做手脚」（已付 1 胜点', '《旧账》黑幕胜（晚了一步）']) assert.ok(board.includes(token), token);
  const dirty = MASKED_BRIEF.replace('木箱。', '木箱。这一切都是黑幕的安排。');
  const g = copy.guard(dirty);
  assert.ok(g.ok && !g.text.includes('黑幕') && g.text.includes('木箱。') && plain(g.hit).includes('黑幕'));
  assert.equal(copy.guard('【棋盘明面】胜点 3。').ok, false, '剥完不成文就不用');
  const allPrompts = Object.values(copy.prompts()).join('\n');
  assert.ok(!/literaryMotif|fairClue|俄耳甫斯|忒修斯|麦克白|威尼斯商人|可察觉的线索|无故削弱封印|刚好强半阶/.test(allPrompts));
  const planner = copy.prompts().planner, patrolText = copy.prompts().patrol;
  for (const token of ['痛从精彩里来', '全力将杀', '板块 D：分幕推演', '行动预判', '本幕落点', '退路', '结卷判定', '本局公开面', '交付前自检']) assert.ok(planner.includes(token), token);
  for (const token of ['对照剧本', 'act.progress', 'volumeEnd', 'rewriteReason', '每轮都要写，S2 也不例外']) assert.ok(patrolText.includes(token), token);
  assert.ok(!/gameResolution|needReplan|hiddenScheme/.test(patrolText), '旧字段不再出现');
});

/* ---------- 纯 op ---------- */

test('规则：识破不加胜点、要编局；摘面具后结卷就是分胜负（固定 ±1，可为负）；面具期结卷只留档；屈服清零；50 点硬校验；重启写新的一卷', () => {
  let s = core.initialState();
  s.needPlanner = false;
  s.script = { version: 3, title: '雾港残钟', acts: [{ n: 1, title: '甲', landing: '甲' }, { n: 2, title: '乙', landing: '乙' }], seeds: '怀表', cursor: 2 };
  /* 面具期结卷：只留档，不动胜点；卷号 +1，编下一卷。 */
  s = core.applyOp(s, { kind: 'patrol', floor: 3, scriptVersion: 3, result: core.normalizePatrol(patrol({ volumeEnd: { result: 'tragedy_landed', recordNote: '钟声响了' } })) });
  assert.deepEqual([s.score, s.stats.totalGames, s.volumeNo, s.script, s.needPlanner, s.planReason], [0, 0, 2, null, true, 'next']);
  assert.deepEqual(plain(s.volumes), [{ no: 1, title: '雾港残钟', result: 'tragedy_landed', note: '钟声响了', seeds: '怀表', endedAtFloor: 3 }]);
  assert.equal(core.plannerTask(s), 'next');
  s = core.applyOp(s, { kind: 'unmask' });
  assert.equal(s.phase, 'unmasked'); assert.equal(s.score, 0); assert.equal(s.justUnmasked, true); assert.equal(s.needPlanner, true); assert.equal(s.planReason, 'unmask');
  assert.equal(core.plannerTask(s), 'unmask', '没有进行中的局：编局要写出本局公开面');
  s.activeGame = { id: 'g_1', ...GAME }; s.needPlanner = false; s.script = { version: 4, title: '第二卷', acts: [{ n: 1, title: '甲', landing: '甲' }], cursor: 1 };
  s = core.applyOp(s, { kind: 'patrol', floor: 5, scriptVersion: 4, result: core.normalizePatrol(patrol({ turnBrief: BOARD_BRIEF, volumeEnd: { result: 'tragedy_landed', recordNote: '晚了一步' } })) });
  assert.equal(s.score, -1, '黑幕得手：胜点 -1'); assert.equal(s.history.length, 1); assert.equal(s.history[0].outcome, 'kuromaku_win'); assert.equal(s.activeGame, null);
  assert.equal(s.stats.kuromakuWins, 1); assert.equal(s.justUnmasked, false); assert.equal(core.plannerTask(s), 'next');
  assert.equal(s.turnBrief, BOARD_BRIEF, '结卷那一轮的简报照用，接住局面');
  s.score = 49; s = core.applyOp(s, { kind: 'victory' });
  assert.equal(s.phase, 'unmasked', '49 点不能投降');
  s.score = 50; s = core.applyOp(s, { kind: 'victory' });
  assert.equal(s.phase, 'defeated'); assert.equal(s.curtain, 'pending');
  s = core.applyOp(s, { kind: 'patrol', floor: 7, result: core.normalizePatrol(patrol({ turnBrief: '【终局落幕简报】王棋倒下。' })) });
  assert.equal(s.turnBrief, '【终局落幕简报】王棋倒下。'); assert.equal(s.curtain, 'shown');
  s = core.applyOp(s, { kind: 'patrol', floor: 9, result: core.normalizePatrol(patrol({ turnBrief: '不该再有' })) });
  assert.equal(s.turnBrief, ''); assert.equal(s.justDefeated, false);
  s.script = { version: 5, title: '没演完的一卷', acts: [{ n: 1, title: '甲', landing: '甲' }], cursor: 1 };
  const volumesBefore = s.volumes.length, no = s.volumeNo;
  s = core.applyOp(s, { kind: 'restart', floor: 11 });
  assert.equal(s.phase, 'unmasked'); assert.equal(s.score, 0); assert.equal(s.needPlanner, true); assert.equal(core.plannerTask(s), 'restart');
  assert.deepEqual([s.volumes.length - volumesBefore, s.volumes.at(-1).result, s.volumeNo, s.script], [1, 'interrupted', no + 1, null], '没演完的那一卷留档为中断');
  s.score = 7; s = core.applyOp(s, { kind: 'submit' });
  assert.equal(s.phase, 'submitted'); assert.equal(s.score, 0);
  /* 玩家脱身：+1。 */
  let p = Object.assign(core.initialState(), { phase: 'unmasked', needPlanner: false, activeGame: { id: 'g_2', ...GAME }, script: { version: 6, title: '甲', acts: [{ n: 1, title: '甲', landing: '甲' }] } });
  p = core.applyOp(p, { kind: 'patrol', floor: 2, scriptVersion: 6, result: core.normalizePatrol(patrol({ volumeEnd: { result: 'player_escaped', recordNote: '他赶在钟声前' } })) });
  assert.deepEqual([p.score, p.history[0].outcome, p.stats.playerWins], [1, 'player_win', 1]);
});

test('规则：巡检对照剧本推进幕号——落点成真进下一幕；S1 记本幕补丁；被挡下记退路，退路再被挡（或 broken / S2）就要重写；版本对不上的巡检不动幕号', () => {
  const acts = [1, 2, 3].map((n) => ({ n, title: '幕' + n, landing: '落点' + n }));
  let s = Object.assign(core.initialState(), { needPlanner: false, script: { version: 2, title: '雾港残钟', acts, cursor: 1 } });
  const step = (result, version = 2) => { s = core.applyOp(s, { kind: 'patrol', floor: 9, scriptVersion: version, result: core.normalizePatrol(patrol(result)) }); };
  step({ act: { progress: 'landed', matchedPrediction: 1 } });
  assert.equal(s.script.cursor, 2);
  step({ strategyEval: { level: 'S1', patch: '看守其实是莫师傅的徒弟', rewriteReason: '' } });
  assert.deepEqual(plain(s.script.patches), [{ act: 2, text: '看守其实是莫师傅的徒弟', floor: 9 }]);
  step({ act: { progress: 'blocked', matchedPrediction: 2 }, strategyEval: { level: 'S1', patch: '', rewriteReason: '' } });
  assert.deepEqual(plain(s.script.usedFallbacks), [2]); assert.equal(s.needPlanner, false, '退路还在：不重写');
  step({ act: { progress: 'landed', matchedPrediction: 0 } }, 1);
  assert.equal(s.script.cursor, 2, '对着旧版剧本判的进度不认');
  step({ act: { progress: 'blocked', matchedPrediction: 0 } });
  assert.deepEqual([s.needPlanner, s.planReason, s.replanReason], [true, 'rewrite', '第 2 幕的退路也被挡下了']);
  assert.equal(core.plannerTask(s), 'rewrite');
  /* 已经排着摘面具：重写不盖过它。 */
  let u = Object.assign(core.initialState(), { phase: 'unmasked', needPlanner: true, planReason: 'unmask', script: { version: 2, title: '甲', acts, cursor: 1 } });
  u = core.applyOp(u, { kind: 'patrol', floor: 4, scriptVersion: 2, result: core.normalizePatrol(patrol({ turnBrief: BOARD_BRIEF, strategyEval: { level: 'S2', patch: '', rewriteReason: '他烧了账本' } })) });
  assert.deepEqual([u.planReason, u.replanReason, u.turnBrief], ['unmask', '他烧了账本', BOARD_BRIEF]);
  /* 编局交付：局面（阶段、卷号）对不上就不认。 */
  const op = { kind: 'planner', v: 2, reason: 'rewrite', phase: 'masked', volumeNo: 1, version: 3, index: core.normalizeScriptIndex(JSON.parse(index())), brief: MASKED_BRIEF, floor: 9, strategySummary: '卷核', seeds: '怀表' };
  assert.equal(core.applyOp(u, op).script.version, 2, '摘面具之后，面具期写的剧本不认');
  const fresh = core.applyOp(s, op);
  assert.deepEqual([fresh.script.version, fresh.script.cursor, fresh.script.patches.length, fresh.needPlanner, fresh.castAndBonds[1].source], [3, 1, 0, false, 'new']);
  assert.equal(fresh.activeGame, null);
});

test('规则：旧档里的旧格式 op 照当时的规则重放；旧状态升级为第 2 版（没有剧本就补编），activeGame 只留公开字段', () => {
  const old = { version: 1, phase: 'unmasked', score: 2, needPlanner: false, planReason: '', activeGame: { id: 'g_3', ...GAME, hiddenScheme: { beats: [{ beat: 1, name: '换齿' }] } },
    longTermArc: { title: '旧计划', strategySummary: '蓄势后收紧绞索' }, castAndBonds: [{ name: '艾琳' }] };
  const s = core.normalizeState(old);
  assert.deepEqual([s.version, s.script, s.volumeNo, plain(s.volumes)], [2, null, 1, []]);
  assert.equal('hiddenScheme' in s.activeGame, false);
  assert.equal(core.plannerTask(s), 'upgrade', '局还在、只是没剧本：后台补编');
  const legacy = { summary: '旧的一轮', newConfirmedFacts: ['旧事实'], factGapsNoted: [], cherishedUpdates: [], madnessUpdates: [],
    transitions: { unmaskTriggered: false, triggerSubmitted: false, triggerDefeated: false, triggerRestart: false, reason: '' },
    outcome: 'player_win', recordNote: '赢了', declarationUpdates: [], level: 'S0', needReplan: false, replanReason: '', submittedMood: '', turnBrief: BOARD_BRIEF };
  const after = core.applyOp(old, { kind: 'patrol', floor: 4, result: legacy });
  assert.deepEqual([after.score, after.history[0].outcome, after.factsLedger[0], after.needPlanner], [3, 'player_win', '旧事实', true]);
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

test('账本存量与宣言时效：珍视之物不设上限、缝隙与事实同为 30 条；宣言只在当局有效，一局结束就失效，局与局之间立下的归下一局', () => {
  /* 账本：一轮报上来 40 条事实、40 条缝隙、40 件珍视之物。事实留 30 条（多的归档），缝隙留最近 30 条，珍视之物全留。 */
  const many = (tag) => Array.from({ length: 40 }, (_, i) => tag + i);
  const ledger = core.applyOp(Object.assign(core.initialState(), { needPlanner: false }), { kind: 'patrol', floor: 2, result: core.normalizePatrol(patrol({
    newConfirmedFacts: many('事实'), factGapsNoted: many('缝隙'), cherishedUpdates: many('珍视').map((name) => ({ name, kind: 'item', status: 'intact' })) })) });
  assert.deepEqual([ledger.factsLedger.length, ledger.factsArchive.length, ledger.factGaps.length, ledger.cherishedThings.length], [30, 10, 30, 40]);
  assert.deepEqual([ledger.factGaps[0], ledger.factGaps.at(-1), ledger.cherishedThings[0].name], ['缝隙10', '缝隙39', '珍视0']);

  /* 宣言：本局立下的两条，一条在局内履约；结卷分出胜负后，还生效的那条失效，已履约的照旧。 */
  let s = Object.assign(core.initialState(), { phase: 'unmasked', score: 5, needPlanner: false, activeGame: { id: 'g_1', ...GAME } });
  s.script = { version: 2, title: '第一局', acts: [{ n: 1, title: '甲', landing: '甲' }], cursor: 1 };
  const vow = (text, floor) => ({ kind: 'declare', floor, judge: core.settleJudge({ decision: 'approved', cost: 1, exactText: text, scopeSummary: '一杯茶', loopholeNotes: '茶杯之外', kuromakuReply: '落字为凭。' }, s.score, {}) });
  s = core.applyOp(s, vow('这杯茶未被做手脚', 4));
  s = core.applyOp(s, vow('钟楼的钥匙在我手里', 4));
  s = core.applyOp(s, { kind: 'patrol', floor: 5, scriptVersion: 2, result: core.normalizePatrol(patrol({ turnBrief: BOARD_BRIEF, declarationUpdates: [{ id: 'd2', status: 'fulfilled' }] })) });
  assert.deepEqual(plain(s.declarations.map((d) => [d.id, d.status])), [['d1', 'active'], ['d2', 'fulfilled']]);
  s = core.applyOp(s, { kind: 'patrol', floor: 7, scriptVersion: 2, result: core.normalizePatrol(patrol({ turnBrief: BOARD_BRIEF, volumeEnd: { result: 'player_escaped', recordNote: '赶在钟声前' } })) });
  assert.equal(s.activeGame, null);
  assert.deepEqual(plain(s.declarations.map((d) => [d.id, d.status])), [['d1', 'expired'], ['d2', 'fulfilled']], '结卷：本局的宣言失效');
  /* 下一局还在编时立下的宣言归下一局：开局后照常生效，那一局结束（这里是屈服）才失效。 */
  s = core.applyOp(s, vow('渡船今晚照常开', 8));
  assert.equal(s.declarations[2].status, 'active');
  s.activeGame = { id: 'g_2', ...GAME };
  s.script = { version: 3, title: '第二局', acts: [{ n: 1, title: '甲', landing: '甲' }], cursor: 1 };
  s = core.applyOp(s, { kind: 'patrol', floor: 9, scriptVersion: 3, result: core.normalizePatrol(patrol({ turnBrief: BOARD_BRIEF })) });
  assert.equal(s.declarations[2].status, 'active', '下一局里照常生效');
  s = core.applyOp(s, { kind: 'submit' });
  assert.deepEqual([s.phase, plain(s.declarations.map((d) => d.status))], ['submitted', ['expired', 'fulfilled', 'expired']], '屈服也是一局结束');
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

/* ---------- 剧本交付质检 ---------- */

test('质检：好剧本过关；写得太薄、缺预判、冒称世界书人物、面具期简报泄露或缺栏、该开新局没写公开面都打回；自检里有没修正的项是软失败', () => {
  const lore = '艾琳\n艾琳 老板娘\n' + REFERENCE;
  const ok = core.inspectDelivery(files(), { phase: 'masked', lore });
  assert.equal(ok.ok, true, JSON.stringify(ok.issues));
  assert.equal(ok.delivery.index.acts.length, 2);
  assert.ok(ok.delivery.strategySummary.includes('卷核') && ok.delivery.strategySummary.includes('悲剧卷末') && !ok.delivery.strategySummary.includes('原件与土壤'));
  assert.ok(ok.delivery.seeds.includes('怀表'));
  const issues = (extra, ctx = { phase: 'masked', lore }) => core.inspectDelivery(files(extra), ctx).issues.join('\n');
  assert.match(issues({ script: { thin: true } }), /Phase 1 缺少小标题：行动预判、本幕落点、退路/);
  assert.match(issues({ script: { noPrediction: true } }), /Phase 2 缺少小标题：行动预判。/);
  assert.match(core.inspectDelivery({ ...files(), 'script.md': script().replace('#### Phase 2', '#### Phase 3') }, { phase: 'masked', lore }).issues.join(), /从 1 起连续：现在是 1、3/);
  assert.match(core.inspectDelivery({ ...files(), 'script.md': script().replace(/### 板块 C[\s\S]*?### 板块 D/, '### 板块 D') }, { phase: 'masked', lore }).issues.join(), /缺少板块 C/);
  assert.match(core.inspectDelivery({ ...files(), 'script.md': script().replace('悲剧卷末', '结局') }, { phase: 'masked', lore }).issues.join(), /板块 A 里没有「悲剧卷末」/);
  assert.match(issues({ index: { acts: 3 } }), /acts 有 3 项，script\.md 有 2 幕/);
  assert.match(issues({ index: { cast: [] } }), /cast 是空的/);
  assert.match(issues({ index: { cast: [{ ...CAST[0], name: '白夫人' }] } }), /「白夫人」标了 worldbook，但当前生效的世界书里找不到/);
  assert.equal(core.inspectDelivery(files({ index: { cast: [{ ...CAST[0], name: '白夫人' }] } }), { phase: 'masked', lore: null }).ok, true, '读不到世界书就不查冒称');
  assert.match(issues({ brief: MASKED_BRIEF + '\n这一切都是黑幕的安排。' }), /面具期不能出现的词：黑幕/);
  assert.match(issues({ brief: MASKED_BRIEF.replace('【情绪温差与戏剧重锤】', '') }), /缺少这几栏：【情绪温差与戏剧重锤】/);
  assert.equal(core.inspectDelivery(files({ brief: BOARD_BRIEF, index: { publicGame: GAME } }), { phase: 'unmasked', needsPublic: true, lore }).ok, true);
  assert.match(core.inspectDelivery(files({ brief: BOARD_BRIEF }), { phase: 'unmasked', needsPublic: true, lore }).issues.join(), /publicGame 要写齐/);
  assert.match(core.inspectDelivery({ ...files(), 'index.json': '{"title":' }, { phase: 'masked', lore }).issues.join(), /index\.json 不是合法的 JSON/);
  const soft = core.inspectDelivery(files({ self: '1. 精彩：未通过，第二幕还是两三行概括' }), { phase: 'masked', lore });
  assert.deepEqual([soft.ok, soft.hard.length, soft.soft.length], [false, 0, 1]);
  /* draft_check 的报告：通过 / 未通过的清单 + 各槽位字数。 */
  assert.match(core.qaReport(ok, files()), /^格式与完整性检查：通过。\n各槽位字数：script\.md [\d,]+ 字/);
  assert.match(core.qaReport(soft, files()), /^格式与完整性检查：未通过\n1\. self_check\.md 里还有没修正的项/);
  /* 运行说明：任务、阶段、实名、槽位；重写与摘面具多一个 rewrite_note.md。 */
  const notes = core.runtimeNotes('init', 'masked', '林', false);
  assert.ok(notes.startsWith('## 运行说明') && notes.includes('- 本次任务：首编。当前阶段：masked。') && notes.includes('主角实名「林」') && !notes.includes('rewrite_note.md'));
  const rw = core.runtimeNotes('rewrite', 'unmasked', '林', true);
  assert.ok(rw.includes('本次任务：重写。当前阶段：unmasked。') && rw.includes('重写和摘面具时，还有当前剧本。') && rw.includes('  - rewrite_note.md：重写说明。只在重写和摘面具时用。') && rw.endsWith('rewrite_note.md：一句话，说明为什么改、改了哪几幕。'));
});

/* ---------- 引擎 ---------- */

test('首编：巡检与编局并行；编局是多轮 agent（工作台、draft_check、质检），交付后剧本存成 v1，快照只记版本与索引；吞噬的导演大纲按预算给全', async () => {
  const outline = '导演大纲：灯塔与钟楼。' + '雨落在钟楼的铜顶上。'.repeat(1300);
  const w = world({ director: { absorbOutline: async () => ({ volumeId: 'v1', title: '雾港卷', version: 2, outline }), getSettings: () => ({ wbPolicy: 'none' }) },
    replies: { patrol: [patrol()], planner: [planned()[0], call('draft_check', {}), '交付。'] } });
  await w.api.ensure();
  await w.patrol();
  await w.planning();
  const s = w.state();
  assert.deepEqual([s.phase, s.needPlanner, s.script.version, s.script.cursor, s.script.acts.length, s.script.title], ['masked', false, 1, 1, 2, '雾港残钟']);
  assert.equal(s.absorbedDirectorMeta.volumeId, 'v1');
  assert.deepEqual([s.castAndBonds[0].name, s.castAndBonds[1].source, s.worldMadnessPlan.erosions[0].id, s.longTermArc.objectiveClock.length], ['艾琳', 'new', 'e1', 2]);
  assert.ok(s.longTermArc.strategySummary.includes('悲剧卷末') && s.script.seeds.includes('怀表'));
  assert.ok(w.store.get(w.dir() + '/scripts/v1.md').includes('#### Phase 2：第2幕'), '剧本全文存成版本文件');
  assert.ok(!w.store.get(w.dir() + '/state.json').includes('#### Phase'), '快照里不放剧本全文');
  assert.equal(w.store.has(w.dir() + '/plan-draft.json'), false, '交付后断点删掉');
  /* 编局请求：planner.md + 运行说明（文本协议的工具说明在后面）；用户消息是勘察材料 + 后台状态 JSON，吞噬的大纲一字不截。 */
  const [first, second, third] = w.of('planner');
  assert.ok(first.system.includes('## 运行说明') && first.system.includes('本次任务：首编。当前阶段：masked。') && first.system.includes('主角实名「林」') && first.system.includes('【工具调用格式】'));
  assert.ok(first.system.indexOf('# 黑幕 · 整卷剧本编局') === 0 && first.system.includes('与 `林` 对弈的黑幕'), 'planner.md 在最前面，主角名已代入');
  assert.ok(first.user.startsWith('## 勘察资料') && first.user.includes('## 黑幕后台状态') && first.user.includes('"task": "首编"'));
  assert.ok(first.user.includes(outline.slice(-60)) && first.user.includes('"absorbedDirectorOutline"'), '大纲按预算给全');
  assert.ok(third.messages.some((m) => /<action_result name="draft_check" status="ok">[\s\S]*格式与完整性检查：通过/.test(String(m.content))), 'draft_check 报的是交付质检');
  assert.ok(third.messages.length > second.messages.length);
  /* 首轮巡检（编局还没落地）：System 是「暂无剧本」，输入里 act 为空。 */
  const p = w.of('patrol')[0];
  assert.ok(p.system.endsWith('## 后台剧本\n\n（编局进行中，暂无剧本）'));
  assert.deepEqual([p.input.act, plain(p.input.patches), plain(p.input.usedFallbacks)], [null, [], []]);
  /* 下一轮巡检：System 带剧本全文，输入带幕号、本幕补丁、已用退路；简报面具期过防泄露。 */
  w.reply('她把茶杯推到你面前。');
  w.queue('patrol', patrol({ turnBrief: MASKED_BRIEF + '\n她其实是黑幕。' }));
  await w.patrol();
  const p2 = w.of('patrol')[1];
  assert.ok(p2.system.includes('## 后台剧本（第 1 版）\n\n### 板块 A：勘察与卷核'));
  assert.deepEqual(plain(p2.input.act), { n: 1, total: 2, title: '第1幕', landing: '林拿到旧债条' });
  assert.equal('hiddenScheme' in (p2.input.activeGame || {}), false);
  const brief = await w.api.brief('normal');
  assert.ok(brief.startsWith('【世界暗流与局势简报】') && !brief.includes('黑幕'));
  assert.equal(w.api.suspendsDirector(), '当前聊天由黑幕主导，与分卷导演互斥');
  assert.deepEqual(Object.keys(plain(w.api.publicView())).sort(), ['phase', 'ready']);
});

test('编局用总导演的现成部件：planningKit 的只读工具、勘察材料与工具设置；交付不过质检就在同一会话打回（最多沿用导演的次数），工作台里改好再交', async () => {
  const kitCalls = [];
  const reader = { name: 'read', summary: '读一个文件', effect: 'read', parallel: true, params: [{ name: 'path', type: 'string', required: true }], run: async (a) => { kitCalls.push(a.path); return '世界书原文：' + a.path; } };
  const director = { getSettings: () => ({ wbPolicy: 'none' }), planningKit: () => ({ tools: () => [reader], materials: async (budget) => ({ text: '### 主角\n实名：林（预算 ' + budget + '）' }), toolConfig: () => ({ maxSteps: 7, resultCap: 5000, toolProtocol: 'text' }) }) };
  const thin = files({ script: { noPrediction: true } });
  const w = world({ director, replies: { patrol: [patrol()], planner: [
    call('read', { path: 'wb:/设定集/艾琳' }),
    Object.keys(thin).map((file) => call('draft_write', { file, content: thin[file] })).join('\n'),
    '交付。',
    call('draft_write', { file: 'script.md', content: script() }),
    '改好了，交付。'
  ] } });
  await w.api.ensure();
  await w.patrol();
  await w.planning();
  assert.equal(w.state().script.version, 1);
  const asks = w.of('planner');
  assert.ok(asks[0].user.includes('### 主角\n实名：林（预算 ') && asks[0].system.includes('"name":"read"'), '勘察材料与只读工具来自导演');
  assert.deepEqual(kitCalls, ['wb:/设定集/艾琳']);
  const back = asks[3].messages.at(-1);
  assert.ok(back.role === 'user' && back.content.includes('【交付质检未通过】') && back.content.includes('Phase 1 缺少小标题：行动预判'), '打回提示带着质检问题');
  assert.equal(w.left('planner'), 0);
});

test('S1 / S2：命中预判与补丁不重写；S2 的过渡简报当轮生效，后台只重写还没演的幕，交付时落在那一刻最新的 AI 楼；编局期间巡检照常', async () => {
  const w = await started({ director: { getSettings: () => ({ wbPolicy: 'none' }) } });
  w.reply('林在灯塔下发现看守换了人。');
  w.queue('patrol', patrol({ act: { progress: 'landed', matchedPrediction: 1 } }));
  await w.patrol();
  assert.equal(w.state().script.cursor, 2);
  w.reply('林把债条揣进怀里。');
  w.queue('patrol', patrol({ strategyEval: { level: 'S1', patch: '看守其实是莫师傅的徒弟', rewriteReason: '' } }));
  await w.patrol();
  assert.deepEqual(plain(w.state().script.patches.map((p) => p.text)), ['看守其实是莫师傅的徒弟']);
  /* S2：过渡简报马上用；重写在后台跑，这期间又来了一楼，巡检照常。 */
  let release;
  const TRANSITION = MASKED_BRIEF.replace('港口的雾', '码头的火');
  w.reply('林一把火烧了账本。');
  w.queue('patrol', patrol({ turnBrief: TRANSITION, strategyEval: { level: 'S2', patch: '', rewriteReason: '账本被烧，第二幕的前提没了' } }));
  w.queue('planner', () => new Promise((yes) => { release = () => yes(planned({ script: { tag: '（重写）' } })[0]); }), '交付。');
  await w.patrol();
  assert.equal(w.state().turnBrief, TRANSITION, '过渡简报当轮生效');
  assert.equal(w.state().needPlanner, true);
  await until(() => release, '重写开跑');
  const rewrite = w.of('planner').at(-1);
  assert.ok(rewrite.system.includes('本次任务：重写。') && rewrite.system.includes('rewrite_note.md'));
  assert.ok(rewrite.user.includes('## 当前剧本（第 1 版）') && rewrite.user.includes('"replanReason": "账本被烧，第二幕的前提没了"') && rewrite.user.includes('"floorsSinceScript"'));
  w.reply('雨夜里，艾琳把门闩插上。');
  w.queue('patrol', patrol());
  await w.patrol();
  assert.equal(w.of('patrol').length, 5, '重写期间巡检照常');
  release();
  await w.planning();
  const s = w.state();
  assert.deepEqual([s.script.version, s.script.cursor, s.script.patches.length, s.script.kind, s.needPlanner], [2, 1, 0, 'rewrite', false]);
  const entry = w.api._debug.data().entries.find((e) => e.op && e.op.kind === 'planner' && e.op.version === 2);
  assert.deepEqual([entry.floor, entry.rank], [w.chat.length - 1, 2], '落在交付那一刻最新的 AI 楼');
  assert.ok(w.store.get(w.dir() + '/scripts/v1.md') && w.store.get(w.dir() + '/scripts/v2.md').includes('（重写）'), '旧版还有快照引用，留着');
  /* 回滚：删掉重写之后（含重写落地那一楼）的楼层，快照自然指回第 1 版。 */
  w.chat.splice(w.chat.length - 2, 2);
  assert.equal(w.state().script.version, 1);
});

test('摘面具（一局 = 一卷）：门控当轮切阶段并编「摘面具」：剩下的幕重写、写出本局公开面（缺了就打回）；结卷分胜负 ±1，接着编下一卷 = 下一局', async () => {
  const w = await started({ director: { getSettings: () => ({ wbPolicy: 'none' }) } });
  w.queue('instant_gate', { intent: 'unmask', confidence: 'high', declarationProposal: '', maxBudget: null, reason: '当面指认' });
  const noGame = files({ brief: BOARD_BRIEF, more: { 'rewrite_note.md': '她现身了，重写剩下的幕' } });
  w.queue('planner', Object.keys(noGame).map((file) => call('draft_write', { file, content: noGame[file] })).join('\n'), '交付。',
    call('draft_write', { file: 'index.json', content: index({ publicGame: GAME }) }), '补上了公开面。');
  await w.send('夜梦，你就是幕后黑手吧，别再装了。');
  assert.equal(w.api.phase('normal'), 'unmasked', '当轮就是黑幕');
  assert.equal(w.ctx.__ReaderIIKuromaku.view({ place: '咖啡馆' }).sysName, '黑幕');
  assert.ok((await w.api.brief('normal')).startsWith('【一次性转折：摘下面具】'));
  await w.planning();
  const asks = w.of('planner');
  assert.ok(asks.at(-4).system.includes('本次任务：摘面具。当前阶段：unmasked。') && asks.at(-4).user.includes('## 当前剧本（第 1 版）'));
  assert.ok(asks.at(-2).messages.at(-1).content.includes('publicGame 要写齐'), '没写公开面：打回');
  let s = w.state();
  assert.deepEqual([s.phase, s.activeGame.id, s.activeGame.title, s.script.version, s.script.kind, s.score], ['unmasked', 'g_1', GAME.title, 2, 'unmask', 0]);
  const pub = JSON.stringify(plain(w.api.publicView()));
  assert.ok(pub.includes('钟楼的第十三响') && !/hiddenScheme|loopholeNotes|baselineAssessment|erosions|longTermArc|castAndBonds|objectiveClock|script/.test(pub));
  assert.equal(w.registry.tools.has('kuromaku_move'), true, '摘面具后助手才有棋盘工具');
  /* 巡检判卷末落地：黑幕得手，胜点 -1，留档，编下一卷（新的一局，再写一份公开面）。 */
  w.reply('钟声响了第十三下。');
  w.queue('patrol', patrol({ turnBrief: BOARD_BRIEF, volumeEnd: { result: 'tragedy_landed', recordNote: '莫师傅在第三夜坠楼' } }));
  w.queue('planner', ...planned({ brief: BOARD_BRIEF, index: { publicGame: { ...GAME, title: '渡口的雾' } } }));
  await w.patrol();
  s = w.state();
  assert.deepEqual([s.score, s.history.length, s.history[0].outcome, s.history[0].title, s.volumes.length, s.volumeNo, s.script, s.activeGame], [-1, 1, 'kuromaku_win', GAME.title, 1, 2, null, null]);
  await w.planning();
  s = w.state();
  assert.deepEqual([s.activeGame.id, s.activeGame.title, s.script.version, s.script.kind], ['g_2', '渡口的雾', 3, 'next']);
  const next = w.of('planner').at(-2);
  assert.ok(next.system.includes('本次任务：下一卷。当前阶段：unmasked。') && next.user.includes('"volumes"') && next.user.includes('莫师傅在第三夜坠楼'));
  /* 把揭穿那句话之后的楼层全删掉：干净地回到面具期，桥、助手、面板同时跟着回去。 */
  w.chat.splice(1);
  assert.equal(w.api.phase('normal'), 'masked');
  assert.equal(w.api.assistantContext().name, '温柔的少女');
  assert.equal(w.api.assistantContext().board, '');
});

test('面具期结卷：只留档不计胜负，编下一卷；局面变了（摘面具）在跑的编局作废重来', async () => {
  const w = await started({ director: { getSettings: () => ({ wbPolicy: 'none' }) } });
  w.reply('钟声响了。');
  let hold;
  w.queue('patrol', patrol({ volumeEnd: { result: 'tragedy_landed', recordNote: '艾琳沉港' } }));
  w.queue('planner', () => new Promise((yes) => { hold = yes; }));
  await w.patrol();
  let s = w.state();
  assert.deepEqual([s.phase, s.score, s.stats.totalGames, s.volumes[0].result, s.volumeNo, core.plannerTask(s)], ['masked', 0, 0, 'tragedy_landed', 2, 'next']);
  await until(() => hold, '下一卷开编');
  assert.ok(w.of('planner').at(-1).system.includes('本次任务：下一卷。当前阶段：masked。'));
  /* 下一卷还在编，用户当面揭穿：局面签名变了，在跑的那份作废，改编「摘面具」（这时还没有剧本，所以要写出完整的一卷与公开面）。 */
  w.queue('instant_gate', { intent: 'unmask', confidence: 'high' });
  w.queue('planner', ...planned({ brief: BOARD_BRIEF, index: { publicGame: GAME } }));
  await w.send('夜梦，摊牌吧，你就是幕后黑手。');
  hold(planned()[0]);
  await until(() => w.state().activeGame, '摘面具那一份落地', 3000);
  s = w.state();
  assert.deepEqual([s.phase, s.volumeNo, s.script.kind, s.activeGame.title], ['unmasked', 2, 'unmask', GAME.title]);
  const masked = plain(w.board.list()).filter((j) => j.kind === 'planner' && j.state === 'cancelled');
  assert.ok(masked.some((j) => /作废/.test(j.result)), '作废的那张牌写明原因');
});

test('存储：剧本按版本存，没有快照引用的版本提交时删掉；分支聊天连 scripts/ 一起抄；旧档（没有剧本）在后台补编，补编前巡检照用旧计划', async () => {
  const hash = (key) => SHARED.directorCore.hashId(key);
  const keyOf = (id) => JSON.stringify(['card:card.png', id]);
  const root = 'ws:/skills-data/kuromaku-game/chats/';
  /* 一、清理：v1 只剩没人引用的文件，v2 有快照引用；随便提交一次，v1 就删掉。 */
  const a = root + hash(keyOf('chat-1'));
  const base = { floor: -1, contentHash: '', tailHash: '', rank: 0, seq: 0, at: 1, origin: 'init', op: { kind: 'init' },
    state: Object.assign(core.initialState(), { needPlanner: false, script: { version: 2, title: '雾港残钟', acts: [{ n: 1, title: '甲', landing: '甲' }], cursor: 1 } }) };
  const data = { version: 1, chat: keyOf('chat-1'), seq: 0, base, entries: [], gated: [], scriptSeq: 2, scriptFiles: [1, 2], newCast: [] };
  const w = world({ store: { [a + '/state.json']: JSON.stringify(data), [a + '/scripts/v1.md']: '旧版', [a + '/scripts/v2.md']: script() }, director: { getSettings: () => ({ wbPolicy: 'none' }) } });
  await w.api.ensure();
  w.queue('patrol', patrol());
  await w.patrol();
  assert.equal(w.store.has(a + '/scripts/v1.md'), false, '没有快照引用的版本删掉了');
  assert.ok(w.store.get(a + '/scripts/v2.md').includes('### 板块 E'));
  assert.deepEqual(plain(w.api._debug.data().scriptFiles), [2]);
  assert.ok(w.of('patrol')[0].system.includes('## 后台剧本（第 2 版）'));

  /* 二、分支聊天：聊天变量里的指针指着原来那份档，新聊天把状态与剧本各版一起抄过来。 */
  const b = world({ chatId: 'chat-2', vars: { dream_persona: 'kuromaku', reader_ii_kuromaku_ref: { hash: hash(keyOf('chat-1')) } }, store: Object.fromEntries(w.store), director: { getSettings: () => ({ wbPolicy: 'none' }) } });
  await b.api.ensure();
  const mine = root + hash(keyOf('chat-2'));
  assert.equal(b.store.get(mine + '/scripts/v2.md'), w.store.get(a + '/scripts/v2.md'));
  assert.equal(b.state().script.version, 2);
  assert.equal(await b.api._debug.script(2), w.store.get(a + '/scripts/v2.md'));

  /* 三、旧档：第 1 版状态、没有剧本、局在进行中（旧 hiddenScheme）。补编前巡检照用旧计划；补编按「首编」写，公开面沿用，不另开新局。 */
  const c = root + hash(keyOf('chat-3'));
  const old = { floor: -1, contentHash: '', tailHash: '', rank: 0, seq: 0, at: 1, origin: 'init', op: { kind: 'init' },
    state: { version: 1, phase: 'unmasked', score: 4, needPlanner: false, planReason: '', activeGame: { id: 'g_3', ...GAME, hiddenScheme: { beats: [{ beat: 1, name: '换齿' }] } }, gameSeq: 3,
      longTermArc: { title: '旧计划', strategySummary: '蓄势后收紧绞索', objectiveClock: ['第三夜钟响'] }, castAndBonds: [{ name: '艾琳', role: '老板娘' }] } };
  let hold;
  const u = world({ chatId: 'chat-3', store: { [c + '/state.json']: JSON.stringify({ version: 1, chat: keyOf('chat-3'), seq: 0, base: old, entries: [], gated: [] }) },
    director: { getSettings: () => ({ wbPolicy: 'none' }) }, replies: { planner: [() => new Promise((yes) => { hold = yes; })] } });
  await u.api.ensure();
  await until(() => hold, '旧档补编自己开跑');
  const ask = u.of('planner')[0];
  assert.ok(ask.system.includes('本次任务：首编。当前阶段：unmasked。') && ask.user.includes('"existingPlan"') && ask.user.includes('蓄势后收紧绞索') && !ask.user.includes('hiddenScheme'));
  u.reply('她把棋子推过来。');
  u.queue('patrol', patrol({ turnBrief: BOARD_BRIEF }));
  await u.patrol();
  const p = u.of('patrol')[0];
  assert.ok(p.system.endsWith('（编局进行中，暂无剧本）') && p.input.longTermArc.strategySummary === '蓄势后收紧绞索' && p.input.act === null);
  u.queue('planner', '交付。');
  hold(planned({ brief: BOARD_BRIEF })[0]);
  await u.planning();
  const s = u.state();
  assert.deepEqual([s.script.version, s.activeGame.id, s.score], [1, 'g_3', 4], '局还是那一局');
});

test('新角色建档：只给 cast 里 source 为 new 的人建档；照世界书里参考条目的写法（去外部资源、保留 EJS、照搬设置）；要点只给三项；面具期过防泄露', async () => {
  const w = await started();
  const view = plain(await w.api.backstage());
  assert.deepEqual(view.cast.map((c) => [c.name, c.status, c.template.entry]), [['莫师傅', 'pending', '艾琳']], '自动写入关着：列出来等用户点');
  w.queue('entry', ENTRY_REPLY('莫师傅', '\n她说过：「黑幕早就落下了。」'), ENTRY_REPLY('莫师傅'));
  const done = await w.api.writeCast(view.cast[0].id);
  assert.deepEqual([done.ok, done.book, done.name], [true, '我的人物志', '莫师傅']);
  const [first, second] = w.of('entry');
  const user = first.messages[1].content;
  assert.ok(user.includes('【写法参考】') && user.includes('已有角色「艾琳」的条目原文') && !user.includes('【格式模板】') && !user.includes('照着我的模板写'), '有参考条目：写法参考换下格式模板与生成指令');
  assert.ok(user.includes('EJS（例如按好感度分段的表现') && user.includes('<% if ((getvar("stat_data.艾琳.好感")'), '参考条目里的 EJS 原样保留并要求照着写');
  for (const gone of ['img.example.com', '<img', '<audio', 'theme.mp3', 'bg.jpg', '@import', '头像:']) assert.ok(!user.includes(gone), '外部资源没去干净：' + gone);
  assert.ok(user.includes('公开身份与锋芒：钟楼的老匠人，耳背') && user.includes('诉求与软肋：替死去的徒弟瞒下亏空') && user.includes('独立联系：欠艾琳一顿热汤'));
  assert.ok(!user.includes('被锻成刺向林的刀') && !user.includes('### 板块') && !user.includes('本卷大纲'), '悲剧用途与剧本都不给');
  assert.ok(second.messages.at(-1).content.includes('【条目检查未通过】条目里出现了不能出现的词：黑幕'), '面具期命中禁词就打回');
  const path = 'wb:/我的人物志/莫师傅';
  assert.ok(w.store.get(path).includes('<% if ((getvar("stat_data.莫师傅.好感")') && !w.store.get(path).includes('黑幕'));
  const meta = JSON.parse(w.store.get(path + '.meta.json'));
  assert.deepEqual([meta.position.type, meta.position.depth, meta.position.order, meta.probability, meta.strategy.type, meta.strategy.scan_depth, meta.recursion.prevent_incoming],
    ['at_depth', 2, 321, 80, 'selective', 3, false], '条目设置照参考条目');
  assert.deepEqual(plain(meta.strategy.keys), ['莫师傅', '老莫']);
  assert.deepEqual([meta.extra.reader_ii_kuromaku.name, meta.extra.reader_ii_kuromaku.volumeId, 'reader_ii_director' in meta.extra], ['莫师傅', 'kuromaku:1', false]);
  assert.deepEqual(plain(await w.api.backstage()).cast, [], '写完就不在待办里');
  const card = plain(w.board.list()).find((j) => j.kind === 'entry');
  assert.equal(card.title, '书页茶席 · 整理人物');
});

test('新增核心角色自动写入世界书（默认开）：交付后直接照参考条目写进世界书，不用去后台剧本里点；「每次写入前询问」不拦，只读与禁止规则照样拦', async () => {
  const settings = world().pkg().manifest.settings;
  assert.equal(settings.find((s) => s.key === 'autoCast').default, true);
  /* 开着：确认方式是「每次写入前询问」也照样写进去（开关本身就是同意），后台剧本里不再有待办。 */
  const ask = { evaluate: () => ({ decision: 'ask', reason: '每次写入前会请用户确认' }) };
  const w = await started({ skillSettings: { autoCast: true }, permissions: ask, replies: { entry: [ENTRY_REPLY('莫师傅')] } });
  await until(() => w.board.list().some((j) => j.kind === 'entry' && j.state === 'done'), '交付后自动建档');
  assert.ok(w.store.get('wb:/我的人物志/莫师傅').includes('<% if ((getvar("stat_data.莫师傅.好感")'), '写进了世界书');
  assert.equal(w.of('entry').length, 1);
  assert.ok(w.of('entry')[0].messages[1].content.includes('【写法参考】'), '照参考条目写');
  assert.deepEqual(plain(await w.api.backstage()).cast, [], '后台剧本里没有待办');
  /* 只读档位 / 禁止规则（deny）：不写，也不白请一次模型；原因记在待办上。 */
  const deny = { evaluate: () => ({ decision: 'deny', reason: '当前权限档位是「只读」' }) };
  const d = await started({ skillSettings: { autoCast: true }, permissions: deny });
  let view = null;
  for (let i = 0; i < 400 && !(view && view.cast[0] && view.cast[0].error); i += 1) { view = plain(await d.api.backstage()); await sleep(5); }
  assert.deepEqual(view.cast.map((c) => [c.name, c.status, c.error]), [['莫师傅', 'pending', '当前权限档位是「只读」']]);
  assert.equal(d.of('entry').length, 0, '写不进去就不白请模型');
  assert.equal(d.store.has('wb:/我的人物志/莫师傅'), false);
});

test('配置：编局 agent 的最大输出与超时取黑幕的设置，工具轮数取主助手的设置（经导演的 planningKit）；巡检、裁决与门控照旧', async () => {
  const director = { getSettings: () => ({ wbPolicy: 'none' }), planningKit: () => ({ tools: () => [], materials: async () => ({ text: '### 主角\n林' }), toolConfig: () => ({ maxSteps: 3, resultCap: 4000, toolProtocol: 'text' }) }) };
  const w = world({ director, skillSettings: { plannerMaxTokens: 16384, patrolMaxTokens: 6144, gateMaxTokens: 2048, timeoutSec: 360, gateTimeoutSec: 25 },
    replies: { patrol: [patrol()], planner: planned() } });
  const checked = SHARED.skillSchema.validate(w.pkg().manifest, 'kuromaku-game');
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  assert.deepEqual(plain(w.pkg().manifest.settings.map((s) => s.key)), ['plannerMaxTokens', 'patrolMaxTokens', 'gateMaxTokens', 'timeoutSec', 'gateTimeoutSec', 'autoCast', 'statusFloat']);
  await w.api.ensure();
  await w.patrol();
  await w.planning();
  const plan = w.of('planner')[0];
  assert.deepEqual([plan.kind, plan.maxTokens, plan.timeoutMs], ['skill/kuromaku-game/planner', 16384, 360000]);
  const p = w.of('patrol')[0];
  assert.deepEqual([p.maxTokens, p.timeoutMs], [6144, 360000]);
  w.queue('instant_gate', { intent: 'unmask', confidence: 'high' });
  w.queue('planner', ...planned({ brief: BOARD_BRIEF, index: { publicGame: GAME } }));
  await w.send('夜梦，别装了，你就是幕后黑手。');
  const gate = w.of('instant_gate')[0];
  assert.deepEqual([gate.maxTokens, gate.timeoutMs], [2048, 25000]);
  await w.planning();
  w.queue('declaration_judge', { decision: 'approved', cost: 1, exactText: '门外此刻无人', scopeSummary: '门外', loopholeNotes: '窗外不算', kuromakuReply: '好呀。' });
  await w.api.declare('门外此刻无人', null, 'panel');
  const judgeCall = w.of('declaration_judge')[0];
  assert.deepEqual([judgeCall.maxTokens, judgeCall.timeoutMs], [6144, 360000]);
});

test('晚到的巡检插到中间：重放排在它后面的门控快照，谁也不覆盖谁', async () => {
  const w = await started({ director: { getSettings: () => ({ wbPolicy: 'none' }) } });
  w.queue('instant_gate', { intent: 'unmask', confidence: 'high' });
  w.queue('planner', ...planned({ brief: BOARD_BRIEF, index: { publicGame: GAME } }));
  await w.send('夜梦，摊牌吧，你就是幕后黑手。');
  await w.planning();
  w.reply('好吧。');
  w.queue('patrol', patrol({ turnBrief: BOARD_BRIEF }));
  await w.patrol();
  for (const n of [1, 2]) {
    await w.send('继续调查。');
    w.reply('第 ' + n + ' 卷');
    w.queue('patrol', patrol({ turnBrief: BOARD_BRIEF, volumeEnd: { result: 'player_escaped', recordNote: '赢了' } }));
    w.queue('planner', ...planned({ brief: BOARD_BRIEF, index: { publicGame: GAME } }));
    await w.patrol();
    await w.planning();
  }
  assert.equal(w.state().score, 2);
  /* 这一楼的巡检很慢；它还没回来时用户发了下一句，门控当场成交了一条 1 点的宣言。 */
  await w.send('继续。');
  w.reply('第 3 卷开打');
  let release;
  w.queue('patrol', () => new Promise((yes) => { release = () => yes(patrol({ turnBrief: BOARD_BRIEF, volumeEnd: { result: 'player_escaped', recordNote: '又赢了' } })); }));
  w.queue('planner', ...planned({ brief: BOARD_BRIEF, index: { publicGame: GAME } }));
  const slow = w.patrol();
  await sleep(10);
  w.queue('instant_gate', { intent: 'declaration_request', confidence: 'high', declarationProposal: '这杯茶未被做手脚', maxBudget: null });
  w.queue('declaration_judge', { decision: 'approved', cost: 1, exactText: '这杯茶未被做手脚', scopeSummary: '一杯茶', baselineAssessment: '本来就没问题', loopholeNotes: '茶杯之外', kuromakuReply: '落字为凭。' });
  await w.send('我花 1 胜点，要你立誓这杯茶没被做手脚。');
  assert.equal(w.state().score, 1, '门控当场扣点（基于巡检前的 2 点）');
  release();
  await slow;
  await w.planning();
  const s = w.state();
  assert.equal(s.score, 2, '结卷 +1 与宣言 -1 都在：2 + 1 - 1');
  assert.equal(s.declarations.length, 1); assert.equal(s.stats.playerWins, 3);
  assert.ok((await w.api.brief('normal')).includes('【本轮即时裁决（公开）】'));
});

test('面板 / 助手动作：报价确认、胜点不足报错、屈服后重启；助手在面具期当面戳破就换成黑幕', async () => {
  const w = await started({ director: { getSettings: () => ({ wbPolicy: 'none' }) } });
  w.queue('instant_gate', { intent: 'unmask', confidence: 'high' });
  w.queue('planner', ...planned({ brief: BOARD_BRIEF, index: { publicGame: GAME } }));
  for (const fn of w.registry.hooks['run:prepare']) await fn({ input: '夜梦，别演戏了，你就是幕后黑手。' });
  assert.equal(w.api.assistantContext().name, '黑幕');
  assert.ok(w.api.assistantContext().board.includes('当前胜点：0 / 50'));
  await w.planning();
  await assert.rejects(() => w.api.victory('panel'), /不足 50/);
  w.queue('declaration_judge', { decision: 'quoted', cost: 2, exactText: '艾琳今夜平安入睡', scopeSummary: '艾琳的一夜', loopholeNotes: '梦里不算', kuromakuReply: '两点。' });
  const quoted = plain(await w.api.declare('让艾琳今夜平安入睡', null, 'panel'));
  assert.equal(quoted.judge.decision, 'rejected', '0 胜点：报价前先因筹码不足驳回');
  assert.equal(quoted.judge.rejectReason, 'insufficient_score');
  w.reply('她靠近了一步。');
  w.queue('instant_gate', { intent: 'submit', confidence: 'high' });
  await w.send('我认输了……主人。');
  assert.equal(w.api.phase('normal'), 'submitted');
  assert.equal(w.registry.tools.has('kuromaku_move'), true);
  w.queue('planner', ...planned({ brief: BOARD_BRIEF, index: { publicGame: { ...GAME, title: '重开的棋局' } } }));
  const tool = w.registry.tools.get('kuromaku_move');
  const out = JSON.parse(await tool.run({ action: 'restart' }));
  assert.equal(out.ok, true); assert.equal(out.board.phase, 'unmasked'); assert.equal(out.board.score, 0);
  await w.planning();
  assert.ok(w.of('planner').at(-2).system.includes('本次任务：重启。'));
  assert.equal(w.state().activeGame.title, '重开的棋局');
});

test('互斥：黑幕主导当前聊天时，原版分卷导演无法开启、开卷、巡检、重构、恢复或插话；切回其他人格后解锁', async () => {
  const w = await started({ director: { getSettings: () => ({ wbPolicy: 'none' }) } });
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
  assert.ok(dir.getStatus().suspendedBy.includes('互斥'));
  assert.equal(dir.injectable(), false);
  assert.throws(() => dir.setChatEnabled(true), /互斥/);
  await assert.rejects(() => dir.activate(), /互斥/);
  await assert.rejects(() => dir.patrolNow(), /互斥/);
  await assert.rejects(() => dir.restructureNow(), /互斥/);
  await assert.rejects(() => dir.resume(), /互斥/);
  await assert.rejects(() => dir.submitFeedback('请调整节奏'), /互斥/);
  /* planningKit 只是把现成的函数交出去。 */
  const kitOut = dir.planningKit();
  assert.deepEqual(Object.keys(kitOut).sort(), ['materials', 'toolConfig', 'tools']);
  assert.ok(kitOut.tools().some((t) => t.name === 'read') && kitOut.toolConfig().maxSteps > 0);
  w.vars.dream_persona = 'reader';
  assert.equal(dir.syncSuspended(), false);
  assert.equal(dir.getStatus().suspendedBy, '');
  assert.equal(dir.setChatEnabled(true), true);
  dir.dispose();
});

/* ---------- 后台活看得见：任务牌、面板状态、失败、停下与重试 ---------- */

const SPOILER = /黑幕|胜点|棋盘|棋局|编局|巡检/;
const timeout = (text) => Object.assign(new Error(text), { name: 'TimeoutError', code: 'timeout' });
async function until(check, label, ms = 2000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const value = check(); if (value) return value; await sleep(5); }
  throw new Error('等不到：' + label);
}

test('可见性：面具期编局与巡检也挂牌，标题、阶段、结果都是中性说法（翻阅资料 / 写草稿 / 自检，不写槽位名）；流式进度与用时写进阶段', async () => {
  let during = null;
  const w = world({ director: { getSettings: () => ({ wbPolicy: 'none' }) }, replies: { patrol: [patrol()], planner: [async (_input, req) => {
    req.onStream({ phase: 'thinking', reasoningChars: 1234, textChars: 0, bytes: 2400 });
    await sleep(STREAM_WAIT);
    during = { cards: plain(w.board.list()), work: plain(w.api.work()) };
    return planned()[0];
  }, '交付。'] } });
  await w.api.ensure();
  await w.patrol();
  await w.planning();
  const plan = during.cards.find((j) => j.kind === 'planner');
  assert.equal(plan.title, '书页茶席 · 后台推演');
  assert.equal(plan.level, 'major');
  assert.equal(plan.canCancel, true, '牌子上有「停止」');
  assert.match(plan.stage, /^正在翻阅资料（已思考 1,234 字） · \d+ 秒$/);
  const done = plain(w.board.list()).find((j) => j.kind === 'planner');
  assert.equal(done.state, 'done');
  assert.match(done.result, /^推演完成（用时 \d+ 秒）$/);
  assert.ok(w.seen.some((j) => j.kind === 'planner' && /^正在写草稿/.test(j.stage)), '写工作台时写着「写草稿」');
  assert.ok(w.seen.some((j) => j.kind === 'planner' && /^正在自检/.test(j.stage)), '交付质检时写着「自检」');
  const tidy = plain(w.board.list()).find((j) => j.kind === 'patrol');
  assert.equal(tidy.title, '书页茶席 · 后台整理');
  assert.ok(tidy.result.startsWith('第 0 楼已整理（用时'), tidy.result);
  for (const j of w.seen) for (const text of [j.title, j.stage, j.result]) {
    assert.ok(!SPOILER.test(text), '面具期的牌子出现了暗面字样：' + text);
    assert.ok(!/script\.md|index\.json|first_brief|self_check|ws:\//.test(text), '牌子上不写槽位名与路径：' + text);
  }
  for (const text of Object.values(plain(w.api.work()))) assert.ok(!SPOILER.test(String(text)), '面具期的工作状态出现了暗面字样');
});
const STREAM_WAIT = 450;

test('可见性：巡检失败的牌子写明原因、留着不撤并带「重试」，连败次数交给调度器；编局失败另记，连败 3 次不再自动重来，「重试」沿断点接着编', async () => {
  const w = world({ director: { getSettings: () => ({ wbPolicy: 'none' }) }, replies: { patrol: [() => { throw timeout('模型响应超时（连续 180 秒没有收到新数据）'); }], planner: [() => { throw new Error('401 Unauthorized: invalid api key'); }] } });
  await w.api.ensure();
  await assert.rejects(w.patrol(), (e) => e.streak === 1 && e.name === 'TimeoutError');
  await w.planning();
  const cards = plain(w.board.list());
  const patrolCard = cards.find((j) => j.kind === 'patrol'), planCard = cards.find((j) => j.kind === 'planner');
  assert.deepEqual([patrolCard.state, patrolCard.result, patrolCard.keep, plain(patrolCard.actions)], ['failed', '模型响应超时（连续 180 秒没有收到新数据）', true, [{ id: 'retry', label: '重试' }]]);
  assert.deepEqual([planCard.state, planCard.result, planCard.keep], ['failed', '401 Unauthorized: invalid api key', true]);
  let state = plain(w.api.work());
  assert.deepEqual([state.state, state.retry, state.streak], ['failed', true, 1]);
  /* 编局断点留着：第二、三次失败后不再自动重来。 */
  const draft = await w.api._debug.draft();
  assert.deepEqual([draft.state, draft.kind], ['failed', 'init']);
  for (const n of [2, 3]) {
    w.queue('planner', () => { throw new Error('502 Bad Gateway'); });
    assert.equal(w.api._debug.kick(false), true);
    await w.planning();
  }
  assert.match(plain(w.board.list()).find((j) => j.kind === 'planner' && j.state === 'failed').result, /^已连续失败 3 次，不再自动重来：502 Bad Gateway/);
  assert.equal(w.api._debug.kick(false), false, '连败 3 次后不再自动重来');
  /* 重试：连续失败从头计，解除巡检的自动暂停，编局沿断点接着编。 */
  w.queue('patrol', patrol());
  w.queue('planner', ...planned());
  w.hookPauses['kuromaku-game/patrol'] = true;
  state = plain(w.api.work());
  assert.deepEqual([state.state, state.retry], ['paused', true]);
  assert.equal(w.api.retry(), true);
  assert.deepEqual(plain(w.controlCalls.slice(-2)), [['resume', 'patrol'], ['arm', 'patrol', 0]]);
  delete w.hookPauses['kuromaku-game/patrol'];
  await w.planning();
  assert.equal(w.state().script.version, 1);
  assert.deepEqual([plain(w.api.work()).streak, plain(w.api.work()).retry], [0, false]);
});

test('可见性：牌子上的「停止」只停这一次、不算失败，停下的编局不自动重来（工作状态写「已停下」带重试）；门控的牌子在面具期也是中性的', async () => {
  const w = world({ director: { getSettings: () => ({ wbPolicy: 'none' }) }, replies: { patrol: [patrol()], planner: [(_input, req) => new Promise((_yes, no) => {
    req.signal.addEventListener('abort', () => no(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })));
    setTimeout(() => w.board.cancel(w.board.list().find((j) => j.kind === 'planner').id), 0);
  })] } });
  await w.api.ensure();
  await w.patrol();
  await w.planning();
  const stopped = plain(w.board.list()).find((j) => j.kind === 'planner');
  assert.deepEqual([stopped.state, stopped.result], ['cancelled', '已停止']);
  const state = plain(w.api.work());
  assert.deepEqual([state.state, state.retry, state.streak], ['stopped', true, 0], '用户停的不算连续失败');
  assert.equal(w.api._debug.kick(false), false, '停下的不自动重来');
  w.queue('planner', ...planned());
  w.api.retry();
  await w.planning();
  assert.equal(w.state().script.version, 1);
  w.queue('instant_gate', () => { throw new Error('502 Bad Gateway'); });
  await w.send('夜梦，你就是幕后黑手吧，别再装了。');
  assert.equal(w.api.phase('normal'), 'masked', '门控失败就放行，不改阶段');
  const gate = plain(w.board.list()).find((j) => j.kind === 'gate');
  assert.deepEqual([gate.title, gate.state, gate.result, gate.keep], ['书页茶席 · 稍候片刻', 'failed', '502 Bad Gateway；正文照常生成', false]);
  for (const j of w.seen.filter((x) => x.kind === 'gate')) for (const text of [j.title, j.stage, j.result]) assert.ok(!SPOILER.test(text), text);
});

/* ---------- 遮蔽：助手看不到黑幕的数据目录，引擎经私有存取口照常读写 ---------- */

test('遮蔽：ws:/ 挂载把 skills-data/kuromaku-game/ 当作不存在（列、读、写、删、grep），别的包照常；私有存取口只认自己的目录', async () => {
  const ctx = vm.createContext({ console, setTimeout, clearTimeout, AbortController });
  for (const file of ['src/reader-env.js', 'src/agent/kernel.js', 'src/agent/vfs.js', 'src/agent/providers.js']) vm.runInContext(read(file), ctx, { filename: file });
  const M = ctx.__ReaderIIModules, rows = new Map();
  const store = { get: async (_s, key) => rows.get(key) || null, put: async (_s, key, value) => { rows.set(key, value); }, del: async (_s, key) => { rows.delete(key); },
    keys: async (_s, prefix) => [...rows.keys()].filter((k) => k.startsWith(prefix || '')) };
  const vfs = M.createVfs({});
  const builtins = M.installBuiltinProviders(vfs, { host: ctx }, { context: () => ({}) }, { store });
  const files = builtins.privateFiles('skills-data/kuromaku-game', 'kuromaku-game');
  const secret = 'ws:/skills-data/kuromaku-game/chats/abc/state.json';
  await files.write(secret, '{"script":{"version":1},"hidden":"底牌"}');
  await vfs.write('ws:/skills-data/other-pack/chats/abc/state.json', '{"ok":1}');
  assert.equal(await files.readText(secret), '{"script":{"version":1},"hidden":"底牌"}', '引擎读得到');
  assert.equal(await vfs.readText(secret), null, '助手读不到');
  assert.deepEqual(plain((await vfs.list('ws:/skills-data')).items.map((i) => i.name)), ['other-pack']);
  assert.deepEqual(plain((await vfs.list('ws:/skills-data/kuromaku-game')).items), []);
  await assert.rejects(() => vfs.write(secret, '{}'), /不能写入/);
  await assert.rejects(() => vfs.remove(secret), /没有这个文件/);
  const hits = await vfs.grep('ws:/', '底牌');
  assert.equal(hits.total, 0, 'grep 也搜不到');
  assert.equal((await vfs.grep('ws:/', 'ok')).total, 1);
  assert.equal(await files.readText(secret), '{"script":{"version":1},"hidden":"底牌"}', '写不进去：原文没被动过');
  assert.deepEqual(plain((await files.list('ws:/skills-data/kuromaku-game/chats/abc')).items), [{ name: 'state.json', dir: false }]);
  assert.equal(files.owns(secret, 'kuromaku-game'), true);
  assert.equal(files.owns(secret, 'other-pack'), false, '别的包不能借道');
  assert.equal(files.owns('ws:/skills-data/other-pack/x.json', 'kuromaku-game'), false);
  await assert.rejects(() => files.readText('ws:/notes/x.md'), /私有存取口只管/);
  assert.throws(() => builtins.privateFiles('notes', 'x'), /不是私有目录/);
});

/* ---------- 防剧透确认框 ---------- */

test('防剧透确认框：确认句一字不差（首尾空白不算）才解锁；只对当前聊天、这次页面会话有效，换聊天重新上锁', async () => {
  let chat = 'chat-1', changed = null;
  const kit = { chatKey: () => chat, on: (name, fn) => { if (name === 'CHAT_CHANGED') changed = fn; return () => {}; } };
  const gate = SHARED.createSpoilerGate({ host: {} }, kit, {});
  const PHRASE = '我确认要查看，哪怕被剧透，为我揭示吧';
  assert.equal(gate.PHRASE, PHRASE);
  assert.equal(gate.unlocked(), false);
  for (const wrong of ['我确认要查看', PHRASE + '！', PHRASE.replace('，', ','), '我确认要查看，哪怕被剧透，为我揭示吧吧']) assert.equal(gate.unlock(wrong), false, wrong);
  assert.equal(gate.unlocked(), false, '输错时看不到');
  const seen = [];
  gate.onChange((open) => seen.push(open));
  assert.equal(gate.unlock('  ' + PHRASE + '\n'), true, '首尾空白不算');
  assert.equal(gate.unlocked(), true);
  chat = 'chat-2';
  assert.equal(gate.unlocked(), false, '换了聊天就重新上锁');
  chat = 'chat-1';
  assert.equal(gate.unlocked(), false, '换回来也还是锁着');
  assert.equal(gate.unlock(PHRASE), true);
  changed();
  assert.equal(gate.unlocked(), false, '换聊天事件也会上锁');
  assert.deepEqual(seen, [true, true, false]);
  assert.equal(await gate.ask({}), false, '没有页面可弹框时当作没确认');
  chat = '';
  assert.equal(gate.unlock(PHRASE), false, '没有打开的聊天不解锁');
});
