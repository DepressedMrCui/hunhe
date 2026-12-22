// 设置和短期接话状态分开。普通群消息在本地过滤，不取图、不建卡、不进历史。
export const defaultWake={only:true,at:true,poke:false,name:false,keyword:false,image:false,names:'',keywords:''};
const split=s=>s.split(/[\s,，、;；]+/u).filter(Boolean);
const normal=s=>s.normalize('NFKC').toLowerCase();

export function validateWake(input){
  if(!input||typeof input!=='object'||Array.isArray(input))throw Error('请检查群聊唤醒设置');
  const next={...defaultWake};
  for(const key of ['only','at','poke','name','keyword']){
    if(typeof input[key]!=='boolean')throw Error('请检查群聊唤醒开关');
    next[key]=input[key];
  }
  // 旧设置缺少图片开关，升级后保持关闭。
  if(input.image!==undefined){
    if(typeof input.image!=='boolean')throw Error('请检查图片唤醒开关');
    next.image=input.image;
  }
  for(const [key,enabled,label] of [['names','name','名字'],['keywords','keyword','关键词']]){
    const raw=input[key];
    if(typeof raw!=='string'||raw.length>1200)throw Error(label+'列表无效或过长');
    const words=[...new Set(split(raw.normalize('NFKC')))];
    if(next[enabled]&&!words.length)throw Error('请填写唤醒'+label);
    if(words.length>30||words.some(w=>[...w].length>32||!/[\p{L}\p{N}]/u.test(w)))
      throw Error(label+'最多 30 个，每个最多 32 字，需含文字或数字');
    next[key]=words.join(' ');
  }
  return next;
}

const trivial=/^(?:好[的吧呀啊哦嘞啦]?|嗯+|哦+|噢+|啊+|哈+|呵+|嘿+|[6]+|收到|行吧|明白了?|知道了?|没事了?|谢谢[你啦啊]?|多谢|ok(?:ay)?|笑死|[+＋]1|路过|打卡|水群|不用[回答复]+|别回了?)$/iu;
const follow=/^(?:那|所以|然后|还有|为什么|为啥|怎么|具体|刚才|刚刚|刚说的|你说|你觉得|你呢|能不能|可以再|再说|继续讲|上一个|第二个)/u;
function callsName(text,word){
  if(text===word)return true;
  if(text.startsWith(word)){
    const tail=text.slice(word.length);
    return !/^(?:的|说过|说了|昨天|刚才|发的|是个|这个人|那个人)/u.test(tail)&&
      !(/[a-z0-9]$/i.test(word)&&/^[a-z0-9]/i.test(tail));
  }
  return text.endsWith(word)&&/[\s，,。.!?！？~～]/u.test(text.at(-word.length-1));
}

export function groupGate(settings=defaultWake,now=Date.now){
  const names=split(normal(settings.names)),keywords=split(normal(settings.keywords));
  const recent=new Map(),cooldown=new Map();
  function admit(key,ms){
    const t=now();
    if(cooldown.get(key)>t)return false;
    for(const [k,end] of cooldown)if(end<=t)cooldown.delete(k);
    if(cooldown.size>=512)cooldown.delete(cooldown.keys().next().value);
    cooldown.set(key,t+ms);
    return true;
  }
  return {
    decide({group,peer},msg,canSee=false){
      if(msg.poke)return settings.poke&&admit('poke/'+group,30000)?'poke':null;
      const text=normal(msg.ownerText).trim();
      if(msg.forward)return null;
      if(msg.at&&settings.at&&!msg.otherAt&&!text&&!msg.items.length)return 'at';
      const body=text.replace(/[\s\p{P}]/gu,'');
      const reaction=/^(?:[?!]|\.\.\.)+$/u.test(text.replace(/\s/gu,''));
      if(/不用回复|不必回复|别回了|别插嘴|不要回复/u.test(text))return null;
      if(!msg.items.length&&((!body&&!reaction)||trivial.test(body)))return null;
      if(!msg.at&&msg.otherAt)return null;
      if(/\[cq:|^(?:转发|引用|聊天记录)[:：]/iu.test(text))return null;
      let reason;
      if(msg.at&&settings.at)reason='at';
      else if(settings.name&&names.some(w=>callsName(text,w)))reason='name';
      else if(settings.keyword&&keywords.some(w=>text.includes(w)))reason='keyword';
      else if(settings.image&&canSee&&msg.items.length&&!msg.otherAt&&!msg.at){
        return admit('image/'+group,15000)?'image':null;
      }
      else {
        if(settings.only||msg.at||msg.otherAt||msg.items.length||!text)return null;
        const last=recent.get(group);
        if(!last||last.peer!==peer||now()-last.at>90000)return null;
        if(msg.quote&&msg.quote!==last.messageId)return null;
        if(!reaction&&!msg.quote&&(!follow.test(text)||!/[?？]|吗|呢|为什么|怎么|再说|继续讲/u.test(text)))return null;
        reason=reaction?'react':'follow';
      }
      // 明确点名按事件 ID 去重。两轮文字相同也可能是重新喊我。
      if(reason!=='at'&&!msg.items.length&&!admit(group+'/'+peer+'/'+body,15000))return null;
      if(reason==='follow'||reason==='react')recent.delete(group);
      return reason;
    },
    answered({group,peer},reason,messageId){
      if(reason!=='follow'&&reason!=='react')recent.set(group,{peer,at:now(),messageId:String(messageId??'')});
    }
  };
}

export function groupDecision(reason){
  const trigger=({at:'对方明确 @ 你',poke:'对方戳了你一下',name:'可能在叫你的名字',keyword:'命中关键词',follow:'可能在追问上一轮',react:'可能在用标点回应上一轮，不猜情绪',image:'对方在群里发图，只有内容明确与你有关才接话'})[reason];
  const addressed=reason==='at'?'这是一次新的明确点名。认真接住当前发言，即使刚刚答过，同一人再次点名、补充或打招呼也可以简短回应。只有确定不在对你说、明确要求安静、单纯附和或重复刷屏时才静默。':
    '先判断对方是否确实在和你说话，再判断是否有必要接话。被提及不等于被提问。群友互聊、转述、玩笑起哄、重复内容、简单附和、话题已结束或拿不准时保持安静。不要抢话、刷存在感或主动追问。';
  return ' 本轮触发原因：'+trigger+'。'+addressed+
    '不接话时只输出 {"action":"wait"}，不要把沉默写成聊天文字。需要回答时输出 {"related":true,"shouldReply":true,"reply":"简短自然的答复"}，一般一句话即可。仅当 delivery.sticker 允许且符合条件时可附加 sticker 字段。';
}
