import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {WebSocketServer} from 'ws';
import {setTimeout as delay} from 'node:timers/promises';
process.env.SOUL_PROFILE='test';
process.env.SOUL_TEST_DIR=mkdtempSync(join(tmpdir(),'soul-test-'));
const {bootstrap}=await import('../runtime/bootstrap.mjs');
const rt=await bootstrap();
const {engine}=await import('../runtime/engine.mjs');
const e=engine(rt,{qqWaitMs:25});
const day=rt.modules.life.at().date;
let result,requests=[];
const server=createServer(async(req,res)=>{
  let s='';for await(const part of req)s+=part;
  requests.push(JSON.parse(s));
  res.end(JSON.stringify({usage:{prompt_tokens:50,completion_tokens:10},choices:[{message:{content:JSON.stringify(result)}}]}));
});
const ws=new WebSocketServer({server});
server.listen(0,'127.0.0.1');await once(server,'listening');
const base='127.0.0.1:'+server.address().port;
await e.action('configure',{model:'fake',url:'http://'+base+'/v1',qqUrl:'ws://'+base,owner:'123456',priceIn:1,priceOut:2,temperature:0.7,key:'test-key'});
const decide=(d,action='approve',value=d.value)=>e.action('decide',{id:d.id,action,value});
test('独立运行、审批及重启',async t=>{
  t.after(()=>{e.close();ws.close();server.close()});
  await t.test('会话、数值、记忆与约定待审',async()=>{
    result={reply:'收到',tone:{want_hit:true,score:2,mood_delta:2,energy_delta:1},memory:{text:'很喜欢和朋友一起看海边的日落',tags:['日落']},task:{date:day,title:'一起看日落',time:'17:30'}};
    const a=await e.action('chat',{text:'我很喜欢和朋友一起看海边的日落'});
    assert.equal(a.drafts.length,2);
    assert.equal(rt.calendar.read().days[0].tasks.length,0);
    assert.equal(rt.memoryManager.list().total,0);
    const [task,memory]=a.drafts;
    await decide(task);await decide(memory);
    assert.equal(rt.calendar.read().days[0].tasks.length,1);
    assert.equal(rt.memoryManager.list().total,1);
    assert.equal(rt.stateCore.main.receipt({date:day}).length,1);
    await assert.rejects(decide(task));
  });
  await t.test('日型、时段、故事、非法值、驳回',async()=>{
    for(const [kind,data] of Object.entries({types:{dayType:{name:'休息日'},affect:{mood:1,energy:1}},items:{items:[{start:'00:00',end:'24:00',activity:'休息'}]},stories:{stories:[{time:'15:00',kind:'好的',id:'s1',tag:'灵感来了',text:'今天整理旧画稿时忽然想起海边的晚霞于是决定画下来',delta:{mood:2,energy:1},halfLifeH:2}]}})){
      result={days:[{date:day,...data}]};
      const rev=rt.store.revision('life');
      const [d]=(await e.action('generate',{date:day,kind})).drafts;
      assert.equal(rt.store.revision('life'),rev);
      if(kind==='stories'){
        const bad=structuredClone(d.value);bad[0].stories[0].delta.energy=50;
        await assert.rejects(decide(d,'approve',bad));
        assert.equal(rt.store.revision('life'),rev);
      }
      await decide(d);
      assert.equal(rt.store.revision('life'),rev+1);
    }
    const [d]=(await e.action('generate',{date:day,kind:'stories'})).drafts;
    await decide(d,'edit');await decide(d,'reject');
    assert.equal(rt.store.revision('life'),3);
  });
  await t.test('探针、日报、存档恢复与钥匙隔离',async()=>{
    result={action:'wait',summary:'不打扰'};
    await e.action('probe');
    assert.match(requests.at(-1).messages[1].content,/一起看日落/);
    result={dailyDelta:3,eventJudgments:[],dailyReport:'测试日报'};
    const [d]=(await e.action('generate',{kind:'review'})).drafts;
    assert.equal(rt.bond.score(),0);await decide(d);assert.equal(rt.bond.score(),3);
    await assert.rejects(e.action('generate',{kind:'review'}));
    const next=await bootstrap(),s=await engine(next).action('state');
    assert.equal(s.settings.hasKey,false);assert.equal(s.score,3);assert.equal(s.drafts.length,0);
    assert.equal(next.modules.life.preview(day).day.stories[0].id,'s1');
    assert.equal(next.memoryManager.list().total,1);
    assert.ok(s.settings.usage.cost>0);
  });
  await t.test('仅模拟 OneBot 私聊，重复消息和群消息不回复',async()=>{
    result={reply:'模拟回复'};
    const ready=once(ws,'connection');await e.action('connect');const [socket]=await ready;
    const send=msg=>socket.send(JSON.stringify(msg)),seen=requests.length;
    for(const [action,data] of [['get_login_info',{user_id:555555}],['get_status',{online:true,good:true}]]){
      const req=JSON.parse((await once(socket,'message',{signal:AbortSignal.timeout(3000)}))[0]);
      assert.equal(req.action,action);
      send({echo:req.echo,retcode:0,data});
    }
    const event={post_type:'message',message_type:'private',user_id:123456,message:'以后叫我小雨吧',message_id:77};
    send({...event,user_id:888888,message:'叫我阿南'});send({...event,message_type:'group',message:'叫我小雪'});
    const got=once(socket,'message',{signal:AbortSignal.timeout(3000)});
    send(event);send(event);
    const response=JSON.parse((await got)[0]);
    assert.equal(response.params.message[0].data.text,'模拟回复');
    send({echo:response.echo,retcode:0});await delay(100);
    assert.equal(requests.length,seen+1);
    const address=(await e.action('state')).address;
    assert.equal(address.name,'小雨');assert.equal(address.source,'QQ 私聊');
  });
})

