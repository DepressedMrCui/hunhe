import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(__dirname, '../..');

export function resolvePluginRoot() {
  const envRoot = String(process.env.PLUGIN_ROOT ?? '').trim();
  if (envRoot && existsSync(envRoot)) return envRoot;
  return REPO_ROOT;
}

export function resolveDataRoot() {
  const explicit = String(process.env.COMPANION_DATA_DIR ?? '').trim();
  if (explicit) return resolve(explicit);
  return join(homedir(), '.gemini', 'companion-gate-data');
}

export function resolveAppDataDir() {
  // Prefer explicit Antigravity root appDataDir env vars (contains `brain/` and `mcp/`).
  // Note: ANTIGRAVITY_SIDECAR_APP_DATA_DIR points to `.../sidecar_data/<plugin>/<sidecar>`
  // rather than the root appDataDir, so intentionally do NOT read it here.
  for (const key of ['ANTIGRAVITY_EXECUTABLE_DATA_DIR', 'ANTIGRAVITY_APP_DATA_DIR']) {
    const val = String(process.env[key] ?? '').trim();
    if (val && existsSync(val) && !/[\\/]sidecar_data[\\/]/i.test(val)) return val;
  }
  return join(homedir(), '.gemini', 'antigravity');
}

export function getPaths() {
  const pluginRoot = resolvePluginRoot();
  const dataRoot = resolveDataRoot();
  const appDataDir = resolveAppDataDir();
  return {
    pluginRoot,
    dataRoot,
    appDataDir,
    bridgeRoot: join(dataRoot, 'bridge'),
    bridgeConfigFile: join(dataRoot, 'bridge', 'config.json'),
    bridgeStateDir: join(dataRoot, 'bridge', 'state'),
    surfcoreHome: join(dataRoot, 'surfcore'),
    stateDir: join(dataRoot, 'state'),
    settingsDir: join(dataRoot, 'settings'),
    calendarsDir: join(dataRoot, 'calendars'),
    creationDir: join(dataRoot, 'creation'),
    receiptsDir: join(dataRoot, 'receipts'),
    activityDir: join(dataRoot, 'receipts'),
    voiceDir: join(dataRoot, 'voice'),
    turnStateDir: join(dataRoot, 'turn_state'),
    petMediaDir: join(dataRoot, 'pet_media'),
    sessionsFile: join(dataRoot, 'sessions.json'),
    probeLogFile: join(dataRoot, 'probe.log'),
    capabilityLogFile: join(dataRoot, 'capability.log'),
    runtimeConfigFile: join(dataRoot, 'runtime.json'),
  };
}

export function atomicWriteJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  renameSync(tmp, file);
}

export function readJsonSafe(file, fallback = null) {
  try {
    const text = readFileSync(file, 'utf8').replace(/^\uFEFF/u, '');
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function loadRuntimeConfig() {
  const p = getPaths();
  const saved = readJsonSafe(p.runtimeConfigFile, {});
  const bridgeCfg = readJsonSafe(p.bridgeConfigFile, {});
  const ownerQQ = String(saved?.ownerQQ ?? bridgeCfg?.ownerQQ ?? '').trim();
  const conversationKey = String(
    saved?.conversationKey || (ownerQQ ? `private:${ownerQQ}` : '')
  ).trim();
  return {
    roleId: '小鲸鱼',
    conversationKey,
    testSessionId: '',
    workspacePath: String(saved?.workspacePath ?? '').trim(),
    stateWrites: true,
    creation: true,
    autoMemory: true,
    ...saved,
    stateDir: p.stateDir,
    settingsDir: p.settingsDir,
    calendarDir: p.calendarsDir,
    calendarsDir: p.calendarsDir,
    creationDir: p.creationDir,
    activityDir: p.receiptsDir,
    receiptsDir: p.receiptsDir,
    probeLogFile: p.probeLogFile,
    capabilityLogFile: p.capabilityLogFile,
    surfcoreRoot: p.bridgeRoot,
    surfcoreHome: p.surfcoreHome,
    qq: {
      configPath: p.bridgeConfigFile,
      ...(saved?.qq && typeof saved.qq === 'object' ? saved.qq : {}),
    },
    probe: {
      enabled: true,
      gameMode: false,
      autoSessions: true,
      ...(saved?.probe && typeof saved.probe === 'object' ? saved.probe : {}),
    },
    voice: {
      enabled: true,
      engine: 'doubao',
      doubaoUrl: 'http://127.0.0.1:8768',
      doubaoShim: join(p.pluginRoot, 'tts', 'tts-shim.mjs'),
      doubaoRate: -20,
      maxChars: 120,
      outDir: p.voiceDir,
      ...(saved?.voice && typeof saved.voice === 'object' ? saved.voice : {}),
    },
  };
}

export function saveRuntimeConfig(patch = {}) {
  const p = getPaths();
  const prev = readJsonSafe(p.runtimeConfigFile, {});
  const next = { ...prev, ...patch };
  atomicWriteJson(p.runtimeConfigFile, next);
  return next;
}

export function loadSessions() {
  const p = getPaths();
  const data = readJsonSafe(p.sessionsFile, null);
  if (data && typeof data === 'object' && data.byKey && data.byConvId) return data;
  return { version: 1, byKey: {}, byConvId: {} };
}

export function saveSessions(data) {
  const p = getPaths();
  atomicWriteJson(p.sessionsFile, data);
}

/**
 * Registers or updates a bound Antigravity conversation in sessions.json.
 * @param {object} entry - { conversationId, key, role, roleId?, conversationKey? }
 */
export function registerBoundSession(entry) {
  const id = String(entry?.conversationId ?? '').trim();
  const key = String(entry?.key ?? '').trim();
  if (!id || !key) return null;
  const data = loadSessions();
  const prevId = data.byKey[key]?.conversationId;
  if (prevId && prevId !== id) {
    delete data.byConvId[prevId];
  }
  const record = {
    conversationId: id,
    key,
    role: String(entry.role || inferRole(key)),
    conversationKey: String(entry.conversationKey || (key.startsWith('private:') || key.startsWith('group:') ? key : '')),
    roleId: String(entry.roleId || '小鲸鱼'),
    updatedAt: Date.now(),
  };
  data.byKey[key] = record;
  data.byConvId[id] = record;
  saveSessions(data);
  return record;
}

export function unregisterBoundSession(conversationIdOrKey) {
  const target = String(conversationIdOrKey ?? '').trim();
  if (!target) return false;
  const data = loadSessions();
  let removed = false;
  if (data.byConvId[target]) {
    const key = data.byConvId[target].key;
    delete data.byConvId[target];
    if (key && data.byKey[key]?.conversationId === target) delete data.byKey[key];
    removed = true;
  }
  if (data.byKey[target]) {
    const id = data.byKey[target].conversationId;
    delete data.byKey[target];
    if (id && data.byConvId[id]?.key === target) delete data.byConvId[id];
    removed = true;
  }
  if (removed) saveSessions(data);
  return removed;
}

export function getBoundSession(conversationId) {
  if (!conversationId) return null;
  const data = loadSessions();
  return data.byConvId[String(conversationId)] ?? null;
}

export function getBoundSessionByKey(key) {
  if (!key) return null;
  const data = loadSessions();
  return data.byKey[String(key)] ?? null;
}

function inferRole(key) {
  if (key.startsWith('private:')) return 'main';
  if (key.startsWith('group:')) return 'group';
  if (key.startsWith('probe:')) return 'probe';
  if (key.startsWith('action:')) return 'action';
  if (key === 'desktop-pet') return 'pet';
  return 'aux';
}

export function ensureInitializedDataDir() {
  const p = getPaths();
  for (const dir of [
    p.dataRoot, p.bridgeRoot, p.bridgeStateDir, p.surfcoreHome,
    p.stateDir, p.settingsDir, p.calendarsDir, p.creationDir,
    p.receiptsDir, p.voiceDir, p.turnStateDir, p.petMediaDir,
    join(p.surfcoreHome, 'characters'),
    join(p.surfcoreHome, 'memory'),
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  if (!existsSync(p.runtimeConfigFile)) {
    atomicWriteJson(p.runtimeConfigFile, {
      roleId: '小鲸鱼',
      stateWrites: true,
      creation: true,
      probe: { enabled: true, gameMode: false, autoSessions: true },
      voice: { enabled: true, engine: 'doubao', doubaoUrl: 'http://127.0.0.1:8768', doubaoRate: -20, maxChars: 120 },
    });
  }
  return p;
}

