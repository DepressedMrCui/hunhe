import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setImmediate as turn} from 'node:timers/promises';
import {WebSocketServer} from 'ws';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {conversation} from '../runtime/conversation.mjs';
import {wrongSubject} from '../runtime/probe.mjs';

process.env.SOUL_PROFILE='test';
process.env.SOUL_TEST_DIR=mkdtempSync(join(tmpdir(),'soul-probe-'));
const {bootstrap,dir}=await import('../runtime/bootstrap.mjs');
const {engine}=await import('../runtime/engine.mjs');
const now=Date.parse('2026-12-18T20:08:00+08:00'),minute=60000;
const row=(role,text,ago,channel='本地')=>({role,text,at:now-ago*minute,channel});
const pair=[row('user','不能重复回答的问题',318),row('assistant','已经答完了',317)];

test('联系时钟只统计同窗口确认的双向交流与已送达主动消息',()=>{
  const read=rows=>conversation(rows,true,24,now).contactTime;
  const none={exchangeMin:null,ownerMin:null,sentMin:null,proactiveMin:null,unanswered:false};
  assert.deepEqual(read([]),none);
  assert.deepEqual(read([row('user','a',-3),row('assistant','b',-2)]),none);
  const active=row('assistant','新话题',122,'本地主动');
  assert.deepEqual(read([...pair,active,{...active,failed:true,at:now},row('probe','心情',1),
    {...row('user','失败',0),failed:true},row('assistant','孤立',0)]),
    {exchangeMin:317,ownerMin:318,sentMin:122,proactiveMin:122,unanswered:true});
  assert.deepEqual(read([active,row('user','来了',1),row('assistant','好',0)]),
    {exchangeMin:0,ownerMin:1,sentMin:0,proactiveMin:122,unanswered:false});
});

test('自己的日程不能写成主人的现状，允许第一人称分享',()=>{
  const ctx={self:{activity:'吃饭散步'},userAddress:'小林'};
  for(const text of ['你正在吃饭散步吧','小林还在吃饭吗','主人正在吃饭、散步','你在散步吧'])assert.ok(wrongSubject(ctx,text));
  for(const text of ['我正在吃饭散步，你呢？','给你讲讲我吃饭散步时的趣事。','你要不要一起吃饭散步？'])assert.ok(!wrongSubject(ctx,text));
});

test('20:08 误判回归、真实日程故事提前判断和主动发送边界',async t=>{
  t.mock.timers.enable({apis:['Date'],now});
  t.mock.method(performance,'now',()=>Date.now()-now);
  const rt=await bootstrap();
  writeFileSync(join(dir,'dialogue.json'),JSON.stringify([...pair,
    ...pair.map(m=>({...m,channel:'QQ',owner:'123456',at:now-1000,text:'其他窗口'}))]));
  const app=engine(rt),requests=[];
  t.after(()=>app.close());
  let respond;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const [system,input]=JSON.parse(options.body).messages;
    const ctx=JSON.parse(input.content);
    requests.push({system:system.content,ctx});
    return Response.json({choices:[{message:{content:JSON.stringify(respond(ctx))}}]});
  });
  await app.action('configure',{model:'fake',url:'http://127.0.0.1:13001/v1',qqUrl:'ws://127.0.0.1:3001',
    owner:'123456',priceIn:0,priceOut:0,temperature:0});
  const state=()=>app.action('state');
  const tick=async(minutes=0)=>{
    t.mock.timers.tick(minutes*minute);
    app.tick();
    for(let i=0;i<100&&(await state()).busy;i++)await turn();
    const result=await state();
    assert.equal(result.busy,0);
    assert.equal(result.lastError,'');
    return result;
  };
  respond=()=>({action:'wait',summary:'刚结束一轮对话，对方正在吃饭散步，不打扰。'});
  const log=(await app.action('probe')).windows.probe.at(-1).text;
  const {system,ctx}=requests[0];
  assert.match(system,/角色本人/);
  assert.equal(ctx.ownerActivity,null);
  assert.equal(ctx.self.activity,'吃饭散步');
  assert.ok(Number.isFinite(ctx.self.energy)&&Number.isFinite(ctx.self.mood));
  assert.equal(ctx.contactTime.exchangeMin,317);
  assert.doesNotMatch(JSON.stringify(ctx),/不能重复回答|其他窗口|看视频或听歌/);
  assert.match(log,/我正在吃饭散步。我们上次聊天是5小时17分钟前/);
  assert.doesNotMatch(log,/刚结束|对方正在/);
  respond=()=>({action:'talk',intent:'new_topic',reply:'你正在吃饭散步吧？'});
  const blocked=await app.action('probe');
  assert.equal(blocked.probeStories.count,0);
  assert.equal(blocked.messages.length,2);
  assert.equal(blocked.outreach.remainingMs,0);
  assert.match(blocked.windows.probe.at(-1).text,/我的日程/);

  const date=ctx.date;
  respond=()=>({days:[{date,stories:[
    {time:'20:09',kind:'好的',id:'a',tag:'灵感来了',text:'散步经过小桥时看到了漂亮的倒影忽然想到了下一幅画',delta:{mood:2},halfLifeH:2},
    {time:'21:10',kind:'坏的',id:'b',tag:'器材故障',text:'听歌的时候耳机左边突然没声了试了好几次也修不好',delta:{mood:-2},halfLifeH:2},
    {time:'23:31',kind:'好的',id:'c',tag:'灵感来了',text:'洗澡时想到了适合昨天草稿的新配色准备明天再试一下',delta:{mood:2},halfLifeH:2}
  ]}]});
  const [draft]=(await app.action('generate',{kind:'stories',date})).drafts;
  const approved=await app.action('decide',{id:draft.id,action:'approve',value:draft.value});
  assert.deepEqual(approved.probeStories,{count:3,enabled:true});
  await app.action('switch',{automatic:true});
  requests.length=0;
  respond=()=>({action:'wait',periods:3,reason:'busy'});
  await tick();await tick(1);
  assert.equal(requests.length,0);
  await tick(2);
  assert.equal(requests.length,1);
  assert.equal(requests[0].ctx.trigger,'story');
  assert.equal(requests[0].ctx.events[0].kind,'好的');
  assert.doesNotMatch(JSON.stringify(requests[0].ctx),/耳机左边|新配色/);
  await tick();await tick(1);
  assert.equal(requests.length,1);
  await tick(44);
  assert.equal(requests.at(-1).ctx.trigger,'idle');
  assert.deepEqual(requests.at(-1).ctx.newStoryIds,[]);
  respond=ctx=>({action:'talk',intent:'event',reason:'share',eventId:ctx.newStoryIds[0],reply:'我的耳机突然坏了，有点难过。'});
  const sent=await tick(14);
  assert.equal(requests.at(-1).ctx.trigger,'story');
  assert.equal(requests.at(-1).ctx.newStoryIds.length,1);
  assert.equal(sent.messages.at(-1).text,'我的耳机突然坏了，有点难过。');
  assert.match(sent.windows.probe.at(-1).text,/我分享了「器材故障」/);
  assert.equal(sent.outreach.used.life,1);
  const count=requests.length;
  await tick(20);
  await tick(121);
  assert.equal(requests.length,count);

  await t.test('跨日后从 QQ 窗口判断间隔，只把主动消息正文私发给绑定主人',async t=>{
    const ws=new WebSocketServer({host:'127.0.0.1',port:0}),sent=[];
    t.after(()=>{for(const client of ws.clients)client.terminate();ws.close()});
    ws.on('connection',conn=>conn.on('message',raw=>{
      const q=JSON.parse(raw);
      if(q.action.startsWith('send_'))sent.push(q);
      conn.send(JSON.stringify({retcode:0,echo:q.echo,data:q.action==='get_login_info'?{user_id:555555}:{online:true}}));
    }));
    await once(ws,'listening');
    await app.action('configure',{model:'fake',url:'http://127.0.0.1:13001/v1',qqUrl:'ws://127.0.0.1:'+ws.address().port,
      owner:'123456',priceIn:0,priceOut:0,temperature:0});
    await app.action('connect');
    for(let i=0;i<100&&(await state()).qq!=='已连接';i++)await delay(10);
    await app.action('switch',{automatic:true,routeQQ:true});
    const reply='刚吃过早餐，有点想你啦。';
    respond=()=>({action:'talk',reason:'miss',intent:'new_topic',reply,summary:'内部记录不能外发'});
    await tick();
    const result=await tick(510);
    const input=requests.at(-1).ctx;
    assert.equal(input.contactTime.exchangeMin,Math.floor((Date.now()-now+1000)/minute));
    assert.equal(input.contactTime.proactiveMin,null);
    assert.deepEqual(input.recent.map(r=>r.text),['其他窗口']);
    assert.equal(sent.length,1);
    assert.equal(sent[0].action,'send_private_msg');
    assert.equal(sent[0].params.user_id,123456);
    assert.equal(result.windows.owner.at(-1).text,reply);
    assert.match(JSON.stringify(sent[0].params.message),/早餐/);
    assert.doesNotMatch(JSON.stringify(sent),/内部记录|上次聊天|contactTime/);
  });
});
