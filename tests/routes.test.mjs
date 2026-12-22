import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {decision,express} from '../runtime/probe.mjs';
process.env.SOUL_PROFILE='test';
process.env.SOUL_TEST_DIR=mkdtempSync(join(tmpdir(),'hunhe-roles-'));
const {dir,bootstrap}=await import('../runtime/bootstrap.mjs');
const {model}=await import('../runtime/model.mjs');
const {engine}=await import('../runtime/engine.mjs');
const rt=await bootstrap();
const logic={url:'https://logic.invalid/v1',model:'judge',key:'mock-logic-token',temperature:0.1,priceIn:2};
const story={url:'https://story.invalid/v1/chat/completions',model:'story',key:'mock-story-token',temperature:0.9,priceOut:3};
const config={url:'https://chat.invalid/v1',model:'actor',key:'mock-chat-token',temperature:0.75,priceIn:1,priceOut:3,
  routes:{logic,story},owner:'123456',qqUrl:'ws://127.0.0.1:3001',visionUrl:'https://vision.invalid/v1',visionModel:'vision',visionKey:'mock-vision-token'};
const response=body=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(body)}}],usage:{prompt_tokens:20,completion_tokens:10}});
const talk={action:'talk',reason:'miss',target:'owner',intent:'new_topic',brief:'聊聊晚霞',style:'轻松点',periods:1};
test('三个通道独立鉴权计价，视觉不变，换址清密钥，重启不降级',async t=>{
  const api=model(),calls=[];
  api.configure(config);
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const req=JSON.parse(options.body);calls.push([url,req.model,options.headers.Authorization,req.temperature]);
    return response({reply:'你好'});
  });
  for(const [k,expected] of Object.entries({chat:config,visitor:config,group:config,expression:config,decision:logic,review:logic,types:story,items:story,stories:story,milestones:story,monthly:story,testLogic:logic,testStory:story})){
    await api.ask(k,'','{}');
    assert.deepEqual(calls.at(-1),[expected.url.endsWith('completions')?expected.url:expected.url+'/chat/completions',expected.model,'Bearer '+expected.key,expected.temperature]);
    assert.equal(api.settings().usage.last.cost,(20*(expected.priceIn??0)+10*(expected.priceOut??0))/1e6);
  }
  await api.ask('vision','','{}',undefined,[]);
  assert.equal(calls.at(-1)[2],'Bearer '+config.visionKey);
  assert.doesNotMatch(JSON.stringify(api.settings())+readFileSync(join(dir,'model.json'),'utf8'),/mock-.*-token/);
  assert.throws(()=>api.configureRoutes({logic:{url:'https://logic.invalid?key=test'}}));
  assert.throws(()=>api.configureRoutes({story:{url:'http://invalid.example'}}));
  api.configureRoutes({logic:{url:'https://new.invalid/v1'}});
  const n=calls.length;
  await assert.rejects(api.ask('decision','','{}'),/逻辑.*API Key/);
  await assert.rejects(model().ask('types','','{}'),/剧情.*API Key/);
  assert.equal(calls.length,n);
  await api.ask('types','','{}');
  assert.equal(calls.at(-1)[2],'Bearer '+story.key);
  api.configure({...api.settings(),clear:true});
  assert.equal(api.settings().routeStatus.story.hasKey,false);
});
test('静默、休息、计划不调措辞。无效对象、编造事件、接口错误绝不发送。只采纳聊天模型的表达',async t=>{
  const app=engine(rt);
  t.after(()=>app.close());
  const calls=[];let choice,fail='',interrupt=false,chat;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {model,messages}=JSON.parse(opts.body);
    calls.push({model,input:JSON.parse(messages[1].content)});
    if(interrupt&&model==='actor'){
      interrupt=false;
      chat=app.action('chat',{text:'我回来了'});
      return response({reply:'应当取消的主动消息'});
    }
    if(model==='actor'&&calls.at(-1).input.message)return response({reply:'欢迎回来。'});
    if(fail===model)return new Response('private-body',{status:500});
    return response(model==='judge'?choice:{reply:'刚刚那片云，像不像橘子汽水？',task:{title:'不应写入'},target:'group',help:'不能添加求助'});
  });
  const action=(name,input={})=>app.action(name,input);
  await action('configure',config);
  for(const actionName of ['wait','rest','plan']){
    choice={action:actionName,periods:1,task:{date:'2035-09-12',time:'12:30',title:'练习'},reply:'绝不发出',memory:{text:'不能写入'}};
    const s=await action('probe');
    assert.equal(s.messages.filter(x=>x.role==='assistant').length,0);
  }
  assert.deepEqual(calls.map(x=>x.model),['judge','judge','judge']);
  assert.equal((await action('state')).drafts.length,1);
  for(choice of [{...talk,target:'group'},{...talk,intent:'event',eventId:'fake'}])await assert.rejects(action('probe'),/无效/);
  assert.ok(calls.every(c=>c.model==='judge'));
  choice={...talk,reply:'禁止直接发送的决策文本',task:{title:'越权'}};
  for(fail of ['judge','actor'])await assert.rejects(action('probe'),/500/);
  assert.equal((await action('state')).outreach.remainingMs,0);
  fail='';
  interrupt=true;
  await assert.rejects(action('probe'),{name:'AbortError'});
  const after=await chat;
  assert.equal(after.messages.at(-1).text,'欢迎回来。');
  assert.deepEqual(calls.slice(-3).map(c=>c.model),['judge','actor','actor']);
  assert.equal(after.outreach.remainingMs,0);
  assert.doesNotMatch(JSON.stringify(after.messages),/应当取消/);
  const s=await action('probe');
  assert.deepEqual(calls.slice(-2).map(c=>c.model),['judge','actor']);
  assert.equal(calls.at(-1).input.topic,talk.brief);
  assert.equal(calls.at(-1).input.context.calendar,undefined);
  assert.equal(s.messages.at(-1).text,'刚刚那片云，像不像橘子汽水？');
  assert.equal(s.drafts.length,1);
  const tr=(await action('injections')).selected;
  assert.equal(tr.usage.model,'judge');assert.equal(tr.expression.usage.model,'actor');
  assert.doesNotMatch(JSON.stringify(s),/private-body|禁止直接发送/);
});
test('只准使用当前事件和批准的求助，拒绝故事抢话和内部字段',()=>{
  const ctx={events:[{id:'s-1'}],careerEvents:[],contact:{canHelp:true},trigger:'story',newStoryIds:['s-1']};
  assert.throws(()=>decision(talk,ctx));
  const d=decision({...talk,intent:'event',eventId:'s-1',helpBrief:'选哪一条路'},ctx);
  assert.throws(()=>express(d,{reply:'要出门啦'}));
  assert.throws(()=>express(d,{reply:'eventId: s-1',help:'走哪边？'}));
  assert.equal(express(d,{reply:'要出门啦',help:'走哪边？',eventId:'s-3'}).eventId,'s-1');
  ctx.contact.canHelp=false;
  assert.throws(()=>decision(d,ctx));
});
