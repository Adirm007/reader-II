// 提示词模板（交接 0.9）：更新规则、读者核心、变量列表三份 EJS 在构建时编译成函数，随扩展包走，
// 由 src/reader-prompt.js 在每次生成前渲染并注入。模板本身仍由 build/worldbook.mjs 从上游世界书变换而来。
// 好处：不用再装世界书，也不依赖提示词模板（ST-Prompt-Template）来执行 EJS。
import { buildWorldbook, ENTRY_NAMES, ejsSource, assertEjs } from './worldbook.mjs';

export const PROMPTS_MODULE = 'reader-prompts';
export const PROMPT_NAMES = ['rules', 'core', 'list'];

export function promptTemplates({ version = 'dev' } = {}) {
  const built = buildWorldbook({ version });
  const entries = Object.values(built.json.entries);
  const templates = {};
  for (const name of PROMPT_NAMES) {
    const entry = entries.find((item) => item.comment === ENTRY_NAMES[name]);
    if (!entry) throw new Error(`世界书变换里没有条目 ${ENTRY_NAMES[name]}`);
    templates[name] = assertEjs(entry.content, name);
  }
  return { templates, upstreamVersion: built.upstreamVersion, upstreamLines: built.upstreamLines };
}

// 生成的模块不能用严格模式：编译出的模板靠 with (locals) 取宿主函数（getvar 等）。
export function promptsModule(templates) {
  // 正文与助手共用上游的人格和主题装扮原文。
  const start = templates.core.indexOf("<% if (_persona_mode === 'kuromaku' && _dream_black_profile && _dream_black_ending === 'confessed') { %>");
  const end = templates.core.indexOf("<%\nlet _dreamAppearance", start);
  if (start < 0 || end < 0) throw new Error('读者核心里找不到可编辑的人格段落');
  const profile = templates.core.slice(start, end);
  const appearanceEnd = templates.core.indexOf("<% if (_persona_mode === 'custom') { %>\n        书信风格:", end);
  const themeOutfits = templates.core.match(/let _dream_theme_outfits = (\{[\s\S]*?\n\});/);
  if (appearanceEnd < 0 || !themeOutfits) throw new Error('读者核心里找不到主题装扮或外貌段落');
  const outfits = JSON.parse(themeOutfits[1]);
  // 上游三个主题（含咖啡馆）共用同一张装扮表，主形象与 IF 形象都从这里取：七套娇小纤细身材、五套高挑修长且上围丰满身材。
  // 每个主题都要有同样的 12 套，正文与夜梦助手（modules.readerOutfit）读的是同一份原文。
  const outfitIds = Object.keys(outfits.cafe || {});
  if (outfitIds.length !== 12) throw new Error('读者核心的装扮表应有咖啡馆 12 套');
  for (const theme of ['cafe', 'summer', 'ink']) {
    const table = outfits[theme];
    if (!table || JSON.stringify(Object.keys(table)) !== JSON.stringify(outfitIds)) throw new Error('主题装扮表与咖啡馆的形象不一致：' + theme);
    for (const id of outfitIds) if (typeof table[id] !== 'string' || !table[id].startsWith('根据观察方式的不同有不同的形象')) throw new Error(`装扮文案格式不对：${theme}/${id}`);
  }
  const theme = templates.core.match(/let _dream_theme_value =[^\n]*\n[\s\S]*?let _dream_letter_limit_re =[^\n]+/);
  if (!theme) throw new Error('读者核心里找不到主题和来信设置');
  const personaExpr = [
    "<%_ if (_persona_mode === 'kuromaku' && _dream_black_profile && _dream_black_ending === 'confessed') { _%>",
    "<%- _dream_inject_persona_extra(_dream_profile_text('confessedPersona')) %>",
    "<% if (!_dream_letter_limit_off) { %>  行为约束补充: 非面对面交流时，一天只会主动给<user>发一封信件",
    "<% } %>",
    "<%_ } else if (_persona_mode === 'kuromaku' && _dream_black_profile && _dream_black_cursed) { _%>",
    "<%- _dream_inject_persona_extra(_dream_profile_text('cursedPersona')) %>",
    "<% if (!_dream_letter_limit_off) { %>  行为约束补充: 非面对面交流时，一天只会主动给<user>发一封信件",
    "<% } %>",
    "<%_ } else if (_persona_mode === 'kuromaku' && _dream_black_profile) { _%>",
    "<%- _dream_inject_persona_extra(_dream_profile_text('persona')) %>",
    "<% if (!_dream_letter_limit_off) { %>  行为约束补充: 非面对面交流时，一天只会主动给<user>发一封信件",
    "<% } %>",
    "<%_ } else { _%>",
    "<%- _dream_inject_persona_extra((typeof getPersonaPrompt === 'function' && getPersonaPrompt(_persona_mode)) || defaultPersonaPrompt(_persona_mode, _custom_persona, getLocalVar)) %>",
    "<%_ } _%>",
  ].join('\n');
  const source = { ...templates, core: templates.core.slice(0, start)
    + personaExpr
    + "\n\n         此刻形象: <%- ((typeof getAppearancePrompt === 'function' && getAppearancePrompt(_persona_mode)) || (_persona_mode === 'custom' && _custom_text('appearance', '')) || readerOutfit(_dream_theme, getLocalVar('dream_appearance')).defaultPrompt) + _dream_extra_app_inline %>\n\n"
    + templates.core.slice(appearanceEnd) };
  source.core = source.core.replace(themeOutfits[0], 'let _dream_theme_outfits = outfits;');
  const body = PROMPT_NAMES.map((name) => `    ${JSON.stringify(name)}: async function (locals, __esc) {\n${ejsSource(source[name])}\n    }`).join(',\n');
  return [
    '(function (root) {',
    '  /* 构建生成（node build.mjs），不要手改：提示词模板（更新规则、读者核心、变量列表）编译成的函数，reader-prompt.js 渲染。',
    '   * 这一段不用严格模式：模板靠 with (locals) 取宿主函数。源头是 build/worldbook.mjs（上游世界书的变换）。 */',
    '  var modules = root.__ReaderIIModules = root.__ReaderIIModules || {};',
    '  var outfits = ' + JSON.stringify(outfits) + ';',
    '  function readerOutfit(theme, id) {',
    '    if (theme !== "ink" && theme !== "summer") theme = "cafe";',
    '    if (id === "victoria2") id = "victoria1";',
    '    if (!Object.prototype.hasOwnProperty.call(outfits[theme], id)) id = "default";',
    '    return { key: "outfit:" + theme + ":" + id, defaultPrompt: outfits[theme][id] };',
    '  }',
    '  modules.readerOutfit = readerOutfit;',
    '  function defaultPersonaPrompt(id, custom, getLocalVar) {',
    theme[0],
    '    function field(key, fallback) { var s = custom && custom[key]; return typeof s === "string" && s.trim() ? s.trim() : fallback; }',
    '    var locals = { _persona_mode: id, _custom_system_name: field("systemName", field("name", "")), _custom_text: field, _dream_black_profile: null, _dream_black_cursed: false, _dream_black_ending: "", _dream_extra_pers_inline: "", _dream_profile_text: function () { return ""; }, _dream_inject_persona_extra: function (t) { return t; }, _dream_open: function (n) { return "<dream=" + n + ">"; } };',
    ejsSource(profile),
    '  }',
    '  modules.defaultReaderPersonaPrompt = defaultPersonaPrompt;',
    '  modules.READER_PROMPT_TEMPLATES = {',
    body,
    '  };',
    "})(typeof globalThis !== 'undefined' ? globalThis : window);",
  ].join('\n');
}
