import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

process.env.SOUL_PROFILE='test';
process.env.SOUL_TEST_DIR=mkdtempSync(join(tmpdir(),'hunhe-auth-'));
const {bootstrap,dir}=await import('../runtime/bootstrap.mjs');
const {engine}=await import('../runtime/engine.mjs');
const {model}=await import('../runtime/model.mjs');

test('探针模型选择和认证',async t=>{
  let app=engine(await bootstrap());
  t.after(()=>app.close());
  const cfg={url:'https://api.deepseek.com/chat/completions',model:'deepseek-v4-flash',
    visionUrl:'https://cn-beijing.maas.qianwenaiapi.com/v1',visionModel:'test-vision',
    qqUrl:'ws://127.0.0.1:3001',owner:'123456',temperature:0.7,priceIn:0,priceOut:0};
  const calls=[];
  let unauthorized=false;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const body=JSON.parse(options.body);
    calls.push({url,model:body.model,auth:options.headers.Authorization});
    if(unauthorized)return new Response('private-error-body',{status:401});
    return Response.json({choices:[{message:{content:JSON.stringify({action:'wait',summary:'稍后再聊',reply:'你好',description:'图片'})}}]});
  });
  const state=()=>app.action('state');
  await t.test('探针、聊天、连接测试使用同一模型和聊天密钥，独立看图密钥不串用',async()=>{
    await app.action('configure',{...cfg,key:'test-chat-key',visionKey:'test-vision-key'});
    await app.action('test');
    await app.action('chat',{text:'你好'});
    await app.action('probe');
    assert.deepEqual(calls,Array(3).fill({url:cfg.url,model:cfg.model,auth:'Bearer test-chat-key'}));
    assert.equal((await state()).settings.usage.last.kind,'probe');
    assert.doesNotMatch(readFileSync(join(dir,'model.json'),'utf8'),/test-chat-key|test-vision-key/);
  });
  await t.test('重启后识别密钥缺失，手动探针、定时探针、聊天和自动回复均不发请求',async()=>{
    app.close();app=engine(await bootstrap());
    const n=calls.length,s=await state();
    assert.equal(s.settings.chatKeyMissing,true);
    assert.equal(s.settings.visionKeyMissing,true);
    for(const [name,input] of [['probe'],['switch',{automatic:true}],['switch',{daily:true}],['test'],['connect'],['chat',{text:'测试'}]]){
      await assert.rejects(app.action(name,input),/聊天 API Key/);
    }
    assert.equal((await state()).automatic,false);
    assert.equal((await state()).bridge.active,false);
    assert.equal(calls.length,n);
    await app.action('configure',{...cfg,visionKey:'test-vision-key'});
    await assert.rejects(app.action('probe'),/聊天 API Key/);
    assert.equal(calls.length,n);
  });
  await t.test('认证被拒后暂停定时探针，不暴露密钥和服务器响应，可更正后再用',async()=>{
    await app.action('configure',{...cfg,key:'rejected-key'});
    await app.action('switch',{automatic:true});
    unauthorized=true;
    await assert.rejects(app.action('probe'),/探针.*401.*已携带密钥.*暂停/);
    const s=await state();
    assert.equal(s.automatic,false);assert.equal(s.routeQQ,false);
    assert.doesNotMatch(JSON.stringify(s),/rejected-key|private-error-body/);
    assert.match(s.lastError,/探针.*401/);
    unauthorized=false;
    await app.action('configure',{...cfg,key:'new-key'});
    await app.action('probe');
    assert.equal(calls.at(-1).auth,'Bearer new-key');
  });
  await t.test('本地免密仍可用，独立看图接口不借用主密钥，缺少密钥与携带错误密钥提示不同',async()=>{
    const llm=model();
    llm.configure({...cfg,key:'chat-only'});
    const n=calls.length;
    await assert.rejects(llm.ask('vision','','',undefined,[]),/看图密钥/);
    assert.equal(calls.length,n);
    llm.configure({...cfg,url:'http://127.0.0.1:11434/v1',visionKey:'vision-only'});
    await llm.ask('vision','','',undefined,[]);
    assert.equal(calls.at(-1).auth,'Bearer vision-only');
    await llm.ask('probe','','');
    assert.equal(calls.at(-1).auth,undefined);
    unauthorized=true;
    await assert.rejects(llm.ask('probe','',''),/401.*未携带密钥/);
  });
});
