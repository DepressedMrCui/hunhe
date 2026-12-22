import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {parseWavDuration} from '../companion-gate/host/voice.js';

export function localSpeechReady(){
  return !!(process.env.SOUL_ASR_PYTHON&&process.env.SOUL_ASR_MODEL&&
    existsSync(process.env.SOUL_ASR_PYTHON)&&existsSync(join(process.env.SOUL_ASR_MODEL,'model.bin')));
}

// 一个窗口的音频只开一次本机进程。只走管道，不写音频或原始转写日志。
export function localSpeech(waves){
  return new Promise((resolve,reject)=>{
    const child=spawn(process.env.SOUL_ASR_PYTHON,['-I','-B','-X','utf8',join(import.meta.dirname,'transcribe.py'),process.env.SOUL_ASR_MODEL],
      {stdio:['pipe','pipe','ignore'],windowsHide:true,timeout:45000,env:{...process.env,HF_HUB_OFFLINE:'1'}});
    let result='';
    child.on('error',reject);
    child.stdin.on('error',reject);
    child.stdout.setEncoding('utf8').on('data',chunk=>{
      result+=chunk;
      if(result.length>128000)child.kill();
    });
    child.on('close',code=>{
      try{
        const lines=code===0&&JSON.parse(result);
        if(!Array.isArray(lines)||lines.length!==waves.length)throw Error('本地识别未完成');
        resolve(lines);
      }catch(e){reject(e)}
    });
    child.stdin.end(JSON.stringify(waves));
  });
}

const clean=x=>typeof x==='string'?x.replace(/[\x00-\x1f]/gu,' ').trim():'';
export async function recognizeRecords(records,call,decode=localSpeechReady()?localSpeech:null){
  const rows=await Promise.all(records.map(async({marker,message_id,file})=>{
    const row={marker,line:'',source:'未听清'};
    try{
      row.line=clean((await call('fetch_ptt_text',{message_id}))?.text);
      if(row.line){row.source='QQ';return row}
    }catch{}
    if(!decode||typeof file!=='string'||!/^[\w.=-]{1,256}$/u.test(file)||file.includes('..'))return row;
    try{
      const data=await call('get_record',{file,out_format:'wav'});
      const encoded=data?.base64;
      if(typeof encoded!=='string'||encoded.length>9*1024*1024)return row;
      const bytes=Buffer.from(encoded,'base64'),duration=parseWavDuration(bytes);
      if(duration>=100&&duration<=65000&&bytes.readUInt32LE(4)+8<=bytes.length)row.wave=encoded;
    }catch{}
    return row;
  }));
  const retry=rows.filter(r=>r.wave);
  if(retry.length){
    try{
      const lines=await decode(retry.map(r=>r.wave));
      for(const [i,r] of retry.entries()){
        r.line=clean(lines[i]);
        if(r.line)r.source='本机 Whisper';
      }
    }catch{}
  }
  return rows.map(({marker,line,source})=>({marker,line,source}));
}
