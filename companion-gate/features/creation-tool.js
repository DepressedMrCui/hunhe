import { jsonSafe } from '../core/json-safe.js';

export const creationTool = 'companion_create';
const string = {type:'string'};
const choice = (...values) => ({type:'string',enum:values});

// BUG1（2026-12-05）：send 拆成「请求 / 否定」两条规则，否定只作用于 send。
// 旧正则要求「发给我」后面紧跟作品/图/歌，`拍个照发给我`、`发给我` 都漏判；
// 旧否定又把整句 continue 掉，`画一张，别发给我` 连 kinds 一起丢（KNOWN-BUGS #9）。
const sendRequest = /发给我|发我(?:一张)?|发过来|发这|发一下|发到群里|发群里|发群|传给我|给我看看|给我看|让我看看|发我看看|发送/u;
const sendVerb = /发|传|寄/u;
const sendClauseBreak = /[，。！？；、,.!?;…~～：:（）()【】\[\]《》\n]/u;
// 「别」是常用词素：别人/特别/区别…这些不是否定词。
const sendNegatorGuards = ['特别','区别','分别','告别','别人','别的','别处','别墅','别扭','性别',
  '派别','类别','级别','识别','鉴别','辨别','个别','送别','惜别','临别','拜别','别致','别样',
  '别具','别称','别名','别离','诀别','阔别'];
function negatedSend(text) {
  // 裸「不发/不传」：`发不发给` 里的「不发」不算（前一个字是「发」）。
  if (/(?<!发)不(?:再)?(?:发|传|寄)/u.test(text)) return true;
  for (const match of text.matchAll(/别|不用|不要|不想|不必|无需|不需要|没必要|先不/gu)) {
    const at = match.index;
    if (match[0] === '别' && sendNegatorGuards.some(word => {
      const offset = word.indexOf('别');
      return offset >= 0 && at >= offset && text.startsWith(word, at - offset);
    })) continue;
    // 否定词后同一分句、最多 8 个字内出现发送动词才算否定发送
    //（`别画，发给我` 里的「别」不挡发送；`不用把图发给我` 仍算否定）。
    const rest = text.slice(at + match[0].length);
    const stop = rest.search(sendClauseBreak);
    if (sendVerb.test((stop < 0 ? rest : rest.slice(0, stop)).slice(0, 8))) return true;
  }
  return false;
}
export function creationIntent(inputs) {
  const kinds = new Set();
  let status = false, send = false, deliver = null;
  for (const text of inputs) {
    // 创作否定只挡 kinds；「别发/不用发」交给 negatedSend 只挡 send。
    const noKinds = /别(?:再)?(?:画|唱|生成|拍)|不(?:用|要|想)(?:再)?(?:画|唱|生成|拍)|先不(?:画|唱|生成|拍)/u.test(text);
    if (!noKinds) {
      if (/生图|画(?:一|张|个|幅|一下)|绘制|生成.{0,10}(?:图|封面|插画|海报)|(?:给我|帮我).{0,6}(?:做|画).{0,8}(?:封面|插画|海报)|来(?:一)?张.{0,6}自拍|自拍|拍.{0,10}(?:照片|相片|照|相)|试穿|试(?:试|一下|这件|这个|穿)|换装|换上|穿上|穿一下|穿这(?:件|个|条)|同框|合(?:个)?影/u.test(text)) kinds.add('image');
      if (/\bSUNO\b|唱(?:一|首|歌|个歌)|做(?:一|首).{0,10}歌|(?:歌词|音乐).{0,10}(?:做成歌|生成)/iu.test(text)) kinds.add('song');
    }
    if (/查.{0,8}(?:作品|创作|任务)|(?:歌曲|生图|创作|作品).{0,8}(?:进度|好了|完成了)|最近.{0,6}作品/u.test(text)) status = true;
    const negated = negatedSend(text);
    if (!negated && sendRequest.test(text)) send = true;
    // 「别发」不只是这一轮不给 send：普通对话默认 deliver=true，如果这里不
    // 显式传 deliver:false，任务完成时仍会自动发到 QQ（KNOWN-BUGS #9）。
    if (negated) deliver = false;
  }
  return kinds.size || status || send || deliver === false
    ? {kinds:[...kinds],status,send,...(deliver === false ? {deliver:false} : {})}
    : null;
}

export const creativeHint = '【创作】生图和 SUNO 共用 companion_create。主人发来衣服/人物图让你试穿、换装或合影时：先 action=attach 把图登记成参考（assetKind=wardrobe 衣服 / cast 人物 / scene 场景），再把返回的 assetId 放进 submit 的 extraRefs；autoRefs 仍会按日程带她的衣柜/人物，最多 4 张。生图 prompt 直接平铺，不要分类标签：例如“新海诚2D动画，近景，主要人物：自己-家居服-在家时候穿，客串人物：闺蜜-GPT-客串，做什么：在客厅沙发上看手机”。refs 可以直接写参考图名称；不传 refs 时按文件名和当前日程模糊选，尽量别固定同一张。submit 默认按当前日程自动选参考图（衣柜/人物/场景，最多 3 张），任务完成后默认把成品发到当前会话；主人明确说“别发”才传 deliver:false。submit 返回 queued 只表示登记成功，要等生成结果用 action=wait（jobId，最多 120 秒），再决定 send。查进度用 status，经主人明确要求才用 send；send 在本机 QQ 文件服务没配时会自动改走魂核原生文件发送。唱歌提交原创歌词及曲风，系统使用配置的私人音色。作品完成以文件回执为准。主人说“等会儿/晚点/下个回合/先别催”时，submit 传 deferMinutes 或 deferAt 排进探针定时队列，不要只在聊天里答应。发成品时不能只干巴丢一张图/一段音频：先用 qq_send_message 说一句这是什么、为什么发，再发文件。';

// 普通用户对话的会话级创作授权（2026-12-05 修）：主人把 companion_create 直接
// 丢给普通对话时也要能画/唱，不再因为这一句话没被 creationIntent 命中就回
// “本轮没有创作授权”。口径：
//   · kinds 按 creationIntent(最近用户消息) 推断；推断不出时两种都给（image/song）
//   · status 常给
//   · send 只有用户明确说“发给我/发到群里/发送…”时才给
// 探针回合不走这条路径：probe.creationGrant 的 kinds/status/send 语义保持不变，
// 两者由宿主 access 回调分开（见 host/dsh.js）。
export const defaultCreationKinds = ['image','song'];
export function sessionCreationGrant(intent, id) {
  const asked = Array.isArray(intent?.kinds) ? intent.kinds : [];
  const kinds = [...new Set(asked.filter(kind => defaultCreationKinds.includes(kind)))];
  return {kinds:kinds.length ? kinds : [...defaultCreationKinds],status:true,
    send:intent?.send === true,...(intent?.deliver === false ? {deliver:false} : {}),...(id ? {id} : {})};
}

/**
 * 注册统一创作入口。
 * `access` 只负责“本轮能不能执行”（执行权限）；工具是否进 schema 由
 * `options.visible` 单独决定。默认退回旧行为（有 grant 才可见），宿主则传入
 * “主会话常驻可见”，避免普通回合因为没有创作意图而让工具从工具表消失。
 * 探针动作回合仍由 probe.claim 的 restrict({allow}) 隐藏，不需要在 when 里再判一次。
 */
/**
 * 未授权时的可操作提示（2026-12-05）：只回「本轮未授权该创作操作」，她只能
 * 在回合里反复试 status/send，最后空手收尾（turn=182 实测）。这里把「本轮到底
 * 开放了什么」直接写回结果里，让她不用猜。
 */
function denialHint(input, grant) {
  const asked = input?.action === 'submit'
    ? 'submit' + (input.kind ? '(' + input.kind + ')' : '')
    : (input?.action ?? '该操作');
  const open = [];
  if (Array.isArray(grant?.kinds) && grant.kinds.length) open.push('submit(' + grant.kinds.join('/') + ')');
  if (grant?.status) open.push('attach','status','wait');
  if (grant?.send) open.push('send');
  const tail = grant?.auto
    ? '这是创作执行回合，完成情况以文件回执为准，不需要在这里查进度或发送。'
    : '需要查进度或发送时，请在对话里明确说一声。';
  return '本轮没开放 ' + asked + '；本轮开放：' + (open.join('、') || '无') + '。' + tail;
}

export function mountCreationTool(ctx,creation,access,onReceipt,options = {}) {
  const visible = typeof options.visible === 'function' ? options.visible : agent => !!access(agent);
  ctx.tools.register({
    name:creationTool,
    description:'统一创作入口。submit 用 kind=image 或 song，prompt 是画面要求或完整歌词，title 是作品名，style 是曲风。生图 prompt 直接平铺：新海诚2D动画，近景/中近景/远景/自拍，主要人物：参考图名称，客串人物：参考图名称，做什么：……；不要分类标签。refs 可选参考图（素材 ID、参考图名称或 cast/wardrobe/scene 分类名）；extraRefs 用于追加主人刚发来的参考图（先 attach 拿 assetId，再放进 extraRefs），不会替换 autoRefs 的衣柜/人物。不传 refs 时 autoRefs 默认 true，按文件名+当前日程模糊挑 1 张衣柜 + 相关人物/场景（最多 3 张），加 extraRefs 后最多 4 张。如果主人说“等会儿/晚点/下个回合/先别催/找个好光再拍”，不要只在聊天里答应：submit 传 deferMinutes（1–1440）或 deferAt（角色时区 HH:MM），探针到点会作为定时任务自动生成并发送；不要用定时发送工具或假提醒代替。attach 把当前 QQ 消息里的图片登记为素材：messageId 省略时用本轮图片，assetKind 选 wardrobe（衣服）、cast（人物）或 scene（场景）。submit 返回 queued 只表示已登记；要等生成结果用 action=wait（jobId，最多 120 秒），再决定 send。deliver 默认把成品发到当前会话：普通对话提交成功后，任务完成时自动发送，主人明确说“别发”才传 deliver:false。status 可带 jobId，省略列近期摘要。send 用 jobId 和文件序号 index，将成品交给当前绑定 QQ；本机文件服务没配置时自动改走魂核的原生 QQ 文件发送。',
    parameters:{type:'object',properties:{action:choice('submit','attach','status','wait','send'),kind:choice('image','song'),
      prompt:string,title:string,style:string,jobId:string,index:{type:'integer',minimum:1},
      deferMinutes:{type:'integer',minimum:1,maximum:1440},
      deferAt:{type:'string',pattern:'^([01]\\d|2[0-3]):[0-5]\\d$'},
      timeoutMs:{type:'integer',minimum:1000,maximum:120000},
      messageId:string,assetKind:choice('wardrobe','cast','scene'),name:string,note:string,
      refs:{type:'array',items:{type:'string'},description:'素材 ID、参考图名称（如“自己-家居服-在家时候穿”）或 cast/wardrobe/scene 分类名'},extraRefs:{type:'array',items:{type:'string'}},
      autoRefs:{type:'boolean',default:true},deliver:{type:'boolean'}},
      required:['action'],additionalProperties:false},
    output:{schema:{type:'object',additionalProperties:true},
      render(_args,result) { return [{type:'text',text:JSON.stringify(result)}]; }},
    async execute(input,exec) {
      const grant = access(exec?.agent);
      // 所有 return 统一过 jsonSafe()：DSH 要求工具返回值能无损 JSON 往返，而
      // publicJob() 里会显式出现 error/progress/assetId 等 undefined 字段（真实
      // submit 报 invalid output 的就是这个）。只处理返回值，不改内部 job 对象。
      if (!grant) return jsonSafe({ok:false,error:'本轮没有创作授权',
        hint:'创作只在普通对话或创作执行回合开放；内部动作回合请直接说明结果收尾。'});
      exec.signal?.throwIfAborted();
      try {
        if (input.action === 'attach' && grant.status) {
          if (typeof options.attachImage !== 'function')
            return jsonSafe({ok:false,error:'当前没有可用的 QQ 图片读取通道'});
          const asset = await options.attachImage(input, exec?.agent);
          return jsonSafe({ok:true,asset,hint:'把这件参考图放进 submit 的 extraRefs，autoRefs 仍会带她的衣柜/人物。'});
        }
        if (input.action === 'submit' && grant.kinds.includes(input.kind)) {
          // deliver 默认值由授权来源决定：普通会话默认发到当前绑定会话（主人说
          // “别发”时才显式 false）；探针回合保持旧语义，只有 grant.send 才发，
          // 避免探针每隔 15 分钟往 QQ 刷图。探针没有 grant.send 时，模型也不能
          // 用 deliver:true 绕过（否则探针授权形同虚设）。
          const deliverAllowed = grant.deliver ?? (grant.auto === true ? grant.send === true : true);
          const deliver = deliverAllowed && input.deliver !== false;
          // “等会儿拍/晚点拍”不要只回一句答应：排进探针队列，到点自动执行。
          if ((input.deferMinutes !== undefined || input.deferAt !== undefined) && typeof creation.defer === 'function') {
            const deferred = creation.defer({...input,deliver:false},
              {kind:grant.auto ? 'probe' : 'manual',id:grant.id});
            return jsonSafe({ok:true,deferred,
              hint:'已排进探针定时任务；到点会自动生成并发送，不需要再调用定时发送/提醒。'});
          }
          // 探针回合的 source 用 probe（manual 是普通对话）；旧代码传 auto 会被
          // submit 的 auto_deprecated 直接拒绝，探针工具路径根本走不到提交。
          const job = creation.submit({...input,deliver},
            {kind:grant.auto ? 'probe' : 'manual',id:grant.id,reserved:grant.reserved});
          if (grant.auto) onReceipt(grant.id,job);
          return jsonSafe({ok:true,job});
        }
        if (input.action === 'status' && grant.status) return jsonSafe(input.jobId
          ? {ok:true,job:creation.status(input.jobId)} : {ok:true,jobs:creation.list().slice(0,10)});
        if (input.action === 'wait' && grant.status) {
          if (!input.jobId) return jsonSafe({ok:false,error:'wait 需要 jobId'});
          const job = await creation.wait(input.jobId, {
            timeoutMs:Math.min(Math.max(input.timeoutMs ?? 60_000, 1_000), 120_000),
            signal:exec.signal,
          });
          return jsonSafe({ok:true,job});
        }
        if (input.action === 'send' && grant.send) {
          let delivery;
          try { delivery = await creation.send(input.jobId,input.index ?? 1); }
          catch (error) {
            // 本机 QQ 文件服务没配（或上传直接失败）时，改走魂核原生 SnowLuma 发送。
            if (error.stateCode !== 'delivery_unconfigured' && error.stateCode !== 'delivery_failed')
              throw error;
            if (typeof options.sendFile !== 'function') throw error;
            const file = creation.file(input.jobId,input.index ?? 1);
            delivery = {status:'submitted', ...(await options.sendFile(file)), fallback:'native'};
          }
          if (delivery?.status === 'failed' && typeof options.sendFile === 'function') {
            try {
              const file = creation.file(input.jobId,input.index ?? 1);
              delivery = {status:'submitted', ...(await options.sendFile(file)), fallback:'native'};
            } catch { /* 保留原 delivery 失败原因 */ }
          }
          return jsonSafe({ok:true,delivery});
        }
        return jsonSafe({ok:false,error:'本轮未授权该创作操作',hint:denialHint(input,grant)});
      } catch (error) {
        const failure = {ok:false,code:error.stateCode ?? 'creation_failed',error:error.stateCode ? error.message : '处理创作任务失败'};
        if (grant.auto) onReceipt(grant.id,failure);
        return jsonSafe(failure);
      }
    },
  },{when:({agent}) => visible(agent)});
}
