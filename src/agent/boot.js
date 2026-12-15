(function (root) {
  'use strict';

  /*
   * 扩展包（reader-ii.ext.js）的启动入口：装配环境 → 记忆 → Agent 内核 → 分卷导演 → 面板，挂到宿主窗口的 ReaderII 上。
   * 两种载体都走这里：酒馆扩展直接加载；酒馆助手脚本在没有扩展时也可以加载同一份包。
   * 重复加载是安全的：已经有实例就什么都不做。
   */
  var modules = root.__ReaderIIModules = root.__ReaderIIModules || {};
  var SETTINGS_NAMESPACE = 'reader_ii';
  var instance = null;

  function publish(host, api) {
    host.ReaderII = api;
    host.ReaderAgent = api.agent;
    host.ReaderMemory = api.memory;
    return api;
  }

  function boot() {
    var env = modules.createEnv(root);
    var host = env.host;
    /* 旧版卡内脚本卸载时，酒馆助手可能还原父窗口属性。保留运行中的助手及其对话、订阅。 */
    if (instance) return publish(host, instance);
    var existing = host.ReaderII;
    if (existing && existing.ready === true && existing.agent && typeof existing.agent.open === 'function') {
      instance = existing;
      return instance;
    }

    var kit = modules.createHostKit(env);
    var llm = modules.createLlmGateway(env);
    var history = modules.createThreadHistory(env, kit);
    var memory = modules.createMemorySystem(env, llm, kit, history);
    var store = modules.createStore(env);
    var journal = modules.createJournal(store);
    var vfs = modules.createVfs({ journal: journal });
    var registry = modules.createRegistry();
    var probe = modules.installPageProbe(env);
    var agent = null, ui = null;
    /* 联网、MCP、后端伴侣（交接 0.6 乙组）。密钥只在本机；三者的设置是助手设置里的 web / mcp / companion 三段。 */
    var secrets = modules.createSecrets(env);
    var agentSettings = function () { return agent ? agent.getSettings() : {}; };
    var companion = null, mcp = null, web = null;
    var net = modules.createNet(env, kit, { secrets: secrets, settings: function () { return agentSettings().web; }, companion: function () { return companion; } });
    companion = modules.createCompanionClient(env, kit, {
      net: net, secrets: secrets, version: modules.READER_AGENT_VERSION,
      settings: function () { return agentSettings().companion; },
      allowed: function () { return agentSettings().mode === 'device'; }
    });

    /* 设置随酒馆账号走（extension_settings）；拿不到时退回 localStorage。 */
    var settingsIo = {
      read: function () {
        var ctx = kit.context();
        var bag = ctx && ctx.extensionSettings && ctx.extensionSettings[SETTINGS_NAMESPACE];
        if (bag && modules.isObject(bag.agent)) return bag.agent;
        return kit.localRead('reader_ii_agent_settings_v1', {});
      },
      write: function (value) {
        kit.localWrite('reader_ii_agent_settings_v1', value);
        var ctx = kit.context();
        if (!ctx || !ctx.extensionSettings) return;
        ctx.extensionSettings[SETTINGS_NAMESPACE] = Object.assign({}, ctx.extensionSettings[SETTINGS_NAMESPACE], { agent: value });
        if (typeof ctx.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
      }
    };

    function describeEnv() {
      var ctx = kit.context() || {};
      var version = '';
      try { version = host.TavernHelper && typeof host.TavernHelper.getTavernHelperVersion === 'function' ? host.TavernHelper.getTavernHelperVersion() : ''; } catch (error) { version = ''; }
      return {
        reader_ii: modules.READER_AGENT_VERSION, carrier: env.carrier,
        tauritavern: !!host.__TAURITAVERN__, tavern_helper: host.TavernHelper ? version || true : false,
        mobile: /Android|iPhone|iPad|Mobile/i.test(String(host.navigator && host.navigator.userAgent || '')),
        character: ctx.name2 || '', chat_length: Array.isArray(ctx.chat) ? ctx.chat.length : 0,
        plugins: agent ? agent.listConnectors().map(function (item) { return item.title; }) : [],
        permission: agent ? agent.permissions.describe() : ''
      };
    }

    var builtins = modules.installBuiltinProviders(vfs, env, kit, { store: store, probe: probe, describeEnv: describeEnv, memory: memory }) || {};
    /* 黑幕的后台数据（ws:/skills-data/kuromaku-game/）对助手与别的包遮蔽；引擎与运行时替它记账时走这个私有存取口。 */
    var kuromakuFiles = builtins.privateFiles ? builtins.privateFiles('skills-data/kuromaku-game', 'kuromaku-game') : null;
    modules.installCoreTools(registry, { vfs: vfs, env: env, kit: kit });
    web = modules.installWebTools(registry, vfs, env, kit, { net: net, secrets: secrets });
    modules.installDeviceTools(registry, vfs, env, kit, { companion: companion });
    function resolveCore() {
      if (host.__ReaderIICore && host.__ReaderIICore.__reader_core_api) return host.__ReaderIICore;
      return host.ReaderCore && host.ReaderCore.__reader_core_api ? host.ReaderCore : null;
    }
    function resolveNativeReader() {
      return host.ReaderCore && host.ReaderCore.__reader_core_api !== true ? host.ReaderCore : null;
    }

    var legacy = modules.createAgentTools(env, kit, {
      core: resolveCore,
      memory: memory,
      shell: function () { return host.ReaderShell || null; },
      openUi: function (tab) { return ui ? ui.open(tab) : null; }
    });
    modules.adoptLegacyTools(registry, legacy);
    var skills = modules.installSkills(registry, vfs, env, store, kit);
    var connectors = modules.installConnectors(registry, env, kit, agentSettings, vfs);

    agent = modules.createAgent(env, llm, kit, memory, {
      history: history, registry: registry, vfs: vfs, journal: journal, connectors: connectors, settingsIo: settingsIo, apiTier: legacy.apiTier,
      requestMoreRounds: function (request) { return ui ? ui.requestMoreRounds(request) : 0; },
      skillRuntime: function () { return runtime; },
      packState: function (name) {
        var status = runtime && runtime.status(name);
        return status ? { enabled: status.enabled, panel: panelState(name) } : null;
      },
      core: resolveCore,
      envLines: function () { return [web ? web.brief() : '', mcp ? mcp.brief() : '', companion.brief()]; }
    });
    mcp = modules.createMcp(env, kit, {
      registry: registry, net: net, secrets: secrets, store: store, version: modules.READER_AGENT_VERSION,
      companion: function () { return companion; },
      settings: function () { return agentSettings().mcp; },
      save: function (value) { agent.saveSettings({ mcp: value }); }
    });
    /* 与面板共用同一套切换约束。运行中的自动交接由引擎在自己的检查点完成。 */
    var threadActions = {
      ready: history.ready, refresh: history.refresh, list: history.list, currentId: history.currentId, canRun: history.canRun,
      isUnbound: history.isUnbound, persistent: history.persistent,
      checkpoint: history.checkpoint
    };
    ['create', 'select', 'remove'].forEach(function (action) {
      threadActions[action] = async function (value) {
        if (agent.isBusy()) throw new Error('请先停止当前任务，再切换或删除对话');
        var result = await history[action](action === 'create' ? undefined : value);
        if (agent.resetThreadState) agent.resetThreadState();
        if (ui && ui.refreshThreads) ui.refreshThreads();
        return result;
      };
    });
    agent.threads = threadActions;
    /* 设置被别处改了（面板、助手自己）时，MCP 工具箱跟着重新登记。 */
    agent.onChange(function (reason) { if (reason === 'settings') { try { mcp.sync(); } catch (error) { /* 登记失败不影响别的 */ } } });
    registry.on('run:start', kit.prepareWorldbooks);
    /* 之前放行过、或已经开到「设备全权」时，每轮开始前看一眼伴侣在不在（一分钟内不重复）；别的用户不会因此多发请求。 */
    registry.on('run:start', function () {
      if (companion.hasSaved() || agent.getSettings().mode === 'device') return companion.status(false);
      return null;
    });
    var updates = modules.createUpdater(env, kit);
    /*
     * 分卷导演：助手的后台子能力，有自己的锁与状态，不随「这张卡」上 Reader-II 的开关走。
     * 它干活时在任务看板上挂牌子（jobs），状态浮窗（jobFloat）只读这块看板。
     * prompt 是正文提示词模块（读者核心的一部分，先于这里加载）：导演往它那里登记「导演简报」这一槽；
     * 只加载了助手模块的环境里没有它，导演照常编纲与巡检，只是没有地方注入。
     */
    var jobs = modules.createJobBoard();
    var jobFloat = null;
    var director = null;
    var kuromaku = null, kuromakuPanel = null, packDock = null;
    function promptRuntime() { var core = resolveCore(); return core && core.prompt || null; }
    /* 浮窗每次重画都要问一遍，所以只读运行时存着的账号级设置（Skill 页配置默认就存在这里），不走 status() 那一整套。 */
    function packFloatOff(name) {
      try {
        var all = runtime.getSettings().settings, row = all && all[name];
        if (row && typeof row.statusFloat === 'boolean') return row.statusFloat === false;
        /* 没存过：照包清单里的默认值。 */
        var item = runtime.get(name), rows = item && item.manifest && item.manifest.settings || [];
        return rows.some(function (r) { return r.key === 'statusFloat' && r.default === false; });
      } catch (error) { return false; }
    }
    var runtime = modules.createSkillRuntime({ env: env, kit: kit, llm: llm, vfs: vfs, agent: agent, registry: registry, journal: journal,
      jobs: jobs, prompt: promptRuntime, open: function (name) { if (ui) ui.open('skills', name); }, privateFiles: kuromakuFiles });
    try {
      director = modules.createDirector(env, kit, llm, {
        vfs: vfs, registry: registry, skills: skills, connectors: connectors, permissions: agent.permissions, journal: journal, jobs: jobs, agent: agent,
        prompt: promptRuntime, onHost: runtime.onHost, hooks: runtime.control('volume-director'), paused: function () { return runtime.getSettings().paused; },
        /* 黑幕在这个聊天里接管后台执导时，导演运行期挂起（不落盘）。 */
        suspended: function () { return kuromaku ? kuromaku.suspendsDirector() : ''; },
        openTab: function (tab) { return ui ? ui.open(tab) : null; }
      });
    } catch (error) { env.console.warn('[ReaderII] 分卷导演启动失败', error); }
    if (director) runtime.register(modules.directorSkillPackage(director, jobs));
    /* 新单人格黑幕：内置行为包 kuromaku-game + 给原版读者世界书的只读桥（globalThis.__ReaderIIKuromaku）。 */
    try {
      /*
       * files：私有存取口（剧本、快照、编局断点都在这里）；vfs 只用来写世界书（新角色建档，经权限与改动记录）。
       * director().planningKit() 给剧本编局借总导演的只读工具、勘察材料与工具轮数设置；条目模板跟导演同一个设置，自动写入是黑幕自己的开关（autoCast）。
       */
      kuromaku = modules.createKuromaku(env, kit, llm, {
        vfs: vfs, files: kuromakuFiles, jobs: jobs, runtime: runtime, registry: registry, core: resolveCore, onHost: runtime.onHost,
        permissions: agent.permissions, journal: journal,
        director: function () { return director; },
        open: function (name, options) { if (ui) ui.open('skills', name, options); }
      });
      agent.setKuromaku(kuromaku);
      if (director && typeof director.syncSuspended === 'function') {
        kuromaku.onChange(function () { director.syncSuspended(); });
        /* 黑幕包的启停、暂停与运行时设置变了（运行时这时发不带 event 字段的 change）：导演跟着改互斥状态。各包广播的事件也会顺带发 change，那些与互斥无关。 */
        runtime.on('change', function (info) { if (!info || !info.event) director.syncSuspended(); });
      }
    } catch (error) { env.console.warn('[ReaderII] 黑幕启动失败', error); }
    /* 防剧透确认框：导演页那四处、Skill 页「数据」卡与黑幕的「查看后台剧本」共用一个；解锁只对当前聊天、这次页面会话有效。 */
    var spoiler = modules.createSpoilerGate ? modules.createSpoilerGate(env, kit, { theme: modules.readerTheme }) : null;
    function panelState(name) {
      return packDock ? { shown: packDock.shown(name), visible: packDock.visible(name), custom: packDock.custom(name), why: packDock.why(name) } : null;
    }
    var removeSkillEntries = modules.installSkillEntries(runtime, registry, env, kit, {
      /* skill_status 附上前端此刻收到的数据（ReaderPack.state），助手写自定义前端时照着它来。 */
      frontend: function (name) { return packDock ? packDock.view(name) : null; },
      panel: panelState
    });
    var customization = modules.installAssistantSpace(vfs, agent, runtime, function () { return packDock; },
      function () { return ui ? ui.inspect() : { open: false }; });
    ui = modules.createAgentUi(env, kit, agent, memory, llm, {
      customization: customization,
      updates: updates,
      netUi: function (panel) { return modules.createNetUi(env, kit, agent, { net: net, secrets: secrets, mcp: mcp, companion: companion, web: web }, panel); },
      shell: function () { return host.ReaderShell || null; },
      core: resolveCore,
      /* 下面才定义的 lobby：助手窗口的「服务台」返回按钮与设置页「这张卡」的开关要用。 */
      lobby: function () { return lobby; },
      director: director, jobs: jobs, skills: runtime, knowledge: skills, spoiler: spoiler,
      kuromaku: function () { return kuromaku; },
      packUi: function () { return packDock; },
      float: function () { return jobFloat; }
    });
    try {
      jobFloat = modules.createJobFloat(env, jobs, {
        isDialogOpen: function () { return ui.isOpen(); },
        dialogShell: function () { return ui.shell(); },
        /* 助手窗口正停在导演页时不重复显示：那一页自己就有完整的进度与日志。 */
        isSuppressed: function (job) { return ui.isOpen() && ui.currentTab() === 'director' && ui.skillOwner() === job.owner; },
        getTheme: function () { return ui.theme(); },
        /*
         * 行为包的牌子：它自己的悬浮球就在页面上时不挂（球与面板写着同样的状态，再挂一张是重复，12-04 用户定）；
         * 球不在（面板显隐关着、这个聊天没在用）时照挂，除非它的「工作状态浮窗」（statusFloat，默认开）关了。导演不受影响。
         */
        getMode: function (job) {
          if (job.owner !== 'director' && (packFloatOff(job.owner) || packDock && typeof packDock.onScreen === 'function' && packDock.onScreen(job.owner))) return 'off';
          return director && job.owner === 'director' ? director.getSettings().floatMode : runtime.getSettings().floatMode;
        }
      });
      if (director) director.onChange(function (reason) { if (reason === 'settings') jobFloat.sync(); });
      runtime.on('change', function () { jobFloat.sync(); });
    } catch (error) { env.console.warn('[ReaderII] 状态浮窗启动失败', error); }
    /* 行为包的悬浮球与面板（ui-packs.js）：通用包走默认排布或它自带的 ui/ 前端；黑幕登记自己的原生前端（童话茶会 / 黑白棋盘）。 */
    try {
      packDock = modules.createPackDock(env, kit, { runtime: runtime, vfs: vfs, jobs: jobs, open: function (name) { if (ui) ui.open('skills', name); } });
      /* 某个包的悬浮球出现或收起：状态浮窗跟着决定挂不挂它的牌子（见上面的 getMode）。 */
      if (jobFloat && typeof packDock.on === 'function') packDock.on(function () { jobFloat.sync(); });
    } catch (error) { env.console.warn('[ReaderII] 行为包前端启动失败', error); }
    try { if (kuromaku && packDock) kuromakuPanel = modules.createKuromakuPanel(env, kit, kuromaku, packDock, { spoiler: spoiler }); } catch (error) { env.console.warn('[ReaderII] 黑幕面板启动失败', error); }

    connectors.refresh();
    try { memory.install(); } catch (error) { env.console.warn('[ReaderII] 记忆系统启动失败', error); }
    skills.loadUserSkills().catch(function () { /* 工作区不可用时没有用户知识 */ });
    mcp.load().catch(function () { /* 没有缓存就等用户点刷新 */ });

    function toast(kind, text) {
      var toastr = env.toastr || host.toastr;
      if (toastr && typeof toastr[kind] === 'function') toastr[kind](text, 'Reader-II');
      else env.console.info('[ReaderII] ' + text);
    }
    function currentCore() { return resolveCore(); }

    var lobby = {
      isEnabled: function () { var core = currentCore(); return !!core && core.isEnabled(); },
      isCoexisting: function () { var core = currentCore(); return !!(core && typeof core.isCoexisting === 'function' && core.isCoexisting()); },
      hasNativeLobby: function () { var native = resolveNativeReader(); return !!(native && typeof native.open === 'function'); },
      openNativeLobby: function (page) {
        var native = resolveNativeReader();
        if (native && typeof native.open === 'function') {
          try { native.open(page || 'lobby'); return true; } catch (error) { env.console.warn('[ReaderII] 打开原版读者大厅失败', error); }
        }
        return false;
      },
      enable: function () { var core = currentCore(); return core ? core.setEnabled(true) : Promise.reject(new Error('读者还没有就绪')); },
      disable: function () { var core = currentCore(); return core ? core.setEnabled(false) : Promise.reject(new Error('读者还没有就绪')); },
      /* 启用的卡打开指定大厅页（默认 lobby），无卡、停用或与原版读者共存时打开助手。 */
      open: async function (page) {
        var core = currentCore();
        var shell = host.ReaderShell;
        if (core && typeof core.isCoexisting === 'function' && core.isCoexisting()) {
          ui.open('chat');
          return true;
        }
        if (core ? !core.isEnabled() : !kit.names().chat) {
          ui.open('chat');
          return true;
        }
        if (!core || !shell || typeof shell.open !== 'function') { toast('warning', '读者界面还没有就绪，请稍等一下再试'); return false; }
        var opened = false;
        try { opened = await shell.open(page || 'lobby'); } catch (error) { env.console.warn('[ReaderII] 大厅打开失败', error); }
        if (!opened) toast('warning', '大厅没能打开：读者界面可能还在准备，稍等几秒再点一次');
        return !!opened;
      }
    };

    /* 导演挂在助手下面（ReaderII.agent.director），也直接挂在 ReaderII 上；看板一并给出来，别的后台功能可以共用浮窗。 */
    agent.director = director;
    /* 给读者大厅（原版与通用版的 legacy-reader.js 共用）：切到黑幕之后的第 4 步引导、面板开关。 */
    var kuromakuApi = kuromaku ? {
      version: 1,
      apiGuide: kuromaku.apiGuide, openModels: function () { var done = kuromaku.openModels(); return done; }, markReviewed: kuromaku.markReviewed,
      phase: kuromaku.phase, publicView: kuromaku.publicView, isActive: kuromaku.isActive,
      panel: function (on) { return kuromaku.setPanel(on !== false).panel; }, panelShown: function () { return kuromaku.getSettings().panel === true; },
      unmask: kuromaku.unmask, declare: kuromaku.declare, confirmQuote: kuromaku.confirmQuote, cancelQuote: kuromaku.cancelQuote,
      victory: kuromaku.victory, restart: kuromaku.restart, onChange: kuromaku.onChange
    } : null;
    var api = {
      version: modules.READER_AGENT_VERSION, ready: true, carrier: env.carrier,
      agent: Object.assign(agent, { open: ui.open, close: ui.close }),
      lobby: lobby, director: director, jobs: jobs, skills: runtime, knowledge: skills, kuromaku: kuromakuApi, packUi: packDock,
      memory: memory, kit: kit, llm: llm, vfs: vfs, updates: updates, mcp: mcp, companion: companion, net: net,
      dispose: function () {
        try { if (jobFloat) jobFloat.dispose(); } catch (error) { /* ignore */ }
        try { if (kuromakuPanel) kuromakuPanel.dispose(); } catch (error) { /* ignore */ }
        try { if (spoiler) spoiler.dispose(); } catch (error) { /* ignore */ }
        try { if (packDock) packDock.dispose(); } catch (error) { /* ignore */ }
        try { if (kuromaku) kuromaku.dispose(); } catch (error) { /* ignore */ }
        try { if (director) director.dispose(); } catch (error) { /* ignore */ }
        removeSkillEntries(); runtime.dispose();
        try { ui.dispose(); } catch (error) { /* ignore */ }
        try { memory.dispose(); } catch (error) { /* ignore */ }
      }
    };
    instance = api;
    publish(host, api);
    runtime.start().catch(function (error) { env.console.warn('[ReaderII] Skill 初始化', error); });

    /* 比我们早加载的插件可以把登记动作排进 __ReaderIIQueue，这里统一执行。 */
    var queue = Array.isArray(host.__ReaderIIQueue) ? host.__ReaderIIQueue.splice(0) : [];
    host.__ReaderIIQueue = { push: function (task) { try { task(api); } catch (error) { env.console.warn('[ReaderII] 插件登记失败', error); } } };
    queue.forEach(function (task) { host.__ReaderIIQueue.push(task); });
    try { host.dispatchEvent(new host.CustomEvent('reader-ii:ready', { detail: { version: api.version } })); } catch (error) { /* ignore */ }
    env.console.info('[ReaderII] 夜梦助手就绪', api.version, env.carrier);
    return api;
  }

  modules.bootReaderII = boot;
  if (root.__READER_II_NO_AUTOBOOT__ !== true) {
    try { boot(); } catch (error) { (root.console || console).error('[ReaderII] 启动失败', error); }
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
