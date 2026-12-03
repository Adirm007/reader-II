// 单一扩展的回归：生成模块、真实提示词宿主、版本检查与旧组件退役。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { EXT_MODULES, CORE_MODULES, AGENT_MODULES, ASSETS_MODULE, PROMPTS_MODULE, KUROMAKU_MODULE, generatedModules, extBundle, releaseManifest, textHash } from '../build.mjs';
import { companionZip } from '../build/companion-zip.mjs';
import { renderEjs } from '../build/worldbook.mjs';

const read = (file) => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const plain = (value) => JSON.parse(JSON.stringify(value));
const generated = generatedModules('4.1.0-alpha.1');
function modules(files = []) {
  const ctx = vm.createContext({ console, setTimeout, clearTimeout });
  for (const file of files) vm.runInContext(generated.code[file] || read(file), ctx, { filename: file });
  return { ctx, m: ctx.__ReaderIIModules };
}

test('魔法棒与空闲预加载共用请求，主包下载失败后能从原入口重试', async () => {
  const scripts = [], warnings = [];
  let shortcut, idle, opens = 0;
  const window = {
    requestIdleCallback: task => { idle = task; },
    toastr: { warning: message => warnings.push(message) },
  };
  const menu = { appendChild: node => { shortcut = node.click; } };
  const document = {
    getElementById: id => id === 'extensionsMenu' ? menu : null,
    querySelector: () => scripts.find(node => !node.removed),
    head: { appendChild: node => scripts.push(node) },
    createElement: () => ({
      dataset: {}, setAttribute() {}, remove() { this.removed = true; },
      addEventListener(name, listener) { this[name] = listener; },
    }),
  };
  const code = read('index.js').replace('import.meta.url', JSON.stringify('https://example.test/reader-II/index.js?v=test'));
  vm.runInNewContext(code, { document, window, URL, console: { warn() {} } });
  idle();
  const firstClick = shortcut();
  assert.equal(scripts.length, 1);
  scripts[0].error();
  assert.equal(await firstClick, false);
  assert.match(warnings[0], /主包.*重试/);
  assert.ok(scripts[0].removed);
  const secondClick = shortcut();
  assert.equal(scripts.length, 2);
  assert.equal(scripts[1].src, 'https://example.test/reader-II/dist/reader-ii.ext.js?v=test');
  const api = { ready: true, lobby: { open: () => { opens++; return true; } } };
  window.ReaderCore = { loadReaderII: () => api };
  scripts[1].load();
  assert.equal(await secondClick, true);
  assert.equal(await shortcut(), true);
  assert.equal(opens, 2);
  assert.equal(scripts.length, 2);
});

test('扩展按依赖顺序打包，发布清单分别校验扩展文本与伴侣 ZIP 原始字节', () => {
  assert.deepEqual(EXT_MODULES, [...CORE_MODULES, ...AGENT_MODULES]);
  assert.equal(new Set(EXT_MODULES).size, EXT_MODULES.length);
  for (const name of ['src/reader-native-host.js', 'src/reader-shell.js', 'src/reader-prompt.js', 'src/reader-core.js', 'src/reader-memory.js', 'src/agent/agent.js', 'src/agent/updates.js', 'src/agent/ui-theme.js', 'src/agent/boot.js', ASSETS_MODULE, PROMPTS_MODULE]) assert.ok(EXT_MODULES.includes(name), name);
  const code = extBundle('4.1.0-alpha.1');
  let last = -1;
  for (const file of EXT_MODULES) {
    const marker = `/* ==== Reader-II 模块：${file} ==== */`;
    const at = code.indexOf(marker);
    assert.ok(at > last, file);
    assert.equal(code.indexOf(marker, at + marker.length), -1, '模块不能重复：' + file);
    last = at;
  }
  const { m } = modules([ASSETS_MODULE, PROMPTS_MODULE]);
  const assets = JSON.parse(gunzipSync(Buffer.from(m.READER_ASSETS_GZIP, 'base64')));
  assert.deepEqual(assets, generated.assets);
  assert.equal(assets.version, '4.1.0-alpha.1');
  assert.ok(assets.controller && assets.letterScript && assets.body);
  assert.deepEqual(Object.keys(m.READER_PROMPT_TEMPLATES).sort(), ['core', 'list', 'rules']);
  const zip = companionZip(fileURLToPath(new URL('..', import.meta.url)));
  const manifest = releaseManifest({ version: assets.version, outputs: [['dist/reader-ii.ext.js', code], ['dist/reader-ii-companion.zip', zip]] });
  assert.equal(manifest.format, 2);
  assert.deepEqual(Object.keys(manifest.files), ['dist/reader-ii.ext.js', 'dist/reader-ii-companion.zip']);
  assert.deepEqual(manifest.files['dist/reader-ii.ext.js'], { sha256: textHash(code), bytes: Buffer.byteLength(code) });
  assert.deepEqual(manifest.files['dist/reader-ii-companion.zip'], { sha256: createHash('sha256').update(zip).digest('hex'), bytes: zip.length });
});

function promptHost({ local = {}, stat = {}, formatter = false, kit = {}, resolve = () => null } = {}) {
  const { m } = modules([PROMPTS_MODULE, KUROMAKU_MODULE, 'src/kuromaku-copy.js', 'src/reader-prompt-placement.js', 'src/reader-prompt.js']);
  const calls = [], hooks = [], errors = [];
  const ctx = {
    chatMetadata: { variables: structuredClone(local) }, extensionSettings: { regex: [] },
    chat: [{ is_user: true, mes: '夜梦，继续。' }, { is_user: false, mes: '欢迎回到旧书店。' }],
    saveMetadataDebounced() {}, saveSettingsDebounced() {},
    setExtensionPrompt: (...args) => calls.push(args),
  };
  if (formatter) ctx.messageFormatter = { stage: { BEFORE_REGEX: 'beforeRegex' }, order: { EARLY: 10 }, addHook: (fn) => hooks.push(fn) };
  const host = { addEventListener() {}, removeEventListener() {} };
  const api = { kit: { chatKey: () => '', ...kit }, isEnabled: () => true, hostMvu: () => true };
  const runtime = m.createPromptRuntime(api, {
    host, context: () => ctx, getVariables: (opts) => opts.type === 'message' ? { stat_data: structuredClone(stat) } : {},
    resolveFunction: resolve, console: { info() {}, warn: (...args) => errors.push(args), error: (...args) => errors.push(args) },
  });
  return { m, ctx, host, api, runtime, calls, hooks, errors };
}

// 与 worldbook.test.mjs 的 host() 同一语义，独立执行 EJS 解释器作参照。
function referenceHost(local, stat, copy) {
  const chat = structuredClone(local), cache = { ...structuredClone(local), stat_data: structuredClone(stat) };
  const get = (obj, key) => String(key).split('.').reduce((v, k) => v == null ? undefined : v[k], obj);
  return {
    getvar(key, opts = {}) { const v = get(opts.scope === 'local' ? chat : cache, key); return opts.clone ? structuredClone(v === undefined ? opts.defaults : v) : v === undefined ? opts.defaults : v; },
    getLocalVar(key, opts = {}) { const v = get(chat, key); return v === undefined ? opts.defaults : v; },
    setLocalVar(key, value) { for (const obj of [chat, cache]) { const keys = key.split('.'); let p = obj; for (const k of keys.slice(0, -1)) p = p[k] ||= {}; p[keys.at(-1)] = structuredClone(value); } return value; },
    getChatMessage: (_index, role) => role === 'assistant' ? '欢迎回到旧书店。' : '夜梦，继续。',
    readerKuromaku: { view: (o = {}) => copy.view('masked', { ...o, generic: true }) },
    matchChatMessages(patterns, opts = {}) { const text = opts.role === 'assistant' ? '欢迎回到旧书店。' : '夜梦，继续。'; return (Array.isArray(patterns) ? patterns : [patterns]).some((p) => p instanceof RegExp ? p.test(text) : text.includes(String(p))); },
  };
}

for (const persona of ['reader', 'kuromaku']) test(`三份编译模板经真实宿主渲染等同 renderEjs：${persona}`, async () => {
  const local = { dream_persona: persona, dream_seed: 2, dream_visual_theme: 'ink', dream_user_address: '作家', dream_letter_limit: 280 };
  const stat = { READER: { 地点: '旧书店', 进度: 3, 命运点数: 120, 关系列表: {}, 任务列表: {}, 主角: { 技能: { 故事的主人: {} }, 状态效果: {} } } };
  const h = promptHost({ local, stat });
  try {
    const actual = await h.runtime.inject(), reference = referenceHost(local, stat, h.m.kuromakuCopy);
    for (const name of ['core', 'rules', 'list']) {
      const expected = String(await renderEjs(generated.prompts.templates[name], reference)).replace(/\n{3,}/g, '\n\n').trim();
      assert.ok(expected.length > 0, name);
      assert.equal(actual[name], expected, name);
      assert.doesNotMatch(actual[name], /<%|%>/);
    }
    assert.deepEqual(h.calls.map((args) => [args[0], args[2], args[3]]), [['reader_ii_core', 2, 0], ['reader_ii_rules', 1, 4], ['reader_ii_list', 1, 1]]);
    assert.deepEqual(h.errors, []);
  } finally { h.runtime.dispose(); }
});

test('正文只替换当前人格段落，保留机制并隔离助手系统提示词', async () => {
  const h = promptHost({ local: { dream_persona: 'reader' } });
  h.host.ReaderII = { agent: { personaContext: id => id === 'reader' ? { override: '我的夜梦人格', appearance: { prompt: '戴着故居的铜钥匙' } } : {},
    getSettings: () => ({ assistantSystemPrompt: '助手专用文本' }) } };
  try {
    const actual = await h.runtime.render();
    assert.match(actual.core, /我的夜梦人格/);
    assert.match(actual.core, /此刻形象: 戴着故居的铜钥匙/);
    assert.doesNotMatch(actual.core, /她自称是书的读者|助手专用文本/);
    assert.match(actual.core, /复活机制/);
    h.ctx.chatMetadata.variables.dream_persona = 'genki';
    const other = await h.runtime.render();
    assert.doesNotMatch(other.core, /我的夜梦人格|戴着故居的铜钥匙|助手专用文本/);
    assert.match(other.core, /元气活泼/);
    assert.deepEqual(h.errors, []);
  } finally { h.runtime.dispose(); }
});

test('版本比较处理预发布、数字段与 build metadata，拒绝坏版本', () => {
  const { m } = modules(['src/agent/updates.js']);
  const cmp = m.compareReaderVersions;
  const versions = ['4.0.0-alpha.1', '4.0.0-alpha.2', '4.0.0-alpha.10', '4.0.0-beta.1', '4.0.0', '4.0.1', '4.1.0'];
  for (let i = 1; i < versions.length; i++) { assert.equal(cmp(versions[i - 1], versions[i]), -1); assert.equal(cmp(versions[i], versions[i - 1]), 1); }
  assert.equal(cmp('v4.1.0+abc', '4.1.0+def'), 0);
  assert.throws(() => cmp('bad', '4.1.0'), /版本号格式不对/);
});

test('checkRemote 假 fetch：顺序回退、三种版本结果、全部失败与设置持久化', async () => {
  const { m } = modules(['src/agent/updates.js']);
  m.BUILD_VERSION = '4.1.0-alpha.1'; m.isObject = (x) => x && typeof x === 'object';
  const ctx = { extensionSettings: {}, saveSettingsDebounced() {} }, seen = [];
  let response = '{"version":"4.1.0"}';
  const updater = m.createUpdater({ host: { fetch: async (url, opts) => { seen.push([url, opts.cache]); if (url.includes('bad.test')) throw new Error('offline'); return { ok: true, text: async () => response }; } } }, { context: () => ctx, localRead: () => ({}), localWrite() {} });
  updater.saveSettings({ remotes: ['https://bad.test', 'https://ok.test/'] });
  for (const [version, status] of [['4.1.0', 'newer'], ['4.1.0-alpha.1', 'same'], ['4.0.0', 'older']]) {
    response = JSON.stringify({ version });
    const result = await updater.checkRemote();
    assert.equal(result.ok, true); assert.equal(result.status, status); assert.equal(result.latest, version); assert.equal(result.current, '4.1.0-alpha.1');
    assert.equal(result.source, 'https://ok.test/'); assert.equal(result.errors.length, 1);
    assert.equal(updater.getSettings().lastCheck.status, status);
  }
  assert.deepEqual(seen.slice(0, 2), [['https://bad.test/manifest.json', 'no-store'], ['https://ok.test/manifest.json', 'no-store']]);
  for (const body of ['not json', '{}', '{"version":"broken"}']) {
    response = body; const result = await updater.checkRemote();
    assert.equal(result.ok, false); assert.equal(result.status, 'failed'); assert.equal(result.errors.length, 2);
    assert.equal(updater.getSettings().lastCheck.status, 'older', '失败不能冒充成功');
  }
  assert.throws(() => updater.saveSettings({ remotes: ['file:///tmp/x'] }), /http\(s\)/);
});

test('retireLegacy 停用旧世界书和嵌套脚本，清理未修改正则，保留用户数据；重复执行无副作用', async () => {
  let entries, trees;
  const h = promptHost({ formatter: true, kit: {
    worldbookScopes: () => ({ global: ['Reader-II旧版'], character_primary: 'Reader-II旧版', chat: null, character_additional: ['设定集'] }),
    readWorldbook: async () => structuredClone(entries),
    updateWorldbook: async (_name, update) => { entries = update(structuredClone(entries)); },
  }, resolve: (name) => ({ getScriptTrees: ({ type }) => trees[type], updateScriptTreesWith: async (update, { type }) => { trees[type] = update(trees[type]); } })[name] });
  const legacy = h.m.READER_LEGACY_COMPONENTS;
  entries = [...legacy.entries.map((name) => ({ name, enabled: true, content: '保留正文' })), { name: '用户条目', enabled: true }];
  trees = { character: [{ type: 'folder', scripts: [{ id: legacy.scriptId, enabled: true, data: { user: 1 } }, { id: 'user', enabled: true }] }], global: [{ id: legacy.loaderId, enabled: true }], preset: [] };
  h.ctx.extensionSettings.regex = [{ id: legacy.regexIds[0], findRegex: '/READER_(?:FP|TASK|ACTION)_EVENT/g' }, { id: legacy.regexIds[1], findRegex: '<dream>' }, { id: legacy.regexIds[2], findRegex: '用户改过' }, { id: 'user', findRegex: '<dream>' }];
  try {
    const result = await h.runtime.retireLegacy();
    assert.equal(result.needReload, true);
    assert.ok(entries.slice(0, 3).every((e) => e.enabled === false && e.content === '保留正文'));
    assert.equal(entries[3].enabled, true);
    assert.equal(trees.character[0].scripts[0].enabled, false); assert.deepEqual(trees.character[0].scripts[0].data, { user: 1 });
    assert.equal(trees.character[0].scripts[1].enabled, true); assert.equal(trees.global[0].enabled, false);
    assert.deepEqual(h.ctx.extensionSettings.regex.map((x) => x.id), [legacy.regexIds[2], 'user']);
    assert.deepEqual(plain(await h.runtime.retireLegacy()), { done: [], needReload: false });
    assert.deepEqual(h.errors, []);
  } finally { h.runtime.dispose(); }
});

test('没有 MessageFormatter 时安装两条内置正则且不重复，能隐藏事件并生成轻信插槽', () => {
  const h = promptHost();
  try {
    assert.equal(h.runtime.usesFormatter, false);
    const rules = h.ctx.extensionSettings.regex;
    assert.equal(rules.length, 2);
    const apply = (rule, text) => { const [, source, flags] = /^\/(.*)\/([a-z]*)$/.exec(rule.findRegex); return text.replace(new RegExp(source, flags), rule.replaceString); };
    assert.equal(apply(rules[0], '正文<READER_FP_EVENT>{"x":1}</READER_FP_EVENT>'), '正文');
    assert.match(apply(rules[1], '<dream>「欢迎回来」</dream>'), /data-reader-dream-slot="1".*欢迎回来/);
    assert.deepEqual(plain(rules.map((x) => x.placement)), [[2], [2]]);
    // 同一宿主重新装配时也不能重复安装。
    const again = h.m.createPromptRuntime(h.api, { host: h.host, context: () => h.ctx, resolveFunction: () => null });
    assert.equal(rules.length, 2); again.dispose();
  } finally { h.runtime.dispose(); }
});

test('标准 messageFormatter 挂载生效并补刷已渲染的首屏未处理楼层，且兼容旧大写属性名', () => {
  const { m } = modules([PROMPTS_MODULE, KUROMAKU_MODULE, 'src/kuromaku-copy.js', 'src/reader-prompt-placement.js', 'src/reader-prompt.js']);
  const hooks = [], refreshed = [];
  const makeNode = (id, { hasSlot = false, text = '' } = {}) => ({
    getAttribute: (name) => name === 'mesid' ? String(id) : null,
    querySelector: (sel) => sel === '.mes_text' ? {
      textContent: text,
      querySelector: (inner) => inner === '[data-reader-dream-slot]' && hasSlot ? {} : null,
    } : null,
  });
  const nodes = [
    makeNode(0, { hasSlot: false, text: '欢迎回来' }),
    makeNode(1, { hasSlot: true, text: '已挂插槽' }),
    makeNode(2, { hasSlot: false, text: '旁白 {"event_id":"fp1"}' }),
  ];
  const ctx = {
    chatMetadata: { variables: {} }, extensionSettings: { regex: [] },
    chat: [
      { is_user: false, mes: '正文<dream=2>欢迎回来</dream>' },
      { is_user: false, mes: '正文<dream=3>已挂插槽</dream>' },
      { is_user: false, mes: '旁白<READER_FP_EVENT>{"event_id":"fp1"}</READER_FP_EVENT>' },
    ],
    messageFormatter: { stage: { BEFORE_REGEX: 'beforeRegex' }, order: { EARLY: 10 }, addHook: (fn, opts) => hooks.push({ fn, opts }) },
    updateMessageBlock: (id) => refreshed.push(id),
    saveMetadataDebounced() {}, saveSettingsDebounced() {}, setExtensionPrompt() {},
  };
  const doc = { querySelectorAll: (sel) => sel === '.mes[mesid]' ? nodes : [] };
  const runtime = m.createPromptRuntime({ kit: { chatKey: () => 'k' }, isEnabled: () => true, hostMvu: () => true }, {
    host: { addEventListener() {}, removeEventListener() {}, document: doc }, document: doc,
    context: () => ctx, getVariables: () => ({}), resolveFunction: () => null, console: { info() {}, warn() {}, error() {} },
  });
  try {
    assert.equal(runtime.usesFormatter, true);
    assert.equal(hooks.length, 1);
    assert.equal(hooks[0].opts.stage, 'beforeRegex');
    assert.equal(ctx.extensionSettings.regex.length, 0, '使用 messageFormatter 时不写入内置正则');
    assert.deepEqual(refreshed, [0, 2], '只补刷未处理的楼层，已挂好插槽的楼层不重绘');
    assert.match(hooks[0].fn('正文<dream=2>欢迎回来</dream>', { messageId: 0, isUser: false, isReasoning: false }), /data-reader-dream-slot="1".*data-reader-dream-expr="2"/);
  } finally { runtime.dispose(); }

  const legacyHooks = [];
  const legacyRuntime = m.createPromptRuntime({ kit: { chatKey: () => 'k' }, isEnabled: () => true, hostMvu: () => true }, {
    host: { addEventListener() {}, removeEventListener() {} },
    context: () => ({
      chatMetadata: { variables: {} }, extensionSettings: { regex: [] }, chat: [],
      MessageFormatter: { stage: { BEFORE_REGEX: 1 }, addHook: (fn) => legacyHooks.push(fn) },
      saveMetadataDebounced() {}, saveSettingsDebounced() {}, setExtensionPrompt() {},
    }),
    getVariables: () => ({}), resolveFunction: () => null, console: { info() {}, warn() {}, error() {} },
  });
  try {
    assert.equal(legacyRuntime.usesFormatter, true);
    assert.equal(legacyHooks.length, 1);
  } finally { legacyRuntime.dispose(); }
});
