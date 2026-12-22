import { isIP } from 'node:net';
import { stateError } from './state.js';

const mediaTypes = {
  png:'image/png',jpg:'image/jpeg',webp:'image/webp',mp3:'audio/mpeg',
};
export function mediaType(bytes,kind) {
  let ext;
  if (kind === 'image') {
    if (bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))) ext = 'png';
    else if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) ext = 'jpg';
    else if (bytes.toString('ascii',0,4) === 'RIFF' && bytes.toString('ascii',8,12) === 'WEBP') ext = 'webp';
  } else if (bytes.toString('ascii',0,3) === 'ID3' ||
      bytes.length > 2 && bytes[0] === 255 && (bytes[1] & 224) === 224 && (bytes[1] & 30) !== 30) ext = 'mp3';
  if (!ext) throw stateError('invalid_media','作品文件格式不符');
  return {ext,mime:mediaTypes[ext]};
}

export function serviceURL(value,{loopbackOnly = false} = {}) {
  let url;
  try { url = new URL(value); } catch { throw stateError('invalid_url','请输入有效的服务地址'); }
  const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash ||
      (loopbackOnly ? !local || !['http:','https:'].includes(url.protocol)
        : url.protocol !== 'https:' && !(local && url.protocol === 'http:')))
    throw stateError('invalid_url',loopbackOnly ? 'QQ 文件服务须使用本机 OneBot 地址' : '服务使用 HTTPS 或本机 HTTP 地址');
  return url.href.replace(/\/+$/u,'');
}

const headers = key => key ? {authorization:'Bearer ' + key} : {};
// Seedance（api.seedance.nz）不带 User-Agent 会 403 code 1010；统一在这里补上。
const seedanceAgent = 'companion-gate/0.2.0-test.12';
const seedanceHeaders = {'user-agent':seedanceAgent};
export const seedanceTimeoutMs = 5 * 60 * 1000;
const maxResult = 30 * 1024 * 1024;
export const maxReference = 4 * 1024 * 1024;
// SUNO 生成比生图慢（实测 1~3 分钟一首），超时给足 10 分钟，防止任务永远挂在 remote。
export const songTimeoutMs = 10 * 60 * 1000;
// 网关 /api/music/actions 的 suno-generation.allowed_versions 还列着 v3.5~v5.5，
// 但实测这些旧版本已经下线：提交 v4.5 会直接失败「Suno 旧版本 "v4.5" 已下线，请将
// version 改为 v6、v6-wild 或 v6-mini」（2026-12-05 实测）。所以这里只放行仍可用的三个。
export const sunoVersions = ['v6','v6-wild','v6-mini'];
// 默认 v6：估价 0.75 元，与 v6-wild / v6-mini 同价（v3.5=0.5、v4=0.6、v4.5=0.75、v5=1.0、v5.5=1.25 已下线）。
export const sunoDefaultVersion = 'v6';
async function bytesFrom(response,max) {
  if (!response.ok) throw stateError('provider_http','服务返回 HTTP ' + response.status,response.status);
  if (Number(response.headers.get('content-length')) > max) {
    await response.body?.cancel();
    throw stateError('file_too_large','文件超过大小限制');
  }
  if (!response.body) throw stateError('invalid_response','服务返回空内容');
  const parts = [];
  let length = 0;
  for await (const part of response.body) {
    length += part.length;
    if (length > max) throw stateError('file_too_large','文件超过大小限制');
    parts.push(part);
  }
  return Buffer.concat(parts,length);
}

// api.seedance.nz 偶尔会在新建 TCP 连接时丢掉第一个 SYN（实测 10s 连接超时），
// 但 SYN 没建立就说明请求没有到达服务端，重试是安全的。只对连接超时重试，
// 读取超时/HTTP 错误仍然按原逻辑报错，避免重复提交。
async function connectFetch(fetch,url,options,attempts = 3) {
  for (let attempt = 0; ; attempt += 1) {
    try { return await fetch(url,options); }
    catch (error) {
      if (attempt >= attempts - 1 || error?.cause?.code !== 'UND_ERR_CONNECT_TIMEOUT') throw error;
      await new Promise(resolve => setTimeout(resolve,1_000 * (attempt + 1)));
    }
  }
}

// 失败时把服务端的 error.message 原样带出来：早期只报 HTTP 状态，Seedance 的
// 模型白名单/欠费之类原因就看不见了。
async function json(fetch,url,key,body,timeout = 120_000,extra = {}) {
  const multipart = body instanceof FormData;
  const response = await connectFetch(fetch,url,{redirect:'error',method:body ? 'POST' : 'GET',
    headers:{...headers(key),...extra,...(body && !multipart ? {'content-type':'application/json'} : {})},
    body:multipart ? body : body ? JSON.stringify(body) : undefined,signal:AbortSignal.timeout(timeout)});
  if (!response.ok) {
    let message = '服务返回 HTTP ' + response.status;
    try {
      const text = (await response.text()).slice(0,8000);
      const answer = JSON.parse(text);
      const detail = answer?.error?.message ?? answer?.message ??
        (typeof answer?.error === 'string' ? answer.error : '');
      if (typeof detail === 'string' && detail.trim()) message = detail.trim().slice(0,600);
    } catch { /* 非 JSON 错误体，保留 HTTP 状态 */ }
    throw stateError('provider_http',message,response.status);
  }
  const bytes = await bytesFrom(response,48 * 1024 * 1024);
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { throw stateError('invalid_response','服务未返回有效 JSON'); }
}

function estimateAmount(answer) {
  const raw = answer?.amount ?? answer?.data?.amount ?? answer?.usage?.amount ??
    answer?.data?.usage?.amount ?? answer?.estimate?.amount;
  if(raw==null||raw==='')return null;
  const amount = Number(raw);
  return Number.isFinite(amount) ? amount : null;
}

function errorText(error) {
  if (typeof error === 'string' && error.trim()) return error.trim().slice(0,600);
  if (error && typeof error === 'object') {
    const detail = error.message ?? error.msg ?? error.detail ?? error.error;
    if (typeof detail === 'string' && detail.trim()) return detail.trim().slice(0,600);
    try { return JSON.stringify(error).slice(0,600); } catch { /* 忽略循环引用 */ }
  }
  return '';
}

function seedanceBody(api,prompt,images) {
  return {model:api.model,prompt,...(images.length ? {images} : {}),
    // api.seedance.nz 当前 zhenzhen-image-g-v2.6-lowprice 的
    // 1k + jpeg + version=flare 组合会直接 FAILURE；1k + png 正常。
    metadata:{resolution:api.resolution || '1k',ratio:api.ratio || '1:1',output_format:'png'}};
}

// SUNO 提交体（文档 /docs/llms.txt 的 “SUNO 音乐（独立分类）” 一节）：
// version 必填；custom=true 表示 prompt 是歌词；title/style 可选。
// 刻意不传 custom_model_id / voice —— 这条链路只用文字歌词 + 曲风，不引私有音色。
function songBody(api,input) {
  return {model:api.model || 'suno',version:api.version || sunoDefaultVersion,
    custom:true,instrumental:false,prompt:input.prompt,
    ...(input.title ? {title:input.title} : {}),...(input.style ? {style:input.style} : {})};
}

// SUNO：同等请求体先 /estimate 记预估金额，再带 X-Max-Cost 提交，返回 task_id。
async function seedanceSongSubmit(fetch,log,job,key) {
  const {api,input} = job;
  const payload = songBody(api,input);
  const estimate = await json(fetch,api.base + '/v1/music/generations/estimate',key,payload,
    60_000,seedanceHeaders);
  const amount = estimateAmount(estimate);
  const currency = estimate?.currency ?? estimate?.data?.currency ?? '¥';
  log('[creation] SUNO 预估 ' + (amount === null ? '未提供金额' : amount + ' ' + currency) +
    ' model=' + payload.model + ' version=' + payload.version + ' style=' + (input.style || '-'));
  const maxCost = Number(api.maxCost);
  const limit = Number.isFinite(maxCost) && maxCost > 0 ? {'x-max-cost':String(maxCost)} : {};
  const answer = await json(fetch,api.base + '/v1/music/generations',key,payload,120_000,
    {...seedanceHeaders,...limit});
  const remoteId = answer?.data?.[0]?.task_id ?? answer?.data?.task_id ?? answer?.task_id ?? answer?.id;
  if (typeof remoteId !== 'string' || !remoteId.trim() || remoteId.length > 160)
    throw stateError('invalid_response','SUNO 未返回任务编号');
  log('[creation] SUNO 已提交 id=' + remoteId +
    ' status=' + (answer?.data?.[0]?.status ?? answer?.status ?? '-'));
  return {remoteId,estimate:amount === null ? undefined : {amount,currency,approximate:estimate?.approximate === true}};
}

// 轮询 /v1/music/tasks/{id}：completed 时从 data.result.music[] 取 audio_url + duration，
// usage 就是结算后的 data.usage（失败已退款时 amount 为 0）。
async function seedanceSongPoll(fetch,job,key) {
  const answer = await json(fetch,job.api.base + '/v1/music/tasks/' +
    encodeURIComponent(job.remoteId),key,undefined,60_000,seedanceHeaders);
  const data = answer?.data ?? answer;
  const status = String(data?.status ?? '').toLowerCase();
  if (['failed','failure','canceled','cancelled'].includes(status)) {
    const detail = errorText(data?.fail_reason ?? data?.error ?? data?.result_url ?? answer?.error);
    return {failed:true,error:detail || ('SUNO 任务失败（' + status + '）')};
  }
  if (['completed','success','succeeded'].includes(status)) {
    const music = (Array.isArray(data?.result?.music) ? data.result.music : [])
      .filter(track => typeof track?.audio_url === 'string' && track.audio_url);
    if (!music.length) return {failed:true,error:'SUNO 报告完成但没有返回音频地址'};
    const numbers = music.map(track => Number(track.duration));
    const duration = numbers.find(value => Number.isFinite(value) && value > 0);
    return {sources:[{url:music[0].audio_url}],
      usage:data?.usage ?? answer?.usage ?? null,
      ...(duration === undefined ? {} : {duration}),
      tracks:music.slice(0,8).map((track,index) => ({index:index+1,
        title:String(track.title ?? '').slice(0,80),
        duration:Number.isFinite(Number(track.duration)) ? Number(track.duration) : null}))};
  }
  const createdAt = Number(job.createdAt);
  if (createdAt && Date.now() - createdAt > songTimeoutMs)
    return {failed:true,error:'SUNO 生成超时（超过 10 分钟）'};
  const progress = Number(String(data?.progress ?? '').replace('%',''));
  return {progress:Number.isFinite(progress) ? Math.max(0,Math.min(progress,99)) : 10};
}

// 本地参考图 → /v1/files/upload 换 24h URL → /estimate 记金额 → 提交。
async function seedanceSubmit(fetch,log,job,key,refs) {
  const {api,input} = job;
  const prompt = refs.length
    ? input.prompt + '\n参考顺序：' + refs.map(ref => ref.label ?? ref.name ?? '参考图').join('、') + '。'
    : input.prompt;
  const images = [];
  for (const ref of refs) {
    const form = new FormData();
    form.set('file',new Blob([ref.bytes],{type:ref.mime}),ref.filename);
    const answer = await json(fetch,api.base + '/v1/files/upload',key,form,120_000,seedanceHeaders);
    if (typeof answer?.url !== 'string' || !answer.url)
      throw stateError('invalid_response','参考图上传失败：服务未返回 URL');
    images.push(answer.url);
    log('[creation] 已上传参考图 '+images.length);
  }
  const payload = seedanceBody(api,prompt,images);
  const estimate = await json(fetch,api.base + '/v1/image/generations/estimate',key,payload,
    60_000,seedanceHeaders);
  const amount = estimateAmount(estimate);
  const currency = estimate?.currency ?? estimate?.data?.currency ?? '¥';
  log('[creation] seedance 预估 ' + (amount === null ? '未提供金额' : amount + ' ' + currency) +
    ' model=' + api.model + ' resolution=' + payload.metadata.resolution +
    ' ratio=' + payload.metadata.ratio + ' refs=' + images.length);
  const maxCost = Number(api.maxCost);
  const limit = Number.isFinite(maxCost) && maxCost > 0 ? {'x-max-cost':String(maxCost)} : {};
  if(maxCost>0&&(amount===null||amount<0||amount>maxCost||estimate.estimate_available===false||
    !['¥','￥','CNY','RMB'].includes(currency)))
    throw stateError('estimate_limit','未获得限额内的人民币报价，未提交生图');
  const answer = await json(fetch,api.base + '/v1/image/generations',key,payload,120_000,
    {...seedanceHeaders,...limit});
  const remoteId = answer?.id ?? answer?.data?.id ?? answer?.task_id ?? answer?.data?.task_id;
  if (typeof remoteId !== 'string' || !remoteId.trim() || remoteId.length > 160)
    throw stateError('invalid_response','Seedance 未返回任务编号');
  log('[creation] seedance 已提交 id=' + remoteId + (answer?.status ? ' status=' + answer.status : ''));
  return {remoteId,estimate:amount === null ? undefined : {amount,currency,approximate:estimate?.approximate === true}};
}

async function seedancePoll(fetch,job,key) {
  const answer = await json(fetch,job.api.base + '/v1/image/generations/' +
    encodeURIComponent(job.remoteId),key,undefined,60_000,seedanceHeaders);
  const data = answer?.data ?? answer;
  const status = String(data?.status ?? '').toUpperCase();
  if (['FAILURE','FAILED','CANCELED','CANCELLED'].includes(status)) {
    const detail = errorText(data?.fail_reason ?? data?.error ?? data?.result_url ?? answer?.error);
    return {failed:true,error:detail || ('Seedance 任务失败（' + status + '）')};
  }
  if (['SUCCESS','SUCCEEDED','COMPLETED'].includes(status)) {
    const url = data?.result_url ?? data?.result?.url ?? data?.url ?? answer?.result_url;
    if (typeof url !== 'string' || !url) return {failed:true,error:'Seedance 报告成功但没有返回图片地址'};
    return {sources:[{url}],usage:data?.usage ?? answer?.usage ?? null,progress:100};
  }
  const createdAt = Number(job.createdAt);
  if (createdAt && Date.now() - createdAt > seedanceTimeoutMs)
    return {failed:true,error:'Seedance 生图超时（超过 5 分钟）'};
  return {progress:status === 'QUEUED' ? 5 : status === 'RUNNING' ? 50 : 10};
}

export function creativeProviders(fetch = globalThis.fetch, {log = () => {}} = {}) {
  const note = typeof log === 'function' ? log : () => {};
  return {
    async submit(job,key,refs) {
      const {api,input,kind} = job;
      if (kind === 'image' && api.flavor === 'nanobanana') {
        const { generateImageViaNanoBanana } = await import('../../runtime/ag-window.mjs');
        return generateImageViaNanoBanana({
          prompt: input.prompt,
          refs,
          resolution: api.resolution || '2k',
          ratio: api.ratio || '1:1',
        });
      }
      if (kind === 'image' && api.flavor === 'seedance') return seedanceSubmit(fetch,note,job,key,refs);
      if (kind === 'song') {
        // 唱歌两条链路：seedance 走网关 /v1/music/*（纯歌词 + 曲风）；
        // openai 保持旧行为（含 custom_model_id 私人音色）。
        if (api.flavor === 'seedance') return seedanceSongSubmit(fetch,note,job,key);
        const answer = await json(fetch,api.base + '/music/generations',key,{
          model:api.model,custom:true,instrumental:false,prompt:input.prompt,audio_format:'mp3',
          custom_model_id:api.voice,...(input.title ? {title:input.title} : {}),...(input.style ? {style:input.style} : {})});
        const remoteId = answer?.data?.[0]?.task_id ?? answer?.data?.task_id ?? answer?.task_id ?? answer?.id;
        if (typeof remoteId !== 'string' || !remoteId.trim() || remoteId.length > 160)
          throw stateError('invalid_response','SUNO 未返回任务编号');
        return {remoteId};
      }
      const prompt = refs.length ? input.prompt + '\n参考顺序：' + refs.map(ref => ref.label).join('、') + '。' : input.prompt;
      if (!refs.length) {
        const answer = await json(fetch,api.base + '/images/generations',key,{model:api.model,prompt,n:1,size:api.size},180_000);
        return {sources:imageSources(answer)};
      }
      const form = new FormData();
      form.set('model',api.model);
      form.set('prompt',prompt);
      form.set('size',api.size);
      for (const ref of refs) form.append('image[]',new Blob([ref.bytes],{type:ref.mime}),ref.filename);
      const answer = await json(fetch,api.base + '/images/edits',key,form,180_000);
      return {sources:imageSources(answer)};
    },
    async poll(job,key) {
      if (job.kind === 'image') return seedancePoll(fetch,job,key);
      if (job.api.flavor === 'seedance') return seedanceSongPoll(fetch,job,key);
      const answer = await json(fetch,job.api.base + '/music/tasks/' + encodeURIComponent(job.remoteId),key);
      const data = answer?.data ?? answer;
      const status = String(data?.status ?? '').toLowerCase();
      if (['failed','failure','canceled','cancelled'].includes(status)) return {failed:true};
      if (['completed','success','succeeded'].includes(status)) {
        const music = Array.isArray(data?.result?.music) ? data.result.music : [];
        const sources = music.filter(track => typeof track?.audio_url === 'string').slice(0,8)
          .map(track => ({url:track.audio_url}));
        if (sources.length) return {sources};
      }
      const progress = Number(String(data?.progress ?? '').replace('%',''));
      return {progress:Number.isFinite(progress) ? Math.max(0,Math.min(progress,99)) : 0};
    },
    async download(source,api,key) {
      if (source.base64) {
        if (source.base64.length > Math.ceil(maxResult / 3)*4) throw stateError('file_too_large','作品超过大小限制');
        return Buffer.from(source.base64,'base64');
      }
      let url;
      try { url = new URL(source.url); } catch { throw stateError('invalid_url','作品下载地址无效'); }
      const own = url.origin === new URL(api.base).origin;
      if (url.username || url.password || (!own && (url.protocol !== 'https:' || isIP(url.hostname.replace(/^\[|\]$/gu,'')) ||
          !url.hostname.includes('.') || /(?:\.local|\.localhost|\.internal)$/iu.test(url.hostname))))
        throw stateError('invalid_url','作品下载地址未获授权');
      const response = await connectFetch(fetch,url,{redirect:'error',headers:own ? headers(key) : {},signal:AbortSignal.timeout(120_000)});
      return bytesFrom(response,maxResult);
    },
    async send(service,conversation,file,name) {
      const [kind,id] = conversation.split(':');
      const answer = await json(fetch,service.base + '/upload_' + kind + '_file',service.key,
        { [kind === 'group' ? 'group_id' : 'user_id']:Number(id),file,name });
      if (answer?.status !== 'ok' || (answer.retcode !== undefined && answer.retcode !== 0))
        throw stateError('delivery_failed','OneBot 拒绝了文件上传',502);
      return {fileId:answer.data?.file_id ?? null};
    },
  };
}

function imageSources(answer) {
  const item = answer?.data?.[0];
  if (typeof item?.b64_json === 'string' && item.b64_json) return [{base64:item.b64_json}];
  if (typeof item?.url === 'string' && item.url) return [{url:item.url}];
  throw stateError('invalid_response','生图服务未返回作品');
}
