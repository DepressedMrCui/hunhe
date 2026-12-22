import {existsSync,readFileSync} from 'node:fs';
import {atomicWriteJson} from '../companion-gate/host/ag-paths.js';
import {releaseVersion,releasePage,repository,channel,pluginAsset,pluginTag} from './version.mjs';

// GitHub Releases 由仓库内所有分支共享，标签与已上传的插件压缩包必须成对匹配。
const endpoint='https://api.github.com/repos/'+repository+'/releases?per_page=100';
const hour=3600000;
const valid=v=>typeof v==='string'&&/^(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})-ag\.[1-9]\d{0,7}$/.test(v);
function versionOf(tag){
  const v=typeof tag==='string'?tag.slice(1):'';
  return valid(v)&&tag===pluginTag(v)?v:null;
}
function compare(a,b){
  const parts=v=>v.replace('-ag.','.').split('.').map(Number);
  const x=parts(a),y=parts(b);
  return x[0]-y[0]||x[1]-y[1]||x[2]-y[2]||x[3]-y[3];
}
export function releases(data){
  if(!Array.isArray(data))throw Error('invalid');
  return data.flatMap(row=>{
    const tag=row?.tag_name,version=versionOf(tag);
    if(!version||row.draft!==false||typeof row.prerelease!=='boolean'||!Array.isArray(row.assets))return [];
    const name=pluginAsset(version);
    if(!row.assets.some(a=>a?.name===name&&a.state==='uploaded'&&Number.isSafeInteger(a.size)&&a.size>0))return [];
    return [{tag,asset:name,preview:row.prerelease}];
  });
}

export function createUpdates({file,automatic=false,fetcher=fetch,now=Date.now}){
  let cache={};
  try{if(existsSync(file))cache=JSON.parse(readFileSync(file,'utf8'))??{}}catch{}
  if(cache.channel!==channel||cache.repository!==repository)cache={};
  const state={channel,repository,
    auto:typeof cache.auto==='boolean'?cache.auto:automatic,
    previews:cache.previews!==false,
    skipped:valid(cache.skipped)?cache.skipped:null,
    list:Array.isArray(cache.list)?cache.list.filter(x=>versionOf(x?.tag)&&x.asset===pluginAsset(versionOf(x.tag))&&typeof x.preview==='boolean'):[],
    checked:Number.isFinite(cache.checked)&&cache.checked<=now()?cache.checked:0,
    etag:typeof cache.etag==='string'&&/^(?:W\/)?"[a-zA-Z0-9_-]{1,128}"$/.test(cache.etag)?cache.etag:''
  };
  let pending,controller,error='',retryAt=0,closed=false;
  const save=()=>atomicWriteJson(file,state);
  function status(){
    const latest=state.list.filter(x=>state.previews||!x.preview).map(x=>({
      tag:x.tag,preview:x.preview,version:versionOf(x.tag),url:releasePage+'/tag/'+x.tag
    })).sort((a,b)=>compare(b.version,a.version)||Number(a.preview)-Number(b.preview))[0];
    const available=!!latest&&compare(latest.version,releaseVersion)>0;
    return {channel,current:releaseVersion,auto:state.auto,previews:state.previews,checked:state.checked,
      checking:!!pending,error,latest,available,skipped:available&&state.skipped===latest.version};
  }
  function check(manual=false){
    if(closed||pending)return pending;
    if(!manual&&(!state.auto||now()<retryAt||state.checked&&now()-state.checked<24*hour))return;
    error='';
    controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(8000)]);
    pending=Promise.resolve().then(async()=>{
      const headers={'User-Agent':'Hunhe-Antigravity','Accept':'application/vnd.github+json'};
      if(state.checked&&state.etag)headers['If-None-Match']=state.etag;
      const res=await fetcher(endpoint,{headers,method:'GET',redirect:'error',signal});
      if(res.status===200){
        const list=releases(await res.json());
        signal.throwIfAborted();
        state.list=list;
        state.etag=res.headers.get('etag')||'';
      }else if(res.status!==304||!headers['If-None-Match']){
        error=[403,429].includes(res.status)?'GitHub 暂时限制访问，请稍后再试。':'GitHub 返回 HTTP '+res.status+'，请稍后再试。';
        throw Error('http');
      }
      signal.throwIfAborted();
      state.checked=now();retryAt=0;
      try{save()}catch{error='版本信息已取得，未能保存本地缓存。'}
    }).catch(()=>{
      if(closed||controller.signal.aborted)return;
      error||='暂时无法检查 GitHub，请检查网络或稍后重试。';
      retryAt=now()+hour;
    }).finally(()=>{pending=null;controller=null});
    return pending;
  }
  function configure(input){
    if(typeof input.auto==='boolean')state.auto=input.auto;
    if(typeof input.previews==='boolean')state.previews=input.previews;
    if(input.skip!==undefined){
      if(input.skip!==null&&input.skip!==status().latest?.version)throw Error('版本已变化，请刷新');
      state.skipped=input.skip;
    }
    if(input.auto===false)controller?.abort();
    save();
    if(input.auto===true)check();
  }
  return {status,check,configure,close(){closed=true;controller?.abort()}};
}
