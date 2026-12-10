import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { homedir } from 'node:os';
import { releasePath } from './release-paths.js';

// 魂核原生 QQ 文件发送：直接走 SnowLuma OneBot HTTP，不依赖 SurfCore 的
// 「本机 QQ 文件服务」。SurfCore 的 config.json 仍用来取 httpUrl / accessToken，
// 以后原生桥接管时只要在魂核 config.qq 里填同样字段即可。
const IMAGE_EXT = new Set(['.png','.jpg','.jpeg','.webp','.gif','.bmp']);

export function readBridgeConfig(config = {}) {
  const candidates = [
    config.qq?.configPath,
    process.env.SURFCORE_CONFIG,
    releasePath('bridge', 'config.json'),
    join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'surfcore', 'config.json'),
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      if (!existsSync(file)) continue;
      let text = readFileSync(file, 'utf8');
      if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
      return JSON.parse(text);
    } catch { /* 继续找下一份 */ }
  }
  return {};
}

function imageKind(path, kind) {
  if (kind === 'image') return true;
  if (kind === 'file') return false;
  return IMAGE_EXT.has(extname(path ?? '').toLowerCase());
}
const localFile = path => typeof path === 'string' && path.trim() !== '' && existsSync(path);

export function openQqSend(config = {}) {
  const qq = config.qq ?? {};
  const bridge = readBridgeConfig(config);
  const httpUrl = String(qq.httpUrl ?? bridge.snowluma?.httpUrl ?? 'http://127.0.0.1:3000').replace(/\/+$/u, '');
  const accessToken = String(qq.accessToken ?? bridge.snowluma?.accessToken ?? '');
  const conversationKey = String(qq.conversationKey ?? config.conversationKey ?? '');
  const allow = bridge.allow ?? {};
  const allowPrivate = Array.isArray(allow.private) ? allow.private.map(String) : [];
  const allowGroups = Array.isArray(allow.groups) ? allow.groups.map(String) : [];

  function target() {
    const match = /^(private|group):(\d{5,15})$/u.exec(conversationKey);
    if (!match) throw Object.assign(new Error('请先绑定有效 QQ 会话'), { stateCode:'invalid_target' });
    const [, kind, id] = match;
    if (kind === 'private' && allowPrivate.length && !allowPrivate.includes(id))
      throw Object.assign(new Error('该 QQ 不在 allow.private 白名单内'), { stateCode:'forbidden' });
    if (kind === 'group' && allowGroups.length && !allowGroups.includes(id))
      throw Object.assign(new Error('该群不在 allow.groups 白名单内'), { stateCode:'forbidden' });
    return { kind, id };
  }

  async function action(name, params) {
    if (!accessToken) throw Object.assign(new Error('缺少 SnowLuma accessToken（SurfCore config.json）'), { stateCode:'delivery_unconfigured' });
    const response = await fetch(httpUrl + '/' + name, {
      method:'POST',
      headers:{ 'content-type':'application/json', authorization:'Bearer ' + accessToken },
      body:JSON.stringify(params),
      signal:AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error('SnowLuma HTTP ' + response.status + ' / ' + name);
    const body = await response.json();
    if (body.status !== 'ok' || body.retcode !== 0)
      throw new Error('SnowLuma ' + name + ' 失败：retcode=' + body.retcode + ' ' + (body.wording ?? ''));
    return body.data;
  }

  async function sendText(text) {
    if (typeof text !== 'string' || !text.trim()) return null;
    const who = target();
    const params = who.kind === 'private'
      ? { user_id:who.id, message:[{type:'text', data:{text}}] }
      : { group_id:who.id, message:[{type:'text', data:{text}}] };
    return action(who.kind === 'private' ? 'send_private_msg' : 'send_group_msg', params);
  }

  async function sendImage(source, caption) {
    const who = target();
    const actionName = who.kind === 'private' ? 'send_private_msg' : 'send_group_msg';
    const base = who.kind === 'private' ? { user_id:who.id } : { group_id:who.id };
    const message = [];
    if (caption) message.push({type:'text', data:{text:caption}});
    message.push({type:'image', data:{file:source}});
    try {
      return await action(actionName, {...base, message});
    } catch (error) {
      // 本地路径不被 OneBot image 段接受时，退回 base64://（只对本地文件）。
      if (!/^https?:\/\//iu.test(source) && existsSync(source)) {
        const bytes = readFileSync(source);
        if (bytes.length > 12 * 1024 * 1024)
          throw new Error('图片超过 12MB，已拒绝内联发送：' + error.message);
        return action(actionName, {...base, message:[
          ...(caption ? [{type:'text', data:{text:caption}}] : []),
          {type:'image', data:{file:'base64://' + bytes.toString('base64')}},
        ]});
      }
      throw error;
    }
  }

  async function sendRecord(file, caption) {
    const who = target();
    if (!localFile(file)) throw Object.assign(new Error('语音需要本机文件路径'), { stateCode:'invalid_input' });
    if (caption) await sendText(caption);
    const message = [{ type:'record', data:{ file } }];
    return action(who.kind === 'private' ? 'send_private_msg' : 'send_group_msg',
      who.kind === 'private' ? { user_id:who.id, message } : { group_id:who.id, message });
  }

  async function sendFile({ path:filePath, url, name, caption, kind } = {}) {
    target();
    const local = typeof filePath === 'string' && filePath.trim() ? filePath.trim() : '';
    const remote = typeof url === 'string' && /^https?:\/\//iu.test(url) ? url.trim() : '';
    if (!local && !remote) throw Object.assign(new Error('需要 path 或 http(s) url'), { stateCode:'invalid_input' });
    if (local && !existsSync(local)) throw Object.assign(new Error('文件不存在：' + local), { stateCode:'not_found' });
    if (local) {
      const stat = statSync(local);
      if (!stat.isFile()) throw Object.assign(new Error('不是文件：' + local), { stateCode:'invalid_input' });
    }
    const source = local || remote;
    const isImage = imageKind(local || remote, kind);
    if (caption) await sendText(caption);
    if (isImage) {
      const receipt = await sendImage(source);
      return {kind:'image', source, bytes:local ? statSync(local).size : null, receipt };
    }
    const who = target();
    const uploadName = name || (local ? basename(local) : 'file');
    const params = who.kind === 'private'
      ? { user_id:who.id, file:source, name:uploadName }
      : { group_id:who.id, file:source, name:uploadName };
    const receipt = await action(who.kind === 'private' ? 'upload_private_file' : 'upload_group_file', params);
    return {kind:'file', source, name:uploadName, bytes:local ? statSync(local).size : null, receipt };
  }

  return { sendFile, sendText, sendRecord, httpUrl, hasToken:!!accessToken, conversationKey };
}
