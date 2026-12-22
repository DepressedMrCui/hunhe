import {cleanReply} from './stickers.mjs';
// 同一群窗口串行写入，旧存档也只把成功的问答相邻写入。
const recentTurns=15,peerTurns=10,activePeers=50;

function pairs(rows){
  const turns=[];
  for(let i=0;i+1<rows.length;i++){
    const q=rows[i],a=rows[i+1];
    if(q.role!=='user'||q.failed||!q.peer||a.role!=='assistant'||a.failed)continue;
    turns.push({q,a});
    i++;
  }
  return turns;
}

// 原窗口数组格式不变。除了最近的流水，单独保留活跃成员的完整问答。
export function keepGroup(rows){
  if(rows.length<=100)return rows;
  const keep=new Set(rows.slice(-100)),counts=new Map();
  const turns=pairs(rows);
  for(const {q,a} of turns.reverse()){
    const n=counts.get(q.peer)??0;
    if((n>0||counts.size<activePeers)&&n<peerTurns){
      counts.set(q.peer,n+1);
      keep.add(q);keep.add(a);
    }else if(keep.has(a))keep.add(q);
  }
  for(const {q,a} of turns.slice(0,recentTurns)){keep.add(q);keep.add(a)}
  return rows.filter(row=>keep.has(row));
}

export function groupHistory(rows,peer,label){
  const turns=pairs(rows).map(({q,a},i)=>({q,a,turn:i+1}));
  const recent=turns.slice(-recentTurns).flatMap(({q,a,turn})=>{
    const speaker=label(q.peer);
    return [{turn,role:'user',speaker,text:q.text,visual:q.visual},
      {turn,role:'assistant',replyTo:speaker,text:cleanReply(a.text)}];
  });
  const peerHistory=turns.filter(({q})=>q.peer===peer).slice(-peerTurns)
    .map(({q,a,turn})=>({turn,question:q.text,visual:q.visual,answer:cleanReply(a.text)}));
  return {recent,peerHistory};
}

export const groupRule=' 只回复当前 speaker 的 message。peerHistory 按时间列出你和此人在本群的问答，只有 turn 编号的轮次请在 recent 中按同号查阅。追问、指代和接梗优先接续此人的话。recent 是本群近期背景，replyTo 标明你当时回复的成员。不要把其他人的经历、观点或你的答复张冠李戴，不重答历史问题。';
