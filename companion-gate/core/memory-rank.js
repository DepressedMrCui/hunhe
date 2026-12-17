import {canonical,cleanText,terms,tokens} from './tokens.js';

const dayMs=86400000;
const prior={normal:[1,7],important:[3,30],core:[10,3650]};
const aliasFactor=0.65;
const k1=1.2,b=0.55;

function document(record){
  const tags=(Array.isArray(record.tags)?record.tags:[])
    .filter(t=>typeof t==='string').map(t=>cleanText(t).trim()).filter(t=>tokens(t).size);
  const words=terms([record.text,...tags].join(' '));
  const freq=new Map();
  for(const word of words)freq.set(word,1+(freq.get(word)||0));
  return {record,tags,freq,size:words.length};
}

function ageBoost(record,now){
  const [base,half]=Object.hasOwn(prior,record.level)?prior[record.level]:prior.normal;
  let at=record.updated??record.created??record.createdAt;
  if(typeof at==='string')at=Date.parse(at);
  if(at<1e12)at*=1000;
  const days=Math.max(0,now-(at||now))/dayMs;
  const weight=(Number(record.weight)||base)*(record.source==='owner'?1.8:1);
  return 1+Math.min(Math.max(0,weight),12)/60*2**(-days/half);
}

// BM25 在当前可见的 L1/L2 集合上计数，词频按文档去重后计算 IDF。
// 必须先有关键词证据，关系边、永冻和新鲜度都不能独立解锁记忆。
export function rankMemories(query,records,edges,graphHops,now){
  const text=cleanText(query);
  const keys=tokens(text);
  const concepts=new Set([...keys].map(canonical));
  const df=new Map();
  const docs=new Map();
  if(!keys.size)return {scores:new Map(),keys:[],stats:new Map(),df};
  for(const row of records)docs.set(row.id,document(row));
  let length=0;
  for(const doc of docs.values()){
    length+=doc.size;
    for(const c of new Set([...doc.freq.keys()].map(canonical)))df.set(c,(df.get(c)||0)+1);
  }
  const N=docs.size,avg=length/N||1;
  const scores=new Map(),stats=new Map();
  for(const [id,{record,tags,freq,size}] of docs){
    const matches=new Map();
    for(const [word,tf] of freq){
      const c=canonical(word);
      if(!concepts.has(c))continue;
      const exact=keys.has(word);
      const prev=matches.get(c);
      if(!prev||Number(exact)>Number(prev.exact)||exact===prev.exact&&tf>prev.tf)
        matches.set(c,{word,exact,tf});
    }
    const tag=tags.find(t=>/^[a-z0-9_]+$/.test(t)?keys.has(t):text.includes(t));
    let score=0,rare=false;
    const words=[];
    for(const [c,{word,exact,tf}] of matches){
      const count=df.get(c);
      const idf=Math.log1p((N-count+0.5)/(count+0.5));
      const tfNorm=tf*(k1+1)/(tf+k1*(1-b+b*size/avg));
      score+=(exact?1:aliasFactor)*idf*tfNorm;
      if(count<=Math.max(2,N*0.10))rare=true;
      words.push(exact?word:[...keys].find(k=>canonical(k)===c)+'→'+word);
    }
    // 小库允许单条明确命中。普通高频词即使多次出现，也只计一个概念。
    if(!tag&&!rare&&(matches.size<2||score<0.65))continue;
    if(tag)score+=2;
    const final=score*ageBoost(record,now);
    stats.set(id,{record,words,tag,rare});
    scores.set(id,final);
  }
  // 只在已过线的候选之间传播，限制总加成，避免图扩散引入无关邻居。
  const base=new Map(scores);
  for(let hop=0;hop<graphHops;hop++){
    const next=new Map(base);
    for(const edge of edges??[]){
      if(!Array.isArray(edge))continue;
      const [a,b,w]=edge;
      if(a===b||!base.has(a)||!base.has(b)||!Number.isFinite(w)||w<=0)continue;
      for(const [from,to] of [[a,b],[b,a]]){
        const bonus=Math.min(base.get(to)*0.12,scores.get(from)*0.08*Math.min(1,w));
        next.set(to,Math.max(next.get(to),base.get(to)+bonus));
      }
    }
    for(const [id,value] of next)scores.set(id,value);
  }
  return {scores,keys:[...keys],stats,df};
}
