// 字符估算仅用于发送前决策。用量和计费始终取接口报告。
export function estimate(text){
  let ascii=0;
  for(let i=0;i<text.length;i++)if(text.charCodeAt(i)<128)ascii++;
  return Math.ceil(ascii/3.5+(text.length-ascii)*1.2);
}
// 群记录按轮裁剪。两段重叠时只发一次正文，群记录被裁掉后自动补全个人问答。
function packGroup(obj,fixed,window){
  const {recent,peerHistory}=obj.context;
  const cuts=[],threshold=70,target=Math.floor(window*0.6);
  let input,estimated,shared;
  function update(){
    const inGroup=new Set(recent.map(m=>m.turn));
    shared=0;
    const history=peerHistory.map(item=>{
      if(!inGroup.has(item.turn))return item;
      shared++;
      return {turn:item.turn};
    });
    input=JSON.stringify({...obj,context:{...obj.context,peerHistory:history}});
    estimated=fixed+estimate(input);
  }
  update();
  const before=estimated;
  const prune=(list,step,keep,label)=>{
    const n=list.length;
    while(estimated>target&&list.length>keep){
      list.splice(0,step);
      update();
    }
    if(n>list.length)cuts.push(label+' '+(n-list.length)/step+' 轮');
  };
  if(before>Math.floor(window*0.7)){
    prune(recent,2,6,'群聊背景');
    prune(peerHistory,1,1,'成员往来');
    prune(recent,2,0,'群聊背景');
    if(estimated>target&&peerHistory.length){
      const last=peerHistory[0];
      if(last.visual){
        delete last.visual;
        cuts.push('省略旧图说明');update();
      }
      if(estimated>target){
        const {question,answer}=last;
        const clip=(s,n)=>s.length>2*n?s.slice(0,n)+'【中间省略】'+s.slice(-n):s;
        let n=Math.ceil(Math.max(question.length,answer.length)/2);
        while(estimated>target&&n>24){
          n=Math.max(24,Math.floor(n*0.75));
          last.question=clip(question,n);last.answer=clip(answer,n);
          update();
        }
        if(question!==last.question||answer!==last.answer)cuts.push('节选成员上一轮正文');
      }
      if(estimated>=window)prune(peerHistory,1,0,'成员往来');
    }
  }
  return {input,stats:{window,before,estimated,cuts,threshold,over:estimated>Math.floor(window*0.7),
    historyCount:recent.length+2*(peerHistory.length-shared),memoryCount:0,
    groupCount:recent.length,peerTurns:peerHistory.length,sharedTurns:shared}};
}

export function packPrompt(system,user,window,kind){
  const fixed=estimate(system)+12;
  const before=fixed+estimate(user);
  const dialogue=['chat','probe','decision','expression','group','visitor'].includes(kind);
  const threshold=dialogue?70:30;
  const target=Math.floor(window*(threshold-10)/100),trigger=Math.floor(window*threshold/100);
  const cuts=[];
  let input=user,estimated=before;
  const obj=(dialogue||before>trigger)&&user.startsWith('{')?JSON.parse(user):null;
  const ctx=obj?.context??obj;
  if(kind==='group'&&Array.isArray(ctx?.peerHistory))return packGroup(obj,fixed,window);
  if(before>trigger&&obj){
    const update=()=>{
      input=JSON.stringify(obj);
      estimated=fixed+estimate(input);
    };
    const prune=(list,keep,last,label)=>{
      if(!Array.isArray(list)||list.length<=keep||estimated<=target)return;
      const n=list.length;
      while(list.length>keep&&estimated>target){
        if(last){
          const row=list.shift();
          if(list===ctx.recent&&row?.role==='user'&&list[0]?.role==='assistant')list.shift();
        }else list.pop();
        update();
      }
      cuts.push(label+' '+(n-list.length)+' 条');
    };
    prune(obj.previous,0,true,'批次示例');
    prune(ctx.diary,0,false,'近期日记');
    prune(ctx.recent,dialogue?12:4,true,'旧消息');
    prune(ctx.recentFacts,1,false,'近期记忆');
    prune(ctx.memories,2,false,'低位召回');
    if(estimated>target&&Array.isArray(ctx.calendar)){
      let count=0;
      for(const d of ctx.calendar)for(const t of d.tasks){
        if(t.description.length>160){t.description=t.description.slice(0,160)+'…';count++}
      }
      if(count){cuts.push('缩短说明 '+count+' 条');update()}
    }
    prune(ctx.recent,dialogue?2:1,true,'旧消息');
    if(dialogue){
      prune(ctx.recentFacts,0,false,'近期记忆');
      prune(ctx.memories,1,false,'低位召回');
      // 最后一轮特别长时只截取正文，保留双方和当前消息。
      if(estimated>target&&ctx.recent?.length){
        const allowance=Math.max(100,Math.floor((target-estimated+
          ctx.recent.reduce((n,m)=>n+estimate(m.text??''),0))/ctx.recent.length/1.2));
        let clipped=false;
        for(const row of ctx.recent){
          if(row.text?.length>allowance){
            clipped=true;
            const head=Math.floor(allowance/2);
            row.text=row.text.slice(0,head)+'【中间省略】'+row.text.slice(-head);
          }
        }
        update();
        if(clipped)cuts.push('节选上一轮正文');
      }
      // 小窗口中旧图片说明可能比正文更长，优先为当前来信留出空间。
      if(estimated>target&&ctx.recent?.some(m=>m.visual)){
        for(const m of ctx.recent)delete m.visual;
        cuts.push('省略旧图说明');
        update();
      }
      if(estimated>=window){
        prune(ctx.recent,0,true,'旧消息');
        if(estimated>=window)prune(ctx.memories,0,false,'低位召回');
      }
    }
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
  return {input,stats:{window,before,estimated,cuts,threshold,over:estimated>trigger,
    ...(dialogue?{historyCount:ctx?.recent?.length??0,
      memoryCount:(ctx?.memories?.length??0)+(ctx?.recentFacts?.length??0)}:{})}};
}
