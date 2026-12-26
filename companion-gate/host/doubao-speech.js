import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';

// 启动器只指定文件位置。密钥和复刻 ID 均不进入设置、日志和模型上下文。
export function speechConfig(path=process.env.SOUL_TTS_FILE){
  if(!path)return;
  const raw=readFileSync(path);
  let text;
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(raw)}
  catch{text=new TextDecoder('gb18030').decode(raw)}
  const fields={};
  for(const line of text.split(/\r?\n/)){
    const m=/^\s*(appid|access_token|speaker|speakers)\s*=\s*(.*)$/iu.exec(line);
    if(m&&m[2].trim())fields[m[1].toLowerCase()]=m[2].trim();
  }
  const voices=[...new Set((fields.speakers||fields.speaker||'').match(/\bS_[a-zA-Z0-9]+\b/g)??[])];
  const app=fields.appid?.split(/\s/)[0],key=fields.access_token?.split(/\s/)[0];
  if(!app||!key||!voices.length)return;
  const preferred=voices.indexOf(fields.speaker?.split(/\s/)[0]);
  return {app,key,voices,defaultIndex:preferred<0?voices.length:preferred+1};
}

export async function synthesizeDoubao(config,choice,text,rate,style,timeoutMs){
  const index=!choice||choice==='doubao'?config.defaultIndex:Number(choice);
  const speaker=config.voices[index-1];
  if(!speaker)throw Error('请选择已配置的豆包音色');
  const response=await fetch('https://openspeech.bytedance.com/api/v3/tts/unidirectional',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(timeoutMs),
    headers:{'content-type':'application/json','X-Api-App-Key':config.app,'X-Api-Access-Key':config.key,
      'X-Api-Resource-Id':'seed-icl-2.0','X-Api-Request-Id':randomUUID()},
    body:JSON.stringify({user:{uid:'soulcore'},req_params:{text,speaker,
      audio_params:{format:'pcm',sample_rate:24000,speech_rate:rate},
      ...(style?{context_texts:[style]}:{})}})
  });
  if(!response.ok)throw Error('豆包语音 HTTP '+response.status);
  const chunks=[];
  let length=0,complete=false;
  for(const line of (await response.text()).split(/\r?\n/)){
    if(!line.trim())continue;
    let item;
    try{item=JSON.parse(line)}catch{throw Error('豆包语音返回格式异常')}
    if(item.code===20000000){complete=true;continue}
    if(item.code!==0)throw Error('豆包语音错误码 '+Number(item.code));
    if(item.data){
      const chunk=Buffer.from(item.data,'base64');
      length+=chunk.length;
      if(length>8*1024*1024)throw Error('语音过长');
      chunks.push(chunk);
    }
  }
  if(!complete||length<1000||length%2)throw Error('豆包语音数据不完整');
  return Buffer.concat(chunks);
}
