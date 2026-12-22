import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync} from 'node:fs';
import {WebSocketServer} from 'ws';

process.env.SOUL_PROFILE='test';
process.env.SOUL_TEST_DIR=mkdtempSync(join(tmpdir(),'hunhe-studio-'));
const {bootstrap}=await import('../runtime/bootstrap.mjs');
const {engine}=await import('../runtime/engine.mjs');
const {artIntent}=await import('../runtime/owner-art.mjs');
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const pic=n=>Buffer.concat([Buffer.from(png,'base64'),Buffer.from([n])]);
const image=n=>({type:'image',data:{file:'base64://'+pic(n).toString('base64')}});
const wait=async pred=>{
  for(let i=0;i<250;i++){if(await pred())return;await sleep(30)}
  assert.fail('等待模拟任务超时');
};

test('普通图片、闲聊、拒绝和询问不应触发消费或入柜',()=>{
  for(const text of ['图片好看吗','你今天在干嘛','不要生图','如何根据日程生图','他问“给我画一张”','你会画图吗','生成图片失败了','我发给你的照片好看吗','你拍的照片','生图费多少钱','生图功能']){
    assert.equal(artIntent(text).draw,false,text);
  }
  for(const text of ['按日程生图','发张自拍给我','用这张图画一张照片','换上这件给我看看','帮我生成一张图片'])assert.ok(artIntent(text).draw,text);
  assert.equal(artIntent('别放进衣柜，只用这张图生图').save,false);
  assert.equal(artIntent('把这件衣服放进你的衣柜').save,true);
});

test('独立版创作 · 模拟 Seedance 异步任务、主人来图和 QQ 回执',async t=>{
  const rt=await bootstrap(),jobs=[],uploads=[],sent=[],polls=[];
  let app=engine(rt,{qqWaitMs:120}),socket,garment=false,seq=0,modelCalls=0,modelsDown=false,visionCalls=0;
  const service=createServer(async(req,res)=>{
    const parts=[];for await(const b of req)parts.push(b);
    const body=Buffer.concat(parts),url=req.url;
    const ok=v=>res.end(JSON.stringify(v));
    if(url==='/v1/files/upload'){
      uploads.push(body);return ok({url:'https://assets.invalid/ref-'+uploads.length});
    }
    if(url==='/v1/chat/completions'){
      modelCalls++;
      if(modelsDown){res.writeHead(503);return res.end()}
      const {model,messages}=JSON.parse(body);
      if(model==='eyes')visionCalls++;
      if(messages[0].content.includes('我正要去试穿')){
        return ok({choices:[{finish_reason:'stop',message:{content:JSON.stringify({reply:'我倒要看看你挑衣服的眼光。',imagePrompt:'不应进入创作参数'})}}]});
      }
      const out=model==='eyes'?{description:'测试照片',garments:[{clothingOnly:garment,front:true,side:true,back:true,sameOutfit:true,name:'青色外套'}]}:
        {reply:'好呀',imagePrompt:'晨光里的公园，坐在长椅上，穿上来图的衣服'};
      return ok({choices:[{finish_reason:'stop',message:{content:JSON.stringify(out)}}]});
    }
    if(url.endsWith('/estimate'))return ok({amount:0.1});
    if(url.endsWith('/generations')){
      jobs.push(JSON.parse(body));
      return url.includes('music')?ok({task_id:'song'}):ok({id:'image'+jobs.length});
    }
    if(url==='/result.png')return res.end(pic(9));
    if(url==='/result.mp3')return res.end(Buffer.from('ID3sample'));
    polls.push(url);
    if(url==='/v1/music/tasks/song')return ok({data:{status:'completed',result:{music:[{audio_url:base+'/result.mp3'}]}}});
    if(url.startsWith('/v1/image/generations/'))return ok({data:{status:'SUCCESS',result_url:base+'/result.png'}});
    res.writeHead(404);res.end();
  });
  const ws=new WebSocketServer({server:service});
  ws.on('connection',s=>{
    socket=s;s.on('message',raw=>{
      const q=JSON.parse(raw);
      if(q.action.startsWith('send_')||q.action==='upload_private_file')sent.push(q);
      const data=q.action==='get_login_info'?{user_id:555555}:{online:true,message_id:sent.length};
      s.send(JSON.stringify({echo:q.echo,retcode:0,data}));
    });
  });
  service.listen(0,'127.0.0.1');await once(service,'listening');
  t.after(()=>{app.close();ws.close();service.close()});
  const base='http://127.0.0.1:'+service.address().port;
  const cfg={model:'text',visionModel:'eyes',url:base+'/v1',qqUrl:base.replace('http','ws'),owner:'123456',groups:'444444',temperature:0,priceIn:0,priceOut:0};
  const api=async(path,data)=>{
    const r=await app.api(data?'POST':'GET','/dsh-companion/api/creation/'+path,data??null);
    assert.ok(r.status<300,r.data?.error||path);
    return r.data;
  };
  const state=()=>app.action('state');
  const post=(text,n,group=false)=>{
    const msg={post_type:'message',message_type:group?'group':'private',user_id:123456,message_id:++seq,
      ...(group?{group_id:444444}:{}),message:[...(group?[{type:'at',data:{qq:555555}}]:[]),
      ...(n?[image(n)]:[]),{type:'text',data:{text}}]};
    socket.send(JSON.stringify(msg));
  };
  const send=async(text,n,group=false)=>{
    const count=sent.length;
    post(text,n,group);
    await wait(async()=>sent.length>count&&!(await state()).busy);
  };
  const wardrobe=async()=>(await api('assets')).entries.filter(r=>r.kind==='wardrobe');
  const settings=await api('settings');
  for(const k of ['image','song'])Object.assign(settings[k],{flavor:'seedance',base,model:k==='image'?'test-image':'suno',key:'test'});
  await api('settings',settings);
  await app.action('configure',cfg);await app.action('connect');await wait(async()=>(await state()).qq==='已连接');
  await t.test('人物上传后设为基底，原图可读取',async()=>{
    const row=await api('assets',{kind:'cast',name:'主角',base64:pic(1).toString('base64')});
    await api('base',{id:row.id});
    assert.equal((await api('assets')).base.id,row.id);
    assert.equal((await api('base',{id:row.id})).base.kind,'base');
  });
  await t.test('普通照片只缓存，明确指示或标准服装三视图才入柜，群聊不起作用',async()=>{
    await send('放进衣柜，给我画一张',2,true);
    await send('好看吗',2);
    assert.equal((await wardrobe()).length,0);
    await send('帮我把这件衣服放进衣柜');
    await send('把这件衣服放进衣柜',2);
    assert.equal((await wardrobe()).length,1);
    garment=true;
    await send('别放入衣柜',3);
    assert.equal((await wardrobe()).length,1);
    await send('',4);
    assert.equal((await wardrobe()).length,2);
    assert.equal(jobs.length,0);
    garment=false;
  });
  await t.test('主人追问用图，基底在前，临时参考不进衣柜，轮询、下载、私发各一次',async()=>{
    await send('看这张',5);
    await send('用刚才的图给我画一张');
    await wait(()=>jobs.length===1&&!rt.creation.busy);
    assert.equal(jobs[0].images.length,2);
    assert.ok(uploads[0].includes(pic(1))&&uploads[1].includes(pic(5)));
    assert.match(jobs[0].prompt,/晨光里的公园/);
    assert.ok(jobs[0].prompt.includes(rt.modules.life.at().current.activity));
    assert.equal((await wardrobe()).length,2);
    await sleep(4100);app.tick();app.tick();
    await wait(async()=>(await api('jobs')).jobs[0].delivery?.status==='submitted');
    const j=(await api('jobs')).jobs[0];
    assert.equal(j.status,'done');assert.deepEqual(j.refs.map(r=>r.kind),['base','temporary']);
    assert.equal(sent.at(-1).params.user_id,123456);
    assert.equal(sent.at(-1).params.message[0].data.file,'base64://'+pic(9).toString('base64'));
    assert.equal(sent.at(-1).action,'send_private_msg');
    const count=sent.length;await api('send',{jobId:j.id,index:1});
    assert.equal(sent.length,count);
    assert.equal(polls.length,1);
  });
  await t.test('QQ 先说试穿再单独发图，不依赖识图和聊天接口，成品仅私发一次',async()=>{
    await send('旧图',6);
    const before=modelCalls,start=sent.length;
    modelsDown=true;
    await send('给你选了一件英姿飒爽的装备，拿去试穿一下。');
    assert.equal(jobs.length,1);
    assert.match(JSON.stringify(sent.at(-1).params.message),/照片|图呢/);
    await send('',7);
    await wait(()=>jobs.length===2&&!rt.creation.busy);
    assert.equal(modelCalls,before+2);
    assert.doesNotMatch(JSON.stringify(sent.at(-1).params.message),/排队|接口|生图|已提交|队列/);
    modelsDown=false;
    assert.match(jobs[1].prompt,/全身试穿效果图/);
    assert.match(jobs[1].prompt,/仅从图2提取服装/);
    assert.ok(jobs[1].prompt.includes(rt.modules.life.at().current.activity));
    assert.equal(jobs[1].images.length,2);
    assert.ok(uploads[2].includes(pic(1))&&uploads[3].includes(pic(7)));
    assert.equal((await wardrobe()).length,2);
    // 同一条 QQ 消息重复投递。
    socket.send(JSON.stringify({post_type:'message',message_type:'private',user_id:123456,message_id:seq,message:[image(7)]}));
    await sleep(4100);app.tick();app.tick();
    await wait(async()=>(await api('jobs')).jobs[0].delivery?.status==='submitted');
    assert.equal(jobs.length,2);assert.equal(sent.length,start+3);
    assert.equal(sent.at(-1).action,'send_private_msg');
    assert.equal(sent.at(-1).params.user_id,123456);
    assert.equal(sent.at(-1).params.message[0].data.file,'base64://'+pic(9).toString('base64'));
  });
  await t.test('一轮内文字、图片与补充合并，仅建一单，真实入队后才回复；撤销或建单失败时不报成功',async()=>{
    const before=modelCalls,start=sent.length;
    const eyesBefore=visionCalls;
    post('我重新准备了，可以拿去试穿了');
    await wait(async()=>(await state()).busy===1);
    app.tick();
    await app.action('probe');
    assert.equal(modelCalls,before);
    assert.equal(sent.length,start);
    post('',8);
    post('就是这套');
    await wait(async()=>sent.length>start&&!(await state()).busy);
    assert.equal(sent.length,start+1);
    assert.match(JSON.stringify(sent.at(-1).params.message),/我倒要看看你挑衣服的眼光/);
    assert.equal(modelCalls,before+1);
    assert.equal(visionCalls,eyesBefore);
    await wait(()=>jobs.length===3&&!rt.creation.busy);
    assert.doesNotMatch(jobs[2].prompt,/不应进入创作参数/);
    assert.ok(uploads[4].includes(pic(1))&&uploads[5].includes(pic(8)));
    assert.equal((await state()).windows.owner.at(-2).text,'我重新准备了，可以拿去试穿了\n[图片]\n就是这套');
    modelsDown=false;
    post('试穿一下');post('',9);await send('算了，先别试穿');
    assert.equal(jobs.length,3);
    assert.doesNotMatch(JSON.stringify(sent.at(-1).params.message),/已排队/);
    const submit=rt.creation.submit;
    try{
      rt.creation.submit=()=>{throw Object.assign(Error('队列满'),{stateCode:'queue_full'})};
      await send('拿去试穿吧',8);
      assert.match(JSON.stringify(sent.at(-1).params.message),/没顾上试/);
      assert.doesNotMatch(JSON.stringify(sent.at(-1).params.message),/排队|队列|我倒要看看/);
      assert.match((await state()).lastError,/队列满/);
    }finally{rt.creation.submit=submit}
    await sleep(4100);app.tick();
    await wait(async()=>(await api('jobs')).jobs[0].delivery?.status==='submitted');
    assert.equal(jobs.length,3);
    assert.equal(sent.at(-1).params.user_id,123456);
    assert.equal(sent.at(-1).params.message[0].data.file,'base64://'+pic(9).toString('base64'));
  });
  await t.test('日程与音乐任务重启后自动续查，不重复提交，不自动私发',async()=>{
    const old=jobs.length;
    const count=sent.length;
    for(const kind of ['image','song']){
      await api('jobs',{kind,operationId:randomUUID(),prompt:'测试',schedule:true});
      await wait(()=>!rt.creation.busy);
    }
    assert.equal(jobs.length,old+2);
    assert.ok(jobs[old].prompt.includes(rt.modules.life.at().current.activity));
    assert.equal(jobs[old+1].version,'v6');
    app.close();app=engine(await bootstrap(),{qqWaitMs:120});
    await sleep(4100);
    await wait(async()=>{app.tick();return (await api('jobs')).jobs.every(j=>j.status==='done')});
    assert.equal(polls.length,old+2);assert.equal(jobs.length,old+2);assert.equal(sent.length,count);
    const all=(await api('jobs')).jobs;
    assert.equal(all.find(j=>j.kind==='song').files[0].mime,'audio/mpeg');
    await app.action('configure',{...cfg,owner:'654321'});
    const r=await app.api('POST','/dsh-companion/api/creation/send',{jobId:all.find(j=>j.origin==='owner').id,index:1});
    assert.ok(r.status>=400);assert.equal(sent.length,count);
  });
});
