// The role-card runtime owns one controller. Message frames only display letters.
import { ASSETS } from 'reader:assets';
// Inlined by tools/build_core.mjs from source/expr-catalog.js (ids 1–47, the dream-tag regex and parsing).
import { ReaderExprCatalog } from 'reader:expr';

const EXPR = ReaderExprCatalog;

const FRAME_ID = 'reader-core-controller';
const OLD_BUTTON_ID = 'reader-core-launcher';
const LEGACY_SOURCE = Symbol.for('reader.legacy-letter.source');
const LIGHT_PRESENTATION = Symbol.for('reader.light-letter.presentation');
let running = null;
let successor = null;
let lifecycle = 0;

function hostWindow() {
  try { return window.parent && window.parent !== window ? window.parent : window; }
  catch { return window; }
}

function chatKey(win) {
  const context = win.SillyTavern?.getContext?.();
  const chat = context?.getCurrentChatId?.() ?? context?.chatId;
  return `${context?.characterId ?? ''}|${chat ?? ''}`;
}

// A letter frame's own expression: the regex writes dream=序号 onto the root's data-dream-expr.
// Letters drawn before expressions existed have no attribute and stay at 1 (the base portrait).
function frameExpr(doc) {
  try { return EXPR.normalizeExprId(doc?.querySelector?.('.wrapper-v9-fix')?.getAttribute('data-dream-expr') || ''); } catch { return 1; }
}

// The avatar for one letter: its expression's portrait once loaded, otherwise the base avatar.
function letterFace(settings, expr) {
  let face = '';
  try { if (typeof settings.avatarFor === 'function') face = settings.avatarFor(expr) || ''; } catch { face = ''; }
  return face || settings.avatar || '';
}

function macroText(text, win, script = false) {
  const context = win.SillyTavern?.getContext?.() || {};
  const escaped = value => script ? JSON.stringify(String(value)).slice(1, -1).replace(/'/g, '\\u0027').replace(/`/g, '\\u0060').replace(/\$/g, '\\u0024') : String(value).replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
  return text.replace(/<user>|\{\{user\}\}/gi, () => escaped(context.name1 || '作家'))
    .replace(/<(?:bot|char)>|\{\{char\}\}/gi, () => escaped(context.name2 || '九十九夜梦'));
}

// A regex update leaves old light-letter scripts alive in existing message frames. Upgrade only
// their presentation after the old refresh has updated its private settings. Keep its delegated
// actions and the exact card/body/details/fold nodes: the historical fold closures and observer
// still refer to those live nodes, so no second script, registration or observer is needed.
function refreshHistoricalLetter(letter, settings, adoptedApi = null) {
  const target = letter.frame?.contentWindow, doc = letter.frame?.contentDocument;
  if (!target || !ASSETS.letterViews || !doc?.body || !target.ReaderLetter && !adoptedApi || target.ReaderLetter?.presentation >= 2) return;
  let view = doc[LIGHT_PRESENTATION];
  if (!view) {
    const style = doc.createElement('style'); style.id = 'reader-letter-presentation'; doc.head.appendChild(style);
    // Complete legacy frames have inline handlers and an old player; convert their markup once too.
    view = {style, legacy: adoptedApi ? null : !doc.querySelector('.wrapper-v9-fix.lv')};
    Object.defineProperty(doc, LIGHT_PRESENTATION, {value: view});
  }
  // Old refresh functions keep writing their original extra style. Disable that sheet and use
  // one final controlled sheet for both generations, including legacy ink/summer overrides.
  for (const style of doc.head.querySelectorAll('style')) if (style !== view.style) style.disabled = true;
  const useLegacy = !settings.ui, selected = useLegacy ? ASSETS.letterViews.legacy : ASSETS.letterViews.current;
  const expr = frameExpr(doc);
  if (view.legacy !== useLegacy) {
    const old = doc.querySelector('.wrapper-v9-fix'), template = doc.createElement('template');
    if (!old) return;
    template.innerHTML = selected.html;
    const next = template.content.querySelector('.wrapper-v9-fix');
    const body = old.querySelector('.text-body-royal'), card = old.querySelector('.cafe-v20-responsive');
    const details = old.querySelector('.letter-interaction'), outer = old.querySelector('.outer-collapse');
    const fold = card?.querySelector('.letter-fold-toggle'), signature = old.querySelector('.sig-mini')?.textContent || '';
    const scroll = body?.scrollTop || 0, unfolded = card?.classList.contains('letter-unfolded');
    if (!next || !body || !card || !details) return;
    // Only retired message-frame players are touched; the shared controller keeps playing.
    if (adoptedApi) for (const audio of old.querySelectorAll('audio')) { try { audio.pause(); } catch {} }
    next.querySelector('.text-body-royal')?.replaceWith(body);
    if (fold) body.after(fold);
    const nextDetails = next.querySelector('.letter-interaction');
    if (!nextDetails) return;
    details.replaceChildren(...Array.from(nextDetails.childNodes)); nextDetails.replaceWith(details);
    const nextCard = next.querySelector('.cafe-v20-responsive');
    if (!nextCard) return;
    card.className = nextCard.className; card.classList.toggle('letter-unfolded', !!unfolded);
    card.replaceChildren(...Array.from(nextCard.childNodes)); nextCard.replaceWith(card);
    const nextOuter = next.querySelector('.outer-collapse'); if (nextOuter && outer) nextOuter.open = outer.open;
    const sign = next.querySelector('.sig-mini'); if (sign) sign.textContent = signature;
    next.setAttribute('data-dream-expr', String(expr));
    old.replaceWith(next); body.scrollTop = scroll; view.legacy = useLegacy;
  }
  const css = selected.css + '\n' + (settings.ui ? settings.ui.css || '' : settings.extraCss || '');
  if (view.style.textContent !== css) view.style.textContent = css;
  doc.documentElement.setAttribute('data-dream-theme', settings.theme || 'cafe');
  for (const key of ['scene','paper']) {
    const art = settings.ui?.art?.[key], value = art ? 'url("' + String(art).replace(/"/g, '%22') + '")' : '';
    if (value) doc.documentElement.style.setProperty('--lv-' + key, value); else doc.documentElement.style.removeProperty('--lv-' + key);
  }
  const avatar = doc.getElementById('char-face-img'), face = letterFace(settings, expr);
  avatar?.classList.add('is-in');
  if (avatar && face && avatar.getAttribute('src') !== face) avatar.src = face;
  const wrapper = doc.querySelector('.wrapper-v9-fix');
  if (wrapper) wrapper.style.zoom = (settings.fontSize || 16) / (settings.defaultFontSize || 16);
  doc.querySelectorAll('.text-body-royal,.sig-mini').forEach(node => { if (settings.font?.family) node.style.fontFamily = settings.font.family; });
  doc.querySelectorAll('[data-dream-dear],#dream-dear-name').forEach(node => { if (settings.address) node.textContent = settings.address; });
  if (settings.autoUnseal) {
    const letter = doc.querySelector('.letter-interaction'); if (letter) letter.open = true;
    const casing = letter?.querySelector('.envelope-casing'); if (casing) casing.style.display = 'none';
  }
  doc.getElementById('record-btn')?.classList.toggle('is-playing', !!settings.playing);
  if (adoptedApi) for (const node of doc.querySelectorAll('[data-reader-action]')) {
    // Complete frames predate the light letter's delegated click bridge. Bind the new controls
    // directly, without another document listener or invoking their retired player functions.
    node.onclick = event => {
      event.preventDefault(); event.stopPropagation();
      if (node.getAttribute('data-reader-action') === 'music') void adoptedApi.command('togglePlay');
      else void adoptedApi.open('lobby');
    };
    if (node.tagName !== 'BUTTON') node.onkeydown = event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); node.click(); }
    };
  }
}

export function start(options = {}) {
  if (successor) return successor.start(options);
  if (running) return running.api;
  const win = hostWindow(), doc = win.document;
  // The card's auto-regex starts reader without an owner. An installed reader script takes precedence.
  if (!options.scriptOwner && win.ReaderCore?.scriptOwner && win.ReaderCore.isAlive !== false) return win.ReaderCore;
  if (win.ReaderCore && win.ReaderCore.__reader_core_api !== true) win.ReaderCore.stop?.();
  const legacyNodes = ['dfb','dfo','dfc','dream-hb','dream-p-toast','dlb-overlay','dlb-style','cp-overlay','cp-style','cpl-overlay','cpl-style','dgl-overlay','dgl-style-v2','chess-overlay','chess-styles','bs-overlay','bs-detail-ov','bs-styles','dream-addon-style-v3','dream-ink-native-v1','dream-theme-fix','reader-template-system-overlay','reader-template-system-style','dream-core-mgr-overlay','dream-core-mgr-style','dream-extra-settings-overlay','dream-extra-settings-style','dream-kuro-warn-ov','dream-kuro-warn-style'].map(id => doc.getElementById(id)).filter(Boolean);
  doc.getElementById(FRAME_ID)?.remove();
  doc.getElementById(OLD_BUTTON_ID)?.remove();
  const state = { stopped: false, generation: 0, key: chatKey(win), frame: null, ready: null, stops: [], letters: new Set(), legacyFrames: new Map(), cancelReady: null, legacyRetired: false };
  let resolveReady = null;
  state.cancelReady = () => { resolveReady?.(null); resolveReady = null; };

  const retireLegacyMenu = () => {
    if (win.__dhb) { win.clearInterval(win.__dhb); win.__dhb = null; }
    doc.getElementById('dream-hb')?.remove();
    for (const node of legacyNodes) node.remove();
    state.legacyRetired = true;
    adoptLegacyFrames();
    state.frame?.contentWindow?.ReaderController?.refreshEnvelope?.();
  };

  // Replacing a regex does not redraw its already rendered complete iframes.
  // Keep their letters readable, but route their menu back to this controller.
  function adoptLegacyFrame(frame) {
    if (state.stopped || !state.legacyRetired || !frame.closest?.('.mes[mesid]')) return false;
    let target, letterDoc;
    try {
      target = frame.contentWindow;
      letterDoc = frame.contentDocument;
    } catch {
      const previous = state.legacyFrames.get(frame);
      if (previous) { previous.restore(); state.legacyFrames.delete(frame); state.letters.delete(previous.letter); }
      return !!previous;
    }
    const previous = state.legacyFrames.get(frame);
    if (previous?.document === letterDoc) return false;
    if (previous) { previous.restore(); state.legacyFrames.delete(frame); state.letters.delete(previous.letter); }
    try {
      if (!target?.__isDreamIframe || target.ReaderLetter || target.__readerHostApi || !letterDoc?.querySelector('.text-body-royal') || !letterDoc.getElementById('menu-trigger')) return !!previous;
    } catch { return !!previous; }
    const messageId = frame.closest('.mes[mesid]').getAttribute('mesid');
    const source = win.SillyTavern?.getContext?.()?.chat?.[Number(messageId)];
    if (!Object.prototype.hasOwnProperty.call(letterDoc, LEGACY_SOURCE)) {
      Object.defineProperty(letterDoc, LEGACY_SOURCE, {value: Object.freeze({chatKey: state.key, messageId, mes: source?.mes, swipeId: source?.swipe_id ?? 0, hasMessage: !!source})});
    }
    const rendered = letterDoc[LEGACY_SOURCE];
    if (rendered.chatKey !== state.key || rendered.messageId !== messageId) return !!previous;
    const sourceText = rendered.mes, sourceSwipe = rendered.swipeId, sourceKey = rendered.chatKey;
    const originalStyle = frame.getAttribute('style'), originals = new Map();
    // Old float mode rewrites the whole iframe style. Its inline counterpart
    // clears that hiding style, so use the same baseline when returning inline.
    const legacyHidden = letterDoc.body.classList.contains('dream-float-mode');
    if (legacyHidden) frame.style.cssText = '';
    const display = frame.style.getPropertyValue('display'), priority = frame.style.getPropertyPriority('display');
    function replace(name, replacement) {
      if (typeof target[name] !== 'function') return;
      const original = target[name];
      target[name] = replacement;
      originals.set(name, {original, replacement});
    }
    const openMenu = () => { void api.open('lobby'); return true; };
    const refresh = () => api.refresh();
    for (const name of ['openDreamLobby','toggleMenu','legacyToggleMenu']) replace(name, openMenu);
    for (const name of ['applySwitch','hideMyIframe','showMyIframe','eFB','rFB','regLetter','startHeartbeat']) replace(name, refresh);
    replace('dreamSmartSweep', () => {});
    replace('dreamCmd', refresh);
    replace('togglePlay', () => { void api.command('togglePlay'); });
    replace('handleTrackBtnClick', () => { void api.command('handleTrackBtnClick'); });
    // Historical portrait retries/toggle listeners remain in the retired frame. They must use
    // the shared presentation's current avatar instead of putting the pre-reset portrait back.
    const expr = frameExpr(letterDoc);
    replace('getAvatarUrl', () => letterFace(api.settings(), expr));
    const letter = {
      frame, messageId, swipeId: sourceSwipe, expr,
      isCurrent: () => {
        const message = win.SillyTavern?.getContext?.()?.chat?.[Number(messageId)];
        return state.key === sourceKey && (!rendered.hasMessage || !!message && message.mes === sourceText && (message.swipe_id ?? 0) === sourceSwipe);
      },
      read: () => ({html: letterDoc.querySelector('.text-body-royal')?.innerHTML || '', signature: letterDoc.querySelector('.sig-mini')?.textContent || '', expr}),
      refresh: settings => {
        letterDoc.body.classList.remove('dream-float-mode');
        if (settings.mode === 'float') frame.style.setProperty('display', 'none', 'important');
        else if (display) frame.style.setProperty('display', display, priority);
        else frame.style.removeProperty('display');
        if (letterDoc.documentElement.getAttribute('data-dream-theme') !== settings.theme) target.applyVisualTheme?.(settings.theme, false);
        const avatar = letterDoc.getElementById('char-face-img'), face = letterFace(settings, expr);
        if (avatar && face && avatar.getAttribute('src') !== face) avatar.src = face;
        const wrapper = letterDoc.querySelector('.wrapper-v9-fix');
        if (wrapper) wrapper.style.zoom = (settings.fontSize || 16) / (settings.defaultFontSize || 16);
        letterDoc.querySelectorAll('.text-body-royal,.sig-mini').forEach(node => { if (settings.font?.family) node.style.fontFamily = settings.font.family; });
        letterDoc.querySelectorAll('[data-dream-dear],#dream-dear-name').forEach(node => { if (settings.address) node.textContent = settings.address; });
        letterDoc.getElementById('record-btn')?.classList.toggle('is-playing', !!settings.playing);
      }
    };
    const restore = () => {
      // A reused iframe may already belong to a different or cross-origin page.
      try {
        if (frame.contentDocument !== letterDoc) return;
        for (const [name, entry] of originals) if (target[name] === entry.replacement) target[name] = entry.original;
        if (originalStyle === null) frame.removeAttribute('style'); else frame.setAttribute('style', originalStyle);
        letterDoc.body.classList.toggle('dream-float-mode', legacyHidden);
      } catch {}
    };
    state.legacyFrames.set(frame, {letter, restore, document: letterDoc});
    state.letters.add(letter);
    return true;
  }

  function adoptLegacyFrames() {
    for (const frame of doc.querySelectorAll('.mes[mesid] iframe')) adoptLegacyFrame(frame);
  }

  function releaseLegacyFrames() {
    for (const {letter, restore} of state.legacyFrames.values()) { restore(); state.letters.delete(letter); }
    state.legacyFrames.clear();
  }

  const disposeController = () => {
    state.generation++;
    try { state.frame?.contentWindow?.ReaderController?.dispose(); } catch (error) { console.warn('[读者] 清理界面', error); }
    state.frame?.remove();
    state.frame = null;
    resolveReady?.(null);
    resolveReady = null;
    state.ready = null;
  };

  const ensure = () => {
    if (state.stopped) return Promise.resolve(null);
    if (state.ready) return state.ready;
    const generation = ++state.generation;
    const frame = doc.createElement('iframe');
    frame.id = FRAME_ID;
    frame.title = '读者常驻控制器';
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;left:-4px;top:-4px;width:1px;height:1px;opacity:0;pointer-events:none;border:0;margin:0;padding:0';
    state.frame = frame;
    state.ready = new Promise((resolve) => { resolveReady = resolve; });
    frame.addEventListener('load', () => {
      if (state.stopped || state.frame !== frame || generation !== state.generation) return;
      try {
        const target = frame.contentWindow;
        target.__readerRuntimeGeneration = generation;
        target.__readerHostApi = api;
        const helper = new Proxy({}, { get: (_, name) => {
          for (const owner of [globalThis.TavernHelper, win.TavernHelper, globalThis, win]) {
            if (owner && owner[name] !== undefined) return typeof owner[name] === 'function' ? owner[name].bind(owner) : owner[name];
          }
        } });
        target.TavernHelper = helper;
        target.SillyTavern = win.SillyTavern;
        target.Mvu = globalThis.Mvu || win.Mvu;
        target._ = globalThis._ || win._;
        for (const name of ['eventOn','eventMakeFirst','eventEmit','tavern_events','getCurrentMessageId','getAllVariables']) {
          target[name] = globalThis[name] || win[name];
        }
        const script = frame.contentDocument.createElement('script');
        script.textContent = macroText(ASSETS.controller, win, true);
        frame.contentDocument.body.appendChild(script);
        const app = target.ReaderController;
        if (!app) throw new Error('读者控制器未能启动');
        // Keep the complete fixed renderer usable if the first script cannot start.
        if (!options.scriptOwner || !win.__readerScriptInstallation) retireLegacyMenu();
        resolveReady?.(app);
        resolveReady = null;
        // Reattach already-rendered light letters after a script restart. This
        // runs once per controller, without a permanent listener per letter.
        for (const letter of doc.querySelectorAll('iframe')) {
          try { letter.contentWindow?.ReaderLetter?.connect?.(); } catch {}
        }
        notifyLetters();
        doc.dispatchEvent(new win.Event('reader:ready'));
      } catch (error) {
        console.error('[读者] 常驻界面启动失败', error);
        try {
          const target = frame.contentWindow;
          target.__readerControllerAlive = false;
          target.__readerCleanup?.();
        } catch {}
        frame.remove();
        if (state.frame === frame) state.frame = null;
        resolveReady?.(null);
        resolveReady = null;
        state.ready = null;
      }
    }, { once: true });
    frame.srcdoc = '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' + ASSETS.css + '</style></head><body>' + macroText(ASSETS.body, win) + '</body></html>';
    doc.body.appendChild(frame);
    return state.ready;
  };

  function notifyLetters() {
    if (state.stopped) return;
    const settings = api.settings();
    for (const letter of state.letters) {
      if (!letter.frame?.isConnected) { state.legacyFrames.get(letter.frame)?.restore(); state.legacyFrames.delete(letter.frame); state.letters.delete(letter); continue; }
      try { letter.refresh?.(settings); refreshHistoricalLetter(letter, settings, state.legacyFrames.has(letter.frame) ? api : null); } catch { state.legacyFrames.get(letter.frame)?.restore(); state.legacyFrames.delete(letter.frame); state.letters.delete(letter); }
    }
    const controller = state.frame?.contentWindow?.ReaderController;
    controller?.refreshEnvelope?.();
    // Every chat change ends here (new reply, edit, swipe, delete, chat load): the lobby portrait follows
    // the expression of the chat's last letter (getLatestExpression), so it updates even while open.
    try { controller?.refreshLobbyArt?.(); } catch (error) { console.warn('[读者] 刷新大厅立绘', error); }
  }

  // The lobby shows the expression of the newest letter: the last registered letter of the latest floor in
  // document order; otherwise (user message last, a reply without letters, frames not mounted yet) the last
  // letter of the nearest earlier non-user message in the current chat; with no letter at all, 1 (calm).
  function latestExpression() {
    if (state.stopped) return 1;
    const letters = api.getLetters();
    if (letters.length) return EXPR.normalizeExprId(letters[letters.length - 1].expr);
    return EXPR.latestFromChat(win.SillyTavern?.getContext?.()?.chat);
  }

  function latestMessageId() {
    const context = win.SillyTavern?.getContext?.();
    if (Array.isArray(context?.chat)) return context.chat.length - 1;
    try {
      const last = (globalThis.getLastMessageId || win.TavernHelper?.getLastMessageId)?.();
      if (Number.isInteger(last)) return last;
    } catch {}
    return [...doc.querySelectorAll('.mes[mesid]')].reduce((last, message) => Math.max(last, Number(message.getAttribute('mesid')) || 0), -1);
  }

  const api = {
    runtimeVersion: ASSETS.version,
    get scriptOwner() { return options.scriptOwner || null; },
    get canOwnEnvelope() { return state.legacyRetired; },
    getLatestMessageId: latestMessageId,
    retireLegacyMenu,
    getUpdateOptions: () => options.updates || {},
    replaceRuntime: async (request) => {
      const key = state.key;
      if (state.stopped || chatKey(win) !== key) throw Error('聊天已变化，请重新检查更新');
      const url = URL.createObjectURL(new Blob([request.source], {type: 'text/javascript'}));
      let next;
      try { next = await import(/* @vite-ignore */ url); }
      finally { URL.revokeObjectURL(url); }
      if (state.stopped || chatKey(win) !== key) throw Error('聊天已变化，请重新检查更新');
      if (typeof next.start !== 'function' || typeof next.stop !== 'function') throw Error('更新脚本缺少生命周期接口');
      stop();
      const transfer = lifecycle;
      let app;
      try {
        app = await next.start(options);
        if (!app || app.runtimeVersion !== request.version || !await app.ready) throw Error('更新脚本未能启动');
        if (lifecycle !== transfer || running || chatKey(win) !== key || win.ReaderCore !== app) throw Error('聊天或运行脚本已变化，旧更新已取消');
        successor = next;
        return app;
      } catch (error) {
        const owns = app && win.ReaderCore === app;
        if (owns) next.stop();
        if (lifecycle === transfer && !running && chatKey(win) === key && (owns || !win.ReaderCore)) start(options);
        throw error;
      }
    },
    open: async (page = 'lobby') => {
      const key = state.key, generation = state.generation;
      const app = await ensure();
      if (!app || state.stopped || key !== state.key || generation !== state.generation && state.frame?.contentWindow?.ReaderController !== app) return false;
      return app.open(page);
    },
    close: () => state.frame?.contentWindow?.ReaderController?.close(),
    command: async (name, ...args) => {
      const app = await ensure();
      if (!app || state.stopped || chatKey(win) !== state.key || state.frame?.contentWindow?.ReaderController !== app) return false;
      return app.command(name, ...args);
    },
    settings: () => state.frame?.contentWindow?.ReaderController?.settings?.() || {},
    registerLetter(letter) {
      if (state.stopped || !letter.frame?.isConnected) return () => {};
      state.letters.add(letter);
      notifyLetters();
      return () => { state.letters.delete(letter); notifyLetters(); };
    },
    getLetters(messageId) {
      const chat = win.SillyTavern?.getContext?.()?.chat;
      const live = [...state.letters].filter(letter => letter.frame?.isConnected
        && (letter.swipeId == null || String(letter.swipeId) === String(chat?.[Number(letter.messageId)]?.swipe_id ?? 0))
        && (!letter.isCurrent || letter.isCurrent()));
      if (messageId == null) messageId = latestMessageId();
      return live.filter(letter => String(letter.messageId) === String(messageId)).sort((left, right) => {
        const position = left.frame.compareDocumentPosition?.(right.frame) || 0;
        return position & 4 ? -1 : position & 2 ? 1 : 0;
      }).map(letter => {
        const view = letter.read();
        return { ...view, expr: EXPR.normalizeExprId(view?.expr ?? letter.expr), frame: letter.frame };
      });
    },
    getLatestExpression: latestExpression,
    setAudioFocus: (owner) => state.frame?.contentWindow?.ReaderController?.setAudioFocus?.(owner),
    openBooksea: async (action = 'maze') => {
      const app = await ensure();
      if (!app || state.stopped || chatKey(win) !== state.key || state.frame?.contentWindow?.ReaderController !== app) return false;
      return app.openBooksea(action);
    },
    refresh: notifyLetters,
    get ready() { return ensure(); },
    get isAlive() { return !state.stopped; },
    stop,
  };
  running = { state, api, win };
  win.ReaderCore = api;

  const changed = () => {
    if (state.stopped) return;
    const next = chatKey(win);
    if (next === state.key) { notifyLetters(); return; }
    disposeController();
    releaseLegacyFrames();
    state.key = next;
    state.letters.clear();
    void ensure();
  };
  const onChatChanged = changed;
  const refresh = () => { changed(); notifyLetters(); };
  const onFrameLoaded = event => { if (event.target?.tagName === 'IFRAME' && adoptLegacyFrame(event.target)) notifyLetters(); };
  doc.addEventListener('load', onFrameLoaded, true);
  state.stops.push(() => doc.removeEventListener('load', onFrameLoaded, true));
  state.stops.push(releaseLegacyFrames);
  const events = globalThis.tavern_events || win.tavern_events || {};
  const listen = globalThis.eventOn || win.eventOn;
  if (typeof listen === 'function') {
    for (const name of ['CHAT_CHANGED', 'MESSAGE_SENT', 'USER_MESSAGE_RENDERED', 'CHARACTER_MESSAGE_RENDERED', 'MESSAGE_RECEIVED', 'MESSAGE_UPDATED', 'MESSAGE_SWIPED', 'MESSAGE_DELETED', 'GENERATION_ENDED']) {
      if (!events[name]) continue;
      const handle = listen(events[name], name === 'CHAT_CHANGED' ? onChatChanged : refresh);
      if (handle?.stop) state.stops.push(() => handle.stop());
    }
  } else {
    // Preview and hosts without helper events still detect an explicit chat switch.
    doc.addEventListener('reader:chat-changed', onChatChanged);
    state.stops.push(() => doc.removeEventListener('reader:chat-changed', onChatChanged));
  }
  // The host awaits this native event before building world-info/EJS prompts.
  // A fast first send must not race the controller's pure prompt-data cache.
  const context = win.SillyTavern?.getContext?.();
  const source = context?.eventSource, nativeEvents = context?.eventTypes || events;
  if (typeof source?.makeFirst === 'function' && typeof source?.removeListener === 'function' && nativeEvents.GENERATION_AFTER_COMMANDS) {
    const prepare = async (_type, _options, dryRun) => { if (state.stopped || dryRun) return; changed(); await ensure(); };
    source.makeFirst(nativeEvents.GENERATION_AFTER_COMMANDS, prepare);
    state.stops.push(() => source.removeListener(nativeEvents.GENERATION_AFTER_COMMANDS, prepare));
  }
  void ensure();
  return api;
}

export function stop() {
  lifecycle++;
  if (successor) { successor.stop(); return; }
  if (!running) return;
  const { state, api, win } = running;
  running = null;
  state.stopped = true;
  state.generation++;
  state.cancelReady?.();
  for (const dispose of state.stops) { try { dispose(); } catch {} }
  try { state.frame?.contentWindow?.ReaderController?.dispose(); } catch {}
  state.frame?.remove();
  state.letters.clear();
  if (win.ReaderCore === api) delete win.ReaderCore;
}
