import {existsSync,readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tokens} from '../companion-gate/core/tokens.js';

const validMonth=/^20\d\d-(?:0[1-9]|1[0-2])$/;
const chars=s=>Array.from(s);
function fallback(diary){
  const text=diary.trim();
  if(chars(text).length<=160)return text;
  const prefix=chars(text).slice(0,159).join('');
  const end=Math.max(...['。','！','？'].map(c=>prefix.lastIndexOf(c)));
  return end>=70?prefix.slice(0,end+1):prefix+'…';
}

// Old drafts have only diary + evidence. Empty months carry the previous diary
// forward for settlement, but have no new evidence to turn into a memory.
export function monthlyHighlight(value,month,records){
  const m=value.memory;
  const fresh=records.filter(r=>r.date?.startsWith(month+'-'));
  if(m===null)return null;
  if(m===undefined){
    const ids=new Set((value.evidence??[]).map(r=>r.id));
    const evidenceIds=fresh.filter(r=>ids.has(r.id)).slice(0,4).map(r=>r.id);
    return evidenceIds.length?{summary:fallback(value.diary),tags:[],evidenceIds}:null;
  }
  if(typeof m?.summary!=='string'||!m.summary.trim()||chars(m.summary.trim()).length>160)
    throw Error('月记重点需要 1–160 字');
  const {tags=[],evidenceIds}=m;
  if(!Array.isArray(tags)||tags.length>6||tags.some(t=>typeof t!=='string'||chars(t.trim()).length>20||!tokens(t.trim()).size))
    throw Error('月记召回词最多 6 个，每个不超过 20 字，需有有效实词');
  if(!Array.isArray(evidenceIds)||!evidenceIds.length||evidenceIds.length>4||
    new Set(evidenceIds).size!==evidenceIds.length||!evidenceIds.every(id=>fresh.some(r=>r.id===id)))
    throw Error('月记重点须引用 1–4 条不重复的本月记录');
  return {summary:m.summary.trim(),tags:[...new Set(tags.map(t=>t.trim()))],evidenceIds};
}

export function journalRecord(journal){
  const {month,at}=journal;
  if(!validMonth.test(month)||!Number.isFinite(at)||typeof journal.diary!=='string')return null;
  const memory=journal.memory===undefined?monthlyHighlight(journal,month,journal.evidence??[]):journal.memory;
  if(!memory?.summary)return null;
  return {id:'career-month-'+month,kind:'career-month',month,sourceRef:'月记/'+month,
    text:memory.summary,tags:memory.tags,createdAt:at,layer:'L1',level:'core',frozen:true};
}

// The approved journal is the single durable copy. Materialize its small read-only
// projection once per process, then update by month on approval.
export function openMonthlyArchive(dir){
  const folder=join(dir,'trajectory');
  const rows=new Map();
  let loaded=false;
  function approved(journal){
    const row=journalRecord(journal);
    if(row)rows.set(row.month,row);
  }
  function records(){
    if(!loaded){
      if(existsSync(folder))for(const name of readdirSync(folder)){
        if(!/^\d{4}-\d\d\.journal\.json$/.test(name))continue;
        try{
          const journal=JSON.parse(readFileSync(join(folder,name),'utf8'));
          if(journal.month===name.slice(0,7))approved(journal);
        }catch{console.warn('无法载入月记重点 '+name)}
      }
      loaded=true;
    }
    return [...rows.values()];
  }
  return {records,approved};
}
