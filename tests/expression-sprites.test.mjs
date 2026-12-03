// 表情差分（上游 reader docs/expression-sprites-plan.md）：来信 <dream=序号> 的显示钩子、内置正则与旧内置正则的升级、
// 三主题十二套 readerOutfit（五套高挑修长且上围丰满、七套娇小纤细，均不含年龄化描述）、正文提示词里按人格与黑幕阶段注入的序号表。
// 插槽 data-reader-dream-expr 透传到轻信根节点、大厅末信同步在 tests/shell.test.mjs（真 Chrome）里。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { generatedModules, EXPR_MODULE, PROMPTS_MODULE, KUROMAKU_MODULE, CORE_MODULES } from '../build.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const generated = generatedModules();
const SPEC = '/<dream(?:\\s*=\\s*(\\d{1,3}))?\\s*>「?((?:[^<]|<(?!\\/?dream\\b))*?)」?(?:<\\/dream>|<dream>)/gi';
const OLD_BUILTIN = '/<dream>「?((?:[^<]|<(?!dream\\b|\\/dream>))*?)」?<\\/dream>/g';
const BUILTIN_DREAM_ID = '6f1d9c3e-8a24-4b70-b5e7-3c9a0d4f2e86';
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const ALL_IDS = range(1, 47);
const TALL = ['western_short', 'black_knit', 'white_mohair', 'cold_look', 'jacket_work'];

function modules(files) {
  const ctx = vm.createContext({ console, setTimeout, clearTimeout });
  for (const file of files) vm.runInContext(generated.code[file] || read(file), ctx, { filename: file });
  return { ctx, m: ctx.__ReaderIIModules };
}

function promptHost({ local = {}, stat = {}, formatter = false, regex = [], phase = 'masked' } = {}) {
  const { m } = modules([EXPR_MODULE, PROMPTS_MODULE, KUROMAKU_MODULE, 'src/kuromaku-copy.js', 'src/reader-prompt-placement.js', 'src/reader-prompt.js']);
  m.kuromakuCopy.setPhaseSource(() => phase);
  const errors = [];
  const ctx = {
    chatMetadata: { variables: structuredClone(local) }, extensionSettings: { regex: structuredClone(regex) },
    chat: [{ is_user: true, mes: '夜梦，继续。' }, { is_user: false, mes: '欢迎回到旧书店。' }],
    saveMetadataDebounced() {}, saveSettingsDebounced() { ctx.saved = (ctx.saved || 0) + 1; },
    setExtensionPrompt() {},
  };
  if (formatter) ctx.MessageFormatter = { stage: { BEFORE_REGEX: 1 }, addHook() {} };
  const host = { addEventListener() {}, removeEventListener() {} };
  const kit = { chatKey: () => '', worldbookScopes: () => ({ global: [], character_primary: null, chat: null, character_additional: [] }), readWorldbook: async () => [], updateWorldbook: async () => {} };
  const api = { kit, isEnabled: () => true, hostMvu: () => true };
  const runtime = m.createPromptRuntime(api, {
    host, context: () => ctx, getVariables: (opts) => opts.type === 'message' ? { stat_data: structuredClone(stat) } : {},
    resolveFunction: () => null, console: { info() {}, warn: (...args) => errors.push(args), error: (...args) => errors.push(args) },
  });
  return { m, ctx, host, runtime, errors };
}

test('一条来信正则：上游目录、显示钩子的内置正则与 正则/ 下的导入文件完全一致', () => {
  assert.ok(CORE_MODULES.indexOf(EXPR_MODULE) >= 0 && CORE_MODULES.indexOf(EXPR_MODULE) < CORE_MODULES.indexOf('src/reader-shell.js'), '壳加载前目录已在模块表里');
  const { m } = modules([EXPR_MODULE]);
  assert.equal('/' + m.ReaderExprCatalog.source + '/gi', SPEC);
  const h = promptHost();
  try {
    const builtin = h.ctx.extensionSettings.regex.find((rule) => rule.id === BUILTIN_DREAM_ID);
    assert.equal(builtin.findRegex, SPEC);
    assert.equal(builtin.replaceString, '<div data-reader-dream-slot="1" data-preserve-html="1" data-reader-dream-expr="$1"><div data-reader-dream-source>$2</div></div>');
    const file = JSON.parse(read('正则/regex-读者对话渲染-Reader-II.json'));
    assert.equal(file.findRegex, builtin.findRegex);
    assert.equal(file.replaceString, builtin.replaceString);
  } finally { h.runtime.dispose(); }
  assert.equal(/var DREAM_RE = (\/.+\/gi);/.exec(read('src/reader-prompt.js'))?.[1], SPEC, '显示钩子用的 DREAM_RE 也是这一条');
});

test('显示钩子认得 <dream=序号>：每封信一个插槽、序号写在插槽上；旧信、漏斜杠、越界都能显示', () => {
  const h = promptHost({ formatter: true });
  try {
    const format = (text, meta = { isUser: false, messageId: 1 }) => h.runtime.formatForDisplay(text, meta);
    const out = format('正文<dream=2>甲</dream>旁白<dream = 14>「乙」</dream>旁白<dream=5>丙<dream>收尾');
    const slots = [...out.matchAll(/<div data-reader-dream-slot="1" data-preserve-html="1" data-reader-dream-expr="([^"]*)"><div data-reader-dream-source>([^<]*)<\/div><\/div>/g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(slots, [['2', '甲'], ['14', '乙'], ['5', '丙']]);
    assert.ok(out.startsWith('正文') && out.endsWith('收尾') && out.split('旁白').length === 3, '信之间的旁白原样保留');
    assert.match(format('<dream>旧信</dream>'), /data-reader-dream-expr=""><div data-reader-dream-source>旧信</);
    assert.match(format('<DREAM=999>越界</DREAM>'), /data-reader-dream-expr="999"/, '越界的序号交给轻信按 1 显示');
    assert.equal(format('<dream=2>用户写的</dream>', { isUser: true, messageId: 0 }), '<dream=2>用户写的</dream>');
  } finally { h.runtime.dispose(); }
});

test('旧版扩展放进全局正则的内置来信正则：没改过的就地升级，改过的不动；有钩子时两种都按旧组件清掉', async () => {
  const user = { id: BUILTIN_DREAM_ID, findRegex: '/<dream>(.*?)<\\/dream>/g', replaceString: '用户自己改的' };
  for (const [rule, upgraded] of [[{ id: BUILTIN_DREAM_ID, findRegex: OLD_BUILTIN, replaceString: 'old' }, true], [user, false]]) {
    const h = promptHost({ regex: [rule] });
    try {
      const found = h.ctx.extensionSettings.regex.filter((item) => item.id === BUILTIN_DREAM_ID);
      assert.equal(found.length, 1, '不重复安装');
      assert.equal(found[0].findRegex, upgraded ? SPEC : user.findRegex);
      if (upgraded) assert.match(found[0].replaceString, /data-reader-dream-expr="\$1"/);
    } finally { h.runtime.dispose(); }
  }
  const h = promptHost({ formatter: true, regex: [{ id: BUILTIN_DREAM_ID, findRegex: SPEC }, { id: 'c4b7e0a2-5d19-4f3e-9a68-1e2f7b3c8d51', findRegex: OLD_BUILTIN }] });
  try {
    await h.runtime.retireLegacy();
    assert.deepEqual(h.ctx.extensionSettings.regex.map((item) => item.id), [], '新旧内置来信正则都认得出来');
  } finally { h.runtime.dispose(); }
});

test('readerOutfit：三主题十二套取自上游同一张装扮表；仅描述身材、不含年龄化描述（五套高挑丰满，七套娇小纤细）', () => {
  const { m } = modules([PROMPTS_MODULE]);
  const upstream = JSON.parse(read('upstream/reader/worldbook/读者核心本体.txt').match(/let _dream_theme_outfits = (\{[\s\S]*?\n\});/)[1]);
  for (const theme of ['cafe', 'summer', 'ink']) {
    assert.equal(Object.keys(upstream[theme]).length, 12, theme);
    for (const [id, text] of Object.entries(upstream[theme])) {
      const outfit = m.readerOutfit(theme, id);
      assert.equal(outfit.key, `outfit:${theme}:${id}`);
      assert.equal(outfit.defaultPrompt, text, `${theme}/${id}`);
      assert.doesNotMatch(text, /岁|年龄|年纪|少女|大姐姐|青春|成熟|熟女|少妇|熟妇|御姐|风韵|幼|童/, `${theme}/${id}`);
      if (TALL.includes(id)) {
        assert.match(text, /身材高挑修长、上围(?:极为)?丰满/, `${theme}/${id}`);
        assert.doesNotMatch(text, /娇小/, `${theme}/${id}`);
      } else assert.ok(text.endsWith('身材娇小纤细'), `${theme}/${id}`);
    }
  }
  assert.equal(m.readerOutfit('cafe', 'victoria2').key, 'outfit:cafe:victoria1');
  assert.equal(m.readerOutfit('summer', '没有这套').key, 'outfit:summer:default');
  assert.equal(m.readerOutfit('奇怪主题', 'cold_look').defaultPrompt, upstream.cafe.cold_look);
  assert.match(m.readerOutfit('cafe', 'classic').defaultPrompt, /胸部大小恰到好处，是可以被手掌握住的程度/);
  assert.match(m.readerOutfit('summer', 'classic').defaultPrompt, /宽檐编织草帽/);
  assert.match(m.readerOutfit('ink', 'cold_look').defaultPrompt, /银色尖顶冰晶皇冠/);
  assert.match(m.readerOutfit('ink', 'white_hoodie').defaultPrompt, /深邃星空蓝.*高侧马尾.*黑色空心三角形发夹/);
  assert.match(m.readerOutfit('cafe', 'nailong_pajama').defaultPrompt, /鹅黄色（金黄色）.*淡绿底黑瞳圆眼.*一字.*奶白色椭圆形肚皮/);
  assert.match(m.readerOutfit('summer', 'nailong_pajama').defaultPrompt, /鹅黄色（金黄色）.*椭圆形镂空露出肚脐.*无袖齐肘白色抽绳短款奶蛙连帽披肩斗篷.*淡绿底黑瞳椭圆蛙眼/);
  assert.match(m.readerOutfit('ink', 'nailong_pajama').defaultPrompt, /奶油鹅黄色立领无袖高开叉修身短旗袍.*明黄色奶蛙小圆帽/);
});

function exprTable(prompt) {
  const lines = prompt.split(/\r?\n/), at = lines.findIndex((line) => /^\s*表情表:\s*$/.test(line));
  if (at < 0) return null;
  const ids = [];
  for (let i = at + 1; i < lines.length && /^ {8}\S/.test(lines[i]); i++) for (const m of lines[i].matchAll(/(?:^|\s)(\d{1,2})(?=[^\d\s])/g)) ids.push(Number(m[1]));
  return ids;
}

test('正文提示词全人格与黑幕各阶段共用精简 1–47 序号表；示例都带表内序号', async () => {
  const stat = (extra = {}) => ({ READER: { 地点: '旧书店', 进度: 0, 命运点数: 120, 关系列表: {}, 任务列表: {}, 主角: { 技能: { 故事的主人: {} }, 状态效果: {} }, ...extra } });
  const target = { 同伴: { 好感度: 80, 生命值: { 当前: 5 } } };
  const cases = [
    ['读者', { dream_persona: 'reader' }, stat(), ALL_IDS],
    ['读者 · 高挑丰满形象', { dream_persona: 'reader', dream_appearance: 'white_mohair' }, stat(), ALL_IDS],
    ['心爱的少女', { dream_persona: 'shoujo' }, stat(), ALL_IDS],
    ['开朗的少女', { dream_persona: 'genki', dream_appearance: 'jacket_work' }, stat(), ALL_IDS],
    ['怪人', { dream_persona: 'weirdo' }, stat(), ALL_IDS],
    ['黑幕 · 面具期（温柔的少女）', { dream_persona: 'kuromaku' }, stat(), ALL_IDS, 'masked'],
    ['黑幕 · 摘面具后', { dream_persona: 'kuromaku' }, stat({ 关系列表: target }), ALL_IDS, 'unmasked'],
    ['黑幕 · 屈服', { dream_persona: 'kuromaku' }, stat(), ALL_IDS, 'submitted'],
    ['黑幕 · 投降', { dream_persona: 'kuromaku', dream_appearance: 'cold_look' }, stat(), ALL_IDS, 'defeated'],
  ];
  for (const [name, local, data, want, phase] of cases) {
    const h = promptHost({ local, stat: data, phase });
    try {
      const { core } = await h.runtime.render();
      assert.deepEqual(exprTable(core), want, name);
      assert.match(core, /格式: <dream=序号>/, name + '：通用版总是要求写序号');
      assert.doesNotMatch(core, /<dream>/, name + '：没有不带序号的示例');
      for (const m of core.matchAll(/<dream=(\d+)>/g)) assert.ok(want.includes(Number(m[1])), `${name}：示例 <dream=${m[1]}> 在表内`);
      assert.deepEqual(h.errors, [], name);
    } finally { h.runtime.dispose(); }
  }
});

test('Reader-II 前端表情图床接管 1–47 全量立绘与头像（含 1 号常态），缺失或失败时无缝回退基准图', async () => {
  const { transformUpstream } = await import('../build/controller.mjs');
  const parts = transformUpstream();
  const baseUrl = 'https://reader-expr.pages.dev/';
  const manifests = {
    [`${baseUrl}assets/ui/expr/summer/nailong_pajama/manifest.json`]: {
      schema: 1, theme: 'summer', appearance: 'nailong_pajama',
      standing: { '1': '001_neutral.1111aaaa.webp', '8': '008_blush_hard.2222bbbb.webp', '48': '048_bad.3333cccc.webp' },
      avatar: { '1': '001_neutral.4444dddd.webp', '8': '008_blush_hard.5555eeee.webp' },
    },
    [`${baseUrl}assets/ui/expr/cafe/classic/manifest.json`]: {
      schema: 1, theme: 'cafe', appearance: 'classic',
      standing: { '2': '002_smile.6666ffff.webp' },
      avatar: { '2': '002_smile.7777aaaa.webp' },
    },
  };
  const loadedUrls = [];
  class FakeImage {
    set src(url) {
      this._src = url;
      loadedUrls.push(url);
      queueMicrotask(() => this.onload?.());
    }
    get src() { return this._src; }
  }
  const win = {
    setTimeout, clearTimeout, Image: FakeImage,
    fetch: async (url) => manifests[url] ? { ok: true, json: async () => manifests[url] } : { ok: false, status: 404 },
    location: { href: 'https://example.test/' },
  };
  win.window = win;
  win.parent = win;
  win.globalThis = win;
  const ctx = vm.createContext(win);
  vm.runInContext(parts.catalog + '\n;\n' + parts.ui, ctx, { filename: 'reader-ui.generic.js' });
  const ui = ctx.window.ReaderUI;

  const manifest = await ui.loadExprManifest('summer', 'nailong_pajama');
  assert.equal(manifest.standing['1'], '001_neutral.1111aaaa.webp', '1 号常态立绘被清单接纳');
  assert.equal(manifest.avatar['1'], '001_neutral.4444dddd.webp', '1 号常态头像被清单接纳');
  assert.equal(manifest.standing['48'], undefined, '越界序号 48 仍被过滤');

  const s1 = await ui.loadExprAsset('summer', 'nailong_pajama', 'standing', 1);
  assert.equal(s1, `${baseUrl}assets/ui/expr/summer/nailong_pajama/standing/001_neutral.1111aaaa.webp`);
  const a1 = await ui.loadExprAsset('summer', 'nailong_pajama', 'avatar', 1);
  assert.equal(a1, `${baseUrl}assets/ui/expr/summer/nailong_pajama/avatar/001_neutral.4444dddd.webp`);

  let refreshed = 0;
  assert.equal(ui.exprArt('summer', 'nailong_pajama', 'avatar', 8, () => { refreshed += 1; }), '');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(refreshed, 1, '8 号头像加载完回调 refresh');
  assert.equal(ui.exprArt('summer', 'nailong_pajama', 'avatar', 8), `${baseUrl}assets/ui/expr/summer/nailong_pajama/avatar/008_blush_hard.5555eeee.webp`);
  assert.equal(ui.exprArt('summer', 'nailong_pajama', 'avatar', 1), `${baseUrl}assets/ui/expr/summer/nailong_pajama/avatar/001_neutral.4444dddd.webp`);

  const letter1 = ui.letterArt('summer', 'nailong_pajama', undefined, 1);
  assert.equal(letter1.avatar, `${baseUrl}assets/ui/expr/summer/nailong_pajama/avatar/001_neutral.4444dddd.webp`, '1 号常态轻信直接用新头像');

  // 清单缺少 1 号时无缝回退到上游基准图
  const fallback1 = await ui.loadExprAsset('cafe', 'classic', 'standing', 1);
  assert.match(fallback1, /^https:\/\/adirm007\.github\.io\/reader\/assets\/ui\/cafe\/standing-classic\.[0-9a-f]{8}\.webp$/);

  // 旧版控制器 dreamExprArt 不再拦截 1 号常态
  assert.match(parts.legacy, /function dreamExprArt\([^)]*\)\{[^}]*if\(id<1\)return '';/);
});
