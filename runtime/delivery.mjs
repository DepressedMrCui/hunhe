import {readFileSync,statSync,unlinkSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {voiceProfile} from '../companion-gate/features/state-tone.js';
import {parseWavDuration} from '../companion-gate/host/voice.js';
import {cleanReply} from './stickers.mjs';

export function voiceIntent(text){
  const line=text.replace(/\s+/gu,'').replace(/能不能|可不可以|会不会/gu,'可以');
  if(/(?:不要|别|不想|不用|不能|不方便|不许|禁止|无需|不需要|不发|不听|停止|取消|没法).{0,10}(?:语音|声音|念|读出来)|(?:语音|声音).{0,7}(?:不要|不方便|别发|不想听|不用了|关掉)|(?:只|还是|请|改用|用|就|直接)(?:打字|文字)|(?:开会|不方便听|别出声|别念|别读)/u.test(line))return 'text';
  if(/^(?:你)?(?:会|能|可以|支持)(?:发|用|发送)?语音(?:回复|消息|聊天)?[吗么嘛？?]*$/u.test(line))return 'ask';
  if(/(?:转发|引用|聊天记录|他说|她说|测试一下提示词|为什么|怎么设置|语音设置|语音功能|发语音(?:失败|有问题|不成功)|语音(?:通路|接口|工具|失败|权限|出错|发不出))/u.test(line))return 'ask';
  return /(?:发|来|给我|回|录|用|换成|改成)(?:我|给我|一|个|条|段|句|下|你的|一下|一个|一条|一段|一句|一小段){0,4}语音|(?:想|要|让我|给我)听(?:听|一下|下)?你(?:的)?(?:声音|嗓音|说话)|(?:语音)(?:说|回|读|念|告诉|讲|来一条)|(?:念|读)(?:一下|出来|给我听)|^(?:语音|说两句我听听)[!！。~～]*$/u.test(line)?'request':'normal';
}

export async function voicePolicy(voice,rows,text,remote,proactive=false){
  const disabled=why=>({rule:why+'。本轮只回文字，不承诺发送语音。',mode:'off'});
  if(!remote)return disabled('当前是本地窗口，语音仅支持主人 QQ 私聊');
  const cfg=voice?.settings();
  if(!cfg?.enabled)return disabled('语音已关闭');
  const intent=voiceIntent(text);
  if(intent==='text')return disabled('对方不方便听或要求文字');
  const requested=intent==='request';
  const recent=rows.filter(m=>m.role==='assistant'&&!m.failed);
  const last=recent.findLast(m=>m.audio);
  const cooled=!last||(Date.now()-last.at>=30*60000&&!recent.slice(-6).includes(last));
  const muted=rows.findLast(m=>m.role==='user'&&['request','text'].includes(voiceIntent(m.text)));
  const optional=cfg.spontaneous&&cooled&&intent==='normal'&&(!muted||voiceIntent(muted.text)!=='text');
  if(!await voice.ready())return disabled('语音服务未就绪');
  const intro='我能在主人 QQ 私聊中发语音条。';
  if(!requested&&!optional)return disabled(intro+(intent==='ask'?'对方只是在问能力或讨论语音':'主人明确说「发条语音」或「想听听你的声音」时可点播，届时用 voice=true 朗读 reply'));
  const rule=intro+'语音工具用法：在 JSON 顶层加 "voice":true，reply 就是要念的一句自然台词，最多 '+cfg.maxChars+' 字。只发语音，不附表情、链接、旁白、工具名或发送说明。'+
    (requested?'主人明确点播，请直接说要念的内容。':'默认文字，仅在特别想用声音安慰、道晚安或分享惊喜时可选语音。普通接话不要用。'+(proactive?'仅限已决定 talk 的回合，不为发语音主动开口。':''));
  return {mode:requested?'requested':'optional',rule,cfg};
}

// 只传输引擎生成的 WAV，模型无权给出路径、接收者或语音文件。
export async function voiceClip(voice,policy,reply,selected,state){
  if(policy.mode==='off'||policy.mode==='optional'&&selected!==true)return {};
  const text=cleanReply(reply);
  const {cfg}=policy;
  if(!text||!/[\p{L}\p{N}]/u.test(text)||[...text].length>cfg.maxChars||/https?:\/\/|www\.|\[CQ:|[{}]|[\x60]|【|】/iu.test(text))
    return {fallback:'台词过长或不适合朗读'};
  const changed=()=>JSON.stringify(voice.settings())!==JSON.stringify(cfg);
  if(changed())return {fallback:'语音设置已变更'};
  const profile=voiceProfile(state.mood,state.energy);
  let audio;
  try{
    audio=await voice.synthesize(text,profile?{style:profile.style,speechRate:cfg.doubaoRate+profile.rate+20}:{});
    if(changed())return {fallback:'语音设置已变更'};
    if(statSync(audio.path).size>8*1024*1024)throw Error();
    const bytes=readFileSync(audio.path),durationMs=parseWavDuration(bytes);
    if(!durationMs||durationMs>60000||bytes.readUInt32LE(4)+8>bytes.length)throw Error();
    return {bytes,audio:{engine:audio.engine,durationMs,requested:policy.mode==='requested'}};
  }catch{return {fallback:'语音合成失败或音频无效，请到语音设置试听'}}
  finally{
    if(audio&&dirname(audio.path)===resolve(voice.outDir)&&['sapi','doubao'].includes(audio.engine)){
      try{unlinkSync(audio.path)}catch{}
    }
  }
}
