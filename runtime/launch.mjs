import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {root,profile} from './bootstrap.mjs';
import {pluginPort} from './plugin-port.mjs';
import {channel} from './version.mjs';
const url='http://127.0.0.1:'+(profile==='test'&&!process.env.SOUL_PORT?17364:pluginPort());
const ready=async()=>{
  try{
    const r=await fetch(url+'/local/state',{method:'POST',headers:{'X-Companion-UI':'1'},signal:AbortSignal.timeout(1800)});
    return r.headers.get('X-Hunhe-Channel')===channel&&(await r.json()).profile===profile;
  }catch{return false}
};
if(!await ready()){
  const child=spawn(process.execPath,['runtime/server.mjs'],{cwd:root,windowsHide:true,detached:true,stdio:'ignore'});
  child.unref();
  for(let i=0;i<100&&!await ready();i++)await delay(300);
  if(!await ready())throw Error('启动失败，请检查端口占用，或在当前目录运行 node runtime/server.mjs 查看错误。');
}
console.log(url);
if(!process.argv.includes('--no-open'))spawn('explorer.exe',[url],{windowsHide:true,stdio:'ignore'}).unref();
