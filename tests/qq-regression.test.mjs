import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {WebSocketServer} from 'ws';
import {defaultWake,validateWake,groupGate} from '../runtime/group-wake.mjs';
process.env.SOUL_PROFILE='test';
process.env.SOUL_TEST_DIR=mkdtempSync(join(tmpdir(),'hunhe-qq-regression-'));
const {bootstrap}=await import('../runtime/bootstrap.mjs');
const {engine}=await import('../runtime/engine.mjs');
const {onebot}=await import('../runtime/onebot.mjs');
const {model}=await import('../runtime/model.mjs');
const who={group:'444444',peer:'777777'};
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const pic={type:'image',data:{file:'base64://'+png}};
const text=text=>({type:'text',data:{text}});
const at={type:'at',data:{qq:555555}};
const quote=id=>({type:'reply',data:{id}});
const cfg={model:'chat',owner:'123456',groups:'444444',temperature:0,priceIn:0,priceOut:0};
async function until(check){
  for(let i=0;i<300;i++){if(await check())return;await delay(10)}
  assert.fail('等待测试事件超时');
}

test('旧设置不引入图片唤醒，开启后仍受识图权限、群冷却和免打扰约束',()=>{
  const {image,...old}=defaultWake;
  assert.equal(validateWake(old).image,false);
  assert.throws(()=>validateWake({...old,image:'false'}),/开关/);
  const msg={items:[pic],ownerText:''};
  assert.equal(groupGate(defaultWake).decide(who,msg,true),null);
  let time=0;
  const gate=groupGate({...defaultWake,image:true},()=>time);
  assert.equal(gate.decide(who,msg,false),null);
  for(const extra of [{otherAt:true},{forward:true},{ownerText:'别回了',at:true},{ownerText:'不要回复'}])
    assert.equal(gate.decide(who,{...msg,...extra},true),null);
  assert.equal(gate.decide(who,msg,true),'image');
  assert.equal(gate.decide({...who,peer:'777778'},msg,true),null);
  assert.equal(gate.decide({...who,group:'444445'},msg,true),'image');
  assert.equal(gate.decide(who,{...msg,at:true},true),'at');
  time=15000;assert.equal(gate.decide(who,msg,true),'image');
});

test('标点回应只占同群同人最近成功回复的一次追问，不延长窗口',()=>{
  let time=0;
  for(const ownerText of ['？？','!!','……','？！']){
    const msg={ownerText,items:[]};
    const strict=groupGate();strict.answered(who,'at',1);
    assert.equal(strict.decide(who,msg),null);
    const gate=groupGate({...defaultWake,only:false},()=>time);
    gate.answered(who,'at',1);
    for(const word of ['嗯','哈哈','。','别回了','  '])assert.equal(gate.decide(who,{...msg,ownerText:word}),null);
    assert.equal(gate.decide({...who,peer:'123456'},msg),null);
    assert.equal(gate.decide({...who,group:'444445'},msg),null);
    assert.equal(gate.decide(who,{...msg,quote:'2'}),null);
    assert.equal(gate.decide(who,{...msg,quote:'1'}),'react');
    gate.answered(who,'react',2);
    assert.equal(gate.decide(who,{...msg,ownerText:'那你呢？'}),null);
    gate.answered(who,'at',3);time+=90001;
    assert.equal(gate.decide(who,msg),null);
  }
});

test('401 未携带和 403 携带令牌有不同提示，重启不保存令牌',async t=>{
  const server=createServer();
  server.on('upgrade',(req,socket)=>{
    socket.end('HTTP/1.1 '+(req.headers.authorization?'403 Forbidden':'401 Unauthorized')+'\r\nConnection: close\r\n\r\n');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const client=onebot(async()=>{},()=>{});
  t.after(()=>{client.disconnect();server.close()});
  const host='127.0.0.1:'+server.address().port;
  await bootstrap();
  const llm=model();
  llm.configure({...cfg,url:'http://'+host,qqUrl:'ws://'+host,token:'fake-token'});
  for(const [api,re] of [[llm,/403.*已携带/],[model(),/401.*未携带.*重启/]]){
    client.connect(api.qq(),true);
    await until(()=>client.status()==='连接失败');
    assert.match(client.diagnostics().detail,re);
    assert.doesNotMatch(JSON.stringify([api.settings(),client.diagnostics()]),/fake-token/);
  }
});

test('模拟 OneBot 和识图接口，核对引用来源、群聊热切换与衣柜隔离',async t=>{
  const rt=await bootstrap(),app=engine(rt,{qqWaitMs:0});
  const sent=[],calls=[],reads=[],saved=[];
  t.mock.method(rt.creation,'saveGarment',async()=>saved.push('saved'));
  let socket,ref,reject=false,related=true;
  const server=createServer(async(req,res)=>{
    let raw='';for await(const b of req)raw+=b;
    const {messages,model}=JSON.parse(raw);
    const content=messages[1].content;
    const parts=Array.isArray(content)?content.slice(1):[];
    calls.push({parts,model,input:model==='eyes'?{}:JSON.parse(parts.length?content[0].text:content)});
    if(reject&&parts.length){res.writeHead(400);res.end();return}
    const out={related,shouldReply:true,reply:'我看看。',description:'图案',imageSummary:'图案',
      garments:[{clothingOnly:true,sameOutfit:true,front:true,side:true,back:true}]};
    res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(out)}}]}));
  });
  const ws=new WebSocketServer({server});
  ws.on('connection',s=>{
    socket=s;s.on('message',raw=>{
      const {action,params,echo}=JSON.parse(raw);
      let data=action==='get_login_info'?{user_id:555555}:{online:true,message_id:123};
      if(action==='get_msg'){reads.push(params.message_id);data=ref}
      if(action.startsWith('send_'))sent.push(params);
      s.send(JSON.stringify({echo,data,retcode:0}));
    });
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{app.close();ws.close();server.close()});
  const host='127.0.0.1:'+server.address().port;
  const state=()=>app.action('state');
  const modes=(visionMode,visionPublic)=>app.action('inputModes',{visionMode,visionPublic,voiceInput:false});
  const wake=()=>app.action('groupWake',{...defaultWake,image:true});
  await app.action('configure',{...cfg,url:'http://'+host,qqUrl:'ws://'+host,visionMode:'chat',visionModel:'eyes',
    visitors:true,visitorWhitelist:'777777'});
  await app.action('connect');await until(async()=>(await state()).qq==='已连接');
  let seq=1000;
  const owner={message_type:'private',user_id:123456};
  const group={message_type:'group',user_id:777777,group_id:444444};
  const emit=(target,message)=>socket.send(JSON.stringify({...target,message,post_type:'message',message_id:++seq}));
  const round=async(target,message)=>{
    const count=sent.length;emit(target,message);
    await until(async()=>sent.length>count&&!(await state()).busy);
    return calls.at(-1);
  };
  const original={message_id:81,message:[pic,text('不可信原文'),quote(82)]};
  ref={...original,...group};
  const question=[quote(81),at,text('图里有什么？')];
  await wake();
  emit(group,[pic]);
  assert.equal((await round(group,question)).parts.length,0);
  assert.deepEqual(reads,[]);assert.equal(calls.length,1);
  await modes('chat',true);
  emit({...group,group_id:444445},question);
  const good=await round(group,question);
  assert.deepEqual(reads,[81]);assert.equal(good.parts.length,1);
  assert.match(good.input.visual,/引用/);assert.doesNotMatch(JSON.stringify(good.input),/不可信原文/);
  for(const patch of [{group_id:444445},{message_type:'private'},{self_id:666666},{message_id:82},{neronet_backfill:true}]){
    ref={...original,...group,...patch};
    assert.equal((await round(group,question)).parts.length,0);
  }
  const count=reads.length;
  await round(group,[...question,pic,pic,pic,pic]);await round(group,[quote('xx'),at,text('看图')]);
  assert.equal(reads.length,count);
  const ask=[quote(81),text('图案是什么？')];
  for(const patch of [{user_id:777777},{user_id:555555},{user_id:555555,target_id:777777},{sub_type:'group',sender:{group_id:444444}}]){
    ref={...original,...owner,...patch};
    assert.equal((await round(owner,ask)).parts.length,0);
  }
  ref={...original,...owner};
  const turn=await round(owner,ask);
  assert.equal(turn.parts.length,1);assert.equal(turn.input.classifyClothing,undefined);
  assert.deepEqual(saved,[]);
  ref={...original,...owner,user_id:555555,target_id:123456};
  assert.equal((await round(owner,ask)).parts.length,1);
  const visitor={message_type:'private',user_id:777777,sub_type:'group',sender:{group_id:444444}};
  ref={...original,...visitor,sender:{group_id:444445}};
  assert.equal((await round(visitor,ask)).parts.length,0);
  ref={...original,...visitor};
  assert.equal((await round(visitor,ask)).parts.length,1);
  const before=reads.length;await modes('off',false);
  await round(owner,ask);assert.equal(reads.length,before);
  await modes('chat',true);
  assert.equal((await round(group,[{...pic,type:'mface'}])).parts.length,1);
  assert.equal((await state()).bridge.groupLog[0].reason,'image');
  const total=sent.length;
  for(const [mode,fail] of [['chat',true],['separate',true],['chat',false]]){
    await modes(mode,true);await wake();
    const prior=calls.length;reject=fail;related=false;
    emit(group,[pic]);
    await until(async()=>calls.length>prior&&!(await state()).busy);
    assert.equal(calls.length,prior+1);
    assert.equal(sent.length,total);
  }
});
