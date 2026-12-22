/**
 * 魂核 (SoulCore) 0.2.23 MCP Server + MCP App for Antigravity.
 *
 * Lightweight single MCP server exposing:
 *   1. `companion_panel` -> Interactive MCP App UI (`ui://companion-gate/panel.html`)
 *      rendering the complete SoulCore 0.2.23 React console inside Antigravity.
 *   2. `companion_app_request` (visibility: ["app"]) -> proxies panel fetch() calls
 *      to the local hunhe-runtime HTTP server (`http://127.0.0.1:17373`).
 *   3. `companion_status` -> quick status check of SoulCore 0.2.23 & NeroNet connection.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_URI = 'ui://companion-gate/panel.html';
const PANEL_HTML_FILE = join(__dirname, 'panel-app.html');
import {pluginPort} from '../runtime/plugin-port.mjs';
import {channel,releaseVersion} from '../runtime/version.mjs';
const PORT = pluginPort();
const BASE_URL = `http://127.0.0.1:${PORT}`;

function jsonText(obj) {
  return { content: [{ type: 'text', text: JSON.stringify(obj) }] };
}

async function proxyToServer(method, path, bodyObj = null) {
  const safePath = String(path || '/').startsWith('/') ? String(path) : '/' + String(path);
  const url = `${BASE_URL}${safePath}`;
  const init = {
    method: String(method || 'GET').toUpperCase(),
    headers: {
      'x-companion-ui': '1',
      ...(bodyObj !== null && bodyObj !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    signal: AbortSignal.timeout(180000),
  };
  if (init.method !== 'GET' && init.method !== 'HEAD' && bodyObj !== null && bodyObj !== undefined) {
    init.body = typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj);
  }
  try {
    // 先核验后台身份，避免将设置和操作发到占用端口的其他版本。
    const check=await fetch(BASE_URL+'/',{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(3000)});
    if(check.headers.get('x-hunhe-channel')!==channel)return {status:409,data:{error:'本机端口不是 Antigravity 插件服务，请核对端口配置。'}};
    const res = await fetch(url, {...init,redirect:'error'});
    if(res.headers.get('x-hunhe-channel')!==channel)throw Error('插件服务已变化');
    const ct = String(res.headers.get('content-type') || '');
    if (ct.startsWith('image/') || ct.startsWith('audio/') || ct.startsWith('application/octet-stream')) {
      const buf = Buffer.from(await res.arrayBuffer());
      return { status: res.status, contentType: ct, base64: buf.toString('base64') };
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : {}; } catch { data = { text }; }
    return { status: res.status, contentType: ct || 'application/json', data };
  } catch (err) {
    return {
      status: 503,
      data: {
        error: `无法连接魂核 0.2.23 后台服务 (${BASE_URL})：${err?.message ?? err}。请确认 hunhe-runtime Sidecar 已启用。`,
      },
    };
  }
}

const server = new McpServer({ name: 'companion-gate', version: releaseVersion });

server.registerResource(
  'companion-panel-html',
  APP_URI,
  {
    title: '魂核 0.2.23 控制面板',
    description: 'SoulCore 0.2.23 交互式控制台 HTML',
    mimeType: 'text/html;profile=mcp-app',
    _meta: { ui: { prefersBorder: false } },
  },
  async () => {
    const html = existsSync(PANEL_HTML_FILE)
      ? readFileSync(PANEL_HTML_FILE, 'utf8')
      : '<!doctype html><html><body><p>Panel UI not built yet. Run npm run build:ui.</p></body></html>';
    return {
      contents: [{ uri: APP_URI, mimeType: 'text/html;profile=mcp-app', text: html }],
    };
  },
);

server.registerTool(
  'companion_panel',
  {
    title: '打开魂核 0.2.23 控制面板',
    description: '在 Antigravity 内打开魂核 SoulCore 0.2.23 完整控制台（运行总览、Antigravity 订阅窗口/连接设置、本地与 QQ 私聊/群聊窗口、对话注入明细、人生轨迹、生成草稿与人工审核、记忆、日程、创作、长期好感与性格包）。',
    inputSchema: {},
    _meta: {
      ui: {
        resourceUri: APP_URI,
        entrypoints: ['aux_pane', 'global'],
      },
    },
  },
  async () => {
    const st = await proxyToServer('POST', '/local/state', {});
    const summary = st.status === 200 && st.data
      ? `魂核 0.2.23 在线（${BASE_URL}）· Antigravity · 好感 ${st.data.score ?? 0}（${st.data.stage ?? ''}）· QQ：${st.data.qq ?? '未连接'}`
      : `魂核 0.2.23 面板已打开（后台状态：${st.data?.error ?? st.status}）`;
    return { content: [{ type: 'text', text: summary }] };
  },
);

server.registerTool(
  'companion_app_request',
  {
    title: '魂核面板内部 API 代理',
    description: '仅限魂核 MCP App 前端调用，将请求安全转发至本机 127.0.0.1:17373。',
    inputSchema: {
      method: z.string().default('GET'),
      path: z.string(),
      body: z.any().optional(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async ({ method, path, body }) => {
    const result = await proxyToServer(method, path, body ?? null);
    return jsonText(result);
  },
);

server.registerTool(
  'companion_status',
  {
    title: '查询魂核 0.2.23 运行状态',
    description: '查看魂核 0.2.23 后台服务、NeroNet QQ 连接、Antigravity 订阅窗口与当前心情/精力/好感快照。',
    inputSchema: {},
  },
  async () => {
    const st = await proxyToServer('POST', '/local/state', {});
    if (st.status !== 200) return jsonText({ ok: false, error: st.data?.error ?? `HTTP ${st.status}` });
    const d = st.data ?? {};
    return jsonText({
      ok: true,
      url: BASE_URL,
      date: d.date,
      time: d.time,
      activity: d.activity,
      mood: d.snapshot?.mood,
      energy: d.snapshot?.energy,
      bondScore: d.score,
      bondStage: d.stage,
      qqStatus: d.qq,
      qqAccount: d.bridge?.account || '',
      automaticProbe: d.automatic,
      routeQQ: d.routeQQ,
      dailyReview: d.daily,
      agAvailable: d.settings?.agAvailable,
      agWindows: d.settings?.agWindows,
      lastError: d.lastError || '',
    });
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
