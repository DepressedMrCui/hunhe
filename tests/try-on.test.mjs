import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
process.env.SOUL_PROFILE='test';
process.env.SOUL_TEST_DIR=mkdtempSync(join(tmpdir(),'hunhe-fitting-'));
const {artIntent,ownerArt}=await import('../runtime/owner-art.mjs');
const {artVoice,artDifficulty,artReport,checkFittingReply}=await import('../runtime/art-voice.mjs');
const {conversation}=await import('../runtime/conversation.mjs');
const {localImage}=await import('../runtime/media.mjs');
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const image=localImage('base64://'+png);
const request='给你选了一件英姿飒爽的装备，拿去试穿一下。';

function fixture(){
  const state={time:0,owner:'123456',saved:0,vision:0};
  const ws={};
  const prepare=ownerArt({bindOwner(){},baseCharacter:()=>true,saveGarment(){state.saved++}},
    {},()=>state.owner,()=>{},()=>state.time);
  state.send=async(text,images,opts={})=>{
    const art=await prepare({text,images,ws,event:{account:'555555'},describe(){state.vision++},...opts});
    art?.onSent?.();
    return art;
  };
  state.reset=prepare.reset;
  return state;
}

test('明确试穿才允许创作，讨论、否定、假设、转述不消费',()=>{
  for(const text of ['我重新准备了，可以拿去试穿了','我已经准备好了你可以去试穿了','你现在可以试穿了','拿去试穿吧'])
    assert.equal(artIntent(text).tryOn,true,text);
  for(const text of ['我可以拿去试穿了','我说，可以拿去试穿了','你可以拿去试穿了吗','试穿了','可以拿去试穿了，算了','你可以试穿了，等一下'])
    assert.equal(artIntent(text).draw,false,text);
  for(const text of [request,'试穿一下','请试穿这件衣服','你试穿一下吧','换上这件给我看看'])
    assert.equal(artIntent(text).tryOn,true,text);
  for(const text of ['不要试穿','我想试穿一下','他让我试穿一下','他说“拿去试穿一下”','如果可以，试穿一下','试穿一下？','试穿一下，先别生图','取消，试穿一下','试穿失败','先不试穿，给我看看','你已经试穿了吗','试穿一下，不出图'])
    assert.equal(artIntent(text).draw,false,text);
});

test('超过十秒仍能接上新图片，聊天模型不能替代创作回执',async()=>{
  const f=fixture();
  await f.send('',image);
  const waiting=await f.send('我重新准备了，可以拿去试穿了');
  assert.ok(waiting.onSent);
  f.time+=24000;
  assert.equal((await f.send('',image)).draw,true);
  assert.equal(f.vision,1);
  const ordinary=await f.send('好看吗',image);
  assert.match(checkFittingReply('是这套吗？看着挺酷的，我试试。',ordinary),/想看我穿/);
  assert.equal(checkFittingReply('好看。',ordinary),'好看。');
});

test('拟稿只收角色台词，拒绝进度通报、假完成、假入柜与泄漏的内部信息',async()=>{
  const ctx={persona:'我是魔法学院的学生。',userAddress:'小雨',tone:{mood:'低落'},recent:[],memories:['不可外传']};
  const trying={tryOn:true,draw:true};
  const natural='披风要是拖地，你可得帮我拎着。';
  const line=await artVoice(async(kind,rule,body,signal)=>{
    assert.equal(kind,'chat');assert.ok(signal instanceof AbortSignal);
    const {context}=JSON.parse(body);
    assert.equal(context.persona,ctx.persona);assert.deepEqual(context.tone,ctx.tone);
    assert.equal(context.userAddress,'小雨');
    assert.doesNotMatch(body,/不可外传|base64|artStatus/);
    return {reply:natural,task:{title:'不执行'}};
  },ctx,'试试这件披风',trying);
  assert.equal(line,natural);
  for(const reply of ['试穿图已排队，做好了发给你。','收到图了，还没开始生图。','我穿好了！','已经发给你了。','我把它放进衣柜啦。','现在请先配置 API','你再发一张图吧。']){
    const result=await artVoice(async()=>({reply}),ctx,request,trying);
    assert.notEqual(result,reply);
    assert.doesNotMatch(result,/排队|任务|API|生图|衣柜/);
  }
  const wait=await artVoice(async()=>({reply:'我去试试'}),ctx,request,{waiting:true});
  assert.match(wait,/照片|图/);
  assert.equal(checkFittingReply('我在食堂排队，今天有炸鸡。'),'我在食堂排队，今天有炸鸡。');
  assert.doesNotMatch(checkFittingReply('已经排队啦。',{unconfirmed:true,hasPhoto:true}),/排队/);
  assert.doesNotMatch(checkFittingReply('还没开始生图。',{unconfirmed:true,hasPhoto:true}),/生图|试穿/);
  assert.equal(checkFittingReply('已经提交生图任务',{cancelled:true,unconfirmed:true}),'好，那就先不试了。');
  for(const code of ['resend','saveFailed','base','provider_unconfigured','queue_full','unknown']){
    assert.doesNotMatch(artDifficulty(code),/任务|配置|接口|排队|模型|回执|API|生图|基底/);
  }
});

test('旧创作回执不喂回模型，保留联系时间、用户原话和真实记录',()=>{
  const rows=['试穿图已排队，做好了发给你。','收到图了，还没开始生图。','我在食堂排队。'].flatMap((answer,i)=>[
    {at:100+i*2,channel:'QQ',role:'user',text:'试穿图已排队是什么意思？',turnId:i},
    {at:101+i*2,channel:'QQ',role:'assistant',text:answer,turnId:i}
  ]);
  assert.equal(conversation(rows).recent.length,2);
  assert.equal(conversation(rows).recent[0].text,rows[4].text);
  assert.equal(conversation(rows,true).recent[0].text,rows[5].text);
  assert.equal(conversation(rows.slice(0,4),true,24,60103).contactTime.exchangeMin,1);
  assert.ok(artReport(rows[1].text));assert.ok(artReport(rows[3].text));
});

test('图文同发或先图后文，支持明确入柜，普通试穿只用临时参考',async()=>{
  const f=fixture();
  assert.equal((await f.send(request,image)).photos[0].cacheId,image[0].id);
  assert.equal(f.vision,0);
  await f.send('',image);
  assert.equal(f.vision,1);
  assert.equal((await f.send('试穿一下')).draw,true);
  assert.equal(f.saved,0);
  await f.send('试穿一下，放进衣柜',image);
  assert.equal(f.saved,1);
  await f.send('试穿一下，别放进衣柜',image);
  assert.equal(f.saved,1);
});

test('待图只认一次，失败不使用历史图片，表情、引用、取消或换话题清空请求',async()=>{
  for(const args of [['算了'],['在干嘛'],['',[{label:'表情包',id:image[0].id}]],['',[{label:'图片',error:'未取得图片内容'}]],['好看吗',image],['',image,{event:{account:'555555',quote:'1'}}]]){
    const f=fixture();
    await f.send('',image);
    assert.equal(typeof (await f.send(request)).onSent,'function');
    assert.ok(!(await f.send(...args))?.draw);
    assert.ok(!(await f.send('',image))?.draw);
  }
  const f=fixture();
  await f.send(request);
  assert.ok((await f.send('就是这件',image)).draw);
  assert.ok(!(await f.send('',image))?.draw);
});

test('不同主人、机器人、连接及超时或重置均不继承试穿权限',async()=>{
  for(const mode of ['owner','account','ws','timeout','reset']){
    const f=fixture();
    await f.send(request);
    const opts={};
    if(mode==='owner')f.owner='654321';
    if(mode==='account')opts.event={account:'666666'};
    if(mode==='ws')opts.ws={};
    if(mode==='timeout')f.time=120000;
    if(mode==='reset')f.reset();
    assert.ok(!(await f.send('',image,opts))?.draw,mode);
  }
});

test('历史补收入柜只用近期主动发来的图片，跳过引用图及失败记录',async()=>{
  const now=Date.now(),ws={},saved=[];
  const row={role:'user',text:'这件礼服',visual:'蓝色礼服',at:now-1000,images:image};
  const rows=[{...row,at:now-49*3600000},{...row,images:image.map(x=>({...x,quoted:true}))},{...row,failed:true}];
  const prepare=ownerArt({bindOwner(){},saveGarment(pic){saved.push(pic)}},{},()=>'123456',()=>{},()=>now,{recentOwnerRows:()=>rows});
  const save=quote=>prepare({text:'把之前的礼服放进衣柜',images:[],ws,event:{account:'555555',quote},describe(){}});
  assert.equal((await save('')).issue,'savePhoto');
  rows.push(row);
  assert.equal((await save('77')).issue,'savePhoto');
  assert.equal(saved.length,0);
  assert.equal((await save('')).saved,true);
  assert.equal(saved.length,1);
});
