import React,{useEffect,useState} from 'react';
import './injections.css';

const clock=at=>new Date(at).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
const signed=n=>Number.isFinite(n)?(n>0?'+':'')+n:'—';
const number=n=>Number.isFinite(n)?n.toLocaleString('zh-CN'):'—';
function Fold({title,value}){
  if(!value)return null;
  return <details><summary>{title}</summary><pre>{typeof value==='string'?value:JSON.stringify(value,null,2)}</pre></details>;
}
function Feeling({row}){
  const {proposal:p,result:r,change}=row.evaluation??{};
  const name=p?.trigger_hit?'踩中雷点':p?.want_hit?'命中心愿':'未评分';
  return <article>
    <div className="trace-head"><h2>角色内心戏</h2><span className={'trace-tag'+(p?.trigger_hit?' negative':'')}>{p?.trigger_hit&&p.want_hit?'两项命中 · 雷点优先':name}</span></div>
    {!p?<p>{!row.valid?'模型没有返回可用的回复。':!row.answer?'本轮没有确认送达的回复，未结算评分。':'本轮没有评分反馈。普通接话可以不评分。'}</p>:<>
      {p.inner_shift?<blockquote>{p.inner_shift}</blockquote>:<p>本轮未返回角色感受。</p>}
      {p.cue_hit&&<div className="trace-cue"><b>触发点</b>　{p.cue_hit}</div>}
      <table><thead><tr><th>项目</th><th>模型建议</th><th>规则核定</th><th>结算前 → 后</th></tr></thead>
        <tbody><tr><td>感受评分</td><td>{signed(p.score)}</td><td>{signed(r?.score)}</td><td>—</td></tr>
          {['mood','energy'].map(k=><tr key={k}><td>{k==='mood'?'心情':'精力'}</td><td>{signed(p[k+'_delta'])}</td>
            <td>{signed(r?.applied?.[k])}</td><td>{change?change[k].join(' → '):'—'}</td></tr>)}</tbody></table>
      {r?.error&&<p role="alert">{r.error}</p>}
      {!r&&<p>两项均未命中，没有改变状态。</p>}
      {r?.note&&<p>{r.note}</p>}
    </>}
    <small>评分参与当日关系复盘。心情和精力单独结算，实际变化还受倍率、额度和状态上限影响。</small>
  </article>;
}
function Turn({row}){
  const {input,usage:u,hits,state}=row;
  const ctx=input.context??input;
  return <div className="trace-content" key={row.id}>
    <article>
      <div className="trace-head"><strong>{row.channel}　{clock(row.at)}</strong><small>{row.mode} · {u.model}</small></div>
      {input.message&&<div className="trace-question">{input.message}</div>}
      {row.decision&&<p>探针决策　{({wait:'等待',rest:'休息',talk:'找主人说话',plan:'安排计划'})[row.decision.action]}　{row.decision.brief}　{row.decision.style}</p>}
      {row.expression&&<><p>主动措辞　{row.expression.usage.model} · 输入 {number(row.expression.usage.input)} / 输出 {number(row.expression.usage.output)} Token</p>
        <Fold title="查看措辞模型的实际输入" value={row.expression.input}/></>}
      {row.answer&&<div className="trace-answer"><b>{state.role}</b>　{row.answer}</div>}
      {u.directImages>0&&<p>原图随本轮消息发给 {u.model} · {u.directImages} 张 · 发送前仅估算文字用量</p>}
      {ctx.speechInput&&<p>语音转写　收到 {ctx.speechInput.received} 条，未听清 {ctx.speechInput.failed} 条　{ctx.speechInput.sources?.join("、")}</p>}
      {row.delivery?.result&&<p>本轮发送　{row.delivery.result}{row.delivery.audio&&' · '+row.delivery.audio.engine+' · '+(row.delivery.audio.durationMs/1000).toFixed(1)+' 秒'}</p>}
      {ctx.delivery&&<Fold title="语音与表情使用规则" value={[ctx.delivery.voice,ctx.delivery.sticker].join('\n')}/>}
      <div className="trace-metrics">{[
        ['记忆条目',hits.length],['对话历史',ctx.recent?.length??0],
        ['输入 Token',u.reported?u.input:undefined],['输出 Token',u.reported?u.output:undefined]
      ].map(([key,n])=><div key={key}><small>{key}</small><strong>{number(n)}</strong></div>)}</div>
      <small>{u.reported?'接口实报 · 缓存 '+number(u.cached):'接口未完整报告用量'}　·　输入估算 {number(u.estimated)} / {number(u.window)}　·　{u.cuts.length?'裁剪 '+u.cuts.join('、'):'未裁剪'}</small>
      {!row.valid&&<p role="alert">模型返回无效，本轮未计入命中次数。</p>}
    </article>
    {row.mode==='对话'&&<Feeling row={row}/>}
    <article>
      <div className="trace-head"><h2>注入记忆</h2><small>按实际发送内容核对</small></div>
      {!hits.length&&<p>本轮没有带入记忆条目。</p>}
      {hits.map((h,i)=><div className="trace-memory" key={i}>
        <div className="trace-head"><span className="trace-tag">{h.reason}</span><small>{h.ref||h.id}　{h.counted?'已记命中':h.counted===false?'写回未确认':'未计次'}</small></div>
        <div className="trace-question">{h.text}</div>
        {h.match&&<small>{h.match.words?.length?'匹配词　'+h.match.words.join(' · '):''}{h.match.tag?'　标签　'+h.match.tag:''}
          {h.match.score!=null?'　相关度　'+h.match.score.toFixed(3):''}</small>}
      </div>)}
      {row.issues?.map(msg=><p key={msg} role="alert">{msg}</p>)}
    </article>
    <article><div className="trace-head"><h2>本轮上下文</h2><small>调用时 · 心情 {state.mood}　精力 {state.energy}</small></div>
      <Fold title="状态与回话规则" value={ctx.tone}/>
      <Fold title="角色人格" value={ctx.persona}/>
      <Fold title="当前日程" value={ctx.schedule??ctx.self}/>
      <Fold title="日历与待办" value={ctx.calendar}/>
      <Fold title="近期会话" value={ctx.recent}/>
      <Fold title="图片识别" value={row.visual??input.visual}/>
      <Fold title="实际发送的上下文 JSON" value={input}/>
    </article>
  </div>;
}
export function Injections({request,s,turnId,selectTurn}){
  const [data,set]=useState(),[error,fail]=useState('');
  const latest=s.injectionIds?.[0];
  useEffect(()=>{
    let active=true;
    request('/local/injections',{id:turnId}).then(result=>{
      if(active){set(result);fail('')}
    }).catch(e=>{if(active){set(null);fail(e.message)}});
    return()=>{active=false};
  },[turnId,latest,s.settings.owner]);
  return <div className="trace-panel">
    <div className="trace-head trace-intro"><small>仅本机可见 · 本档最多保留最近 50 次调用 · 从 0.2.17 开始记录</small>
      <button onClick={()=>selectTurn('')} disabled={!turnId}>{turnId?'回到最新':'跟随最新'}</button></div>
    {error?<article role="alert">{error}</article>:!data?<article>正在读取明细…</article>:!data.items.length?
      <article><h2>还没有注入记录</h2><p>下次本地对话、主人私聊、探针或日程草稿调用模型后，可在这里查看实际带入的记忆和上下文。普通闲聊可以没有评分。</p></article>:
      <div className="trace-layout">
        <section aria-label="最近调用" className="trace-list">{data.items.map(item=>
          <button key={item.id} aria-current={item.id===data.selected?.id} onClick={()=>selectTurn(item.id)}>
            <b>{item.channel}</b><small>{clock(item.at)}</small>
            <span>{item.label}</span><small>记忆 {item.count} 条{item.score!=null?'　评分 '+signed(item.score):''}</small>
          </button>)}</section>
        {data.selected&&<Turn row={data.selected}/>}
      </div>}
  </div>;
}
