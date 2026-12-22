import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {bootstrap,root,profile} from './bootstrap.mjs';
import {restore} from './backups.mjs';
import {pluginPort} from './plugin-port.mjs';
import {releaseVersion,channel} from './version.mjs';
import {cachedImage} from './media.mjs';
const host='127.0.0.1',port=profile==='test'&&!process.env.SOUL_PORT?17364:pluginPort();
const url='http://'+host+':'+port;
const files={'/':['index.html','text/html'],'/ui.js':['ui.js','text/javascript'],'/ui.css':['ui.css','text/css']};
let engine,timer;
const server=createServer(async(req,res)=>{
  const json=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data))};
  res.setHeader('X-Hunhe-Channel',channel);
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:");
  try {
    if(req.headers.host!==host+':'+port||req.headers.origin&&req.headers.origin!==url||['cross-site','same-site'].includes(req.headers['sec-fetch-site']))return json({error:'仅限本机同源访问'},403);
    const path=new URL(req.url,url).pathname;
    if(!engine)return json({error:'正在启动'},503);
    if(req.method==='HEAD'&&path==='/'){res.writeHead(200);return res.end()}
    if(req.method==='GET'&&path.startsWith('/local/image/')){
      const image=cachedImage(path.slice('/local/image/'.length));
      if(!image)return json({error:'图片已不在缓存中'},404);
      res.writeHead(200,{'Content-Type':image.type,'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'});
      return res.end(image.bytes);
    }
    if(req.method==='GET'&&Object.hasOwn(files,path)){
      const [file,mime]=files[path];
      const bytes=readFileSync(join(root,'runtime',file));
      res.writeHead(200,{'Content-Type':mime+'; charset=utf-8'});return res.end(bytes);
    }
    const media=path==='/dsh-companion/api/creation/file'&&req.method==='GET';
    if(!media&&req.headers['x-companion-ui']!=='1')return json({error:'请从本机控制台操作'},403);
    let body='',size=0;req.setEncoding('utf8');
    const maxMiB=path==='/local/chat'?12:path==='/dsh-companion/api/creation/assets'?6:2;
    for await(const part of req){size+=Buffer.byteLength(part);if(size>maxMiB*1024*1024)throw Error('请求过大');body+=part}
    const data=body?JSON.parse(body):{};
    if(req.method==='POST'&&(path==='/local/stop'||path==='/local/restore')){
      const state=await engine.action('state');
      if(state.busy||state.creating)throw Error('请等待当前任务结束');
      if(path==='/local/restore'){
        if(state.bridge.active||state.automatic||state.daily||state.monthly)throw Error('请先断开 QQ 并暂停定时任务');
        restore(data.id);
      }
      json({ok:true});return stop();
    }
    if(req.method==='POST'&&path.startsWith('/local/'))return json(await engine.action(path.slice(7),data));
    if(path==='/dsh-companion/api/bond/review'&&req.method==='POST')return json(await engine.action('generate',{kind:'review'}));
    if(!path.startsWith('/dsh-companion/api/')||/\/(qq|bili|pet)(\/|$)|\/schedule\/generate/.test(path)||path.endsWith('/schedule/wizard')&&req.method!=='GET')return json({error:'独立版暂未开放此操作'},404);
    const result=await engine.api(req.method,req.url,body?data:null);
    if(result.base64){res.writeHead(result.status,{'Content-Type':result.contentType});return res.end(Buffer.from(result.base64,'base64'))}
    json(result.data??{error:result.text||'接口无响应'},result.status);
  }catch(e){json({error:e.message},400)}
});
function stop(){clearInterval(timer);engine?.close();engine=null;server.close(()=>process.exit(0));server.closeIdleConnections()}
process.on('SIGINT',stop);
server.on('error',err=>{console.error(err.code==='EADDRINUSE'?'端口已占用，请检查是否已启动 '+url:err.message);process.exit(1)});
server.listen(port,host,async()=>{
  const rt=await bootstrap();
  const {engine:create}=await import('./engine.mjs');
  engine=create(rt);timer=setInterval(()=>{try{engine.tick()}catch(e){console.error(e.message)}},1000);
  console.log('魂核 '+releaseVersion+' · '+profile+'  '+url);
  if(process.env.SOUL_AUTO_CONNECT==='1'){
    setTimeout(async()=>{
      try{
        const st=await engine.action('state');
        if(!st.bridge?.active&&st.settings?.owner&&!st.settings?.chatKeyMissing&&st.settings?.hasToken){
          await engine.action('connect');
          console.log('[hunhe] auto-connected QQ OneBot:', st.settings.qqUrl);
        }
      }catch(e){console.error('[hunhe] auto-connect skipped:', e.message)}
    }, 1500);
  }
});
