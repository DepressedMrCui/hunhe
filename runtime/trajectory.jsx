import React,{useEffect,useState} from 'react';
import './trajectory.css';

const labels={continue:'延续主业',horizontal:'横向探索',restart:'转职重起'};
const career=c=>c.occupation+' · '+c.progress+' 点'+(c.exploring?'　探索 '+c.exploring:'');
function download(text,month){
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));
  link.download=month+'-月记资料.txt';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}
function Journal({value:v,records=[]}){
  return <div className="journal">
    <h2>{v.month}　{labels[v.decision]}</h2>
    {v.before&&<small>原职业　{career(v.before)}</small>}
    <p><strong>{career(v.career)}</strong></p>
    <p className="entry">{v.diary}</p>
    {v.memory?<section>
      <h3>{v.before?'已归档的长期记忆':'批准后保留的长期记忆'}</h3>
      <p>{v.memory.summary}</p>
      {!!v.memory.tags.length&&<small>召回词　{v.memory.tags.join(' · ')}</small>}
      <details><summary>核对记忆依据 · {v.memory.evidenceIds.length} 条</summary>
        {v.memory.evidenceIds.map(id=>{
          const r=records.find(x=>x.id===id)??v.evidence.find(x=>x.id===id);
          return <p key={id}>{r?r.date+' · '+r.source+'　'+r.text:id}</p>;
        })}
      </details>
    </section>:v.memory===null?<p>本月没有新增长期记忆。</p>:null}
    <p>{v.reason}</p>
    <h3>下月安排</h3>
    <ul>{v.plan.map((x,i)=><li key={i}>{x}</li>)}</ul>
    {!!v.followUps?.length&&<><h3>每月职业事件 · 月记批准后另行审核</h3>
      {v.followUps.map((t,i)=><p key={i}>{t.date} {t.time}　{t.title}　{t.description}</p>)}</>}
    <h3>决定依据</h3>
    {v.evidence.length?v.evidence.map(r=><p key={r.id}>{r.date} · {r.kind} · {r.focus}　{r.text}</p>):'没有新记录'}
    <h3>带入下月的事实</h3>
    {v.carry.length?v.carry.map(r=><div key={r.id}>{r.date} · {r.focus}　{r.text}</div>):'无'}
  </div>
}

export function Trajectory({s,run,go,request}){
  const today=s.date,month=today.slice(0,7);
  const pendingMilestones=s.drafts.filter(d=>d.origin==='日程里程碑'&&d.kind==='task');
  const previous=new Date(Date.parse(month+'-01T00:00Z')-86400000).toISOString().slice(0,7);
  const [setup,init]=useState({month,occupation:'',description:'',progress:0});
  const [record,edit]=useState({kind:'建议',focus:'',text:'',date:today});
  const [selected,select]=useState(''),[v,load]=useState(),[err,warn]=useState(''),[raw,paste]=useState(''),[rev,refresh]=useState(0);
  const reload=()=>refresh(x=>x+1);
  useEffect(()=>{
    if(!s.trajectory)return;
    let active=true;
    request('/local/trajectoryView',{month:selected}).then(x=>{if(active)load(x)}).catch(e=>{if(active)warn(e.message)});
    return ()=>{active=false};
  },[selected,rev,s.trajectory?.month,s.trajectory?.draft,s.busy,today]);
  async function act(op,data={},msg=''){
    warn('');
    if(!await run('trajectory',{op,...data},msg))return;
    if(op==='add')edit({...record,text:''});
    if(op==='decide'&&data.action==='approve'){select('');paste('')}
    reload();
  }
  if(!s.trajectory)return <article className="trajectory"><h2>从她现在的生活开始</h2>
    <p>职业是起点。对话里的建议、她自己的意愿和真实练习会分别记录。每个自然月结束后，审核月记再决定方向。</p>
    <div className="fields"><label>初始职业<input placeholder="例如 自由摄影师" value={setup.occupation} maxLength={24} onChange={e=>init({...setup,occupation:e.target.value})}/></label>
    <label>职业进度 · 0–1000<input type="number" min="0" max="1000" value={setup.progress} onChange={e=>init({...setup,progress:Number(e.target.value)})}/></label></div>
    <label>当前水平与生活方向<textarea rows={3} value={setup.description} maxLength={160} placeholder="能独立完成人像拍摄，想尝试绘制分镜。" onChange={e=>init({...setup,description:e.target.value})}/></label>
    <label>开始月份　<select value={setup.month} onChange={e=>init({...setup,month:e.target.value})}><option>{month}</option><option value={previous}>{previous} · 补录上月</option></select></label>
    <p>每个存档只设置一次。启用后，从新对话和探针回复中摘录职业线索，不回扫旧聊天。已到时的日程故事也会参与月记。模型自动生成默认关闭。</p>
    <button className="primary" disabled={!setup.occupation.trim()} onClick={()=>act('start',setup,'已建立人生轨迹')}>确认职业起点</button>
  </article>;
  if(!v)return <article>{err||'正在读取月记…'}</article>;
  const upcoming=[...pendingMilestones.map(d=>({id:d.id,waiting:true,date:d.value?.date,time:d.value?.time,title:d.value?.title})),...(v.upcoming??[])]
    .sort((a,b)=>(a.date+' '+a.time).localeCompare(b.date+' '+b.time));
  const pending=v.target===v.month,closed=v.month<month,d=v.draft;
  const included=new Set(v.input?.records.map(r=>r.id));
  function choose(m){
    select(m);load(null);paste('');warn('');edit({...record,date:m===month?today:m+'-01',text:''});
  }
  const prompt=v.input?v.prompt+'\n\n'+JSON.stringify(v.input,null,2):'';
  return <div className="trajectory">
    <article><div className="row"><h2 style={{margin:0}}>{career(v.current.career)}</h2><button onClick={()=>go('generate')}>生成日程</button></div>
      <progress max="1000" value={v.current.career.progress}/>
      {v.current.background&&<p>起点与方向　{v.current.background}</p>}
      <p>首月可在「生成草稿」随每日时段安排里程碑，也可以只补排。职业任务在「人工审核」批准后进入「待办与约定」。</p>
      {!!upcoming.length&&<section>
        <h3>日程里程碑 · 待审与未来 31 天</h3>
        {upcoming.map(t=><p key={t.id}><button onClick={()=>go(t.waiting?'desk':'calendar')}>{t.waiting?'待审核':'已排期'}</button>　{String(t.date??'')}　{String(t.time??'')}　{String(t.title??'请检查草稿')}</p>)}
      </section>}
      {v.head?<><p>已结算至 {v.head.month}，以下计划用于新对话与日程生成，已有日程保持原样。</p>
        {v.head.plan.map((x,i)=><div key={i}>· {x}</div>)}</>:null}
      <div className="row"><label>查看月份　<input type="month" value={v.month} min={v.start} max={month} onChange={e=>{const m=e.target.value;if(m>=v.start&&m<=month)choose(m)}}/></label>
      {v.month!==v.target&&<button onClick={()=>choose(v.target)}>待结算 · {v.target}</button>}
      {v.month!==month&&<button onClick={()=>choose(month)}>本月</button>}
      {v.head&&v.month!==v.head.month&&<button onClick={()=>choose(v.head.month)}>最近月记</button>}
      <button onClick={reload}>刷新</button></div>
      <label><input type="checkbox" checked={s.monthly} onChange={e=>act('automatic',{enabled:e.target.checked})}/> 月份结束后自动生成草稿 · 仅本次运行</label>
      <small> 有记录时调用剧情生成模型，可能产生费用。审核前不改变职业。</small>
    </article>
    {err&&<p role="alert">{err}</p>}
    {v.journal?<article><Journal value={v.journal} records={v.records}/></article>:<>
    <article><h2>{v.month} · 添加经历</h2>
      <div className="row"><input aria-label="经历日期" type="date" min={v.month+'-01'} max={closed?new Date(Date.UTC(Number(v.month.slice(0,4)),Number(v.month.slice(5)),0)).toISOString().slice(0,10):today}
        value={record.date.startsWith(v.month)?record.date:v.month+'-01'} onChange={e=>edit({...record,date:e.target.value})}/>
      <select aria-label="经历类别" value={record.kind} onChange={e=>edit({...record,kind:e.target.value})}>{['建议','意愿','实践','成果','决定','受挫'].map(k=><option key={k}>{k}</option>)}</select>
      <input aria-label="经历方向" placeholder="方向，例如 绘画" maxLength={24} value={record.focus} onChange={e=>edit({...record,focus:e.target.value})}/></div>
      <textarea aria-label="经历内容" placeholder="实际发生了什么？请把用户建议和角色行动分开记录。" rows={2} maxLength={100} value={record.text} onChange={e=>edit({...record,text:e.target.value})}/>
      <div className="row"><button disabled={!record.focus.trim()||!record.text.trim()} onClick={()=>act('add',{...record,date:record.date.startsWith(v.month)?record.date:v.month+'-01'})}>记录经历</button>
      <small>同一方向请用相同名称。主业记录请填「{v.current.career.occupation}」。</small></div>
    </article>
    </>}
    <article><h2>本月摘录 · {v.records.length} 条</h2>
      {!v.records.length&&<p>暂无手记或对话摘录。</p>}
      {v.records.slice().reverse().map(r=><div className="fact" key={r.id}><div><small>{r.date} · {r.source} · {r.kind} · {r.focus} {pending&&!included.has(r.id)&&' · 本次未选入'}</small><div>{r.text}</div></div>
        {!v.journal&&<button onClick={()=>act('remove',{month:v.month,id:r.id})}>移除</button>}</div>)}
    </article>
    {!pending&&!v.journal&&<article>可继续记录。请先结算 {v.target}，再生成本月月记。</article>}
    {pending&&<article><h2>{closed?'月末结算':'月中预演'} · {v.month}</h2>
      <p>只提交{v.head?'上月月记':'初始职业'}和本月 {v.input.records.length} 条记录（含 {v.input.records.filter(x=>x.source==='求助回访').length} 条求助回访）。按类别和时间分散选取，最多 64 条，本次略去 {v.input.omitted} 条。</p>
      {!closed&&<p>月中可预览，次月才能批准。资料有变化时请驳回并重新生成。</p>}
      <details><summary>检查实际提交内容与提示词</summary><pre>{prompt}</pre></details>
      {!d?<><div className="row"><button className="primary" onClick={()=>act('generate',{month:v.month},'月记已生成，请在本页审核')}>{v.input.records.length?'调用模型生成月记':'本地延续 · 无需模型'}</button>
        <button onClick={()=>download(prompt,v.month)}>下载外部模型资料</button></div>
        <details><summary>粘贴外部模型返回的月记 JSON</summary>
          <p>仅分享你已核对并同意交给外部模型的资料。</p>
          <textarea aria-label="外部月记" rows={7} className="code" value={raw} onChange={e=>paste(e.target.value)}/>
          <button onClick={()=>{try{const value=JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi,''));act('submit',{month:v.month,value,stamp:v.stamp},'已校验，请审核月记')}catch{warn('请检查月记 JSON')}}}>校验并送审</button></details></>:
        <><Journal value={d.result} records={v.input.records}/>{v.stale&&<p role="alert">月记依据已变化，请驳回再生成。</p>}
        <div className="row"><button className="primary" disabled={!closed||v.stale} onClick={()=>act('decide',{month:v.month,id:d.id,action:'approve'},'已结算。新方向将在下次生成日程时生效')}>批准并结算</button>
        <button onClick={()=>act('decide',{month:v.month,id:d.id,action:'reject'},'已驳回，原状态未变')}>驳回月记</button></div></>}
    </article>}
  </div>
}
