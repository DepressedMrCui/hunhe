import React,{useState,useEffect} from 'react';
import {storyTags} from '../companion-gate/features/schedule-mood.js';

export function Rates({s,run}){
  const [rates,set]=useState(s.rates.map(t=>({...t,dayTypes:t.dayTypes.join('、')})));
  const [curve,show]=useState([]),[hour,select]=useState(Number(s.time.slice(0,2))),[error,note]=useState('');
  const change=(i,k,v)=>set(rates.map((r,j)=>i===j?{...r,[k]:v}:r));
  async function refresh(){
    try{
      const res=await fetch('/local/curve',{method:'POST',headers:{'X-Companion-UI':'1'}});
      const data=await res.json();if(!res.ok)throw Error(data.error);show(data);note('');
    }catch(e){note(e.message)}
  }
  useEffect(()=>{refresh()},[]);
  const point=curve[hour];
  const points=k=>curve.map((p,i)=>(12+i*30)+','+(210-p[k]*2)).join(' ');
  return <><article><h2>今日曲线 · {s.date}</h2>
    <p>按当前参数逐小时重算，包含压力、反馈与校正。未来时段只计已知影响，历史实测请看「状态历史」。</p>
    <svg viewBox="0 0 730 245" style={{width:'100%'}} aria-label="心情和精力小时曲线">
      {[0,25,50,75,100].map(p=><line key={p} x1="12" x2="705" y1={210-2*p} y2={210-2*p} stroke="#e6edf2"/>)}
      {['mood','energy'].map((k,i)=><polyline key={k} points={points(k)} stroke={['#128473','#4875d3'][i]} fill="none" strokeWidth="3"/>)}
      <line x1={hour*30+12} x2={hour*30+12} y1="6" y2="212" stroke="#7c93a9" strokeDasharray="4 3"/>
      {curve.map((p,i)=><g key={i}>{i%2===0&&<text x={i*30+4} y="234" fill="#6c8194">{p.time.slice(0,2)}</text>}<rect x={i*30} width="30" height="220" fill="transparent" onMouseEnter={()=>select(i)} onClick={()=>select(i)}/></g>)}
    </svg>
    {point&&<div className="row"><b>{point.time}　{point.activity}</b><strong style={{color:'#128473'}}>心情 {point.mood}</strong><strong style={{color:'#4875d3'}}>精力 {point.energy}</strong><small>仅日程　{point.baseMood} / {point.baseEnergy}</small></div>}
    {error&&<p role="alert">{error}</p>}</article>
    <article><h2>日型每小时变化</h2><p>范围 −5 到 +5 点，每天从零点起累计，18 点起进入恢复阶段。负数表示下降。先按下方名称匹配，未列出的名称使用日程中指定的负荷，均未指定时不计该项。</p>
      {rates.map((r,i)=><div key={r.id} className="fields rate"><label>{['高压','普通','休息'][i]} · 日型名称<input value={r.dayTypes} onChange={e=>change(i,'dayTypes',e.target.value)}/></label>
      {['mood','energy'].map(k=><label key={k}>{k==='mood'?'心情':'精力'}<input type="number" step="0.1" min="-5" max="5" value={r[k]} onChange={e=>change(i,k,Number(e.target.value))}/></label>)}</div>)}
      <button className="primary" onClick={async()=>{if(await run('rates',{rates:rates.map(r=>({...r,dayTypes:r.dayTypes.split(/[、,，]/).map(x=>x.trim()).filter(Boolean)}))},'日型参数已保存'))refresh()}}>保存并重算</button></article></>
}

export function StoryEditor({rows,change,calendar=[]}){
  const tagList=React.useId();
  return rows.map((day,i)=>{
    const set=stories=>change(rows.map((d,j)=>i===j?{...d,stories}:d));
    const stories=Array.isArray(day.stories)?day.stories:[];
    const choices=calendar.find(d=>d.date===day.date)?.tasks.filter(t=>t.status==='open')??[];
    return <section key={i}><b>{day.date}</b>{stories.map((s,n)=>{
      const patch=fields=>set(stories.map((x,k)=>k===n?{...x,...fields}:x));
      return <div className="story" key={n}><div className="row">
        <input aria-label="发生时间" type="time" value={s.time||''} onChange={e=>patch({time:e.target.value})}/>
        {(choices.length>0||s.taskId)&&<select aria-label="关联待办" value={s.taskId||''} onChange={e=>patch({taskId:e.target.value||undefined,taskTime:undefined})}>
          <option value="">独立故事</option>
          {s.taskId&&!choices.some(t=>t.id===s.taskId)&&<option value={s.taskId}>原关联已失效或结束</option>}
          {choices.map(t=><option key={t.id} value={t.id}>{t.time||'当日'} · {t.title}</option>)}
        </select>}
        <select aria-label="kind" value={s.kind||''} onChange={e=>patch({kind:e.target.value})}>
          <option value="">请选择</option>{['好的','坏的','中性'].map(v=><option key={v}>{v}</option>)}</select>
        <input aria-label="故事标签" placeholder="自定义故事标签" value={s.tag||''} list={tagList} onChange={e=>patch({tag:e.target.value})}/>
        {i===0&&n===0&&<datalist id={tagList}>{storyTags.map(v=><option key={v} value={v}/>)}</datalist>}
        <button onClick={()=>set(stories.filter((x,k)=>k!==n))}>移除此条</button></div>
        <textarea aria-label="故事正文" value={s.text||''} onChange={e=>patch({text:e.target.value})}/><small>{[...String(s.text||'').trim()].length} 字 · 要求 20–40 字</small>
        <div className="fields rate">{[['mood','心情',8],['energy','精力',5],['halfLifeH','半衰期 / 小时',8]].map(([k,label,max])=><label key={k}>{label}<input type="number" min={k==='halfLifeH'?0.5:-max} max={max} step={k==='halfLifeH'?0.5:1} value={(k==='halfLifeH'?s[k]:s.delta?.[k])??0} onChange={e=>patch(k==='halfLifeH'?{[k]:Number(e.target.value)}:{delta:{...s.delta,[k]:Number(e.target.value)}})}/></label>)}</div>
      </div>
    })}<button disabled={stories.length>=4} onClick={()=>set([...stories,{id:crypto.randomUUID(),time:'12:00',text:'',tag:'灵感来了',kind:'中性',delta:{mood:0,energy:0},halfLifeH:2}])}>＋ 添加故事</button></section>
  })
}
