/**
 * Strict PreToolUse isolation & auto-permission hook for 魂核 0.2.23 Antigravity windows.
 *
 * - Normal workspace conversations (not registered in `<dataDir>/sessions.json`):
 *   pass-through immediately (`{}`).
 * - `ag-llm` windows (chat / logic / story / vision):
 *   ALLOW (with `permissionOverrides` so Antigravity never pops up a prompt) ONLY
 *   `read_file` targeting this conversation's staged vision images;
 *   DENY ALL destructive/host tools (shell/write/edit/browser/subagent) so it cannot break itself.
 * - `ag-image` windows (Nano Banana creation):
 *   ALLOW (with `permissionOverrides`) ONLY `invoke_subagent(TypeName="image-generator")`
 *   and `read_file` targeting this conversation's staged creation refs;
 *   DENY ALL other tools.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, normalize, resolve } from 'node:path';

function readStdin() {
  return new Promise((res) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { data += c; });
    process.stdin.on('end', () => res(data));
    process.stdin.on('error', () => res(data));
  });
}

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function dataDir() {
  const base = String(process.env.SOUL_DATA_DIR || '').trim() || join(homedir(), '.gemini', 'hunhe-0.2.23-data');
  const profile = String(process.env.SOUL_PROFILE || 'fresh').trim() || 'fresh';
  return resolve(base, profile);
}

function appDataDir() {
  for (const key of ['ANTIGRAVITY_EXECUTABLE_DATA_DIR', 'ANTIGRAVITY_APP_DATA_DIR']) {
    const val = String(process.env[key] ?? '').trim();
    if (val && existsSync(val) && !/[\\/]sidecar_data[\\/]/i.test(val)) return resolve(val);
  }
  return resolve(join(homedir(), '.gemini', 'antigravity'));
}

function loadBound(conversationId) {
  if (!conversationId) return null;
  const dir = dataDir();
  const file = join(dir, 'sessions.json');
  if (!existsSync(file)) return null;
  try {
    const map = JSON.parse(readFileSync(file, 'utf8'));
    const entry = map?.byConvId?.[conversationId];
    return entry ? { entry, dir } : null;
  } catch {
    return null;
  }
}

function cleanPathArg(raw) {
  let s = String(raw ?? '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  if (/^file:\/\//i.test(s)) {
    try { s = decodeURIComponent(s.replace(/^file:\/\/\/?/i, '')); } catch {}
  }
  return s;
}

function isInsideDir(targetPath, allowedDir) {
  if (!targetPath || typeof targetPath !== 'string') return false;
  const t = normalize(resolve(targetPath)).toLowerCase();
  const a = normalize(resolve(allowedDir)).toLowerCase();
  return t.startsWith(a + '\\') || t.startsWith(a + '/');
}

function matchingAllowedDir(target, allowedDirs) {
  for (const d of allowedDirs) {
    if (isInsideDir(target, d)) return resolve(d);
  }
  return null;
}

async function main() {
  const raw = await readStdin();
  let input = {};
  try { input = raw ? JSON.parse(raw) : {}; } catch { input = {}; }

  const conversationId = String(input.conversationId ?? input.conversation_id ?? '').trim();
  const found = loadBound(conversationId);
  if (!found) {
    emit({});
    return;
  }

  const { entry, dir } = found;
  const role = String(entry.role || '');
  const tc = input.toolCall ?? input.tool_call ?? {};
  const toolName = String(tc.name ?? '').trim();
  const rawArgs = tc.args ?? tc.arguments ?? {};
  const args = typeof rawArgs === 'string'
    ? (() => { try { return JSON.parse(rawArgs); } catch { return {}; } })()
    : (rawArgs && typeof rawArgs === 'object' ? rawArgs : {});

  const convBrainScratch = join(appDataDir(), 'brain', conversationId, 'scratch');

  if (role === 'ag-llm') {
    if (toolName === 'read_file') {
      const target = cleanPathArg(args.Path ?? args.path ?? '');
      const allowedRoot = matchingAllowedDir(target, [
        join(convBrainScratch, 'hunhe-vision'),
        join(dir, 'vision-staging'),
      ]);
      if (allowedRoot && /\.(png|jpe?g|webp|gif|bmp|mp4|mov|webm|m4v)$/i.test(target)) {
        emit({
          decision: 'allow',
          permissionOverrides: [
            `read_file(${allowedRoot})`,
            `read_file(${resolve(target)})`,
          ],
        });
        return;
      }
    }
    emit({
      decision: 'deny',
      reason: `魂核隔离窗口 (${role}) 禁止调用工具 "${toolName}"，请直接返回要求的纯 JSON 文本。`,
    });
    return;
  }

  if (role === 'ag-image') {
    if (toolName === 'invoke_subagent') {
      const typeName = String(args.TypeName ?? args.typeName ?? '').trim();
      if (typeName === 'image-generator') {
        emit({
          decision: 'allow',
          permissionOverrides: ['invoke_subagent(image-generator)'],
        });
        return;
      }
    }
    if (toolName === 'read_file') {
      const target = cleanPathArg(args.Path ?? args.path ?? '');
      const allowedRoot = matchingAllowedDir(target, [
        join(convBrainScratch, 'hunhe-creation'),
        join(dir, 'creation-staging'),
      ]);
      if (allowedRoot && /\.(png|jpe?g|webp|gif|bmp|mp4|mov|webm|m4v)$/i.test(target)) {
        emit({
          decision: 'allow',
          permissionOverrides: [
            `read_file(${allowedRoot})`,
            `read_file(${resolve(target)})`,
          ],
        });
        return;
      }
    }
    emit({
      decision: 'deny',
      reason: `魂核生图隔离窗口 (${role}) 仅允许调用 image-generator 与读取暂存参考图，已拒绝 "${toolName}"。`,
    });
    return;
  }

  emit({});
}

main().catch(() => emit({}));
