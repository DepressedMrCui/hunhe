import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {WebSocketServer} from 'ws';
import {voiceIntent,voicePolicy} from '../runtime/delivery.mjs';
import {stickerPolicy} from '../runtime/stickers.mjs';
import {conversation} from '../runtime/conversation.mjs';
import {wavFromPcm} from '../companion-gate/host/voice.js';
import {speechConfig,synthesizeDoubao} from '../companion-gate/host/doubao-speech.js';
process.env.SOUL_PROFILE='test';
process.env.SOUL_TEST_DIR=mkdtempSync(join(tmpdir(),'hunhe-delivery-'));
delete process.env.SOUL_TTS_FILE;
const {bootstrap,dir}=await import('../runtime/bootstrap.mjs');
const {engine}=await import('../runtime/engine.mjs');

test('表情只接受本格允许的强烈情绪，间隔六条，旧历史不示范',()=>{
  const choice={name:'盯',emotion:'惊喜'},msg='居然是你亲手做的！';
  const policy=rows=>stickerPolicy(rows,['盯','收到']);
  assert.equal(policy([]).apply('行[表情:盯][表情319]'),'行');
  assert.equal(policy([]).apply('收到呀[表情:收到]',{...choice,name:'收到'}),'收到呀');
  assert.equal(policy([]).apply('好呀',choice),'好呀');
  for(const bad of [{...choice,emotion:'普通'},{...choice,name:'抱抱'},'盯',true])assert.equal(policy([]).apply(msg,bad),msg);
  const sent=policy([]).apply(msg,choice);
  assert.equal(sent,msg+'[表情:盯]');
  const row=text=>({role:'assistant',text,channel:'QQ 主动',at:Date.now()});
  const rows=[row(sent)];
  assert.equal(conversation(rows).recent[0].text,msg);
  for(let i=0;i<6;i++){assert.equal(policy(rows).apply(msg,choice),msg);rows.push(row('好'))}
  assert.equal(policy(rows).apply(msg,choice),sent);
});

test('主人点播、询问、暂停、自主语音冷却及渠道隔离',async()=>{
  for(const text of ['我想听听你的声音','用语音回我','给我发一条语音吧','能不能发条语音','我要听你的声音','发条语音说晚安','念给我听'])assert.equal(voiceIntent(text),'request',text);
  const voice={settings:()=>({enabled:true,spontaneous:true,maxChars:100}),ready:async()=>true};
  const mode=async(rows,text,remote=true)=>(await voicePolicy(voice,rows,text,remote)).mode;
  for(const text of ['别发语音','能发语音吗？','你会不会发语音','发语音失败了','我在开会，发条语音也不方便听','发条语音，还是打字吧','她说想听听你的声音'])assert.equal(await mode([],text),'off',text);
  assert.equal(await mode([],'发语音',false),'off');
  assert.equal(await mode([],'晚安'),'optional');
  const recent=[{role:'assistant',at:Date.now(),audio:{}}];
  assert.equal(await mode(recent,'晚安'),'off');
  assert.equal(await mode(recent,'发条语音'),'requested');
  const pause=[{role:'user',text:'别发语音'}];
  assert.equal(await mode(pause,'晚安'),'off');
  assert.equal(await mode(pause,'发条语音'),'requested');
  assert.equal(await mode([...pause,{role:'user',text:'请发条语音'}],'晚安'),'optional');
  voice.ready=async()=>false;
  assert.equal(await mode([],'发条语音'),'off');
});

test('直连只用本机音色编号，拒绝不完整音频，不把密钥交给模型',async t=>{
  const file=join(process.env.SOUL_TEST_DIR,'voices.txt');
  writeFileSync(file,'appid=example\naccess_token=test-secret\nspeakers=S_a,S_b,S_c  ← 选第三个');
  const config=speechConfig(file);
  assert.equal(config.defaultIndex,3);
  const chunk=JSON.stringify({code:0,data:Buffer.alloc(1200,3).toString('base64')});
  let done=false;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(new URL(url).host,'openspeech.bytedance.com');
    assert.equal(JSON.parse(options.body).req_params.speaker,'S_c');
    assert.doesNotMatch(options.body,/test-secret/);
    return new Response(chunk+(done?'\n{"code":20000000}':''));
  });
  await assert.rejects(synthesizeDoubao(config,'doubao','好',0,'',3000),/不完整/);
  done=true;
  assert.equal((await synthesizeDoubao(config,'3','好',0,'',3000)).length,1200);
  await assert.rejects(synthesizeDoubao(config,'9','好',0,'',3000),/音色/);
});

test('主人 QQ 语音端到端、面板试听与失败回退',async t=>{
  const rt=await bootstrap(),app=engine(rt,{qqWaitMs:5});
  let socket,id=0,fail=false,ack='ok';
  const sent=[],asks=[],tts=[];
  const wav=wavFromPcm(Buffer.alloc(48000,3));
  const server=createServer(async(req,res)=>{
    let raw='';for await(const part of req)raw+=part;
    const body=raw&&JSON.parse(raw);
    if(req.url==='/health')return res.end('{"ok":true,"doubao":true}');
    if(req.url==='/v1/audio/speech'){
      tts.push(body);
      if(fail)res.writeHead(500);
      return res.end(fail?'failed':wav);
    }
    asks.push(JSON.parse(body.messages[1].content));
    const out={voice:true,reply:'做个好梦。[表情:收到]'};
    res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(out)}}]}));
  });
  const ws=new WebSocketServer({server});
  ws.on('connection',s=>{
    socket=s;s.on('message',buf=>{
      const {action,params,echo}=JSON.parse(buf);
      let data=action==='get_login_info'?{user_id:555555}:{online:true},retcode=0;
      if(action.startsWith('send_')){
        sent.push(params);
        if(params.message[0].type==='record'&&ack==='reject')retcode=100;
        data=ack==='unknown'?{}:{message_id:sent.length};
      }
      s.send(JSON.stringify({retcode,echo,data}));
    });
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{app.close();ws.close();server.close()});
  const host='127.0.0.1:'+server.address().port;
  await app.action('configure',{model:'test',url:'http://'+host,qqUrl:'ws://'+host,owner:'123456',temperature:0.5,priceIn:0,priceOut:0});
  const path='/dsh-companion/api/voice';
  const settings=(await app.api('GET',path)).data;
  const values={...settings.values,doubaoUrl:'http://'+host,enabled:true,engine:'doubao'};
  assert.equal((await app.api('PUT',path,{values,revision:settings.revision})).status,200);
  const preview=(await app.api('POST',path+'/preview',{query:'测试'})).data;
  assert.equal(preview.base64,wav.toString('base64'));
  assert.equal(sent.length,0);
  await app.action('connect');
  async function until(check){
    for(let i=0;i<200;i++){const s=await app.action('state');if(check(s))return s;await sleep(15)}
    assert.fail('等待超时 '+(await app.action('state')).lastError);
  }
  await until(s=>s.qq==='已连接');
  async function receive(text){
    const count=asks.length;
    socket.send(JSON.stringify({post_type:'message',message_type:'private',message_id:++id,user_id:123456,message:text}));
    return until(s=>asks.length>count&&!s.busy);
  }
  await receive('你好');
  assert.equal(sent[0].message[0].type,'text');
  const s=await receive('给我发一条语音');
  assert.equal(sent[1].user_id,123456);
  assert.deepEqual(sent[1].message,[{type:'record',data:{file:'base64://'+wav.toString('base64')}}]);
  assert.match(asks.at(-1).context.delivery.voice,/"voice":true/);
  assert.equal(tts.at(-1).input,'做个好梦。');
  assert.equal(s.windows.owner.at(-1).audio.durationMs,1000);
  assert.equal((await app.action('injections')).selected.delivery.result,'语音已发送');
  assert.doesNotMatch(readFileSync(join(dir,'dialogue.json'),'utf8'),/base64|voice":true/);
  await receive('别发语音');
  assert.equal(sent[2].message[0].type,'text');
  fail=true;await receive('发语音');
  assert.equal(sent[3].message[0].type,'text');
  fail=false;ack='reject';await receive('发语音');
  assert.deepEqual(sent.slice(4).map(x=>x.message[0].type),['record','text']);
  ack='unknown';const end=await receive('发语音');
  assert.equal(sent.length,7);assert.equal(end.windows.owner.at(-1).failed,true);
  assert.match(end.lastError,/未确认/);
  await app.action('chat',{text:'发条语音'});
  assert.equal(sent.length,7);
  assert.equal(tts.length,5);
});
