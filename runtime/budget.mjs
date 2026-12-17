// 字符估算仅用于发送前决策。用量和计费始终取接口报告。
export function estimate(text){
  const ascii=text.match(/[\x00-\x7f]/g)?.length??0;
  return Math.ceil(ascii/3.5+(text.length-ascii)*1.2);
}
export function packPrompt(system,user,window){
  const fixed=estimate(system)+12;
  const before=fixed+estimate(user);
  const target=Math.floor(window*.2),trigger=Math.floor(window*.3);
  const cuts=[];
  let input=user,estimated=before;
  if(before>trigger&&user.startsWith('{')){
    const obj=JSON.parse(user),ctx=obj.context??obj;
    const update=()=>{
      input=JSON.stringify(obj);
      estimated=fixed+estimate(input);
    };
    const prune=(list,keep,last,label)=>{
      if(!Array.isArray(list)||list.length<=keep||estimated<=target)return;
      const n=list.length;
      while(list.length>keep&&estimated>target){
        if(last)list.shift();else list.pop();
        update();
      }
      cuts.push(label+' '+(n-list.length)+' 条');
    };
    prune(obj.previous,0,true,'批次示例');
    prune(ctx.diary,0,false,'近期日记');
    prune(ctx.recent,4,true,'旧消息');
    prune(ctx.memories,2,false,'低位召回');
    if(estimated>target&&Array.isArray(ctx.calendar)){
      let count=0;
      for(const d of ctx.calendar)for(const t of d.tasks){
        if(t.description.length>160){t.description=t.description.slice(0,160)+'…';count++}
      }
      if(count){cuts.push('缩短说明 '+count+' 条');update()}
    }
    prune(ctx.recent,1,true,'旧消息');
    // 保留评分规则、曲线和事件证据。私聊太长时取首尾，明确指出中间有省略。
    if(estimated>target&&typeof obj.dayLog==='string'&&obj.dayLog.length>600){
      const log=obj.dayLog;
      const available=Math.max(600,Math.floor(log.length*(1-(estimated-target+60)/estimate(log))));
      const first=Math.floor(available/3);
      obj.dayLog=log.slice(0,first)+'\n【中间部分省略，仅依据可见内容评估，不推断缺失互动】\n'+log.slice(first-available);
      cuts.push('私聊节选 '+(log.length-available)+' 字');
      update();
    }
  }
  return {input,stats:{window,before,estimated,cuts,over:estimated>trigger}};
}
