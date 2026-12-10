// 回合进行中的友人账补注入。
//
// 场景（2026-12-05 实测）：主人先发一张图，她在同一回合里 qq_wait_for_messages
// 又收到「风影是谁？」。友人账只在 claim 时扫过一次快照，这条新消息没进注入，
// 她只能去调 companion_memory_read，而那个回合的工具表里恰好没有它。
//
// 这里监听两层：tools/result（即时）和 session/event 的 tool/result（durable
// 兜底），把新消息里的友人账名字补成 system 段；同一个 turn 内下一 step 的
// system prompt 会带上，不需要她再调工具。
import { friendBlocks } from '../providers/friends.js';

const READ_TOOLS = new Set([
  'mcp__snowluma__qq_wait_for_messages',
  'mcp__snowluma__qq_read',
  'mcp__snowluma__qq_get_context_snapshot',
  'mcp__snowluma__qq_get_message_detail',
  'mcp__snowluma__qq_get_unread_messages',
  'mcp__snowluma__qq_get_recent_messages',
  'mcp__snowluma__qq_get_forward_msg',
]);

function contentText(content) {
  if (!Array.isArray(content)) return '';
  return content.filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join('\n');
}

function textOfResult(result) {
  if (!result || typeof result !== 'object') return '';
  if (typeof result.value === 'string') return result.value;
  if (result.value && typeof result.value === 'object') {
    try { return JSON.stringify(result.value); } catch { /* 继续看 content */ }
  }
  return contentText(result.content);
}

function parseLoose(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  const candidates = [raw];
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) candidates.push(raw.slice(start, end + 1));
  for (const candidate of candidates) {
    try { return JSON.parse(candidate); } catch { /* 继续 */ }
  }
  return null;
}

function collectRows(value, rows, depth = 0) {
  if (!value || depth > 4 || rows.length > 80) return;
  if (Array.isArray(value)) {
    for (const item of value) collectRows(item, rows, depth + 1);
    return;
  }
  if (typeof value !== 'object') return;
  const text = typeof value.text === 'string' ? value.text
    : typeof value.content === 'string' ? value.content : '';
  const peer = value.userId ?? value.user_id ?? value.peer ?? value.qq;
  if (text && peer !== undefined && peer !== null) {
    rows.push({
      text,
      sender:value.sender ?? value.name ?? value.card ?? '',
      peer:String(peer),
      owner:value.isOwner === true || value.owner === true,
    });
  }
  for (const key of ['newMessages','messages','recent','unread','entries','message','data','result']) {
    collectRows(value[key], rows, depth + 1);
  }
}

export function mountFriendHint(ctx,{testSessionId,book,ownerView = false} = {}) {
  if (!testSessionId || !book || typeof book.list !== 'function') return null;
  const extras = new Map();

  function remember(id, text) {
    if (id !== testSessionId || !text) return;
    try {
      if (!/(?:newMessages|"messages"|"recent"|"unread"|"entries")/u.test(text)) return;
      const parsed = parseLoose(text);
      if (!parsed) return;
      const rows = [];
      collectRows(parsed, rows);
      if (!rows.length) return;
      const block = friendBlocks({rows, ownerView, book});
      if (!block) return;
      const previous = extras.get(id) ?? '';
      const lines = [...new Set([...previous.split('\n'), ...block.split('\n')].filter(Boolean))];
      extras.set(id, lines.join('\n').slice(0, 1200));
    } catch { /* 注入失败不能影响工具结果 */ }
  }

  ctx.systemPrompt?.section?.({
    name:'companion-gate:friend-midturn',
    // 放在「记忆」前后都可；数字只决定相对顺序，取 275 让它在魂核写入之前。
    order:275,
    interpolate:false,
    text({agent, signal}) {
      if (!agent || signal?.aborted || agent.session?.id !== testSessionId) return '';
      return extras.get(agent.session.id) ?? '';
    },
  });

  // 即时层：大多数工具走这里。
  ctx.on('tools/result', (exec, result) => {
    if (!READ_TOOLS.has(exec?.name)) return;
    remember(exec?.agent?.session?.id, textOfResult(result));
  });

  // durable 兜底：即使 tools/result 因 scope 过滤没派发到插件，session 事件仍会来。
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'tool/result') return;
    const message = event.data?.message;
    if (!message || message.role !== 'tool') return;
    remember(session?.id, contentText(message.content));
  });

  return {
    clear(agent) { extras.delete(agent?.session?.id); },
    get(agent) { return extras.get(agent?.session?.id) ?? ''; },
  };
}

export const friendHintSection = 'companion-gate:friend-midturn';
