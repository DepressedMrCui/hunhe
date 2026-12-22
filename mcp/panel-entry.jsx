/**
 * MCP App entry point wrapping SoulCore 0.2.23's native `runtime/ui.jsx`.
 *
 * Bridges `window.fetch('/local/...' | '/dsh-companion/api/...')` and image
 * `<img src="/local/image/..." | "/dsh-companion/api/creation/file?...">`
 * over MCP Apps `companion_app_request` tool calls so the full 0.2.23 UI
 * runs natively inside Antigravity's sandboxed iframe with zero CSP errors.
 */
import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';

window.__ANTIGRAVITY_MCP_APP__ = true;

const app = new App({ name: '魂核 0.2.23 控制面板', version: '0.2.23-ag.1' }, {});

async function callServer(method, path, bodyObj = null) {
  const result = await app.callServerTool({
    name: 'companion_app_request',
    arguments: { method, path, body: bodyObj },
  });
  const text = (result?.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  if (!text) return { status: 500, data: { error: '空响应' } };
  return JSON.parse(text);
}

const mediaUrlCache = new Map();
window.__agResolveMediaUrl = (url) => {
  if (!url || typeof url !== 'string') return Promise.reject(new Error('invalid url'));
  if (mediaUrlCache.has(url)) return mediaUrlCache.get(url);
  const p = callServer('GET', url).then((res) => {
    if (!res?.base64) throw new Error(res?.data?.error || 'empty media');
    const bin = Uint8Array.from(atob(res.base64), (c) => c.charCodeAt(0));
    return URL.createObjectURL(new Blob([bin], { type: res.contentType || 'image/png' }));
  }).catch((err) => {
    mediaUrlCache.delete(url);
    throw err;
  });
  mediaUrlCache.set(url, p);
  return p;
};

// Automatically hydrate any `<img src="/local/image/...">` or `/dsh-companion/api/creation/file`
function hydrateImages(rootNode) {
  if (!rootNode?.querySelectorAll) return;
  for (const img of rootNode.querySelectorAll('img[src]')) {
    const src = img.getAttribute('src') || '';
    if ((src.startsWith('/local/image/') || src.startsWith('/dsh-companion/api/creation/file')) && !img.dataset.agHydrated) {
      img.dataset.agHydrated = '1';
      void window.__agResolveMediaUrl(src).then((blobUrl) => {
        img.src = blobUrl;
      }).catch(() => {});
    }
  }
}

const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : (input?.url ?? '');
  if (url.startsWith('/local/') || url.startsWith('/dsh-companion/api/')) {
    const method = String(init?.method || 'GET').toUpperCase();
    let parsedBody = null;
    if (typeof init?.body === 'string' && init.body) {
      try { parsedBody = JSON.parse(init.body); } catch { parsedBody = init.body; }
    }
    const res = await callServer(method, url, parsedBody);
    if (res.base64) {
      const bin = Uint8Array.from(atob(res.base64), (c) => c.charCodeAt(0));
      const blob = new Blob([bin], { type: res.contentType || 'application/octet-stream' });
      return new Response(blob, {
        status: res.status || 200,
        headers: { 'content-type': res.contentType || 'application/octet-stream' },
      });
    }
    return new Response(JSON.stringify(res.data ?? {}), {
      status: res.status || 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  return nativeFetch(input, init);
};

let mounted = false;
async function bootUi() {
  if (mounted) return;
  mounted = true;
  await import('../runtime/ui.jsx');
  const obs = new MutationObserver(() => hydrateImages(document.body));
  obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
  hydrateImages(document.body);
}

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

app.connect().then(() => {
  const ctx = app.getHostContext?.();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  return bootUi();
}).catch(() => bootUi());
