// 只允许应用内部指定的任务选择通道。模型输出不能选择请求地址或凭据。
export const routeNames={logic:'逻辑判断',story:'剧情生成',chat:'聊天模型',vision:'看图模型'};
export const defaults={
  logic:{url:'https://api.deepseek.com/v1',model:'deepseek-flash',temperature:0.2,window:32768,priceIn:0,priceOut:0,priceCached:null},
  story:{url:'',model:'',temperature:0.85,window:32768,priceIn:0,priceOut:0,priceCached:null}
};
export function routeFor(kind){
  if(['probe','decision','review','testLogic'].includes(kind))return 'logic';
  if(['types','items','stories','milestones','monthly','testStory'].includes(kind))return 'story';
  if(kind==='vision')return 'vision';
  if(['chat','visitor','group','expression','test'].includes(kind))return 'chat';
  throw Error('未知模型任务');
}
const local=u=>['127.0.0.1','localhost','[::1]'].includes(u.hostname);
const isAg=u=>typeof u==='string'&&u.trim().toLowerCase().startsWith('antigravity://');
export function routesConfig(data,prior,keys,clear){
  const config={},secrets={};
  for(const id of ['logic','story']){
    const old=prior?.[id]??defaults[id];
    const row=data?.[id]??{};
    const {url,model,temperature,window,priceIn,priceOut,priceCached}={...old,...row};
    const name=routeNames[id];
    if(typeof url!=='string'||typeof model!=='string'||/\s/.test(url)||/[\r\n]/.test(model))
      throw Error(name+'的地址或模型 ID 无效');
    if(url&&!isAg(url)){
      const u=URL.canParse(url)?new URL(url):null;
      if(!u||u.username||u.password||u.search||u.hash||!(u.protocol==='https:'||local(u)&&u.protocol==='http:'))
        throw Error(name+'接口请用 HTTPS、本机 HTTP 或 antigravity://window，密钥请单独填写');
    }
    if(!Number.isSafeInteger(window)||window<1024||![temperature,priceIn,priceOut,priceCached??0].every(x=>Number.isFinite(x)&&x>=0)||temperature>2)
      throw Error(name+'的窗口、温度或单价有误');
    config[id]={url,model:model.trim()||(isAg(url)?'antigravity':''),temperature,window,priceIn,priceOut,priceCached};
    secrets[id]=url&&!isAg(url)?(row.key?.trim()||(!clear&&url===old.url?keys[id]:'')||''):'';
  }
  return {config,secrets};
}
export function routeProblem(config,secret){
  if(!config?.url||!config.model)return '未配置接口地址或模型 ID';
  if(isAg(config.url))return '';
  return !secret&&!local(new URL(config.url))?'本次运行未设置 API Key':'';
}
