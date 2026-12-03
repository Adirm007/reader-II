/* DREAM_EXPR_CATALOG_BEGIN */
// 表情差分目录：来信标签 dream=序号 的全项目唯一序号表与解析。常驻控制器、轻信、新老前端、
// core-runtime.mjs 与 tools/export_expr_assets.py 都读这一份（构建时原样内联，不另抄一份）。
// 序号 1–47 全局唯一并写进聊天记录：全人格共用同一张精简高辨识度表（1–21 纯表情，22–47 标志动作与书本/Pocky）。
// 1 = 平静，即各形象的基准立绘/头像；非法、越界、缺图的序号一律退回 1。
// 这段会进酒馆正则的替换文本：不要写美元符号加数字、双花括号宏或脚本结束标签，标签名用拼接写出。
var ReaderExprCatalog = (function () {
  'use strict';
  var KEYS = [
    "neutral", "smile", "gentle_closed", "happy", "blissful", "affectionate", "shy", "blush_hard", "aroused", "surprised",
    "shocked", "worried", "sad", "teary", "crying", "bittersweet", "pout", "deadpan", "sleepy", "nervous",
    "smirk",
    "laugh", "proud", "curious", "thinking", "realize", "flirt", "peek_shy", "invite", "wave", "pray",
    "cheer", "awkward", "steam_overload", "thumbs_up", "comic_shock", "wink_peace", "point_declare", "crossed_pout", "panic_wave", "starry_beg",
    "manic_peace", "tantrum", "hand_out", "reading", "book_peek", "pocky"
  ];
  var MAX = KEYS.length;
  // 号段：1–21 纯面部表情（T1），22–47 标志动作与书本/Pocky（T2），所有人格共用。
  var RANGES = {"face": [1, 21], "pose": [22, 47]};
  var TAG = 'dream';
  // 与正则 findRegex 同一写法：序号组可省（旧信），允许 = 两侧空格，正文不跨信，兼容漏写斜杠的闭合标签。
  var SOURCE = '<' + TAG + '(?:\\s*=\\s*(\\d{1,3}))?\\s*>「?((?:[^<]|<(?!\\/?' + TAG + '\\b))*?)」?(?:<\\/' + TAG + '>|<' + TAG + '>)';
  // 官方来信正则全文。表情差分之前的官方正则只有正文一组；旧版「检查更新」只换替换文本、保留匹配规则，
  // 新替换文本按「序号、正文」两组取值，第二组于是拿到匹配位置，信里只剩一串数字。
  // 更新器见到官方写法（新旧任一）时连匹配规则一起换；玩家自己改过的匹配规则不动。
  var FIND_REGEX = '/' + SOURCE + '/gi';
  var LEGACY_FIND_REGEXES = Object.freeze(['/<' + TAG + '>「?((?:[^<]|<(?!' + TAG + '\\b|\\/' + TAG + '>))*?)」?<\\/' + TAG + '>/g']);
  var EXPR_KEYS = {};
  for (var index = 0; index < MAX; index++) EXPR_KEYS[index + 1] = KEYS[index];
  Object.freeze(EXPR_KEYS);

  /** 只认 1–47 的整数（或纯数字串），其余一律 1。 */
  function normalizeExprId(raw) {
    var n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\s*\d{1,3}\s*$/.test(raw) ? Number(raw) : NaN;
    return Number.isInteger(n) && n >= 1 && n <= MAX ? n : 1;
  }
  function dreamRegex() { return new RegExp(SOURCE, 'gi'); }
  /** 表情差分之前的官方单组来信正则（逐字比较）。 */
  function isLegacyFind(text) { return typeof text === 'string' && LEGACY_FIND_REGEXES.indexOf(text) >= 0; }
  /** 官方来信正则，新旧任一版。 */
  function isOfficialFind(text) { return text === FIND_REGEX || isLegacyFind(text); }
  /** 序号插槽里是不是序号：空或 1–3 位数字。单组旧规则会把整封信放进这里。 */
  function isExprSlot(text) { return typeof text === 'string' && /^\s*\d{0,3}\s*$/.test(text); }
  /** 一段正文里每封信的序号，按出现顺序；旧版无序号的信记为 1。 */
  function extractExprIdsFromText(text) {
    var out = [];
    if (typeof text !== 'string' || text.indexOf('<') < 0) return out;
    var re = dreamRegex(), match;
    while ((match = re.exec(text)) !== null) out.push(normalizeExprId(match[1] || ''));
    return out;
  }
  /** 最后一封信的序号；没有信时为 null。 */
  function extractLastExprFromText(text) {
    var list = extractExprIdsFromText(text);
    return list.length ? list[list.length - 1] : null;
  }
  /** 从聊天末尾往前找最近一条非用户消息里的最后一封信；整场都没有信时为 1。 */
  function latestFromChat(chat) {
    if (!chat || typeof chat.length !== 'number') return 1;
    for (var at = chat.length - 1; at >= 0; at--) {
      var message = chat[at];
      if (!message || message.is_user === true || message.is_system === true) continue;
      var found = extractLastExprFromText(typeof message.mes === 'string' ? message.mes : '');
      if (found !== null) return found;
    }
    return 1;
  }
  /** 取图用的序号：规范化到 1–47，所有形象均完整支持全量序号。 */
  function forAppearance(raw) { return normalizeExprId(raw); }
  function exprKey(raw) { return EXPR_KEYS[normalizeExprId(raw)]; }
  /** 差分文件名的前半段，例如 2 -> 002_smile（后面接 .<sha8>.webp）。 */
  function fileStem(raw) { var n = normalizeExprId(raw); return ('00' + n).slice(-3) + '_' + EXPR_KEYS[n]; }

  return Object.freeze({
    schema: 1,
    max: MAX,
    EXPR_KEYS: EXPR_KEYS,
    ranges: RANGES,
    source: SOURCE,
    findRegex: FIND_REGEX,
    legacyFindRegexes: LEGACY_FIND_REGEXES,
    dreamRegex: dreamRegex,
    isLegacyFind: isLegacyFind,
    isOfficialFind: isOfficialFind,
    isExprSlot: isExprSlot,
    normalizeExprId: normalizeExprId,
    extractExprIdsFromText: extractExprIdsFromText,
    extractLastExprFromText: extractLastExprFromText,
    latestFromChat: latestFromChat,
    forAppearance: forAppearance,
    exprKey: exprKey,
    fileStem: fileStem
  });
})();
/* DREAM_EXPR_CATALOG_END */
