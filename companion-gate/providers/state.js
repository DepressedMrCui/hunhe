import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const object = value => value && typeof value === 'object' && !Array.isArray(value);
export function stateError(code, message, status = 400) {
  return Object.assign(new Error(message), { stateCode:code, status });
}
export function textValue(value, limit, label, optional = false) {
  if (typeof value !== 'string' || value.length > limit || (!optional && !value.trim()))
    throw stateError('invalid_input', '请检查' + label);
  return value.trim();
}
export const operationKey = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export function signature(value) {
  return JSON.stringify(value, (_key,item) => object(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key,item[key]])) : item);
}

export function openState(config) {
  const folder = config.stateDir ?? join(process.env.DSH_HOME ?? join(homedir(),'.dsh'),'companion-gate-test','state');
  const file = join(folder,operationKey(config.roleId,config.conversationKey) + '.sqlite');
  function connect(run, transaction) {
    mkdirSync(folder,{recursive:true});
    const db = new DatabaseSync(file);
    try {
      db.exec('PRAGMA busy_timeout = 2000; CREATE TABLE IF NOT EXISTS entries (kind TEXT, id TEXT, value TEXT NOT NULL, PRIMARY KEY(kind,id))');
      const data = {
        get: (kind,id) => JSON.parse(db.prepare('SELECT value FROM entries WHERE kind=? AND id=?').get(kind,id)?.value ?? 'null'),
        rows: kind => db.prepare('SELECT value FROM entries WHERE kind=? ORDER BY rowid DESC').all(kind).map(row => JSON.parse(row.value)),
        pending: () => db.prepare("SELECT value FROM entries WHERE kind='pending' ORDER BY rowid LIMIT 20").all().map(row => JSON.parse(row.value)),
        put(kind,id,value) {
          db.prepare('INSERT INTO entries(kind,id,value) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value')
            .run(kind,id,JSON.stringify(value));
        },
        remove: (kind,id) => db.prepare('DELETE FROM entries WHERE kind=? AND id=?').run(kind,id),
      };
      if (!transaction) return run(data);
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = run(data);
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    } finally { db.close(); }
  }
  return { read:run => connect(run,false), write:run => connect(run,true) };
}
