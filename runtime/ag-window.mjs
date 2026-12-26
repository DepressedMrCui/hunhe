/**
 * Antigravity Window Adapter for 魂核 (SoulCore) 0.2.23.
 *
 * Bridges 0.2.23's stateless `llm.ask(...)` and `creation.js` image generation
 * onto dedicated, strictly hook-isolated Antigravity conversation windows using
 * ONLY documented host interfaces:
 *   - Connect HTTP+JSON `product.v1.ConversationService`
 *   - `agentapi send-message --as-user`
 *   - Local transcript watching (`<appDataDir>/brain/<id>/.system_generated/logs/transcript.jsonl`)
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  atomicWriteJson,
  getPaths,
  readJsonSafe,
  registerBoundSession,
  unregisterBoundSession,
} from '../companion-gate/host/ag-paths.js';

const execFileAsync = promisify(execFile);

export const AG_URL_PREFIX = 'antigravity://';
export const AG_DEFAULT_URL = 'antigravity://window';

const LANE_META = {
  chat: { title: '魂核 0.2.23 · 聊天窗口', role: 'ag-llm', maxCalls: 25 },
  logic: { title: '魂核 0.2.23 · 逻辑与探针', role: 'ag-llm', maxCalls: 12 },
  story: { title: '魂核 0.2.23 · 剧情与月记', role: 'ag-llm', maxCalls: 10 },
  vision: { title: '魂核 0.2.23 · 独立识图', role: 'ag-llm', maxCalls: 12 },
  image: { title: '魂核 0.2.23 · 创作生图（NanoBanana）', role: 'ag-image', maxCalls: 10 },
};

// Serialize calls per lane so two prompts never interleave in the same Antigravity window.
const laneQueues = new Map();
function serializeLane(lane, fn) {
  const prev = laneQueues.get(lane) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  laneQueues.set(lane, next);
  return next;
}

export function isAntigravityUrl(url) {
  return typeof url === 'string' && url.trim().toLowerCase().startsWith(AG_URL_PREFIX);
}

function lsAddress() {
  return String(process.env.ANTIGRAVITY_LS_ADDRESS || '').replace(/^https?:\/\//i, '').trim();
}

function csrfToken() {
  return String(process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
}

export function antigravityAvailable() {
  return Boolean(lsAddress() && csrfToken());
}

async function callConversationService(method, payload = {}, timeoutMs = 15000) {
  const addr = lsAddress();
  const csrf = csrfToken();
  if (!addr || !csrf) {
    throw new Error('当前未在 Antigravity Sidecar 环境中运行（缺少 ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_CSRF_TOKEN）');
  }
  const res = await fetch(`http://${addr}/product.v1.ConversationService/${method}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': csrf,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
  if (!res.ok) {
    throw new Error(`ConversationService/${method} HTTP ${res.status}: ${json?.message || text.slice(0, 200)}`);
  }
  return json;
}

async function sendAsUser(conversationId, content, { model } = {}) {
  const exe = process.env.ANTIGRAVITY_AGENTAPI_EXE;
  const bin = exe || (process.platform === 'win32'
    ? join(homedir(), '.gemini', 'antigravity', 'bin', 'agentapi.bat')
    : 'agentapi');
  const args = exe ? ['agentapi'] : [];
  args.push('send-message', '--as-user');
  const cleanModel = String(model ?? '').trim();
  if (cleanModel && !['default', 'antigravity', 'auto', 'window'].includes(cleanModel.toLowerCase())) {
    args.push(`--model=${cleanModel}`);
  }
  args.push(String(conversationId), String(content));
  const { stdout } = await execFileAsync(bin, args, {
    env: { ...process.env },
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
    shell: !exe && process.platform === 'win32',
  });
  const out = String(stdout || '').trim();
  if (!out) return { ok: true };
  try {
    const parsed = JSON.parse(out);
    if (parsed?.error) throw new Error(String(parsed.error));
    return parsed;
  } catch (err) {
    if (err.message && /error/i.test(out)) throw err;
    return { ok: true, raw: out };
  }
}

function transcriptPaths(conversationId) {
  const appDataDir = getPaths().appDataDir;
  const logsDir = join(appDataDir, 'brain', String(conversationId), '.system_generated', 'logs');
  return {
    compact: join(logsDir, 'transcript.jsonl'),
    full: join(logsDir, 'transcript_full.jsonl'),
  };
}

function readTranscriptSteps(conversationId, fromIndex = 0) {
  const { compact, full } = transcriptPaths(conversationId);
  if (!existsSync(compact)) return [];
  const lines = readFileSync(compact, 'utf8').split(/\r?\n/).filter(Boolean);
  let fullLines = null;
  const steps = [];
  for (let i = Math.max(0, fromIndex); i < lines.length; i++) {
    let row;
    try { row = JSON.parse(lines[i]); } catch { continue; }
    if (Array.isArray(row.truncated_fields) && row.truncated_fields.includes('content') && existsSync(full)) {
      if (!fullLines) fullLines = readFileSync(full, 'utf8').split(/\r?\n/).filter(Boolean);
      try {
        const fullRow = JSON.parse(fullLines[i] || '');
        if (fullRow && typeof fullRow.content === 'string') row.content = fullRow.content;
      } catch { /* keep compact row */ }
    }
    steps.push({ index: i, ...row });
  }
  return steps;
}

function stepCount(conversationId) {
  const { compact } = transcriptPaths(conversationId);
  if (!existsSync(compact)) return 0;
  try {
    return readFileSync(compact, 'utf8').split(/\r?\n/).filter(Boolean).length;
  } catch {
    return 0;
  }
}

function windowsFile() {
  return join(getPaths().dataRoot, 'ag-windows.json');
}

export function listAgWindows() {
  return readJsonSafe(windowsFile(), {});
}

function saveAgWindows(map) {
  atomicWriteJson(windowsFile(), map);
}

async function createFreshWindow(lane) {
  const meta = LANE_META[lane] ?? { title: `魂核 0.2.23 · ${lane}`, role: 'ag-llm', maxCalls: 15 };
  const res = await callConversationService('CreateConversation', {
    title: meta.title,
    ...(process.env.ANTIGRAVITY_PROJECT_ID ? { projectId: process.env.ANTIGRAVITY_PROJECT_ID } : {}),
  });
  const conversationId = String(res?.conversation?.id ?? res?.conversationId ?? res?.id ?? '').trim();
  if (!conversationId) throw new Error('Antigravity 未返回新会话 ID');
  registerBoundSession({
    key: `ag:${lane}:${conversationId.slice(0, 8)}`,
    conversationId,
    role: meta.role,
    conversationKey: '',
    roleId: '小鲸鱼',
  });
  return { conversationId, title: meta.title, role: meta.role, calls: 0, createdAt: Date.now() };
}

async function retireWindow(entry) {
  if (!entry?.conversationId) return;
  try {
    await callConversationService('UpdateConversation', {
      conversationId: entry.conversationId,
      annotations: { archived: true },
    });
  } catch { /* best-effort archive */ }
  try { unregisterBoundSession(entry.conversationId); } catch {}
}

async function ensureWindow(lane, { forceNew = false } = {}) {
  const meta = LANE_META[lane] ?? { title: `魂核 0.2.23 · ${lane}`, role: 'ag-llm', maxCalls: 15 };
  const all = listAgWindows();
  let cur = all[lane];
  const needsRotate = forceNew || !cur?.conversationId || Number(cur.calls || 0) >= meta.maxCalls;
  if (!needsRotate && cur?.conversationId) {
    // Verify conversation still exists and is not archived
    try {
      const info = await callConversationService('GetConversation', { conversationId: cur.conversationId }, 8000);
      const conv = info?.conversation ?? info;
      if (!conv?.id || conv?.annotations?.archived === true || conv?.archived === true) {
        await retireWindow(cur);
        cur = null;
      }
    } catch {
      cur = null;
    }
  }
  if (needsRotate || !cur?.conversationId) {
    if (cur?.conversationId) await retireWindow(cur);
    cur = await createFreshWindow(lane);
    all[lane] = cur;
    saveAgWindows(all);
  } else {
    // Ensure registered in sessions.json (in case data dir was migrated)
    registerBoundSession({
      key: `ag:${lane}:${cur.conversationId.slice(0, 8)}`,
      conversationId: cur.conversationId,
      role: meta.role,
      conversationKey: '',
      roleId: '小鲸鱼',
    });
  }
  return cur;
}

export async function rotateAgWindow(lane) {
  const all = listAgWindows();
  if (all[lane]?.conversationId) {
    await retireWindow(all[lane]);
    delete all[lane];
    saveAgWindows(all);
  }
}

async function isConversationRunning(conversationId) {
  try {
    const info = await callConversationService('GetConversation', { conversationId }, 6000);
    const conv = info?.conversation ?? info ?? {};
    const status = String(conv?.state?.runState ?? conv.status ?? conv.runState ?? '').toUpperCase();
    return status.includes('RUNNING') || status.includes('PENDING') || status.includes('QUEUED');
  } catch {
    return false;
  }
}

function extractReplyText(steps, { requireAfterUserMarker = '' } = {}) {
  let startIdx = 0;
  if (requireAfterUserMarker) {
    for (let i = steps.length - 1; i >= 0; i--) {
      const s = steps[i];
      if ((s.type === 'user_input' || s.type === 'USER_INPUT' || s.role === 'user') && String(s.content ?? '').includes(requireAfterUserMarker)) {
        startIdx = i + 1;
        break;
      }
    }
  }
  const replies = [];
  const systemMessages = [];
  let sawTool = false;
  let sawSubagent = false;
  for (let i = startIdx; i < steps.length; i++) {
    const s = steps[i];
    const type = String(s.type ?? '').toLowerCase();
    if (type.includes('tool') || s.tool_calls || s.toolName) sawTool = true;
    if (Array.isArray(s.tool_calls) && s.tool_calls.some((tc) => String(tc?.name ?? '') === 'invoke_subagent')) {
      sawSubagent = true;
    }
    if (type === 'system_message' && typeof s.content === 'string' && s.content.trim()) {
      systemMessages.push(s.content.trim());
    }
    const isAssistant = type === 'planner_response' || type === 'assistant_message' || type === 'response' ||
      (s.role === 'assistant' && typeof s.content === 'string');
    if (isAssistant && typeof s.content === 'string' && s.content.trim()) {
      replies.push(s.content.trim());
    }
  }
  return { text: replies.at(-1) ?? '', allTexts: replies, systemMessages, sawTool, sawSubagent };
}

async function waitForTurnReply(conversationId, baseStepCount, marker, { timeoutMs = 150000, signal, accept = null } = {}) {
  const startedAt = Date.now();
  let seenRunning = false;
  let lastText = '';
  let stableSince = 0;

  while (Date.now() - startedAt < timeoutMs) {
    signal?.throwIfAborted?.();
    await new Promise((r) => setTimeout(r, 500));
    signal?.throwIfAborted?.();

    const running = await isConversationRunning(conversationId);
    if (running) seenRunning = true;

    const steps = readTranscriptSteps(conversationId, Math.max(0, baseStepCount - 1));
    const extracted = extractReplyText(steps, { requireAfterUserMarker: marker });
    const { text, sawSubagent, systemMessages } = extracted;

    if (text && text !== lastText) {
      lastText = text;
      stableSince = Date.now();
    }

    // Custom completion predicate (used for async subagent workflows like Nano Banana image generation)
    if (typeof accept === 'function') {
      const accepted = accept({ ...extracted, running, startedAt });
      if (accepted === true) return { text, steps, ...extracted };
      if (accepted && typeof accepted === 'object' && accepted.done) {
        if (accepted.error) throw new Error(accepted.error);
        return { text: accepted.text ?? text, steps, ...extracted };
      }
      // If subagent was invoked and hasn't sent a SYSTEM_MESSAGE back yet, keep waiting even while parent is IDLE!
      if (sawSubagent && systemMessages.length === 0) continue;
      if (running) continue;
      continue;
    }

    // Standard single-turn completion: assistant replied AND conversation is no longer running
    if (text && !running && (seenRunning || Date.now() - stableSince >= 900)) {
      return { text, steps, ...extracted };
    }
    // If conversation ran and finished with no text, wait a brief grace window for transcript flush
    if (seenRunning && !running && !text && Date.now() - startedAt > 5000) {
      await new Promise((r) => setTimeout(r, 1000));
      const finalSteps = readTranscriptSteps(conversationId, Math.max(0, baseStepCount - 1));
      const finalOut = extractReplyText(finalSteps, { requireAfterUserMarker: marker });
      if (finalOut.text) return { text: finalOut.text, steps: finalSteps, ...finalOut };
      throw new Error('Antigravity 会话已结束但未返回文本内容');
    }
  }
  throw new Error(`Antigravity 会话响应超时（${Math.round(timeoutMs / 1000)} 秒）`);
}

function stageVisionParts(parts, callId, conversationId = '') {
  if (!Array.isArray(parts) || !parts.length) return { files: [], hasVideo: false, cleanup: () => {} };
  const p = getPaths();
  const dir = conversationId
    ? join(p.appDataDir, 'brain', String(conversationId), 'scratch', 'hunhe-vision', callId)
    : join(p.dataRoot, 'vision-staging', callId);
  mkdirSync(dir, { recursive: true });
  const files = [];
  let hasVideo = false;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part?.type === 'video_file' && typeof part?.video_file?.path === 'string' && existsSync(part.video_file.path)) {
      const ext = String(part.video_file.ext || 'mp4').toLowerCase().replace(/[^a-z0-9]/g, '') || 'mp4';
      const filePath = join(dir, `video_${i + 1}.${ext}`);
      copyFileSync(part.video_file.path, filePath);
      files.push({ path: filePath, kind: 'video', name: part.video_file.name || '' });
      hasVideo = true;
      continue;
    }
    const url = part?.image_url?.url;
    if (typeof url !== 'string') continue;
    const m = /^data:image\/([a-z0-9+.-]+);base64,(.+)$/i.exec(url);
    if (!m) continue;
    const ext = m[1].toLowerCase().replace('jpeg', 'jpg').replace(/[^a-z0-9]/g, '') || 'png';
    const filePath = join(dir, `img_${i + 1}.${ext}`);
    writeFileSync(filePath, Buffer.from(m[2], 'base64'));
    files.push({ path: filePath, kind: 'image', name: '' });
  }
  return {
    files,
    hasVideo,
    cleanup: () => { try { rmSync(dir, { recursive: true, force: true }); } catch {} },
  };
}

/**
 * Send one stateless LLM request through an isolated Antigravity conversation window.
 */
export async function askAntigravityWindow({ lane = 'chat', kind = 'chat', model = '', system = '', user = '', parts = null, signal } = {}) {
  // Test hook for deterministic unit tests without a live Language Server
  if (typeof globalThis.__AG_WINDOW_MOCK__ === 'function') {
    return globalThis.__AG_WINDOW_MOCK__({ lane, kind, model, system, user, parts });
  }
  return serializeLane(lane, async () => {
    signal?.throwIfAborted?.();
    const callId = randomUUID().slice(0, 10);
    const marker = `[HH-CALL:${callId}]`;
    const win = await ensureWindow(lane);
    const staged = stageVisionParts(parts, callId, win.conversationId);
    try {
      const beforeSteps = stepCount(win.conversationId);

      const blocks = [
        marker,
        '你现在处于魂核 0.2.23 隔离执行通道。不要调用任何无关工具，严格按下方 SYSTEM 规则处理 USER 输入，最终只输出符合要求的纯 JSON（不要加多余解释）。',
        '',
        '=== SYSTEM ===',
        String(system ?? ''),
        '',
        '=== USER ===',
        String(user ?? ''),
      ];
      if (staged.files.length) {
        blocks.push(
          '',
          staged.hasVideo
            ? '=== ATTACHED MEDIA (USE read_file TO VIEW IMAGES/VIDEOS BEFORE ANSWERING) ==='
            : '=== ATTACHED IMAGES (USE read_file TO VIEW BEFORE ANSWERING) ===',
          staged.hasVideo
            ? '请先使用 read_file 依次查看以下本轮附带的图片/视频文件（视频包含画面与原声），再结合内容返回 JSON：'
            : '请先使用 read_file 依次查看以下本轮附带图片，再结合图片内容返回 JSON：',
          ...staged.files.map((item, idx) => `${idx + 1}. [${item.kind === 'video' ? '视频' : '图片'}${item.name ? ' · ' + item.name : ''}] ${item.path}`),
        );
      }
      const prompt = blocks.join('\n');
      const timeoutMs = (lane === 'story' || staged.hasVideo) ? 180000 : 120000;
      await sendAsUser(win.conversationId, prompt, { model });
      const { text } = await waitForTurnReply(win.conversationId, beforeSteps, marker, { timeoutMs, signal });

      // Increment call count for auto-rotation
      const all = listAgWindows();
      if (all[lane]?.conversationId === win.conversationId) {
        all[lane].calls = Number(all[lane].calls || 0) + 1;
        all[lane].lastUsedAt = Date.now();
        saveAgWindows(all);
      }

      const estPromptTokens = Math.ceil(prompt.length / 2);
      const estCompletionTokens = Math.ceil(text.length / 2);
      return {
        choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
        usage: { prompt_tokens: estPromptTokens, completion_tokens: estCompletionTokens },
      };
    } finally {
      staged.cleanup();
    }
  });
}

function findGeneratedImages(text, conversationId, sinceMs, { excludeDir = '', extraTexts = [] } = {}) {
  const normExcl = excludeDir ? resolve(excludeDir).toLowerCase() : '';
  const isExcluded = (p) => normExcl && resolve(p).toLowerCase().startsWith(normExcl);
  const candidates = [];
  const textsToScan = [String(text ?? ''), ...extraTexts.map((t) => String(t ?? ''))];
  // 1. Parse JSON {"files":[...]} if returned
  for (const t of textsToScan) {
    try {
      const cleaned = t.replace(/^```(?:json)?\s*|\s*```$/gi, '').trim();
      const obj = JSON.parse(cleaned);
      if (Array.isArray(obj?.files)) {
        for (const f of obj.files) if (typeof f === 'string' && f.trim()) candidates.push(f.trim());
      } else if (typeof obj?.file === 'string' && obj.file.trim()) {
        candidates.push(obj.file.trim());
      }
    } catch {}
    // 2. Regex fallback for Windows/POSIX image paths (including file:/// URLs)
    for (const m of t.matchAll(/(?:file:\/\/\/?)?([A-Za-z]:[\\/][^\s"'`<>|()[\]]+\.(?:png|jpg|jpeg|webp))/gi)) {
      candidates.push(m[1]);
    }
  }
  const unique = [...new Set(candidates.map((p) => resolve(p)))]
    .filter((p) => !isExcluded(p) && existsSync(p) && statSync(p).size > 1024);
  if (unique.length) return unique;

  // 3. Fallback: scan brain/<conversationId>/ (excluding scratch/hunhe-creation) for newly created image files
  const brainDir = join(getPaths().appDataDir, 'brain', String(conversationId));
  if (existsSync(brainDir)) {
    const found = [];
    const scan = (d, depth = 0) => {
      if (depth > 2) return;
      try {
        for (const ent of readdirSync(d, { withFileTypes: true })) {
          const full = join(d, ent.name);
          if (isExcluded(full)) continue;
          if (ent.isDirectory()) {
            if (!ent.name.startsWith('.') && ent.name !== 'hunhe-creation' && ent.name !== 'hunhe-vision') {
              scan(full, depth + 1);
            }
          } else if (/\.(?:png|jpg|jpeg|webp)$/i.test(ent.name)) {
            const st = statSync(full);
            if (st.mtimeMs >= sinceMs && st.size > 1024) found.push({ full, mtime: st.mtimeMs });
          }
        }
      } catch {}
    };
    scan(brainDir, 0);
    if (found.length) {
      found.sort((a, b) => b.mtime - a.mtime);
      return [found[0].full];
    }
  }
  return [];
}

/**
 * Generate an image using Antigravity's built-in Nano Banana (`image-generator` subagent)
 * inside a strictly isolated `ag-image` conversation window.
 */
export async function generateImageViaNanoBanana({ prompt, refs = [], resolution = '2k', ratio = '1:1', signal } = {}) {
  if (typeof globalThis.__AG_IMAGE_MOCK__ === 'function') {
    return globalThis.__AG_IMAGE_MOCK__({ prompt, refs, resolution, ratio });
  }
  return serializeLane('image', async () => {
    signal?.throwIfAborted?.();
    const jobTag = randomUUID().slice(0, 10);
    const marker = `[HH-IMG:${jobTag}]`;
    const win = await ensureWindow('image');
    const stageDir = join(getPaths().appDataDir, 'brain', String(win.conversationId), 'scratch', 'hunhe-creation', jobTag);
    mkdirSync(stageDir, { recursive: true });
    const stagedRefs = [];
    try {
      for (let i = 0; i < refs.length; i++) {
        const ref = refs[i];
        if (!ref?.bytes) continue;
        const ext = extname(ref.filename || '').replace(/^\./, '') ||
          (ref.mime === 'image/jpeg' ? 'jpg' : ref.mime === 'image/webp' ? 'webp' : 'png');
        const p = join(stageDir, `ref_${i + 1}.${ext}`);
        writeFileSync(p, ref.bytes);
        stagedRefs.push({ index: i + 1, path: p, name: ref.name || `参考图${i + 1}`, label: ref.label || ref.kind || '参考图' });
      }

      const beforeSteps = stepCount(win.conversationId);
      const resLabel = String(resolution || '2k').toUpperCase();
      const ratioLabel = String(ratio || '1:1');

      const lines = [
        marker,
        '你现在处于魂核 0.2.23 内置生图（Nano Banana）隔离通道。',
        '请立即调用 `invoke_subagent`（参数：`TypeName="image-generator"`, `Role="Companion Image Generator"`）生成 1 张图片。',
        `画幅比例：${ratioLabel}；目标分辨率：${resLabel}（默认 2K 省额度）。`,
        ...(stagedRefs.length ? [
          '必须严格传入以下全部本地参考图文件路径并按顺序遵守角色分工（图1 锁定人物五官/发型/头饰/身材；若含图2 服装/试穿图则只换服装不换人脸）：',
          ...stagedRefs.map((r) => `- 图${r.index}（${r.label} · ${r.name}）：${r.path}`),
        ] : []),
        '',
        '画面生成要求（Prompt）：',
        String(prompt ?? ''),
        '',
        '等 `image-generator` 返回生成后的本地图片绝对路径后，你只输出纯 JSON（不要其他废话）：',
        '{"files":["生成的图片绝对路径"]}',
      ];

      await sendAsUser(win.conversationId, lines.join('\n'));
      const callStartedAt = Date.now();
      let resolvedFiles = [];
      const { text } = await waitForTurnReply(win.conversationId, beforeSteps, marker, {
        timeoutMs: 240000,
        signal,
        accept: ({ text: curText, systemMessages, sawSubagent, running }) => {
          // Check both assistant final reply AND image-generator's SYSTEM_MESSAGE reply for generated image paths
          const found = findGeneratedImages(curText, win.conversationId, callStartedAt - 5000, {
            excludeDir: stageDir,
            extraTexts: systemMessages,
          });
          if (found.length) {
            resolvedFiles = found;
            return { done: true, text: curText };
          }
          // If subagent returned a message AND parent finished idle with NO image path, report failure cleanly
          if (sawSubagent && systemMessages.length > 0 && !running && curText && Date.now() - callStartedAt > 10000) {
            return { done: true, error: 'Nano Banana 生图失败：' + (curText || systemMessages.at(-1) || '').slice(0, 200) };
          }
          // If no subagent was even invoked and parent went idle with text (refusal/error), stop waiting after 15s
          if (!sawSubagent && !running && curText && Date.now() - callStartedAt > 15000) {
            return { done: true, error: '生图窗口未调用 image-generator：' + curText.slice(0, 160) };
          }
          return false;
        },
      });

      const all = listAgWindows();
      if (all.image?.conversationId === win.conversationId) {
        all.image.calls = Number(all.image.calls || 0) + 1;
        all.image.lastUsedAt = Date.now();
        saveAgWindows(all);
      }

      const files = resolvedFiles.length
        ? resolvedFiles
        : findGeneratedImages(text, win.conversationId, callStartedAt - 5000, { excludeDir: stageDir });
      if (!files.length) {
        throw new Error('Nano Banana 未返回可用的生成图片路径：' + text.slice(0, 160));
      }
      const sources = files.slice(0, 2).map((p) => ({
        base64: readFileSync(p).toString('base64'),
      }));
      return { sources };
    } finally {
      try { rmSync(stageDir, { recursive: true, force: true }); } catch {}
    }
  });
}
