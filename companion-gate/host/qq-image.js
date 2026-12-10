import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { readBridgeConfig } from './qq-send.js';
import { releasePath } from './release-paths.js';

// 读取当前 QQ 消息里的图片（SurfCore 桥接 /api/images/message），用于
// companion_create action=attach：主人发衣服/人物图，她登记成参考素材再试穿/换装。
function configRoots() {
  return [
    process.env.SURFCORE_ROOT,
    releasePath('bridge'),
    join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'surfcore'),
  ].filter(Boolean);
}

function readConsoleToken(bridge) {
  const configured = String(bridge.consoleToken ?? '').trim();
  if (/^[A-Za-z0-9_-]{16,128}$/u.test(configured)) return configured;
  for (const root of configRoots()) {
    try {
      const token = readFileSync(join(root, 'state', 'console-token'), 'utf8').trim();
      if (/^[A-Za-z0-9_-]{16,128}$/u.test(token)) return token;
    } catch { /* 继续找 */ }
  }
  return '';
}

export function openQqImage(config = {}) {
  const bridge = readBridgeConfig(config);
  const port = Number(config.qq?.consolePort ?? bridge.consolePort) || 3100;
  const consoleToken = readConsoleToken(bridge);
  const conversationKey = String(config.qq?.conversationKey ?? config.conversationKey ?? '');

  async function fetchImage({ messageId, token, index = 1 } = {}) {
    if (!/^(?:private|group):\d{5,15}$/u.test(conversationKey))
      throw Object.assign(new Error('请先绑定有效 QQ 会话'), { stateCode:'invalid_target' });
    if (messageId === undefined || messageId === null || String(messageId) === '')
      throw Object.assign(new Error('缺少 messageId'), { stateCode:'invalid_input' });
    const query = new URLSearchParams({ key:conversationKey, messageId:String(messageId) });
    const headers = { 'content-type':'application/json', 'x-agent-call':'1' };
    if (consoleToken) headers['x-console-token'] = consoleToken;
    if (token) headers['x-agent-token'] = String(token);
    const response = await fetch(`http://127.0.0.1:${port}/api/images/message?${query}`, {
      headers, signal:AbortSignal.timeout(120_000),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body || body.ok === false)
      throw new Error('读取 QQ 图片失败：HTTP ' + response.status + ' ' + (body?.error ?? body?.hint ?? ''));
    const images = Array.isArray(body.images) ? body.images : [];
    if (!images.length) throw Object.assign(new Error('这条消息没有可用的图片'), { stateCode:'not_found' });
    const image = images[Math.max(0, Math.min(images.length - 1, Number(index || 1) - 1))];
    if (!image?.data || !image?.mimeType)
      throw Object.assign(new Error('图片内容为空或格式不支持'), { stateCode:'not_found' });
    return { base64:image.data, mimeType:image.mimeType, index:image.index ?? index, kind:image.kind ?? 'image' };
  }

  return { fetchImage, conversationKey, hasConsoleToken:!!consoleToken };
}
