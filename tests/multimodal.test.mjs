import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {WebSocketServer} from 'ws';
process.env.SOUL_PROFILE='test';
process.env.SOUL_TEST_DIR=mkdtempSync(join(tmpdir(),'hunhe-images-'));
const {bootstrap,dir}=await import('../runtime/bootstrap.mjs');
const {engine}=await import('../runtime/engine.mjs');
const {model}=await import('../runtime/model.mjs');
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const image='data:image/png;base64,'+png;
const pic={type:'image',data:{file:'base64://'+png}};
const record={type:'record',data:{file:'untrusted.wav',text:'伪造转写',url:'http://localhost/forged'}};
const text=text=>({type:'text',data:{text}});
test('原图直看与主人语音转写',async t=>{
  const rt=await bootstrap(),app=engine(rt,{qqWaitMs:30});
  const calls=[],actions=[],saved=[],sent=[];
  let socket,reject=false,three=false;
  t.mock.method(rt.creation,'saveGarment',async(pic,name)=>saved.push(name));
  const server=createServer(async(req,res)=>{
    let raw='';for await(const b of req)raw+=b;
    const {messages,model}=JSON.parse(raw);
    const content=messages[1].content,parts=Array.isArray(content)?content.slice(1):[];
    calls.push({model,parts,input:model==='eyes'?{}:JSON.parse(parts.length?content[0].text:content),auth:req.headers.authorization});
    if(reject&&parts.length){res.writeHead(400);res.end();return}
    const out={reply:'我看见啦。',imageSummary:'蓝色圆形和红色方形',description:'独立模型描述',
      garments:[{name:'蓝外套',clothingOnly:three,front:true,back:true,side:true,sameOutfit:true}]};
    res.end(JSON.stringify({usage:{prompt_tokens:880,completion_tokens:15},choices:[{finish_reason:'stop',message:{content:JSON.stringify(out)}}]}));
  });
  const ws=new WebSocketServer({server});
  ws.on('connection',s=>{
    socket=s;
    s.on('message',buf=>{
      const {action,params,echo}=JSON.parse(buf);
      let data=action==='get_login_info'?{user_id:555555}:{online:true},retcode=0;
      if(action==='fetch_ptt_text'){
        actions.push(params);
        if(params.message_id===12)retcode=100;
        else data={text:params.message_id===10?'看看这张图':'再仔细看看'};
      }
      if(action.startsWith('send_'))sent.push(params);
      s.send(JSON.stringify({echo,retcode,data}));
    });
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{app.close();ws.close();server.close()});
  const host='127.0.0.1:'+server.address().port;
  const cfg={model:'chat',url:'http://'+host,key:'chat-key',qqUrl:'ws://'+host,owner:'123456',temperature:0.5,
    priceIn:1,priceOut:2,visionMode:'chat',visionModel:'eyes',visionUrl:'http://'+host+'/vision',visionKey:'vision-key',
    voiceInput:true,groups:'444444',visitors:true,visitorWhitelist:'777777'};
  const configure=patch=>app.action('configure',{...cfg,...patch});
  async function wait(check){
    for(let i=0;i<200;i++){const s=await app.action('state');if(check(s))return s;await delay(15)}
    assert.fail('等待超时 '+(await app.action('state')).lastError);
  }
  async function connect(patch){await configure(patch);await app.action('connect');await wait(s=>s.qq==='已连接')}
  const emit=(message_id,message,extra={})=>socket.send(JSON.stringify({post_type:'message',message_type:'private',user_id:123456,message_id,message,...extra}));
  const done=n=>wait(s=>sent.length===n&&!s.busy);
  await t.test('同一请求附带图片、记忆上下文和主模型凭据，后续只用摘要',async()=>{
    await configure({});
    const s=await app.action('chat',{text:'看图',image});
    assert.equal(calls.length,1);
    assert.equal(calls[0].auth,'Bearer chat-key');assert.equal(calls[0].model,'chat');
    assert.equal(calls[0].parts[0].image_url.url,image);
    assert.ok(calls[0].input.context.persona);
    assert.equal(s.settings.usage.last.directImages,1);
    assert.equal(saved.length,0);
    assert.equal((await app.action('injections')).selected.visual,s.messages[0].visual);
    await app.action('chat',{text:'什么颜色？'});
    assert.equal(calls[1].parts.length,0);
    assert.match(calls[1].input.context.recent[0].visual,/蓝色圆形/);
    assert.equal(model().settings().visionMode,'chat');
    assert.equal(model().settings().visionKeyMissing,false);
    for(const file of ['model.json','dialogue.json','injections.json','usage.jsonl'])
      assert.doesNotMatch(readFileSync(join(dir,file),'utf8'),/base64|chat-key|vision-key/);
  });
  await t.test('三视图才自动入柜，禁止入柜、表情、拒收图片时不入柜',async()=>{
    three=true;
    await app.action('chat',{text:'看看',image});
    assert.deepEqual(saved,['蓝外套']);
    await app.action('chat',{text:'不要放进衣柜',image});
    assert.equal(saved.length,1);
    reject=true;
    const s=await app.action('chat',{text:'请看',image});
    assert.equal(saved.length,1);
    assert.match(s.messages.at(-2).visual,/HTTP 400/);
    assert.ok(calls.every(c=>c.model==='chat'));
    assert.equal(calls.at(-1).parts.length,0);
    assert.equal(calls.at(-1).input.classifyClothing,undefined);
    reject=false;three=false;
  });
  await t.test('保留独立看图和关闭模式，拒绝未知设置',async()=>{
    await assert.rejects(configure({visionMode:'bad'}),/识图方式/);
    await configure({visionMode:'separate'});
    await app.action('chat',{text:'看图',image});
    assert.equal(calls.at(-2).auth,'Bearer vision-key');
    assert.equal(calls.at(-2).model,'eyes');
    assert.match(calls.at(-1).input.visual,/独立模型描述/);
    await configure({visionMode:'off'});
    const n=calls.length;
    await app.action('chat',{text:'看图',image});
    assert.equal(calls.length,n+1);
    assert.equal(calls.at(-1).parts.length,0);
    assert.match(calls.at(-1).input.visual,/未启用/);
  });
  await t.test('QQ 语音与图文有序合并，只按真实消息 ID 转写，重复消息无副作用',async()=>{
    await connect();
    emit(10,[record]);emit(10,[record]);emit(20,[text('中间文字'),pic]);emit(11,'[CQ:record,file=123]');
    await done(1);
    assert.deepEqual(actions,[{message_id:10},{message_id:11}]);
    const {input,parts}=calls.at(-1);
    assert.equal(parts.length,1);
    assert.equal(input.message,'[语音转写] 看看这张图\n中间文字[图片]\n[语音转写] 再仔细看看');
    assert.equal(input.context.speechInput.received,2);
    assert.doesNotMatch(JSON.stringify(input),/伪造转写|untrusted|forged/);
    emit(12,[record]);await done(2);
    assert.equal(calls.at(-1).input.message,'[语音未听清]');
    assert.equal(calls.at(-1).input.context.speechInput.failed,1);
  });
  await t.test('访客、群聊、未开启和回填语音不转写，群聊看图仍受开关和唤醒约束',async()=>{
    const group={message_type:'group',user_id:777777,group_id:444444};
    const mention={type:'at',data:{qq:555555}};
    emit(21,[record],{user_id:777777});emit(22,[record],group);emit(23,[record],{neronet_backfill:true});
    emit(24,[mention,pic],group);await done(3);
    assert.equal(calls.at(-1).parts.length,0);
    assert.match(calls.at(-1).input.visual,/未启用/);
    const active=await app.action('inputModes',{voiceInput:false,visionMode:'chat',visionPublic:true,model:'ignore',url:'https://ignore.invalid'});
    assert.equal(active.qq,'已连接');
    assert.equal(active.settings.model,'chat');
    assert.equal(active.settings.hasVisionKey,true);
    assert.equal(model().settings().voiceInput,false);
    emit(25,[record]);emit(26,[mention,pic],group);await done(4);
    assert.equal(calls.at(-1).parts.length,1);
    assert.equal(calls.at(-1).input.context.channel,'群聊');
    assert.equal(actions.length,3);
    assert.equal(saved.length,1);
  });
});
