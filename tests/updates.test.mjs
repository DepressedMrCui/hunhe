import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createUpdates,releases} from '../runtime/updates.mjs';
import {releaseVersion,releasePage,pluginAsset,channel,repository} from '../runtime/version.mjs';
import {monthlyGuide,monthlyPrompt} from '../runtime/trajectory.mjs';

const file=()=>join(mkdtempSync(join(tmpdir(),'hunhe-updates-')),'updates.json');
const build=(v,preview=false)=>({tag_name:'v'+v,draft:false,prerelease:preview,
  assets:[{name:pluginAsset(v),state:'uploaded',size:1234}]});
const ok=data=>Response.json(data,{headers:{etag:'"rev1"'}});
test('仅接受反重力完整插件包，拒绝原版、DSH、草稿、错误版本、未完成上传和异常标签',()=>{
  assert.deepEqual(releases([
    {...build('9.0.0-ag.1'),assets:[{name:'-0.1.1.zip',state:'uploaded',size:100}]},
    {...build('8.0.0-ag.1'),draft:true},{...build('7.0.0-ag.1'),tag_name:'v7.0.1-ag.1'},
    {...build('9.0.0-ag.1'),tag_name:'../../elsewhere'},null,{},build('1.2.3-beta'),
    build('9.9.9'),build('0.2.24-ag.0'),build('1.2.3-ag.1/abc'),
    {...build('1.2.3-ag.1'),assets:[{name:pluginAsset('1.2.3-ag.1'),state:'starter',size:1}]},
    {...build('9.9.9-ag.1'),assets:[{name:'Hunhe-9.9.9-win-x64.zip',state:'uploaded',size:100}]},
    {...build('9.9.9'),assets:[{name:'Hunhe-9.9.9-win-x64.zip',state:'uploaded',size:100}]}
  ]),[]);
});
test('按数字排序，预发布可关，跳过单版，缓存并合并并发请求，不传档案',async()=>{
  const cache=file(),requests=[];
  let time=Date.now(),next=ok([build('9.9.9-ag.1'),build('9.10.0-ag.9'),build('9.10.0-ag.10'),build('9.11.0-ag.1',true)]);
  const open=()=>createUpdates({file:cache,automatic:true,now:()=>time,fetcher:async(url,options)=>{
    requests.push([url,options]);return next;
  }});
  const u=open();
  const p=u.check();assert.equal(p,u.check(true));await p;
  const s=u.status();
  assert.equal(s.current,releaseVersion);assert.equal(s.latest.url,releasePage+'/tag/v9.11.0-ag.1');
  assert.equal(s.available,true);assert.equal(s.checking,false);
  assert.equal(requests[0][0],'https://api.github.com/repos/DepressedMrCui/hunhe/releases?per_page=100');
  const options=requests[0][1];
  assert.equal(options.body,undefined);assert.equal(options.redirect,'error');
  assert.deepEqual(Object.keys(options.headers).sort(),['Accept','User-Agent']);
  u.configure({previews:false});assert.equal(u.status().latest.version,'9.10.0-ag.10');
  u.configure({skip:'9.10.0-ag.10'});assert.equal(u.status().skipped,true);
  const after=open();await after.check();assert.equal(requests.length,1);
  assert.equal(after.status().skipped,true);
  time+=86400000;next=new Response(null,{status:304});await after.check();
  assert.equal(requests[1][1].headers['If-None-Match'],'"rev1"');
  assert.equal(after.status().latest.version,'9.10.0-ag.10');
  next=ok([build('10.0.0-ag.1')]);await after.check(true);
  assert.equal(after.status().skipped,false);
  assert.equal(after.status().latest.version,'10.0.0-ag.1');
  assert.ok(!readFileSync(cache,'utf8').includes('assets'));
});
test('离线退避、限流、关闭自动、手动检查、损坏缓存和无新版',async()=>{
  let n=0,time=Date.now();
  const path=file();writeFileSync(path,'{');
  const u=createUpdates({file:path,automatic:true,now:()=>time,fetcher:async()=>{
    n++;if(n===1)throw Error('sensitive details');
    if(n===2)return new Response(null,{status:429});
    return ok([build(releaseVersion),build('0.0.1-ag.1')]);
  }});
  await u.check();assert.match(u.status().error,/暂时/);assert.ok(!u.status().checked);
  await u.check();assert.equal(n,1);
  time+=3600000;await u.check();assert.match(u.status().error,/限制/);
  u.configure({auto:false});time+=86400000;await u.check();assert.equal(n,2);
  await u.check(true);assert.equal(n,3);assert.equal(u.status().error,'');
  assert.equal(u.status().available,false);u.close();
});
test('Gemini 月记模板跟随月结字段，角色模板保持 soul/1',()=>{
  const guide=readFileSync(new URL('../runtime/角色生成模板.md',import.meta.url),'utf8');
  for(const word of ['0.1.8','soul/1','taskId','回访','人生轨迹'])assert.ok(guide.includes(word));
  assert.ok(monthlyGuide.includes(monthlyPrompt));
  for(const key of ['memory','carryIds','evidenceIds','followUps'])assert.ok(monthlyGuide.includes(key));
});

test('更新缓存不采用旧社区结果或异源 ETag，合法标签也需要正确的插件包',async()=>{
  const p=file();
  const list=[{tag:'v99.0.0',preview:false},{tag:'v99.0.0-ag.1',preview:false,asset:'Hunhe-99.0.0-win-x64.zip'}];
  for(const marker of [{},{channel,repository},{channel,repository:'other'}]){
    writeFileSync(p,JSON.stringify({...marker,list,checked:Date.now(),etag:'"old"'}));
    const u=createUpdates({file:p,fetcher:async(url,opts)=>{
      if(marker.repository!==repository)assert.equal(opts.headers['If-None-Match'],undefined);
      return ok([build('1.2.3-ag.2'),build('99.0.0')]);
    }});
    assert.equal(u.status().latest,undefined);
    await u.check(true);
    assert.equal(u.status().latest.url,releasePage+'/tag/v1.2.3-ag.2');
  }
  assert.equal(JSON.parse(readFileSync(new URL('../plugin.json',import.meta.url))).version,releaseVersion);
  assert.equal(JSON.parse(readFileSync(new URL('../package.json',import.meta.url))).version,releaseVersion);
  assert.equal(pluginAsset(releaseVersion),'Hunhe-'+releaseVersion+'-antigravity-oss.zip');
});
