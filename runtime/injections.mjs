import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {dir,read} from './bootstrap.mjs';
import {atomicWriteJson} from '../companion-gate/host/ag-paths.js';
import {recallInfo} from '../companion-gate/providers/whale.js';

// 与模型使用相同的顺序。预算模块只能从各记忆列表末尾裁剪。
export function memoryContext(result,diaries){
  const groups={memories:[],recentFacts:[],diary:[]};
  function append(key,items,reason){
    for(const item of items??[]){
      if(/^约定 \d{4}-\d\d-\d\d /u.test(item.text))continue;
      const {store,match}=item[recallInfo]??{};
      groups[key].push({id:item.id,ref:item.sourceRef,text:item.text,store,match,
        reason:store==='monthly'?'月记':reason});
    }
  }
  append('memories',result.facts,result.followUp?'上文追问':'直接匹配');
  append('memories',result.association,'联想匹配');
  append('recentFacts',result.recentFacts,'近期补充');
  append('diary',diaries,'近期日记');
  return groups;
}

function included(groups,input){
  const ctx=input.context??input;
  const entries=[];
  for(const [key,list] of Object.entries(groups)){
    for(const [i,entry] of list.entries()){
      if(ctx[key]?.[i]===entry.text)entries.push(entry);
    }
  }
  return entries;
}

function register(rt,entries,report){
  const issues=[];
  for(const store of ['graph','local']){
    const ids=[...new Set(entries.filter(x=>x.store===store&&x.id).map(x=>x.id))];
    if(!ids.length||rt.modules.whale.external)continue;
    try{
      const done=store==='graph'?rt.memoryManager.recordHits(ids).ids:rt.writes.recordMemoryHits(ids).hits;
      for(const entry of entries)if(entry.store===store)entry.counted=done.includes(entry.id);
      if(done.length!==ids.length)issues.push('部分记忆已变更，未能更新次数');
    }catch{
      issues.push(store==='graph'?'识海命中写回失败':'本地记忆命中写回失败');
    }
  }
  if(issues.length)report(issues.join('，'));
  return issues;
}

// 结构化的角色感受，拒绝复制整份模型响应、推理字段或意外嵌套对象。
export function toneFields(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return;
  const line=(x,n)=>typeof x==='string'?x.trim().slice(0,n):'';
  return {want_hit:value.want_hit===true,trigger_hit:value.trigger_hit===true,
    cue_hit:line(value.cue_hit,180),inner_shift:line(value.inner_shift,120),
    ...Object.fromEntries(['score','mood_delta','energy_delta'].map(k=>[k,Number.isFinite(value[k])?value[k]:0]))};
}

export function injectionLog(rt,owner,report){
  const file=join(dir,'injections.json');
  const scope=()=>createHash('sha256').update(JSON.stringify([rt.config.roleId,rt.config.conversationKey,owner()])).digest('hex');
  let rows=[];
  try{const data=read(file,[]);if(Array.isArray(data))rows=data.slice(0,50)}catch{report('无法读取本地注入记录')}
  function view({id}={}){
    const key=scope();
    const visible=rows.filter(r=>r.scope===key);
    const selected=id?visible.find(r=>r.id===id):visible[0];
    if(id&&!selected)throw Error('这轮记录已过期或已切换账号');
    return {items:visible.map(({id,channel,at,label,hits,evaluation})=>({
      id,channel,at,label,count:hits.length,score:evaluation?.result?.score
    })),selected};
  }
  function begin(channel,ask,groups,state,id=randomUUID()){
    const key=scope();
    let entry,closed=false;
    function collect(body,usage,valid){
      if(entry||closed)return;
      try{
        const input=JSON.parse(body);
        const hits=included(groups,input);
        entry={id,scope:key,channel,at:usage.at,usage:{...usage},state,input,hits,valid,
          label:(input.message||input.hint||input.self?.activity||channel).slice(0,100)};
        if(valid)entry.issues=register(rt,hits,report);
      }catch{report('无法记录本次注入，已继续对话')}
    }
    return {
      ask:(kind,system,user,signal,parts)=>ask(kind,system,user,signal,parts,undefined,collect),
      finish(extra={}){
        if(!entry||closed)return;
        closed=true;
        rows=[{...entry,...extra},...rows].slice(0,50);
        try{atomicWriteJson(file,rows)}catch{report('注入明细仅暂存在本次运行中')}
      }
    };
  }
  return {begin,view,ids(){const key=scope();return rows.filter(r=>r.scope===key).map(r=>r.id)}};
}
