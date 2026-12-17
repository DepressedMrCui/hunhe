import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const fresh=()=>mkdtempSync(join(tmpdir(),'soul-feedback-'));
process.env.SOUL_PROFILE='test';process.env.SOUL_TEST_DIR=fresh();
const {bootstrap}=await import('../runtime/bootstrap.mjs');
const {engine}=await import('../runtime/engine.mjs');
const {outreach}=await import('../runtime/outreach.mjs');
const {planFeedback}=await import('../runtime/feedback.mjs');
const day='2027-01-06',tomorrow='2027-01-07';
const user='要不你先借备用机试试？';
const body={advice:'先借备用机',result:'success',reason:'同事的备用机刚好有空档',reply:'按你说的借到了备用机，刚刚顺利拍完了！'};
const event={id:'original',text:'设备坏了',kind:'坏的',lane:'career',tag:'摄影'};
const answer=f=>({id:event.id,status:'answered',feedback:{...body,...f}});
const task={id:'work',date:tomorrow,time:'09:00',title:'补拍',status:'open'};
function makeCtx(){
  return {contact:{pending:{id:event.id}},date:day,time:'12:00',calendar:[{tasks:[task]}]};
}
test('回访必须有对应求助、本轮建议原文、有效的未来时间或日历 ID',()=>{
  const ctx=makeCtx(),valid={date:tomorrow,time:'10:30'};
  for(const data of [{date:day,time:'12:00'},{date:'2027-02-29',time:'19:00'},
    {...valid,time:'24:00'},{...valid,result:'unknown'},{...valid,advice:'直接买新的'},{...valid,taskId:'work'},{taskId:'unknown'}]){
    assert.throws(()=>planFeedback(ctx,answer(data),user));
  }
  for(const change of [{id:'other'},{status:'declined'},{feedback:null}])
    assert.equal(planFeedback(ctx,{...answer(valid),...change},user),null);
  assert.ok(planFeedback(ctx,answer(valid),user));
});
test('关联待办改期、取消、未定时完成、冲突暂停、关闭与账号隔离',()=>{
  const dir=fresh();
  let current={...task},account='a';
  const p=outreach(dir,Date.now,()=>[current],()=>account);
  p.delivered(day,{event,help:'怎么办？',reply:'设备坏了，怎么办？'},false);
  const response=answer({taskId:'work'});
  const feedback=planFeedback(makeCtx(),response,user,account);
  p.delivered(day,{reply:'试试！',feedback},false,response);
  const due=()=>p.offer(tomorrow,[],false,[],'09:00').careerEvents;
  assert.equal(due()[0].id,feedback.id);
  account='b';assert.deepEqual(due(),[]);account='a';
  current.time='10:00';assert.deepEqual(due(),[]);
  current.status='cancelled';assert.equal(p.reminders(tomorrow,'10:00')[0].blocked,true);
  current={...task,time:''};assert.deepEqual(due(),[]);
  current.status='done';assert.equal(due().length,1);
  current.resultKind='坏的';assert.deepEqual(due(),[]);
  p.cancel(feedback.id);assert.deepEqual(p.reminders(tomorrow,'12:00'),[]);
  assert.equal(current.status,'done');
});
test('到时聊天顺带反馈，失败结局不改写、不重复通知、不再发起求助',()=>{
  const dir=fresh(),p=outreach(dir);
  p.delivered(day,{event,help:'怎么办？',reply:'设备坏了'},false);
  const response=answer({result:'failure',reason:'备用机镜头不匹配',reply:'试了借备用机，可惜镜头不匹配。',date:tomorrow,time:'08:30'});
  p.delivered(day,{reply:'好哦',feedback:planFeedback(makeCtx(),response,user)},false,response);
  const next=outreach(dir);
  const offer=time=>({date:tomorrow,...next.offer(tomorrow,[],false,[],time)});
  assert.deepEqual(offer('08:29').careerEvents,[]);
  const ctx=offer('08:30'),row=ctx.careerEvents[0];
  assert.equal(row.kind,'坏的');
  const packet=next.prepare(ctx,{eventId:row.id,reply:'说起来，',help:'再问你一次'},false,ctx);
  assert.equal(packet.reply,'说起来，\n'+response.feedback.reply);
  assert.equal(packet.help,'');
  next.delivered(tomorrow,packet,false);
  assert.deepEqual(offer('09:00').careerEvents,[]);
  assert.equal(next.evidence('2027-01')[0].outcome,'工作受挫');
  assert.equal(next.status(tomorrow).used.career,0);
});
test('真实引擎同轮预定，提前无剧透，探针跨日补发不消耗模型，月记只读已送达结果',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(day+'T12:00:00+08:00')});
  const rt=await bootstrap(),e=engine(rt),requests=[];
  let respond;
  const server=createServer(async(req,res)=>{
    let s='';for await(const c of req)s+=c;
    const messages=JSON.parse(s).messages;requests.push(messages);
    const ctx=JSON.parse(messages[1].content).context;
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(respond(ctx))}}]}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{e.close();server.close()});
  await e.action('configure',{model:'mock',url:'http://127.0.0.1:'+server.address().port+'/v1',
    qqUrl:'ws://127.0.0.1:3001',owner:'',temperature:0,priceIn:0,priceOut:0});
  const month=day.slice(0,7),view=()=>e.action('trajectoryView',{month});
  await e.action('trajectory',{op:'start',occupation:'摄影师',progress:50,month});
  await e.action('trajectory',{op:'add',date:day,focus:'摄影师',kind:'受挫',text:'相机坏了'});
  const chat=text=>e.action('chat',{text});
  respond=ctx=>({reply:'相机坏了。',eventId:ctx.careerEvents[0].id,help:'我该怎么办？'});
  await chat('今天怎么样？');
  respond=ctx=>({reply:'这个主意不错。',helpResponse:{...answer({date:tomorrow,time:'11:45'}),id:ctx.contact.pending.id},
    memory:{text:body.reply},trajectory:{focus:'摄影师',kind:'成果',text:body.reason},task:{title:body.reply,date:tomorrow}});
  const state=await chat(user);
  assert.equal(requests.length,2);assert.match(requests[1][0].content,/feedback/);
  assert.equal(state.outreach.pending,null);assert.equal(state.outreach.reminders.length,1);
  assert.equal(state.outreach.reminders[0].due,false);
  assert.equal(state.drafts.length,0);
  assert.doesNotMatch(JSON.stringify([state,await view()]),/刚好有空档|顺利拍完/);
  respond=()=>({reply:'嗯。'});
  await chat('聊聊别的');
  assert.equal(JSON.parse(requests.at(-1)[1].content).context.contact.trying[0].advice,body.advice);
  assert.doesNotMatch(JSON.stringify(requests.at(-1)),/刚好有空档|顺利拍完/);
  t.mock.timers.tick(24*3600000);
  await chat('先忙一下');
  assert.match(requests.at(-1)[1].content,/顺利拍完/);
  const count=requests.length;
  const sent=await e.action('probe');
  assert.equal(requests.length,count);assert.equal(sent.settings.usage.calls,count);
  assert.equal(sent.messages.filter(m=>m.text===body.reply).length,1);
  assert.equal(sent.outreach.reminders.length,0);
  assert.equal(sent.outreach.used.career,1);
  await assert.rejects(e.action('probe'),/冷却/);
  const facts=(await view()).input.records.filter(r=>r.source==='求助回访');
  assert.equal(facts.length,1);assert.equal(facts[0].outcome,'工作成果');
  assert.match(facts[0].text,/先借备用机/);
  assert.equal(rt.bond.read().today.randomEvents.length,1);
});
