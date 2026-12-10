import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { surfcoreRoot as resolveSurfcoreRoot } from './release-paths.js';
import { openFeatures } from '../core/router.js';
import { openActivity } from '../providers/activity.js';
import { mountProbe, openProbeLog } from './probe.js';
import { qqKey, readWake } from './snapshot.js';
import { createPanelStore, panelHandler } from './panel.js';
import { createMemoryManager } from '../providers/memory-graph.js';
import { openCalendar } from '../providers/calendar.js';
import { calendarHint, calendarIntent, mountCalendarTools } from '../features/calendar-tools.js';
import { mountMemoryHint } from '../features/memory-hint.js';
import { renderNow } from '../features/now-hint.js';
import { toneDirective, toneSystem } from '../features/state-tone.js';
import { openWrites, preferenceEvent } from '../core/state-writes.js';
import { mountStateTools, writeHint } from '../features/state-tools.js';
import { friendBlocks, interactionEvent } from '../providers/friends.js';
import { openCreation } from '../providers/creation.js';
import { creativeHint, creationIntent, creationTool, mountCreationTool, sessionCreationGrant }
  from '../features/creation-tool.js';
import { mountQqSendTool } from '../features/qq-send-tool.js';
import { mountNotifyTool } from '../features/notify-tool.js';
import { mountOwnerToneTool } from '../features/owner-tone-tool.js';
import { ownerToneHint } from '../features/owner-tone-tool.js';
import { mountVoiceTool } from '../features/voice-tool.js';
import { openVoice } from './voice.js';
import { openIntegrationSettings } from './integration-settings.js';
import { openPersonaSettings } from './persona-settings.js';
import { openBiliQr } from './bili-qr.js';
import { mountFriendHint } from '../features/friend-midturn.js';
import { openQqSend } from './qq-send.js';
import { openQqImage } from './qq-image.js';
import { openPressure } from '../providers/pressure.js';
import { routeCapabilities, formatCapabilityLine } from '../core/capability-router.js';
import { loadCapabilities } from '../core/capability-registry.js';
import { openCapabilityLog } from './capability-log.js';
import { toolFlagsFromText } from '../features/tool-policy.js';
import { openLife } from '../providers/life.js';
import { openStateCore } from '../core/state-core.js';
import { ensureSessions } from './sessions-bootstrap.js';

export const name = 'companion-gate';
export const inject = ['systemPrompt','tools','agents','llm'];

const assistantText = message => (message?.content ?? [])
  .filter(part => part?.type === 'text' && typeof part.text === 'string')
  .map(part => part.text).join('');

// 条件工具线索只取本轮未读消息（snapshot.messages），不取 recent 里的旧消息，
// 也不取桥接提示词正文；否则一条旧链接会让 web 工具亮一整天。
function conditionalSource(plain, fresh) {
  const marker = '【本次消息快照】\n';
  const start = typeof plain === 'string' ? plain.indexOf(marker) : -1;
  if (start >= 0) {
    const from = start + marker.length;
    const end = plain.indexOf('\n', from);
    if (end > from) {
      try {
        const packet = JSON.parse(plain.slice(from, end));
        if (Array.isArray(packet?.messages))
          return packet.messages.map(row => JSON.stringify(row)).join('\n');
      } catch { /* 快照损坏时退回已解析的 fresh 行 */ }
    }
  }
  return [plain, ...fresh.map(row => row.text)].join('\n');
}

// Bind one disposable session and QQ conversation. An owner RPC has no
// bridge-specific identity, so the acceptance package uses shareable data.
// 原生注册 qq-chat-v2：SurfCore bundle 拆掉后，preset 不能再依赖它的 patch。
async function registerQqChatPreset(ctx) {
  const info = { at:new Date().toISOString(), existing:null, registered:false, error:'' };
  try {
    const presets = ctx.agentPresets ?? ctx.get?.('agentPresets');
    if (!presets || typeof presets.register !== 'function') { info.error = 'agentPresets unavailable'; return; }
    const list = await presets.list?.() ?? [];
    const existing = list.find(preset => preset.id === 'qq-chat-v2');
    info.existing = existing ? { id:existing.id, broken:existing.broken ?? null } : null;
    if (existing && !existing.broken) return;
    const definition = JSON.parse(readFileSync(new URL('../data/qq-chat-v2.preset.json', import.meta.url), 'utf8'));
    const dispose = await presets.register(definition);
    info.registered = true;
    ctx.effect?.(() => () => { void dispose(); });
  } catch (error) {
    info.error = String(error?.message ?? error);
    throw error;
  } finally {
    try {
      writeFileSync(join(homedir(), '.dsh', 'companion-gate-test', 'state', 'preset-register.json'),
        JSON.stringify(info, null, 2) + '\n');
    } catch { /* 诊断文件写失败不影响注册 */ }
  }
}

export async function apply(ctx, config = {}) {
  // agentPresets 可能在 apply 时还没挂好；用可选注入等它，失败也不阻塞桥。
  const presetReady = new Promise(resolve => {
    let settled = false;
    const done = () => { if (!settled) { settled = true; resolve(); } };
    const run = async host => {
      try { await registerQqChatPreset(host); }
      catch (error) { ctx.logger?.warn?.('[companion-gate] qq-chat-v2 preset: ' + (error?.message ?? error)); }
      finally { done(); }
    };
    if (typeof ctx.inject === 'function') ctx.inject(['agentPresets'], host => { void run(host); });
    else void run(ctx);
    setTimeout(done, 15000).unref?.();
  });
  const { conversationKey } = config;
  let testSessionId = config.testSessionId;
  let bootIds = null;
  // 会话令牌随唤醒下发，但行动回合可能在没有新唤醒时开跑；落盘一份，
  // 插件重载后先读回来，避免行动回合提示里没有凭证。
  const tokenFile = join(config.stateDir ?? join(homedir(), '.dsh', 'companion-gate-test'), 'qq-token.json');
  let lastAgentToken = '';
  try {
    const saved = JSON.parse(readFileSync(tokenFile, 'utf8'));
    if (saved?.key === conversationKey && typeof saved.token === 'string' && saved.token)
      lastAgentToken = saved.token;
  } catch { /* 首次运行没有文件 */ }
  // 首次运行 / 配置丢失 / 会话日志损坏时的兜底：自动建好 main、probe、action
  // 三类会话，统一挂 qq-chat-v2 preset 并归到同一个工作区。失败只告警，
  // 继续走原有手工绑定，不阻塞聊天。
  const waitForServices = async (timeoutMs = 10000) => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (ctx.get?.('sessionController') && typeof ctx.agents?.resume === 'function') return true;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    return false;
  };
  if (config.probe?.autoSessions !== false && qqKey.test(String(conversationKey ?? ''))) {
    // 插件可能比 agent-loop / api 先加载；太早 bootstrap 会报
    // “no agent factory registered / sessionController 不可用”，随后回落到旧会话。
    await waitForServices(10000);
    try {
      const boot = await Promise.race([
        ensureSessions(ctx, {
          config: { roleId:'小鲸鱼', ...config },
          conversationKey,
          preferred: {
            main: testSessionId,
            probe: config.probe?.gameSessionId,
            action: config.probe?.actionSessionId,
          },
          log: line => ctx.logger?.info?.(line),
        }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('bootstrap timeout')), 10000)),
      ]);
      if (boot?.main) { testSessionId = boot.main; config.testSessionId = boot.main; }
      if (boot?.probe) config.probe = { ...(config.probe ?? {}), gameSessionId: boot.probe };
      if (boot?.action) config.probe = { ...(config.probe ?? {}), actionSessionId: boot.action };
      bootIds = boot;
    } catch (error) {
      ctx.logger?.warn?.('[companion-gate] sessions bootstrap: ' + (error?.message ?? error));
    }
  }
  const actionSessionId = config.probe?.actionSessionId || '';
  const isActionSession = id => !!actionSessionId && id === actionSessionId;
  const bound = !!(testSessionId || conversationKey);
  if (!bound && typeof ctx.inject !== 'function') return;
  if (bound && (typeof testSessionId !== 'string' || !testSessionId.trim() || !qqKey.test(conversationKey))) {
    throw new TypeError('须成对配置测试 session ID 与 QQ 对话键');
  }
  const store = createPanelStore({ roleId:'小鲸鱼', ...config });
  // 工具策略/条件门也写一份到 probe.log：它和探针是同一条排障链路，不能只留在
  // DSH 控制台。openProbeLog 自带 best-effort，写失败不影响策略。
  const diagnostic = openProbeLog(config);
  // 乘数从面板设置里实时取，结算时才读；面板保存 probe 页后无需重启。
  const runtime = values => ({...values, multipliers: () => store.multipliers()});
  const options = runtime(store.effective());
  // 兜底建出来的会话覆盖设置页里的旧 id：探针本尊、探针执行都必须落到新会话。
  if (bootIds?.main) options.testSessionId = bootIds.main;
  options.qqToken = () => lastAgentToken;
  // 行动回合看不到主会话聊天，容易把已经聊过的事当新问题。给行动框架一份
  // 最近的主人/自己发言摘要；只读、截断，进的是动作回合的用户消息，不进主会话。
  options.recentHistory = () => {
    try {
      const agent = ctx.agents.get(testSessionId);
      const rows = agent?.session?.deriveMessages?.() ?? [];
      return rows
        .filter(message => (message.role === 'user' || message.role === 'assistant') &&
          !String(message.id ?? '').startsWith('jingban-memory-'))
        .slice(-6)
        .map(message => ({
          role:message.role,
          text:(message.content ?? []).filter(block => block.type === 'text')
            .map(block => block.text).join(' ').replace(/\s+/gu, ' ').trim().slice(0, 120),
        }))
        .filter(message => message.text);
    } catch { return []; }
  };
  if (bootIds?.probe) {
    options.gameSessionId = bootIds.probe;
    options.probe = { ...(options.probe ?? {}), gameSessionId: bootIds.probe };
  }
  if (bootIds?.action) {
    options.actionSessionId = bootIds.action;
    options.probe = { ...(options.probe ?? {}), actionSessionId: bootIds.action };
  }
  // 工具筛选已停用（2026-12-06）：所有工具常驻 schema 最高层。`policy` 保留为
  // null，让原有的 release/gate 调用变成 no-op；probe 动作回合仍由 probe 自己
  // restrict，不影响探针。
  const policy = null;
  const activity = bound ? openActivity(options) : null;
  const warned = new Map();
  const report = (source, error) => {
    if (Date.now() - (warned.get(source) ?? 0) < 60000) return;
    warned.set(source, Date.now());
    ctx.logger?.warn?.('[companion-gate] ' + source + ' ' + (error.code ?? error.name) + ' ' + (error instanceof SyntaxError ? '数据格式错误' : error.message));
  };
  // 能力路由诊断日志沿用 probe.log 的落盘位置；写失败不影响会话。
  const capabilityLog = bound ? openCapabilityLog(config) : null;
  let modules;
  let probe = null;
  const calendar = bound ? openCalendar(options, () => modules.life.at().date) : null;
  const writes = bound && options.stateWrites === true
    ? openWrites(options,calendar,() => modules,report,receipt => probe?.observed?.(receipt)) : null;
  const pressure = writes ? openPressure(options,{fetcher:options.pressureFetch}) : null;
  // state-core 的 life 必须用未包装的 openLife()：modules.life 已经叠过
  // writes.affect() 与 pressure.modify()，再喂给它会把反馈和周期扣分算两遍。
  const stateCore = bound ? createStateCore(options, writes, pressure,
    bound ? openProbeLog(config) : null) : null;
  const makeModules = values => openFeatures(runtime({...values,stateService:writes,pressureService:pressure}),
    () => activity?.last() ?? '', report);
  modules = makeModules(options);
  // 挂在模块上下文里；probe 从 modules.stateCore 取本轮注入与结算用的实例。
  if (stateCore) modules.stateCore = stateCore;
  // 原生 QQ 文件发送：SurfCore 的本机文件服务没配时，创作 send/auto-deliver 和
  // qq_send_file 都走这个；直接调 SnowLuma OneBot HTTP。
  const qqSend = bound ? openQqSend(options) : null;
  // 探针直连创作完成后补一句配文；options 是 mountProbe 实际收到的配置对象。
  if (qqSend) {
    options.sendCaption = text => qqSend.sendText(text);
    config.sendCaption = text => qqSend.sendText(text);
  }
  const qqImage = bound ? openQqImage(options) : null;
  const voice = bound ? openVoice(options) : null;
  const integration = openIntegrationSettings({ root: options.surfcoreRoot ?? undefined });
  const persona = openPersonaSettings();
  const biliQr = openBiliQr();
  // 桥的会话可能在 preset/权限迁移时被自动归档；插件加载时把已知映射恢复回来。
  {
    const known = new Set();
    if (typeof testSessionId === 'string' && testSessionId) known.add(testSessionId);
    try {
      const root = options.surfcoreRoot ?? resolveSurfcoreRoot();
      const saved = JSON.parse(readFileSync(join(root, 'state', 'sessions.json'), 'utf8'));
      for (const id of Object.values(saved?.sessions ?? {})) if (typeof id === 'string' && id) known.add(id);
    } catch { /* 桥状态还没生成 */ }
    ctx.inject?.(['workspaceRegistry'], host => {
      const registry = host.workspaceRegistry;
      for (const id of known) {
        void Promise.resolve()
          .then(() => registry?.unarchiveSession?.(id))
          .catch(error => ctx.logger?.warn?.('[companion-gate] unarchive ' + id + ': ' + (error?.message ?? error)));
      }
    });
  }
  const nativeSend = qqSend
    ? file => qqSend.sendFile({
      path:file.path, name:file.downloadName,
      kind:String(file.mime ?? '').startsWith('image/') || /\.(?:png|jpe?g|webp|gif|bmp)$/iu.test(file.path ?? '')
        ? 'image' : 'file',
    })
    : null;
  const creation = bound && options.creation === true ? openCreation(options,{
    report,transport:options.creationTransport,
    nativeSend,
    // 生图预估金额/参考图上传等运行日志走宿主 logger；不写 life/probe 数据。
    log:line => { try { ctx.logger?.info?.(line); } catch { /* 日志失败不影响创作 */ } },
    life(date) {
      const current = modules.life.at();
      if (!date || date === current.date) return current;
      return {date,day:modules.life.preview(date).day};
    },
  }) : null;
  // 面板“重新生成日程”用默认模型一次性生成；失败只回错误，不写 life。
  async function generateSchedule(prompt) {
    const llm = ctx.get?.('llm');
    const selection = ctx.get?.('agentDefaultModel')?.currentSelection?.();
    if (!llm || typeof llm.stream !== 'function' || !selection?.provider || !selection?.model)
      throw new Error('当前没有可用的默认模型，无法生成日程');
    let text = '';
    const stream = llm.stream({
      provider: selection.provider, model: selection.model,
      maxTokens: 3000, temperature: 0.7,
      messages: [{ role:'user', content:[{ type:'text', text:String(prompt) }] }],
      signal: AbortSignal.timeout(120000),
    });
    for await (const chunk of stream) {
      if (chunk?.type === 'text-delta') text += chunk.text;
      else if (chunk?.type === 'finish' && chunk.reason?.kind === 'error')
        throw new Error(chunk.reason.failure?.message ?? '模型生成失败');
    }
    return text.trim();
  }
  if (creation) {
    // 启动就绪日志（同时落证明文件）：面板 /api/creation/status 读的是同一份 health()。
    // 自主创作设置已停用，这里只报 image/song provider 是否可用，不再报 auto。
    try {
      const line = creation.statusLine();
      ctx.logger?.info?.(line);
      openProbeLog(config)(line);
    } catch (error) { report('creation.status-log', error); }
    const timer = setInterval(() => { void creation.pump().catch(error => report('creation.worker',error)); },3000);
    timer.unref?.();
    ctx.effect?.(() => () => { clearInterval(timer); creation.stop(); });
  }
  const memoryManager = createMemoryManager(() => modules.whale, { report });
  // Demotion/archival is a periodic sweep, not a per-turn cost. A broken memory
  // file only produces a log line and never blocks recall.
  if (bound) {
    const sweep = () => {
      try { memoryManager.demoteStale(); }
      catch (error) { report('memory.demote', error); }
    };
    sweep();
    const memoryTimer = setInterval(sweep, 6 * 60 * 60 * 1000);
    memoryTimer.unref?.();
    ctx.effect?.(() => () => clearInterval(memoryTimer));
  }
  if (writes) {
    const retry = () => { try { writes.retry(); } catch (error) { report('event.retry',error); } };
    retry();
    const timer = setInterval(retry,30_000);
    timer.unref?.();
    ctx.effect?.(() => () => clearInterval(timer));
  }
  if (pressure) {
    const tick = () => { void pressure.poll().catch(error => report('pressure.monitor',error)); };
    tick();
    const timer = setInterval(tick,30_000);
    timer.unref?.();
    ctx.effect?.(() => () => clearInterval(timer));
  }
  probe = bound && (options.probe.enabled || typeof ctx.inject === 'function')
    ? mountProbe(ctx,options,modules,activity,report,writes,creation,pressure) : null;
  ctx.inject?.(['webServer','connection'], function companionPanel(web) {
    if (typeof web.connection.requestRejection !== 'function') return;
    const dshPort = web.webServer?.port ?? web.connection?.port ?? null;
    if (dshPort) integration.setDshUrl('http://127.0.0.1:' + dshPort);
    // 移除 SurfCore 插件后，桥由魂核自己保活；已经在跑时 ensure 是空操作。
    void presetReady.then(() => integration.ensureBridge()).then(result => {
      if (result?.ok === false) report('bridge.ensure', new Error(result.error ?? '启动失败'));
    }).catch(error => report('bridge.ensure', error));
    const handler = panelHandler({
      connection:web.connection, store, bound, activity, calendar, writes, creation, pressure, voice, integration, biliQr, persona, getModules:() => modules,
      memoryManager,
      stateCore:() => stateCore, stateSessionId:testSessionId, stateDir:options.stateDir,
      generateSchedule,
      diagnostics:() => probe?.diagnose?.() ?? null,
      status:() => probe?.status() ?? {phase:bound ? 'disabled' : 'unbound', remainingMs:null},
      activate(next, page) {
        if (page !== 'probe') Object.assign(modules, makeModules(next));
        // 面板保存可能改了日程或游戏会话；state-core 用同一份配置重建，
        // 否则注入块的数值会停在旧 life 上。
        try { stateCore?.refresh(runtime(next)); } catch (error) { report('state-core.refresh', error); }
        try { voice?.configure(next.voice); } catch (error) { report('voice.configure', error); }
        // 设置页里的 game/action 可能还是旧 id；兜底会话一旦绑定成功，
        // 面板保存不能把它改回去，否则探针会串回老会话。
        const pinned = { ...next.probe };
        if (bootIds?.probe) pinned.gameSessionId = bootIds.probe;
        if (bootIds?.action) pinned.actionSessionId = bootIds.action;
        probe?.configure(pinned);
      },
    });
    web.effect(() => web.webServer.register({kind:'prefix', path:'/dsh-companion', handler}));
  });
  if (!bound) {
      return;
  }
  const sessions = new WeakMap();
  const talkCalls = new Map();
  const talkTextOf = args => {
    try {
      const value = typeof args === 'string' ? JSON.parse(args) : args;
      const messages = value?.text ?? value?.messages ?? value?.message;
      const text = Array.isArray(messages) ? messages.join(' / ') : String(messages ?? '');
      return { text:text.replace(/\s+/g, ' ').trim().slice(0, 300),
        key:String(value?.key ?? '').trim() };
    } catch { return {text:'',key:''}; }
  };
  // 群聊专用工具绝不能出现在私聊 schema 里：私聊还要跑魂核心跳，不能让她
  // 在私聊里调用 qq_send_burst / 群历史 / 群记忆之类的东西把回合拖住。
  // 这是“按会话类型静态裁剪”，不是按消息动态开关，所以不会破坏缓存前缀。
  const privateHiddenTools = Object.freeze([
    'qq_send_burst','qq_send_group_message','qq_get_group_history','qq_get_group_members',
    'qq_list_groups','qq_get_active_members','qq_send_poke',
    'qq_memory_append','qq_memory_query','qq_memory_remove','qq_memory_clear',
    'qq_slang_query','qq_slang_submit',
  ]);
  const isPrivateManaged = String(config.conversationKey ?? '').startsWith('private:');
  const isPrivateHiddenTool = name => typeof name === 'string' &&
    privateHiddenTools.some(wanted => name === wanted || name.endsWith('__' + wanted));
  // DSH 的 restrict 会同步触发 tools/change。绝不能在 tools/change 里再无条件
  // restrict：会形成 restrict → tools/change → restrict 的死循环，表现就是
  // 回话窗口一激活整个插件 UI 一直 loading。这里只记已经下发的 deny 名单，
  // 且不监听 tools/change；新工具在下一轮 claim / agent created 时补一次。
  const privateHiddenScopes = new WeakMap();

  function hidePrivateToolSchemas(agent) {
    if (!isPrivateManaged || !agent || agent.session?.id !== testSessionId) return;
    try {
      const definitions = agent.ctx?.tools?.definitions?.() ?? [];
      const known = privateHiddenScopes.get(agent) ?? new Set();
      const deny = definitions.map(row => row?.name)
        .filter(name => isPrivateHiddenTool(name) && !known.has(name));
      if (!deny.length) return;
      agent.ctx.tools.restrict({ deny });
      for (const name of deny) known.add(name);
      privateHiddenScopes.set(agent, known);
    } catch (error) {
      try { ctx.logger?.warn?.('[companion-gate] private-tool-hide ' + (error?.message ?? error)); } catch { /* ignore */ }
    }
  }
  // 注册期/晚注册都补一次；私聊 agent 可能早于 MCP 工具存在。
  ctx.on('agent/created', ({ agent } = {}) => hidePrivateToolSchemas(agent));
  // 防线：即使 schema 被别的路径放出来，私聊里也不允许执行群专用工具。
  if (typeof ctx.tools?.guard === 'function') {
    ctx.tools.guard(exec => {
      if (!isPrivateManaged || exec?.agent?.session?.id !== testSessionId) return undefined;
      return isPrivateHiddenTool(exec.name) ? '群聊工具只在群聊会话使用' : undefined;
    });
  }
  // 同一回合内 qq_wait_for_messages / qq_read 新收到的消息里如果出现友人账名字，
  // 在下一 step 的 system 段补注入；不再要求她主动调 companion_memory_read。
  const friendHint = writes ? mountFriendHint(ctx,{
    testSessionId, book:writes.friends,
    ownerView:String(options.conversationKey ?? '').startsWith('private:'),
  }) : null;
  if (creation && typeof ctx.tools?.register === 'function') {
    mountCreationTool(ctx,creation,agent => {
      if (isActionSession(agent?.session?.id)) {
        return probe?.actionCreationGrant?.() ?? sessionCreationGrant(null,'action/' + agent.session.id);
      }
      if (agent?.session?.id !== testSessionId) return null;
      const state = sessions.get(agent.session);
      if (state?.turn == null) return null;
      // 探针回合只认探针 grant：创作类动作有 grant.kinds，其它动作本回合没有创作
      // 工具，这里必须返回 null，不能让下面的会话级授权漏进探针回合。
      const internal = probe?.creationGrant(state.turn);
      if (internal) return internal;
      // 动作回合不再裁工具，companion_create 也不再用 probeTurn 一刀切隐藏；
      // 按普通会话级授权放行，让她在行动回合自己判断要不要画/唱。
      if (probe?.probeTurn?.(state.turn))
        return sessionCreationGrant(state.creative,'probe-action/' + state.turn);
      // 普通用户对话：会话级创作授权（kinds 按最近用户消息推断，推不出默认两种，
      // status 常给，send 只在明确“发给我”时给）。
      return sessionCreationGrant(state.creative,'turn/' + state.turn);
    },(action,job) => {
      if (job.ok === false) probe?.failed(action,job.error);
      else probe?.saved(action,{...job,itemId:job.id,operationId:job.id});
    },{
      // 主会话常驻可见：没有创作意图的普通回合也要能选到 companion_create。
      // 探针动作回合仍由 probe.claim 的 restrict({allow}) 隐藏；游戏会话不是 testSessionId。
      visible: agent => agent?.session?.id === testSessionId || isActionSession(agent?.session?.id),
      // 本机 QQ 文件服务未配置时的原生回退；file 来自 creation.file()。
      sendFile: nativeSend ?? undefined,
      // 主人发来的衣服/人物图：读取 QQ 消息图片，登记成参考素材。
      attachImage: async (input, agent) => {
        const state = sessions.get(agent?.session);
        const messageId = input.messageId ?? state?.imageMessageId;
        if (!messageId) throw Object.assign(new Error('本轮没有可用的图片消息；请传 messageId'),
          { stateCode:'invalid_input' });
        if (!qqImage) throw Object.assign(new Error('QQ 图片读取通道未初始化'),
          { stateCode:'delivery_unconfigured' });
        const image = await qqImage.fetchImage({
          messageId, token:state?.sessionToken, index:input.index ?? 1,
        });
        return creation.addAsset({
          kind:input.assetKind ?? 'wardrobe',
          name:input.name || '主人发的参考图',
          base64:image.base64,
          note:input.note ?? '',
        });
      },
    });
    // 启动即落一行证据：注册确实执行（面板 / probe.log 都能看到）。
    try {
      const line = '[creation] tool registered name=' + creationTool + ' visible=main-session';
      ctx.logger?.info?.(line);
      openProbeLog(config)(line);
    } catch (error) { report('creation.tool-log', error); }
  }
  if (typeof ctx.tools?.register === 'function') mountQqSendTool(ctx, qqSend, testSessionId, actionSessionId);
  if (typeof ctx.tools?.register === 'function') mountCalendarTools(ctx,calendar,agent => {
    if (isActionSession(agent?.session?.id)) {
      const grant = probe?.actionWriteGrant?.();
      return grant?.calendar ? {targets:grant.targets ?? [],read:true,mode:'read',unified:!!writes} : null;
    }
    if (agent?.session?.id !== testSessionId) return null;
    const state = sessions.get(agent.session);
    if (!state || state.turn == null) return null;
    // 普通对话先按“这一回合的日程意图 + 会话可写目标”判定（会话原有权限）。
    // 这条路径必须始终保留：没有探针 grant 不等于没有日历权限。
    const mode = state.mode || (state.access?.targets?.includes('plan') ? 'read' : '');
    if (mode) return {...state, mode, unified:!!writes};
    // 探针动作回合：原有判定不成立时，才叠加 writeGrant 给出的日历读权限
    //（plan.complete / plan.arrange / schedule.view）。日历写永远不在这里授权。
    if (probe?.writeGrant(state.turn)?.calendar) return {...state, mode:'read', unified:!!writes};
    return null;
  });
  if (writes && typeof ctx.tools?.register === 'function') mountStateTools(ctx,writes,agent => {
    if (isActionSession(agent?.session?.id))
      return probe?.actionWriteGrant?.() ?? {targets:[],read:true,relation:null};
    if (agent?.session?.id !== testSessionId) return null;
    const state = sessions.get(agent.session);
    if (state?.turn == null) return null;
    const internal = probe?.writeGrant(state.turn);
    if (internal) return internal;
    // 记忆读取是只读工具：普通对话即使没有写授权/日历意图，也应随时可读；
    // 否则用户临时提一个名字，她连 companion_memory_read 都调不到（unknown tool）。
    return state.access ?? { targets:[], read:true, relation:null };
  },(agent,action,result) => {
    if (action) {
      if (result.ok === false) probe?.failed(action,result.error);
      else probe?.saved(action,result);
    }
    else if (result.saved?.layer === 'L1') {
      const state = sessions.get(agent.session);
      if (state) state.explicitL1 = true;
    }
  },() => modules.whale);
  if (typeof ctx.tools?.register === 'function') mountNotifyTool(ctx, qqSend, testSessionId, actionSessionId);
  if (writes) mountOwnerToneTool(ctx, {
    writes, stateDir: options.stateDir ?? config.stateDir, testSessionId, probe, sessions, report,
  });
  if (typeof ctx.tools?.register === 'function') mountVoiceTool(ctx, voice, qqSend, testSessionId, () => {
    try { return stateCore?.forSession?.(testSessionId)?.snapshot?.({ at:Date.now() }) ?? null; }
    catch { return null; }
  }, key => openQqSend({ ...config, conversationKey:key }));
  // 本地语音热机：voxd/GSV 首次 4~6 秒；启动后异步预热，不阻塞插件。
  if (voice) {
    setTimeout(() => {
      void voice.warmup().then(result => {
        if (result?.ok) ctx.logger?.info?.('[voice] warmup ok engine=' + result.engine + ' ' + result.durationMs + 'ms');
        else if (result?.reason) ctx.logger?.info?.('[voice] warmup skipped ' + result.reason);
      }).catch(error => report('voice.warmup', error));
    }, 2000).unref?.();
  }
  ctx.on('tools/result', (_exec,result) => {
    const exec = _exec;
    if (exec?.agent?.session?.id !== testSessionId && !isActionSession(exec?.agent?.session?.id)) return;
    if (result?.isError === true) return;
    if (exec.name === 'companion_notify_owner') {
      try { probe?.notified?.(); } catch (error) { report('probe.notify-receipt', error); }
    }
  });
  ctx.on('session/event', (session, event) => {
    // 任何会话（主/行动/游戏）发送成功都记下正文，行动回执里要带上她说了什么。
    if (event.type === 'tool/call') {
      const tool = (event.data?.message?.content ?? []).find(block => block?.type === 'tool-call' &&
        (block.name === 'mcp__snowluma__qq_send_message' || block.name === 'companion_send_voice'));
      if (tool?.id) talkCalls.set(String(tool.id), talkTextOf(tool.arguments));
    } else if (event.type === 'tool/result') {
      const result = event.data?.message;
      if (result?.toolCallId && talkCalls.has(String(result.toolCallId))) {
        const info = talkCalls.get(String(result.toolCallId));
        talkCalls.delete(String(result.toolCallId));
        if (result.isError !== true) {
          try { probe?.sent?.(info.text, info.key); } catch (error) { report('probe.talk-receipt', error); }
        }
      }
    }
    if (probe?.isActionSession?.(session.id)) {
      const {turn} = event.data ?? {};
      if (event.type === 'turn/start') probe.start(turn,session.id);
      else if (event.type === 'assistant/message') probe.reply(turn,assistantText(event.data.message),session.id);
      else if (event.type === 'turn/end') {
        probe.end(turn,event.data.reason?.kind,session.id);
        try { policy?.release?.(ctx.agents.get(session.id)); } catch (error) { report('tool-policy.release', error); }
      }
      return;
    }
    if (probe?.isGameSession(session.id)) {
      const {turn} = event.data ?? {};
      if (event.type === 'turn/start') probe.start(turn,session.id);
      else if (event.type === 'assistant/message') probe.reply(turn,assistantText(event.data.message),session.id);
      else if (event.type === 'turn/end') {
        probe.end(turn,event.data.reason?.kind,session.id);
        try { policy?.release?.(ctx.agents.get(session.id)); } catch (error) { report('tool-policy.release', error); }
      }
      return;
    }
    if (session.id !== testSessionId) return;
    if (event.type === 'turn/start') {
      friendHint?.clear({session});
      // The probe confirms every followup against a real turn/start; treat the
      // boundary as the single proof that a wake opened work.
      probe?.start(event.data.turn);
      // 上一轮的条件工具 deny 只在那一轮有效；新回合从未知线索开始，等 claim 再算。
      try { policy?.release?.(ctx.agents.get(session.id)); } catch (error) { report('tool-policy.release', error); }
      // 先按“没有线索”隐藏条件工具，claim 命中线索后再放开；避免无 claim 的回合
      // 把转发/表情/联网工具白亮在 schema 里。
      try { policy?.gate?.(ctx.agents.get(session.id), {}); } catch (error) { report('tool-policy.gate', error); }
      const state = sessions.get(session) ?? { seen: new Set(), admittedText: null, probeBlock: '' };
      state.turn = event.data.turn;
      state.text = '';
      state.dynamicText = '';
      state.dynamicTurn = null;
      state.toolFlags = {};
      state.currentIds = new Set();
      state.mode = '';
      state.access = null;
      state.creative = null;
      state.sessionToken = '';
      state.imageMessageId = null;
      state.auto = [];
      state.explicitL1 = false;
      state.claimedAt = null;
      sessions.set(session, state);
    } else if (event.type === 'system/message') {
      const state = sessions.get(session);
      if (state && state.turn === event.data.turn) state.admittedText = state.text;
    } else if (event.type === 'assistant/message') {
      // The probe decision is ordinary assistant text in this same session;
      // keep the latest step's text until turn/end parses it.
      probe?.reply(event.data.turn, assistantText(event.data.message));
    } else if (event.type === 'turn/end') {
      probe?.end(event.data.turn, event.data.reason?.kind);
      const state = sessions.get(session);
      if (!state || state.turn !== event.data.turn) return;
      if (['completed', 'max-tokens'].includes(event.data.reason?.kind)) {
        if (writes && options.autoMemory !== false && !modules.whale.external && !state.explicitL1) for (const input of state.auto) {
          try {
            const fact = preferenceEvent(input,state.claimedAt);
            if (fact) writes.applyEvent(fact);
          } catch (error) { report('conversation.preference',error); }
        }
        for (const id of state.currentIds) state.seen.add(id);
        while (state.seen.size > 512) state.seen.delete(state.seen.values().next().value);
      }
      state.currentIds.clear();
      state.text = '';
      state.mode = '';
      state.access = null;
      state.creative = null;
      state.auto = [];
      state.turn = null;
      state.toolFlags = {};
      try { policy?.release?.(ctx.agents.get(session.id)); } catch (error) { report('tool-policy.release', error); }
    }
  });
  ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
    if (probe?.isActionSession?.(agent.session?.id)) { probe.claim(agent,message,turn); return; }
    if (probe?.isGameSession(agent.session?.id)) { probe.claim(agent,message,turn); return; }
    const state = sessions.get(agent.session);
    if (!state || state.turn !== turn) return;
    hidePrivateToolSchemas(agent);
    // The newest claimed user input supersedes prior input, including misses.
    state.text = '';
    state.dynamicText = '';
    state.dynamicTurn = null;
    state.mode = '';
    state.access = null;
    state.creative = null;
    state.auto = [];
    state.explicitL1 = false;
    state.currentIds.clear();
    const action = probe?.claim(agent,message,turn);
    if (action != null) {
      state.toolFlags = {};
      try { policy?.release?.(agent); } catch (error) { report('tool-policy.release', error); }
      state.text = action;
      return;
    }
    if (message.role !== 'user' || message.source?.kind !== 'user') return;
    const rpc = typeof message.source.rpcId === 'string' && !!message.source.rpcId;
    const fresh = rpc ? readWake(message.content,conversationKey,!!(writes || creation),
      [options.roleId,...(Array.isArray(options.friendAddressAliases) ? options.friendAddressAliases : [])])
      .filter(row => !row.id || !state.seen.has(row.id)) : [];
    if (fresh.length && pressure) {
      try { pressure.observe(fresh); } catch (error) { report('pressure.contact',error); }
    }
    for (const row of fresh) if (row.id) state.currentIds.add(row.id);
    const routed = modules.route(fresh);
    // The block above is exactly what will be injected, so its ids are the
    // recall hits. Flush once here; search itself stays read-only and fast.
    if (routed.hits?.length) {
      try { memoryManager.recordHits(routed.hits); }
      catch (error) { report('memory.hits', error); }
    }
    const plain = message.content?.filter(part => part?.type === 'text').map(part => part.text).join('\n') ?? '';
    const tokenMatch = /【会话令牌】\s*([A-Za-z0-9_-]{8,})/u.exec(plain);
    if (tokenMatch) {
      state.sessionToken = tokenMatch[1];
      lastAgentToken = tokenMatch[1];
      try { writeFileSync(tokenFile, JSON.stringify({ key: conversationKey, token: lastAgentToken, at: Date.now() })); }
      catch { /* 落盘失败不影响本轮 */ }
    }
    const imageRow = fresh.find(row => row.hasMedia || (Array.isArray(row.media) && row.media.length));
    if (imageRow) state.imageMessageId = imageRow.messageId ?? imageRow.id ?? null;
    // 条件工具线索只看「本次消息快照」里的本轮未读消息（或原生输入），不看桥接
    // 提示词正文，也不看 recent 旧消息；SurfCore 的唤醒提示里本身就有“搜索/工具”
    // 等说明，整段扫描会让 web 每轮命中。
    const flagText = conditionalSource(plain, fresh);
    const flags = toolFlagsFromText(flagText);
    state.toolFlags = flags;
    try { policy?.gate?.(agent, flags); } catch (error) { report('tool-policy.gate', error); }
    // An invalid or differently bound QQ envelope never qualifies as native input.
    const inputs = fresh.length ? fresh.map(row => row.text) :
      plain.includes('【本次消息快照】') ? [] : [plain];
    // v1 只观测：capabilities.enabled 预留给后续注入，默认 false；本版无论开关
    // 都只把打分写进日志，不改变 state.text。对主会话的每次用户输入跑一次。
    const capabilityText = inputs.map(text => String(text ?? '')).filter(text => text.trim()).join('\n');
    if (capabilityText) {
      try {
        const capabilityLine = '[capability] ' +
          formatCapabilityLine(routeCapabilities(capabilityText, loadCapabilities()));
        capabilityLog?.(capabilityLine);
        ctx.logger?.info?.(capabilityLine);
      } catch (error) { report('capability.router', error); }
    }
    if (creation) {
      const owners = fresh.filter(row => row.owner && row.peer);
      const requested = creationIntent(fresh.length ? owners.map(row => row.text) : inputs);
      if (requested) state.creative = {...requested,id:'turn/' + (owners.at(-1)?.id ?? message.id ?? state.turn)};
    }
    state.mode = inputs.map(calendarIntent).reduce((mode,next) =>
      next === 'write' || !mode ? next : mode, '');
    // 缓存分层：会随每轮变化的「记忆检索结果/当下/数值/创作提示」放在回合末尾的
    // 动态 user 消息里；system prompt 只保留稳定内容。system 前缀稳定后，历史
    // 才能命中 prompt cache，不会每句都按 cache miss 重算 190k。
    state.dynamicText = routed.text ?? '';
    const actionReceipt = probe?.takeActionReceipt?.();
    if (actionReceipt) {
      const at = new Date(actionReceipt.at).toLocaleTimeString('zh-CN',
        {hour12:false,hour:'2-digit',minute:'2-digit'});
      state.dynamicText = [state.dynamicText,
        '【最近行动】' + at + ' ' + actionReceipt.summary].filter(Boolean).join('\n');
    }
    state.text = state.mode && !routed.features.includes('calendar.guide') ? calendarHint : '';
    if (state.creative) state.dynamicText = [state.dynamicText,creativeHint].filter(Boolean).join('\n\n');
    if (state.creative && state.imageMessageId) {
      state.dynamicText = [state.dynamicText,
        '【本轮带图】这条消息带图片。要当参考图：先 companion_create action=attach（messageId=' +
        state.imageMessageId + '，衣服用 assetKind=wardrobe，人物用 cast，场景用 scene），' +
        '再把返回的 assetId 放进 submit 的 extraRefs；autoRefs 仍会带她的衣柜/人物。' +
        'prompt 由你组织：写清试穿/换装后的样子、场景、动作和镜头。'].filter(Boolean).join('\n\n');
    }
    let pressureShown = false;
    if (pressure && inputs.some(text => text.trim()) && !routed.features.includes('life.mood')) {
      const live = modules.life.at();
      if (live.pressure?.mood >= 0.5 || live.pressure?.energy >= 0.5) {
        // 这里也读 state-core 快照：状态修正/反馈/压力之后的值，不能再用未修正的
        // life.at() 另报一套数。
        let points = null;
        try { points = stateCore?.forSession?.(testSessionId)?.snapshot?.({ at:Date.now() }); }
        catch { points = null; }
        const mood = points ? points.mood : Math.round((live.mood.valence+1)*50);
        const energy = points ? points.energy : Math.round(live.energy);
        const stateText = '【当前数值】心情 '+mood+'/100，精力 '+energy+'/100。';
        state.dynamicText = [state.dynamicText,stateText].filter(Boolean).join('\n\n');
        pressureShown = true;
      }
    }
    if (writes && inputs.some(text => text.trim())) {
      const privateChat = conversationKey.startsWith('private:');
      const speaker = fresh.at(-1);
      const ownerChat = !fresh.length || privateChat && speaker?.owner && !!speaker.peer;
      // 群里主人点名记某个群友时，不能被“当前说话人”绑死：给一个可自由填 qq/name
      // 的 relation 授权；普通群友仍只能更新当前对话对象。
      const relation = ownerChat ? {} : speaker?.peer
        ? (speaker.owner ? {peer:null,free:true}
          : {peer:{qq:speaker.peer,name:speaker.sender}})
        : null;
      const targets = [];
      if (!modules.whale.external && (ownerChat || options.groupMemoryWrites === true)) targets.push('memory');
      if (ownerChat) targets.push('plan','life');
      if (relation) targets.push('relation');
      state.access = {targets,read:true,relation,messageId:speaker?.id ?? message.id ?? state.turn};
      try {
        for (const row of fresh) if (row.owner) writes.friends.observeOwner(row.peer);
        let updated = false;
        for (const row of fresh) {
          const event = interactionEvent(row);
          if (event) { writes.applyEvent(event); updated = true; }
        }
        const sourceRows = fresh.length ? fresh : [{text:plain}];
        // 每次非主人发言都算一次「聊天」：自动建档、累加次数；到阈值时提示她
        // 用 companion_update 总结这个人。普通聊天只涨很小的好感，骂人/开黄腔
        // 仍由 interactionEvent 的高权重负分主导。
        const friendNotes = [];
        for (const [index,row] of fresh.entries()) {
          if (!row || row.owner || row.isSelf || row.self || !row.peer) continue;
          try {
            const chat = writes.friends.touch({qq:row.peer,name:row.sender,at:row.time ?? Date.now(),
              eventId:row.messageId ?? row.id ?? (state.turn + ':' + index), create:row.direct === true});
            if (chat?.due) friendNotes.push('【友人账·该总结了】' + (chat.name || row.sender || row.peer) +
              ' 已经和你聊了 ' + chat.count + ' 次。用 companion_update target=relation 更新你对他的看法' +
              '（note/relation/tier）；没新内容就保持。');
          } catch (error) { report('friends.touch', error); }
        }
        const block = friendBlocks({rows:sourceRows,ownerView:ownerChat,book:writes.friends});
        const mood = updated && !pressureShown && !routed.features.includes('life.mood') ? modules.life.mood(modules.life.at()) : '';
        state.text = [state.text,block,mood,...friendNotes].filter(Boolean).join('\n\n');
      } catch (error) { report('friends',error); }
      state.claimedAt = Date.now();
      state.auto = !fresh.length ? (message.id ? [{id:message.id,text:plain}] : [])
        : privateChat ? fresh.filter(row => row.owner) : [];
      if (targets.length) {
        const relationHint = relation ? ' 人物印象用 relation。主人点名记某个群友时，用 companion_update target=relation，patch 填 qq/name/note；普通群友只能记当前对话对象。必要时用 companion_memory_read 的 view=relation 查版本。评价和备注留在友人账，按当前谈话自然回复。' : '';
        const hint = writeHint + ' 本轮可写 ' + targets.join('、') + '。' + relationHint;
        const context = state.text.replace(calendarHint,'【待办与约定】用日历工具查日期、进度和历史。日历写入以保存回执为准。');
        state.text = [hint,context].filter(Boolean).join('\n\n');
      }
    }
    // 工具筛选已停：所有工具常驻在 schema 最高层；不再按本轮线索动态开关条件
    // 工具，也不往 system 里追加「本轮工具」提示（那会破坏缓存前缀）。
    // 「当下」也放到回合末尾：它每分钟都变，放 system 会让整个前缀缓存失效。
    try {
      let points = null;
      try { points = stateCore?.forSession?.(testSessionId)?.snapshot?.({at:Date.now()}); } catch { points = null; }
      const live = modules.life.at();
      const moodValue = points?.mood ?? Math.round((live.mood?.valence ?? 0) * 50 + 50);
      const energyValue = points?.energy ?? Math.round(live.energy);
      let nowText = '';
      if (options.now?.enabled !== false) nowText = renderNow(live, {mood:moodValue,energy:energyValue});
      const tone = toneDirective(moodValue,energyValue);
      const passive = isPrivateManaged ? ownerToneHint : '';
      state.dynamicText = [nowText,tone,passive,state.dynamicText].filter(Boolean).join('\n\n');
    } catch (error) { report('now.dynamic', error); }
  });
  // When a provider supports in-history system updates, the default may append
  // a second system message while retaining the old one. At a change of our
  // block, ask the loop to rebaseline its system prompt for this test session.
  ctx.on('agent/pre-step', async ({ agent, turn, step }, next) => {
    let decision = await next();
    const sid = agent.session.id;
    const game = probe?.isGameSession(sid);
    if ((sid === testSessionId || game) && decision.kind === 'enter' && decision.messages) {
      // The DSH inbox is durable. A wake left over from an unloaded instance
      // has no live owner and must never turn into an ordinary tool-using turn.
      const keep = decision.messages.filter(m => m.source?.kind !== 'companion-probe' || probe?.ownsTurn(turn,m.id,sid));
      if (keep.length !== decision.messages.length) {
        if (!keep.some(m => m.source?.kind !== 'runtime-context')) return {kind:'reject',reason:'过期的内部唤醒'};
        decision = {...decision,messages:keep};
      }
    }
    if ((sid === testSessionId || game || isActionSession(sid)) && probe) decision = probe.preStep(agent,turn,step,decision);
    if (game) return decision.kind === 'enter' ? {...decision,startsRequestSeries:true} : decision;
    const state = sessions.get(agent.session);
    if (decision.kind !== 'enter' || !state || state.turn !== turn) return decision;
    // 动态状态只在本回合第 1 步追加一次；后续 step 已在历史里，重复追加会
    // 在 transcript 里堆出多份「本轮状态」，也会污染下一轮前缀。
    if (state.dynamicText && step === 1 && state.dynamicTurn !== turn) {
      state.dynamicTurn = turn;
      decision = {...decision,messages:[...decision.messages,
        { id:randomUUID(), role:'user', source:{ kind:'companion-state' },
          content:[{ type:'text', text:'【本轮状态】\n' + state.dynamicText }] }]};
    }
    // The probe block is a second piece of our per-turn system text. It must
    // rebaseline exactly like the feature block when it appears or disappears.
    const block = probe?.block(sid) ?? '';
    const blockChanged = state.probeBlock !== block;
    if (blockChanged) state.probeBlock = block;
    if (!blockChanged && state.admittedText === state.text) return decision;
    return { ...decision, startsRequestSeries: true };
  });
  // 记忆触发提示只属于主会话；探针/游戏会话不继承这段文本。
  mountMemoryHint(ctx, testSessionId, options);
  // 三档状态只改语气/主动性，不改身份与底线；具体九宫格每轮放在
  // companion-state 末尾，稳定原则放 system（一次变化后命中缓存）。
  ctx.systemPrompt.section({
    name: 'companion-gate:state-tone', order: 235, interpolate: false,
    text({ agent, signal }) {
      if (!agent || !signal || signal.aborted || agent.session?.id !== testSessionId) return '';
      return toneSystem;
    },
  });
  // 「当下」不再挂 system section：现在由 claim 末尾写进 state.dynamicText，
  // 随回合末尾的动态 user 消息下发，避免每轮改动 system 前缀导致缓存全灭。
  ctx.systemPrompt.section({
    name: 'companion-gate:features', order: 250, interpolate: false,
    text({ agent, signal }) {
      if (!agent || !signal || signal.aborted) return '';
      return sessions.get(agent.session)?.text ?? '';
    },
  });
}

// 受管会话各一份 state-core 实例、各自一份账本（主会话用原 conversationKey，
// 游戏会话用 probe-game/<conversationKey>，与 core/probe-game.js 的 openProbeGame 对齐）。
// refresh() 只在挂载和面板保存时重建 life 消融变体，不写任何运行中的 life/settings。
// 状态修正日志走 probe.log，并在行尾标注 instance=main|game：两份实例的 stateDir
// 相同，修正文件只有一份；路径对不上时日志里能直接看到是哪一份读不到。
function createStateCore(values, writes, pressure, log) {
  const write = typeof log === 'function' ? log : () => {};
  const build = (source, life, conversationKey, instance) => openStateCore({
    life,
    writes,
    pressure,
    stateDir: source.stateDir,
    roleId: source.roleId,
    conversationKey,
    multipliers: source.multipliers,
    log: line => { try { write(line + ' instance=' + instance); } catch { /* 日志失败不影响状态 */ } },
  });
  const holder = {
    main: null,
    game: null,
    sessionId: values.testSessionId,
    gameSessionId: '',
    // 注入块按“被注入的会话”取实例；非分裂探针就是主会话。
    forSession(sessionId) {
      return sessionId && sessionId === holder.gameSessionId && holder.game
        ? holder.game : holder.main;
    },
    refresh(next = values) {
      const life = openLife(next);
      const main = build(next, life, next.conversationKey, 'main');
      const gameSessionId = next.probe?.gameMode !== false ? (next.probe?.gameSessionId || '') : '';
      const game = gameSessionId ? build(next, life, 'probe-game/' + next.conversationKey, 'game') : null;
      holder.main = main;
      holder.game = game;
      holder.sessionId = next.testSessionId;
      holder.gameSessionId = gameSessionId;
    },
  };
  holder.refresh(values);
  return holder;
}
