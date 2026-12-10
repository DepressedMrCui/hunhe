// 会话兜底：首次运行 / 配置丢失 / 日志损坏时，自动建好并绑定
// main（私聊或某个群）、probe（探针本尊）、action（探针执行）三类会话。
// 统一建在同一个工作区，全部使用 qq-chat-v2 preset，避免全量工具注入。
//
// 依赖的 Host 服务：
//   sessionController.create({ workspaceId, cwd, agentPreset })  → 建会话 + 挂 preset + 登记工作区
//   agents.resume({ resumeSessionId })                           → 载入已有会话
//   agentPresets.presetForSession / select                        → 校准 preset
//   workspaceRegistry.resolveByPath / create                      → 统一工作区
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const PRESET = 'qq-chat-v2';
export const DEFAULT_CWD = join(homedir(), 'companion-gate');
const STATE_FILE = 'sessions.json';
const VERSION = 1;

function resolveStateDir(config = {}) {
  if (typeof config.stateDir === 'string' && config.stateDir.trim()) return config.stateDir;
  return join(homedir(), '.dsh', 'companion-gate-test');
}

export function loadState(stateDir) {
  const file = join(stateDir, STATE_FILE);
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.sessions && typeof parsed.sessions === 'object') return parsed;
  } catch { /* 文件不存在或损坏时重建 */ }
  return { version: VERSION, sessions: {} };
}

export function saveState(stateDir, state) {
  mkdirSync(stateDir, { recursive: true });
  const file = join(stateDir, STATE_FILE);
  const tmp = file + '.tmp';
  writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
  renameSync(tmp, file);
}

function isSessionId(value) {
  return typeof value === 'string' && /^session-[0-9a-f-]{8,}$/u.test(value);
}

async function liveAgent(ctx, id) {
  if (!isSessionId(id)) return null;
  const live = ctx.agents?.get?.(id);
  if (live) return live;
  if (typeof ctx.agents?.resume !== 'function') return null;
  const handle = await ctx.agents.resume({ resumeSessionId: id });
  return handle?.agent ?? ctx.agents.get(id) ?? null;
}

async function alignPreset(ctx, agent) {
  const presets = ctx.get?.('agentPresets');
  if (!presets || !agent?.session) return 'unknown';
  const current = presets.presetForSession(agent.session);
  if (current === PRESET) return PRESET;
  if (typeof presets.select !== 'function') return current ?? 'unknown';
  await presets.select(agent, PRESET);
  return PRESET;
}

async function ensureWorkspace(ctx, cwd) {
  const registry = ctx.get?.('workspaceRegistry');
  if (!registry) return undefined;
  const found = await registry.resolveByPath(cwd);
  if (found) return found.id;
  const created = await registry.create(cwd);
  return created?.id;
}

async function createSession(ctx, { workspaceId, cwd }) {
  const controller = ctx.get?.('sessionController');
  if (!controller || typeof controller.create !== 'function') throw new Error('sessionController 不可用');
  // Host 只接受 workspaceId 或 cwd 之一；有工作区时优先用它，会话会登记进该工作区。
  const request = workspaceId ? { workspaceId, agentPreset: PRESET } : { cwd, agentPreset: PRESET };
  const value = await controller.create(request);
  if (!value?.sessionId) throw new Error('sessionController.create 未返回 sessionId');
  return value.sessionId;
}

/**
 * 确保一个角色的会话齐全。返回 { main, probe, action } 的 sessionId。
 * 已有 id 优先；载入失败或 preset 无法校准则新建并写回 sessions.json。
 */
export async function ensureSessions(ctx, opts = {}) {
  const { config = {}, conversationKey, preferred = {}, log } = opts;
  const stateDir = resolveStateDir(config);
  const roleId = String(config.roleId ?? config.role ?? 'char');
  const cwd = String(config.workspacePath ?? config.probe?.workspacePath ?? DEFAULT_CWD);
  const state = loadState(stateDir);
  state.version = VERSION;
  state.roleId = roleId;
  state.cwd = cwd;

  const workspaceId = await ensureWorkspace(ctx, cwd);
  const note = (line) => {
    try { appendFileSync(join(stateDir, 'bootstrap.log'), new Date().toISOString() + ' ' + line + '\n'); } catch { /* 日志失败不影响主流程 */ }
    try { log?.(line); } catch { /* 同上 */ }
  };

  const roles = [
    ['main', conversationKey],
    ['probe', `probe:${roleId}`],
    ['action', `action:${roleId}`],
  ];

  const out = {};
  let changed = false;
  for (const [role, key] of roles) {
    if (typeof key !== 'string' || key.length === 0) continue;
    const entry = state.sessions[key];
    const wanted = [entry?.id, preferred[role]].filter(isSessionId);
    let id = '';
    let agent = null;

    for (const candidate of wanted) {
      try {
        agent = await liveAgent(ctx, candidate);
        if (agent) { id = candidate; break; }
      } catch (error) {
        note(`[bootstrap] resume failed role=${role} id=${candidate} ${error?.message ?? error}`);
      }
    }

    if (agent) {
      // 已经开始的会话不允许再 select preset；发现不是 qq-chat-v2 只能重建，
      // 否则它会一直用全量工具面。
      const presets = ctx.get?.('agentPresets');
      const current = presets?.presetForSession?.(agent.session);
      if (typeof current === 'string' && current && current !== PRESET) {
        try {
          if (typeof presets?.select !== 'function') throw new Error('agentPresets.select 不可用');
          await presets.select(agent, PRESET);
          note(`[bootstrap] preset switched role=${role} id=${id} ${current ?? 'unknown'} -> ${PRESET}`);
        } catch (error) {
          note(`[bootstrap] preset mismatch role=${role} id=${id} current=${current ?? 'unknown'} -> rebuild (${error?.message ?? error})`);
          agent = null;
        }
      }
    }
    if (!agent) {
      try {
        id = await createSession(ctx, { workspaceId, cwd });
        agent = await liveAgent(ctx, id);
        note(`[bootstrap] created role=${role} id=${id} preset=${PRESET}`);
      } catch (error) {
        note(`[bootstrap] create failed role=${role} ${error?.message ?? error}`);
        continue;
      }
    }

    if (state.sessions[key]?.id !== id) {
      state.sessions[key] = { id, preset: PRESET, role, conversationKey: key, createdAt: Date.now() };
      changed = true;
    }
    out[role] = id;
  }

  if (changed) saveState(stateDir, state);
  if (out.main) state.mainKey = conversationKey;
  return out;
}
