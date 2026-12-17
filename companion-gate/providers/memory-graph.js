import { randomUUID } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The manual editor only touches the mind graph JSON. It never opens the
// SQLite memory table used by the conversation tools.
export const memoryStates = ['未更新', '进行中', '已完成', '已取消', '已过期', '未知'];
export const memoryKinds = ['发生时', '已过去'];
export const memoryLevels = ['core', 'important', 'normal'];
export const memoryLayers = ['L1', 'L2'];
export const memoryNoteLimit = 2000;
export const memoryTextMin = 10;
export const memoryTextMax = 500;
export const memoryTagLimit = 12;
export const memoryTagChars = 12;
const defaultBackupFolder = fileURLToPath(new URL('../backups/', import.meta.url));
const dayMs = 86400000;
// Recall bookkeeping turns a frequently recalled node into a stronger one.
// Frozen nodes never move, and a hot node is only *suggested* for freezing;
// only the owner makes that call.
const promoteAt = { normal: 3, important: 8 };
// 2/4/6：normal 2 天无命中归档，important 4 天降 normal，core 6 天降 important。
// 永冻节点不参与；归档只影响直查，联想仍可兜底。
const demoteAfterDays = { core: 6, important: 4 };
const archiveAfterDays = { normal: 2 };
const freezeSuggestAt = 15;
const stateSet = new Set(memoryStates);
const kindSet = new Set(memoryKinds);
const levelSet = new Set(memoryLevels);
const layerSet = new Set(memoryLayers);
const pad = (value, size = 2) => String(value).padStart(size, '0');

function localDayKey(value = Date.now()) {
  const date = new Date(value);
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
}

// 记忆正文里的“今天/昨天/明天”会随召回时间漂移，写入时统一落成当时的具体日期。
// referenceAt 用这条记忆发生/创建的时间，而不是召回时间；迁移旧节点时尤其重要。
export function normalizeRelativeDates(text, referenceAt = Date.now()) {
  if (typeof text !== 'string' || !text) return text;
  const reference = Number(referenceAt);
  const base = Number.isFinite(reference) ? reference : Date.now();
  const words = {
    今天: localDayKey(base),
    昨天: localDayKey(base - dayMs),
    明天: localDayKey(base + dayMs),
    今日: localDayKey(base),
    昨日: localDayKey(base - dayMs),
    明日: localDayKey(base + dayMs),
  };
  return text.replace(/今天|昨天|明天|今日|昨日|明日/gu, word => words[word]);
}

function memoryError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function fileStamp(date) {
  return date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate()) + '-' +
    pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds()) + '-' + pad(date.getMilliseconds(), 3);
}

function effectiveState(node) {
  return stateSet.has(node?.state) ? node.state : '未知';
}

// A memory that is explicitly 已过去 stays past. A completed/cancelled entry,
// an event whose occurrence time has passed, or an entry older than the
// short-term window is also past. Missing `kind` is treated as auto, so old
// graphs do not stay stuck on 发生时 forever.
const pastAfterDays = 1;
function effectiveKind(node, at = Date.now()) {
  if (node?.archived === true || node?.kind === memoryKinds[1]) return memoryKinds[1];
  if (['已完成', '已取消', '已过期'].includes(effectiveState(node))) return memoryKinds[1];
  const occurred = epochMilliseconds(node?.occurredAt);
  if (occurred !== null && occurred <= at) return memoryKinds[1];
  if (occurred !== null && occurred > at) return memoryKinds[0];
  const born = epochMilliseconds(node?.createdAt ?? node?.created ?? node?.updated);
  if (born !== null && at - born >= pastAfterDays * dayMs) return memoryKinds[1];
  return memoryKinds[0];
}

// The recall bookkeeping is optional. Missing or malformed values read as the
// neutral defaults so the existing nodes keep their old shape.
function effectiveLevel(node) {
  return levelSet.has(node?.level) ? node.level : 'normal';
}

function effectiveFrozen(node) {
  return node?.frozen === true;
}

function effectiveHits(node) {
  return Number.isSafeInteger(node?.hits) && node.hits >= 0 ? node.hits : 0;
}

function effectiveLastHitAt(node) {
  return Number.isFinite(node?.lastHitAt) && node.lastHitAt > 0 ? node.lastHitAt : null;
}

// `updated` is stored in seconds by older writers, milliseconds by newer ones.
function epochMilliseconds(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  return number < 1e12 ? number * 1000 : number;
}

// A node counts as recently touched when either its last recall or its last
// manual edit is recent; staleness is measured from the later of the two.
function lastTouchedAt(node) {
  const hit = effectiveLastHitAt(node);
  const updated = epochMilliseconds(node?.updated);
  if (hit === null) return updated;
  if (updated === null) return hit;
  return Math.max(hit, updated);
}

function usableNode(node) {
  return !!node && typeof node === 'object' && typeof node.id === 'string' && !!node.id &&
    typeof node.text === 'string';
}

function view(node, at = Date.now()) {
  return {
    ...node,
    level: effectiveLevel(node),
    frozen: effectiveFrozen(node),
    hits: effectiveHits(node),
    lastHitAt: effectiveLastHitAt(node),
    state: effectiveState(node),
    kind: effectiveKind(node, at),
    layer: layerSet.has(node?.layer) ? node.layer : null,
    tags: Array.isArray(node.tags) ? node.tags.filter(tag => typeof tag === 'string') : [],
    note: typeof node.note === 'string' ? node.note : '',
  };
}

function count(value, label, fallback, min, max) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'string' && !/^\d+$/u.test(value.trim()))
    throw memoryError(label + '须为非负整数');
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max)
    throw memoryError(label + '须在 ' + min + ' 到 ' + max + ' 之间');
  return number;
}

function memoryText(value) {
  if (typeof value !== 'string') throw memoryError('正文须为 ' + memoryTextMin + ' 到 ' + memoryTextMax + ' 字');
  const text = value.trim();
  const size = [...text].length;
  if (size < memoryTextMin || size > memoryTextMax)
    throw memoryError('正文须为 ' + memoryTextMin + ' 到 ' + memoryTextMax + ' 字');
  return text;
}

function memoryWeight(value, fallback = 0.5) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'number' && typeof value !== 'string')
    throw memoryError('权重须为 0 到 1 之间的数字');
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 1)
    throw memoryError('权重须为 0 到 1 之间的数字');
  return number;
}

// The recall words are stored as-is, but the search adapter only indexes tags
// of two characters or more. Empty entries are dropped and duplicates removed.
function memoryTags(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw memoryError('召回词须为字符串数组');
  const result = [];
  for (const raw of value) {
    if (typeof raw !== 'string') throw memoryError('召回词须为字符串数组');
    const tag = raw.trim();
    if (!tag) continue;
    if ([...tag].length > memoryTagChars)
      throw memoryError('每个召回词最长 ' + memoryTagChars + ' 字');
    if (!result.includes(tag)) result.push(tag);
  }
  if (result.length > memoryTagLimit)
    throw memoryError('召回词最多 ' + memoryTagLimit + ' 个');
  return result;
}

// `occurred` accepts a boolean (true = 已过去), a kind name, or a timestamp.
// A timestamp is kept as `occurredAt` in milliseconds; it only fills in the
// classification when the caller did not send `kind` explicitly.
function occurredValue(value, at) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'boolean') return { kind: value ? memoryKinds[1] : memoryKinds[0] };
  if (typeof value === 'string' && kindSet.has(value.trim())) return { kind: value.trim() };
  let moment;
  if (typeof value === 'number') moment = value < 1e12 ? value * 1000 : value;
  else if (typeof value === 'string' && /^\d+$/u.test(value.trim())) {
    const number = Number(value.trim());
    moment = number < 1e12 ? number * 1000 : number;
  } else if (typeof value === 'string') moment = Date.parse(value);
  if (!Number.isFinite(moment) || moment < 0)
    throw memoryError('发生时间须为有效日期或时间戳');
  return { kind: moment <= at ? memoryKinds[1] : memoryKinds[0], occurredAt: moment };
}

function unusedBackupFolder(folder, at) {
  const base = join(folder, 'memory-' + fileStamp(new Date(at)));
  let target = base;
  for (let index = 2; existsSync(target); index++) target = base + '-' + index;
  return target;
}

function newNodeId(graph, at) {
  const taken = new Set(graph.nodes.filter(usableNode).map(node => node.id));
  for (let attempt = 0; attempt < 100; attempt++) {
    // Same shape as the existing imx* ids: "imx" plus nine base36 characters.
    const id = 'imx' + at.toString(36) + Math.floor(Math.random() * 36).toString(36);
    if (!taken.has(id)) return id;
  }
  throw memoryError('无法生成新的记忆 ID', 500);
}

export function createMemoryManager(getWhale, { backupFolder = defaultBackupFolder, now = Date.now, report = () => {} } = {}) {
  // The freeze suggestion is a receipt, not a state change. Keep it to once
  // per node per mounted plugin instead of once per recall.
  const suggestedFreeze = new Set();
  function open() {
    const whale = getWhale?.();
    if (!whale || typeof whale.graph !== 'function' || typeof whale.graphFile !== 'function')
      throw memoryError('当前记忆库不支持手动管理', 409);
    const file = whale.graphFile();
    const graph = whale.graph();
    if (!Array.isArray(graph?.nodes)) throw memoryError('识海文件缺少节点列表', 500);
    return { file, graph, whale };
  }

  function save(file, graph, at) {
    const folder = unusedBackupFolder(backupFolder, at);
    mkdirSync(folder, { recursive: true });
    const backup = join(folder, 'mind_graph.before.json');
    copyFileSync(file, backup);
    const draft = file + '.' + randomUUID() + '.tmp';
    mkdirSync(dirname(file), { recursive: true });
    try {
      writeFileSync(draft, JSON.stringify(graph, null, 2) + '\n', { flag: 'wx' });
      renameSync(draft, file);
    } finally {
      try { unlinkSync(draft); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    return backup;
  }

  function audit(file, entry) {
    appendFileSync(join(dirname(file), 'memory-audit.log'), JSON.stringify(entry) + '\n');
  }

  // 每日结算：当天写下的事在“发生时”，跨过本地零点后统一落到“已过去”，
  // 默认层级抬到 important（已有 core/frozen 不降），随后由 recordHits/
  // demoteStale 走召回升级与衰减降级。全部节点共用一次备份/审计。
  function rolloverDay() {
    const at = now();
    const today = localDayKey(at);
    const { file, graph } = open();
    const archived = [];
    for (const node of graph.nodes.filter(usableNode)) {
      if (node.kind === memoryKinds[1]) continue;
      const born = epochMilliseconds(node.createdAt ?? node.created ?? node.updated);
      if (born === null || localDayKey(born) >= today) continue;
      const fromKind = node.kind ?? memoryKinds[0];
      if (node.kind !== memoryKinds[1]) node.kind = memoryKinds[1];
      let levelFrom = effectiveLevel(node);
      if (levelFrom === 'normal' && !effectiveFrozen(node)) {
        node.level = 'important';
        levelFrom = 'normal';
      }
      node.updated = Math.floor(at / 1000);
      archived.push({id:node.id, from:fromKind, to:memoryKinds[1],
        levelFrom, levelTo:effectiveLevel(node)});
    }
    if (!archived.length) return {ok:true, archived:[], at};
    const backup = save(file, graph, at);
    for (const change of archived)
      audit(file, {at:new Date(at).toISOString(), id:change.id, op:'day-rollover',
        from:change.from, to:change.to, levelFrom:change.levelFrom, levelTo:change.levelTo, backup});
    return {ok:true, archived, backup, at};
  }

  function list({ query = '', state = '', kind = '', level = '', frozen = '', limit, offset } = {}) {
    if (query !== null && query !== undefined && typeof query !== 'string')
      throw memoryError('搜索词无效');
    if (query && [...query].length > 240) throw memoryError('搜索词最长 240 字');
    if (state !== null && state !== undefined && state !== '' && !stateSet.has(state))
      throw memoryError('状态筛选须为：' + memoryStates.join('、'));
    if (kind !== null && kind !== undefined && kind !== '' && !kindSet.has(kind))
      throw memoryError('分类筛选须为：' + memoryKinds.join('、'));
    if (level !== null && level !== undefined && level !== '' && !levelSet.has(level))
      throw memoryError('层级筛选须为：' + memoryLevels.join('、'));
    if (frozen !== null && frozen !== undefined && frozen !== '' && typeof frozen !== 'boolean' &&
        !['true', 'false'].includes(frozen))
      throw memoryError('永冻筛选须为 true 或 false');
    const frozenFilter = frozen === true || frozen === 'true' ? true :
      frozen === false || frozen === 'false' ? false : null;
    const take = count(limit, '每页条数', 200, 1, 500);
    const skip = count(offset, '起始位置', 0, 0, Number.MAX_SAFE_INTEGER);
    rolloverDay();
    const { graph } = open();
    const at = now();
    const keyword = String(query ?? '').normalize('NFKC').toLowerCase().trim();
    const rows = graph.nodes.filter(usableNode).map(node => view(node, at));
    const total = rows.length;
    const matched = rows.filter(node => (!state || node.state === state) &&
      (!kind || node.kind === kind) &&
      (!level || node.level === level) &&
      (frozenFilter === null || node.frozen === frozenFilter) &&
      (!keyword || [node.text, ...node.tags].join('\n').normalize('NFKC').toLowerCase().includes(keyword)));
    matched.sort((a, b) => (Number(b.updated) || 0) - (Number(a.updated) || 0) || a.id.localeCompare(b.id));
    return {
      items: matched.slice(skip, skip + take), total, filtered: matched.length,
      limit: take, offset: skip, states: [...memoryStates], kinds: [...memoryKinds], levels: [...memoryLevels],
    };
  }

  function create(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw memoryError('记忆内容无效');
    const at = now();
    const text = normalizeRelativeDates(memoryText(input.text), at);
    let kind;
    if (input.kind !== undefined && input.kind !== null) {
      if (!kindSet.has(input.kind)) throw memoryError('分类须为：' + memoryKinds.join('、'));
      kind = input.kind;
    }
    const occurred = occurredValue(input.occurred, at);
    if (!kind) kind = occurred?.kind ?? memoryKinds[0];
    const tags = memoryTags(input.tags);
    const weight = memoryWeight(input.weight);
    let layer = null;
    if (input.layer !== undefined && input.layer !== null && input.layer !== '') {
      if (!layerSet.has(input.layer)) throw memoryError('来源层须为：' + memoryLayers.join('、'));
      layer = input.layer;
    }
    let level = 'normal';
    if (input.level !== undefined && input.level !== null && input.level !== '') {
      if (!levelSet.has(input.level)) throw memoryError('层级须为：' + memoryLevels.join('、'));
      level = input.level;
    }
    // 已过去的新记录默认 important；当天“发生时”先 normal，跨日后由 rolloverDay 抬到 important。
    if (kind === memoryKinds[1]) level = level === 'normal' ? 'important' : level;
    let note = '';
    if (input.note !== undefined && input.note !== null) {
      if (typeof input.note !== 'string' || [...input.note].length > memoryNoteLimit)
        throw memoryError('备注须为 ' + memoryNoteLimit + ' 字以内的文本');
      note = normalizeRelativeDates(input.note.trim(), at);
    }
    rolloverDay();
    const { file, graph, whale } = open();
    let scope = 'private';
    try { scope = whale.info?.().scope || scope; } catch { /* keep the session default */ }
    const node = {
      id: newNodeId(graph, at),
      text,
      kind,
      layer,
      tags,
      weight,
      level,
      frozen: false,
      hits: 0,
      lastHitAt: null,
      scope,
      state: '未知',
      stateAt: null,
      dayKey: localDayKey(at),
      createdAt: Math.floor(at / 1000),
      updated: Math.floor(at / 1000),
    };
    if (note) node.note = note;
    if (occurred?.occurredAt !== undefined) node.occurredAt = occurred.occurredAt;
    graph.nodes.push(node);
    const backup = save(file, graph, at);
    const fields = { text: { to: text }, kind: { to: kind }, tags: { to: tags }, weight: { to: weight } };
    if (note) fields.note = { to: note };
    if (occurred?.occurredAt !== undefined) fields.occurredAt = { to: occurred.occurredAt };
    audit(file, { at: new Date(at).toISOString(), id: node.id, op: 'create', fields, backup });
    return { ok: true, item: view(node, at), at };
  }

  function update(id, input) {
    if (typeof id !== 'string' || !id) throw memoryError('记忆 ID 无效');
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw memoryError('记忆修改内容无效');
    const { file, graph } = open();
    const node = graph.nodes.find(row => usableNode(row) && row.id === id);
    if (!node) throw memoryError('找不到这条记忆', 404);
    const changes = {};
    if (Object.hasOwn(input, 'state')) {
      if (!stateSet.has(input.state)) throw memoryError('状态须为：' + memoryStates.join('、'));
      if (effectiveState(node) !== input.state)
        changes.state = { from: effectiveState(node), to: input.state };
    }
    if (Object.hasOwn(input, 'note')) {
      if (typeof input.note !== 'string' || [...input.note].length > memoryNoteLimit)
        throw memoryError('备注须为 ' + memoryNoteLimit + ' 字以内的文本');
      const note = normalizeRelativeDates(input.note.trim(), now());
      if ((typeof node.note === 'string' ? node.note : '') !== note)
        changes.note = { from: typeof node.note === 'string' ? node.note : '', to: note };
    }
    if (Object.hasOwn(input, 'tags')) {
      const tags = memoryTags(input.tags);
      const current = Array.isArray(node.tags) ? node.tags.filter(tag => typeof tag === 'string') : [];
      if (JSON.stringify(current) !== JSON.stringify(tags))
        changes.tags = { from: current, to: tags };
    }
    if (Object.hasOwn(input, 'level')) {
      if (!levelSet.has(input.level)) throw memoryError('层级须为：' + memoryLevels.join('、'));
      if (effectiveLevel(node) !== input.level)
        changes.level = { from: effectiveLevel(node), to: input.level };
    }
    if (Object.hasOwn(input, 'frozen')) {
      if (typeof input.frozen !== 'boolean') throw memoryError('永冻须为布尔值');
      if (effectiveFrozen(node) !== input.frozen)
        changes.frozen = { from: effectiveFrozen(node), to: input.frozen };
    }
    // Unknown fields, including text and kind, are deliberately ignored.
    const ignored = Object.keys(input).filter(key => !['state', 'note', 'tags', 'level', 'frozen'].includes(key));
    const at = now();
    if (!Object.keys(changes).length)
      return { ok: true, item: view(node, at), changed: [], ignored, at };
    const stamp = new Date(at);
    if (changes.state) {
      node.state = changes.state.to;
      node.stateAt = at;
    }
    if (changes.note) {
      if (changes.note.to) node.note = changes.note.to;
      else delete node.note;
    }
    if (changes.tags) node.tags = changes.tags.to;
    if (changes.level) node.level = changes.level.to;
    if (changes.frozen) node.frozen = changes.frozen.to;
    node.updated = Math.floor(at / 1000);
    const backup = save(file, graph, at);
    audit(file, { at: stamp.toISOString(), id, op: 'update', fields: changes, backup });
    return { ok: true, item: view(node, at), changed: Object.keys(changes), ignored, at };
  }

  // Recall write-back is deliberately separate from search: the caller collects
  // the injected ids and flushes them once, so the read path never touches disk.
  // Promotions ride along in the same batch, so every flush is still exactly one
  // backup + one atomic rewrite; only the audit gets one line per decision.
  function recordHits(ids) {
    if (!Array.isArray(ids)) throw memoryError('命中 ID 须为数组');
    const wanted = [];
    for (const id of ids) {
      if (typeof id !== 'string' || !id || wanted.includes(id)) continue;
      wanted.push(id);
    }
    const at = now();
    if (!wanted.length) return { ok: true, ids: [], at, promotions: [], suggestions: [] };
    const { file, graph } = open();
    const byId = new Map(graph.nodes.filter(usableNode).map(node => [node.id, node]));
    const hit = [];
    const fields = {};
    const promotions = [];
    const suggestions = [];
    for (const id of wanted) {
      const node = byId.get(id);
      if (!node) continue;
      const previousHits = effectiveHits(node);
      const previousAt = effectiveLastHitAt(node);
      node.hits = previousHits + 1;
      node.lastHitAt = at;
      hit.push(id);
      fields[id] = { hits: { from: previousHits, to: node.hits }, lastHitAt: { from: previousAt, to: at } };
      // A frozen node still records hits, but no rule may move it.
      if (effectiveFrozen(node)) continue;
      try {
        for (let step = 0; step < 3; step++) {
          const from = effectiveLevel(node);
          if (!Object.hasOwn(promoteAt, from) || node.hits < promoteAt[from]) break;
          const to = from === 'normal' ? 'important' : 'core';
          node.level = to;
          promotions.push({ id, from, to, hits: node.hits });
        }
        if (node.hits >= freezeSuggestAt && !suggestedFreeze.has(id)) {
          suggestedFreeze.add(id);
          suggestions.push({ id, hits: node.hits, level: effectiveLevel(node) });
        }
      } catch (error) {
        // Bookkeeping must never cost the recall itself.
        report('memory.promote', error);
      }
    }
    if (!hit.length) return { ok: true, ids: [], at, promotions: [], suggestions: [] };
    const backup = save(file, graph, at);
    const stamp = new Date(at).toISOString();
    audit(file, { at: stamp, op: 'hit', ids: hit, fields, backup });
    for (const promo of promotions)
      audit(file, { at: stamp, id: promo.id, op: 'promote', from: promo.from, to: promo.to, hits: promo.hits, backup });
    // A hot node is only *suggested* for freezing; the owner still decides.
    for (const suggestion of suggestions)
      audit(file, { at: stamp, id: suggestion.id, op: 'suggest-freeze', message: '建议永冻',
        hits: suggestion.hits, level: suggestion.level, backup });
    return { ok: true, ids: hit, at, promotions, suggestions };
  }

  // Demotion/archival is a periodic sweep, not a per-turn cost. The whole batch
  // shares one backup and one atomic rewrite; a frozen node never changes level.
  function demoteStale() {
    const at = now();
    const { file, graph } = open();
    const demoted = [];
    const archived = [];
    for (const node of graph.nodes) {
      if (!usableNode(node) || node.archived === true) continue;
      if (node.kind !== memoryKinds[1] && effectiveKind(node, at) === memoryKinds[1]) {
        node.kind = memoryKinds[1];
        archived.push({ id: node.id, from: '发生时', to: '已过去', state: effectiveState(node) });
      }
      if (effectiveFrozen(node)) continue;
      const from = effectiveLevel(node);
      const touched = lastTouchedAt(node);
      if (from === 'normal' && touched !== null && at - touched >= archiveAfterDays.normal * dayMs) {
        node.archived = true;
        node.kind = memoryKinds[1];
        archived.push({ id: node.id, from: 'normal', to: 'archived',
          silentDays: Math.floor((at - touched) / dayMs) });
        continue;
      }
      if (!Object.hasOwn(demoteAfterDays, from)) continue;
      if (touched === null || at - touched < demoteAfterDays[from] * dayMs) continue;
      const to = from === 'core' ? 'important' : 'normal';
      node.level = to;
      demoted.push({ id: node.id, from, to, hits: effectiveHits(node),
        lastHitAt: effectiveLastHitAt(node), silentDays: Math.floor((at - touched) / dayMs) });
    }
    if (!demoted.length && !archived.length) return { ok: true, demoted: [], archived: [], at };
    const backup = save(file, graph, at);
    const stamp = new Date(at).toISOString();
    for (const change of demoted)
      audit(file, { at: stamp, id: change.id, op: 'demote', from: change.from, to: change.to,
        hits: change.hits, lastHitAt: change.lastHitAt, silentDays: change.silentDays, backup });
    for (const change of archived)
      audit(file, { at: stamp, id: change.id, op: 'kind-archive', from: change.from, to: change.to,
        state: change.state, backup });
    return { ok: true, demoted, archived, backup, at };
  }

  return { list, create, update, recordHits, demoteStale, rolloverDay };
}
