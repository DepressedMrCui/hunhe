// surfcore 0.8.9 emits one JSON line between a heading and a fixed footer.
// Trusted session selection happens in dsh.js, outside message content.
const heading = '\n\n【本次消息快照】\n';
const footer = '以上消息已提供，无需重复查询；';
export const qqKey = /^(?:private|group):[0-9]+$/;
const personKey = /^\d{5,15}$/u;

function ownText(row) {
  if (!row || (row.isSelf !== undefined && row.isSelf !== false) ||
      (row.history !== undefined && row.history !== false) || row.kind === 'poke') return '';
  // plain omits the resolved reply body. When omitted it may have been empty
  // or identical to text. Never fall back to a quote-bearing text in that case.
  const text = row.plain ?? row.text;
  if (typeof text !== 'string' || text.length >= 199 || row.tail ||
      /\[(?:引用|转发消息)/u.test(text)) return '';
  return text.replace(/\[[^\]\n]*\]|@[^\s@]+/gu, ' ').trim();
}

// One parser for the wake envelope, so the idle probe cannot start accepting
// packets that the regular routing path rejects.
function readPacket(content, conversationKey) {
  if (!qqKey.test(conversationKey) || !Array.isArray(content)) return null;
  const parts = content.filter(part => part?.type === 'text');
  if (parts.length !== 1 || typeof parts[0].text !== 'string') return null;
  const text = parts[0].text;
  const start = text.indexOf(heading);
  if (start < 0 || start !== text.lastIndexOf(heading)) return null;
  const from = start + heading.length;
  const end = text.indexOf('\n', from);
  if (end < from || end - from > 20000 || !text.startsWith(footer, end + 1)) return null;
  let packet;
  try { packet = JSON.parse(text.slice(from, end)); } catch { return null; }
  if (packet?.conversationKey !== conversationKey || !Array.isArray(packet.messages) ||
      packet.messages.length > 100 || !Array.isArray(packet.recent) ||
      packet.includedUnreadCount !== packet.messages.length) return null;
  return packet;
}

export function readWake(content, conversationKey, includeSource = false, names = ['小鲸鱼']) {
  const packet = readPacket(content, conversationKey);
  if (!packet) return [];
  const messages = [];
  const seen = new Set();
  for (const row of packet.messages) {
    const body = ownText(row);
    if (!body || !Number.isSafeInteger(row.seq) || row.seq < 1) continue;
    const id = typeof row.messageId === 'string' && row.messageId ? row.messageId : null;
    const key = id ? `id:${id}` : `seq:${row.seq}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let identity = {};
    if (includeSource) {
      const privatePeer = conversationKey.startsWith('private:') ? conversationKey.slice(8) : '';
      const senderId = String(row.userId ?? '');
      const candidate = privatePeer && senderId && senderId !== privatePeer ? '' : senderId || privatePeer;
      const peer = personKey.test(candidate) && !row.fish ? candidate : '';
      const raw = (row.plain ?? row.text).trim();
      const prefix = names.find(name => typeof name === 'string' && name &&
        [name,'@' + name].some(part => raw.startsWith(part) && /^[\s，,：:、]/u.test(raw.slice(part.length))));
      identity = {owner:row.isOwner === true,peer,sender:typeof row.sender === 'string' ? row.sender : '',
        direct:!!(privatePeer || row.quoteTargetIsSelf === true || prefix),
        addressedAs:prefix, at:Number.isFinite(row.time) ? row.time : null};
    }
    messages.push({ id, seq: row.seq, text:body,...identity });
  }
  return messages.sort((a, b) => a.seq - b.seq);
}

// The idle block wants the ordinary chat view: both sides of a private chat
// and raw group lines before the policy turns them into neutral summaries.
// This is read-only bookkeeping over the same envelope; nothing here decides
// whether a turn runs.
export function readChatRows(content, conversationKey) {
  const packet = readPacket(content, conversationKey);
  if (!packet) return [];
  const rows = new Map();
  for (const row of [...packet.recent, ...packet.messages]) {
    if (!row || typeof row !== 'object') continue;
    const text = typeof (row.plain ?? row.text) === 'string' ? (row.plain ?? row.text) : '';
    if (!text) continue;
    const seq = Number.isSafeInteger(row.seq) && row.seq > 0 ? row.seq : null;
    const at = Number.isFinite(row.time) ? row.time : 0;
    const key = seq ? `seq:${seq}` : typeof row.messageId === 'string' && row.messageId
      ? `id:${row.messageId}` : JSON.stringify([at, row.isSelf === true, row.isOwner === true, text]);
    rows.set(key, { key, seq, text, self:row.isSelf === true, owner:row.isOwner === true, at });
  }
  return sortChatRows([...rows.values()]);
}

export function sortChatRows(rows) {
  const byTimestamp = rows.every(row => row.at > 0);
  return rows.sort((a, b) => (byTimestamp ? a.at - b.at : 0) || (a.seq ?? 0) - (b.seq ?? 0));
}
