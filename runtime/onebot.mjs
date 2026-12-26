import {recognizeRecords,localSpeechReady} from './voice-input.mjs';
import {groupRecovery} from './group-recovery.mjs';
import WebSocket from 'ws';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {dir,read} from './bootstrap.mjs';
import {outgoing,collectImages,collectVideos} from './media.mjs';
import {groupGate} from './group-wake.mjs';
import {atomicWriteJson as save} from '../companion-gate/host/ag-paths.js';

const validId=x=>['string','number'].includes(typeof x)&&/^[1-9]\d{4,11}$/.test(x);
function destination(msg,config,account){
  if(!validId(msg.user_id)||String(msg.user_id)===account)return;
  const peer=String(msg.user_id),sender=msg.sender??{};
  if(sender.user_id!=null&&String(sender.user_id)!==peer)return;
  const name=String(sender.card||sender.nickname||'').replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,32);
  const base={account,peer,name};
  if(msg.message_type==='private'){
    const friend=!msg.sub_type||msg.sub_type==='friend';
    if(peer===config.owner)return friend?{...base,kind:'owner'}:undefined;
    // 好友和群临时私聊都先核对发言账号，未授权的消息不取图、不记账、不送模型。
    if(config.visitors!==true||!Array.isArray(config.visitorWhitelist)||!config.visitorWhitelist.includes(peer))return;
    if(friend)return {...base,kind:'visitor'};
    if(msg.sub_type==='group'){
      const group=String(sender.group_id);
      if(validId(sender.group_id)&&config.groups?.includes(group))
        return {...base,kind:'visitor',group};
    }
    return;
  }
  if(msg.message_type==='group'&&(!msg.sub_type||msg.sub_type==='normal')&&validId(msg.group_id)
    &&config.groups?.includes(String(msg.group_id)))return {...base,kind:'group',group:String(msg.group_id)};
}

function parseCQ(text){
  const rows=[];
  let start=0;
  for(const m of text.matchAll(/\[CQ:(at|reply|face|record|image|mface|sticker|bface|marketface|video|file)(?:,([^\]]*))?\]/g)){
    rows.push({type:'text',data:{text:text.slice(start,m.index)}});
    const data=Object.create(null);
    for(const pair of (m[2]||'').split(',')){
      const i=pair.indexOf('=');
      if(i>0)data[pair.slice(0,i)]=pair.slice(i+1).replaceAll('&#44;',',').replaceAll('&#91;','[').replaceAll('&#93;',']').replaceAll('&amp;','&');
    }
    rows.push({type:m[1],data});start=m.index+m[0].length;
  }
  return rows.concat({type:'text',data:{text:text.slice(start)}});
}
function incoming(message,target,listen){
  let marker,recordFile;
  let at=false,otherAt=false,quote='';
  const items=[],videos=[];
  const parts=Array.isArray(message)?message:typeof message==='string'?parseCQ(message):[];
  const text=parts.map(x=>{
    const data=x?.data??{};
    if(x?.type==='at'){
      if(String(data.qq)===target.account)at=true;else otherAt=true;
    }
    if(x?.type==='reply')quote=String(data.id??'');
    if(x?.type==='text'&&typeof data.text==='string')return data.text;
    if(x?.type==='record'&&listen&&!marker){
      // NeroNet 的转写接口按消息 ID 识别第一段语音，不信任消息里的 URL、文件名或转写字段。
      marker=randomUUID();recordFile=data.file;
      return marker;
    }
    if(x?.type==='video'&&target.kind==='owner'){
      if(videos.length<2)videos.push({label:'视频',kind:'video',isFile:false,name:String(data.name||data.file||'').slice(0,80),data});
      return '[视频]';
    }
    if(x?.type==='file'&&target.kind==='owner'){
      const fname=String(data.name||data.file||'').replace(/[\[\]【】\x00-\x1f]/g,'').trim();
      if(/\.(?:mp4|mov|webm|m4v)$/i.test(fname)){
        if(videos.length<2)videos.push({label:'视频',kind:'video',isFile:true,name:fname.slice(0,80),data});
        return '[视频 · '+fname.slice(0,60)+']';
      }
      return '';
    }
    if(x?.type==='face'&&/^\d{1,5}$/.test(data.id))return '[表情'+data.id+']';
    if(['image','mface','sticker','bface','marketface','face'].includes(x?.type)){
      const label=x.type==='image'&&!Number(data.sub_type??data.subType)?'图片':'表情包';
      const summary=String(data.summary||data.name||'').replace(/[\[\]【】\x00-\x1f]/g,'').trim().slice(0,60);
      if(items.length<5)items.push({data,label});
      return '['+label+(summary&&summary!==label?' · '+summary:'')+']';
    }
    return '';
  }).join('').trim().slice(0,4001);
  if(!text&&!(target.kind==='group'&&at&&!otherAt))return;
  const ownerText=parts.filter(x=>x.type==='text'&&typeof x.data?.text==='string').map(x=>x.data.text).join(' ').slice(0,4001);
  return {text,items,videos,ownerText,at,otherAt,quote,marker,recordFile,forward:parts.some(x=>x?.type==='forward')};
}

// get_msg 以全局消息号检索。先校验会话，仅读图片段，不采纳原文、语音或嵌套引用。
function quotedItems(msg,id,{kind,account,group,peer}){
  if(!msg||msg.neronet_backfill||msg.post_type&&msg.post_type!=='message'||String(msg.message_id)!==id||
    msg.self_id!=null&&String(msg.self_id)!==account)return [];
  const from=String(msg.user_id??msg.sender?.user_id);
  if(!validId(from)||msg.sender?.user_id!=null&&String(msg.sender.user_id)!==from)return [];
  if(kind==='group'){
    if(msg.message_type!=='group'||String(msg.group_id)!==group||msg.sub_type&&msg.sub_type!=='normal')return [];
  }else{
    if(msg.message_type!=='private')return [];
    if(group){
      if(msg.sub_type!=='group'||String(msg.sender?.group_id)!==group||msg.group_id!=null&&String(msg.group_id)!==group)return [];
    }else if(msg.sub_type&&msg.sub_type!=='friend'||msg.sender?.group_id||msg.group_id)return [];
    if(from===account){
      if(String(msg.target_id)!==peer)return [];
    }else if(from!==peer||msg.target_id!=null&&String(msg.target_id)!==account)return [];
  }
  const raw=msg.message??msg.raw_message;
  const parts=Array.isArray(raw)?raw:typeof raw==='string'?parseCQ(raw):[];
  const pictures=parts.filter(x=>['image','mface','sticker','bface','marketface'].includes(x?.type));
  return incoming(pictures,{account},false)?.items??[];
}

// OneBot v11 forward Universal socket. Diagnostic mode never consumes messages.
export function onebot(receive,report,{retryMs=2000,timeoutMs=12000,wake,waitMs=10000,canSee=()=>false,ownerActivity}={}){
  let gate=groupGate(wake),recovery;
  const groupLog=[];
  function monitor(){
    recovery?.close();recovery=null;
    if(state!=='已连接'||!config||readOnly||worksOnly||!(wake?.at??true)&&!wake?.name&&!wake?.keyword&&!wake?.image)return;
    const ws=socket;
    recovery=groupRecovery({file:process.env.SOUL_GROUP_INDEX,groups:config.groups,account,report,
      read:message_id=>call(ws,'get_msg',{message_id}),receive:m=>handle(ws,null,m)});
  }
  const windows=new Map();
  function cancelWindows(kind){
    for(const [key,win] of windows){
      if(kind&&win.target.kind!==kind)continue;
      clearTimeout(win.timer);
      windows.delete(key);
    }
  }
  function setWake(next){cancelWindows('group');wake=next;gate=groupGate(wake);monitor()}
  const file=join(dir,'qq-seen.json'),seen=read(file,[]);
  const pending=new Map();
  const arriving=[];
  let socket,config,account='',state='未连接',detail='',timer,poll,attempt=0,readOnly=false,worksOnly=false;
  function closeSocket(){
    cancelWindows();
    recovery?.close();recovery=null;
    groupLog.length=0;
    gate=groupGate(wake);
    clearTimeout(timer);clearInterval(poll);
    arriving.length=0;
    const old=socket;socket=null;old?.terminate();
    for(const {reject} of pending.values())reject(Error('连接中断，未确认的消息不会重发'));
  }
  function disconnect(){
    config=null;closeSocket();state='未连接';account='';detail='';attempt=0;worksOnly=false;
  }
  function fail(msg,retry=false){
    closeSocket();detail=msg;
    if(retry&&config&&!readOnly){
      const ms=Math.min(60000,retryMs*2**Math.min(6,attempt++));
      state='等待重连';detail+='，'+ms/1000+' 秒后重试';
      timer=setTimeout(open,ms);
    }else{config=null;state='连接失败'}
  }
  function call(ws,action,params={},ms=timeoutMs){
    if(!ws||ws!==socket||ws.readyState!==WebSocket.OPEN)return Promise.reject(Error('OneBot 未连接'));
    return new Promise((resolve,reject)=>{
      const echo=randomUUID();
      const finish=(fn,value)=>{clearTimeout(timeout);pending.delete(echo);fn(value)};
      const timeout=setTimeout(()=>finish(reject,Error(action.startsWith('send_')?'发送未确认，不自动重发':'动作超时，请检查节点角色为 Universal')),ms);
      pending.set(echo,{resolve:v=>finish(resolve,v),reject:e=>finish(reject,e)});
      ws.send(JSON.stringify({action,params,echo}),err=>{if(err)pending.get(echo)?.reject(Error('OneBot 写入失败'))});
    });
  }
  function online(value){
    if(!value)cancelWindows();
    const changed=(state==='已连接')!==value;
    state=value?'已连接':'QQ 离线';
    if(changed)monitor();
    detail=value?(worksOnly?'仅发送作品，未开启聊天收发':'已核验登录账号和在线状态'):'WebSocket 已连接，等待 QQ 恢复在线';
  }
  async function verify(ws){
    try{
      const info=await call(ws,'get_login_info');
      if(ws!==socket)return;
      const id=String(info?.user_id);
      if(!/^[1-9]\d{4,11}$/.test(id))return fail('未取得有效的机器人账号');
      if(account&&account!==id)return fail('登录账号已变化，请核对后手动连接');
      account=id;
      if(config.owner===account)return fail('请填写主人 QQ，不能填机器人自己');
      const status=await call(ws,'get_status');
      if(ws!==socket)return;
      if(typeof status?.online!=='boolean')return fail('get_status 没有返回在线状态');
      attempt=0;
      if(readOnly){
        closeSocket();config=null;state='检测完成';
        detail=(status.online?'QQ 在线':'QQ 离线')+'，已关闭只读连接，未开启收发';
      }else{
        online(status.online);
        for(const frame of arriving.splice(0))handle(ws,frame);
      }
    }catch(e){if(ws===socket)fail(e.message,state!=='核验中')}
  }
  function handle(ws,raw,recovered){
    if(socket!==ws)return;
    let msg;try{msg=recovered??JSON.parse(raw)}catch{return}
    if(!msg||typeof msg!=='object')return;
    if(msg.echo){
      const p=pending.get(msg.echo);
      if(msg.retcode===0)p?.resolve(msg.data);
      else p?.reject(Error('OneBot 动作失败，返回码 '+Number(msg.retcode)+'，请核对账号状态和节点动作权限'));
      return;
    }
    if(readOnly)return;
    if(state==='核验中'){
      if((msg.post_type==='message'||msg.post_type==='notice')&&arriving.length<16)arriving.push(raw);
      return;
    }
    if(!account)return;
    if(msg.self_id!=null&&String(msg.self_id)!==account)return fail('事件来源账号变化，已停止收发');
    if(msg.meta_event_type==='heartbeat'&&typeof msg.status?.online==='boolean')return online(msg.status.online);
    if(worksOnly||state!=='已连接')return;
    if(!recovered)recovery?.observe(msg);
    if(msg.neronet_backfill)return;
    const poke=msg.post_type==='notice'&&msg.notice_type==='notify'&&msg.sub_type==='poke'&&
      String(msg.target_id)===account&&validId(msg.group_id);
    const offlineVideo=msg.post_type==='notice'&&msg.notice_type==='offline_file'&&
      String(msg.user_id)===config.owner&&/\.(?:mp4|mov|webm|m4v)$/i.test(String(msg.file?.name||''));
    if(!poke&&!offlineVideo&&(msg.post_type!=='message'||msg.message_id==null))return;
    const target=destination(poke?{...msg,message_type:'group',sub_type:'normal'}:offlineVideo?{...msg,message_type:'private',sub_type:'friend'}:msg,config,account);
    if(!target)return;
    const {peer,group,kind}=target;
    const eventId=poke?'poke:'+(msg.message_id??msg.time??Math.floor(Date.now()/1000))
      :offlineVideo?'file:'+(msg.file?.id||msg.file?.name||'')+':'+(msg.time??Math.floor(Date.now()/1000))
      :msg.message_id;
    const id=[account,kind==='group'?'group':'private',group||'',peer,eventId].join('/');
    if(seen.includes(id)||kind==='owner'&&seen.includes(peer+'/'+msg.message_id)||Number(msg.time)*1000<Date.now()-120000)return;
    const parsed=poke?{poke:true,text:'[戳了戳你]',items:[],videos:[]}
      :offlineVideo?incoming([{type:'file',data:{name:msg.file.name,file:msg.file.name,size:msg.file.size,url:msg.file.url,file_id:msg.file.id||''}}],target,false)
      :incoming(msg.message??msg.raw_message,target,kind==='owner'&&config.voiceInput===true);
    if(!parsed)return;
    // 从第一条有效唤醒开始计时。续发不延后截止时间，群里只接同一个人的补充。
    const key=[account,kind,group||'',peer].join('/');
    let win=windows.get(key);
    if(win&&Date.now()>=win.end){flush(win);win=null}
    if(!win){
      const wakeReason=kind==='group'?gate.decide(target,parsed,canSee(true)):null;
      if(kind==='group'&&!wakeReason)return;
      if(windows.size>=64&&kind!=='owner')return report('QQ 同时等待的会话过多');
      win={key,ws,target,id,policy:gate,wakeReason,end:Date.now()+waitMs,text:'',ownerText:'',items:[],videos:[],records:[],quote:''};
      if(kind==='group'){
        win.record={group,at:Date.now(),reason:wakeReason,recovered:!!recovered,status:'等待补充'};
        groupLog.unshift(win.record);if(groupLog.length>12)groupLog.pop();
      }
      windows.set(key,win);
      if(waitMs)win.timer=setTimeout(()=>flush(win),waitMs);
    }else if(kind==='group'){
      if(parsed.poke||parsed.forward||parsed.otherAt&&!parsed.at||parsed.quote&&!parsed.at||
        /^(?:转发|引用|聊天记录)[:：]/u.test(parsed.ownerText.trim()))return;
      if(/不用回复|不必回复|别回了|别插嘴|不要回复/u.test(parsed.ownerText))win.silent=true;
    }
    seen.push(id);if(seen.length>1000)seen.shift();
    try{save(file,seen)}catch(e){win.silent=true;if(!waitMs)flush(win);report(e.message);return}
    if(kind==='owner')ownerActivity?.();
    if(win.silent){if(!waitMs)flush(win);return}
    if(parsed.text)win.text+=(win.text?'\n':'')+parsed.text;
    if(parsed.ownerText?.trim())win.ownerText+=(win.ownerText?'，':'')+parsed.ownerText.trim();
    win.quote||=parsed.quote;
    if(parsed.marker)win.records.push({marker:parsed.marker,message_id:msg.message_id,file:parsed.recordFile});
    win.items.push(...parsed.items);
    if(kind==='owner'&&parsed.videos?.length)win.videos.push(...parsed.videos);
    if(win.text.length>4000||win.ownerText.length>4000||win.items.length>4||win.videos.length>2||win.records.length>4){
      win.silent=true;
      win.items.length=0;
      win.videos.length=0;
      report('QQ 同一轮超过 4000 字、四张图片、两段视频或四条语音，未采用截断的消息');
    }
    if(!waitMs)flush(win);
  }
  function flush(win){
    const {key,ws,target,id,policy,wakeReason,text,items,videos,ownerText,quote}=win;
    if(windows.get(key)!==win)return;
    clearTimeout(win.timer);
    windows.delete(key);
    if(win.record)win.record.status='已取消';
    if(!text&&wakeReason==='at')win.text='[单独 @ 了你]';
    if(!win.text||win.silent||ws!==socket||state!=='已连接'||account!==target.account)return;
    const {kind,peer,group}=target;
    if(kind==='group'&&policy!==gate)return;
    const current=()=>ws===socket&&state==='已连接'&&account===target.account&&(kind!=='group'||policy===gate);
    const readQuote=items.length<4&&/^-?[1-9]\d{0,15}$/.test(quote)&&Number.isSafeInteger(Number(quote))&&canSee(kind!=='owner');
    const hasOwnerVideos=kind==='owner'&&videos?.length>0;
    const media=items.length||readQuote||hasOwnerVideos?async()=>{
      const get=file=>call(ws,'get_image',{file});
      const images=items.length?await collectImages(items,get):[];
      if(readQuote&&current()&&canSee(kind!=='owner')){
        const msg=await call(ws,'get_msg',{message_id:Number(quote)}).catch(()=>null);
        if(!current())throw Error('引用所在会话已失效');
        const refs=quotedItems(msg,quote,target).slice(0,4-images.length);
        for(const pic of await collectImages(refs,get)){
          if(pic.id&&!images.some(x=>x.id===pic.id))images.push({...pic,quoted:true});
        }
      }
      if(hasOwnerVideos&&current()){
        const getFile=file=>call(ws,'get_file',{file,file_id:file});
        const getPrivUrl=(file_id,file_hash)=>call(ws,'get_private_file_url',{user_id:Number(peer),file_id,...(file_hash?{file_hash}:{})});
        const collected=await collectVideos(videos,getFile,getPrivUrl);
        images.push(...collected);
      }
      return images.length?images:undefined;
    }:undefined;
    const transcribe=!win.records.length?undefined:async()=>{
      const rows=await recognizeRecords(win.records,(action,params)=>call(ws,action,params));
      if(ws!==socket||state!=='已连接'||account!==target.account||peer!==config?.owner)throw Error('原语音会话已失效');
      let message=text;
      for(const {marker,line} of rows)message=message.replace(marker,()=>line?'[语音转写] '+line:'[语音未听清]');
      const failed=rows.filter(r=>!r.line).length;
      if(failed)report('有 '+failed+' 条语音未能转写。'+(localSpeechReady()?'QQ 与本机识别都没有取得有效文字。':'本机未配置离线语音识别。'));
      if(message.length>4000)throw Error('含语音的合并消息超过 4000 字，未采用截断的消息');
      return {message,received:rows.length,failed,sources:rows.map(r=>r.source)};
    };
    // 只有入站事件持有一次原路回复的能力。主动发送仍然只能到主人私聊。
    let replied=false;
    const reply=async content=>{
      if(replied||state!=='已连接'||socket!==ws||account!==target.account)throw Error('原会话已失效');
      replied=true;
      const {message,preview}=outgoing(content);
      if(kind==='group'){
        if(policy!==gate)throw Error('群聊唤醒设置已变更，本轮不再发送');
        const result=await call(ws,'send_group_msg',{group_id:Number(group),message});
        policy.answered(target,wakeReason,result?.message_id);
      }
      else await call(ws,'send_private_msg',{user_id:Number(peer),...(group?{group_id:Number(group)}:{}),message});
      return preview;
    };
    const mark=status=>{if(win.record)win.record.status=status};
    mark('处理中');
    const failed=e=>{mark('处理失败');report(e.message)};
    try{receive(win.text,ws,{...target,id,reply,media,transcribe,wakeReason,current:()=>policy===gate,ownerText,quote,mark})
      .then(()=>{if(replied)mark('已回复');else if(win.record?.status==='处理中')mark('已跳过')},failed)}catch(e){failed(e)}
  }
  function open(){
    state='连接中';detail='';
    const cfg=config;
    let ws;
    try{ws=socket=new WebSocket(cfg.url,{handshakeTimeout:8000,maxPayload:12*1024*1024,
      headers:cfg.token?{Authorization:'Bearer '+cfg.token}:{}})}
    catch{return fail('请检查 WebSocket 地址与令牌格式')}
    ws.on('open',()=>{
      if(ws!==socket)return;
      state='核验中';void verify(ws);
      poll=setInterval(()=>{if(ws===socket)void verify(ws)},30000);
    });
    ws.on('error',e=>{
      if(ws!==socket)return;
      const code=e.message.match(/Unexpected server response: (401|403)\b/)?.[1];
      if(code)fail('QQ 认证失败（HTTP '+code+'）。'+(cfg.token?'已携带 WS 令牌，请核对正向 WS 节点令牌和访问权限。':'未携带 WS 令牌。若节点启用了认证，魂核重启后请重新填写令牌，保存再检测。'));
      else fail('连接失败，请核对本机 WS 端口和服务状态',true);
    });
    ws.on('close',()=>{if(ws===socket)fail('OneBot 已断开',true)});
    ws.on('message',raw=>handle(ws,raw));
  }
  function connect(cfg,check=false,onlyWorks=false){
    if(!check&&!validId(cfg.owner))throw Error('先指定主人 QQ 号');
    disconnect();config=cfg;readOnly=check;worksOnly=onlyWorks;open();
  }
  async function send(text,ws){
    if(state!=='已连接'||readOnly||worksOnly||!config)throw Error('QQ 未开启聊天，已取消发送');
    const {message,preview}=outgoing(text);
    await call(ws,'send_private_msg',{user_id:Number(config.owner),message});
    return preview;
  }
  async function sendVoice(bytes,ws,owner,expectedAccount){
    if(state!=='已连接'||readOnly||worksOnly||ws!==socket||!config||config.owner!==owner||account!==expectedAccount)
      throw Error('原语音会话已失效');
    const message=[{type:'record',data:{file:'base64://'+bytes.toString('base64')}}];
    const receipt=await call(ws,'send_private_msg',{user_id:Number(owner),message});
    if(receipt?.message_id==null)throw Error('语音发送未确认，不自动重发');
  }
  async function sendWork(owner,expectedAccount,bytes,file){
    if(state!=='已连接'||readOnly||!socket||!account||config?.owner!==owner||
      (expectedAccount&&expectedAccount!==account))throw Error('请连接原机器人和主人账号后，在作品页重试');
    const data='base64://'+bytes.toString('base64');
    const image=file.mime.startsWith('image/');
    try{
      const sendMs=timeoutMs>=1000?Math.max(timeoutMs,30000):timeoutMs;
      const receipt=image
        ?await call(socket,'send_private_msg',{user_id:Number(owner),message:[{type:'image',data:{file:data,sub_type:0}}]},sendMs)
        :await call(socket,'upload_private_file',{user_id:Number(owner),file:data,name:file.downloadName},sendMs);
      return {status:'submitted',messageId:receipt?.message_id??receipt?.file_id};
    }catch(error){
      return {status:error.message.startsWith('OneBot 动作失败')?'failed':'unknown',error:error.message};
    }
  }
  return {connect,disconnect,send,sendVoice,sendWork,setWake,setVoiceInput(enabled){if(config)config.voiceInput=enabled===true},status:()=>state,connection:()=>socket,
    get waiting(){return windows.size},
    get ownerWaiting(){return [...windows.values()].some(win=>win.target.kind==='owner')},
    diagnostics:()=>({account,detail,active:!!config,worksOnly,groupRecovery:!!recovery?.active,groupLog})};
}
