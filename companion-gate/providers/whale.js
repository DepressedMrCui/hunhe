import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { associationMatches, associationMax, defaultAssociationRules, parseAssociationRules, recallCues } from './memory-association.js';
import { tokens, cleanText } from '../core/tokens.js';
import { rankMemories } from '../core/memory-rank.js';

const bundled = fileURLToPath(new URL('../data/whale/', import.meta.url));
const dayMs = 86400000;
const resultCap = 10;
const frozenResultCap = 2;
// 本机调试元数据单独携带，不参与 JSON 序列化，也不需要开启预览绕过召回开关。
export const recallInfo=Symbol('recallInfo');
function explain(fact,row,match){
  const store=row.kind==='career-month'?'monthly':row.kind==='external-diary'?'external':row.managed?'local':'graph';
  return Object.defineProperty(fact,recallInfo,{value:{store,match}});
}
const read = file => readFileSync(file, 'utf8').replace(/^\uFEFF/u, '');
const hash=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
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
export const memoryDefaults = { enabled:true, limit:6, diaryLimit:3, days:7, graphHops:2,
  associationEnabled:true, associationLimit:2, associationRules:defaultAssociationRules };

function formatFact(row, now) {
  if (row.kind==='career-month') return {id:row.id,sourceRef:row.sourceRef,
    text:'【'+row.month+' 月记】'+row.text,kind:row.kind,month:row.month};
  const sourceRef = (row.layer ?? 'L1') + '/' + row.id;
  if (!row.managed || row.state === undefined) return {id:row.id,text:row.text.slice(0,200),sourceRef};
  const label = {open:'待处理',in_progress:'进行中',done:'已完成',cancelled:'已取消',archived:'已归档'}[row.state];
  const age = row.stateAt === null ? '尚未确认' : Math.max(0,Math.floor((now - row.stateAt) / dayMs)) + ' 天前确认';
  const suffix = '（' + label + '，' + age + '）' + (row.note ? ' 备注 ' + row.note.slice(0,55) : '');
  return {id:row.id,text:row.text.slice(0,200 - suffix.length) + suffix,sourceRef};
}

function requestedMonth(query,now) {
  const text=String(query).normalize('NFKC');
  if(!/月记|月度回忆|那个月发生/.test(text))return;
  const current=new Date(now+8*3600000);
  const relative=/(上上?)个?月/.exec(text);
  if(relative)return new Date(Date.UTC(current.getUTCFullYear(),current.getUTCMonth()-relative[1].length,1)).toISOString().slice(0,7);
  const match=/(20\d\d年?|去年|今年)[-\/ ]?(1[0-2]|0?[1-9]|十一|十二|十|[一二三四五六七八九])(?:月|(?=\D|$))/.exec(text);
  if(!match)return /最新|最近一篇|翻翻月记|看看月记/.test(text)?'latest':undefined;
  const year=match[1]==='去年'?current.getUTCFullYear()-1:match[1]==='今年'?current.getUTCFullYear():match[1].slice(0,4);
  const month=Number(match[2])||['','一','二','三','四','五','六','七','八','九','十','十一','十二'].indexOf(match[2]);
  return year+'-'+String(month).padStart(2,'0');
}

export function openWhale({ roleId = '小鲸鱼', conversationKey, memoryDir, memory = memoryDefaults, localMemory, monthlyArchive } = {}) {
  const { enabled, limit:factLimit, diaryLimit, days, graphHops, associationEnabled, associationLimit, associationRules } =
    { ...memoryDefaults, ...memory };
  const rules = associationEnabled ? parseAssociationRules(associationRules) : [];
  const dataRootWhale = process.env.DSH_HOME ? join(process.env.DSH_HOME, 'whale') : '';
  const root = memoryDir ?? (dataRootWhale && existsSync(join(dataRootWhale, 'state', 'mind_graph.json')) ? dataRootWhale : bundled);
  const scope = conversationKey?.split(':')[0];
  const months=()=>!memoryDir&&localMemory&&scope==='private'&&monthlyArchive?monthlyArchive.records():[];
  const scopeId=hash([roleId,conversationKey,memoryDir?'external':'local']);
  function indexDocument(row){
    const {id,text,month,layer='L1'}=row;
    const tags=Array.isArray(row.tags)?row.tags.filter(t=>typeof t==='string'):[];
    const kind=row.kind==='career-month'?row.kind:layer==='L2'?'diary':'fact';
    return {id,scopeId,kind,layer,sourceRef:row.sourceRef??layer+'/'+id,month,text,tags,
      contentHash:hash([kind,month,text,tags])};
  }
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
    const graph = JSON.parse(read(join(root, 'state', 'mind_graph.json')));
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
      records.push(...months());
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
      const monthly=months().length;
      const count = graphCount + (local?.total ?? (managed ? localMemory.graph().length : 0))+monthly;
      return { roleId, scope, source:memoryDir ? 'external' : managed ? 'local' : 'sample', count,
        layers:{ graph:graphCount, L1:(local?.L1 ?? 0)+monthly, L2:local?.L2 ?? 0, monthly } };
    },
    // Local index snapshot only. Reconcile by (scopeId, id), re-embed on
    // contentHash changes and prune absent IDs within this same save/scope.
    indexDocuments() {
      if(!enabled)return [];
      return visibleRecords(readGraph()).map(indexDocument);
    },
    // The index only nominates IDs. Never use stale or untrusted text from it.
    resolveIndexHits(hits,now=Date.now()) {
      if(!enabled||!hits.length)return [];
      const rows=new Map(visibleRecords(readGraph()).map(r=>[r.id,r]));
      const picked=[];
      for(const hit of hits){
        const row=rows.get(hit?.id);
        if(!row||hit.scopeId!==scopeId||hit.contentHash!==indexDocument(row).contentHash)continue;
        picked.push(formatFact(row,now));
        rows.delete(hit.id);
        if(picked.length>=Math.min(factLimit,resultCap))break;
      }
      return picked;
    },
    // The manual editor reads the same JSON through this adapter; it never
    // reinforces hits or writes the SQLite memory table.
    graph() { return readGraph(); },
    graphFile() { checkBinding(); return join(root, 'state', 'mind_graph.json'); },
    search(query, now = Date.now(), limit = factLimit, preview = false) {
      if (!preview && !enabled) return [];
      const graph = readGraph();
      const { scores, stats } = rankMemories(query,visibleRecords(graph),graph.edges,graphHops,now);
      const room = Math.min(limit, factLimit, resultCap);
      const picked = [];
      let frozen = 0;
      for (const [id] of [...scores].sort((a,b) => b[1]-a[1] || a[0].localeCompare(b[0]))) {
        if (picked.length >= room) break;
        if (stats.get(id).record.frozen === true) {
          if (frozen >= frozenResultCap) continue;
          frozen++;
        }
        picked.push(id);
      }
      return picked.map(id => {
        const {record,words,tag,rare}=stats.get(id);
        const fact=formatFact(record,now);
        const match={words,tag,rare,score:Number(scores.get(id).toFixed(3))};
        if(preview)fact.match=match;
        return explain(fact,record,match);
      });
    },
    recall(queries, now = Date.now(), preview = false) {
      queries=queries.map(cleanText);
      const empty = {facts:[], association:[], cues:[], ...(preview?{keywords:[...tokens(queries.join(' '))]}:{})};
      if (!enabled && !preview) return {...empty, status:'disabled'};
      const found = new Map();
      for (const query of queries) for (const hit of adapter.search(query, now, factLimit, preview)) found.set(hit.id,hit);
      const facts = [...found.values()].slice(0,Math.min(factLimit,resultCap));
      if (facts.length) return {...empty, facts, status:'direct'};
      if (!associationEnabled) return {...empty, status:'disabled'};
      const cues = recallCues(queries, rules);
      if (!cues.length) return {...empty, status:'no-cues'};
      const limit = Math.max(1,Math.min(associationMax,associationLimit));
      const association = associationMatches(visibleRecords(readGraph(), true),cues,limit).map(({record,level,matchedCues}) =>
        explain({...formatFact(record,now),level,matchedCues},record,{words:matchedCues}));
      return {...empty, association, cues, status:association.length ? 'associated' : 'no-match'};
    },
    // 试查与聊天走同一入口。只有明确询问近期生活才追加日记。
    forChat(query, now = Date.now(), preview = false, clues) {
      let recall = adapter.recall([query],now,preview);
      const month=requestedMonth(query,now);
      if(month&&(preview||enabled)){
        const row=month==='latest'?months().sort((a,b)=>b.month.localeCompare(a.month))[0]:months().find(x=>x.month===month);
        recall.facts=recall.facts.filter(x=>x.kind!=='career-month');
        recall.association=recall.association.filter(x=>x.kind!=='career-month');
        if(row){
          recall.facts=[explain(formatFact(row,now),row),...recall.facts].slice(0,Math.min(factLimit,resultCap));
          recall.association=[];
        }
        recall.status=recall.facts.length?'direct':recall.association.length?'associated':'no-match';
      }
      const wantsDiary = /(?:近期|这几天|最近|这两天|昨天|今天).{0,8}(?:日记|发生了什么|发生过什么|有什么事|过得怎么样|做了什么|干了什么|忙什么)|(?:看看|读读|翻翻|说说).{0,4}日记/u.test(cleanText(query));
      if(enabled&&scope==='private'&&clues&&!month&&!wantsDiary){
        // 当前句优先。追问缺少检索线索时，再从同一窗口最近的来信中找一个话题。
        if(!recall.facts.length&&!recall.association.length&&
          /然后|后来|接着|上次|刚才|之前|刚刚|还记得|还有呢|接下来|继续|[这那哪][个件天次里些]|[它他她]|怎么了|为什么|呢[？?。！!]*$/u.test(query.trim())){
          for(const clue of clues.slice(0,3)){
            const prior=adapter.recall([clue],now,preview);
            if(prior.facts.length){
              recall={...prior,facts:prior.facts.slice(0,2),followUp:true};
              break;
            }
          }
        }
        // 只补本机已写入的私有事实，不主动展开外部库、日记、月记或旧约定。
        const hits=[...recall.facts,...recall.association];
        const room=Math.min(2,Math.min(resultCap,factLimit)-hits.length);
        if(room>0&&!memoryDir&&localMemory){
          const used=new Set(hits.map(x=>x.id));
          const nodes=readGraph().nodes.filter(row=>{
            const age=now-timestamp(row?.createdAt);
            return age>=0&&age<dayMs&&visible(row)&&row.scope!=='public'&&
              typeof row.id==='string'&&!used.has(row.id)&&typeof row.text==='string'&&
              !row.archived&&!row.frozen&&row.active!==false&&!row.supersededBy&&!row.已被取代&&
              (!row.layer||row.layer==='L1')&&row.kind==='发生时'&&
              !['已取消','已过期','已完成','archived','cancelled','done'].includes(row.state)&&
              !/^约定 \d{4}-\d\d-\d\d /u.test(row.text);
          });
          recall.recentFacts=nodes.reverse().sort((a,b)=>timestamp(b.createdAt)-timestamp(a.createdAt))
            .slice(0,room).map(row=>explain(formatFact(row,now),row));
        }
      }
      return {...recall, diary:wantsDiary ? adapter.recent(now,undefined,preview) : []};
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
        .map(({row,at}) => ({at,text:row.内容.slice(0, 200),sourceRef:'L2/' + (row.id ?? row.时间),id:row.id ?? null}));
      // Recent probe context must include saved local L2 diaries as well; they
      // are written by companion_update, not the bundled JSONL feed.
      if (!memoryDir && localMemory) {
        const saved = typeof localMemory.memoryStats === 'function'
          ? localMemory.memoryStats().recentL2
          : localMemory.memory({layer:'L2'});
        base.push(...saved.filter(row => row.createdAt <= now && row.createdAt >= now - days * dayMs)
          .map(row => ({at:row.createdAt,text:row.text.slice(0,200),sourceRef:row.sourceRef,id:row.id ?? null,managed:true})));
      }
      return base.sort((a,b) => b.at-a.at).slice(0,Math.min(limit,diaryLimit))
        .map(row=>explain({text:row.text,sourceRef:row.sourceRef,id:row.id},row.managed?row:{kind:'external-diary'}));
    },
  };
  return adapter;
}
