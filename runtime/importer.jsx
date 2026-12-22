import React,{useState} from 'react';
import './importer.css';
import {dayLoads} from '../companion-gate/features/schedule-mood.js';

function saveText(name,body){
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([body],{type:'text/plain;charset=utf-8'}));
  a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
function Day({day,chart}){
  return <details><summary>{chart.date} · {chart.name}　心情 {chart.range[0].join('–')}　精力 {chart.range[1].join('–')}　最大变化 {chart.peak} 点 {chart.when}</summary>
    <p><b style={{color:'#12796f'}}>● 心情</b>　<b style={{color:'#6551b4'}}>● 精力</b>　每 15 分钟采样，另查时段和事件边界。含当前压力参数，不含未来互动。</p>
    <svg viewBox="-34 -8 778 128" width="100%" role="img" aria-label="日程预估曲线">
      {[0,40,80,100].map(y=><g key={y}><text x="-30" y={104-y}>{y}</text><path d={'M0 '+(100-y)+'h720'} stroke="#dbe5ef"/></g>)}
      {[0,6,12,18,24].map(h=><text key={h} x={h*30-10} y={118}>{h}时</text>)}
      {['#12796f','#6551b4'].map((color,i)=><polyline key={i} fill="none" stroke={color} strokeWidth="2" points={chart.curve.map(v=>v[0]/2+','+(100-v[1+i])).join(' ')}/>)}
    </svg>
    {day.dayType.load&&<p>日型负荷　{dayLoads[day.dayType.load]}（同名配置优先）</p>}
    {day.affect&&<p>日型偏移　心情 {day.affect.mood}　精力 {day.affect.energy}</p>}
    {day.items.map(t=><div key={t.start}>{t.start}–{t.end}　{t.activity}　{t.detail}</div>)}
    {day.stories?.map(x=><p key={x.id}>{x.time} · {x.kind} · {x.tag}　{x.text}<br/>心情 {x.delta.mood}　精力 {x.delta.energy}　半衰期 {x.halfLifeH} 小时</p>)}
  </details>
}
function Pack({pack}){
  return <article><h2>将启用 {pack.name} · 5 × 9 格</h2><p>{pack.description}</p><p>{pack.coreDrive}</p>
    {pack.social?<div className="social-columns">{[['dislike','讨厌'],['normal','正常'],['familiar','熟人']].map(([k,label])=>
      <div key={k}><strong>{label}</strong><p>{pack.social[k]}</p></div>)}</div>:<p>旧卡无社区三栏，将结合性格底色使用默认口吻，可在人格卡调整。</p>}
    {Object.entries(pack.stages).map(([n,g])=><details key={n}><summary>{n}　{g.stageTitle}</summary>
      <p>{g.intimacyRule}</p>允许表情 {g.allowedStickers.join('、')||'无'}　禁用 {g.forbiddenStickers.join('、')||'无'}
      {Object.entries(g.cells).map(([key,c])=><section key={key}><strong>{key}　{c.name} · {c.subtitle}</strong>
        <div>渴望　{c.want}</div><div>转化　{c.transform}</div><div>雷点　{c.avoid}</div><div>行动　{c.do}</div><div>表达　{c.say}</div><div>表情　{c.stickers.join('、')||'无'}</div></section>)}
    </details>)}</article>
}
export function Importer({request,s}){
  const [text,set]=useState(''),[p,show]=useState(),[busy,lock]=useState(false),[err,error]=useState(''),[ok,done]=useState('');
  const change=v=>{set(v);show(null);done('');error('')};
  async function task(fn){
    lock(true);error('');
    try{await fn()}catch(e){error(e.message)}finally{lock(false)}
  }
  const blocked=s.busy||s.automatic||s.daily||s.bridge.active;
  return <fieldset className="importer" disabled={busy}>
    <article><h2>1　把方向交给 Gemini</h2>
      <p>下载模板，填写开头的方向单。收齐回复后在下方一起预检。这里只读取你选择的文件，不会调用模型。</p>
      <div className="row"><button onClick={()=>task(async()=>saveText('魂核-Gemini角色生成模板.md',(await request('/local/guide',{})).text))}>下载完整提示词模板</button>
        <button onClick={()=>task(async()=>saveText('魂核-Gemini月记生成模板.md',(await request('/local/guide',{kind:'monthly'})).text))}>下载月记模板</button></div>
      <p>角色包沿用 soul/1。运行后的月记只在「人生轨迹」里提交和审核，请单独生成。</p>
    </article>
    <article><h2>2　收集生成结果</h2>
      <p>可多次追加文件，或直接粘贴多轮 JSON。返修时请替换原批次。离开本页前请保存未导入的内容。</p>
      <div className="row"><input type="file" multiple accept=".json,.txt,.md" aria-label="追加生成文件" onChange={e=>{
        const files=[...e.target.files];e.target.value='';
        if(files.length)task(async()=>change([text,...await Promise.all(files.map(f=>f.text()))].join('\n')));
      }}/>
      <button disabled={!text} onClick={()=>saveText('魂核待审批次.txt',text)}>另存待审内容</button></div>
      <textarea className="code" aria-label="角色生成结果" value={text} rows={7} placeholder="粘贴 persona、month、days、stories、tone 或 stage 批次" onChange={e=>change(e.target.value)}/>
      <button className="primary" disabled={!text.trim()} onClick={()=>task(async()=>{show(null);show(await request('/local/previewImport',{text}))})}>预检并查看内容</button>
      {busy&&'　处理中…'}{!p&&err&&<p role="alert">{err}</p>}{ok&&<p role="status">{ok}</p>}
    </article>
    {p&&<><article><h2>3　审核 · {p.role}</h2>
      <p>本次包含 {[p.card&&'基础人格 0–2',p.days.length>0&&p.days.length+' 天日程',p.pack&&'完整性格包'].filter(Boolean).join('、')}。仅更新提供的模块，不清除记忆、好感和约定。</p>
      {p.replaced.length>0&&<p>已有排期将更新　{p.replaced.join('、')}</p>}
      {!!p.milestones?.length&&<section><h3>职业里程碑 · 导入后另行审核</h3>{p.milestones.map(m=><p key={m.date}><b>{m.date}　{m.time}　{m.title}</b><br/>{m.description}</p>)}</section>}
      {p.warnings.map(w=><p key={w} className="caution">{w}</p>)}
      {p.card&&<details open><summary>合并后的人格卡 · 保留第 3 节起的基座</summary><div style={{whiteSpace:'pre-wrap'}}>{p.card}</div></details>}
      {p.days.map((day,i)=><Day key={day.date} day={day} chart={p.curves[i]}/>)}
    </article>{p.pack&&<Pack pack={p.pack}/>}
    <article><h2>写入当前存档</h2><p>导入前会创建完整快照。新人物请使用空白档。日程直接写入，职业里程碑另送人工审核。</p>
      {blocked?<p>请断开 QQ、暂停定时任务并等待当前任务结束后再导入。</p>:<button className="primary" onClick={()=>task(async()=>{
        const result=await request('/local/commitImport',{text,stamp:p.stamp});change('');done('已导入 '+result.role+'。导入前快照 '+result.snapshot);window.scrollTo(0,0);
      })}>已审核，创建快照并导入</button>}{err&&<p role="alert">{err}</p>}
    </article></>}
  </fieldset>
}
