#!/usr/bin/env node
/*
 * Reader-II 构建。只用 Node 标准库。
 *
 *   node build.mjs            构建扩展包，写进 dist/
 *   node build.mjs --check    只做检查，不写文件
 *
 * 浏览器里的功能在 dist/reader-ii.ext.js（由 index.js 在酒馆就绪后加载）：
 *   语义层（七槽路由、经济、事件）、常驻壳与读者控制器资源（大厅、轻信、抽卡；gzip + base64）、
 *   提示词模板（编译成函数）、记忆、夜梦助手（Agent 内核）、分卷导演与面板。
 *   随包内联的默认资料（reader-defaults）：导演两份 Skill（总导演 / 场记）的内置正文与通用角色条目模板，离线时也读得到。
 * 4.1 之前另有「卡内组件」（酒馆助手脚本、世界书、三条正则的 JSON）与 CDN 加载器，现在都并进了扩展（交接 0.9）。
 * dist/reader-ii-companion.zip 单独供用户下载；发布清单记录两个文件的 SHA-256。
 * 版本号只有一个来源：manifest.json 的 version（语义化版本），构建把它写进 modules.BUILD_VERSION。
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import vm from 'node:vm';
import { transformUpstream, jsLiteral, loadGenericTemplate } from './build/controller.mjs';
import { assertNoMacro } from './build/lib.mjs';
import { companionZip } from './build/companion-zip.mjs';
import { promptTemplates, promptsModule, PROMPTS_MODULE } from './build/prompts.mjs';
import { REVIVE_EVENT } from './build/worldbook.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');

/* 读者控制器资源包、提示词模板与随包默认资料由构建生成，不是源文件。 */
export const ASSETS_MODULE = 'reader-assets';
export { PROMPTS_MODULE };
export const DEFAULTS_MODULE = 'reader-defaults';
/* 表情差分目录（上游 source/expr-catalog.js 原样包进来）：壳按序号找大厅立绘、提示词与显示钩子共用一条来信正则。 */
export const EXPR_MODULE = 'reader-expr';
/* 新单人格黑幕的定稿文案与四份后台提示词（kuromaku/），src/kuromaku-copy.js 读它。 */
export const KUROMAKU_MODULE = 'reader-kuromaku-text';
const GENERATED_MODULES = new Set([ASSETS_MODULE, PROMPTS_MODULE, DEFAULTS_MODULE, EXPR_MODULE, KUROMAKU_MODULE]);

/* 顺序即依赖顺序：后面的模块在加载期会用到前面的。 */
export const CORE_MODULES = [
  'src/reader-env.js', 'src/reader-host-kit.js', 'src/reader-native-host.js', 'src/reader-llm-stream.js', 'src/reader-agent-transport.js',
  'src/reader-media.js', 'src/reader-task-models.js', 'src/reader-schema-dialect.js', 'src/reader-llm-gateway.js',
  /* 语义层 */
  'src/reader-mvu-guard.js', 'src/reader-runtime-store.js', 'src/reader-economy.js', 'src/reader-host-adapter.js',
  'src/reader-semantic-codec.js', 'src/reader-semantic-router.js', 'src/reader-character-scan.js',
  'src/reader-adaptation-llm.js', 'src/reader-event-parser.js', 'src/reader-ui-bridge.js', 'src/reader-auto-adapt.js', 'src/reader-lwb-host.js',
  /* 读者界面与提示词 */
  EXPR_MODULE, ASSETS_MODULE, PROMPTS_MODULE, KUROMAKU_MODULE, 'src/kuromaku-copy.js', 'src/reader-shell.js', 'src/reader-prompt-placement.js', 'src/reader-prompt.js', 'src/reader-core.js',
];
export const AGENT_MODULES = [
  'src/reader-memory.js',
  'src/agent/kernel.js', 'src/agent/jobs.js', 'src/agent/store.js', 'src/agent/protocol.js', 'src/agent/permissions.js', 'src/agent/vfs.js', 'src/agent/providers.js', 'src/agent/tools.js',
  'src/agent/net.js', 'src/agent/web.js', 'src/agent/device.js', 'src/agent/mcp.js', 'src/agent/connectors.js', DEFAULTS_MODULE, 'src/agent/skills.js',
  'src/agent/legacy-tools.js', 'src/agent/personas.js', 'src/agent/tool-exec.js', 'src/agent/assistant-space.js', 'src/agent/outcome-task.js', 'src/agent/outcome-packs.js', 'src/agent/outcome-replies.js', 'src/agent/outcomes.js', 'src/agent/agent.js', 'src/agent/updates.js',
  /* 分卷导演（助手的子能力，不随「这张卡」的开关走）：纯逻辑 → 世界书建档 → 运行器。 */
  'src/agent/turns.js', 'src/agent/director-core.js', 'src/agent/director-wb.js', 'src/agent/agent-loop.js', 'src/agent/director.js', 'src/agent/director-skill.js',
  'src/agent/skill-copy.js', 'src/agent/skill-expr.js', 'src/agent/skill-schema.js',
  'src/agent/skill-packages.js', 'src/agent/skill-events.js', 'src/agent/skill-scheduler.js', 'src/agent/skill-replies.js', 'src/agent/skill-steps.js', 'src/agent/skill-runtime.js', 'src/agent/skill-entries.js',
  'src/agent/ui-theme.js', 'src/agent/ui-net.js', 'src/agent/ui-connectors.js', 'src/agent/ui-models.js', 'src/agent/ui-guide.js',
  'src/agent/ui-float.js', 'src/agent/ui-controls.js', 'src/agent/ui-spoiler.js', 'src/agent/ui-director.js', 'src/agent/ui-skills.js', 'src/agent/ui.js',
  'src/agent/ui-packs.js', 'src/agent/kuromaku.js', 'src/agent/ui-kuromaku.js', 'src/agent/boot.js',
];
export const EXT_MODULES = [...CORE_MODULES, ...AGENT_MODULES];

function syntax(code, filename) {
  try { new vm.Script(code, { filename }); }
  catch (error) { throw new Error(`${filename} 语法错误：${error.message}`); }
  return code;
}

const banner = (version, what) => `/*! Reader-II ${version} · ${what} · https://github.com/Adirm007/reader-II · 许可见 LICENSE */\n`;

/* 版本号写进模块表：ReaderII.version、ReaderCore.version 与检查更新都取它。 */
export function versionModule(version) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`manifest.json 的版本号不是语义化版本：${version}`);
  return `(function (root) { (root.__ReaderIIModules = root.__ReaderIIModules || {}).BUILD_VERSION = ${JSON.stringify(version)}; })(typeof globalThis !== 'undefined' ? globalThis : window);\n`;
}

const partMarker = (kind, name) => `/* ==== Reader-II ${kind}：${name} ==== */`;

/* ---------- 读者控制器资源包 ---------- */

/* 控制器 iframe 里的脚本，顺序见 build/controller.mjs 开头（交接 4.4）：prelude 最先，reader-ui-switch 最后；
 * 抽卡包排在 ReaderTransactions 之后（它要用控制器窗口上的 ReaderTransactions，上游有同样的约束）。 */
export function controllerParts(parts) {
  return [
    ['expr-catalog.js', parts.catalog],
    ['controller-prelude.js', parts.prelude],
    ['src/controller/reader-transactions-generic.js', assertNoMacro(read('src/controller/reader-transactions-generic.js'), 'reader-transactions-generic.js')],
    ['generated/reader-gacha.generic.js', read('generated/reader-gacha.generic.js')],
    ['reader-ui.js', parts.ui],
    ['booksea-album.js', parts.album],
    ['extra-settings.js', parts.extraSettings],
    ['legacy-reader.js', parts.legacy],
    ['template-system.js', parts.templates],
    ['controller-adapter.js', parts.adapter],
    ['src/controller/generic-hooks.js', assertNoMacro(parts.hooks, 'generic-hooks.js')],
    ['reader-ui-switch.js', parts.uiSwitch],
  ];
}

/* 各段之间加分号：前一段没以分号结尾时，下一段开头的括号不会被当成函数调用。 */
export function buildController(parts) {
  const code = controllerParts(parts).map(([name, source]) => `${partMarker('控制器', name)}\n${source.trim()}\n;`).join('\n');
  return syntax(code, 'reader-controller.generic.js');
}

/* 资源包：字段与 transformUpstream() 同名，壳（reader-shell.js 的 checkAssets）按这些字段取用。 */
export function buildAssets(parts, version) {
  const controller = buildController(parts);
  syntax(parts.letterScript, 'letter.generic.js');
  /* 壳把 letterScript 放进 <script>、样式放进 <style>（都在 srcdoc 里）：不能提前结束标签。 */
  if (/<\/script/i.test(parts.letterScript)) throw new Error('letter.js 里有 </script，会提前结束轻信页的脚本');
  for (const [label, css] of [['控制器样式', parts.css], ['轻信样式', parts.letterViews.current.css]]) {
    if (/<\/style/i.test(css)) throw new Error(`${label}里有 </style`);
  }
  /* letterViews.legacy 壳用不到：旧版视图已嵌在 letterScript 里，省掉约 80 KB 重复的 CSS。 */
  return { version, css: parts.css, body: parts.body, controller, letterViews: { current: parts.letterViews.current }, letterScript: parts.letterScript };
}

/* gzip 头里不带时间戳，同样的输入得到同样的产物。 */
export const packAssets = (assets) => gzipSync(Buffer.from(JSON.stringify(assets), 'utf8'), { level: 9 }).toString('base64');

export function assetsModule(packed, version) {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(packed)) throw new Error('资源包不是 base64');
  return [
    '(function (root) {',
    "  'use strict';",
    '  /* 构建生成（node build.mjs），不要手改：读者控制器资源包，gzip + base64 的 JSON {version, css, body, controller, letterViews, letterScript}，由 reader-shell.js 解开。 */',
    '  var modules = root.__ReaderIIModules = root.__ReaderIIModules || {};',
    "  modules.READER_ASSETS_GZIP = '" + packed + "';",
    ...(version ? ['  modules.BUILD_VERSION = ' + JSON.stringify(version) + ';'] : []),
    "})(typeof globalThis !== 'undefined' ? globalThis : window);",
  ].join('\n');
}

/* ---------- 表情差分目录（reader-expr） ---------- */
export function exprModule() {
  const source = read('upstream/reader/source/expr-catalog.js');
  if (!/var ReaderExprCatalog = /.test(source)) throw new Error('upstream/reader/source/expr-catalog.js 里找不到 ReaderExprCatalog，请先同步上游');
  return [
    '(function (root) {',
    '  /* 构建生成（node build.mjs），不要手改：上游 source/expr-catalog.js 原样包进来，挂到 modules.ReaderExprCatalog。 */',
    source.trim(),
    '  var modules = root.__ReaderIIModules = root.__ReaderIIModules || {};',
    '  modules.ReaderExprCatalog = ReaderExprCatalog;',
    "})(typeof globalThis !== 'undefined' ? globalThis : window);",
  ].join('\n');
}

/* ---------- 新单人格黑幕的文案（reader-kuromaku-text） ---------- */
export const KUROMAKU_PROMPTS = ['planner', 'patrol', 'declaration_judge', 'instant_gate'];
/* kuromaku/文案.txt：「@@ 键名」起一段到下一个「@@ 」为止，段首段尾空行不算；第一个「@@ 」之前以「# 」开头的是注释。 */
export function parseKuromakuText(source) {
  const sections = {};
  let key = null, buffer = [];
  const flush = () => {
    if (key === null) return;
    while (buffer.length && !buffer[0].trim()) buffer.shift();
    while (buffer.length && !buffer[buffer.length - 1].trim()) buffer.pop();
    if (Object.prototype.hasOwnProperty.call(sections, key)) throw new Error('kuromaku/文案.txt 段名重复：' + key);
    sections[key] = buffer.join('\n');
  };
  for (const line of source.split('\n')) {
    const head = /^@@ (\S+)\s*$/.exec(line);
    if (head) { flush(); key = head[1]; buffer = []; continue; }
    if (key === null) { if (line.trim() && !line.startsWith('# ')) throw new Error('kuromaku/文案.txt 第一个段名之前只能是注释：' + line); continue; }
    buffer.push(line);
  }
  flush();
  return sections;
}
let kuromakuCode = null;
export function kuromakuModule() {
  if (kuromakuCode) return kuromakuCode;
  const value = {
    sections: parseKuromakuText(read('kuromaku/文案.txt')),
    prompts: Object.fromEntries(KUROMAKU_PROMPTS.map((name) => [name, read(`kuromaku/prompts/${name}.md`)])),
    reviveEvent: REVIVE_EVENT('kuromaku'),
  };
  for (const [name, body] of Object.entries(value.prompts)) {
    if (/\{\{|<%/.test(body)) throw new Error(`kuromaku/prompts/${name}.md 不能含酒馆宏或 EJS`);
  }
  const code = [
    '(function (root) {',
    "  'use strict';",
    '  /* 构建生成（node build.mjs），不要手改：新单人格黑幕的定稿文案与后台提示词。源头是 kuromaku/文案.txt 与 kuromaku/prompts/*.md。 */',
    '  var modules = root.__ReaderIIModules = root.__ReaderIIModules || {};',
    '  modules.KUROMAKU_TEXT = ' + jsLiteral(value) + ';',
    "})(typeof globalThis !== 'undefined' ? globalThis : window);",
  ].join('\n');
  /* 读回来逐字核对：转义出了岔子就在这里拦住。 */
  const sandbox = vm.createContext({});
  vm.runInContext(syntax(code, KUROMAKU_MODULE), sandbox);
  if (JSON.stringify(sandbox.__ReaderIIModules.KUROMAKU_TEXT) !== JSON.stringify(value)) throw new Error('黑幕文案内联之后与源文件不一致');
  kuromakuCode = code;
  return code;
}

/* ---------- 随包默认资料（reader-defaults） ---------- */

/*
 * 内联进扩展包的内置知识正文：名字 → 仓库里的文件。只收「功能本身要读」的那几份，
 * 其余内置知识仍按需从扩展目录取（src/agent/skills.js）。有了内联，离线、被墙、单文件加载时功能照常。
 * 导演的方法论是两份物理独立的 Skill，各管各的角色（名字与 src/agent/director-core.js 的 SKILL_NAMES 一致）：
 *   director-planner  总导演：编纲与结构重构
 *   director-patrol   场记：每轮巡检与简报
 * 运行时拿到的是「去掉 frontmatter 之后的原文」，不按标题切段，所以这里不核对标题，只核对两份都在、都有正文。
 */
export const INLINE_SKILLS = {
  'director-planner': 'knowledge/director-planner/SKILL.md',
  'director-patrol': 'knowledge/director-patrol/SKILL.md',
};

/* 一份内置 Skill 去掉 frontmatter 之后的正文（与 director-core.js 的 skillBody 同一口径）。 */
const skillBody = (text) => String(text).replace(/^---\n[\s\S]*?\n---[ \t]*(?:\n|$)/, '').trim();

/* 读一份要内联的内置 Skill：文件非空、frontmatter 里的名字与登记的一致、去掉 frontmatter 之后还有正文。 */
export function inlineSkill(name, text, file = name) {
  const source = String(text == null ? '' : text).replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  if (!source.trim()) throw new Error(`${file} 是空的`);
  const declared = /^---\n[\s\S]*?\n---/.exec(source);
  const named = declared && /^name:[ \t]*(.+)$/m.exec(declared[0]);
  if (!named || named[1].trim().replace(/^["']|["']$/g, '') !== name) throw new Error(`${file} 的 frontmatter 里应当写 name: ${name}`);
  if (!skillBody(source)) throw new Error(`${file} 只有 frontmatter，没有正文`);
  return source;
}

export function inlineDefaults() {
  const skills = {};
  for (const [name, file] of Object.entries(INLINE_SKILLS)) skills[name] = inlineSkill(name, read(file), file);
  /* 通用角色条目模板：与读者的条目模仿、抽卡的角色条目是同一份（模板/），形状照模板库里的一条模板。 */
  const { text, settings } = loadGenericTemplate();
  if (!text || !settings || !settings.id || !settings.output) throw new Error('通用角色条目模板不完整，无法内联');
  const template = {
    id: settings.id, name: settings.name, templateText: text, generationInstruction: settings.generationInstruction,
    entryNameRule: settings.entryNameRule, output: settings.output, builtin: true,
  };
  return { skills, template };
}

/* 不依赖上游变换，单独缓存：只打包 Agent 模块的测试不必为它等资源包。 */
let defaultsCode = null;
export function defaultsModule(defaults) {
  if (!defaults && defaultsCode) return defaultsCode;
  const value = defaults || inlineDefaults();
  /* jsLiteral 把 '<' 转义掉：正文里即使写了 </script，嵌进页面也不会提前结束脚本。 */
  const code = [
    '(function (root) {',
    "  'use strict';",
    '  /* 构建生成（node build.mjs），不要手改：随包内联的默认资料。源头是 ' + Object.values(INLINE_SKILLS).join('、') + ' 与 模板/通用角色条目模板.*。 */',
    '  var modules = root.__ReaderIIModules = root.__ReaderIIModules || {};',
    '  modules.READER_BUILTIN_SKILLS = ' + jsLiteral(value.skills) + ';',
    '  modules.SKILL_AUTHORING = ' + jsLiteral(inlineSkill('skill-authoring', read('knowledge/skill-authoring/SKILL.md'))) + ';',
    '  modules.READER_DEFAULT_ENTRY_TEMPLATE = ' + jsLiteral(value.template) + ';',
    "})(typeof globalThis !== 'undefined' ? globalThis : window);",
  ].join('\n');
  /* 内联之后跑一遍读回来：每份正文都得与源文件一字不差（转义出了岔子的话，在这里就拦住，不带进产物）。 */
  const sandbox = vm.createContext({});
  vm.runInContext(syntax(code, DEFAULTS_MODULE), sandbox);
  const inlined = sandbox.__ReaderIIModules.READER_BUILTIN_SKILLS;
  for (const [name, text] of Object.entries(value.skills)) {
    if (inlined[name] !== text) throw new Error(`内置 Skill「${name}」内联之后与源文件不一致`);
  }
  if (!defaults) defaultsCode = code;
  return code;
}

/* 生成模块的代码。变换上游要零点几秒，同一个进程里按版本缓存（测试会反复打包）。 */
const generatedCache = new Map();
export function generatedModules(version = JSON.parse(read('manifest.json')).version) {
  if (generatedCache.has(version)) return generatedCache.get(version);
  const assets = buildAssets(transformUpstream(), version);
  const packed = packAssets(assets);
  const prompts = promptTemplates({ version });
  const value = {
    assets, packed, prompts,
    code: { [ASSETS_MODULE]: assetsModule(packed, version), [PROMPTS_MODULE]: promptsModule(prompts.templates), [DEFAULTS_MODULE]: defaultsModule(), [EXPR_MODULE]: exprModule(), [KUROMAKU_MODULE]: kuromakuModule() },
  };
  generatedCache.set(version, value);
  return value;
}

/* 把模块按顺序拼起来；各模块之间加分号。generated 可以给出生成模块的替身（测试用假资源包时）。 */
export function bundle(files, generated) {
  let code = null;
  return files.map((file) => {
    let source;
    if (GENERATED_MODULES.has(file)) {
      if (generated && typeof generated[file] === 'string') source = generated[file];
      else if (file === DEFAULTS_MODULE) source = defaultsModule();
      else if (file === EXPR_MODULE) source = exprModule();
      else if (file === KUROMAKU_MODULE) source = kuromakuModule();
      else { code = code || generatedModules().code; source = code[file]; }
    } else source = read(file);
    syntax(source, file);
    return `${partMarker('模块', file)}\n${source.trim()}\n;`;
  }).join('\n');
}

export function extBundle(version) {
  return syntax(banner(version, '扩展包（语义层 + 读者界面 + 提示词 + 记忆 + 夜梦助手 + 分卷导演）') + versionModule(version) + bundle(EXT_MODULES, generatedModules(version).code) + '\n', 'dist/reader-ii.ext.js');
}

const json = (value) => JSON.stringify(value, null, 2) + '\n';
const kb = (text) => `${(Buffer.byteLength(text) / 1024).toFixed(1)} KB`;

/* ---------- 发布清单 ---------- */
export const MANIFEST_FILE = 'dist/reader-ii.manifest.json';
/* 与运行时相同：UTF-8，换行统一为 LF 后算 SHA-256。 */
export const textHash = (text) => createHash('sha256').update(String(text).replace(/\r\n/g, '\n'), 'utf8').digest('hex');

export function releaseManifest({ version, outputs }) {
  const files = {};
  for (const [file, data] of outputs) {
    files[file] = { sha256: Buffer.isBuffer(data) ? createHash('sha256').update(data).digest('hex') : textHash(data), bytes: Buffer.byteLength(data) };
  }
  return { format: 2, name: 'reader-ii', version, hash: 'SHA-256（文本使用 UTF-8 与 LF，ZIP 按原始字节）', files };
}

/* 4.1 之前的产物：卡内组件已并进扩展，构建时顺手清掉，免得仓库里留着过期的文件。 */
export const RETIRED_OUTPUTS = [
  'dist/reader-ii.script.json', 'dist/reader-ii.loader.json', 'dist/reader-ii.worldbook.json',
  'dist/reader-ii.regex.event-prompt.json', 'dist/reader-ii.regex.event-display.json', 'dist/reader-ii.regex.dream-render.json',
];

/* 源码和 ZIP 内的伴侣都使用 manifest.json 指定的版本。 */
export const PACKAGE_FILES = ['package.json', 'companion/package.json'];

export function syncPackageVersions(version, check = false) {
  const changed = [];
  for (const file of PACKAGE_FILES) {
    const data = JSON.parse(read(file));
    if (data.version === version) continue;
    if (check) throw new Error(`${file} 的版本号（${data.version}）与 manifest.json（${version}）不一致：先跑一次 node build.mjs`);
    data.version = version;
    writeFileSync(join(ROOT, file), JSON.stringify(data, null, 2) + '\n');
    changed.push(file);
  }
  return changed;
}

function main() {
  const manifest = JSON.parse(read('manifest.json'));
  const check = process.argv.includes('--check');
  for (const file of syncPackageVersions(manifest.version, check)) console.log(`${file}  版本号同步为 ${manifest.version}`);
  const generated = generatedModules(manifest.version);
  const ext = extBundle(manifest.version);
  const outputs = [
    ['dist/reader-ii.ext.js', ext, `${EXT_MODULES.length} 个模块；读者界面资源包 ${kb(generated.packed)}，提示词模板取自上游世界书 v${generated.prompts.upstreamVersion}`],
    ['dist/reader-ii-companion.zip', companionZip(ROOT), '后端伴侣安装包'],
  ];
  const release = releaseManifest({ version: manifest.version, outputs });
  outputs.push([MANIFEST_FILE, json(release), '发布清单']);
  const entry = 'index.js?v=' + manifest.version;
  if (manifest.js !== entry) {
    if (check) throw new Error('manifest.json 的入口与版本不一致，请先运行 node build.mjs');
    manifest.js = entry;
    writeFileSync(join(ROOT, 'manifest.json'), json(manifest));
  }
  if (!check) {
    mkdirSync(join(ROOT, 'dist'), { recursive: true });
    for (const [file, text] of outputs) writeFileSync(join(ROOT, file), text);
    for (const file of RETIRED_OUTPUTS) {
      if (!existsSync(join(ROOT, file))) continue;
      rmSync(join(ROOT, file));
      console.log(`${file}  已删除（卡内组件并进了扩展）`);
    }
  }
  for (const [file, text, note] of outputs) console.log(`${file}  ${kb(text)}  (${note})`);
  console.log(check ? `检查通过（没有写文件），版本 ${manifest.version}` : `版本 ${manifest.version}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
