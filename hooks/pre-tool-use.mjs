/**
 * Strict PreToolUse isolation hook for 魂核 0.2.23 Antigravity windows.
 *
 * - Normal workspace conversations (not registered in `<dataDir>/sessions.json`):
 *   pass-through immediately (`{}`).
 * - `ag-llm` windows (chat / logic / story / vision):
 *   ALLOW ONLY `read_file` targeting `<dataDir>/vision-staging/*` (for native vision);
 *   DENY ALL other tools (zero shell/write/edit/browser/MCP/subagent escape!).
 * - `ag-image` windows (Nano Banana creation):
 *   ALLOW ONLY `invoke_subagent` with `TypeName === 'image-generator'` and
 *   `read_file` targeting `<dataDir>/creation-staging/*`;
 *   DENY ALL other tools!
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

function isInsideDir(targetPath, allowedDir) {
  if (!targetPath || typeof targetPath !== 'string') return false;
  const t = normalize(resolve(targetPath)).toLowerCase();
  const a = normalize(resolve(allowedDir)).toLowerCase();
  return t.startsWith(a + '\\') || t.startsWith(a + '/');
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
  const args = tc.args ?? tc.arguments ?? {};

  if (role === 'ag-llm') {
    if (toolName === 'read_file') {
      const target = String(args.Path ?? args.path ?? '');
      const visionDir = join(dir, 'vision-staging');
      if (isInsideDir(target, visionDir) && /\.(png|jpg|jpeg|webp|gif)$/i.test(target)) {
        emit({ decision: 'allow' });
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
        emit({ decision: 'allow' });
        return;
      }
    }
    if (toolName === 'read_file') {
      const target = String(args.Path ?? args.path ?? '');
      const stagingDir = join(dir, 'creation-staging');
      if (isInsideDir(target, stagingDir) && /\.(png|jpg|jpeg|webp)$/i.test(target)) {
        emit({ decision: 'allow' });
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
