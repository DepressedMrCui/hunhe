import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {WebSocketServer} from 'ws';
process.env.SOUL_PROFILE='test';
process.env.SOUL_TEST_DIR=mkdtempSync(join(tmpdir(),'soul-ws-'));
const {onebot}=await import('../runtime/onebot.mjs');
async function until(predicate){
  for(let n=0;n<200;n++){if(predicate())return;await sleep(10)}
  assert.fail('等待状态超时');
}

test('OneBot 正向 WS · 本机模拟 Universal 节点',async t=>{
  const server=new WebSocketServer({host:'127.0.0.1',port:0});
  await once(server,'listening');
  const cfg={url:'ws://127.0.0.1:'+server.address().port,token:'test-only',owner:'123456'};
  let peer,account=555555,auth,attempts=0;
  const actions=[],messages=[],errors=[];
  server.on('connection',(s,req)=>{
    peer=s;attempts++;auth=req.headers.authorization;
    s.on('message',raw=>{
      const {action,echo}=JSON.parse(raw);actions.push(action);
      const data=action==='get_login_info'?{user_id:account}:{online:true,good:true};
      if(action!=='send_private_msg')s.send(JSON.stringify({retcode:0,echo,data}));
    });
  });
  const qq=onebot(async text=>messages.push(text),e=>errors.push(e),{retryMs:30,timeoutMs:500,waitMs:20});
  t.after(()=>{qq.disconnect();server.close()});
  const event=(extra={})=>peer.send(JSON.stringify({post_type:'message',time:Math.floor(Date.now()/1000),self_id:account,
    message_id:1,user_id:123456,message_type:'private',sub_type:'friend',message:[{type:'text',data:{text:'早上好'}},{type:'face',data:{id:12}}],...extra}));
  await t.test('只读检测只查询账号与状态，不触发回复',async()=>{
    qq.connect(cfg,true);
    await until(()=>qq.status()==='检测完成');
    assert.equal(auth,'Bearer test-only');
    assert.equal(qq.diagnostics().account,String(account));
    assert.deepEqual(actions,['get_login_info','get_status']);
    assert.equal(qq.connection(),null);
    assert.equal(messages.length,0);
  });
  await t.test('在线心跳、补发过滤、重复消息与 QQ 表情',async()=>{
    qq.connect(cfg);await until(()=>qq.status()==='已连接');
    event({neronet_backfill:true,message_id:2});event({sub_type:'group',message_id:3});
    event({post_type:'message_sent',message_id:4});event({user_id:888888,message_id:5});
    event();event();
    await until(()=>messages.length===1);
    event({message_id:88});
    event({post_type:'meta_event',meta_event_type:'heartbeat',status:{online:false}});
    await until(()=>qq.status()==='QQ 离线');
    assert.equal(qq.waiting,0);
    assert.deepEqual(messages,['早上好[表情12]']);
    await assert.rejects(qq.send('不应外发',qq.connection()));
    event({post_type:'meta_event',meta_event_type:'heartbeat',status:{online:true}});
    await until(()=>qq.status()==='已连接');
  });
  await t.test('断线重连不重复发送，账号变化时停止',async()=>{
    const old=qq.connection();
    const lost=assert.rejects(qq.send('只发一次',old),/连接中断/);
    await until(()=>actions.includes('send_private_msg'));
    peer.terminate();await lost;
    await until(()=>attempts===3&&qq.status()==='已连接');
    await assert.rejects(qq.send('旧会话',old));
    event();await sleep(50);
    assert.equal(messages.length,1);
    assert.equal(actions.filter(x=>x==='send_private_msg').length,1);
    account++;peer.terminate();await until(()=>qq.status()==='连接失败');
    assert.match(qq.diagnostics().detail,/账号已变化/);
    assert.equal(qq.diagnostics().active,false);
    assert.deepEqual(errors,[]);
  });
});

test('默认固定等待十秒，私聊、群聊及访客独立计时，单独 @ 后能补话，断线清理',async t=>{
  const server=new WebSocketServer({host:'127.0.0.1',port:0});
  await once(server,'listening');
  let peer,seq=5000;
  const turns=[],errors=[];
  const qq=onebot(async(text,ws,event)=>turns.push({text,event,at:Date.now()}),e=>errors.push(e));
  t.after(()=>{qq.disconnect();server.close()});
  server.on('connection',s=>{
    peer=s;
    s.on('message',raw=>{
      const {action,echo}=JSON.parse(raw);
      s.send(JSON.stringify({echo,retcode:0,data:action==='get_login_info'?{user_id:555555}:{online:true}}));
    });
  });
  qq.connect({url:'ws://127.0.0.1:'+server.address().port,owner:'123456',groups:['444444','333333'],visitors:true,visitorWhitelist:['666666']});
  await until(()=>qq.status()==='已连接');
  function send(message,user_id=123456,group_id){
    peer.send(JSON.stringify({post_type:'message',message_type:group_id?'group':'private',message_id:++seq,user_id,group_id,message}));
  }
  const start=Date.now();
  send('第一段');send('访客',666666);
  send('[CQ:at,qq=555555]',123456,444444);
  send('别人的消息',777777,444444);send('别的群',123456,333333);
  send('[CQ:at,qq=888888]给别人',123456,444444);
  send('第一句群聊补充',123456,444444);
  await until(()=>qq.waiting===3);
  assert.ok(qq.ownerWaiting);
  await sleep(8100);
  send('第二段');send('访客补充',666666);send('第二句群聊补充',123456,444444);
  await sleep(1150);
  assert.equal(turns.length,0);
  await until(()=>turns.length===3);
  assert.ok(turns.every(x=>x.at-start>=9990&&x.at-start<11500));
  assert.equal(turns.find(x=>x.event.kind==='owner').text,'第一段\n第二段');
  assert.equal(turns.find(x=>x.event.kind==='visitor').text,'访客\n访客补充');
  assert.equal(turns.find(x=>x.event.kind==='group').text,'第一句群聊补充\n第二句群聊补充');
  send('新的一轮');await until(()=>qq.waiting===1);
  qq.disconnect();assert.equal(qq.waiting,0);assert.deepEqual(errors,[]);
});

test('作品只走原机器人和主人的私聊，超时不重发',async t=>{
  const server=new WebSocketServer({host:'127.0.0.1',port:0});
  await once(server,'listening');
  const received=[];
  const qq=onebot(async text=>received.push(text),()=>{},{timeoutMs:200});
  const sent=[];
  t.after(()=>{qq.disconnect();server.close()});
  server.on('connection',s=>s.on('message',raw=>{
    const {action,params,echo}=JSON.parse(raw);
    if(action==='send_private_msg'){sent.push(params);return}
    const data=action==='get_login_info'?{user_id:555555}:{online:true};
    s.send(JSON.stringify({retcode:0,echo,data}));
  }));
  qq.connect({url:'ws://127.0.0.1:'+server.address().port,owner:'123456'},false,true);
  await until(()=>qq.status()==='已连接');
  for(const socket of server.clients)socket.send(JSON.stringify({post_type:'message',message_type:'private',message_id:1,user_id:123456,message:'测试'}));
  const work=(owner,bot)=>qq.sendWork(owner,bot,Buffer.from('sample'),{mime:'image/png'});
  await assert.rejects(work('654321','555555'));
  await assert.rejects(work('123456','666666'));
  assert.equal((await work('123456','555555')).status,'unknown');
  assert.equal(sent.length,1);assert.equal(sent[0].user_id,123456);
  assert.deepEqual(received,[]);
});
