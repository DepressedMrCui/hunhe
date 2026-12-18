import WebSocket from 'ws';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {dir,read} from './bootstrap.mjs';
import {outgoing,collectImages} from './media.mjs';
import {atomicWriteJson as save} from '../companion-gate/host/ag-paths.js';

const validId=x=>['string','number'].includes(typeof x)&&/^[1-9]\d{4,11}$/.test(x);
function destination(msg,config,account){
  if(!validId(msg.user_id)||String(msg.user_id)===account)return;
  const peer=String(msg.user_id),sender=msg.sender??{};
  if(sender.user_id!=null&&String(sender.user_id)!==peer)return;
  const name=String(sender.card||sender.nickname||'').replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,32);
  const base={account,peer,name};
  if(msg.message_type==='private'){
    if(msg.sub_type==='group'){
      const group=String(sender.group_id);
      if(config.visitors&&peer!==config.owner&&validId(sender.group_id)&&config.groups?.includes(group))
        return {...base,kind:'visitor',group};
      return;
    }
    if(msg.sub_type&&msg.sub_type!=='friend')return;
    if(peer===config.owner)return {...base,kind:'owner'};
    if(config.visitors)return {...base,kind:'visitor'};
  }
  if(msg.message_type==='group'&&(!msg.sub_type||msg.sub_type==='normal')&&validId(msg.group_id)
    &&config.groups?.includes(String(msg.group_id)))return {...base,kind:'group',group:String(msg.group_id)};
}

function parseCQ(text){
  const rows=[];
  let start=0;
  for(const m of text.matchAll(/\[CQ:(at|face|image|mface|sticker|bface|marketface)(?:,([^\]]*))?\]/g)){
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
function incoming(message,target){
  let at=false;
  const items=[];
  const parts=Array.isArray(message)?message:typeof message==='string'?parseCQ(message):[];
  const text=parts.map(x=>{
    const data=x?.data??{};
    if(x?.type==='at'&&String(data.qq)===target.account)at=true;
    if(x?.type==='text'&&typeof data.text==='string')return data.text;
    if(x?.type==='face'&&/^\d{1,5}$/.test(data.id))return '[表情'+data.id+']';
    if(['image','mface','sticker','bface','marketface','face'].includes(x?.type)){
      const label=x.type==='image'&&!Number(data.sub_type??data.subType)?'图片':'表情包';
      const summary=String(data.summary||data.name||'').replace(/[\[\]【】\x00-\x1f]/g,'').trim().slice(0,60);
      if(items.length<4)items.push({data,label});
      return '['+label+(summary&&summary!==label?' · '+summary:'')+']';
    }
    return '';
  }).join('').trim().slice(0,4000);
  if(!text||target.kind==='group'&&!at)return;
  return {text,items};
}

// OneBot v11 forward Universal socket. Diagnostic mode never consumes messages.
export function onebot(receive,report,{retryMs=2000,timeoutMs=12000}={}){
  const file=join(dir,'qq-seen.json'),seen=read(file,[]);
  const pending=new Map();
  const arriving=[];
  let socket,config,account='',state='未连接',detail='',timer,poll,attempt=0,readOnly=false;
  function closeSocket(){
    clearTimeout(timer);clearInterval(poll);
    arriving.length=0;
    const old=socket;socket=null;old?.terminate();
    for(const {reject} of pending.values())reject(Error('连接中断，未确认的消息不会重发'));
  }
  function disconnect(){
    config=null;closeSocket();state='未连接';account='';detail='';attempt=0;
  }
  function fail(msg,retry=false){
    closeSocket();detail=msg;
    if(retry&&config&&!readOnly){
      const ms=Math.min(60000,retryMs*2**Math.min(6,attempt++));
      state='等待重连';detail+='，'+ms/1000+' 秒后重试';
      timer=setTimeout(open,ms);
    }else{config=null;state='连接失败'}
  }
  function call(ws,action,params={}){
    if(!ws||ws!==socket||ws.readyState!==WebSocket.OPEN)return Promise.reject(Error('OneBot 未连接'));
    return new Promise((resolve,reject)=>{
      const echo=randomUUID();
      const finish=(fn,value)=>{clearTimeout(timeout);pending.delete(echo);fn(value)};
      const timeout=setTimeout(()=>finish(reject,Error(action.startsWith('send_')?'发送未确认，不自动重发':'动作超时，请检查节点角色为 Universal')),timeoutMs);
      pending.set(echo,{resolve:v=>finish(resolve,v),reject:e=>finish(reject,e)});
      ws.send(JSON.stringify({action,params,echo}),err=>{if(err)pending.get(echo)?.reject(Error('OneBot 写入失败'))});
    });
  }
  function online(value){
    state=value?'已连接':'QQ 离线';
    detail=value?'已核验登录账号和在线状态':'WebSocket 已连接，等待 QQ 恢复在线';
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
  function handle(ws,raw){
    if(socket!==ws)return;
    let msg;try{msg=JSON.parse(raw)}catch{return}
    if(!msg||typeof msg!=='object')return;
    if(msg.echo){
      const p=pending.get(msg.echo);
      if(msg.retcode===0)p?.resolve(msg.data);
      else p?.reject(Error('OneBot 动作失败，返回码 '+Number(msg.retcode)+'，请核对账号状态和节点动作权限'));
      return;
    }
    if(readOnly)return;
    if(state==='核验中'){
      if(msg.post_type==='message'&&arriving.length<16)arriving.push(raw);
      return;
    }
    if(!account)return;
    if(msg.self_id!=null&&String(msg.self_id)!==account)return fail('事件来源账号变化，已停止收发');
    if(msg.meta_event_type==='heartbeat'&&typeof msg.status?.online==='boolean')return online(msg.status.online);
    if(state!=='已连接'||msg.post_type!=='message'||msg.neronet_backfill||msg.message_id==null)return;
    const target=destination(msg,config,account);
    if(!target)return;
    const {peer,group,kind}=target;
    const id=[account,kind==='group'?'group':'private',group||'',peer,msg.message_id].join('/');
    if(seen.includes(id)||kind==='owner'&&seen.includes(peer+'/'+msg.message_id)||Number(msg.time)*1000<Date.now()-120000)return;
    const parsed=incoming(msg.message??msg.raw_message,target);
    if(!parsed)return;
    const {text,items}=parsed;
    const media=items.length?()=>collectImages(items,file=>call(ws,'get_image',{file})):undefined;
    seen.push(id);if(seen.length>1000)seen.shift();
    // 只有入站事件持有一次原路回复的能力。主动发送仍然只能到主人私聊。
    let replied=false;
    const reply=async content=>{
      if(replied||state!=='已连接'||socket!==ws||account!==target.account)throw Error('原会话已失效');
      replied=true;
      const {message,preview}=outgoing(content);
      if(kind==='group')await call(ws,'send_group_msg',{group_id:Number(group),message});
      else await call(ws,'send_private_msg',{user_id:Number(peer),...(group?{group_id:Number(group)}:{}),message});
      return preview;
    };
    try{save(file,seen);receive(text,ws,{...target,id,reply,media}).catch(e=>report(e.message))}catch(e){report(e.message)}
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
      if(/401|403/.test(e.message))fail('认证失败，请核对正向 WS 节点令牌');
      else fail('连接失败，请核对本机 WS 端口和服务状态',true);
    });
    ws.on('close',()=>{if(ws===socket)fail('OneBot 已断开',true)});
    ws.on('message',raw=>handle(ws,raw));
  }
  function connect(cfg,check=false){
    if(!check&&!validId(cfg.owner))throw Error('先指定主人 QQ 号');
    disconnect();config=cfg;readOnly=check;open();
  }
  async function send(text,ws){
    if(state!=='已连接'||readOnly||!config)throw Error('QQ 未在线，已取消发送');
    const {message,preview}=outgoing(text);
    await call(ws,'send_private_msg',{user_id:Number(config.owner),message});
    return preview;
  }
  return {connect,disconnect,send,status:()=>state,connection:()=>socket,
    diagnostics:()=>({account,detail,active:!!config})};
}
