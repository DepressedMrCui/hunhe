import WebSocket from 'ws';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {dir,read} from './bootstrap.mjs';
import {atomicWriteJson as save} from '../companion-gate/host/ag-paths.js';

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
      const timeout=setTimeout(()=>finish(reject,Error(action==='send_private_msg'?'发送未确认，不自动重发':'动作超时，请检查节点角色为 Universal')),timeoutMs);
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
      if(config.owner===account)return fail('白名单需填写对方 QQ，不能填机器人自己');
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
      if(msg.post_type==='message'&&msg.message_type==='private'&&String(msg.user_id)===config.owner&&arriving.length<16)arriving.push(raw);
      return;
    }
    if(!account)return;
    if(msg.self_id!=null&&String(msg.self_id)!==account)return fail('事件来源账号变化，已停止收发');
    if(msg.meta_event_type==='heartbeat'&&typeof msg.status?.online==='boolean')return online(msg.status.online);
    const owner=config.owner;
    if(state!=='已连接'||msg.post_type!=='message'||msg.message_type!=='private'||msg.neronet_backfill||
      msg.sub_type&&msg.sub_type!=='friend'||String(msg.user_id)!==owner||msg.message_id==null)return;
    const id=owner+'/'+msg.message_id;
    if(seen.includes(id)||Number(msg.time)*1000<Date.now()-120000)return;
    const text=Array.isArray(msg.message)?msg.message.map(x=>{
      if(x?.type==='text')return x.data?.text||'';
      if(x?.type==='face'&&/^\d+$/.test(x.data?.id))return '[表情'+x.data.id+']';
      return '';
    }).join(''):msg.message;
    if(typeof text!=='string'||!text.trim())return;
    seen.push(id);if(seen.length>1000)seen.shift();
    try{save(file,seen);receive(text.slice(0,4000),ws).catch(e=>report(e.message))}catch(e){report(e.message)}
  }
  function open(){
    state='连接中';detail='';
    const cfg=config;
    let ws;
    try{ws=socket=new WebSocket(cfg.url,{handshakeTimeout:8000,maxPayload:1024*1024,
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
    if(!check&&!cfg.owner)throw Error('先指定允许私聊的 QQ 号');
    disconnect();config=cfg;readOnly=check;open();
  }
  async function send(text,ws){
    if(state!=='已连接'||readOnly||!config)throw Error('QQ 未在线，已取消发送');
    await call(ws,'send_private_msg',{user_id:Number(config.owner),message:[{type:'text',data:{text}}]});
  }
  return {connect,disconnect,send,status:()=>state,connection:()=>socket,
    diagnostics:()=>({account,detail,active:!!config})};
}
