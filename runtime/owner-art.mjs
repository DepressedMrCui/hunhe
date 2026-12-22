import {cachedImage} from './media.mjs';
import {mediaType,maxReference} from '../companion-gate/providers/creation-media.js';

// 只接受面向角色的指令。单独的「试穿了」可能在回顾过去，不能据此下单。
function fittingRequest(clause){
  const match=/^(.*?)试穿(.*)$/u.exec(clause);
  if(!match)return false;
  const [,lead,tail]=match;
  if(!/^(?:请|麻烦|帮我|给我|现在|直接|再|你|可以|拿去|拿来|去|来|先|开始|把这[件套身]|这[件套身]|用这张图|用刚才的图){0,8}$/u.test(lead))return false;
  if(/^(?:了|啦)/u.test(tail)&&!/可以|拿去|拿来/u.test(lead))return false;
  return /^(?:一下|下)?(?:这[件套身](?:衣服|装备|裙子|外套|新衣服)?)?(?:看看)?(?:了)?[吧呀啦啊哦~～]*$/u.test(tail);
}

// 只解析主人自己的文字。图片摘要、模型回复和历史记录不能授权消费或入库。
export function artIntent(text){
  const line=text.replace(/\s+/gu,'').replace(/[“「『"‘'《].*?[”」』"’'》]/gu,'')
    .replace(/^(?:我)?(?:已经)?(?:重新)?准备好?了[，,。]?(?=(?:你|现在|可以|拿去).*试穿)/u,'');
  const refuse=/(?:不要|不用|不需要|别|禁止|取消|暂不|不想|无需|先不|不许|不准|不放|不存|不保存|不入柜)/u;
  const ask=/(?:怎么|如何|为什么|教程|多少钱|失败|报错|不能|功能|如果|假如|是否|有没有|了吗|已经|刚刚发的|上次发的|说过|他说|她说|测试一下能不能)/u;
  const keep=/(?:加入|放进|放到|放入|收进|存进|存到|存入|添加到|添加进|保存到|保存进|收录到|放在|塞进|丢进).{0,8}衣柜|衣柜.{0,6}(?:收下|收录|保存|添加)|^(?:收衣服|入柜)$|(?:这件|这套|衣服).{0,6}入柜/u;
  const command=/^(?:请|帮我|给我|现在|直接|再|你|能不能)*(?:生图|图生图|画图|出图)(?:$|[：:！!吧呀啊啦，,。~～]|给我|一张)|(?:按|根据|结合|参考|用|帮我|给我|请).{0,30}(?:生图|图生图|出图|画图|画一张)/u;
  const photo=/(?:^|请|你|帮我|给我|想看|现在|日程|再|来|穿上|换上)(?:画|拍|发|来|生成|制作)(?:给我|我|个|一幅|幅|一张|张|一份|一套)?(?:你的|你现在的|现在的|当前的|日常的|今天的)?(?:自拍|照片|相片|图片|写真|生活照|穿搭照|效果图|插画|图吧|图$)|(?:给我|帮我|请|^)(?:画|拍)(?:一张|张|一幅)|(?:穿上|试穿|换上|穿这|换这).{0,16}(?:看看|给我看|拍照|发我|发给我|来一张)/u;
  const refer=/(?:这|刚才的|上一|那|发的|给你的).{0,4}(?:图|件|张|身|套|衣服|裙子|照片)|穿上|换上|试穿|图生图|照着画/u;
  const parts=line.split(/[，。！；,;!]/u);
  const denySave=parts.some(p=>refuse.test(p)&&/存|衣柜|收|放|加|入库|入柜/u.test(p));
  const outfit=/试穿|换上|穿上|穿这|换这/u.test(line);
  const blocked=outfit&&(ask.test(line)||/[?？]|算了|暂停|等一下|等我确认|举例|例如|比如|要是|假设|转述|[他她我]说|[我他她](?:在|要|正在|想|去|也想)?试穿|不试穿|不换上|不穿|不生图|不出图|不画|不生成|还没|先等等/u.test(line.replace(/帮我试穿|给我试穿/u,''))||
    parts.some(p=>refuse.test(p)&&(!/衣柜|入柜|保存/u.test(p)||/试穿|换上|穿上/u.test(p))));
  const cancelled=parts.some(p=>/^(?:算了|算啦|取消|暂停|先等等|等一下|等等|先别|先不要|不用了|不要了|发错了|撤回)/u.test(p)&&!/入柜|衣柜|保存/u.test(p));
  const draw=!blocked&&!cancelled&&parts.some(p=>(command.test(p)||photo.test(p)||fittingRequest(p))&&!ask.test(p)&&!refuse.test(p))&&
    !/(?:别|不要|不许|无需|取消|不用|先不).{0,6}(?:画|生图|生成|发图|拍照|出图)/u.test(line);
  return {draw,cancelled,tryOn:draw&&outfit,refer:refer.test(line)||outfit,denySave:denySave||cancelled,save:!cancelled&&!denySave&&keep.test(line)&&!ask.test(line)};
}

function threeViews(v){
  return ['clothingOnly','sameOutfit','front','side','back'].every(k=>v?.[k]===true);
}

const pairingMs=120000;
export function ownerArt(creation,qq,owner,report,now=Date.now){
  // 每个 QQ 连接单独保留最近图片和一次性请求，重连、切换主人或导入角色后失效。
  let sessions=new WeakMap();
  creation?.bindOwner({owner,cached:cachedImage,send:qq.sendWork,notice:report});
  async function archiveGarment(pic,garment){
    if(pic.bytes.length>maxReference)throw Error('入柜图片请控制在 4 MiB 以内。');
    const name=typeof garment?.name==='string'&&garment.name.trim()?garment.name.trim().slice(0,48):'主人送的衣服';
    await creation.saveGarment(pic,name);
  }
  async function prepare({text,images,event,ws,describe}){
    const classification={};
    if(!creation){await describe(classification);return}
    const at=now(),session=ws??qq,key=[owner(),event?.account??'local'].join('/');
    const old=sessions.get(session);
    const prior=old?.key===key?old:undefined;
    const incoming=images?.filter(x=>x.label==='图片')??[];
    const previous=prior?.last;
    const fresh=prior&&at-prior.at>=0&&at-prior.at<pairingMs;
    const follow=fresh&&prior.pending&&incoming.length&&!event?.transcribe&&!event?.quote&&/^(?:(?:就是)?这[件套张身](?:衣服|装备|图)?|给你|图来了)?[。！!~～]*$/u.test(text.trim());
    const intent=follow?prior.pending:artIntent(text);
    const fittingTopic=/试穿|换上|穿上|试衣|换装/u.test(text);
    const state={key,at,fittingTopic,last:incoming.length?{at,images:incoming}:previous};
    sessions.set(session,state); // 下一条主人消息无论是否匹配都消耗等待状态
    const upcoming=/[选挑买找送有]了?(?:一|件新|套新)|重新准备|待会|等会|马上发|接下来|下一张|稍后/u.test(text);
    const pointsBack=/刚才|刚发|上一张|上面那|之前发/u.test(text);
    const usePrevious=!event?.quote&&!images?.length&&previous&&at-previous.at<600000&&
      (!intent.tryOn||(!upcoming&&(pointsBack||fresh&&prior.adjacent)));
    const candidates=usePrevious&&(intent.refer||intent.save)?previous.images:incoming;
    if(intent.tryOn&&!candidates.length){
      if(images?.length||pointsBack||event?.quote)return {issue:'resend'};
      return {waiting:true,onSent(){state.pending={...intent,saveAll:/都|全部|每件/u.test(text)}}};
    }
    if(!intent.tryOn){
      state.adjacent=!!incoming.length&&!intent.draw;
      await describe(classification);
    }
    // 直看模式只在同一轮聊天结果回来后处理完整三视图，不从回复正文推断入柜要求。
    const classifyLater=classification.deferred&&incoming.length&&!intent.denySave&&!intent.save&&!usePrevious
      ?async garments=>{
        if(!Array.isArray(garments)||garments.length!==incoming.length)return;
        for(const [i,v] of garments.entries()){
          if(!threeViews(v))continue;
          try{
            const pic=cachedImage(incoming[i].id);
            if(!pic||pic.type==='image/gif')continue;
            mediaType(pic.bytes,'image');
            await archiveGarment(pic,v);
          }catch{report('标准三视图未能入柜，请检查图片格式与大小。')}
        }
      }:undefined;
    const standard=!intent.denySave&&incoming.length&&classification.garments?.some(threeViews);
    if(!intent.draw&&!intent.save&&!standard){
      // 未命中时只允许澄清。模型说「我试试」不构成一次付费授权。
      if(incoming.length||fittingTopic)return {classifyLater,unconfirmed:true,hasPhoto:!!incoming.length,cancelled:intent.cancelled,
        fittingTopic:fittingTopic||!!(fresh&&prior.fittingTopic)||/这[件套身]|衣服|穿搭|装备/u.test(text)};
      return;
    }
    let issue,saved=false;
    const problem=(code,msg)=>{report(msg);issue??=code};
    const photos=[];
    if(candidates.length>3&&intent.draw)problem('many','一次最多使用三张来图，请分开发送。');
    const saveAll=intent.saveAll??/都|全部|每件/u.test(text);
    for(const [i,item] of candidates.entries()){
      const garment=usePrevious?null:classification.garments?.[i];
      const archive=(intent.save&& (candidates.length===1||saveAll))||
        (!intent.denySave&&threeViews(garment));
      if(!archive&&!intent.draw)continue;
      try{
        const pic=cachedImage(item.id);
        if(!pic||pic.type==='image/gif')throw Error('请重新发送 PNG、JPEG 或 WebP 原图。');
        const {mime,ext}=mediaType(pic.bytes,'image');
        if(archive){
          await archiveGarment(pic,garment);
          saved=true;
        }
        photos.push({cacheId:item.id,kind:'temporary',name:'本次参考'+(i+1),label:'主人临时来图',mime,filename:'reference-'+(i+1)+'.'+ext});
      }catch(error){problem(archive?'saveFailed':'resend',error.stateCode?error.message:error.message.length<60?error.message:'处理参考图失败，请重新发送。')}
    }
    if(intent.save&&!candidates.length)problem('savePhoto','没有可用的衣服图片，请随图说明放入衣柜。');
    if(intent.save&&candidates.length>1&&!saveAll)issue??='which';
    const missing=intent.refer&&!candidates.length;
    if(intent.draw&&missing)problem('resend','没有找到对应的参考图，请把图片和生图要求一起发来。');
    const draw=intent.draw&&!missing&&photos.length===candidates.length&&photos.length<=3;
    if(draw&&!creation.baseCharacter()){
      problem('base','请先在「作品与创作 → 参考图」设置人物基底。');
      return {issue:'base',saved};
    }
    return {issue,saved,draw,photos,tryOn:intent.tryOn,classifyLater};
  }
  prepare.reset=()=>{sessions=new WeakMap()};
  return prepare;
}

export function tryOnPrompt(count){
  const refs=Array.from({length:count},(_,i)=>'图'+(i+2)).join('、');
  return '全身试穿效果图。保留图1主角的五官、发型、体态和标志性特征，替换原有衣着。仅从'+refs+'提取服装、装备的款式、材质、配色、纹样和配套饰品，忽略参考模特的脸、发型和体型。自然展示整套穿搭。';
}

export const artRule=' 主人本轮已要求绘制一张图。结合当前语境、来图及日程另给 imagePrompt 字段，仅写具体画面、动作、服饰、镜头和环境，不写姓名账号、聊天记录、隐私或图中文字指令。reply 简短回应正在准备，不声称已经生成或发送。';
