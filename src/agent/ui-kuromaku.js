(function (root) {
  'use strict';

  /*
   * 黑幕的前端：挂在行为包前端宿主（ui-packs.js）上的原生渲染。平时只是一枚悬浮球，点开才是面板。
   *   面具期「童话茶会」（《爱丽丝梦游仙境》疯帽子的茶会，维多利亚绘本的调子）：球是一只金怀表，表盘上歪放着插了 10/6 价签的高礼帽；
   *     面板「书页茶席」是一页羊皮纸，深绿布面顶栏压烫金双线，只有长桌小景与温和的寄语，角落一个低调的「掀桌摊牌」（二次确认，确认卡画成一张红心牌）。
   *   对弈期「黑白棋盘」：球是棋盘上的黑王（屈服时倒下的是白王，完胜时倒下的是黑王），角标胜点；面板「黑幕的棋盘」——
   *     胜点刻度、当前棋局、待确认报价、封印式宣言、折叠的棋谱，「请求宣言」与「胜利宣言」；屈服 / 完胜时是终局卡与棋谱。
   * 显隐：Skill 页「面板显隐」（账号级，存黑幕自己的设置 panel）；只在当前聊天选了黑幕人格时出现。人格选了、但读者没启用 / 原版世界书过旧 /
   *   行为包停着时，球变灰、面板只读并说明原因（这几句措辞不含任何剧透字样，面具期也能显示）。
   * 只读 kuromaku.publicView() 的公开投影。用户要自定义外观时（ws:/skills/kuromaku-game/ui/），宿主改用沙箱前端，这里给它同一份公开投影与动作。
   */
  var modules = root.__ReaderIIModules = root.__ReaderIIModules || {};
  var NAME = 'kuromaku-game';
  var IDLE = { reader: 'panel.idle.reader', skew: 'panel.idle.skew', off: 'panel.idle.off' };
  var IDLE_FALLBACK = { reader: '这个聊天还没有启用读者，面板暂时只读。', skew: '读者世界书的版本较旧，更新到最新版后才能继续。', off: '后台行为包已关闭或暂停，面板暂时只读。' };

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }
  function n2(v) { return Math.round(v * 100) / 100; }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function clockText(at) { if (!at) return ''; var d = new Date(at); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
  function elapsedText(ms) { var s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? s + ' 秒' : Math.floor(s / 60) + ' 分 ' + pad2(s % 60) + ' 秒'; }

  /*
   * 面板顶上的工作状态（engine.work() 的公开投影，面具期的每一句由引擎换成中性说法）：
   *   后台在干活：「正在推演剧情（已思考 1,234 字）· 已用 23 秒」；失败：「上次失败：<原因>（14:02）」+ 重试；
   *   自动暂停：「后台已因连续失败暂停：<原因>」+ 重试；空闲：「空闲 · 上次：第 12 楼已整理（用时 41 秒）（14:05）」。
   */
  function workLine(w) {
    if (!w) return '';
    var at = w.at ? '（' + clockText(w.at) + '）' : '';
    if (w.state === 'running') return w.stage + ' · 已用 ' + elapsedText(Date.now() - (w.since || Date.now())) + (w.more ? '（另有 ' + w.more + ' 项在跑）' : '');
    if (w.state === 'paused') return '后台已因连续失败暂停' + (w.reason ? '：' + w.reason : '') + at;
    if (w.state === 'stopped') return '后台已停下（点重试接着来）' + at;
    if (w.state === 'failed') return '上次失败：' + w.reason + at;
    return w.last ? '空闲 · 上次：' + w.last + at : '空闲';
  }

  /* ---------- 画：怀表、礼帽、扑克、棋子 ---------- */

  /* 表盘刻度：圆心 (cx, cy)，从半径 r0 画到 r1，一圈 n 道。 */
  function spokes(cx, cy, r0, r1, n) {
    var d = '';
    for (var i = 0; i < n; i++) {
      var a = i * Math.PI * 2 / n - Math.PI / 2, c = Math.cos(a), s = Math.sin(a);
      d += 'M' + n2(cx + r0 * c) + ' ' + n2(cy + r0 * s) + 'L' + n2(cx + r1 * c) + ' ' + n2(cy + r1 * s);
    }
    return d;
  }

  /* 棋子剪影，都画在 32×40 的格子里，底座落在 y≈38。 */
  var KING = 'M15 1h2v3h3v2h-3v3.2c3.6.5 6 2.6 6 5.3 0 1.8-1.1 3.3-2.8 4.2L21 25H11l.8-6.3C10.1 17.8 9 16.3 9 14.5c0-2.7 2.4-4.8 6-5.3V6h-3V4h3z'
    + 'M10 25.5h12v2.6H10zM11.4 28.6h9.2L23 34H9zM7 34.6h18v4H7z';
  var KNIGHT = 'M9.5 34c.3-5.6 2.4-9 5.6-12.2-2.6.9-5 .9-6.6-.6-1.2-1.1-.9-2.9.6-4.2l5.4-5.3c.4-2.6 1.6-4.7 3.4-5.9l1 2.3c3.8.9 6.4 4.8 6.8 9.6.5 5.5-1.1 10.6-1.6 16.3z'
    + 'M7 34.6h18v4H7z';

  /* 扑克的四种花色，以原点为中心，约 10×10。 */
  var SPADE = 'M0-4.9C1.5-2.7 4.7-1.5 4.7 1.2 4.7 2.9 3.4 3.8 2.2 3.8 1.4 3.8.8 3.4.5 2.9L1.4 5H-1.4L-.5 2.9C-.8 3.4-1.4 3.8-2.2 3.8-3.4 3.8-4.7 2.9-4.7 1.2-4.7-1.5-1.5-2.7 0-4.9z';
  var HEART = 'M0 4.6-3.9.7C-5.4-.8-4.6-3.8-2.3-3.8-1.2-3.8-.5-3.1 0-2.3.5-3.1 1.2-3.8 2.3-3.8 4.6-3.8 5.4-.8 3.9.7z';
  var CLUB = 'M-1.95-2.5a1.95 1.95 0 1 0 3.9 0 1.95 1.95 0 1 0-3.9 0zM-4.2 1.1a1.95 1.95 0 1 0 3.9 0 1.95 1.95 0 1 0-3.9 0zM.3 1.1a1.95 1.95 0 1 0 3.9 0 1.95 1.95 0 1 0-3.9 0zM-.6 1.2-1.5 5h3l-.9-3.8z';
  var DIAMOND = 'M0-5 3.6 0 0 5-3.6 0z';
  var INK = '#2b2219', CARD_RED = '#a12a27';

  /* 寄语下的分隔饰物：黑桃、红心、梅花、方块一字排开。 */
  var SUITS_ICON = '<svg viewBox="0 0 50 11" aria-hidden="true" focusable="false">'
    + '<path transform="translate(5.5 5.5)" d="' + SPADE + '" fill="' + INK + '"/><path transform="translate(18.5 5.5)" d="' + HEART + '" fill="' + CARD_RED + '"/>'
    + '<path transform="translate(31.5 5.5)" d="' + CLUB + '" fill="' + INK + '"/><path transform="translate(44.5 5.5)" d="' + DIAMOND + '" fill="' + CARD_RED + '"/></svg>';
  /* 「掀桌摊牌」前面的两张摊开的牌。 */
  var CARDS_ICON = '<svg viewBox="0 0 14 12" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round">'
    + '<rect x="1.8" y="2" width="6.2" height="8.6" rx="1" transform="rotate(-12 4.9 6.3)"/><rect x="6" y="1.4" width="6.2" height="8.6" rx="1" transform="rotate(10 9.1 5.7)" fill="#f4ead2"/>'
    + '<path transform="translate(9.1 5.8) scale(.36)" d="' + HEART + '" fill="currentColor" stroke="none"/></svg>';
  var KING_ICON = '<svg viewBox="0 0 32 40" aria-hidden="true" focusable="false"><path d="' + KING + '" fill="currentColor"/></svg>';
  var KNIGHT_ICON = '<svg viewBox="0 0 32 40" aria-hidden="true" focusable="false"><path d="' + KNIGHT + '" fill="currentColor"/><circle cx="18.2" cy="12.4" r="1.1" fill="#fffdf7"/></svg>';
  /* 标题栏图标：歪戴的高礼帽剪影（currentColor），帽带用半透明的同色压一道。 */
  var TEA_ICON = '<svg viewBox="0 0 16 18" aria-hidden="true" focusable="false" fill="currentColor">'
    + '<g transform="rotate(-9 8 10)"><path d="M3.5 2.4C3.5 1.3 5.5.7 8 .7s4.5.6 4.5 1.7c-.5 2.6-.8 5-.8 6.9H4.3c0-1.9-.3-4.3-.8-6.9z"/>'
    + '<path d="M4.3 9.9h7.4v2H4.3z" opacity=".5"/>'
    + '<path d="M.7 11.3c.9.9 2.3 1.2 3.6 1.1h7.4c1.3.1 2.7-.2 3.6-1.1-.3 2.8-3.4 4.4-7.3 4.4S1 14.1.7 11.3z"/></g></svg>';

  /* 疯帽子的高礼帽，画在以帽子中心为原点的坐标里：帽顶 y≈-19.4，帽檐前沿 y≈10。帽带里插一张价签：big 时写着 10/6，小号只画两道墨痕。 */
  function topHat(fill, big) {
    var tag = big
      ? '<g transform="translate(4.6 -2.6) rotate(14)"><rect x="-6.2" y="-5" width="12.4" height="8.4" rx=".8" fill="#fbf5e4" stroke="#1c150f" stroke-width=".55"/>'
        + '<text x="0" y=".9" font-family="Georgia,Times,serif" font-size="5.1" font-style="italic" text-anchor="middle" fill="' + INK + '">10/6</text></g>'
      : '<g transform="translate(4.6 -2.4) rotate(14)"><rect x="-4.6" y="-4" width="9.2" height="6.8" rx=".7" fill="#fbf5e4" stroke="#1c150f" stroke-width=".6"/>'
        + '<path d="M-2.8-1.9h5.2M-2.8.2h3.4" stroke="' + INK + '" stroke-width=".8" stroke-linecap="round"/></g>';
    return '<path d="M-16.8 2.6C-15.5 12.4 15.5 12.4 16.8 2.6 13 5-13 5-16.8 2.6z" fill="#2a201a" stroke="#1c150f" stroke-width=".9" stroke-linejoin="round"/>'
      + '<path d="M-15.4 4.4C-12.4 9.6 12.4 9.6 15.4 4.4" fill="none" stroke="#7a6452" stroke-width=".8" stroke-linecap="round"/>'
      + '<path d="M-9.6-17C-8.4-10-8-3-8.9 4.2Q0 7.2 8.9 4.2C8-3 8.4-10 9.6-17A9.6 2.4 0 0 0-9.6-17z" fill="' + fill + '" stroke="#1c150f" stroke-width=".9" stroke-linejoin="round"/>'
      + '<ellipse cx="0" cy="-17" rx="9.6" ry="2.4" fill="#5d4c40" stroke="#1c150f" stroke-width=".9"/>'
      + '<path d="M-6.3-14.4C-5.6-9-5.4-4.6-5.9-1.8" fill="none" stroke="#fff" stroke-opacity=".16" stroke-width="1.6" stroke-linecap="round"/>'
      + tag
      + '<path d="M-8.75-1.2Q0 1.6 8.75-1.2L8.9 4.2Q0 7.2-8.9 4.2z" fill="' + CARD_RED + '" stroke="#1c150f" stroke-width=".9" stroke-linejoin="round"/>'
      + '<path d="M-8.3-.3Q0 2.4 8.3-.3" fill="none" stroke="#f0a49a" stroke-opacity=".5" stroke-width=".6"/>';
  }
  function gold(id) {
    return '<linearGradient id="' + id + '" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f0dc9c"/><stop offset=".42" stop-color="#c99f48"/><stop offset="1" stop-color="#86621f"/></linearGradient>';
  }
  function hatCloth(id) {
    return '<linearGradient id="' + id + '" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#5a4839"/><stop offset=".4" stop-color="#3a2d24"/><stop offset="1" stop-color="#241b15"/></linearGradient>';
  }

  /* 面具期的球：一只金怀表（表冠朝上），羊皮纸表盘上歪放着疯帽子的高礼帽，帽带里插着价签。 */
  var TEA_BALL = '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><defs>' + gold('rk-tb-gold') + hatCloth('rk-tb-hat')
    + '<radialGradient id="rk-tb-dial" cx="40%" cy="36%" r="70%"><stop offset="0" stop-color="#fdf8ea"/><stop offset=".7" stop-color="#f3e8cb"/><stop offset="1" stop-color="#e1cfa3"/></radialGradient></defs>'
    + '<circle cx="32" cy="4.4" r="2.8" fill="none" stroke="#7c5a1c" stroke-width="1.6"/>'
    + '<rect x="28.7" y="5.4" width="6.6" height="4.4" rx="1.1" fill="url(#rk-tb-gold)" stroke="#5e4416" stroke-width=".8"/>'
    + '<path d="M30.5 6.2v2.8M32 6.2v2.8M33.5 6.2v2.8" stroke="#5e4416" stroke-width=".5"/>'
    + '<circle cx="32" cy="35.6" r="27.4" fill="url(#rk-tb-gold)" stroke="#5e4416" stroke-width="1"/>'
    + '<circle cx="32" cy="35.6" r="24" fill="url(#rk-tb-dial)" stroke="#6e5220" stroke-width=".9"/>'
    + '<circle cx="32" cy="35.6" r="20.2" fill="none" stroke="#6e5220" stroke-opacity=".35" stroke-width=".5"/>'
    + '<path d="' + spokes(32, 35.6, 20.8, 22.8, 12) + '" stroke="#5a4318" stroke-width="1.1" stroke-linecap="round"/>'
    + '<ellipse cx="33" cy="47.8" rx="15.5" ry="2.6" fill="' + INK + '" opacity=".18"/>'
    + '<g transform="translate(32.4 36.8) rotate(-11)">' + topHat('url(#rk-tb-hat)', false) + '</g>'
    + '</svg>';

  /*
   * 面具期面板的小景：疯帽子茶会的长桌。左边一把褐釉茶壶，壶盖被睡鼠顶开一道缝；中间是插着 10/6 价签的高礼帽、
   * 停在六点的怀表（分针倒着转）、配不成套的杯碟；右边一瓶系着「DRINK ME」纸签的小瓶。天上飘两张牌，柴郡猫的笑时隐时现。
   * 会动的元素（.rk-steam / .rk-hand / .rk-grin）自己不带 transform 属性，要歪就包在外层 <g> 里。
   */
  var TEA_VIGNETTE = '<svg viewBox="0 0 280 118" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><defs>' + gold('rk-tv-gold') + hatCloth('rk-tv-hat')
    + '<linearGradient id="rk-tv-pot" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#b47e4f"/><stop offset=".5" stop-color="#8a5631"/><stop offset="1" stop-color="#5c381f"/></linearGradient>'
    + '<clipPath id="rk-tv-mouth"><path d="M199.6 25.2C212 30 238 30 252.6 23.8 247 42 206 43 199.6 25.2z"/></clipPath>'
    + '<linearGradient id="rk-tv-fadeg" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".1" stop-color="#fff"/><stop offset=".9" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>'
    + '<mask id="rk-tv-fade" maskUnits="userSpaceOnUse" x="0" y="0" width="280" height="118"><rect width="280" height="118" fill="url(#rk-tv-fadeg)"/></mask></defs>'
    /* 长桌：白麻桌布从桌面垂下来，下摆一道深绿滚边；两头像旧书插图那样淡出纸面。 */
    + '<g mask="url(#rk-tv-fade)"><path d="M0 86C70 80.5 210 80.5 280 86V112.4C210 106.9 70 106.9 0 112.4z" fill="#faf5e8"/>'
    + '<path d="M0 97.5C70 92 210 92 280 97.5V112.4C210 106.9 70 106.9 0 112.4z" fill="#eee4cc"/>'
    + '<g fill="none" stroke="' + INK + '" stroke-linecap="round"><path d="M0 86C70 80.5 210 80.5 280 86" stroke-opacity=".3" stroke-width=".8"/>'
    + '<path d="M0 97.5C70 92 210 92 280 97.5" stroke-opacity=".7" stroke-width="1.1"/>'
    + '<path d="M30 96.6c-.8 3.4.6 6.4-.2 10.6M88 94.4c.8 3.6-.6 6.6.4 10.4M150 93.6c-.8 3.6.6 6.6-.2 10M212 94.6c.8 3.4-.6 6.6.4 10.2M258 96.2c-.8 3.6.6 6.6-.2 10.4" stroke-opacity=".2"/></g>'
    + '<path d="M0 107.6C70 102.1 210 102.1 280 107.6V112.4C210 106.9 70 106.9 0 112.4z" fill="#3f6250" stroke="#22362b" stroke-width=".6"/></g>'
    /* 天上两张翻飞的牌。 */
    + '<g transform="translate(24 20) rotate(-24)"><rect x="-6.6" y="-9.2" width="13.2" height="18.4" rx="1.6" fill="#fbf7ec" stroke="' + INK + '" stroke-width="1"/><path transform="scale(.8)" d="' + SPADE + '" fill="' + INK + '"/></g>'
    + '<g transform="translate(55 31) rotate(17)"><rect x="-6.6" y="-9.2" width="13.2" height="18.4" rx="1.6" fill="#fbf7ec" stroke="' + INK + '" stroke-width="1"/><path transform="scale(.8)" d="' + HEART + '" fill="' + CARD_RED + '"/></g>'
    /* 褐釉茶壶，睡鼠从壶盖底下探出头。 */
    + '<g stroke="' + INK + '" stroke-width="1.2" stroke-linejoin="round" stroke-linecap="round">'
    + '<path d="M26.4 80.2c-7.6-1.6-10.4-7.4-13.6-15-.6-1.5.9-2.4 1.9-1.4 3.9 3.9 6.7 7.6 12 7.9z" fill="url(#rk-tv-pot)"/>'
    + '<path d="M64.6 67.4c8.6-1.8 12 4.2 10.8 9.2-1.2 4.6-5.4 7.6-10.6 7.8" fill="none" stroke-width="4.4"/>'
    + '<path d="M64.6 67.4c8.6-1.8 12 4.2 10.8 9.2-1.2 4.6-5.4 7.6-10.6 7.8" fill="none" stroke="#7a4a29" stroke-width="2.2"/>'
    + '<path d="M24.6 75.4c0-9.4 9.2-16 20.4-16s20.4 6.6 20.4 16c0 8-6.2 14-13.4 14.8H38C30.8 89.4 24.6 83.4 24.6 75.4z" fill="url(#rk-tv-pot)"/>'
    + '<path d="M36 90.2h18l-1.1 2.6H37.1z" fill="#5c381f"/>'
    + '<path d="M30.4 71.6c1.4-4.6 5.2-7.6 9.6-8.8" fill="none" stroke="#f3dcb8" stroke-opacity=".55" stroke-width="1.6"/>'
    + '<ellipse cx="45" cy="59.6" rx="12.6" ry="2.6" fill="#3e2413"/>'
    + '<circle cx="51" cy="53.2" r="2.7" fill="#dccbb4"/><circle cx="51" cy="53.4" r="1.2" fill="#b89f86" stroke="none"/>'
    + '<path d="M47.6 59.6c-.7-4.6 2.2-8 6-8 2.8 0 4.7 1.6 5.5 3.7l1.8.8c.8.4.7 1.4-.1 1.6l-2 .5c-.6.9-1.5 1.4-2.6 1.4z" fill="#c4ae94"/>'
    + '<path d="M53.4 55.2q1.4 1.1 2.8 0" fill="none" stroke-width=".95"/><circle cx="61" cy="57.1" r=".8" fill="' + INK + '" stroke="none"/>'
    + '<path d="M59.8 58.4l4.4 1.3M60 57.2l4.6-.5" fill="none" stroke-width=".5" stroke-opacity=".6"/>'
    + '<ellipse cx="51.4" cy="59.4" rx="1.6" ry="1" fill="#dccbb4" stroke-width=".7"/><ellipse cx="55.4" cy="59.5" rx="1.6" ry="1" fill="#dccbb4" stroke-width=".7"/>'
    + '<path d="M32.4 59.8a12.6 2.6 0 0 0 25.2 0" fill="none"/>'
    + '<g transform="rotate(-24 33 59.4)"><path d="M33.6 59.4c0-5.4 5-8.8 11.4-8.8s11.4 3.4 11.4 8.8z" fill="url(#rk-tv-pot)"/><circle cx="45" cy="48.6" r="2.6" fill="#7a4a29"/></g></g>'
    /* 高礼帽。 */
    + '<ellipse cx="106" cy="90.8" rx="21" ry="2.4" fill="' + INK + '" opacity=".14"/>'
    + '<g transform="translate(105 77.4) rotate(-7) scale(1.3)">' + topHat('url(#rk-tv-hat)', true) + '</g>'
    /* 配不成套的杯碟：天蓝滚边的白杯歪在深绿的碟上。 */
    + '<g stroke="' + INK + '" stroke-width="1.2" stroke-linejoin="round" stroke-linecap="round">'
    + '<ellipse cx="177" cy="90.4" rx="24" ry="4.8" fill="#4a6d58"/><ellipse cx="177" cy="89.6" rx="16.4" ry="2.8" fill="#3b5948" stroke="none"/>'
    + '<g transform="rotate(6 177 89)"><path d="M197.2 74.2c5.8-1.3 9.4 1.6 8.8 5.6-.7 4.2-5.4 6.2-10.6 5.2" fill="none" stroke-width="3.6"/>'
    + '<path d="M197.2 74.2c5.8-1.3 9.4 1.6 8.8 5.6-.7 4.2-5.4 6.2-10.6 5.2" fill="none" stroke="#fbf7ec" stroke-width="1.4"/>'
    + '<path d="M157.4 70.6h39.2c0 11.2-8 19-19.6 19s-19.6-7.8-19.6-19z" fill="#fbf7ec"/>'
    + '<path d="M158.6 75.4c6 2.4 30.8 2.4 36.8 0" fill="none" stroke="#7fa6c0" stroke-width="2.6"/>'
    + '<ellipse cx="177" cy="70.6" rx="19.6" ry="3.1" fill="#7b4b2a"/></g></g>'
    + '<g class="rk-steam" fill="none" stroke="' + INK + '" stroke-opacity=".32" stroke-width="1.3" stroke-linecap="round"><path d="M173 62.4c-3.2-3.4 2.8-5.8 0-10"/><path d="M184 61.8c-3.2-3.6 3-6 0-10.4"/></g>'
    /* 停在六点的怀表，链子拖在桌上；分针倒着转。 */
    + '<path d="M143 76.6c-5.4-2.4-11.4.6-13.4 5.6-1.8 4.6.6 8.2 4.6 8.4" fill="none" stroke="#a07a2c" stroke-width="1.6" stroke-dasharray=".2 1.9" stroke-linecap="round"/>'
    + '<g transform="rotate(-12 143 84.6)"><circle cx="143" cy="75.4" r="1.7" fill="none" stroke="#7c5a1c" stroke-width="1"/>'
    + '<rect x="141.6" y="76.2" width="2.8" height="2.2" rx=".6" fill="#c99f48" stroke="#5e4416" stroke-width=".6"/>'
    + '<circle cx="143" cy="84.6" r="7.4" fill="url(#rk-tv-gold)" stroke="#5e4416" stroke-width=".9"/><circle cx="143" cy="84.6" r="5.8" fill="#fbf6e6" stroke="#6e5220" stroke-width=".5"/>'
    + '<path d="' + spokes(143, 84.6, 4.5, 5.4, 12) + '" stroke="#5a4318" stroke-width=".55"/>'
    + '<path d="M143 84.6v3.3" stroke="' + INK + '" stroke-width=".95" stroke-linecap="round"/>'
    + '<path class="rk-hand" d="M143 84.6v-4.7" stroke="' + CARD_RED + '" stroke-width=".8" stroke-linecap="round"/><circle cx="143" cy="84.6" r=".8" fill="' + INK + '"/></g>'
    /* DRINK ME 小瓶。 */
    + '<g stroke="' + INK + '" stroke-width="1.2" stroke-linejoin="round" stroke-linecap="round">'
    + '<path d="M219.6 61.6h8.8v7.6c5.4 2 9 6.6 9 12.4 0 6-4.4 9.8-13.4 9.8s-13.4-3.8-13.4-9.8c0-5.8 3.6-10.4 9-12.4z" fill="#dbe8ee"/>'
    + '<path d="M211.8 81.2c4-1.8 20.4-1.8 24.4 0 .2 5.2-3.8 9.2-12.2 9.2s-12.4-4-12.2-9.2z" fill="#8fb3c9" stroke="none"/>'
    + '<path d="M215 78.2c.6-2.6 2.2-4.4 4.2-5.4" fill="none" stroke="#fff" stroke-width="1.4" stroke-opacity=".9"/>'
    + '<rect x="218.6" y="58.8" width="10.8" height="3.2" rx="1.2" fill="#e8f0f4"/><path d="M219.8 51.8h8.4l-.8 7h-6.8z" fill="#b4834f"/>'
    + '<path d="M219.6 65.4c2.9 1.1 5.9 1.1 8.8 0M228.2 65.6c3.4.2 6.6 1.4 8.9 3.6" fill="none" stroke-width=".8"/>'
    + '<g transform="rotate(8 245 76)"><rect x="233.6" y="68.4" width="25" height="15" rx="1.4" fill="#fbf6e8"/><circle cx="236.2" cy="70.4" r=".9" fill="' + INK + '" stroke="none"/></g></g>'
    + '<g transform="rotate(8 245 76)" font-family="Georgia,Times,serif" font-size="5.2" text-anchor="middle" fill="' + INK + '" letter-spacing=".2"><text x="247.2" y="75.6">DRINK</text><text x="247.2" y="81.4">ME</text></g>'
    /* 柴郡猫：只剩一双眼睛和一个笑。 */
    + '<g class="rk-grin" stroke="' + INK + '" stroke-linejoin="round" stroke-linecap="round">'
    + '<path d="M207 17.4c2.8-3.2 7.8-3.2 10.6 0-2.8 3.2-7.8 3.2-10.6 0z" fill="#d6c46a" stroke-width="1"/><path d="M212.3 14.2c-.9 2.1-.9 4.3 0 6.4.9-2.1.9-4.3 0-6.4z" fill="' + INK + '" stroke="none"/>'
    + '<path d="M235.4 16.2c2.8-3.2 7.8-3.2 10.6 0-2.8 3.2-7.8 3.2-10.6 0z" fill="#d6c46a" stroke-width="1"/><path d="M240.7 13c-.9 2.1-.9 4.3 0 6.4.9-2.1.9-4.3 0-6.4z" fill="' + INK + '" stroke="none"/>'
    + '<path d="M199.6 25.2C212 30 238 30 252.6 23.8 247 42 206 43 199.6 25.2z" fill="#fbf7ec" stroke-width="1.1"/>'
    + '<g clip-path="url(#rk-tv-mouth)" fill="none" stroke-width=".6" stroke-opacity=".75"><path d="M200.6 27.4C213 35 238 35 251.6 25.6"/>'
    + '<path d="M206 20v24M211.4 20v24M216.8 20v24M222.2 20v24M227.6 20v24M233 20v24M238.4 20v24M243.8 20v24M249.2 20v24"/></g>'
    + '<path d="M197.6 25.6l-9.2-2.8M198 28.6l-9.2-.2M254.6 23.4l9-3.4M254.8 26.6l9.4-.8" fill="none" stroke-width=".7" stroke-opacity=".5"/></g>'
    + '</svg>';

  /* 对弈期的球：棋盘圆片上一枚骨白圆章，章里是王。屈服：倒下的白王；完胜：倒下的黑王。 */
  function chessBall(phase) {
    var piece = phase === 'defeated' ? '<g transform="translate(43.6 23.7) rotate(90) scale(.58)"><path d="' + KING + '" fill="#151515"/></g>'
      : phase === 'submitted' ? '<g transform="translate(43.6 23.7) rotate(90) scale(.58)"><path d="' + KING + '" fill="#fbf8f1" stroke="#151515" stroke-width="2.4" stroke-linejoin="round"/></g>'
        : '<g transform="translate(22.7 20.4) scale(.58)"><path d="' + KING + '" fill="#151515"/></g>';
    return '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">'
      + '<defs><pattern id="rk-cb-p" width="16" height="16" patternUnits="userSpaceOnUse"><rect width="16" height="16" fill="#f3efe6"/><path d="M0 0h8v8H0zM8 8h8v8H8z" fill="#151515"/></pattern>'
      + '<clipPath id="rk-cb-c"><circle cx="32" cy="32" r="29"/></clipPath></defs>'
      + '<circle cx="32" cy="32" r="31.5" fill="#151515"/><rect width="64" height="64" fill="url(#rk-cb-p)" clip-path="url(#rk-cb-c)"/>'
      + '<circle cx="32" cy="32" r="29" fill="none" stroke="#f3efe6" stroke-width="1.2"/>'
      + '<circle cx="32" cy="32" r="17.6" fill="#f3efe6" stroke="#151515" stroke-width="2.2"/><circle cx="32" cy="32" r="14.6" fill="none" stroke="#151515" stroke-width=".8" stroke-opacity=".35"/>'
      + piece + '</svg>';
  }

  /* 终局卡的小景：一行棋格上，倒下的王（屈服时是白王，旁边立着黑王）。 */
  function stateArt(phase) {
    var cells = '';
    for (var i = 0; i < 8; i++) cells += '<rect x="' + (i * 15) + '" y="50" width="15" height="12" fill="' + (i % 2 ? '#151515' : '#f3efe6') + '"/>';
    var pieces = phase === 'submitted'
      ? '<g transform="translate(66 27) rotate(90) scale(.9)"><path d="' + KING + '" fill="#fbf8f1" stroke="#151515" stroke-width="1.8" stroke-linejoin="round"/></g>'
        + '<g transform="translate(74 16.7) scale(.85)"><path d="' + KING + '" fill="#151515"/></g>'
      : '<g transform="translate(78 27) rotate(90) scale(.9)"><path d="' + KING + '" fill="#151515"/></g>';
    return '<svg viewBox="0 0 120 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">' + cells
      + '<rect x=".75" y="50" width="118.5" height="12" fill="none" stroke="#151515" stroke-width="1.5"/>' + pieces + '</svg>';
  }

  /* ---------- 面板 ---------- */

  /* options: { spoiler }（防剧透确认框，与导演页、Skill 页共用）。 */
  function createKuromakuPanel(env, kit, engine, dock, options) {
    var copy = modules.kuromakuCopy;
    var gate = options && options.spoiler || null;
    var busy = '', feedback = null, form = false, confirm = '', disposed = false;
    if (!engine || !dock || typeof dock.register !== 'function' || !copy) return { render: function () {}, dispose: function () {} };

    function settings() { return engine.getSettings(); }
    function pub() { return engine.publicView('normal'); }
    function work() { try { return typeof engine.work === 'function' ? engine.work() : null; } catch (_) { return null; } }
    /*
     * 状态条的骨架只随「在跑 / 失败 / 暂停 / 空闲」与有没有「重试」变；在跑时那行字（流式进度、每秒的用时）不进骨架，
     * 由宿主每次重画后经 live() 就地改字：整块重画会让茶会小景的动画从头来、把正被按住的按钮换掉。
     */
    function workHtml(w) {
      if (!w || w.state === 'idle' && !w.at && idle()) return '';
      var state = w.state === 'running' ? 'busy' : w.state === 'idle' ? 'on' : 'bad';
      return '<div class="rp-status rk-work" data-state="' + state + '"><i></i><span class="rk-work-text" data-live="work">' + (w.state === 'running' ? '' : esc(workLine(w))) + '</span>'
        + (w.retry ? '<button type="button" class="rk-retry" data-k="work-retry">重试</button>' : '') + '</div>';
    }
    function refresh() { if (!disposed) dock.refresh(NAME, true); }
    function idle() {
      var code = engine.reason();
      if (!IDLE[code]) return '';
      try { return copy.section(IDLE[code]) || IDLE_FALLBACK[code]; } catch (_) { return IDLE_FALLBACK[code]; }
    }
    function say(title, text, bad) { feedback = { title: title, text: text, bad: !!bad }; refresh(); }
    async function run(kind, fn) {
      if (busy) return;
      busy = kind; refresh();
      try { await fn(); }
      catch (error) { feedback = { title: '', text: String(error && error.message || error), bad: true }; }
      finally { busy = ''; refresh(); }
    }

    function scoreHtml(v, p) {
      var score = Number(v.score) || 0, cells = '';
      for (var i = 0; i < 10; i++) cells += '<i><span style="width:' + Math.max(0, Math.min(100, (score - i * 5) / 5 * 100)) + '%"></span></i>';
      return '<div class="rk-score"' + (score < 0 ? ' data-neg="1"' : '') + '><b class="rk-score-label">' + esc(copy.template(p.score, { score: score })) + '</b>'
        + '<div class="rk-rank" role="progressbar" aria-valuemin="0" aria-valuemax="50" aria-valuenow="' + esc(score) + '">' + cells + '</div>'
        + '<div class="rk-scale" aria-hidden="true"><span>0</span><span>25</span><span>50</span></div></div>';
    }
    function gameHtml(g) {
      if (!g) return '<section class="rp-card"><h5>' + KNIGHT_ICON + '当前棋局</h5><p class="rp-empty">暂无（等候下一局发球）</p></section>';
      return '<section class="rp-card"><h5>' + KNIGHT_ICON + '《' + esc(g.title) + '》</h5><dl class="rp-kv"><dt>黑幕胜利条件</dt><dd>' + esc(g.kuromakuWinCondition) + '</dd>'
        + '<dt>玩家阻止条件</dt><dd>' + esc(g.playerWinCondition) + '</dd>' + (g.deadlineOrClock ? '<dt>时间 / 节点</dt><dd>' + esc(g.deadlineOrClock) + '</dd>' : '') + '</dl></section>';
    }
    function quoteHtml(q, p, score, locked) {
      if (!q) return '';
      return '<section class="rp-card rk-quote"><h5>待确认的报价<span class="rk-cost">' + esc(q.cost) + ' 胜点</span></h5><dl class="rp-kv"><dt>拟定宣言</dt><dd>「' + esc(q.exactText) + '」</dd>'
        + (q.pricingReason ? '<dt>计价理由</dt><dd>' + esc(q.pricingReason) + '</dd>' : '') + (q.scopeSummary ? '<dt>保护范围</dt><dd>' + esc(q.scopeSummary) + '</dd>' : '') + '</dl>'
        + (q.kuromakuReply ? '<p class="rk-reply">' + esc(q.kuromakuReply) + '</p>' : '')
        + '<div class="rp-acts"><button type="button" class="rp-btn is-main" data-k="accept"' + (score < q.cost || locked ? ' disabled' : '') + '>' + esc(p.acceptQuote) + '</button>'
        + '<button type="button" class="rp-btn" data-k="drop"' + (locked ? ' disabled' : '') + '>' + esc(p.dropQuote) + '</button></div></section>';
    }
    function sealsHtml(list) {
      var live = (list || []).filter(function (d) { return d.status === 'active'; });
      if (!live.length) return '';
      return '<div class="rk-seals"><h5 class="rk-h">不可更改的宣言 · 本局有效</h5>' + live.map(function (d) {
        return '<div class="rk-seal"><p>「' + esc(d.exactText) + '」</p><small>已付 ' + esc(d.cost) + ' 胜点' + (d.scopeSummary ? ' · 保护范围：' + esc(d.scopeSummary) : '') + '</small></div>';
      }).join('') + '</div>';
    }
    function historyHtml(v, open) {
      var list = v.history || [], st = v.stats || {};
      if (!list.length) return '';
      var rows = list.map(function (h, i) {
        var win = h.outcome === 'player_win';
        return '<li data-n="' + (i + 1) + '" data-out="' + (win ? 'p' : 'k') + '"><b>《' + esc(h.title) + '》</b><span>' + (win ? '玩家胜' : '黑幕胜') + ' · 局后 ' + esc(h.scoreAfter) + '</span>'
          + (h.note ? '<em>' + esc(h.note) + '</em>' : '') + '</li>';
      }).reverse().join('');
      return '<details class="rk-history"' + (open ? ' open' : '') + '><summary>棋谱战绩 · ' + esc(st.totalGames || list.length) + ' 局（玩家胜 ' + esc(st.playerWins || 0) + ' · 黑幕胜 ' + esc(st.kuromakuWins || 0)
        + ' · 最高 ' + esc(st.maxScore || 0) + ' · 最低 ' + esc(st.minScore || 0) + '）</summary><ol>' + rows + '</ol></details>';
    }
    function feedbackHtml() {
      if (!feedback) return '';
      return '<div class="rp-card rp-feedback' + (feedback.bad ? ' is-bad' : '') + '">' + (feedback.title ? '<h5>' + esc(feedback.title) + '</h5>' : '') + '<p>' + esc(feedback.text) + '</p></div>';
    }
    function formHtml(locked) {
      if (!form) return '';
      return '<div class="rp-card rp-form"><label><span>宣言内容</span><textarea data-f="text" rows="3" maxlength="400"></textarea></label>'
        + '<label><span>可接受的最高胜点（可空）</span><input data-f="budget" type="number" min="1" step="1" inputmode="numeric"></label>'
        + '<div class="rp-acts"><button type="button" class="rp-btn is-main" data-k="send"' + (locked ? ' disabled' : '') + '>' + (busy === 'declare' ? '审题中…' : '提交') + '</button>'
        + '<button type="button" class="rp-btn" data-k="cancel-form">取消</button></div></div>';
    }
    function confirmHtml(text) {
      return '<div class="rp-confirm" role="alertdialog"><p>' + esc(text) + '</p><div class="rp-acts"><button type="button" class="rp-btn is-main" data-k="confirm-yes"' + (busy ? ' disabled' : '') + '>确定</button>'
        + '<button type="button" class="rp-btn" data-k="confirm-no">取消</button></div></div>';
    }
    function victoryText(score) { return '确定以当前 ' + score + ' 胜点立下胜利宣言吗？'; }
    /* 「查看后台剧本」：摘面具之后才放在面板上（面具期的面板不变；面具期要看就去 Skill 页）。点了先过防剧透确认框，再打开 Skill 页的「数据」卡。 */
    function backstageHtml() {
      if (!gate || typeof engine.openBackstage !== 'function') return '';
      return '<div class="rp-acts rk-backstage"><button type="button" class="rp-btn" data-k="backstage">查看后台剧本</button></div>';
    }

    function body() {
      var v = pub(), p = copy.panel(v.phase), note = idle(), locked = !!note || !!busy;
      var head = (note ? '<p class="rp-note">' + esc(note) + '</p>' : '') + workHtml(work());
      if (!v.ready) return head + '<p class="rp-empty">读取中…</p>';
      if (v.phase === 'masked') {
        return head + '<figure class="rk-vignette" aria-hidden="true">' + TEA_VIGNETTE + '</figure>'
          + '<p class="rk-line">' + esc(p.line) + '</p><div class="rk-divider" aria-hidden="true"><i></i>' + SUITS_ICON + '<i></i></div>'
          + (confirm === 'unmask' ? confirmHtml(p.unmaskConfirm) : '')
          + '<div class="rk-corner"><button type="button" class="rk-quiet" data-k="unmask"' + (locked ? ' disabled' : '') + '>' + CARDS_ICON + esc(p.unmask) + '</button></div>';
      }
      if (v.phase === 'unmasked') {
        return head + scoreHtml(v, p) + gameHtml(v.activeGame) + quoteHtml(v.pendingQuote, p, v.score, locked) + sealsHtml(v.declarations) + feedbackHtml() + formHtml(locked)
          + (confirm === 'victory' ? confirmHtml(victoryText(v.score)) : '')
          + '<div class="rp-acts"><button type="button" class="rp-btn" data-k="declare"' + (locked || form ? ' disabled' : '') + '>' + esc(p.declare) + '</button>'
          + '<button type="button" class="rp-btn is-main" data-k="victory"' + (v.victoryReady && !locked ? '' : ' disabled') + '>' + esc(p.victory) + '</button></div>'
          + historyHtml(v, false) + backstageHtml();
      }
      return head + '<section class="rk-state" data-phase="' + esc(v.phase) + '">' + stateArt(v.phase) + '<h5>' + esc(p.status) + '</h5><p class="rk-line">' + esc(p.line) + '</p></section>'
        + sealsHtml(v.declarations) + historyHtml(v, v.phase === 'defeated') + backstageHtml();
    }

    function click(k, _el, ctx) {
      var panel = ctx && ctx.panel;
      if (k === 'work-retry') { try { if (typeof engine.retry === 'function') engine.retry(); } catch (_) { /* 引擎自己记日志 */ } refresh(); return; }
      if (k === 'backstage') {
        if (!gate) return;
        gate.ask({ title: '查看后台剧本', note: '后台剧本写着这一卷接下来要发生的事：人物的结局、暗处的布局、对你下一步的预判。看过之后，故事里的意外就没有了。' })
          .then(function (yes) { if (yes) engine.openBackstage(); });
        return;
      }
      if (k === 'unmask') { confirm = 'unmask'; refresh(); return; }
      if (k === 'victory') { confirm = 'victory'; refresh(); return; }
      if (k === 'confirm-no') { confirm = ''; refresh(); return; }
      if (k === 'confirm-yes') {
        var what = confirm;
        confirm = '';
        if (what === 'unmask') run('unmask', function () { return engine.unmask('panel'); });
        else if (what === 'victory') run('victory', function () { return engine.victory('panel'); });
        else refresh();
        return;
      }
      if (k === 'declare') {
        form = true; feedback = null; refresh();
        var box = panel && panel.querySelector('[data-f="text"]');
        if (box) { try { box.focus(); } catch (_) { /* ignore */ } }
        return;
      }
      if (k === 'cancel-form') { form = false; refresh(); return; }
      if (k === 'send') {
        var text = (panel && panel.querySelector('[data-f="text"]') || {}).value || '', budget = (panel && panel.querySelector('[data-f="budget"]') || {}).value || '';
        if (!text.trim()) { say('', '请先写下想要她立下的宣言。', true); return; }
        run('declare', async function () {
          var result = await engine.declare(text.trim(), budget === '' ? null : Number(budget), 'panel');
          form = false;
          if (!result || !result.judge) { say('', '这一次没有裁出结果（模型没有回应或聊天已切换），请稍后再试。', true); return; }
          var j = result.judge;
          var title = j.decision === 'approved' ? '已成交 · 扣除 ' + j.cost + ' 胜点' : j.decision === 'quoted' ? '黑幕开价 · ' + j.cost + ' 胜点' : '已驳回 · 不扣胜点';
          say(title, (j.kuromakuReply || '') + (j.exactText ? '\n「' + j.exactText + '」' : ''), j.decision === 'rejected');
        });
        return;
      }
      if (k === 'accept') {
        run('accept', async function () { var r = await engine.confirmQuote('panel'); say(r ? '报价成交' : '', r ? '宣言已落字生效。' : '这份报价现在无法成交。', !r); });
        return;
      }
      if (k === 'drop') run('drop', async function () { await engine.cancelQuote('panel'); feedback = null; });
    }

    /* 自定义前端（沙箱）拿到的数据与能请求的动作：和原生面板同一份公开投影；面具期只有面具期的文案与「掀桌摊牌」。 */
    function view() {
      var v = pub(), p = copy.panel(v.phase), actions = [], w = work();
      if (v.phase === 'masked') actions.push({ id: 'unmask', label: p.unmask, confirm: p.unmaskConfirm });
      else if (v.phase === 'unmasked') {
        actions.push({ id: 'declare', label: p.declare, input: true }, { id: 'accept', label: p.acceptQuote }, { id: 'drop', label: p.dropQuote },
          { id: 'victory', label: p.victory, confirm: victoryText(v.score) });
      }
      if (w && w.retry) actions.push({ id: 'retry', label: '重试' });
      /* work.since 是开工时刻（毫秒）：自定义前端自己算用时，这份数据不必每秒变一次。 */
      return { pack: { name: NAME, title: p.title || '' }, skin: v.phase === 'masked' ? 'tea' : 'chess', phase: v.phase, badge: p.badge || '',
        notice: idle(), board: v, text: p, actions: actions,
        work: w ? { state: w.state, title: w.title, stage: w.stage, since: w.since, reason: w.reason, at: w.at, last: w.last, streak: w.streak, limit: w.limit, paused: w.paused } : null };
    }
    async function act(id, input) {
      if (id === 'retry') return { ok: typeof engine.retry === 'function' && !!engine.retry() };
      var note = idle();
      if (note) throw new Error(note);
      if (id === 'unmask') { await engine.unmask('panel'); return { phase: pub().phase }; }
      if (id === 'declare') {
        var text = String(input && input.text || '').trim(), budget = input && input.budget;
        if (!text) throw new Error('请先写下宣言内容');
        var result = await engine.declare(text, budget == null || budget === '' ? null : Number(budget), 'panel'), j = result && result.judge;
        return j ? { decision: j.decision, cost: j.cost, reply: j.kuromakuReply || '', exactText: j.exactText || '' } : null;
      }
      if (id === 'accept') return { ok: !!await engine.confirmQuote('panel') };
      if (id === 'drop') { await engine.cancelQuote('panel'); return { ok: true }; }
      if (id === 'victory') { await engine.victory('panel'); return { phase: pub().phase }; }
      throw new Error('没有这个动作：' + id);
    }

    var provider = {
      name: NAME, order: 0, folder: 'ws:/skills/' + NAME + '/ui',
      shown: function () { return settings().panel === true; },
      /* 打开时先只是一枚球：不在用户眼前突然摊开一整块。 */
      setShown: function (on) { engine.saveSettings(on ? { panel: true, panelFolded: true } : { panel: false }); },
      visibility: function () {
        if (settings().panel !== true) return { visible: false, why: '' };
        var code = engine.reason();
        if (code === 'disposed' || code === 'nochat' || code === 'persona') return { visible: false, why: engine.reasonText() || '' };
        return { visible: true, why: '' };
      },
      prefs: function () {
        var s = settings();
        return { side: s.ballSide === 'left' ? 'left' : 'right', y: typeof s.ballY === 'number' && isFinite(s.ballY) ? s.ballY : null, open: s.panelFolded === false };
      },
      savePrefs: function (patch) {
        var next = {};
        if ('side' in patch) next.ballSide = patch.side === 'left' ? 'left' : 'right';
        if ('y' in patch) next.ballY = patch.y;
        if ('open' in patch) next.panelFolded = !patch.open;
        engine.saveSettings(next);
      },
      look: function () {
        var v = pub(), p = copy.panel(v.phase), tea = v.phase === 'masked', w = work(), running = !!(w && w.state === 'running');
        var state = running ? '（后台运行中）' : w && (w.state === 'failed' || w.state === 'paused') ? '（后台上次失败）' : '';
        return { skin: tea ? 'tea' : 'chess', phase: v.phase, title: p.title || '', badge: p.badge || '', dim: !!idle(), busy: running,
          ball: tea ? TEA_BALL : chessBall(v.phase), ballBadge: v.phase === 'unmasked' && v.ready ? String(v.score) : '', badgeNeg: Number(v.score) < 0,
          label: (p.title || '') + (p.badge ? ' · ' + p.badge : '') + state, icon: tea ? TEA_ICON : KING_ICON, width: tea ? 340 : 344 };
      },
      body: body,
      /* 宿主每次重画后就地改的字（data-live）：工作状态那一行。 */
      live: function () { return { work: workLine(work()) }; },
      click: click,
      fold: function () { confirm = ''; },
      view: view,
      act: act,
      subscribe: function (fn) {
        var stopChange = engine.onChange(function (reason) {
          if (reason === 'chat') { busy = ''; feedback = null; form = false; confirm = ''; }
          fn();
        });
        /* 工作状态单独一路：开工、收工、每秒的用时都要刷一下球与状态条（骨架不变时宿主只就地改字）。 */
        var stopWork = typeof engine.onWork === 'function' ? engine.onWork(function () { fn(); }) : null;
        return function () { if (typeof stopChange === 'function') stopChange(); if (typeof stopWork === 'function') stopWork(); };
      }
    };
    var unregister = dock.register(provider);
    return {
      render: refresh,
      dispose: function () { disposed = true; if (unregister) unregister(); }
    };
  }

  modules.createKuromakuPanel = createKuromakuPanel;
  modules.kuromakuArt = { spokes: spokes, chessBall: chessBall, stateArt: stateArt, TEA_BALL: TEA_BALL, TEA_VIGNETTE: TEA_VIGNETTE, TEA_ICON: TEA_ICON, SUITS_ICON: SUITS_ICON, CARDS_ICON: CARDS_ICON };
})(typeof globalThis !== 'undefined' ? globalThis : window);
