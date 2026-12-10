import { readFileSync } from 'node:fs';

/**
 * 魂核工具策略（tool-policy）：不依赖 surfcore 审批，自己决定工具面。
 *
 * 三层边界：
 *   1) 常驻白名单（allow）——始终可见/可调。
 *   2) 条件工具（conditional）——只在当前消息确有对应线索时放行：
 *        forward → 合并转发；sticker → 表情/贴纸；web → 需要联网核对；url → 带链接。
 *      每轮由宿主把 flags 写进会话状态，guard 与 schema 双向按同一份 flags 判定，
 *      避免“人能看见但一调就被拒”或“明明有线索却调不到”。
 *   3) 其余工具——注册期隐藏 + 执行期拒绝。
 *
 * 为什么按后缀匹配：MCP 工具真实注册名带命名空间（`mcp__snowluma__qq_send_message`），
 * allowlist 里写的是业务名（`qq_send_message`）。`toolAllowed()` 同时接受全名与
 * “分隔符 + 业务名”的后缀形式。
 *
 * 为什么不在 `apply()` 里直接 restrict：DSH 0.2.x 的 `tools.restrict()` 要求
 * scoped context（agent.ctx）。魂核是 profile 级插件，挂载点是全局的，直接调用会
 * 抛 “requires a scoped context”。所以这里先探测；全局挂载时改为监听
 * `agent/created`，只对魂核管辖的会话（QQ preset / 绑定的 testSessionId）下限制。
 * `tools.guard` 是全局生效的，但 guard 内部会先看 `governs(agent)`，不碰别的会话。
 *
 * `enforce:false`：只算、只记日志，不 restrict、不拒绝（灰度用）。
 */

/** 常驻 allowlist —— 可用 config.tools.allow 覆盖。 */
export const DEFAULT_ALLOW = Object.freeze([
  'qq_send_message', 'qq_reply', 'qq_send_sticker', 'companion_send_voice',
  'qq_read', 'qq_get_context_snapshot', 'qq_get_message_detail', 'qq_get_message_images',
  'qq_collect_sticker', 'qq_sticker_note', 'qq_list_stickers',
  'qq_mark_read', 'qq_wait_for_messages', 'qq_set_wake_config',
  'companion_calendar_read', 'companion_memory_read', 'companion_update', 'companion_create',
  'ask_user_question',
  // preset 作用域工具：restrict 隐藏不了它，放进白名单才能真正调用；
  // 否则会出现「schema 里有、一调 guard 就拒」的假可用。
  'todo_write',
  // 魂核原生：把本机文件/图片发到当前 QQ（不依赖 SurfCore 的本机文件服务）。
  'qq_send_file',
  // 魂核原生：只给主人私聊发提醒/要数据（长期计划用）。
  'companion_notify_owner',
]);

/**
 * 条件工具：key 是线索名，value 是该线索下才放行的工具。
 * 宿主每轮用 toolFlagsFromText() 算出 flags，再交给 mountToolPolicy().gate()。
 * 线索可以同时命中，工具取并集。
 */
export const DEFAULT_CONDITIONAL = Object.freeze({
  forward: Object.freeze(['qq_get_forward_msg']),
  sticker: Object.freeze(['qq_get_sticker_image']),
  web: Object.freeze(['mcp__web-search-safe__web_search']),
  url: Object.freeze(['mcp__web-search-safe__web_fetch']),
});

/** 名称分隔符：全名之后允许这些字符再接 allowlist 业务名。 */
const SEPARATORS = ['__', ':', '.', '/'];

/**
 * 判断一个真实工具名是否命中 allowlist（全名或后缀匹配）。
 * @param {string} name 注册名，例如 `mcp__snowluma__qq_send_message`
 * @param {readonly string[]} allow 业务名列表
 * @returns {boolean}
 */
export function toolAllowed(name, allow) {
  if (typeof name !== 'string' || name === '') return false;
  if (!Array.isArray(allow)) return false;
  return allow.some((entry) => {
    const wanted = String(entry ?? '');
    if (!wanted) return false;
    if (name === wanted) return true;
    return SEPARATORS.some((sep) => name.endsWith(sep + wanted));
  });
}

/** 条件工具名 → 线索名；不是条件工具返回空串。 */
export function conditionalGroupOf(name, conditional = DEFAULT_CONDITIONAL) {
  if (typeof name !== 'string' || !name) return '';
  for (const [group, names] of Object.entries(conditional ?? {})) {
    if (toolAllowed(name, names)) return group;
  }
  return '';
}

/** 展平条件工具名，供 planToolPolicy 保持“可见但不常驻”的集合。 */
export function conditionalNames(conditional = DEFAULT_CONDITIONAL) {
  return Object.values(conditional ?? {}).flat().filter(Boolean);
}

/**
 * 把注册表里的名字分成“放行 / 隐藏”，并算出白名单条目到真实工具名的血缘。
 * @param {Iterable<string | {name?: string}>} names 注册表中的工具名（或工具定义）
 * @param {readonly string[]} allow 常驻 + 条件工具的业务名
 * @returns {{kept: string[], hidden: string[], lineage: Map<string, string[]>}}
 */
export function planToolPolicy(names, allow) {
  const kept = [];
  const hidden = [];
  const lineage = new Map();
  const seen = new Set();
  for (const row of names ?? []) {
    const name = typeof row === 'string' ? row : row?.name;
    if (typeof name !== 'string' || !name || seen.has(name)) continue;
    seen.add(name);
    const entry = allow.find((candidate) => toolAllowed(name, [candidate]));
    if (entry === undefined) {
      hidden.push(name);
      continue;
    }
    kept.push(name);
    const bucket = lineage.get(entry) ?? [];
    bucket.push(name);
    lineage.set(entry, bucket);
  }
  return { kept, hidden, lineage };
}

/** 从 data/probe.json 读 `tools` 段（只读；不存在/损坏时返回 undefined）。 */
function probeTools() {
  try {
    const url = new URL('../data/probe.json', import.meta.url);
    const parsed = JSON.parse(readFileSync(url, 'utf8'));
    return parsed && typeof parsed.tools === 'object' && parsed.tools !== null ? parsed.tools : undefined;
  } catch {
    return undefined;
  }
}

function normalizeConditional(value, fallback) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : fallback;
  const out = {};
  for (const [group, names] of Object.entries(source ?? {})) {
    if (!/^[a-z][a-z0-9_-]{0,31}$/u.test(group) || !Array.isArray(names)) continue;
    const clean = names.map(String).map(name => name.trim()).filter(Boolean);
    if (clean.length) out[group] = clean;
  }
  return out;
}

/**
 * 合并策略配置：companion-gate config.tools > data/probe.json 的 tools > 默认。
 * @param {object} [configured] 插件 config 里的 tools 段
 * @returns {{allow: string[], conditional: Record<string,string[]>, enforce: boolean}}
 */
export function resolveToolPolicy(configured) {
  const source = (configured && typeof configured === 'object') ? configured : (probeTools() ?? {});
  const allow = Array.isArray(source.allow) && source.allow.length
    ? source.allow.map(String).filter(Boolean)
    : [...DEFAULT_ALLOW];
  const conditional = normalizeConditional(source.conditional,
    probeTools()?.conditional ?? DEFAULT_CONDITIONAL);
  return { allow, conditional, enforce: source.enforce !== false };
}

/** 读取 tools 服务当前注册的工具名（schemas 优先，definitions 兜底）。 */
function registeredNames(tools) {
  const names = [];
  for (const method of ['schemas', 'definitions']) {
    let rows;
    try {
      rows = tools?.[method]?.();
    } catch {
      continue;
    }
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const name = typeof row === 'string' ? row : row?.name;
      if (typeof name === 'string' && name) names.push(name);
    }
  }
  return names;
}

// ── 线索判定：只对“本次消息”判定，不要对整段桥接提示词判定 ───────────────
// SurfCore 的唤醒提示词里本身就有“搜索/工具”等说明；如果整段扫描，web 会每轮命中。
// 调用方应传【本次消息快照】之后的文本（host/dsh.js 已这样切）。
const URL_RE = /https?:\/\/\S+/iu;
const FORWARD_RE = /\[转发消息|"forwardIds"\s*:\s*\[[^\]]|"hasForward"\s*:\s*true|合并转发|聊天记录/u;
const STICKER_RE = /\[表情\]|"stickerId"|"kind"\s*:\s*"sticker"|表情包/u;
// 只放“确实需要联网”的线索；普通“查日程/查记忆”不触发。
const WEB_RE = /联网|网上|搜一下|搜搜|搜索|新闻|热点|最新|实时|刚刚|今天.*(?:发生|新闻|怎么样)|多少钱|价格|天气|汇率|比分|版本|发布|哪年|是谁|是什么梗|求证|来源|链接|百科/iu;

/**
 * 从一条消息文本推算本轮条件工具线索。
 * @param {string} text
 * @returns {{forward:boolean,sticker:boolean,web:boolean,url:boolean}}
 */
export function toolFlagsFromText(text = '') {
  const value = String(text ?? '');
  const url = URL_RE.test(value);
  return {
    forward: FORWARD_RE.test(value),
    sticker: STICKER_RE.test(value),
    web: url || WEB_RE.test(value),
    url,
  };
}

/**
 * 只在有线索时注入的短提示。不要每轮都塞；她不需要被反复告知工具协议。
 * @param {object} flags toolFlagsFromText() 的结果
 * @returns {string} 空串 = 本轮没有条件工具可用
 */
export function conditionalToolHint(flags = {}, text = '') {
  const lines = [];
  if (flags.forward)
    lines.push('本条消息带合并转发：先调用 mcp__snowluma__qq_get_forward_msg 查看内容；工具表里已有它。');
  if (flags.sticker)
    lines.push('本条消息带表情/贴纸：需要判断含义时先调用 mcp__snowluma__qq_get_sticker_image 看原图；工具表里已有它。');
  if (flags.url) {
    const url = /https?:\/\/\S+/iu.exec(String(text ?? ''))?.[0] ?? '';
    lines.push('本条消息带链接' + (url ? '（' + url + '）' : '') +
      '：先用 mcp__web-search-safe__web_fetch 抓取正文，再回答；工具表里已有它，不要说没给。');
  }
  if (flags.web && !flags.url)
    lines.push('本条消息涉及需要联网核对的信息：先用 mcp__web-search-safe__web_search 搜索，再回答；工具表里已有它。');
  return lines.length ? '【本轮工具】' + lines.join(' ') : '';
}

function conditionalDenial(name, group) {
  if (group === 'forward')
    return '本轮消息里没有合并转发，不要调用 ' + name + '；直接按已有文字回复。';
  if (group === 'sticker')
    return '本轮消息里没有表情/贴纸，不要调用 ' + name + '；直接按文字回复。';
  if (group === 'url')
    return '本轮消息里没有链接，不要调用 ' + name + '。';
  return '本轮消息没有联网线索，不要调用 ' + name + '；按已知信息回答，拿不准就说不知道。';
}

/**
 * 挂载工具策略。
 * @param {object} ctx Cordis 插件上下文（魂核是全局挂载；也兼容 scoped ctx 的离线测试）
 * @param {object} [options]
 * @param {object} [options.tools] config 里的 tools 段
 * @param {string} [options.testSessionId] 绑定的 QQ 主会话 ID
 * @param {string} [options.gameSessionId] 独立游戏会话 ID
 * @param {string[]} [options.presets] 管辖的 agent preset（默认 qq-chat / qq-chat-v2）
 * @param {(agent: object) => boolean} [options.governs] 自定义“是否管辖该 agent”判断（测试用）
 * @param {(agent: object) => object} [options.toolFlags] 读取当前会话的本轮线索 flags
 * @returns {{policy: object, plan: object, denied: Set<string>, gate: Function, release: Function}}
 */
export function mountToolPolicy(ctx, options = {}) {
  const policy = resolveToolPolicy(options.tools);
  const conditional = policy.conditional ?? DEFAULT_CONDITIONAL;
  const conditionalList = conditionalNames(conditional);
  const keep = [...policy.allow, ...conditionalList];
  const flagsOf = typeof options.toolFlags === 'function' ? options.toolFlags : () => ({});
  const log = (line) => {
    try {
      if (typeof options.log === 'function') options.log(line);
      else if (typeof ctx.logger?.info === 'function') ctx.logger.info(line);
      else console.log(line);
    } catch {
      /* 日志失败不影响策略 */
    }
  };
  const warn = (line) => {
    try {
      if (typeof ctx.logger?.warn === 'function') ctx.logger.warn(line);
      else console.warn(line);
    } catch {
      /* ignore */
    }
  };

  // 启动日志：常驻/条件/隐藏三段分开算，MCP 升级后一眼能看出漂移。
  const plan = planToolPolicy(registeredNames(ctx.tools), keep);
  log(`[tool-policy] 隐藏 ${plan.hidden.length} 个工具，常驻 ${policy.allow.length} 条，条件 ${conditionalList.length} 条（enforce=${policy.enforce}；companion_create=${toolAllowed('companion_create', policy.allow) ? 'allow' : 'deny'}）`);
  const blood = [];
  for (const entry of policy.allow) {
    const hits = plan.lineage.get(entry);
    blood.push(hits ? `${entry}←${hits.join('|')}` : `${entry}←(未命中)`);
  }
  log(`[tool-policy] 放行血缘 ${blood.join('；')}`);
  if (conditionalList.length) {
    const groups = Object.entries(conditional)
      .map(([group, names]) => group + ':' + names.join('/')).join('；');
    log(`[tool-policy] 条件工具 ${groups}`);
  }
  if (plan.hidden.length) log(`[tool-policy] 隐藏清单 ${plan.hidden.join(', ')}`);

  const presets = Array.isArray(options.presets) && options.presets.length
    ? options.presets.map(String)
    : ['qq-chat', 'qq-chat-v2'];

  const presetOf = (agent) => {
    try {
      const registry = ctx.get?.('agentPresets');
      const session = agent?.session;
      if (registry && session && typeof registry.presetForSession === 'function') {
        return registry.presetForSession(session);
      }
    } catch {
      /* preset 服务不可用时退回 sessionId 判断 */
    }
    return null;
  };

  const governs = (agent) => {
    if (typeof options.governs === 'function') return Boolean(options.governs(agent));
    if (!agent) return false;
    const id = agent.session?.id ?? agent.id;
    if (options.testSessionId && id === options.testSessionId) return true;
    if (options.gameSessionId && id === options.gameSessionId) return true;
    const preset = presetOf(agent);
    return typeof preset === 'string' && presets.includes(preset);
  };

  const denied = new Set();
  const loggedDenials = new Set();
  if (typeof ctx.tools?.guard === 'function') {
    ctx.tools.guard((exec) => {
      if (!governs(exec?.agent)) return undefined;
      const name = exec?.name;
      if (toolAllowed(name, policy.allow)) return undefined;
      const group = conditionalGroupOf(name, conditional);
      if (group) {
        const flags = flagsOf(exec.agent) ?? {};
        if (flags[group]) return undefined;
        return conditionalDenial(name, group);
      }
      if (!policy.enforce) {
        if (!loggedDenials.has(name)) {
          loggedDenials.add(name);
          log(`[tool-policy] enforce=false 记录一次越界调用：${name}（未拦截）`);
        }
        return undefined;
      }
      denied.add(name);
      return '工具不在魂核白名单内';
    });
  }

  // 每个作用域一份“已下过的 deny 名单”：全局挂载时不同会话各自独立。
  const restrictedScopes = new WeakMap();
  const deniedScopes = new WeakMap();
  /** 对某个 scoped ctx 下限制；只提交“全局工具名”，作用域工具交给 guard。 */
  const restrictScope = (scopeCtx, tag) => {
    if (!policy.enforce) return;
    if (!scopeCtx || typeof scopeCtx !== 'object') return;
    if (typeof scopeCtx.tools?.restrict !== 'function') return;
    const restricted = restrictedScopes.get(scopeCtx) ?? new Set();
    restrictedScopes.set(scopeCtx, restricted);
    const current = planToolPolicy(registeredNames(ctx.tools), keep);
    // 双保险：即便 deny 快照早于某个白名单工具注册，也绝不把白名单/条件工具名写进
    // deny（DSH 的 restrict 是固定名单，写进去就再也看不见了）。guard 仍按同一份
    // 白名单实时判定，所以这里只需要保证“可见性”不被误伤。
    const fresh = current.hidden.filter((name) => !restricted.has(name) && !toolAllowed(name, keep));
    if (!fresh.length) return;
    // 先登记再 restrict：restrict 会同步触发 tools/change，重入时如果还没登记，
    // 会再算一次同一批 hidden，日志/限制都会无限递归（2026-12-05 实机刷屏）。
    for (const name of fresh) restricted.add(name);
    try {
      scopeCtx.tools.restrict({ deny: fresh });
      log(`[tool-policy] ${tag} 注册期隐藏 ${fresh.length} 个工具：${fresh.join(', ')}（companion_create allow=${toolAllowed('companion_create', policy.allow)}）`);
    } catch (error) {
      for (const name of fresh) restricted.delete(name);
      warn(`[tool-policy] ${tag} restrict 失败：${error?.message ?? error}`);
    }
  };

  // 每轮条件门：把本轮没有线索的条件工具从 schema 里摘掉；回合结束由 release 还原。
  // 只对已注册的名字下 deny；MCP 未就绪/工具名漂移时只记日志，不打断回合。
  const gates = new WeakMap();
  const lastGateLine = new WeakMap();
  const release = (agent) => {
    const dispose = agent ? gates.get(agent) : undefined;
    if (typeof dispose === 'function') {
      try { dispose(); } catch { /* 还原失败不影响下一轮重新 gate */ }
    }
    if (agent) gates.delete(agent);
  };
  const gate = (agent, flags = {}) => {
    if (!policy.enforce || !agent) return;
    const scope = agent.ctx;
    if (!scope || typeof scope.tools?.restrict !== 'function') return;
    release(agent);
    const known = registeredNames(ctx.tools);
    const hide = [];
    for (const [group, names] of Object.entries(conditional)) {
      if (flags[group]) continue;
      for (const wanted of names) {
        for (const name of known) {
          if (toolAllowed(name, [wanted]) && !hide.includes(name)) hide.push(name);
        }
      }
    }
    if (!hide.length) return;
    try {
      gates.set(agent, scope.tools.restrict({ deny: hide }));
      const line = hide.join(',');
      if (lastGateLine.get(agent) !== line) {
        lastGateLine.set(agent, line);
        log(`[tool-policy] 本轮隐藏条件工具 ${hide.join(', ')}`);
      }
    } catch (error) {
      warn(`[tool-policy] 条件工具 restrict 失败：${error?.message ?? error}`);
    }
  };

  // 挂载点本身是 scoped ctx（例如未来把魂核挂进 preset）时直接生效；
  // 全局挂载则只能对每个被管辖的 agent 生效。
  let scoped = false;
  try {
    if (policy.enforce) {
      ctx.tools.restrict({ deny: [] });
      scoped = true;
    }
  } catch {
    scoped = false;
  }
  if (scoped) {
    restrictScope(ctx, '当前作用域');
  } else if (typeof ctx.on === 'function') {
    // 晚注册的全局工具（例如 MCP server 重连）补装限制：对已知的受管 agent 重跑。
    const governed = new Set();
    ctx.on('agent/created', ({ agent } = {}) => {
      try {
        if (!governs(agent)) return;
        if (agent?.ctx) governed.add(agent);
        restrictScope(agent?.ctx, '会话 ' + (agent?.session?.id ?? agent?.id ?? '?'));
      } catch (error) {
        warn(`[tool-policy] agent/created 处理失败：${error?.message ?? error}`);
      }
    });
    ctx.on('agent/disposed', ({ agent } = {}) => {
      governed.delete(agent);
      release(agent);
    });
    ctx.on?.('tools/change', () => {
      for (const agent of governed) restrictScope(agent.ctx, 'tools/change');
    });
    // 魂核可能在 agent 创建之后才挂载（绑定的 QQ 会话先存在）：对已存在的
    // 受管会话补一次限制，否则这些会话要等下一次重建才被隐藏工具。
    for (const id of [options.testSessionId, options.gameSessionId]) {
      if (!id) continue;
      try {
        const agent = ctx.agents?.get?.(id);
        if (!agent || !governs(agent)) continue;
        governed.add(agent);
        restrictScope(agent.ctx, '既有会话 ' + id);
      } catch (error) {
        warn(`[tool-policy] 既有会话补限制失败：${error?.message ?? error}`);
      }
    }
  }

  return { policy, plan, denied, gate, release };
}
