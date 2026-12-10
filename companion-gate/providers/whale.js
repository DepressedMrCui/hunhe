import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { associationMatches, associationMax, defaultAssociationRules, parseAssociationRules, recallCues } from './memory-association.js';
import { tokens, stopWords } from '../core/tokens.js';

const bundled = fileURLToPath(new URL('../data/whale/', import.meta.url));
const levels = { core: [10, 3650], important: [3, 30], normal: [1, 7] };
const dayMs = 86400000;
const freshMs = 3 * dayMs;
// Recall still caps one search at five facts, with at most two frozen facts,
// so a broad frozen tier cannot flood the injected block.
const resultCap = 5;
const frozenResultCap = 2;
// A single character is enough evidence for frozen and fresh nodes, so the
// most common function characters must not count. Characters of the stop
// words above are excluded as well.
const stopChars = new Set([...[...stopWords].join(''),
  ...'的了着过是在有和与或而且但就都也还把被让给对从到向于这那你我他她它们个上下中里外前后时年月日点分秒一二三四五六七八九十没有很更最太再又才只如果因为所以么什怎']);
const han = /^\p{Script=Han}$/u;

function chars(value) {
  const result = new Set();
  for (const char of String(value).normalize('NFKC')) if (han.test(char) && !stopChars.has(char)) result.add(char);
  return result;
}

// Each node is judged against the threshold of its own tier. Frozen wins over
// freshness: a frozen node never decays into a looser recent-node rule.
function tierOf(record, now) {
  if (record.frozen === true) return 'frozen';
  const born = timestamp(record.created ?? record.createdAt);
  if (Number.isFinite(born) && now >= born && now - born <= freshMs) return 'fresh';
  return Object.hasOwn(levels, record.level) ? record.level : 'normal';
}

// `extra` is a query character matched outside every matched word. Without it
// "one character + one word" would collapse into "one word", which is exactly
// the core tier. `tag` is an explicit whole-tag match and always qualifies.
function qualifies(tier, hits, charHit, extra, tag) {
  if (tag) return true;
  if (tier === 'frozen' || tier === 'fresh') return charHit || hits >= 1;
  if (tier === 'core') return hits >= 1;
  if (tier === 'important') return hits >= 2 || (hits >= 1 && extra);
  return hits >= 2;
}

const read = file => readFileSync(file, 'utf8').replace(/^\uFEFF/u, '');
function timestamp(value) {
  if (typeof value === 'number') return value < 1e12 ? value * 1000 : value;
  if (typeof value !== 'string') return NaN;
  const local = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d)(:\d\d)?$/.exec(value);
  return Date.parse(local ? local[1] + 'T' + local[2] + (local[3] ?? '') + '+08:00' : value);
}

// L0 and L3 belong to the host. This adapter opens only L1 and L2, stays
// read-only during search, and never follows graph edges across the selected
// scope. Callers batch-record returned hit ids through memory-graph after the
// search returns, so the recall path itself never pays for a disk write.
export const memoryDefaults = { enabled:true, limit:3, diaryLimit:3, days:7, graphHops:2,
  associationEnabled:true, associationLimit:2, associationRules:defaultAssociationRules };

function formatFact(row, now) {
  const sourceRef = (row.layer ?? 'L1') + '/' + row.id;
  if (!row.managed || row.state === undefined) return {id:row.id,text:row.text.slice(0,200),sourceRef};
  const label = {open:'待处理',in_progress:'进行中',done:'已完成',cancelled:'已取消',archived:'已归档'}[row.state];
  const age = row.stateAt === null ? '尚未确认' : Math.max(0,Math.floor((now - row.stateAt) / dayMs)) + ' 天前确认';
  const suffix = '（' + label + '，' + age + '）' + (row.note ? ' 备注 ' + row.note.slice(0,55) : '');
  return {id:row.id,text:row.text.slice(0,200 - suffix.length) + suffix,sourceRef};
}

export function openWhale({ roleId = '小鲸鱼', conversationKey, memoryDir, memory = memoryDefaults, localMemory } = {}) {
  const { enabled, limit:factLimit, diaryLimit, days, graphHops, associationEnabled, associationLimit, associationRules } =
    { ...memoryDefaults, ...memory };
  const rules = associationEnabled ? parseAssociationRules(associationRules) : [];
  const root = memoryDir ?? bundled;
  const scope = conversationKey?.split(':')[0];
  function checkBinding() {
    if (!memoryDir) return;
    const binding = JSON.parse(read(join(root, 'binding.json')));
    if (binding.roleId !== roleId || binding.conversationKey !== conversationKey)
      throw new Error('小鲸鱼目录和会话绑定不匹配');
  }
  function visible(row) {
    if (!row || typeof row !== 'object') return false;
    if (!['private', 'group'].includes(scope) || row.roleId && row.roleId !== roleId) return false;
    if (row.conversationKey && row.conversationKey !== conversationKey) return false;
    return row.scope === conversationKey || row.scope === scope || row.scope === 'public' ||
      (memoryDir && row.scope == null); // physically bound private or group store
  }
  function readGraph() {
    checkBinding();
    const file = join(root, 'state', 'mind_graph.json');
    let graph;
    try {
      graph = JSON.parse(read(file));
    } catch (error) {
      // 自带示例库（没配外部记忆库）第一次运行时没有这个文件；空识海是合法状态，
      // 不该让面板报「无法读取该记忆库」。外部记忆库缺文件仍然照常报错。
      if (!memoryDir && error.code === 'ENOENT') return { nodes: [], edges: [] };
      throw error;
    }
    if (!Array.isArray(graph?.nodes) || graph.edges != null && !Array.isArray(graph.edges)) throw new Error('识海文件缺少节点或关系格式无效');
    return graph;
  }
  function visibleRecords(graph, includeArchived = false) {
    const records = graph.nodes.filter(n => n && visible(n) && !n.supersededBy && !n.已被取代 &&
      n.active !== false && (includeArchived || n.archived !== true) &&
      typeof n.id === 'string' && typeof n.text === 'string');
    if (!memoryDir && localMemory) {
      const local = typeof localMemory.memoryAll === 'function' ? localMemory.memoryAll() : localMemory.graph();
      records.push(...local.map(row => ({...row,created:row.createdAt,managed:true})));
    }
    return records;
  }
  const adapter = {
    external:!!memoryDir,
    info() {
      const graph = readGraph();
      const managed = !memoryDir && !!localMemory;
      const local = managed && typeof localMemory.memoryStats === 'function' ? localMemory.memoryStats() : null;
      const graphCount = graph.nodes.filter(visible).length;
      const count = graphCount + (local?.total ?? (managed ? localMemory.graph().length : 0));
      return { roleId, scope, source:memoryDir ? 'external' : managed ? 'local' : 'sample', count,
        layers:{ graph:graphCount, L1:local?.L1 ?? 0, L2:local?.L2 ?? 0 } };
    },
    // The manual editor reads the same JSON through this adapter; it never
    // reinforces hits or writes the SQLite memory table.
    graph() { return readGraph(); },
    graphFile() { checkBinding(); return join(root, 'state', 'mind_graph.json'); },
    search(query, now = Date.now(), limit = factLimit, preview = false) {
      if (!preview && !enabled) return [];
      const text = String(query);
      const keys = tokens(text);
      const queryChars = chars(text);
      if (!keys.size && !queryChars.size) return [];
      const graph = readGraph();
      const records = visibleRecords(graph);
      const index = new Map();
      const frequencies = new Map();
      for (const record of records) {
        const tags = (Array.isArray(record.tags) ? record.tags : []).filter(t => typeof t === 'string' && t.length >= 2);
        const words = tokens([record.text, ...tags].join(' '));
        index.set(record.id, { record, tags, words, nodeChars:chars([record.text, ...tags].join(' ')) });
        for (const word of words) frequencies.set(word, (frequencies.get(word) ?? 0) + 1);
      }
      const stats = new Map();
      for (const [id, { record, tags, words, nodeChars }] of index) {
        let score = 0, hits = 0;
        const matchedChars = new Set();
        for (const key of keys) if (words.has(key)) {
          hits++;
          score += frequencies.get(key) <= 2 ? 2.5 : 1;
          for (const char of key) if (han.test(char) && !stopChars.has(char)) matchedChars.add(char);
        }
        const tag = tags.some(t => text.includes(t));
        let charHit = false, extra = false;
        for (const char of queryChars) {
          if (!nodeChars.has(char)) continue;
          charHit = true;
          if (!matchedChars.has(char)) { extra = true; break; }
        }
        const tier = tierOf(record, now);
        const [base, half] = levels[record.level] ?? levels.normal;
        const age = Math.max(0, now - (timestamp(record.updated ?? record.created) || now)) / dayMs;
        const weight = (Number(record.weight) || base) * (record.source === 'owner' ? 1.8 : 1) * 2 ** (-age / half);
        stats.set(id, { tier, hits, tag,
          score:(score + (tag ? 4 : 0)) * (0.5 + Math.min(weight, 12) / 24),
          eligible:qualifies(tier, hits, charHit, extra, tag) });
      }
      const scores = new Map();
      for (const [id, stat] of stats) if (stat.eligible) scores.set(id, stat.score);
      // A strict tier may empty the whole result. Retry once with a single
      // word, only for the two levels this fallback is meant to relax.
      if (!scores.size) for (const [id, stat] of stats)
        if ((stat.tier === 'core' || stat.tier === 'important') && stat.hits >= 1) scores.set(id, stat.score);
      let frontier = new Map(scores);
      for (let hop = 0; hop < graphHops && frontier.size; hop++) {
        const next = new Map();
        for (const edge of graph.edges ?? []) {
          if (!Array.isArray(edge)) continue;
          const [a, b, weight] = edge;
          if (!index.has(a) || !index.has(b) || !Number.isFinite(weight)) continue;
          for (const [from, to] of [[a, b], [b, a]]) {
            const value = (frontier.get(from) ?? 0) * 0.6 * Math.min(1, weight);
            if (value >= 1 && value > (scores.get(to) ?? 0)) {
              scores.set(to, value); next.set(to, value);
            }
          }
        }
        frontier = next;
      }
      const room = Math.min(limit, factLimit, resultCap);
      const picked = [];
      let frozen = 0;
      for (const [id] of [...scores].sort((a,b) => b[1]-a[1] || a[0].localeCompare(b[0]))) {
        if (picked.length >= room) break;
        if (stats.get(id)?.tier === 'frozen') {
          if (frozen >= frozenResultCap) continue;
          frozen++;
        }
        picked.push(id);
      }
      return picked.map(id => formatFact(index.get(id).record, now));
    },
    recall(queries, now = Date.now(), preview = false) {
      const empty = {facts:[], association:[], cues:[]};
      if (!enabled && !preview) return {...empty, status:'disabled'};
      const found = new Map();
      for (const query of queries) for (const hit of adapter.search(query, now, factLimit, preview)) found.set(hit.id,hit);
      const facts = [...found.values()].slice(0,factLimit);
      if (facts.length) return {...empty, facts, status:'direct'};
      if (!associationEnabled) return {...empty, status:'disabled'};
      const cues = recallCues(queries, rules);
      if (!cues.length) return {...empty, status:'no-cues'};
      const limit = Math.max(1,Math.min(associationMax,associationLimit));
      const association = associationMatches(visibleRecords(readGraph(), true),cues,limit).map(({record,level,matchedCues}) =>
        ({...formatFact(record,now),level,matchedCues}));
      return {...empty, association, cues, status:association.length ? 'associated' : 'no-match'};
    },
    recent(now = Date.now(), limit = diaryLimit, preview = false, explicit = false) {
      if (!preview && !enabled) return [];
      checkBinding();
      if (!/^[\p{L}\p{N}_-]{1,64}$/u.test(roleId)) throw new Error('角色 ID 无效');
      const file = join(root, 'data', '日记', (memoryDir ? roleId : '小鲸鱼') + '.jsonl');
      let lines;
      try { lines = read(file); } catch (error) { if (error.code !== 'ENOENT') throw error; lines = ''; }
      const rows = lines.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line));
      const base = rows.filter(visible).map(row => ({ row, at: !memoryDir && Number.isInteger(row.sampleDaysAgo)
        ? now - row.sampleDaysAgo * dayMs : timestamp(row.时间) }))
        .filter(({ row, at }) => at <= now && at >= now - days * dayMs && typeof row.内容 === 'string')
        .map(({row,at}) => ({at,text:row.内容.slice(0, 200),sourceRef:'L2/' + (row.id ?? row.时间)}));
      // Recent probe context must include saved local L2 diaries as well; they
      // are written by companion_update, not the bundled JSONL feed.
      if (!memoryDir && localMemory) {
        const saved = typeof localMemory.memoryStats === 'function'
          ? localMemory.memoryStats().recentL2
          : localMemory.memory({layer:'L2'});
        base.push(...saved.filter(row => row.createdAt <= now && row.createdAt >= now - days * dayMs)
          .map(row => ({at:row.createdAt,text:row.text.slice(0,200),sourceRef:row.sourceRef})));
      }
      return base.sort((a,b) => b.at-a.at).slice(0,Math.min(limit,diaryLimit))
        .map(({text,sourceRef}) => ({text,sourceRef}));
    },
  };
  return adapter;
}
