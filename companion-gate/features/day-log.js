// 当日发生日志：全量、被动、按消息边界落盘，不参与识海召回。
// 它只给每日日结提供素材；记忆节点仍由主动记忆/日结写入。
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const pad = value => String(value).padStart(2, '0');
export function dayKey(value = Date.now()) {
  const date = new Date(value);
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
}
function folderOf(stateDir) {
  return join(stateDir, 'day-log');
}
function fileOf(stateDir, date) {
  return join(folderOf(stateDir), date + '.jsonl');
}
function textOfContent(content) {
  if (!Array.isArray(content)) return '';
  return content.filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text.trim()).filter(Boolean).join('\n');
}
export function textOfMessage(message) {
  return textOfContent(message?.content).slice(0, 6000);
}
export function appendDayLog({stateDir, at = Date.now(), sessionId = '', role = '', text = '', key = ''}) {
  const clean = String(text ?? '').replace(/\s+/gu, ' ').trim();
  if (!stateDir || !clean) return false;
  try {
    const date = dayKey(at);
    mkdirSync(folderOf(stateDir), {recursive:true});
    appendFileSync(fileOf(stateDir, date), JSON.stringify({
      at, role: role === 'assistant' ? 'assistant' : 'user', key, sessionId,
      text: clean.slice(0, 6000),
    }) + '\n');
    return true;
  } catch { return false; }
}
export function readDayLog(stateDir, date = dayKey(), maxChars = 7000) {
  if (!stateDir) return '';
  try {
    const file = fileOf(stateDir, date);
    if (!existsSync(file)) return '';
    const rows = readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(line => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(row => row && typeof row.text === 'string');
    if (!rows.length) return '';
    const lines = rows.map(row => {
      const time = new Date(row.at);
      return pad(time.getHours()) + ':' + pad(time.getMinutes()) + ' ' +
        (row.role === 'assistant' ? '她' : '对方') + '：' + row.text;
    });
    let text = lines.join('\n');
    if ([...text].length > maxChars) text = '……（较早内容已略）\n' + [...text].slice(-maxChars).join('');
    return text;
  } catch { return ''; }
}
