import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {WebSocketServer} from 'ws';

process.env.SOUL_PROFILE='test';
process.env.SOUL_TEST_DIR=mkdtempSync(join(tmpdir(),'hunhe-media-'));
const {bootstrap,dir}=await import('../runtime/bootstrap.mjs');
const {engine}=await import('../runtime/engine.mjs');
const {cachedImage,outgoing,localImage,collectImages}=await import('../runtime/media.mjs');
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const image={type:'image',data:{file:'one.png',url:'http://127.0.0.1/private?secret=1'}};
const dataUrl='data:image/png;base64,'+png;

test('仅解析安全图片和表情编号，拒绝任意文件、内网地址以及伪图片',async()=>{
  assert.throws(()=>localImage('data:image/png;base64,SGVsbG8='));
  assert.equal(cachedImage('../model.json'),undefined);
  let gets=0;
  const [bad]=await collectImages([{label:'图片',data:{...image.data,file:'../secret'}}],()=>{gets++});
  assert.equal(gets,0);assert.ok(bad.error);
  assert.deepEqual(outgoing('你好[表情： 盯][表情: 嫌弃]').message,[{type:'text',data:{text:'你好'}},{type:'face',data:{id:'269'}}]);
  assert.equal(outgoing('[表情: 嫌弃]').message[0].data.id,'323');
  assert.equal(outgoing('[表情319]').message[0].data.id,'319');
  assert.equal(outgoing('[表情:../../file]').message[0].data.text,'🙂');
  for(const id of ['gentle','possessive','tsundere']){
    const pack=JSON.parse(readFileSync(new URL('../companion-gate/data/tone-packs/'+id+'.json',import.meta.url)));
    for(const s of Object.values(pack.stages))for(const name of s.allowedStickers)
      assert.equal(outgoing('[表情:'+name+']').message[0].type,'face');
  }
});
test('模拟 NeroNet 收图、独立看图、原路发送和本地聊天',async t=>{
  const e=engine(await bootstrap(),{qqWaitMs:25}),sent=[],calls=[],gets=[],vision=[];
  let socket,badVision=false;
  const api=createServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    const body=JSON.parse(raw),input=body.messages.at(-1).content;
    let out;
    if(body.model==='eyes'){
      vision.push({input,auth:req.headers.authorization});
      if(badVision){res.writeHead(400);res.end();return}
      out={description:'一张白底图'};
    }else{
      calls.push(JSON.parse(input));
      out=JSON.parse(input).context.channel?{reply:'笑得眼泪都出来了！',sticker:{name:'偷笑',emotion:'大笑'}}:{reply:'看到了[表情: 盯]'};
    }
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(out)}}]}));
  });
  const server=new WebSocketServer({server:api});
  server.on('connection',s=>{
    socket=s;s.on('message',raw=>{
      const {action,params,echo}=JSON.parse(raw);
      let data=action==='get_login_info'?{user_id:555555}:{online:true};
      if(action==='get_image'){
        gets.push(params.file);
        data=params.file==='bad.png'?{content_error:'not found'}:{file:'base64://'+png,padding:'A'.repeat(1500000)};
      }
      if(action.startsWith('send_'))sent.push(params);
      s.send(JSON.stringify({echo,retcode:0,data}));
    });
  });
  api.listen(0,'127.0.0.1');await once(api,'listening');
  t.after(()=>{e.close();server.close();api.close()});
  const state=()=>e.action('state');
  async function wait(pred){
    for(let i=0;i<180;i++){if(await pred())return;await sleep(15)}
    assert.fail('等待消息超时 '+(await state()).lastError);
  }
  const addr='127.0.0.1:'+api.address().port;
  const cfg={model:'text',url:'http://'+addr+'/v1',qqUrl:'ws://'+addr,owner:'123456',groups:'444444',visitors:true,visitorWhitelist:'888888',priceIn:0,priceOut:0,temperature:0.5,key:'text-secret'};
  async function connect(options={}){
    await e.action('configure',{...cfg,...options});await e.action('connect');await wait(async()=>(await state()).qq==='已连接');
  }
  const send=(message_id,message,extra={})=>socket.send(JSON.stringify({message_type:'private',user_id:123456,post_type:'message',message_id,message,...extra}));
  const done=n=>wait(async()=>sent.length===n&&!(await state()).busy);
  await connect();
  await t.test('纯图走 get_image，超过旧帧上限仍能收取。未点名、重复或补发消息不取图',async()=>{
    send(20,[image],{user_id:88888,sub_type:'friend'});
    send(21,[image],{user_id:777777,sub_type:'group',sender:{group_id:444444}});
    send(2,[image],{neronet_backfill:true});send(3,[image],{message_type:'group',group_id:444444});
    send(1,[image]);send(1,[image]);await done(1);
    assert.deepEqual(gets,['one.png']);assert.equal(vision.length,0);
    assert.deepEqual((await e.action('socialView',{kind:'visitor'})).rooms,[]);
    const row=(await state()).windows.owner[0];
    assert.equal(cachedImage(row.images[0].id).bytes.toString('base64'),png);
    assert.match(calls[0].visual,/未启用/);
    assert.equal(sent[0].message.length,1);assert.equal(sent[0].message[0].data.text,'看到了');
  });
  const opts={visionUrl:cfg.url+'/eyes',visionModel:'eyes'};
  await connect(opts);
  await t.test('图片交给看图接口，文本模型只收描述。另一接口不继承聊天密钥',async()=>{
    send(4,[{type:'text',data:{text:'你看看'}},image]);await done(2);
    assert.equal(vision.length,1);assert.equal(vision[0].auth,undefined);
    assert.equal(vision[0].input[1].image_url.url,dataUrl);
    assert.doesNotMatch(JSON.stringify(vision[0]),/你看看|主人/);
    assert.match(calls.at(-1).visual,/白底图/);
    assert.doesNotMatch(JSON.stringify(calls),/base64|secret=1/);
    send(5,'[CQ:image,file=bad.png]');await done(3);
    assert.match(calls.at(-1).visual,/未能取得/);
    assert.equal(vision.length,1);
  });
  await t.test('群聊和访客纯表情，默认不外发原图，使用同名本地贴图',async()=>{
    mkdirSync(join(dir,'stickers'),{recursive:true});writeFileSync(join(dir,'stickers','偷笑.png'),Buffer.from(png,'base64'));
    send(6,[{type:'mface',data:{summary:'开心',file:'base64://'+png}}],{user_id:888888});await done(4);
    assert.match(calls.at(-1).message,/开心/);assert.equal(sent.at(-1).user_id,888888);
    assert.equal(sent.at(-1).message[1].data.file,'base64://'+png);
    send(7,'[CQ:at,qq=555555][CQ:sticker,file=one.png]',{message_type:'group',group_id:444444,user_id:888888});await done(5);
    assert.equal(sent.at(-1).group_id,444444);assert.equal(vision.length,1);
    const group=await e.action('socialView',{kind:'group'});
    assert.ok(group.messages.every(m=>m.images[0].id));
  });
  await t.test('本地图片与模型失败回退',async()=>{
    badVision=true;
    const data=await e.action('chat',{text:'看看',image:dataUrl});
    assert.match(calls.at(-1).visual,/看图失败.*400/);
    assert.ok(data.messages[0].images[0].id);
    assert.doesNotMatch(readFileSync(join(dir,'dialogue.json'),'utf8'),/base64|secret=1/);
  });
});
