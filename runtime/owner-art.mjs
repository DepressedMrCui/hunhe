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
  const wardrobeNoun=/(?:衣柜|cos服|cosplay|新cos|礼服|礼裙|睡衣|睡裙|居家服|外出服|常服|浴衣|和服|汉服|泳衣|小恶魔|连衣裙|芙宁娜|夜兰|羽翼)/iu;
  const wardrobeAction=/(?:(?:挑|选|拿|换|试|来)一?[件套身张]?){0,2}(?:穿上|换上|穿穿看|穿一下|穿下|穿个|换个|试试穿|试穿一下|试穿|穿来看看|穿给我看|换给我看|穿一[件套身]|换一[件套身]|来一[件套身张]|拍一张|自拍)/u;
  const wardrobeWear=new RegExp(`(?:${wardrobeNoun.source}).{0,14}(?:${wardrobeAction.source})|(?:${wardrobeAction.source}).{0,8}(?:${wardrobeNoun.source})|(?:穿|换).{0,6}(?:${wardrobeNoun.source}).{0,8}(?:看看|给我看|发我|发给我|拍一张|拍照|自拍)`,'iu');
  const outfit=/试穿|换上|穿上|穿这|换这|穿穿看|穿一下/u.test(line);
  const blocked=outfit&&(ask.test(line)||/[?？]|算了|暂停|等一下|等我确认|举例|例如|比如|要是|假设|转述|[他她我]说|[我他她](?:在|要|正在|想|去|也想)?试穿|不试穿|不换上|不穿|不生图|不出图|不画|不生成|还没|先等等/u.test(line.replace(/帮我试穿|给我试穿/u,''))||
    parts.some(p=>refuse.test(p)&&(!/衣柜|入柜|保存/u.test(p)||/试穿|换上|穿上|穿穿看|穿一下/u.test(p))));
  const cancelled=parts.some(p=>/^(?:算了|算啦|取消|暂停|先等等|等一下|等等|先别|先不要|不用了|不要了|发错了|撤回)/u.test(p)&&!/入柜|衣柜|保存/u.test(p));
  const fromWardrobe=!blocked&&!cancelled&&parts.some(p=>wardrobeWear.test(p)&&!ask.test(p)&&!refuse.test(p));
  const draw=!blocked&&!cancelled&&(fromWardrobe||parts.some(p=>(command.test(p)||photo.test(p)||fittingRequest(p))&&!ask.test(p)&&!refuse.test(p)))&&
    !/(?:别|不要|不许|无需|取消|不用|先不).{0,6}(?:画|生图|生成|发图|拍照|出图)/u.test(line);
  return {draw,cancelled,tryOn:draw&&outfit&&!fromWardrobe,refer:!fromWardrobe&&(refer.test(line)||outfit),denySave:denySave||cancelled,save:!cancelled&&!denySave&&keep.test(line)&&!ask.test(line)};
}

function threeViews(v){
  return ['clothingOnly','sameOutfit','front','side','back'].every(k=>v?.[k]===true);
}

const garmentTagRules=[
  [/cos服|cosplay|\bcos\b/iu,'cos服'],
  [/礼服|礼裙|晚装|长裙/u,'礼服'],
  [/浴衣|和服/u,'浴衣'],
  [/汉服|古装/u,'汉服'],
  [/睡裙/u,'睡裙'],
  [/睡衣/u,'睡衣'],
  [/居家|家居/u,'居家服'],
  [/外出|通勤|日常|常服/u,'外出服'],
  [/连衣裙|短裙|百褶裙/u,'裙子'],
  [/泳衣|比基尼/u,'泳衣'],
  [/外套|大衣|风衣/u,'外套'],
  [/三视图|FRONT VIEW/iu,'三视图'],
];

function extractGarmentMeta(garment,text='',summary=''){
  const cleanSummary=String(summary??'').replace(/^聊天模型直接识图\s*·\s*\d+\s*张[。.]?/u,'')
    .replace(/^图片摘要（[^）]*）[：:]?/u,'').trim();
  const combined=[garment?.name??'',text??'',cleanSummary].join(' ');
  const tags=[];
  for(const [re,tag] of garmentTagRules){
    if(re.test(combined)&&!tags.includes(tag))tags.push(tag);
  }
  const roleMatch=/(?:（|\()([\p{Script=Han}A-Za-z0-9]{2,6}?)(?:cos服?|礼服|造型|服装|穿搭|设定)/iu.exec(cleanSummary);
  if(roleMatch?.[1]&&!tags.includes(roleMatch[1]))tags.unshift(roleMatch[1]);
  let name=typeof garment?.name==='string'&&garment.name.trim()?garment.name.trim():'';
  if(!name||name==='主人送的衣服'){
    const leadTag=roleMatch?.[1]?(roleMatch[1]+(tags.includes('cos服')?'cos服':tags[1]||'服装')):(tags.slice(0,2).join('')||'');
    name=leadTag||'主人送的衣服';
  }
  const note=cleanSummary?cleanSummary.slice(0,200):(text&&text.trim()?text.trim().slice(0,120):'');
  return {name:name.slice(0,48),tags:tags.slice(0,8),note};
}

function isGiftOutfitText(text=''){
  const line=String(text).replace(/\s+/gu,'');
  if(/[?？]|好不好看|好看吗|怎么样|评价|意见|讨论|设计|人鱼形态|截图|报错|不要|不用|别放|不存|不入柜/u.test(line))return false;
  return /(?:带来|买了|挑了|选了|送你|送给|给你|先给你|收下).{0,16}(?:cos服|cosplay|新衣服|衣服|礼服|礼裙|裙子|睡衣|睡裙|浴衣|汉服|常服|这套|这件)|(?:cos服|礼服|新衣服|睡衣|睡裙|浴衣|汉服).{0,8}(?:探班|送你|给你|收下)/iu.test(line);
}

function looksLikeOutfitImage(summary='',garment){
  if(threeViews(garment))return true;
  if(garment?.name&&!/截图|屏幕|评分|文字|表情包|风景|食物|聊天记录/u.test(garment.name))return true;
  const s=String(summary??'');
  if(!s)return true;
  if(/电脑屏幕|工作区截图|评分长图|聊天记录|报错|菜单|表格/u.test(s)&&!/礼服|外套|短裙|裙子|cos|浴衣|睡衣|汉服|套装|服饰|服装/iu.test(s))return false;
  return /三视图|角色设定|礼服|外套|短裙|连衣裙|长裙|裙摆|裙子|cos|浴衣|睡衣|睡裙|汉服|泳衣|服饰|服装|穿搭|披肩|手套|礼帽/iu.test(s);
}

function parseDesiredCount(text=''){
  if(/全部|都|每[件套张]/u.test(text))return 6;
  const m=/([一二两三四五六\d])\s*[件套张身]/u.exec(text);
  if(!m)return 1;
  const map={一:1,二:2,两:2,三:3,四:4,五:5,六:6};
  return Math.max(1,Math.min(6,map[m[1]]??Number(m[1])??1));
}

function findPersistedImages(rows,text,nowMs){
  if(!Array.isArray(rows)||!rows.length)return [];
  const cutoff=nowMs-48*3600*1000;
  const wantCount=parseDesiredCount(text);
  const wantCos=/cos|礼服|衣服|裙|浴衣|睡衣|睡裙|汉服|套装|新/iu.test(text);
  const candidates=[];
  for(let i=rows.length-1;i>=0;i--){
    const row=rows[i];
    if(row.role!=='user'||row.failed||!row.images?.length||!Number.isFinite(row.at))continue;
    if(row.at&&row.at<cutoff)break;
    const pics=row.images.filter(x=>x?.label==='图片'&&x.id&&!x.quoted);
    if(!pics.length)continue;
    const summary=row.visual||'';
    if(wantCos&&!looksLikeOutfitImage(summary,null)&&!/cos|衣服|礼服|这套|这件|大礼包|裙|浴衣|睡衣|汉服/iu.test(row.text||''))continue;
    for(const pic of pics){
      candidates.push({...pic,sourceText:row.text||'',sourceVisual:summary});
      if(candidates.length>=wantCount)return candidates.reverse();
    }
  }
  return candidates.reverse();
}

const pairingMs=120000;
export function ownerArt(creation,qq,owner,report,now=Date.now,opts={}){
  // 每个 QQ 连接单独保留最近图片和一次性请求，重连、切换主人或导入角色后失效。
  let sessions=new WeakMap();
  creation?.bindOwner({owner,cached:cachedImage,send:qq.sendWork,notice:report});
  async function archiveGarment(pic,garment,text='',summary=''){
    if(pic.bytes.length>maxReference)throw Error('入柜图片请控制在 4 MiB 以内。');
    const meta=extractGarmentMeta(garment,text,summary);
    await creation.saveGarment(pic,meta.name,{tags:meta.tags,note:meta.note});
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
    const pointsBack=/刚才|刚发|上一张|上面那|之前发|今天发|那[几两三四]?(?:件|套|张)/u.test(text);
    const usePrevious=!event?.quote&&!images?.length&&previous&&at-previous.at<600000&&
      (!intent.tryOn||(!upcoming&&(pointsBack||fresh&&prior.adjacent)));
    let candidates=usePrevious&&(intent.refer||intent.save)?previous.images:incoming;
    let fromHistory=false;
    if(intent.save&&!event?.quote&&!incoming.length&&typeof opts.recentOwnerRows==='function'&&(!candidates.length||/今天|之前|那[两三四几]/u.test(text))){
      const persisted=findPersistedImages(opts.recentOwnerRows(!!ws),text,at);
      if(persisted.length){candidates=persisted;fromHistory=true;}
    }
    if(intent.tryOn&&!candidates.length){
      if(images?.length||pointsBack||event?.quote)return {issue:'resend'};
      return {waiting:true,onSent(){state.pending={...intent,saveAll:/都|全部|每件/u.test(text)}}};
    }
    if(!intent.tryOn){
      state.adjacent=!!incoming.length&&!intent.draw;
      await describe(classification);
    }
    const giftOutfit=!intent.denySave&&!intent.save&&!intent.draw&&incoming.length>0&&!usePrevious&&isGiftOutfitText(text);
    // 直看模式在聊天结果回来后处理标准三视图或主人明确送来的服装图，自动入柜并打标。
    const classifyLater=(classification.deferred||giftOutfit)&&incoming.length&&!intent.denySave&&!intent.save&&!usePrevious
      ?async(garments,summary='')=>{
        const list=Array.isArray(garments)&&garments.length===incoming.length?garments:incoming.map(()=>null);
        for(const [i,v] of list.entries()){
          const shouldSave=threeViews(v)||(giftOutfit&&looksLikeOutfitImage(summary,v));
          if(!shouldSave)continue;
          try{
            const pic=cachedImage(incoming[i].id);
            if(!pic||pic.type==='image/gif')continue;
            mediaType(pic.bytes,'image');
            await archiveGarment(pic,v,text,summary);
          }catch{report('衣服入柜失败，请检查图片格式与大小。')}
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
    const saveAll=intent.saveAll??/都|全部|每件|那[两三四几]|[两三四五六\d]\s*[件套张身]/u.test(text);
    for(const [i,item] of candidates.entries()){
      const garment=(usePrevious||fromHistory)?null:classification.garments?.[i];
      const archive=(intent.save&&(candidates.length===1||saveAll))||
        (!intent.denySave&&threeViews(garment));
      if(!archive&&!intent.draw)continue;
      try{
        const pic=cachedImage(item.id);
        if(!pic||pic.type==='image/gif')throw Error('请重新发送 PNG、JPEG 或 WebP 原图。');
        const {mime,ext}=mediaType(pic.bytes,'image');
        if(archive){
          await archiveGarment(pic,garment,item.sourceText||text,item.sourceVisual||'');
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
