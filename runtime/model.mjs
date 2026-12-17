import {appendFileSync} from 'node:fs';
import {join} from 'node:path';
import {dir,read} from './bootstrap.mjs';
import {packPrompt} from './budget.mjs';
import {atomicWriteJson as save} from '../companion-gate/host/ag-paths.js';

const file=join(dir,'model.json');
const local=url=>['127.0.0.1','localhost','[::1]'].includes(url.hostname);
export function model(){
  let cfg=read(file,{url:'http://127.0.0.1:11434/v1',model:'',temperature:0.75,priceIn:0,priceOut:0,qqUrl:'ws://127.0.0.1:3001',owner:''});
  let usage=read(join(dir,'usage.json'),{calls:0,input:0,output:0,cost:0,unknown:0});
  let key='',token='';
  cfg.window??=32768;
  cfg.priceCached??=null;
  return {
    settings(){return {...cfg,hasKey:!!key,hasToken:!!token,usage}},
    configure(data){
      const {url,model,temperature,priceIn,priceOut,qqUrl,owner}=data;
      const window=data.window??cfg.window,priceCached=data.priceCached===undefined?cfg.priceCached:data.priceCached;
      if(!Number.isSafeInteger(window)||window<1024)throw Error('上下文窗口至少为 1024 个 Token，请填写整数');
      if(priceCached!==null&&(!Number.isFinite(priceCached)||priceCached<0))throw Error('请检查缓存单价');
      const target=new URL(url),qq=new URL(qqUrl);
      if(target.username||target.password||target.search||target.hash||!(target.protocol==='https:'||local(target)&&target.protocol==='http:')) throw Error('远程接口请填 HTTPS 地址，密钥请单独填写');
      if(!local(qq)||qq.protocol!=='ws:'||qq.username||qq.password||qq.search||qq.hash) throw Error('仅支持本机 OneBot 正向 WS 地址，不含令牌');
      if(owner&&!/^[1-9]\d{4,11}$/.test(owner)) throw Error('请核对私聊白名单 QQ');
      if(![temperature,priceIn,priceOut].every(x=>Number.isFinite(x)&&x>=0)||temperature>2) throw Error('温度或单价超出范围');
      if(data.clear||cfg.url!==url) key='';
      if(data.clear||cfg.qqUrl!==qqUrl) token='';
      if(data.key) key=data.key.trim();
      if(data.token) token=data.token.trim();
      cfg={url,model:model.trim(),temperature,priceIn,priceOut,priceCached,window,qqUrl,owner};
      save(file,cfg);
    },
    qq(){return {url:cfg.qqUrl,owner:cfg.owner,token}},
    async ask(kind,system,user,signal){
      const {url,model,temperature,priceIn,priceOut,window,priceCached}=cfg;
      if(!model) throw Error('先在「连接设置」填写模型名称并保存');
      const base=url.replace(/\/+$/,'');
      system+='\n仅返回一个合法 JSON 对象，不使用 Markdown。';
      const packed=packPrompt(system,user,window);
      if(packed.stats.estimated>=window)throw Error('保留关键内容后估算输入仍达 '+packed.stats.estimated+' Token，请缩短材料或核对上下文窗口');
      const res=await fetch(base.endsWith('/chat/completions')?base:base+'/chat/completions',{
        method:'POST',redirect:'error',signal:AbortSignal.any([AbortSignal.timeout(120000),...(signal?[signal]:[])]),
        headers:{'content-type':'application/json',...(key?{Authorization:'Bearer '+key}:{})},
        body:JSON.stringify({model,temperature,stream:false,messages:[{role:'system',content:system},{role:'user',content:packed.input}]})
      });
      if(!res.ok) throw Error('模型接口 HTTP '+res.status+'，请检查地址、模型名与密钥');
      const data=await res.json(),u=data.usage;
      const input=Number(u?.prompt_tokens)||0,output=Number(u?.completion_tokens)||0;
      const hit=u?.prompt_tokens_details?.cached_tokens??u?.prompt_cache_hit_tokens;
      const cached=Number.isSafeInteger(hit)&&hit>=0&&hit<=input?hit:null;
      const cost=((input-(cached??0))*priceIn+(cached??0)*(priceCached??priceIn)+output*priceOut)/1e6;
      const reported=Number.isFinite(u?.prompt_tokens)&&Number.isFinite(u?.completion_tokens);
      if(cached!==null){
        usage.cached=(usage.cached??0)+cached;
        usage.measured=(usage.measured??0)+input;
      }
      usage.last={at:Date.now(),kind,model,input,output,cached,cost,reported,...packed.stats};
      usage.calls++;usage.input+=input;usage.output+=output;usage.cost+=cost;
      if(!reported)usage.unknown++;
      save(join(dir,'usage.json'),usage);
      appendFileSync(join(dir,'usage.jsonl'),JSON.stringify(usage.last)+'\n');
      const text=data.choices?.[0]?.message?.content;
      try {
        const value=JSON.parse(text.trim().replace(/^\x60{3}(json)?\s*|\s*\x60{3}$/gi,''));
        if(!value||typeof value!=='object'||Array.isArray(value))throw Error();
        return value;
      } catch {throw Error('模型没有返回完整 JSON 对象。请换用支持结构化输出的聊天模型或降低温度。')}
    }
  };
}

