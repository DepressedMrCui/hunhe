import '../mcp/panel-loader-shim.js';
import '../companion-gate/client/index.js';
import '../companion-gate/client/panel.css';
import './desk.css';
import {defaults as routeDefaults} from './routes.mjs';
import {Rates,StoryEditor} from './editors.jsx';
import {Trajectory} from './trajectory.jsx';
import {Importer} from './importer.jsx';
import {Injections} from './injections.jsx';
import {releaseVersion,releasePage,channel,pluginTag} from './version.mjs';
import React,{useState,useEffect,useRef} from 'react';
import {createRoot} from 'react-dom/client';
import {tagPattern,faceIcon} from './stickers.mjs';

const groups=[
 ['运行',{home:'运行总览',settings:'连接设置',backups:'存档快照'}],
 ['消息窗口',{chat:'本地对话',ownerChat:'主人私聊',visitorChat:'访客私聊',groupChat:'群聊',probeLog:'探针记录',injections:'对话注入明细'}],
 ['生成与审核',{importer:'角色导入',trajectory:'人生轨迹',generate:'生成草稿',desk:'人工审核'}],
 ['手动调试',{rates:'曲线与日型',pressure:'数值与压力',history:'状态历史',life:'日程编辑',events:'事件参数',probe:'探针参数',bond:'好感与性格'}],
 ['人物与生活',{persona:'人格卡',calendar:'待办与约定',memory:'记忆召回','memory-graph':'记忆管理',friends:'友人账',creation:'作品与创作',voice:'语音设置'}]
];
const names=Object.assign({},...groups.map(g=>g[1]));
const types={types:'日型与偏移',items:'每日时段',stories:'随机故事',milestones:'补排里程碑',review:'今日复盘',memory:'长期记忆',task:'约定'};
const fmt=x=>JSON.stringify(x,null,2);
const when=t=>new Date(t).toLocaleString('zh-CN',{hour12:false});
async function request(path,data,method='POST'){
  const r=await fetch(path,{method,headers:{'Content-Type':'application/json','X-Companion-UI':'1'},body:data&&JSON.stringify(data)});
  const j=await r.json();
  if(!r.ok)throw Error(j.error||'请求失败');
  if(path==='/local/state'&&j.updates?.channel!==channel)throw Error('端口连接到了其他版本，请检查 Antigravity 插件服务。');
  return j;
}
function Fields({values,set,items}){
  return <div className="fields">{items.map(([key,label,type='text',placeholder=''])=><label key={key}>{label}<input placeholder={placeholder} type={type} autoComplete="off" step="any" value={values[key]??''} onChange={e=>set({...values,[key]:type==='number'?(key==='priceCached'&&!e.target.value?null:Number(e.target.value)):e.target.value})}/></label>)}</div>
}
const wakeLabels={at:'@ 角色',poke:'戳一戳',name:'叫名字',keyword:'关键词',image:'图片或表情包'};
function GroupWake({value,run}){
  const [draft,set]=useState(value);
  const toggle=(key,label)=><label key={key}><input type="checkbox" checked={draft[key]}
    onChange={e=>set({...draft,[key]:e.target.checked})}/> {label}</label>;
  const enabled=Object.keys(wakeLabels).filter(k=>draft[k]);
  return <article className="wake-settings">
    <div className="row"><h2>群聊唤醒</h2><span className="status">{!enabled.length?'群聊静默':draft.only?'仅唤醒':'允许一次追问'}</span></div>
    {toggle('only','仅在被唤醒时回应')}
    <p>{draft.only?'普通群消息不送给模型。被唤醒后也会判断是否需要接话。':'被唤醒并回复后，90 秒内只额外判断同群、同一人的一次直接追问、引用或问号等标点回应，其他闲聊跳过。'}</p>
    <div className="row">{Object.entries(wakeLabels).map(([k,label])=>toggle(k,label))}</div>
    <div className="fields">
      <label>名字与昵称<input value={draft.names} disabled={!draft.name} onChange={e=>set({...draft,names:e.target.value})} placeholder="鲸鲸、小鲸鱼"/></label>
      <label>唤醒关键词<input value={draft.keywords} disabled={!draft.keyword} onChange={e=>set({...draft,keywords:e.target.value})} placeholder="例如：鲸鲸帮忙、呼叫小助手"/></label>
    </div>
    <p>{enabled.length?'多个词用空格、逗号或顿号分隔。只匹配文字正文，戳一戳每群冷却 30 秒。':'全部关闭后，角色不会在群里回复。'} 仅对允许的群生效，不影响私聊。</p>
    {draft.image&&<p>需同时开启访客与群聊识图。未点名的图片或表情包也会交给模型判断，可能产生费用。每群 15 秒最多触发一次，与角色无关时保持安静。</p>}
    <div className="row"><button className="primary" disabled={JSON.stringify(value)===JSON.stringify(draft)}
      onClick={()=>run('groupWake',draft,'群聊唤醒设置已生效')}>保存唤醒设置</button><small>单独保存，立即生效，无需重连 QQ。</small></div>
  </article>;
}
function Settings({s,run}){
  const [v,set]=useState(()=>({...s.settings,routes:s.settings.routes??routeDefaults}));
  const cleared=values=>({...values,key:'',token:'',visionKey:'',routes:Object.fromEntries(
    Object.entries(values.routes??routeDefaults).map(([id,r])=>[id,{...r,key:''}]))});
  const channels=[['logic','逻辑判断 · DeepSeek','决定是否联系主人、何时休息、分享事件和表达要点，处理每日复盘。'],
    ['story','剧情生成 · Gemini','生成日型、时段、故事、职业里程碑和月记。中转服务请填 OpenAI 兼容地址。']];
  const unsavedQQ=!!v.token||['qqUrl','owner','groups','visitors','visitorWhitelist'].some(k=>v[k]!==s.settings[k]);
  const unsavedChat=!!v.key?.trim()||v.url!==s.settings.url||v.model!==s.settings.model;
  const applyAntigravityAll=()=>{
    const ag={url:'antigravity://window',model:'antigravity',key:'',priceIn:0,priceOut:0,priceCached:null};
    set({
      ...v,
      ...ag,
      visionMode:'chat',
      routes:{
        logic:{...v.routes.logic,...ag,temperature:0.2},
        story:{...v.routes.story,...ag,temperature:0.85},
      },
    });
  };
  const agWins=s.settings.agWindows??{};
  return <><article>
    <div className="row"><h2>Antigravity 官方订阅窗口模式</h2><span className="status">{s.settings.agAvailable?'Sidecar 已在线':'未在 Sidecar 中'}</span></div>
    <p>可将聊天、逻辑判断（探针/复盘）和剧情生成直接嫁接到 Antigravity 独立隔离窗口，使用你的官方订阅额度（免填 API Key），图片直接通过隔离只读目录交给内置模型原生识图。点击下方按钮填入后，再点页面底部的「保存全部配置」生效。</p>
    <div className="row">
      <button type="button" className="primary" onClick={applyAntigravityAll}>一键填入 Antigravity 订阅窗口（全通道）</button>
      {Object.entries(agWins).map(([lane,info])=>info?.conversationId&&<button key={lane} type="button" onClick={()=>run('rotateWindow',{lane},'已轮换 '+lane+' 的 Antigravity 窗口')}>
        轮换 {lane}（{info.calls||0}轮 · {info.conversationId.slice(0,8)}）
      </button>)}
    </div>
    </article><article><h2>聊天与表达</h2><p>负责本地和 QQ 唤醒、角色口吻、创作接话与主动消息措辞。支持 antigravity://window 或任意 OpenAI 兼容聊天接口。远端推理会发送人格、近期对话、召回记忆与日历片段。连接测试仅发送测试指令。</p>
    <Fields values={v} set={set} items={[['url','接口根地址（含 /v1）'],['model','模型 ID'],['key','API Key · 仅本次运行','password',s.settings.hasKey?'已设置，留空沿用':'本地模型可留空'],['temperature','温度 · 0–2','number'],['window','上下文窗口 · Token','number'],['priceIn','每百万输入 Token 单价 / 元','number'],['priceCached','每百万缓存读取 Token 单价 / 元','number','留空沿用输入价'],['priceOut','每百万输出 Token 单价 / 元','number']]}/>
    <p>窗口默认 32,768，请按实际模型修改。聊天和探针超过 70% 时精简至约 60%，其他任务超过 30% 时精简至约 20%。保留当前消息、事件约定和结算依据。留空缓存单价或接口未报告命中时按普通输入估算。</p>
    </article>
    {channels.map(([id,title,summary])=>{
      const row=v.routes[id],status=s.settings.routeStatus?.[id],saved=s.settings.routes?.[id];
      const changed=!saved||!!row.key?.trim()||Object.keys(routeDefaults[id]).some(k=>row[k]!==saved[k]);
      const update=next=>set({...v,routes:{...v.routes,[id]:next}});
      return <article key={id}>
        <div className="row"><h2>{title}</h2><span className="status">{changed?'待保存':status?.problem||'已配置'}</span></div>
        <p>{summary}</p>
        <Fields values={row} set={update} items={[['url','接口根地址或 /chat/completions'],['model','模型 ID'],['key','独立 API Key · 仅本次运行','password',status?.hasKey&&row.url===saved?.url?'已设置，留空沿用':'填对应服务的密钥']]}/>
        <details><summary>温度、上下文与计费</summary>
          <Fields values={row} set={update} items={[['temperature','温度 · 0–2','number'],['window','上下文窗口 · Token','number'],['priceIn','每百万输入 Token 单价 / 元','number'],['priceCached','缓存读取单价 / 元','number','留空沿用输入价'],['priceOut','每百万输出 Token 单价 / 元','number']]}/>
        </details>
        <div className="row"><button disabled={changed||!!status?.problem} onClick={()=>run('test',{route:id},title+' 测试通过')}>测试{title.split(' · ')[0]}接口</button></div>
      </article>;
    })}
    <article><div className="row"><button className="primary" onClick={async()=>{
      if(await run('routes',v.routes,'独立模型设置已保存，QQ 保持连接'))set({...v,routes:cleared(v).routes});
    }}>保存逻辑与剧情接口</button><small>不改聊天模型，不断开 QQ。密钥仅本次运行有效。</small></div>
    <p>普通私聊保持一次聊天请求，含当轮评分和记忆提议。主动消息仅限主人。逻辑模型接收角色状态、记忆、活动和联系记录。决定找主人时，聊天模型只收到本轮话题、相关事件和表达背景。剧情模型接收排期或月记资料。独立接口缺失时对应任务会停止。</p>
    {!s.settings.routes&&<p>当前为旧版共用配置。保存后启用独立接口。</p>}
    </article><article className="input-modes"><h2>图片与表情 · 语音接收</h2>
    <label>识图方式
      <select value={v.visionMode} onChange={e=>set({...v,visionMode:e.target.value})}>
        <option value="chat">聊天模型直接识图</option>
        <option value="separate">独立看图模型</option>
        <option value="off">关闭识图</option>
      </select>
    </label>
    <p>{v.visionMode==='chat'?'原图和本轮对话一起发给 '+v.model+'，不再调用独立看图模型。图片用量以模型实报为准。':
      v.visionMode==='off'?'图片仅在本机预览。明确要求创作时仍可作为参考图。':'每轮先让独立模型看图，聊天模型只收到描述。独立看图费用另计，模型 ID 留空时关闭。'}</p>
    {v.visionMode!=='off'&&<p>识图开启的会话中，回复消息时也会读取同一会话的引用图。引用图只供看图理解，试穿和入柜请直接发图。</p>}
    {v.visionMode==='separate'&&<>
    <Fields values={v} set={set} items={[['visionModel','看图模型 ID','text','留空关闭'],['visionUrl','看图接口根地址（含 /v1）','text','留空沿用聊天接口'],['visionKey','看图密钥 · 仅本次运行','password',s.settings.hasVisionKey?'已设置，留空沿用':'独立接口请单独填写']]}/>
    </>}
    <label className="mode-check"><input type="checkbox" disabled={v.visionMode==='off'} checked={v.visionPublic} onChange={e=>set({...v,visionPublic:e.target.checked})}/> 访客与群聊也按所选方式识图（含主人在群里发的图片）</label>
    <label className="mode-check"><input type="checkbox" checked={v.voiceInput} onChange={e=>set({...v,voiceInput:e.target.checked})}/> 接收主人的 QQ 私聊语音</label>
    <p>先用 QQ 转写。{s.voice?.offline?'转写失败时，用本机 Whisper 离线识别（最长 65 秒）。':'当前未配置本机离线识别。'}与 10 秒内的图文合并，聊天模型只收到文字。群聊和访客不转写。试穿、生图和指定入柜请打字确认。</p>
    <div className="row">
      <button disabled={['visionMode','visionPublic','voiceInput'].every(k=>v[k]===s.settings[k])||unsavedChat||!!v.visionKey||v.visionUrl!==s.settings.visionUrl||v.visionModel!==s.settings.visionModel}
        onClick={()=>run('inputModes',{visionMode:v.visionMode,visionPublic:v.visionPublic,voiceInput:v.voiceInput},'已应用识图和语音接收设置，QQ 连接与自动任务保持不变')}>应用识图和语音接收</button>
      <small>无需重连 QQ。修改模型或密钥请用下方「保存全部配置」。</small>
    </div>
    <details><summary>表情包使用规则</summary><p>只有强烈情绪才可发表情，发过后至少间隔 6 条回复。优先读取当前档 stickers 文件夹里的同名图片，例如 盯.png。没有匹配文件时使用内置 QQ 表情。单张上限 8 MiB。</p></details>
    </article><article><h2>QQ 连接 · OneBot v11</h2>
    <p>NeroNet 非官方适配。选择本机正向 WebSocket、Universal 角色、数组消息，端口和令牌以该节点为准。保存后先做只读检测，仅查询登录账号和在线状态。</p>
    <p>默认仅回复主人私聊。请先退出同账号旧桥。定时主动发送仅限主人私聊，需单独开启。</p>
    <strong>{s.qq}　{s.bridge?.account&&'机器人 QQ '+s.bridge.account}</strong><p>{s.bridge?.detail}</p>
    <Fields values={v} set={set} items={[['qqUrl','本机正向 WebSocket'],['owner','主人 QQ 号'],['token','WS 令牌 · 仅本次运行','password',s.settings.hasToken?'已设置，留空沿用':'可留空']]}/>
    <p>启用节点认证时，每次重启魂核后需重新填写 WS 令牌并保存。未启用认证可留空。{s.settings.hasToken?'本次运行已设置令牌。':'本次运行尚未设置令牌。'}</p>
    </article><article><h2>多人测试 · 主人与群友</h2>
    <label><input type="checkbox" checked={v.visitors} onChange={e=>set({...v,visitors:e.target.checked})}/> 允许白名单访客私聊</label>
    <label>访客私聊白名单（QQ 号）
      <textarea rows={3} placeholder="每行一个 QQ 号，也可用空格、逗号或顿号分隔" value={v.visitorWhitelist??''}
        onChange={e=>set({...v,visitorWhitelist:e.target.value})}/>
    </label>
    <p>名单留空时不回复任何访客。主人无需加入。群临时私聊还须来自下方允许的群。修改后请保存配置并重新连接 QQ。</p>
    <Fields values={v} set={set} items={[['groups','允许的群号 · 留空关闭群聊','text','多个群号用空格分隔']]}/>
    <p>群内发言不受访客私聊白名单限制。唤醒方式在下方「群聊唤醒」中单独设置。</p>
    <label>公开人设 · 仅填写可以告诉访客和群友的内容<textarea rows={3} maxLength={500} placeholder="可写角色名、职业等。口吻自动跟随当前性格包。" value={v.publicProfile} onChange={e=>set({...v,publicProfile:e.target.value})}/></label>
    <p>仅被动回复。主人在群里沿用私聊语气，其他人按友人账评价选择人格卡的三栏口吻。公开人设、相应性格规则和本窗口近期消息会发往模型并消耗额度，聊天记录保存在本机。请先征得参与者同意。</p>
    <p>保存全部配置会停止自动任务并断开 QQ。地址变更需重填相应密钥。</p>
    <div className="row"><button className="primary" onClick={async()=>{const saved=await run('configure',v,'配置已保存');if(saved)set(cleared(saved.settings))}}>保存全部配置</button>
    <button disabled={unsavedChat||s.settings.chatKeyMissing} onClick={()=>run('test',{},'聊天模型测试通过')}>测试已保存模型</button>
    <button disabled={s.bridge?.active||unsavedQQ} onClick={()=>run('checkQQ')}>只读检测 QQ</button>
    {!s.bridge?.active&&<button disabled={unsavedQQ} onClick={()=>run('connectWorks')}>连接 QQ 仅发送作品</button>}
    <button disabled={!s.bridge?.active&&(unsavedQQ||unsavedChat||s.settings.chatKeyMissing)} onClick={()=>run(s.bridge?.active?'disconnect':'connect')}>{s.bridge?.active?'断开 QQ':'连接 QQ 并自动回复'}</button>
    {unsavedQQ&&<small>QQ 设置有改动，请先保存全部配置，再检测或连接。</small>}
    {unsavedChat&&<small>聊天设置有改动，请先保存配置，再测试或连接 QQ。</small>}
    <button onClick={()=>run('configure',{...s.settings,clear:true},'会话密钥已清除').then(ok=>ok&&set(cleared(s.settings)))}>清除密钥</button></div></article>
    <GroupWake key={JSON.stringify(s.groupWake)} value={s.groupWake} run={run}/></>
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
    <p>这里只显示原问题和触发条件。到期后可在聊天中提起，也可由下次符合条件的探针判断是否回访。取消回访会保留原待办。</p>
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
    <div className="row">{[['automatic','定时探针'],['routeQQ','主动发往 QQ'],['daily','定时生成复盘草稿']].map(([k,label])=><label key={k}><input type="checkbox" disabled={(!!s.settings.routeStatus?.logic.problem||s.settings.chatKeyMissing&&(k!=='daily'||!s.settings.routes))&&!s[k]} checked={s[k]} onChange={e=>run('switch',{automatic:s.automatic,routeQQ:s.routeQQ,daily:s.daily,[k]:e.target.checked})}/>{label}</label>)}
    <button disabled={s.settings.chatKeyMissing||!!s.settings.routeStatus?.logic.problem||!!s.outreach.remainingMs} onClick={()=>run('probe',{},'请查看探针记录')}>手动探测一次</button>{!!s.outreach.remainingMs&&<small>主动联系冷却约 {Math.ceil(s.outreach.remainingMs/60000)} 分钟</small>}</div></article>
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
  return <a href={src} target="_blank" rel="noopener noreferrer">{item.quoted&&<small>引用图</small>}<img src={src} alt={item.label} onError={()=>expire(true)}/></a>
}
function MessageBody({m}){
  let text=m.text;
  if(m.role==='assistant')text=text.replace(tagPattern,(_,name,num)=>m.images?.length?'':faceIcon(name?.trim(),num)||'🙂');
  else {
    text=text.replace(/\[表情(\d{1,5})\]/g,(tag,num)=>faceIcon(null,num)||tag);
    if(m.images?.length)text=text.replace(/\[(图片|表情包)( · [^\]]*)?\]/g,'');
  }
  return <div>{text}{m.images?.map((item,i)=><Picture key={(item.id||'')+i} item={item}/>)}
    {m.visual&&<details><summary>{m.visual.startsWith('聊天模型直接识图')?'聊天模型直接识图':m.visual.includes('可读取 ')?'查看识图结果':m.visual.includes('未启用')?'未开启看图':'图片未能识别'}</summary><small>{m.visual}</small></details>}</div>
}
function Messages({rows,empty,inspect,ids}){
  const ref=useRef();
  useEffect(()=>{ref.current.scrollTop=ref.current.scrollHeight},[rows.at(-1)?.at]);
  return <div className="messages" ref={ref}>{rows.length?rows.map((m,i)=><div key={i} className={m.role}>
    <small>{m.peer?(m.name||'访客')+' · '+m.peer:m.channel||'角色'}{m.attitude&&' · '+m.attitude} · {when(m.at)}{m.failed?' · 未确认回复':''}</small>
    {m.transcripts?.length>0&&<small>　语音识别 · {m.transcripts.join('、')}</small>}
    {m.audio&&<small>　语音 · {(m.audio.durationMs/1000).toFixed(1)} 秒 · {m.audio.engine}　以下为朗读内容</small>}
    <MessageBody m={m}/>
    {inspect&&m.role==='assistant'&&ids?.includes(m.turnId)&&<button className="trace-link" onClick={()=>inspect(m.turnId)}>查看本轮注入 ↗</button>}
    </div>):<p>{empty}</p>}</div>
}
function Social({s,page,go,run}){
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
  const visitors=s.settings.visitorWhitelist?.split(' ').filter(Boolean)??[];
  const current=data?.rooms.find(r=>r.id===id);
  return <><article>
    <div className="row"><strong>{group?'主人 · '+s.stage+'　群友 · 二级':'访客 · 二级'}</strong><span className="status">仅被动回复</span>
      <button onClick={()=>go('settings')}>连接设置</button><button onClick={()=>go('persona')}>社区性格</button><button onClick={()=>go('friends')}>友人账</button></div>
    <p>{group?'仅参考本群最近 30 条有效消息和当前发言人与角色最近 10 轮问答。主人在群里沿用私聊语气。':'每位访客单独记录。临时私聊按来源群另开窗口。'} 友人账评价决定二级口吻。此处仅查看，回复由 QQ 来信触发。</p>
    {error&&<p role="alert">{error}</p>}
    {group&&<details><summary>最近群聊唤醒 · {s.bridge.groupRecovery?'已启用本机漏收核对':'实时接收'}</summary>
      {!s.bridge.groupLog?.length&&<p>本次连接还没有触发群聊唤醒。</p>}
      {s.bridge.groupLog?.map((x,i)=><p key={i}>{when(x.at)}　群 {x.group}　{wakeLabels[x.reason]??(x.reason==='react'?'标点回应':'追问')}　{x.recovered?'补收 · ':''}{x.status}</p>)}
    </details>}
    {!!data?.rooms.length&&<label>{group?'选择群聊':'选择访客'}　<select value={id} onChange={e=>select(e.target.value)}>
      {data.rooms.map(r=><option key={r.id} value={r.id}>{group?'群 ':'QQ '}{r.target}{r.group?' · 临时群 '+r.group:''} · 接收账号 {r.account}</option>)}
    </select></label>}
    {!group&&<p>{!s.settings.visitors?'访客私聊已关闭。':!visitors.length?'白名单为空，不回复访客私聊。':
      current&&!visitors.includes(current.target)?'该访客不在白名单中，仅保留历史记录。':
      current?.group&&!s.settings.groups.split(' ').includes(current.group)?'来源群未开放，仅保留历史记录。':
      '仅回复白名单内的访客。'} 可在「连接设置」修改白名单。</p>}
    {data&&data.selected===id&&<Messages key={id} rows={data.messages}/>}
    {data&&!data.rooms.length&&<p>{group?(s.settings.groups?'暂无群聊回复记录。':'群聊已关闭，在连接设置填写允许的群号。'):'暂无访客私聊记录。'}</p>}
  </article>
    {group&&<GroupWake key={JSON.stringify(s.groupWake)} value={s.groupWake} run={run}/>}</>
}
function Chat({s,run,go,page,generation,inspect}){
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
    {probe&&s.probeStories&&<div className="row">
      <span>TA 此刻在{s.activity||'自由活动'} · {!s.probeStories.count?'今天没有随机好坏事':
        s.probeStories.enabled?'今天有 '+s.probeStories.count+' 件随机好坏事':'今日故事尚未启用'}</span>
      {!s.probeStories.count?<button onClick={()=>{
        generation[1](prev=>({date:s.date,count:1,hint:'',setting:'',...prev,kind:'stories'}));go('generate');
      }}>去生成随机故事</button>:
        <button onClick={()=>go('life')}>查看日程</button>}
    </div>}
    {page==='ownerChat'&&<div className="row"><small>{s.settings.voiceInput?(s.voice?.offline?'语音接收 · QQ 与本机 Whisper':'语音接收 · QQ 转写'):'语音接收已关闭'}　{!s.voice?.enabled?'语音回复已关闭':s.voice.spontaneous?'可点播语音 · 允许她自主选择':'语音按需点播 · 私聊说「发条语音」'}</small><button onClick={()=>go('voice')}>语音设置与试听</button></div>}
    {!probe&&s.address?.name&&<button onClick={()=>go('friends')}>友人账 · 她叫你「{s.address.name}」</button>}
    <Messages inspect={inspect} ids={s.injectionIds} rows={local?s.messages:s.windows[probe?'probe':'owner']} empty={local?'先保存模型配置，再发一条本地消息。':probe?'暂无探针决策。':'暂无主人 QQ 私聊。请在连接设置中保存主人账号并连接 QQ。'}/>
    {local&&<><form className="row" onSubmit={async e=>{e.preventDefault();if(await run('chat',{text,image})){set('');picture('');warn('')}}}>
      <label className="pick-image">选图<input hidden type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={e=>{attach(e.target.files[0]);e.target.value=''}}/></label>
      <input style={{flex:1}} placeholder="本地对话，可粘贴图片，不转发到 QQ" value={text} onChange={e=>set(e.target.value)} required={!image} onPaste={e=>{if(e.clipboardData.files.length){e.preventDefault();attach(e.clipboardData.files[0])}}}/>
      <button className="primary">发送</button></form>
      {image&&<div className="row"><img style={{maxHeight:96,maxWidth:160}} src={image} alt="待发图片"/><button onClick={()=>picture('')}>移除图片</button></div>}
      {error&&<p role="alert">{error}</p>}</>}
  </article>{(local||probe)&&<Controls {...{s,run}}/>}</>
}
function Generate({s,run,generation}){
  const [saved,set]=generation;
  const v=saved??{kind:'types',date:s.date,count:1,hint:'',setting:''};
  return <article><h2>生成生活内容</h2><p>换设定后，依次生成并审核日型、每日时段、随机故事。有成长方向时，每日时段可附里程碑。先审核时段，再逐条审核职业任务，最后排随机故事。已有日程可以只补里程碑。</p>
    <div className="row">{Object.entries(types).slice(0,5).map(([k,t])=><button className={v.kind===k?'primary':''} key={k} onClick={()=>set({...v,kind:k})}>{t}</button>)}</div>
    {v.kind==='review'?<p>使用今天的互动、曲线与事件判定生成日报。批准后结算好感度，每天仅一次。</p>:<>
    <Fields values={v} set={set} items={[['date','开始日期','date'],['count','天数 · 1–31','number']]}/>
    <label>本次世界观与角色身份<textarea rows="3" placeholder="例如，现代奇幻异世界的魔法大学学生，周三有结界实训，周末社团观星。" value={v.setting} onChange={e=>set({...v,setting:e.target.value})}/></label>
    <small>默认参考人格卡与人生轨迹。这里的设定优先用于本次排期，切换到人工审核后仍保留，刷新即清空，不改写人格卡。</small>
    <label>补充要求<textarea rows="3" placeholder="例如，保留下午的约定，忙碌后留出恢复时间" value={v.hint} onChange={e=>set({...v,hint:e.target.value})}/></label>
    {v.kind==='milestones'?<p>只读取选定范围内已排的活动，调用一次模型，不改原日程。首周优先安排第一个互动节点，相隔至少 4 天，连续 31 天最多 4 个。恢复日和不方便交流的时段留空。</p>:<p>每 4 天一批，约 {Math.ceil(v.count/4)} 次模型调用。中途失败时，已生成批次仍可审核。</p>}</>}
    {s.settings.routeStatus?.[v.kind==='review'?'logic':'story']?.problem&&<p role="alert">{v.kind==='review'?'逻辑判断':'剧情生成'} · {s.settings.routeStatus[v.kind==='review'?'logic':'story'].problem}，请到连接设置补全。</p>}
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
  return <article><small>{when(d.at)} 生成　{d.origin}</small><h2>{d.kind==='task'?({user:'用户相关',self:'角色自主',bond:'每日好感',career:'职业任务'})[d.source??'user']:types[d.kind]} · {d.date}{d.dates?.length>1?' 至 '+d.dates.at(-1):''}</h2>
    {d.warnings?.map((w,i)=><p role="alert" key={i}>生成时提示 · {w}</p>)}
    {!!d.calendar?.length&&<details><summary>生成时的日历与关联 ID</summary><pre>{fmt(d.calendar)}</pre></details>}
    {d.origin==='日程里程碑'&&<p>批准后加入「待办与约定」。到时可商量这一步，完成与否另按实际结果记录。</p>}
    {d.kind==='items'&&Array.isArray(parsed)&&parsed.some(r=>r?.milestone)&&<p>含职业里程碑。批准时段后，里程碑将单独送审。</p>}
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
    {x.directImages>0&&<p>聊天模型直看 {x.directImages} 张图片，发送前的估算仅含文字。</p>}
    <strong>最近一次 · {types[x.kind]??({vision:'看图',monthly:'月记',chat:'对话',visitor:'访客私聊',group:'群聊',probe:'探针',decision:'探针决策',expression:'主动措辞',testLogic:'逻辑测试',testStory:'剧情测试',test:'连接测试'})[x.kind]} · {x.model}</strong>
    <p>输入估算 {x.before} → {x.estimated} / {x.window} · {percent(x.estimated)}<br/>
      {x.reported?'实报输入 '+x.input+' · '+percent(x.input)+'，输出 '+x.output:'用量未完整报告'}　{x.cached===null?'未报告缓存':'缓存命中 '+x.cached}</p>
    {x.silent?<p>本次群聊未通过回应判断，已保持安静。</p>:x.plainText&&<p>模型直接返回了纯文本，已按聊天回复处理。</p>}
    {!!x.cuts.length&&<p>本次精简了{x.cuts.join('、')}</p>}
    {x.groupCount!=null?<p>本群近期 {x.groupCount} 条，当前发言人往来 {x.peerTurns} 轮，其中 {x.sharedTurns} 轮与群记录重合。去重后共 {x.historyCount} 条。</p>:
      x.historyCount!=null&&<p>本次带入历史 {x.historyCount} 条，记忆 {x.memoryCount} 条。{x.kind==='probe'?'探针仅查看已发出的消息。':''}</p>}
    {ratio>x.window*(x.threshold??30)/100&&<p role="alert">输入仍超过 {x.threshold??30}%，建议检查人格长度、生成批次和窗口设置。</p>}
  </>;
}
function UpdateLink({u}){
  const tag=u.available?u.latest.tag:pluginTag(releaseVersion);
  return <a href={releasePage+'/tag/'+tag} target="_blank" rel="noopener noreferrer">查看 Antigravity 插件发布页 ↗</a>
}
function Updates({u,run}){
  const set=patch=>run('updateSettings',patch);
  const result=u.available?'发现 v'+u.latest.version+(u.latest.preview?' 预发布版':'')+(u.skipped?'（已跳过）':''):
    u.latest?'没有更高版本':u.checked?'没有匹配的 Antigravity 插件包':'尚未检查';
  return <article><h2>Antigravity 插件更新 · v{u.current}</h2>
    <div className="row">
      <label><input type="checkbox" checked={u.auto} onChange={e=>set({auto:e.target.checked})}/> 自动检查更新</label>
      <label><input type="checkbox" checked={u.previews} onChange={e=>set({previews:e.target.checked})}/> 包括预发布版</label>
      <button disabled={u.checking} onClick={()=>run('checkUpdates')}>{u.checking?'正在检查…':'立即检查'}</button>
      <UpdateLink u={u}/>
    </div>
    <p role="status">{u.error?u.error+(u.checked?' 以下为上次检查结果。':''):''} {result}　{u.checked?when(u.checked):''}</p>
    {u.available&&<button onClick={()=>set({skip:u.skipped?null:u.latest.version})}>{u.skipped?'恢复此版本提醒':'跳过此版本'}</button>}
    <p>每 24 小时检查一次，只提示带 -ag 版本号且附有对应插件包的 GitHub Release。不会发送存档、密钥或聊天内容，也不会自行下载和安装。</p>
    <details><summary>如何保留存档升级</summary><p>先备份插件数据目录并停止旧服务。下载对应的 antigravity-oss.zip，在新目录解压后运行 npm ci 和 npm run deploy，再重启 Antigravity。插件沿用原数据目录。请勿用 Windows 便携版覆盖插件。</p></details>
  </article>
}
function Home({s,run,go}){
  const u=s.settings.usage,drivers=['基础曲线','日程活动','生活事件','互动反馈','压力调整','手动校正'];
  return <><div className="metrics">{[['心情',s.snapshot.mood,'当前 / 100'],['精力',s.snapshot.energy,'当前 / 100'],['长期好感',s.score,s.stage],['待审核',s.drafts.length,'点击查看草稿']].map(([k,v,t],i)=><button key={k} onClick={()=>go(['pressure','pressure','bond','desk'][i])}>{k}<b>{v}</b><small>{t}</small></button>)}</div>
    <div className="columns"><article><h2>状态来源</h2><table><thead><tr><th>影响项</th><th>心情</th><th>精力</th></tr></thead><tbody>{s.snapshot.drivers.map((d,i)=><tr key={i}><td>{drivers[i]}</td><td>{d.mood}</td><td>{d.energy}</td></tr>)}</tbody></table></article>
    <article><h2>本档模型用量</h2><p>聊天　{s.settings.model||'未配置'}</p>{s.settings.routes&&<><p>逻辑　{s.settings.routes.logic.model||'未配置'}　{ s.settings.routeStatus.logic.problem}</p><p>剧情　{s.settings.routes.story.model||'未配置'}　{s.settings.routeStatus.story.problem}</p></>}<strong>{u.calls} 次调用</strong><p>输入 {u.input.toLocaleString()} · 输出 {u.output.toLocaleString()}</p><p>{u.cost||s.settings.priceIn||s.settings.priceOut||s.settings.priceCached?'仅按已填单价估算 ¥'+u.cost.toFixed(4):'未设置单价，暂不估算成本'} · {u.unknown} 次未完整报告用量</p><Budget usage={u}/><button onClick={()=>go('settings')}>连接设置</button></article></div>
    <Controls {...{s,run}}/><Updates u={s.updates} run={run}/><article><h2>调试顺序</h2><p>在「曲线与日型」检查每天作息，进入「数值与压力」调整增减倍率与状态。生成内容需经人工审核。切换页面前请保存修改。</p><div className="row">{['life','pressure','generate','chat'].map(k=><button key={k} onClick={()=>go(k)}>{names[k]}</button>)}</div></article></>
}
class Boundary extends React.Component{
  state={};static getDerivedStateFromError(e){return {error:e.message}}
  render(){return this.state.error?<article role="alert">{this.state.error}</article>:this.props.children}
}
function App(){
  const generation=useState(null);
  const [turnId,selectTurn]=useState('');
  function inspect(id){selectTurn(id);go('injections');note('');window.scrollTo(0,0)}
  const [page,go]=useState('home'),[s,set]=useState(),[notice,note]=useState(''),[wait,lock]=useState(false),[off,stop]=useState(false);
  useEffect(()=>{if(off)return;let live=true;const tick=()=>request('/local/state',{}).then(x=>live&&set(x)).catch(e=>live&&note(e.message.includes('其他版本')?e.message:'未连接本机服务，请重新启动'));tick();const id=setInterval(tick,3000);return()=>{live=false;clearInterval(id)}},[off]);
  async function run(action,data={},msg=''){
    lock(true);note('');
    try{const result=await request('/local/'+action,data);if(action==='stop'||action==='restore')stop(true);else set(result);note(msg);return action==='configure'?result:true}
    catch(e){note(e.message);return false}finally{lock(false)}
  }
  if(off)return <article>魂核已停止，可以关闭此页。</article>;
  if(!s)return <article>{notice||'正在读取存档…'}</article>;
  const Old=window.__SOUL__.components[page],Page={injections:Injections,trajectory:Trajectory,backups:Backups,rates:Rates,home:Home,chat:Chat,ownerChat:Chat,visitorChat:Social,groupChat:Social,probeLog:Chat,settings:Settings,generate:Generate,events:Events}[page];
  return <div className="layout"><aside><header>◈　魂核 <small>V{releaseVersion}</small></header><div className="profile">{'Antigravity 插件版'}</div>
    {groups.map(([title,g])=><nav key={title}><small>{title}</small>{Object.entries(g).map(([k,label])=><button key={k} aria-current={page===k} onClick={()=>{selectTurn('');go(k);note('');window.scrollTo(0,0)}}>{label}{k==='desk'?'　'+s.drafts.length:k==='trajectory'&&s.trajectory?.draft?'　待审':''}</button>)}</nav>)}
    <button onClick={()=>confirm('停止本档后台任务和本机服务？')&&run('stop')}>停止服务</button></aside>
    <main><div className="top"><div><small>{s.date}　{s.time}　{s.activity||'自由活动'}</small><h1>{names[page]}</h1></div><div className="status">QQ {s.qq}{s.bridge?.active&&s.bridge.worksOnly?'（仅发作品）':''}　·　{wait||s.busy?'处理中…':s.probe.phase==='quiet'?'探针夜间静默':s.probe.phase==='countdown'?'探针 '+Math.ceil(Math.max(s.probe.remainingMs,s.outreach.remainingMs)/1000)+'s':'探针暂停'}</div></div>
    {(s.settings.chatKeyMissing||s.settings.visionKeyMissing)&&<article className="row" role="status">
      <div><strong>本次运行需要补填密钥</strong>
        {s.settings.chatKeyMissing&&<div>聊天模型 {s.settings.model} 缺少 API Key。请填写并保存后再启用。</div>}
        {s.settings.visionKeyMissing&&<div>看图模型 {s.settings.visionModel} 缺少密钥，暂时无法识别图片。</div>}
        <small>密钥仅在本次运行有效，重启服务后需重新填写。</small>
      </div>
      {page!=='settings'&&<button onClick={()=>{go('settings');note('');window.scrollTo(0,0)}}>前往连接设置</button>}
    </article>}
    {(notice||s.lastError)&&<div role="status">
      {notice&&notice!==s.lastError&&<div>{notice}</div>}
      {s.lastError&&<div className="row"><span>最近一次错误 · {s.lastError}</span>
        <button disabled={wait} onClick={()=>run('dismissError',{id:s.errorId})}>知道了</button></div>}
    </div>}
    {s.updates.available&&!s.updates.skipped&&<article className="row" role="status">
      <strong>Antigravity 插件可更新至 v{s.updates.latest.version}{s.updates.latest.preview?' 预发布版':''}</strong>
      <UpdateLink u={s.updates}/><button onClick={()=>run('updateSettings',{skip:s.updates.latest.version})}>跳过此版</button>
    </article>}
    {page==='friends'&&s.address&&<AddressCard key={s.settings.owner+'/'+s.address.revision} {...{s,run,go}}/>}
    {page==='persona'&&<SocialCard {...{s,go}}/>}
    {['chat','ownerChat','calendar','probe'].includes(page)&&<HelpRequest {...{s,run}}/>}
    {['calendar','probe'].includes(page)&&<FeedbackQueue {...{s,run}}/>}
    {page==='probe'&&<Outreach {...{s,run}}/>}
    <Boundary key={page}>{Old?<div className="cg-panel"><Old active/></div>:<fieldset disabled={wait}>
      {page==='importer'?<Importer request={request} s={s}/>:Page?<Page {...{s,run,go,request,page,generation,inspect,turnId,selectTurn}}/>:<>{!s.drafts.length&&<article>暂无待审内容。生成草稿或在对话中约定一件事。</article>}{s.drafts.map(d=><Draft key={d.id} {...{d,run}}/>)}<article><h2>处理记录</h2>{s.log.map(l=><p key={l.id}>{when(l.at)}　{types[l.kind]} · {l.date}　{l.action==='approve'?'已入账':'已驳回'}</p>)}</article></>}
    </fieldset>}</Boundary></main></div>
}
createRoot(document.getElementById('root')).render(<App/>);


