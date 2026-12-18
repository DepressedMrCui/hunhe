import '../mcp/panel-loader-shim.js';
import '../companion-gate/client/index.js';
import '../companion-gate/client/panel.css';
import './desk.css';
import {Rates,StoryEditor} from './editors.jsx';
import {Trajectory} from './trajectory.jsx';
import {Importer} from './importer.jsx';
import {releaseVersion,releasePage} from './version.mjs';
import React,{useState,useEffect,useRef} from 'react';
import {createRoot} from 'react-dom/client';
import {tagPattern,faceIcon} from './stickers.mjs';

const groups=[
 ['运行',{home:'运行总览',settings:'连接设置',backups:'存档快照'}],
 ['消息窗口',{chat:'本地对话',ownerChat:'主人私聊',visitorChat:'访客私聊',groupChat:'群聊',probeLog:'探针记录'}],
 ['生成与审核',{importer:'角色导入',trajectory:'人生轨迹',generate:'生成草稿',desk:'人工审核'}],
 ['手动调试',{rates:'曲线与日型',pressure:'数值与压力',history:'状态历史',life:'日程编辑',events:'事件参数',probe:'探针参数',bond:'好感与性格'}],
 ['人物与生活',{persona:'人格卡',calendar:'待办与约定',memory:'记忆召回','memory-graph':'记忆管理',friends:'友人账',creation:'作品与创作',voice:'语音设置'}]
];
const names=Object.assign({},...groups.map(g=>g[1]));
const types={types:'日型与偏移',items:'每日时段',stories:'随机故事',review:'今日复盘',memory:'长期记忆',task:'约定'};
const fmt=x=>JSON.stringify(x,null,2);
const when=t=>new Date(t).toLocaleString('zh-CN',{hour12:false});
async function request(path,data,method='POST'){
  const r=await fetch(path,{method,headers:{'Content-Type':'application/json','X-Companion-UI':'1'},body:data&&JSON.stringify(data)});
  const j=await r.json();
  if(!r.ok)throw Error(j.error||'请求失败');
  return j;
}
function Fields({values,set,items}){
  return <div className="fields">{items.map(([key,label,type='text',placeholder=''])=><label key={key}>{label}<input placeholder={placeholder} type={type} autoComplete="off" step="any" value={values[key]??''} onChange={e=>set({...values,[key]:type==='number'?(key==='priceCached'&&!e.target.value?null:Number(e.target.value)):e.target.value})}/></label>)}</div>
}
function Settings({s,run}){
  const [v,set]=useState(s.settings);
  return <><article><h2>模型连接</h2><p>OpenAI 兼容聊天接口。远端推理会发送人格、近期对话、召回记忆与日历片段。连接测试仅发送测试指令。</p>
    <Fields values={v} set={set} items={[['url','接口根地址（含 /v1）'],['model','模型 ID'],['key','API Key · 仅本次运行','password',s.settings.hasKey?'已设置，留空沿用':'本地模型可留空'],['temperature','温度 · 0–2','number'],['window','上下文窗口 · Token','number'],['priceIn','每百万输入 Token 单价 / 元','number'],['priceCached','每百万缓存读取 Token 单价 / 元','number','留空沿用输入价'],['priceOut','每百万输出 Token 单价 / 元','number']]}/>
    <p>窗口默认 32,768，请按实际模型修改。估算超过 30% 时会精简历史，目标为 20%。保留当前消息、事件约定和结算依据。留空缓存单价或接口未报告命中时按普通输入估算。</p>
    </article><article><h2>图片与表情</h2>
    <p>聊天图片在本机缓存。填写看图模型 ID 后，本地和主人私聊的图片会先交给兼容 OpenAI 图片输入的模型，聊天模型只收到描述。留空关闭看图，仍能预览。每条含图消息额外调用一次，看图用量计入统计，费用另计。</p>
    <Fields values={v} set={set} items={[['visionModel','看图模型 ID','text','留空关闭'],['visionUrl','看图接口根地址（含 /v1）','text','留空沿用聊天接口'],['visionKey','看图密钥 · 仅本次运行','password',s.settings.hasVisionKey?'已设置，留空沿用':'独立接口请单独填写']]}/>
    <label><input type="checkbox" checked={v.visionPublic} onChange={e=>set({...v,visionPublic:e.target.checked})}/> 同时把访客与群聊图片交给看图模型（含主人在群里发的图片）</label>
    <p>角色的表情优先读取当前档 stickers 文件夹里的同名图片，例如 盯.png。没有匹配文件时使用内置 QQ 表情。单张上限 8 MiB。</p>
    </article><article><h2>QQ 连接 · OneBot v11</h2>
    <p>NeroNet 非官方适配。选择本机正向 WebSocket、Universal 角色、数组消息，端口和令牌以该节点为准。保存后先做只读检测，仅查询登录账号和在线状态。</p>
    <p>默认仅回复主人私聊。请先退出同账号旧桥。定时主动发送仅限主人私聊，需单独开启。</p>
    <strong>{s.qq}　{s.bridge?.account&&'机器人 QQ '+s.bridge.account}</strong><p>{s.bridge?.detail}</p>
    <Fields values={v} set={set} items={[['qqUrl','本机正向 WebSocket'],['owner','主人 QQ 号'],['token','WS 令牌 · 仅本次运行','password',s.settings.hasToken?'已设置，留空沿用':'可留空']]}/>
    </article><article><h2>多人测试 · 主人与群友</h2>
    <label><input type="checkbox" checked={v.visitors} onChange={e=>set({...v,visitors:e.target.checked})}/> 开放访客私聊给其他 QQ 好友</label>
    <Fields values={v} set={set} items={[['groups','允许的群号 · 留空关闭群聊','text','多个群号用空格分隔']]}/>
    <p>指定群只在有人 @ 角色并附带文字、图片或表情时回应。两项都开启时，也会回复指定群成员的临时私聊。</p>
    <label>公开人设 · 仅填写可以告诉访客和群友的内容<textarea rows={3} maxLength={500} placeholder="可写角色名、职业等。口吻自动跟随当前性格包。" value={v.publicProfile} onChange={e=>set({...v,publicProfile:e.target.value})}/></label>
    <p>仅被动回复。主人在群里沿用私聊语气，其他人按友人账评价选择人格卡的三栏口吻。公开人设、相应性格规则和本窗口近期消息会发往模型并消耗额度，聊天记录保存在本机。请先征得参与者同意。</p>
    <p>保存配置会停止自动任务并断开 QQ。地址变更需重填相应密钥。</p>
    <div className="row"><button className="primary" onClick={async()=>{if(await run('configure',v,'配置已保存'))set({...v,key:'',token:'',visionKey:''})}}>保存配置</button>
    <button onClick={()=>run('test',{},'接口已响应')}>测试已保存模型</button>
    <button disabled={s.bridge?.active} onClick={()=>run('checkQQ')}>只读检测 QQ</button>
    <button onClick={()=>run(s.bridge?.active?'disconnect':'connect')}>{s.bridge?.active?'断开 QQ':'连接 QQ 并自动回复'}</button>
    <button onClick={()=>run('configure',{...s.settings,clear:true},'会话密钥已清除').then(()=>set(s.settings))}>清除密钥</button></div></article></>
}
function AddressCard({s,run,go}){
  const {name,source,revision,updatedAt}=s.address;
  const [value,setValue]=useState(name);
  const correct=next=>run('correctAddress',{owner:s.settings.owner,revision,name:next},next?'称呼已修正':'已清除首选称呼');
  return <article>
    <h2>她怎么称呼你</h2>
    {name?<><div className="row"><strong style={{fontSize:23,color:'#156d68'}}>{name}</strong>
      <small>{source} · {when(updatedAt)}</small></div>
      <p>想换称呼时，直接对她说「以后叫我阿林吧」。</p>
      <details><summary>修正或清除称呼</summary>
        <div className="row" style={{marginTop:12}}>
          <input aria-label="修正称呼" value={value} onChange={e=>setValue(e.target.value)}/>
          <button disabled={!!s.busy||!value.trim()||value.trim()===name} onClick={()=>correct(value.trim())}>保存修正</button>
          <button disabled={!!s.busy} onClick={()=>confirm('清除当前称呼？历史对话和记忆会保留。')&&correct('')}>清除称呼</button>
        </div>
      </details></>:<><p>{revision?'已撤回称呼。等你给她一个新称呼。':'你们还没约定称呼。等认识了，可以在聊天里告诉她「叫我阿林就好」。'}</p>
      <button className="primary" onClick={()=>go('chat')}>去本地对话</button></>}
    <p><small>{s.settings.owner?'本地对话和主人 QQ 私聊共用这个称呼。':'称呼保存在当前档。'} 普通好友的姓名和备注不会填入这里。</small></p>
  </article>
}
function Backups({s,run}){
  return <article><h2>当前存档 · 完整快照</h2><p>保存当前人物、记忆、日程、待审内容、聊天记录、作品与设置。快照包含私人数据，请勿分发。恢复前先断开 QQ、暂停定时任务。恢复时自动保留旧档并停止服务，需要重新启动。</p>
    <button className="primary" onClick={()=>run('backup',{},'已建立完整快照')}>创建快照</button>
    {s.backups.map(id=><p className="row" key={id}>{id}　UTC <button onClick={()=>confirm('确定恢复该快照并停止当前服务？')&&run('restore',{id})}>恢复并停止</button></p>)}</article>
}
function HelpRequest({s,run}){
  const task=s.outreach.pending;
  if(!task)return null;
  return <article><h2>待回应的求助</h2><p>{task.question}</p>
    <div className="row"><button onClick={()=>run('closeHelp',{id:task.id},'已结束这次求助')}>结束求助</button>
    <small>可在对话中回应或婉拒。24 小时后自动结束，期间不再发起新求助。</small></div></article>
}
function FeedbackQueue({s,run}){
  const rows=s.outreach.reminders;
  if(!rows.length)return null;
  return <article><details>
    <summary>求助回访 · {rows.length} 件待处理</summary>
    <p>这里只显示原问题和触发条件。到期后可在聊天中提起，遗漏时由下次符合条件的探针送达。取消回访会保留原待办。</p>
    {rows.map(x=><div className="row" key={x.id}>
      <div style={{flex:1}}><strong>{x.question}</strong><p>{x.blocked?'暂停':x.due?'等待分享':'已安排'} · {x.label}</p></div>
      <button onClick={()=>confirm('取消这次回访？原待办不会改变。')&&run('cancelFeedback',{id:x.id},'回访已取消')}>取消回访</button>
    </div>)}
  </details></article>
}
function Outreach({s,run}){
  const x=s.outreach,[values,set]=useState(x.settings);
  const states={pending:'待回应',answered:'已回应',declined:'已婉拒',closed:'已结束',expired:'已过期'};
  return <article><h2>主动分享与求助</h2>
    <p>日常与职业分别计数，共用主动联系间隔。聊天中可顺带分享，已聊内容不会再次排入候选。上一条主动消息未获回复时，至少等两小时。</p>
    <Fields values={values} set={set} items={[['gap','共享间隔（分钟）','number'],['life','日常主动上限 / 日','number'],['career','职业主动上限 / 日','number'],['help','求助上限 / 日（含聊天）','number']]}/>
    <div className="row"><button className="primary" onClick={()=>run('outreach',values,'分享与求助设置已保存')}>保存分享设置</button><small>上限为 0 时关闭对应主动分享或求助。聊天中的分享会重新计算间隔。</small></div>
    <p>今日主动　日常 {x.used.life} / {x.settings.life}　职业 {x.used.career} / {x.settings.career}　求助 {x.used.help} / {x.settings.help}　{x.remainingMs?'冷却剩余约 '+Math.ceil(x.remainingMs/60000)+' 分钟':'间隔已满足'}</p>
    {!!x.history.length&&<details><summary>最近联系记录</summary>{x.history.map(row=><p key={row.at}>{when(row.at)}　{row.active?'主动':'聊天中'} · {row.lane==='career'?'职业':row.lane==='life'?'日常':'普通联系'}　{row.kind} {row.tag} {row.question&&' · '+row.question+'（'+states[row.status]+'）'}</p>)}</details>}
  </article>
}
function Controls({s,run}){
  return <article><h2>后台任务</h2><p>每次启动默认暂停，23:30–06:30 静默。手动探针只在本地展示，仍会记录为一次互动。{!s.enabled&&'请先在探针参数启用探针。'}</p>
    <div className="row">{[['automatic','定时探针'],['routeQQ','主动发往 QQ'],['daily','定时生成复盘草稿']].map(([k,label])=><label key={k}><input type="checkbox" checked={s[k]} onChange={e=>run('switch',{automatic:s.automatic,routeQQ:s.routeQQ,daily:s.daily,[k]:e.target.checked})}/>{label}</label>)}
    <button disabled={!!s.outreach.remainingMs} onClick={()=>run('probe',{},'请查看探针记录')}>手动探测一次</button>{!!s.outreach.remainingMs&&<small>主动联系冷却约 {Math.ceil(s.outreach.remainingMs/60000)} 分钟</small>}</div></article>
}
function SocialCard({go,s}){
  const [data,set]=useState(),[note,notify]=useState(''),[busy,lock]=useState(false);
  useEffect(()=>{
    let live=true;
    request('/local/socialCard',{}).then(x=>live&&set(x)).catch(e=>live&&notify(e.message));
    return()=>{live=false};
  },[]);
  async function save(){
    lock(true);
    try{set(await request('/local/saveSocialCard',{stamp:data.stamp,social:data.social}));notify('已保存，下次来信生效。')}
    catch(e){notify(e.message)}finally{lock(false)}
  }
  return <article><h2>社区性格 · {data?.name}</h2>
    <p>群里遇见主人时沿用私聊的「{s.stage}」和当下九宫格。其他人保持二级，按友人账评价选择一栏。以下内容只写可公开的表达习惯和例句。</p>
    {data&&<><p><strong>核心驱动　</strong>{data.drive}</p>
      <div className="social-columns">{[['dislike','讨厌'],['normal','正常'],['familiar','熟人']].map(([k,label])=>
        <label key={k}><strong>{label}</strong><textarea disabled={busy} rows={5} maxLength={360} value={data.social[k]}
          onChange={e=>{notify('');set({...data,social:{...data.social,[k]:e.target.value}})}}/></label>)}</div>
      <div className="row"><button className="primary" disabled={busy} onClick={save}>保存三栏口吻</button>
        <button onClick={()=>go('friends')}>设置友人评价</button><button onClick={()=>go('bond')}>切换性格包</button></div></>}
    {note&&<p aria-live="polite">{note}</p>}
  </article>
}
function Picture({item}){
  const [expired,expire]=useState(false);
  if(!item.id||expired)return <small>{item.label} · {item.error||'缓存已失效'}</small>;
  const src='/local/image/'+item.id;
  return <a href={src} target="_blank" rel="noopener noreferrer"><img src={src} alt={item.label} onError={()=>expire(true)}/></a>
}
function MessageBody({m}){
  let text=m.text;
  if(m.role==='assistant')text=text.replace(tagPattern,(_,name,num)=>m.images?.length?'':faceIcon(name?.trim(),num)||'🙂');
  else {
    text=text.replace(/\[表情(\d{1,5})\]/g,(tag,num)=>faceIcon(null,num)||tag);
    if(m.images?.length)text=text.replace(/\[(图片|表情包)( · [^\]]*)?\]/g,'');
  }
  return <div>{text}{m.images?.map((item,i)=><Picture key={(item.id||'')+i} item={item}/>)}
    {m.visual&&<details><summary>{m.visual.includes('可读取 ')?'查看识图结果':m.visual.includes('未启用')?'未开启看图':'图片未能识别'}</summary><small>{m.visual}</small></details>}</div>
}
function Messages({rows,empty}){
  const ref=useRef();
  useEffect(()=>{ref.current.scrollTop=ref.current.scrollHeight},[rows.at(-1)?.at]);
  return <div className="messages" ref={ref}>{rows.length?rows.map((m,i)=><div key={i} className={m.role}>
    <small>{m.peer?(m.name||'访客')+' · '+m.peer:m.channel||'角色'}{m.attitude&&' · '+m.attitude} · {when(m.at)}{m.failed?' · 未确认回复':''}</small>
    <MessageBody m={m}/></div>):<p>{empty}</p>}</div>
}
function Social({s,page,go}){
  const group=page==='groupChat',kind=group?'group':'visitor';
  const [id,select]=useState(''),[data,set]=useState(),[error,fail]=useState('');
  useEffect(()=>{
    let live=true,timer;
    async function update(){
      try{
        const result=await request('/local/socialView',{kind,id});
        if(!live)return;
        set(result);fail('');
        if(!id&&result.selected)select(result.selected);
      }catch(e){if(live)fail(e.message)}
      if(live)timer=setTimeout(update,3000);
    }
    update();return()=>{live=false;clearTimeout(timer)};
  },[id,kind,s.settings.owner]);
  return <><article>
    <div className="row"><strong>{group?'主人 · '+s.stage+'　群友 · 二级':'访客 · 二级'}</strong><span className="status">仅被动回复</span>
      <button onClick={()=>go('settings')}>连接设置</button><button onClick={()=>go('persona')}>社区性格</button><button onClick={()=>go('friends')}>友人账</button></div>
    <p>{group?'主人在群里沿用私聊语气，仅参考本群对话。':'每位访客单独记录。临时私聊按来源群另开窗口。'} 友人账评价决定二级口吻。此处仅查看，回复由 QQ 来信触发。</p>
    {error&&<p role="alert">{error}</p>}
    {!!data?.rooms.length&&<label>{group?'选择群聊':'选择访客'}　<select value={id} onChange={e=>select(e.target.value)}>
      {data.rooms.map(r=><option key={r.id} value={r.id}>{group?'群 ':'QQ '}{r.target}{r.group?' · 临时群 '+r.group:''} · 接收账号 {r.account}</option>)}
    </select></label>}
    {data&&data.selected===id&&<Messages key={id} rows={data.messages}/>}
    {data&&!data.rooms.length&&<p>{group?(s.settings.groups?'正在等待群内 @ 消息。':'群聊已关闭，在连接设置填写允许的群号。'):(s.settings.visitors?'正在等待访客消息。':'访客私聊已关闭，在连接设置中开启。')}</p>}
  </article></>
}
function Chat({s,run,go,page}){
  const [text,set]=useState(''),[image,picture]=useState(''),[error,warn]=useState('');
  function attach(file){
    if(!file)return;
    if(!/^image\/(png|jpeg|gif|webp)$/.test(file.type)||file.size>8*1024*1024){warn('请选择 8 MiB 以内的 PNG、JPEG、GIF 或 WebP');return}
    const reader=new FileReader();
    reader.onload=()=>{picture(reader.result);warn('')};
    reader.onerror=()=>warn('图片读取失败');
    reader.readAsDataURL(file);
  }
  const local=page==='chat',probe=page==='probeLog';
  return <><article>
    {!probe&&s.address?.name&&<button onClick={()=>go('friends')}>友人账 · 她叫你「{s.address.name}」</button>}
    <Messages rows={local?s.messages:s.windows[probe?'probe':'owner']} empty={local?'先保存模型配置，再发一条本地消息。':probe?'暂无探针决策。':'暂无主人 QQ 私聊。请在连接设置中保存主人账号并连接 QQ。'}/>
    {local&&<><form className="row" onSubmit={async e=>{e.preventDefault();if(await run('chat',{text,image})){set('');picture('');warn('')}}}>
      <label className="pick-image">选图<input hidden type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={e=>{attach(e.target.files[0]);e.target.value=''}}/></label>
      <input style={{flex:1}} placeholder="本地对话，可粘贴图片，不转发到 QQ" value={text} onChange={e=>set(e.target.value)} required={!image} onPaste={e=>{if(e.clipboardData.files.length){e.preventDefault();attach(e.clipboardData.files[0])}}}/>
      <button className="primary">发送</button></form>
      {image&&<div className="row"><img style={{maxHeight:96,maxWidth:160}} src={image} alt="待发图片"/><button onClick={()=>picture('')}>移除图片</button></div>}
      {error&&<p role="alert">{error}</p>}</>}
  </article>{(local||probe)&&<Controls {...{s,run}}/>}</>
}
function Generate({s,run}){
  const [v,set]=useState({kind:'stories',date:s.date,count:1,hint:''});
  return <article><h2>生成生活内容</h2><p>建议依次生成日型、时段和故事。每一步通过审核后，下一步才能读取新内容。可只重做某个日期的故事。</p>
    <div className="row">{Object.entries(types).slice(0,4).map(([k,t])=><button className={v.kind===k?'primary':''} key={k} onClick={()=>set({...v,kind:k})}>{t}</button>)}</div>
    {v.kind==='review'?<p>使用今天的互动、曲线与事件判定生成日报。批准后结算好感度，每天仅一次。</p>:<>
    <Fields values={v} set={set} items={[['date','开始日期','date'],['count','天数 · 1–31','number']]}/>
    <label>补充要求<textarea rows="5" placeholder="例如，保留下午的约定，安排一件和旧画稿有关的小事" value={v.hint} onChange={e=>set({...v,hint:e.target.value})}/></label>
    <p>每 4 天一批，约 {Math.ceil(v.count/4)} 次模型调用。中途失败时，已生成批次仍可审核。</p></>}
    <button className="primary" onClick={()=>run('generate',v,'草稿已送到人工审核')}>生成并送审</button></article>
}
function Draft({d,run}){
  let parsed;
  const [text,set]=useState(fmt(d.value)),[error,warn]=useState('');
  try{parsed=JSON.parse(text)}catch{}
  function decide(action){
    try{
      const value=action==='reject'?null:JSON.parse(text);
      warn('');run('decide',{id:d.id,action,value},{edit:'修改已保留',approve:'已批准并写入',reject:'已驳回'}[action]);
    }catch{warn('JSON 格式有误，请检查逗号、引号和括号')}
  }
  return <article><small>{when(d.at)} 生成　{d.origin}</small><h2>{d.kind==='task'?({user:'用户相关',self:'角色自主',bond:'每日好感',career:'每月职业'})[d.source??'user']:types[d.kind]} · {d.date}{d.dates?.length>1?' 至 '+d.dates.at(-1):''}</h2>
    {d.warnings?.map((w,i)=><p role="alert" key={i}>生成时提示 · {w}</p>)}
    {!!d.calendar?.length&&<details><summary>生成时的日历与关联 ID</summary><pre>{fmt(d.calendar)}</pre></details>}
    {d.kind==='review'&&<p>批准好感结算后，followUps 中的每个回访计划会单独进入待审。</p>}
    {d.before&&<details><summary>查看现有日程 · 批准后替换对应字段</summary><pre>{fmt(d.before)}</pre></details>}
    {d.kind==='stories'&&<p>批准后启用故事影响。每条 20–40 字，心情 ±8，精力 ±5，半衰期 0.5–8 小时。</p>}
    {d.kind==='stories'&&Array.isArray(parsed)&&parsed.every(x=>x&&Array.isArray(x.stories)&&x.stories.every(Boolean))&&<StoryEditor calendar={d.calendar} rows={parsed} change={v=>set(fmt(v))}/>}
    <details open={d.kind!=='stories'}><summary>编辑草稿 JSON</summary><textarea aria-label="编辑草稿" className="code" rows={Math.min(22,text.split('\n').length+1)} value={text} onChange={e=>set(e.target.value)}/></details>
    {error&&<p role="alert">{error}</p>}<div className="row"><button className="primary" onClick={()=>decide('approve')}>批准并写入</button><button onClick={()=>decide('edit')}>暂存修改</button><button onClick={()=>decide('reject')}>驳回</button></div></article>
}
function Events({s}){
  let parsed;
  const [date,setDate]=useState(s.date),[source,load]=useState(),[text,set]=useState(''),[msg,note]=useState('');
  useEffect(()=>{
    let live=true;load(null);note('');
    Promise.all(['life?date=','calendar?view=day&start='].map(path=>request('/dsh-companion/api/'+path+date,null,'GET')))
      .then(([x,c])=>{if(live){load({...x,calendar:c.days});set(fmt({events:x.day.events||[],stories:x.day.stories||[]}))}})
      .catch(e=>note(e.message));
    return()=>{live=false}
  },[date]);
  try{parsed=JSON.parse(text)}catch{}
  async function submit(){
    try{
      const {events,stories}=JSON.parse(text);
      if(!Array.isArray(events)||!Array.isArray(stories))throw Error('两个字段都需要数组');
      const values=structuredClone(source.values);values.dates[date]={...source.day,events,stories};
      values.stories.enabled=source.values.stories.enabled||stories.length>0;
      const result=await request('/dsh-companion/api/life',{values,revision:source.revision},'PUT');
      load({...source,values,revision:result.revision});note('已保存本日事件');
    }catch(e){note(e.message)}
  }
  return <article><h2>日程事件与随机故事</h2><input type="date" value={date} onChange={e=>setDate(e.target.value)}/><p>手动修改立即生效。events 最多 2 条，stories 最多 4 条。delta 为整数点，halfLifeH 单位为小时。</p>
    {source&&<>{Array.isArray(parsed?.stories)&&parsed.stories.every(Boolean)&&<StoryEditor calendar={source.calendar} rows={[{date,stories:parsed.stories}]} change={([row])=>set(fmt({...parsed,stories:row.stories}))}/>}<details><summary>高级编辑 · 日程事件与故事 JSON</summary><textarea aria-label="事件参数" className="code" rows={20} value={text} onChange={e=>set(e.target.value)}/></details><button className="primary" onClick={submit}>保存本日事件</button></>} {msg}</article>
}
function Budget({usage:u}){
  const x=u.last;
  if(!x)return null;
  const percent=n=>(100*n/x.window).toFixed(1)+'%';
  const ratio=x.reported?x.input:x.estimated;
  return <>
    <p>{u.measured?'累计缓存命中 '+u.cached.toLocaleString()+' / '+u.measured.toLocaleString()+' · '+(100*u.cached/u.measured).toFixed(1)+'%（仅含报告缓存的请求）':'暂无缓存统计'}</p>
    <strong>最近一次 · {types[x.kind]??({vision:'看图',monthly:'月记',chat:'对话',visitor:'访客私聊',group:'群聊',probe:'探针',test:'连接测试'})[x.kind]}</strong>
    <p>输入估算 {x.before} → {x.estimated} / {x.window} · {percent(x.estimated)}<br/>
      {x.reported?'实报输入 '+x.input+' · '+percent(x.input)+'，输出 '+x.output:'用量未完整报告'}　{x.cached===null?'未报告缓存':'缓存命中 '+x.cached}</p>
    {x.plainText&&<p>模型直接返回了纯文本，已按聊天回复处理。</p>}
    {!!x.cuts.length&&<p>本次精简了{x.cuts.join('、')}</p>}
    {ratio>x.window*.3&&<p role="alert">输入仍超过 30%，建议检查人格长度、生成批次和窗口设置。</p>}
  </>;
}
function UpdateLink({u}){
  return <a href={u.available?u.latest.url:releasePage} target="_blank" rel="noopener noreferrer">查看 GitHub 发布页 ↗</a>
}
function Updates({u,run}){
  const set=patch=>run('updateSettings',patch);
  const result=u.available?'发现 v'+u.latest.version+(u.latest.preview?' 预发布版':'')+(u.skipped?'（已跳过）':''):
    u.latest?'没有更高版本':u.checked?'没有匹配的 Windows 便携版':'尚未检查';
  return <article><h2>社区版更新 · v{u.current}</h2>
    <div className="row">
      <label><input type="checkbox" checked={u.auto} onChange={e=>set({auto:e.target.checked})}/> 自动检查更新</label>
      <label><input type="checkbox" checked={u.previews} onChange={e=>set({previews:e.target.checked})}/> 包括预发布版</label>
      <button disabled={u.checking} onClick={()=>run('checkUpdates')}>{u.checking?'正在检查…':'立即检查'}</button>
      <UpdateLink u={u}/>
    </div>
    <p role="status">{u.error?u.error+(u.checked?' 以下为上次检查结果。':''):''} {result}　{u.checked?when(u.checked):''}</p>
    {u.available&&<button onClick={()=>set({skip:u.skipped?null:u.latest.version})}>{u.skipped?'恢复此版本提醒':'跳过此版本'}</button>}
    <p>自动检查每 24 小时读取一次公开的 GitHub Releases。不会发送存档、密钥或聊天内容，也不会自行下载和安装。</p>
    <details><summary>如何保留存档升级</summary><p>先创建快照并停止旧服务。将新便携版解压到新目录，把旧版的整个 SoulCoreData 文件夹复制到新目录后再启动。确认记忆、月记与设置正常前请保留旧目录。</p></details>
  </article>
}
function Home({s,run,go}){
  const u=s.settings.usage,drivers=['基础曲线','日程活动','生活事件','互动反馈','压力调整','手动校正'];
  return <><div className="metrics">{[['心情',s.snapshot.mood,'当前 / 100'],['精力',s.snapshot.energy,'当前 / 100'],['长期好感',s.score,s.stage],['待审核',s.drafts.length,'点击查看草稿']].map(([k,v,t],i)=><button key={k} onClick={()=>go(['pressure','pressure','bond','desk'][i])}>{k}<b>{v}</b><small>{t}</small></button>)}</div>
    <div className="columns"><article><h2>状态来源</h2><table><thead><tr><th>影响项</th><th>心情</th><th>精力</th></tr></thead><tbody>{s.snapshot.drivers.map((d,i)=><tr key={i}><td>{drivers[i]}</td><td>{d.mood}</td><td>{d.energy}</td></tr>)}</tbody></table></article>
    <article><h2>本档模型用量</h2><p>{s.settings.model||'尚未配置聊天模型'}</p><strong>{u.calls} 次调用</strong><p>输入 {u.input.toLocaleString()} · 输出 {u.output.toLocaleString()}</p><p>{s.settings.priceIn||s.settings.priceOut||s.settings.priceCached?'按调用时单价估算 ¥'+u.cost.toFixed(4):'未设置单价，暂不估算成本'} · {u.unknown} 次未完整报告用量</p><Budget usage={u}/><button onClick={()=>go('settings')}>连接设置</button></article></div>
    <Controls {...{s,run}}/><Updates u={s.updates} run={run}/><article><h2>调试顺序</h2><p>在「曲线与日型」检查每天作息，进入「数值与压力」调整增减倍率与状态。生成内容需经人工审核。切换页面前请保存修改。</p><div className="row">{['life','pressure','generate','chat'].map(k=><button key={k} onClick={()=>go(k)}>{names[k]}</button>)}</div></article></>
}
class Boundary extends React.Component{
  state={};static getDerivedStateFromError(e){return {error:e.message}}
  render(){return this.state.error?<article role="alert">{this.state.error}</article>:this.props.children}
}
function App(){
  const [page,go]=useState('home'),[s,set]=useState(),[notice,note]=useState(''),[wait,lock]=useState(false),[off,stop]=useState(false);
  useEffect(()=>{if(off)return;let live=true;const tick=()=>request('/local/state',{}).then(x=>live&&set(x)).catch(()=>live&&note('未连接本机服务，请重新启动'));tick();const id=setInterval(tick,3000);return()=>{live=false;clearInterval(id)}},[off]);
  async function run(action,data={},msg=''){
    lock(true);note('');
    try{const result=await request('/local/'+action,data);if(action==='stop'||action==='restore')stop(true);else set(result);note(msg);return true}
    catch(e){note(e.message);return false}finally{lock(false)}
  }
  if(off)return <article>魂核已停止，可以关闭此页。</article>;
  if(!s)return <article>{notice||'正在读取存档…'}</article>;
  const Old=window.__SOUL__.components[page],Page={trajectory:Trajectory,backups:Backups,rates:Rates,home:Home,chat:Chat,ownerChat:Chat,visitorChat:Social,groupChat:Social,probeLog:Chat,settings:Settings,generate:Generate,events:Events}[page];
  return <div className="layout"><aside><header>◈　魂核 <small>V{releaseVersion}</small></header><div className="profile">{'社区测试版'}</div>
    {groups.map(([title,g])=><nav key={title}><small>{title}</small>{Object.entries(g).map(([k,label])=><button key={k} aria-current={page===k} onClick={()=>{go(k);note('');window.scrollTo(0,0)}}>{label}{k==='desk'?'　'+s.drafts.length:k==='trajectory'&&s.trajectory?.draft?'　待审':''}</button>)}</nav>)}
    <button onClick={()=>confirm('停止本档后台任务和本机服务？')&&run('stop')}>停止服务</button></aside>
    <main><div className="top"><div><small>{s.date}　{s.time}　{s.activity||'自由活动'}</small><h1>{names[page]}</h1></div><div className="status">QQ {s.qq}　·　{wait||s.busy?'处理中…':s.probe.phase==='quiet'?'探针夜间静默':s.probe.phase==='countdown'?'探针 '+Math.ceil(Math.max(s.probe.remainingMs,s.outreach.remainingMs)/1000)+'s':'探针暂停'}</div></div>
    {(notice||s.lastError)&&<div role="status">
      {notice&&notice!==s.lastError&&<div>{notice}</div>}
      {s.lastError&&<div className="row"><span>最近一次错误 · {s.lastError}</span>
        <button disabled={wait} onClick={()=>run('dismissError',{id:s.errorId})}>知道了</button></div>}
    </div>}
    {s.updates.available&&!s.updates.skipped&&<article className="row" role="status">
      <strong>可更新至 v{s.updates.latest.version}{s.updates.latest.preview?' 预发布版':''}</strong>
      <UpdateLink u={s.updates}/><button onClick={()=>run('updateSettings',{skip:s.updates.latest.version})}>跳过此版</button>
    </article>}
    {page==='friends'&&s.address&&<AddressCard key={s.settings.owner+'/'+s.address.revision} {...{s,run,go}}/>}
    {page==='persona'&&<SocialCard {...{s,go}}/>}
    {['chat','ownerChat','calendar','probe'].includes(page)&&<HelpRequest {...{s,run}}/>}
    {['calendar','probe'].includes(page)&&<FeedbackQueue {...{s,run}}/>}
    {page==='probe'&&<Outreach {...{s,run}}/>}
    <Boundary key={page}>{Old?<div className="cg-panel">{['creation','voice'].includes(page)&&<p>仅配置与查看。独立版未启动创作、语音后台。</p>}<Old active/></div>:<fieldset disabled={wait}>
      {page==='importer'?<Importer request={request} s={s}/>:Page?<Page {...{s,run,go,request,page}}/>:<>{!s.drafts.length&&<article>暂无待审内容。生成草稿或在对话中约定一件事。</article>}{s.drafts.map(d=><Draft key={d.id} {...{d,run}}/>)}<article><h2>处理记录</h2>{s.log.map(l=><p key={l.id}>{when(l.at)}　{types[l.kind]} · {l.date}　{l.action==='approve'?'已入账':'已驳回'}</p>)}</article></>}
    </fieldset>}</Boundary></main></div>
}
createRoot(document.getElementById('root')).render(<App/>);


