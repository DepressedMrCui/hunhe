import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createUpdates,releases} from '../runtime/updates.mjs';
import {releaseVersion,releasePage} from '../runtime/version.mjs';
import {monthlyGuide,monthlyPrompt} from '../runtime/trajectory.mjs';

const file=()=>join(mkdtempSync(join(tmpdir(),'hunhe-updates-')),'updates.json');
const build=(v,preview=false)=>({tag_name:'v'+v,draft:false,prerelease:preview,
  assets:[{name:'Hunhe-'+v+'-win-x64.zip',state:'uploaded',size:1234}]});
const ok=data=>Response.json(data,{headers:{etag:'"rev1"'}});
test('只接受同版本独立便携包，忽略 DSH 插件、草稿、不完整上传及异常标签',()=>{
  assert.deepEqual(releases([
    {...build('9.0.0'),assets:[{name:'-0.1.1.zip',state:'uploaded',size:100}]},
    {...build('8.0.0'),draft:true},{...build('7.0.0'),tag_name:'v7.0.1'},
    {...build('9.0.0'),tag_name:'../../elsewhere'},null,{},build('1.2.3-beta'),
    {...build('1.2.3'),assets:[{name:'Hunhe-1.2.3-win-x64.zip',state:'starter',size:1}]}
  ]),[]);
});
test('按数字排序，预发布可关，跳过单版，缓存并合并并发请求，不传档案',async()=>{
  const cache=file(),requests=[];
  let time=Date.now(),next=ok([build('9.9.9'),build('9.10.0'),build('9.11.0',true)]);
  const open=()=>createUpdates({file:cache,automatic:true,now:()=>time,fetcher:async(url,options)=>{
    requests.push([url,options]);return next;
  }});
  const u=open();
  const p=u.check();assert.equal(p,u.check(true));await p;
  const s=u.status();
  assert.equal(s.current,releaseVersion);assert.equal(s.latest.url,releasePage+'/tag/v9.11.0');
  assert.equal(s.available,true);assert.equal(s.checking,false);
  assert.equal(requests[0][0],'https://api.github.com/repos/DepressedMrCui/hunhe/releases?per_page=30');
  const options=requests[0][1];
  assert.equal(options.body,undefined);assert.equal(options.redirect,'error');
  assert.deepEqual(Object.keys(options.headers).sort(),['Accept','User-Agent']);
  u.configure({previews:false});assert.equal(u.status().latest.version,'9.10.0');
  u.configure({skip:'9.10.0'});assert.equal(u.status().skipped,true);
  const after=open();await after.check();assert.equal(requests.length,1);
  assert.equal(after.status().skipped,true);
  time+=86400000;next=new Response(null,{status:304});await after.check();
  assert.equal(requests[1][1].headers['If-None-Match'],'"rev1"');
  assert.equal(after.status().latest.version,'9.10.0');
  next=ok([build('10.0.0')]);await after.check(true);
  assert.equal(after.status().skipped,false);
  assert.equal(after.status().latest.version,'10.0.0');
  assert.ok(!readFileSync(cache,'utf8').includes('assets'));
});
test('离线退避、限流、关闭自动、手动检查、损坏缓存和无新版',async()=>{
  let n=0,time=Date.now();
  const path=file();writeFileSync(path,'{');
  const u=createUpdates({file:path,automatic:true,now:()=>time,fetcher:async()=>{
    n++;if(n===1)throw Error('sensitive details');
    if(n===2)return new Response(null,{status:429});
    return ok([build(releaseVersion),build('0.0.1')]);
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
