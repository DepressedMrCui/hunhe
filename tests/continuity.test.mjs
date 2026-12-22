import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {packPrompt} from '../runtime/budget.mjs';
import {conversation,blockProbe,trimDialogue} from '../runtime/conversation.mjs';
import {openWhale} from '../companion-gate/providers/whale.js';

process.env.SOUL_PROFILE='test';
process.env.SOUL_TEST_DIR=mkdtempSync(join(tmpdir(),'soul-continuity-'));
const {bootstrap,dir}=await import('../runtime/bootstrap.mjs');
const rt=await bootstrap();
const {engine}=await import('../runtime/engine.mjs');
const at=Date.now();
const pair=i=>[{role:'user',text:'第'+i+'个旧问题',at,channel:'本地'},
  {role:'assistant',text:'第'+i+'个旧答案',at,channel:'本地'}];

test('长时间空闲产生的探针摘要不能一直挤掉聊天',()=>{
  const rows=Array.from({length:125},(_,i)=>pair(i)).flat();
  for(let i=0;i<500;i++){
    rows.push({role:'probe',text:'wait '+i});
    trimDialogue(rows);
  }
  assert.equal(rows.length,300);
  assert.deepEqual(rows.slice(0,2),pair(0));
  assert.equal(rows[250].text,'wait 450');
});

test('旧档相邻问答和新轮次分开判定，失败、主动发言和孤立记录不算答复',()=>{
  const rows=Array.from({length:50},(_,i)=>pair(i)).flat();
  assert.equal(conversation(rows).recent.length,80);
  assert.equal(conversation(rows,true).replyState.lastInbound,'answered');
  const [u,a]=pair(111);
  assert.equal(conversation([u,{...a,channel:'本地主动'}],true).replyState.lastInbound,'unknown');
  assert.equal(conversation([{...u,turnId:'a'},{...a,turnId:'b'}],true).replyState.lastInbound,'unknown');
  const failure=conversation([{...u,failed:true},a],true);
  assert.deepEqual(failure.replyState,{lastInbound:'failed_or_unconfirmed',pending:0,allowRetry:false});
  assert.equal(failure.recent.length,0);
  assert.equal(blockProbe(rows,{intent:'event',reply:'新的事件',eventId:'abc'},{event:{id:'abc'}}),'');
  assert.ok(blockProbe(rows,{intent:'new_topic',reply:'新的内容',replyTo:1},{}));
});

test('聊天超过旧阈值仍保留上下文，超预算按轮裁剪并保住当前提问与记忆',()=>{
  const recent=Array.from({length:20},(_,i)=>pair(i)).flat().map(({role,text})=>({role,text:text+'甲'.repeat(70)}));
  const message='最后一个问题',context={recent,memories:['命中'],recentFacts:['新记忆']};
  const text=JSON.stringify({context,message});
  for(const kind of ['chat','probe','group','visitor']){
    const kept=packPrompt('',text,10000,kind);
    assert.ok(kept.stats.before>3000);
    assert.equal(kept.input,text);
    assert.equal(kept.stats.memoryCount,2);
    const small=packPrompt('',text,4400,kind);
    const packed=JSON.parse(small.input);
    assert.equal(packed.message,message);
    assert.equal(packed.context.recent[0].role,'user');
    assert.equal(packed.context.recent.at(-1).role,'assistant');
    assert.ok(small.stats.historyCount>16&&small.stats.historyCount<40);
    assert.equal(small.stats.memoryCount,2);
    assert.ok(small.stats.estimated<=2640);
  }
});

test('超长上一轮保留首尾，旧图不挤掉本次正文和看图结果',()=>{
  const recent=pair(2).map(m=>({...m,text:'首'+'字'.repeat(4000)+'尾',visual:'旧图'.repeat(400)}));
  const {input,stats}=packPrompt('固定规则',JSON.stringify({context:{recent},message:'新消息',visual:'新图'}),2048,'chat');
  const next=JSON.parse(input);
  assert.equal(next.message,'新消息');
  assert.equal(next.visual,'新图');
  assert.equal(next.context.recent.length,2);
  for(const m of next.context.recent){
    assert.match(m.text,/^首.*中间省略.*尾$/u);
    assert.equal(m.visual,undefined);
  }
  assert.ok(stats.estimated<2048);
});

test('主人聊天和手动探针实际请求，跨轮追问、草稿确认与重复发送拦截',async t=>{
  const rows=Array.from({length:15},(_,i)=>pair(i)).flat();
  rows.push(...pair(999).map(m=>({...m,channel:'QQ',owner:'123456'})));
  writeFileSync(join(dir,'dialogue.json'),JSON.stringify(rows));
  const e=engine(rt),calls=[];
  let answer;
  const server=createServer(async(req,res)=>{
    let body='';for await(const part of req)body+=part;
    calls.push(JSON.parse(JSON.parse(body).messages[1].content));
    res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(answer)}}]}));
  });
  t.after(()=>{e.close();server.close()});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  await e.action('configure',{model:'fake',url:'http://127.0.0.1:'+server.address().port,qqUrl:'ws://127.0.0.1:3001',owner:'123456',temperature:0.3,priceIn:0,priceOut:0});
  const memory={text:'小木船的船帆是用蓝色缎带缝的',tags:['缎带']};
  answer={reply:'记下这个细节了',memory};
  const draft=(await e.action('chat',{text:'说个小细节'})).drafts[0];
  assert.equal(calls[0].context.recent.length,30);
  assert.equal(calls[0].context.recent[0].text,rows[0].text);
  assert.doesNotMatch(JSON.stringify(calls[0]),/第999个旧/);
  answer={reply:'等你接着说'};
  await e.action('chat',{text:'嗯嗯'});
  assert.doesNotMatch(JSON.stringify(calls.at(-1)),/蓝色缎带/);
  await e.action('decide',{id:draft.id,action:'approve',value:memory});
  const state=await e.action('chat',{text:'然后呢？'});
  assert.deepEqual(calls.at(-1).context.recentFacts,[memory.text]);
  assert.equal(state.settings.usage.last.memoryCount,1);
  const w=rt.modules.whale;
  assert.deepEqual(w.forChat('嗯嗯',Date.now()+86401000,false,[]).recentFacts,[]);
  const off=openWhale({conversationKey:'private:0',localMemory:rt.writes,memory:{enabled:false}});
  assert.equal(off.forChat('然后呢',Date.now(),false,['缎带']).recentFacts,undefined);
  assert.deepEqual(off.forChat('然后呢',Date.now(),false,['缎带']).facts,[]);
  await e.action('chat',{text:'缎带是什么颜色？'});
  assert.deepEqual(calls.at(-1).context.memories,[memory.text]);
  assert.deepEqual(calls.at(-1).context.recentFacts,[]);
  answer={reply:'小木船在窗台边。'};
  const replied=await e.action('chat',{text:'那它放哪儿？'});
  assert.deepEqual(calls.at(-1).context.memories,[memory.text]);
  const [u,a]=JSON.parse(readFileSync(join(dir,'dialogue.json'),'utf8')).slice(-2);
  assert.ok(u.turnId&&u.turnId===a.turnId);
  for(const extra of [{intent:'reply'},{},{intent:'new_topic',replyTo:'last'},{intent:'new_topic',reply:'小木船 在窗台边！[表情: 微笑]'}]){
    answer={action:'talk',reply:'还要再回答一遍',memory,...extra};
    const result=await e.action('probe');
    assert.deepEqual(calls.at(-1).replyState,{lastInbound:'answered',pending:0,allowRetry:false});
    assert.ok(calls.at(-1).recent.every(m=>m.role==='assistant'));
    assert.doesNotMatch(JSON.stringify(calls.at(-1)),/那它放哪儿|旧问题|turnId/);
    assert.equal(result.messages.length,replied.messages.length);
    assert.match(result.windows.probe.at(-1).text,/^wait/);
    assert.equal(result.drafts.length,0);
  }
  answer={action:'talk',intent:'new_topic',reply:'出去看晚霞吗？'};
  assert.equal((await e.action('probe')).messages.at(-1).text,answer.reply);
  assert.equal(calls.length,10);
});
