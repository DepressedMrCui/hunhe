import { readFileSync, writeFileSync, mkdirSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID, createHash } from 'node:crypto';

// Operational receipts are separate from L1 facts and L2 diary files. Both
// ordinary recall and the planner read this same per-binding history.
export function openActivity(config) {
  const dir = config.activityDir ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'companion-gate-test', 'receipts');
  const key = createHash('sha256').update(JSON.stringify([config.roleId,config.conversationKey,config.testSessionId])).digest('hex');
  const file = join(dir, key + '.json');
  function list() {
    try {
      const items = JSON.parse(readFileSync(file, 'utf8'));
      if (!Array.isArray(items)) throw new Error('活动回执格式错误');
      return items;
    } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  }
  function append(event) {
    const items = list();
    if (items.some(item => item.id === event.id)) return;
    mkdirSync(dir, { recursive:true });
    const tmp = file + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(tmp, JSON.stringify([...items.slice(-255), event]), { flag:'wx' });
      renameSync(tmp, file);
    } finally { try { unlinkSync(tmp); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
  }
  return { list, append, last(now = Date.now()) {
    const last = list().findLast(row => row.kind === 'result' || row.kind === 'action');
    return last ? Math.max(0, Math.floor((now-last.at)/60000)) + ' 分钟前，' + last.summary : '';
  } };
}
