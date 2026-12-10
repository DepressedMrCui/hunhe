import { randomUUID } from 'node:crypto';
import { stateError, textValue } from './state.js';

export const openMemoryStates = ['open','in_progress'];
const states = [...openMemoryStates,'done','cancelled'];
export function writeWhale(data, command, actor, now) {
  const { id, op, patch, ifRevision } = command;
  if (op === 'append') {
    if (id || ifRevision !== undefined || !['L1','L2'].includes(patch.layer) ||
        Object.keys(patch).some(key => !['layer','text','note','state'].includes(key)) ||
        patch.state !== undefined && !openMemoryStates.includes(patch.state))
      throw stateError('invalid_input','新建记忆须选择 L1 或 L2，并提供原文');
    const entry = {
      id:randomUUID(), layer:patch.layer, text:textValue(patch.text,2000,'记忆正文'),
      note:patch.note === undefined ? '' : textValue(patch.note,500,'备注',true),
      state:patch.state ?? 'archived', createdAt:now, stateAt:patch.state === undefined ? null : now,
      revision:1, origin:actor.kind, sourceRef:actor.sourceRef ?? null,
    };
    data.put('memory',entry.id,entry);
    return { saved:entry, previous:null };
  }
  if (op !== 'set' || !id || !Object.keys(patch).length ||
      Object.keys(patch).some(key => !['note','state'].includes(key)))
    throw stateError('invalid_input','修改记忆须提供条目 ID，字段限备注和状态');
  const old = data.get('memory',id);
  if (!old) throw stateError('not_found','本会话找不到可写的记忆条目',404);
  if (ifRevision !== old.revision) throw stateError('revision_conflict','请读取该条记忆的最新版本',409);
  if (patch.state !== undefined && (!states.includes(patch.state) ||
      ['done','cancelled','archived'].includes(old.state) && patch.state !== old.state))
    throw stateError('invalid_state','该条记忆无法进入指定状态');
  const saved = {...old, revision:old.revision + 1, state:patch.state ?? old.state,
    stateAt:patch.state === undefined ? old.stateAt : now,
    note:patch.note === undefined ? old.note : textValue(patch.note,500,'备注',true)};
  data.put('memory',id,saved);
  return { saved, previous:old };
}

export function memoryView(entry) {
  const labels = {open:'待处理',in_progress:'进行中',done:'已完成',cancelled:'已取消',archived:'已归档'};
  return {...entry, sourceRef:entry.layer + '/' + entry.id, evidenceRef:entry.sourceRef, stateLabel:labels[entry.state]};
}
