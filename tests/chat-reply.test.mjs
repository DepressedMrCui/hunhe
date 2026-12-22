import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {WebSocketServer} from 'ws';

process.env.SOUL_PROFILE='test';
process.env.SOUL_TEST_DIR=mkdtempSync(join(tmpdir(),'soul-chat-'));
const {bootstrap,dir}=await import('../runtime/bootstrap.mjs');
const rt=await bootstrap();
const {engine}=await import('../runtime/engine.mjs');
const {model}=await import('../runtime/model.mjs');

test('BUG-003 · 真实引擎连接本机模拟模型和带回执的 OneBot',async t=>{
  const e=engine(rt,{qqWaitMs:25}),requests=[],sent=[],answers=[];
  function answer(content,finish_reason='stop',extra={}){
    answers.push({finish_reason,message:{role:'assistant',content,reasoning_content:'不外发的推理',...extra}});
  }
  const server=createServer(async(req,res)=>{
    let body='';for await(const part of req)body+=part;
    requests.push(JSON.parse(body).messages);
    res.end(JSON.stringify({choices:[answers.shift()],usage:{prompt_tokens:50,completion_tokens:20}}));
  });
  const ws=new WebSocketServer({server});
  t.after(()=>{e.close();ws.close();server.close()});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='127.0.0.1:'+server.address().port;
  await e.action('configure',{model:'fake',url:'http://'+base,qqUrl:'ws://'+base,owner:'123456',temperature:0.7,priceIn:0,priceOut:0});
  let peer,connections=0,retcode=0;
  ws.on('connection',socket=>{
    peer=socket;connections++;
    socket.on('message',raw=>{
      const {action,params,echo}=JSON.parse(raw);
      const send=action==='send_private_msg';
      if(send)sent.push(params);
      const data=send?{message_id:sent.length}:action==='get_status'?{online:true}:{user_id:555555};
      socket.send(JSON.stringify({echo,retcode:send?retcode:0,data}));
    });
  });
  const receive=(message_id,message)=>peer.send(JSON.stringify({post_type:'message',message_type:'private',user_id:123456,message_id,message}));
  async function until(done){
    for(let i=0;i<200;i++){
      const state=await e.action('state');
      if(!state.busy&&done(state))return state;
      await sleep(10);
    }
    assert.fail('等待私聊处理超时');
  }
  await e.action('connect');
  await until(s=>s.qq==='已连接');
  await t.test('窗口内连发只答一次，下一轮独立处理，旧表情标签不触发贴图，重复入站不重复计费',async()=>{
    rt.bond.setScore(150,{reason:'panel_slider'});
    answer('  盒饭也能吃出花来。[表情: 嫌弃]  ');
    answer('{"reply":"收到"}');
    receive(71,'盒饭');receive(71,'盒饭');receive(72,'第二句');
    await until(()=>requests.length>=1);
    assert.equal(requests.length,1);
    assert.equal(JSON.parse(requests[0][1].content).message,'盒饭\n第二句');
    receive(73_000,'下一轮');
    const s=await until(()=>requests.length>=2);
    assert.equal(sent.length,2);
    assert.deepEqual(sent[0],{user_id:123456,message:[{type:'text',data:{text:'盒饭也能吃出花来。'}}]});
    assert.equal(sent[1].message[0].data.text,'收到');
    assert.equal(s.settings.usage.calls,2);
    const usage=readFileSync(join(dir,'usage.jsonl'),'utf8');
    assert.deepEqual(usage.trim().split('\n').map(line=>!!JSON.parse(line).plainText),[true,false]);
    assert.doesNotMatch(usage,/盒饭|不外发的推理/);
    assert.equal(s.stage,'熟络拌嘴期');
    assert.equal(s.score,150);
    assert.equal(s.lastError,'');
    assert.equal(s.drafts.length,0);
    assert.deepEqual(s.windows.owner.map(m=>m.text),['盒饭\n第二句','盒饭也能吃出花来。','下一轮','收到']);
    const saved=JSON.parse(readFileSync(join(dir,'dialogue.json'),'utf8'));
    assert.deepEqual(saved,JSON.parse(JSON.stringify(s.windows.owner)));
    assert.ok(saved[0].turnId&&saved[0].turnId===saved[1].turnId);
    assert.notEqual(saved[1].turnId,saved[2].turnId);
    assert.doesNotMatch(requests[1][1].content,/turnId/);
    assert.match(requests[0][0].content,/仅返回一个合法 JSON 对象，不使用 Markdown。$/);
  });
  await t.test('损坏 JSON 不外发，失败记录可见，轮询和下一条成功消息不抹去错误',async()=>{
    const n=requests.length,count=sent.length;
    answer('{"reply":"损坏');receive(73,'失败的消息');
    const s=await until(()=>requests.length>n);
    assert.match(s.lastError,/JSON/);
    assert.equal(sent.length,count);
    assert.equal(s.windows.owner.at(-1).failed,true);
    assert.equal(s.windows.owner.at(-1).text,'失败的消息');
    assert.equal((await e.action('state')).lastError,s.lastError);
    answer('恢复了');receive(74,'下一条');
    const next=await until(()=>requests.length>n+1);
    assert.equal(next.windows.owner.at(-1).text,'恢复了');
    assert.equal(connections,1);
    assert.doesNotMatch(requests.at(-1)[1].content,/失败的消息/);
    assert.equal(next.lastError,s.lastError);
    assert.equal((await e.action('dismissError',{id:s.errorId})).lastError,'');
  });
  await t.test('发送被拒绝不重发、不记成功，不允许旧提示清除新错误',async()=>{
    const count=sent.length,n=requests.length;
    retcode=1;answer('发不出去');receive(75,'测试拒绝');
    const s=await until(()=>requests.length>n);
    assert.equal(sent.length,count+1);
    assert.equal(s.windows.owner.at(-1).failed,true);
    assert.equal(s.windows.owner.at(-1).turnId,undefined);
    assert.match(s.lastError,/OneBot/);
    assert.equal((await e.action('dismissError',{id:'old'})).lastError,s.lastError);
  });
  await t.test('本地聊天兼容纯文本，结构化任务、截断、推理、残缺对象不降级',async()=>{
    answer('[表情: 嫌弃] 好呀');
    const state=await e.action('chat',{text:'本地'});
    assert.equal(state.messages.at(-1).text,'好呀');
    const llm=model();
    for(const kind of ['probe','monthly','review','test']){
      answer('不能当作决策');await assert.rejects(llm.ask(kind,'',''),/JSON/);
    }
    for(const text of ['',null,'[]','null','"字符串"','{"reply":','说明：{"reply":"泄漏"}','```json\n坏数据\n```','<think>内部过程</think>你好']){
      answer(text);await assert.rejects(llm.ask('chat','',''),/JSON|返回内容为空/);
    }
    for(const reason of ['length','content_filter','tool_calls']){
      answer('不是完整回复',reason);await assert.rejects(llm.ask('chat','',''));
    }
    answer('```json\n{"reply":"已处理","tone":null}\n```');
    assert.deepEqual(await llm.ask('chat','',''),{reply:'已处理',tone:null});
  });
  await t.test('公开对话仅接收正常结束的纯文本，探针不能把聊天文字当作主动决策',async()=>{
    const llm=model();
    for(const kind of ['group','visitor']){
      for(const [text,reason,extra] of [
        ['  '],['{"reply":"残缺'],['{"other":"无正文"}'],['[1,2]'],['<think>推理</think>回复'],
        ['普通内容\nreasoning_content: 内部资料'],['纯文本',null],['被截断','length'],
        ['{"reply":"过滤"}','content_filter'],['拒绝内容','stop',{refusal:'拒绝'}],
        ['执行操作','stop',{tool_calls:[{}]}],['调用','stop',{function_call:{}}]
      ]){
        answer(text,reason,extra);await assert.rejects(llm.ask(kind,'',''));
      }
      answer('[表情: 嫌弃] 再说吧。');
      assert.deepEqual(await llm.ask(kind,'',''),{reply:'[表情: 嫌弃] 再说吧。'});
    }
    answer('{"action":"talk","reply":"不发送"}','length');
    await assert.rejects(llm.ask('probe','',''));
    assert.equal(llm.settings().usage.last.responseIssue,'unfinished');
  });
});
