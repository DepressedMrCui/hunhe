import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { creativeProviders, maxReference, mediaType, seedanceTimeoutMs, serviceURL, songTimeoutMs,
  sunoDefaultVersion, sunoVersions } from './creation-media.js';
import { object, openState, operationKey, signature, stateError, textValue } from './state.js';
import { jsonSafe } from '../core/json-safe.js';

// 参考图分类：base（固定人物基底三视图）放在最前，确保生图参考顺序固定为：
//   图 1 人物基底 → 图 2 衣柜服装 → 图 3/4 客串人物/场景。
// 历史分类 self/friends/props/work 不再可新建、不再出现在分类下拉里；旧数据照常读取、
// 显示、统计，不迁移也不丢弃（props 显示为「道具（旧）」，只在「全部」里可见）。
export const referenceKinds = {base:'人物基底',cast:'人物',wardrobe:'我的衣柜',scene:'场景'};
export const legacyKinds = {self:'人物三视图（旧）',friends:'闺蜜四人（旧）',props:'道具（旧）',work:'往期作品（旧）'};
export const kindLabels = {...referenceKinds,...legacyKinds};
// 筛选口径：人物基底独立不入衣柜随机池；人物含旧「闺蜜四人」，我的衣柜含旧「人物三视图」；props/work 只在「全部」可见。
export const referenceGroups = {base:['base'],cast:['cast','friends'],wardrobe:['wardrobe','self'],scene:['scene']};
// 旧分类的日程关联并入新口径（self→wardrobe、friends→cast），避免同一素材被算两次；
// props/work 没有对应新分类，保持原键继续解析，旧数据不丢。
export function canonicalLinks(links) {
  if (!object(links)) return {};
  const out = {};
  for (const key of Object.keys(referenceKinds)) if (Object.hasOwn(links,key)) out[key] = links[key];
  for (const [key,value] of Object.entries(links)) {
    if (Object.hasOwn(referenceKinds,key)) continue;
    const group = Object.keys(referenceGroups).find(name => referenceGroups[name].includes(key));
    const target = group ?? key;
    if (!Object.hasOwn(out,target)) out[target] = value;
  }
  return out;
}

// ── 参考图自动挑选（含固定人物基底三视图）──────────────────────────────────
// companion_create 的 submit 不带 refs 时（autoRefs 默认 true），按顺序挑：
//   1 张固定人物基底（kind=base，如已配置，常驻第 1 位，锁定五官/发型/头饰/身材）
//   + 1 张衣柜服装（优先匹配当前时段：居家服 / 外出服 / 礼服，判断不出用居家服）
//   + 日程 companion 命中人物素材时 1 张 cast
//   + 日程 activity/detail 命中场景词时 1 张 scene（没有素材就跳过）
// 上限 4 张；SUNO 不取参考图。显式 refs 默认也会自动把固定人物基底补到第 1 位（useBase:false 可关闭）。
const autoRefLimit = 4;
const wardrobeRules = Object.freeze([
  {key:'cos',hint:/cos服|cosplay|\bcos\b|角色扮演|芙宁娜|夜兰/iu,
    want:/cos服|cosplay|\bcos\b|角色扮演|芙宁娜|夜兰/iu},
  {key:'dress',hint:/活动|礼服|晚宴|典礼|红毯|舞台|出席|走秀|聚会|棚拍/u,
    want:/礼服|晚装|礼裙|长裙|宴会|正装|西装/u},
  {key:'out',hint:/出门|外出|外景|街上|街拍|街|通勤|商场|咖啡馆|公司|上班|路上|采购/u,
    want:/外出|出门|外景|街|通勤|外套|大衣|风衣|牛仔|运动|休闲|户外|室外/u},
  {key:'home',hint:/睡衣|居家|家居|在家|被窝|床上|睡觉|睡|宅|窝|沙发|房间|休息/u,
    want:/居家|睡衣|睡裙|家居|宅|棉|柔软/u},
]);
const sceneRules = Object.freeze([
  {hint:/直播间|直播/u,want:/直播间|直播/u},
  {hint:/棚拍|摄影棚|棚内/u,want:/棚拍|摄影棚|棚内/u},
  {hint:/咖啡馆|咖啡厅|咖啡/u,want:/咖啡馆|咖啡厅|咖啡/u},
  {hint:/商场|购物|橱窗/u,want:/商场|购物|橱窗/u},
  {hint:/街|外景|街拍/u,want:/街|外景|街拍|户外|室外/u},
]);
const normalizeName = value => String(value ?? '').toLowerCase().replace(/\s+/gu,'');
// 手动创作也强制落到同一套平铺格式；只补缺失项，不覆盖主人自己写的风格/镜头。
// 当 refs 包含固定人物基底（kind=base）与衣柜/换装参考时，自动注入清晰的图序角色分工，
// 防止旧基础服残留或服装参考图里的原模特人脸串味。
function withImageFormat(prompt, refs) {
  let text = String(prompt ?? '').trim();
  const list = Array.isArray(refs) ? refs.filter(Boolean) : [];
  const names = list.map(row => String(row?.name ?? '').trim()).filter(Boolean);
  const baseIdx = list.findIndex(row => row?.kind === 'base');
  const outfitIdx = list.findIndex(row => referenceGroups.wardrobe.includes(row?.kind));
  const castIdx = list.findIndex(row => referenceGroups.cast.includes(row?.kind));
  const sceneIdx = list.findIndex(row => referenceGroups.scene.includes(row?.kind));
  const additions = [];
  if (!/新海诚|2D\s*动画|动画风格/iu.test(text)) additions.push('新海诚2D动画');
  if (!/近景|中近景|中景|远景|全景|自拍|特写/iu.test(text)) additions.push('近景');
  if (baseIdx >= 0) {
    if (!/人物基底|主要人物/iu.test(text)) {
      additions.push(`人物基底（图${baseIdx + 1}）：${list[baseIdx].name}（保留图${baseIdx + 1}人物的脸型、五官、发型发色、体态与标志性特征，不复刻三视图排版）`);
    }
    if (outfitIdx >= 0 && !/服装参考/iu.test(text)) {
      additions.push(`服装参考（图${outfitIdx + 1}）：${list[outfitIdx].name}（仅提取图${outfitIdx + 1}的服装款式、版型、花纹、材质、配色与配套饰品穿在图${baseIdx + 1}人物身上；若图${outfitIdx + 1}含其他模特或素体人台，彻底忽略图${outfitIdx + 1}的人脸、发型与体型）`);
    }
    if (castIdx >= 0 && !/客串人物/iu.test(text)) {
      additions.push(`客串人物（图${castIdx + 1}）：${list[castIdx].name}`);
    }
    if (sceneIdx >= 0 && !/场景参考/iu.test(text)) {
      additions.push(`场景参考（图${sceneIdx + 1}）：${list[sceneIdx].name}`);
    }
  } else if (!/主要人物/iu.test(text) && names[0]) {
    additions.push('主要人物：' + names[0]);
  }
  list.forEach((row,i)=>{
    if(row.kind==='temporary')additions.push('图'+(i+1)+'是本次来图，仅参考指定的服饰、姿态、物件或环境，不替换主角身份，不照抄图中文字');
  });
  return [additions.join('，'), text].filter(Boolean).join('，');
}
// 手动/自动生成的 prompt 都补一层参考图名称；模型和生图服务都能按 name 定位人物。
// 已经在 prompt 里出现过的 name 不重复追加。
function withReferenceNames(prompt, refs) {
  const names = (Array.isArray(refs) ? refs : [])
    .map(row => String(row?.name ?? '').trim()).filter(Boolean);
  if (!names.length) return prompt;
  const lower = String(prompt ?? '').toLowerCase();
  const missing = names.filter(name => !lower.includes(name.toLowerCase()));
  if (!missing.length) return prompt;
  return String(prompt ?? '').trimEnd() + '\n参考图名称：' + missing.join('、');
}
function scheduleText(day = {}) {
  const current = day?.current ?? {};
  const daily = day?.day ?? {};
  return [current.activity,current.detail,daily.activity,daily.detail,
    daily.dayType?.name,day?.dayType?.name]
    .filter(value => typeof value === 'string' && value.trim()).join(' ');
}
function assetText(row) {
  return [row?.name,row?.filename,Array.isArray(row?.tags) ? row.tags.join(' ') : '',row?.note]
    .filter(value => typeof value === 'string' && value).join(' ');
}
const scheduleTerms = text => [...new Set(String(text ?? '').split(/[^\p{L}\p{N}]+/u)
  .map(word => word.trim()).filter(word => [...word].length >= 2))];
const assetTokens = row => {
  const raw = [
    ...(Array.isArray(row?.tags) ? row.tags : []),
    ...String(row?.name ?? '').split(/[-—_·、,，\s/]+/u),
  ];
  const out = new Set();
  for (const item of raw) {
    const norm = normalizeName(item);
    if (norm.length >= 2 && norm !== '自己' && norm !== '主人送的衣服') out.add(norm);
  }
  return [...out];
};
const scoreAgainst = (row,text) => {
  const hay = normalizeName(assetText(row));
  const needleText = normalizeName(text);
  let score = scheduleTerms(text).reduce((sum,word) => sum + (hay.includes(normalizeName(word)) ? 2 : 0),0);
  if (needleText) {
    for (const token of assetTokens(row)) {
      if (needleText.includes(token)) score += 6;
    }
  }
  return score;
};
const pickVaried = (ranked,seed = '') => {
  if (!ranked.length) return null;
  const best = ranked[0].score;
  const top = ranked.filter(item => item.score >= best - 1).slice(0,4);
  let hash = 2166136261;
  for (const char of String(seed) + ':' + Math.random().toString(36) + ':' + String(top.map(item => item.row.id).join(',')))
    hash = Math.imul(hash ^ char.codePointAt(0), 16777619) >>> 0;
  return top[hash % top.length].row;
};
function pickBase(assets, pinnedId = '') {
  const rows = assets.filter(row => row.kind === 'base' && !row.archived && row.filename);
  if (!rows.length) return null;
  if (pinnedId) {
    const pinned = rows.find(row => row.id === pinnedId);
    if (pinned) return pinned;
  }
  return [...rows].sort((a, b) => Number(b.updatedAt ?? b.createdAt ?? 0) - Number(a.updatedAt ?? a.createdAt ?? 0))[0];
}
function pickWardrobe(assets,text,seed = '',strict = false) {
  const rows = assets.filter(row => referenceGroups.wardrobe.includes(row.kind));
  if (!rows.length) return null;
  const matchedRule = wardrobeRules.find(item => item.hint.test(text));
  const rule = strict ? matchedRule : (matchedRule ?? wardrobeRules[wardrobeRules.length - 1]);
  const ranked = rows.map(row => ({row,
    score:(rule && rule.want.test(assetText(row)) ? 4 : 0) + scoreAgainst(row,text)}))
    .sort((a,b) => b.score - a.score);
  if (strict && (!ranked.length || ranked[0].score <= 0)) return null;
  return pickVaried(ranked,seed);
}
// companion 可以是单个人名，也允许「GPT、Gemini」这种多人串；模糊命中后随机取一个。
function pickCast(assets,day,seed = '') {
  const rows = assets.filter(row => referenceGroups.cast.includes(row.kind));
  if (!rows.length) return null;
  const companion = day?.day?.companion;
  if (typeof companion !== 'string' || !companion.trim()) return null;
  for (const token of companion.split(/[、,，;；/\\|&+＋和与\s]+/u)) {
    const needle = normalizeName(token);
    if (!needle) continue;
    const found = rows.filter(row => {
      const name = normalizeName(row.name);
      const file = normalizeName(row.filename);
      return !!name && (name.includes(needle) || needle.includes(name) || file.includes(needle));
    });
    if (found.length) {
      const ranked = found.map(row => ({row,score:normalizeName(row.name) === needle ? 6 : 3 + scoreAgainst(row,companion)}))
        .sort((a,b) => b.score - a.score);
      return pickVaried(ranked,seed);
    }
  }
  return null;
}
function pickScene(assets,text,seed = '') {
  const rows = assets.filter(row => referenceGroups.scene.includes(row.kind));
  if (!rows.length) return null;
  const rule = sceneRules.find(item => item.hint.test(text));
  if (!rule) return null;
  const ranked = rows.map(row => ({row,
    score:(rule.want.test(assetText(row)) ? 4 : 0) + scoreAgainst(row,text)}))
    .sort((a,b) => b.score - a.score);
  return pickVaried(ranked,seed);
}
const titles = {image:'生图',song:'SUNO 唱歌'};
const min = 60_000;
const slots = ['00:00','23:59'];
// 生图 / 唱歌 provider 类型：openai 保持旧行为；seedance 走 api.seedance.nz。
// 旧设置没有 flavor 时按 openai 读。
export const imageFlavors = ['openai','seedance','nanobanana'];
export const songFlavors = ['openai','seedance'];
export const seedanceResolutions = ['1k','2k'];
export const seedanceRatios = ['1:1','2:3','3:2','3:4','4:3','9:16','16:9'];
const imageDefaults = {flavor:'openai',base:'',key:'',model:'',size:'1024x1024',
  resolution:'1k',ratio:'1:1',maxCost:''};
// 唱歌默认值：flavor=openai 时沿用旧的三件套（base/model/voice=私人音色）；
// flavor=seedance 时只用 base/model（不用私有模型），version/maxCost 可选。
const songDefaults = {flavor:'openai',base:'',key:'',model:'suno',voice:'',
  version:sunoDefaultVersion,maxCost:''};
const initial = {
  revision:0,
  image:{...imageDefaults},
  song:{...songDefaults},
  delivery:{base:'',key:''},
  auto:{enabled:false,imageLimit:1,songLimit:1,cooldown:60,minEnergy:45,minMood:0,from:slots[0],until:slots[1],activity:'',allowNight:false},
};
const taskCodes = ['queued','submitting','remote','downloading'];
const isTask = kind => Object.hasOwn(titles,kind);
const safeId = value => typeof value === 'string' && /^[a-f0-9]{32}$/u.test(value);
const id = () => randomUUID().replaceAll('-','');
const value = (v,max,name) => textValue(v,max,name,true);
const assetTags = tags => {
  if (tags === undefined) return [];
  if (!Array.isArray(tags) || tags.length > 8) throw stateError('invalid_input','标签最多 8 个');
  return tags.map(tag => textValue(tag,20,'标签'));
};
const assetNote = note => {
  if (note === undefined || note === null) return '';
  if (typeof note !== 'string' || note.length > 200) throw stateError('invalid_input','备注不能超过 200 字');
  return note.trim();
};
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;
const short = (s,n) => [...s].slice(0,n).join('');

async function atomic(path,bytes) {
  const tmp = path + '.' + id() + '.tmp';
  try { await writeFile(tmp,bytes,{flag:'wx'}); await rename(tmp,path); }
  finally { await unlink(tmp).catch(error => {if (error.code !== 'ENOENT') throw error;}); }
}

function providerReady(settings,kind) {
  const p = settings[kind];
  if (kind === 'image' && (p.flavor ?? 'openai') === 'nanobanana') return true;
  // 唱歌 seedance 分支不引私有音色：就绪只看 base + model；openai 分支仍要私人音色 ID。
  if (kind === 'song' && (p.flavor ?? 'openai') === 'seedance') return !!(p.base && p.model);
  return !!(p.base && p.model && (kind !== 'song' || p.voice));
}
// 面板与启动日志共用的就绪快照。reason 固定用 missing-key 这个对外词
// （沿用验收日志格式 image=ready|missing-key），detail 才说明到底缺哪个字段。
// seedance 与 openai 就绪判断一致：base + model；size 只对 openai 有意义。
function health(settings) {
  const one = kind => {
    const p = settings[kind];
    const flavor = p.flavor ?? 'openai';
    const missing = kind === 'image' && flavor === 'nanobanana' ? ''
      : !p.base ? 'missing-base' : !p.model ? 'missing-model'
      : kind === 'song' && flavor === 'openai' && !p.voice ? 'missing-voice' : '';
    return {ready:!missing,flavor:kind === 'image' || kind === 'song' ? flavor : undefined,
      model:kind === 'image' && flavor === 'nanobanana' ? (p.model || 'nano-banana-2k') : p.model,
      voice:kind === 'song' ? p.voice : undefined,
      size:kind === 'image' ? p.size : undefined,
      resolution:kind === 'image' ? p.resolution : undefined,
      ratio:kind === 'image' ? p.ratio : undefined,
      version:kind === 'song' ? p.version : undefined,
      maxCost:kind === 'image' || kind === 'song' ? p.maxCost : undefined,
      base:kind === 'image' && flavor === 'nanobanana' ? true : !!p.base,
      hasKey:kind === 'image' && flavor === 'nanobanana' ? true : !!p.key,
      reason:missing ? 'missing-key' : '',detail:missing};
  };
  return {image:one('image'),song:one('song'),
    delivery:{ready:!!settings.delivery.base,hasKey:!!settings.delivery.key}};
}
function statusLine(settings) {
  const state = health(settings);
  return '[creation] image=' + (state.image.ready ? 'ready' : 'missing-key') +
    ' model=' + (settings.image.model || '-') +
    ' song=' + (state.song.ready ? 'ready' : 'missing-key');
}
function publicSettings(settings) {
  return {...settings,...Object.fromEntries(['image','song','delivery'].map(key => {
    const {key:secret,...rest} = settings[key];
    return [key,{...rest,hasKey:!!secret}];
  }))};
}
function range(v,low,high) {
  if (!Number.isSafeInteger(v) || v < low || v > high) throw stateError('invalid_setting','数值超出范围（自主创作设置已停用，由魂核探针接管）');
  return v;
}
function validated(settings,input) {
  if (!object(input) || !['image','song','delivery','auto'].every(name => object(input[name])))
    throw stateError('invalid_setting','创作设置不完整');
  const next = {revision:settings.revision+1};
  // 生图 provider：flavor 决定字段口径。旧面板不带 flavor 时沿用已保存值
  //（旧库读出来默认 openai），因此 OpenAI 兼容分支完全保持原行为。
  {
    const cfg = input.image;
    const previous = settings.image;
    const flavor = cfg.flavor === undefined ? (previous.flavor ?? 'openai') : cfg.flavor;
    if (!imageFlavors.includes(flavor))
      throw stateError('invalid_setting','请选择 OpenAI 兼容、Seedance 或 Nano Banana（Antigravity 内置）生图服务');
    const base = value(cfg.base ?? '',500,'服务地址');
    const endpoint = flavor === 'nanobanana' ? (base || 'antigravity://nanobanana') : (base ? serviceURL(base) : '');
    const mayReuse = flavor !== 'nanobanana' && endpoint && previous.base && new URL(endpoint).origin === new URL(previous.base).origin;
    const key = flavor === 'nanobanana' || cfg.clearKey === true ? ''
      : value(cfg.key ?? '',2000,'密钥') || (mayReuse ? previous.key : '');
    const model = value(cfg.model ?? '',160,'模型') || (flavor === 'nanobanana' ? 'nano-banana-2k' : '');
    const resolution = value(cfg.resolution ?? previous.resolution ?? (flavor === 'nanobanana' ? '2k' : '1k'),160,'分辨率');
    const ratio = value(cfg.ratio ?? previous.ratio ?? '1:1',160,'比例');
    const maxCost = flavor === 'nanobanana' ? '' : value(cfg.maxCost ?? '',160,'最大费用');
    // seedance / nanobanana 不需要 size；保留旧值，切回 openai 时还能直接用。
    const size = flavor === 'seedance' || flavor === 'nanobanana'
      ? typeof cfg.size === 'string' && cfg.size.trim() ? value(cfg.size,160,'图片尺寸')
        : previous.size || '1024x1024'
      : value(cfg.size,160,'图片尺寸');
    if (flavor === 'seedance' || flavor === 'nanobanana') {
      if (!seedanceResolutions.includes(resolution))
        throw stateError('invalid_setting','分辨率应为 1k 或 2k');
      if (!seedanceRatios.includes(ratio))
        throw stateError('invalid_setting','比例应为 ' + seedanceRatios.join(' / '));
      if (maxCost && (!/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/u.test(maxCost) || !(Number(maxCost) > 0)))
        throw stateError('invalid_setting','最大费用应为大于 0 的数字（元）');
    } else if (!/^(auto|\d{2,4}x\d{2,4})$/u.test(size)) {
      throw stateError('invalid_setting','图片尺寸应为 auto 或 宽x高');
    }
    next.image = {flavor,base:endpoint,key,model,size,resolution,ratio,maxCost};
  }
  // 唱歌 provider：flavor 决定字段口径。openai 还是旧的三件套 + 私人音色；
  // seedance 只用 base/model（可选 version/maxCost），voice 留空也不报错。
  {
    const cfg = input.song;
    const previous = settings.song ?? songDefaults;
    const flavor = cfg.flavor === undefined ? (previous.flavor ?? 'openai') : cfg.flavor;
    if (!songFlavors.includes(flavor))
      throw stateError('invalid_setting','请选择 OpenAI 兼容或 Seedance SUNO 服务');
    const base = value(cfg.base,500,'服务地址');
    const endpoint = base ? serviceURL(base) : '';
    const mayReuse = endpoint && previous.base && new URL(endpoint).origin === new URL(previous.base).origin;
    const key = cfg.clearKey === true ? ''
      : value(cfg.key ?? '',2000,'密钥') || (mayReuse ? previous.key : '');
    const model = value(cfg.model,160,'模型');
    const voice = value(cfg.voice ?? previous.voice ?? '',160,'私人音色模型 ID');
    const version = value(cfg.version ?? previous.version ?? sunoDefaultVersion,40,'SUNO 版本');
    const maxCost = value(cfg.maxCost ?? '',160,'最大费用');
    if (flavor === 'seedance') {
      if (!sunoVersions.includes(version))
        throw stateError('invalid_setting','SUNO 版本应为 ' + sunoVersions.join(' / '));
      if (maxCost && (!/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/u.test(maxCost) || !(Number(maxCost) > 0)))
        throw stateError('invalid_setting','最大费用应为大于 0 的数字（元）');
    }
    next.song = {flavor,base:endpoint,key,model,voice,version,maxCost};
  }
  for (const [name,fields] of Object.entries({delivery:[]})) {
    const cfg = input[name];
    const base = value(cfg.base,500,'服务地址');
    const endpoint = base ? serviceURL(base,{loopbackOnly:name === 'delivery'}) : '';
    const previous = settings[name];
    const mayReuse = endpoint && previous.base && new URL(endpoint).origin === new URL(previous.base).origin;
    next[name] = {base:endpoint,
      key:cfg.clearKey === true ? '' : value(cfg.key ?? '',2000,'密钥') || (mayReuse ? previous.key : '')};
    for (const field of fields) next[name][field] = value(cfg[field],160,field);
  }
  // auto 组已停用：自主创作由魂核探针的 create.image / sing.* 接管，这里保留字段
  // 只是为了兼容旧设置文件与旧面板，enabled 永远写回 false，不再有任何触发路径。
  const a = input.auto;
  if (!clock.test(a.from) || !clock.test(a.until) || a.from > a.until ||
      typeof a.enabled !== 'boolean' || typeof a.allowNight !== 'boolean')
    throw stateError('invalid_setting','请核对已停用的自主创作时段（保留兼容字段）');
  next.auto = {enabled:false,allowNight:false,from:a.from,until:a.until,
    imageLimit:range(a.imageLimit,0,20),songLimit:range(a.songLimit,0,20),
    cooldown:range(a.cooldown,0,1440),minEnergy:range(a.minEnergy,0,100),
    minMood:range(a.minMood,0,100),activity:value(a.activity,100,'活动匹配词')};
  return next;
}

export function openCreation(config,{life,transport:injectedTransport,log,report = () => {},now = Date.now,nativeSend:injectedNativeSend} = {}) {
  const nativeSend = typeof injectedNativeSend === 'function' ? injectedNativeSend : null;
  const note = typeof log === 'function' ? log : message => console.info(message);
  const transport = injectedTransport ?? creativeProviders(globalThis.fetch,{log:note});
  const defaultRoot = join(process.env.DSH_HOME ?? join(homedir(),'.dsh'),'companion-gate-test','creation');
  const root = config.creationDir ?? defaultRoot;
  if (!isAbsolute(root)) throw stateError('invalid_setting','创作目录须为本机绝对路径');
  const dir = join(root,operationKey(config.roleId,config.conversationKey).slice(0,24));
  const works = join(dir,'works');
  const refsDir = join(dir,'references');
  const store = openState({...config,conversationKey:'creative/' + config.conversationKey});
  const settings = data => {
    const stored = data.get('settings','main') ?? initial;
    // 旧库没有 flavor/resolution/ratio/maxCost：读的时候补默认值，写回时保留。
    // 旧的自主创作开关一律按 false 读：即使旧库里有 enabled:true 也不会再生效，
    // 面板/接口读到的也是停用后的状态。
    const normalized = {...stored,image:{...imageDefaults,...stored.image},
      song:{...songDefaults,...stored.song}};
    return normalized?.auto?.enabled
      ? {...normalized,auto:{...normalized.auto,enabled:false}} : normalized;
  };
  const readSettings = () => store.read(settings);
  const active = new Set();
  let stopped = false, ownerBridge;

  function resolveReferences(day,data) {
    const links = canonicalLinks(data.get('links',day.date) ?? {});
    // 日程里也可能还写着旧键（self/friends），同样并入新口径后再解析。
    const scheduled = canonicalLinks({...day.day?.creativeRefs,...day.current?.creativeRefs});
    const assets = data.rows('asset').filter(row => !row.archived);
    return Object.entries(kindLabels).flatMap(([kind,label]) => {
      const selected = Object.hasOwn(links,kind) ? links[kind] : scheduled[kind];
      // 新口径的兼容集合：人物收旧闺蜜四人，衣柜收旧人物三视图。
      const compatible = referenceGroups[kind] ?? [kind];
      const byCompanion = selected === undefined && kind === 'cast' && typeof day.day?.companion === 'string'
        ? assets.filter(row => compatible.includes(row.kind) && row.name === day.day.companion) : [];
      const found = selected ? assets.find(row => row.id === selected && compatible.includes(row.kind)) :
        byCompanion.length === 1 ? byCompanion[0] : null;
      return found ? [{...found,label}] : [];
    });
  }
  const pinnedBaseId = data => String(data.get('meta','base')?.id ?? '');
  const activeBase = data => pickBase(data.rows('asset').filter(row => !row.archived), pinnedBaseId(data));

  // 自动挑选：固定人物基底（kind=base）优先放第 1 位；日程当天显式关联过素材时尊重它；
  // 否则按 scheduleText() 的当前活动/细节挑 1 张基底 + 1 张衣柜 + 相关人物 + 相关场景（≤4）。
  function autoReferences(day,data,requestHint = '') {
    const assets = data.rows('asset').filter(row => !row.archived);
    const text = scheduleText(day);
    const seed = String(day?.date ?? '') + ':' + String(day?.current?.start ?? '') + ':auto';
    const links = canonicalLinks(data.get('links',day?.date) ?? {});
    const scheduled = canonicalLinks({...day?.day?.creativeRefs,...day?.current?.creativeRefs});
    const baseRow = pickBase(assets, pinnedBaseId(data));
    const requestedWardrobe = requestHint ? pickWardrobe(assets,requestHint,seed + ':req',true) : null;
    if (Object.keys(links).length || Object.keys(scheduled).length) {
      // 当天显式关联优先；缺失的类别按自动规则补齐，但显式写成 null 的类别
      // （主人明确表示这类不要）不会被补回来。始终保证基底在最前（除非显式置空）+ 1 张衣柜，≤4 张。
      const picked = resolveReferences(day,data).slice(0,autoRefLimit);
      const pinned = key => Object.hasOwn(links,key) || Object.hasOwn(scheduled,key);
      const has = kind => picked.some(row => (referenceGroups[kind] ?? [kind]).includes(row.kind));
      if (!pinned('base') && !has('base') && baseRow) {
        picked.unshift({...baseRow,label:kindLabels[baseRow.kind] ?? '人物基底'});
      }
      if (requestedWardrobe) {
        const idx = picked.findIndex(row => referenceGroups.wardrobe.includes(row.kind));
        const item = {...requestedWardrobe,label:kindLabels[requestedWardrobe.kind] ?? '我的衣柜'};
        if (idx >= 0) picked.splice(idx, 1, item);
        else picked.splice(has('base') ? 1 : 0, 0, item);
      } else if (!pinned('wardrobe') && !has('wardrobe')) {
        const wardrobe = pickWardrobe(assets,text,seed);
        if (wardrobe) {
          const insertAt = has('base') ? 1 : 0;
          picked.splice(insertAt, 0, {...wardrobe,label:kindLabels[wardrobe.kind] ?? '我的衣柜'});
        }
      }
      if (!pinned('cast') && !has('cast')) {
        const cast = pickCast(assets,day,seed);
        if (cast) picked.push({...cast,label:kindLabels[cast.kind] ?? '人物'});
      }
      if (!pinned('scene') && !has('scene')) {
        const scene = pickScene(assets,text,seed);
        if (scene) picked.push({...scene,label:kindLabels[scene.kind] ?? '场景'});
      }
      return picked.slice(0,autoRefLimit);
    }
    const picked = [];
    const add = row => {
      if (!row || picked.length >= autoRefLimit || picked.some(item => item.id === row.id)) return;
      picked.push({...row,label:kindLabels[row.kind] ?? referenceKinds[row.kind] ?? row.kind});
    };
    add(baseRow);
    add(requestedWardrobe ?? pickWardrobe(assets,text,seed));
    add(pickCast(assets,day,seed));
    add(pickScene(assets,text,seed));
    return picked;
  }
  function pickKind(day,data,kind) {
    const assets = data.rows('asset').filter(row => !row.archived);
    const text = scheduleText(day);
    const seed = String(day?.date ?? '') + ':' + String(day?.current?.start ?? '') + ':' + kind;
    if (kind === 'base') return pickBase(assets, pinnedBaseId(data));
    if (kind === 'wardrobe') return pickWardrobe(assets,text,seed);
    if (kind === 'cast') return pickCast(assets,day,seed) ??
      assets.find(row => referenceGroups.cast.includes(row.kind)) ?? null;
    if (kind === 'scene') return pickScene(assets,text,seed) ??
      assets.find(row => referenceGroups.scene.includes(row.kind)) ?? null;
    const compatible = referenceGroups[kind] ?? [kind];
    return assets.find(row => compatible.includes(row.kind)) ?? null;
  }
  // 显式 refs：素材 id 或 cast/wardrobe/scene 分类名（也接受旧分类名/中文标签）。
  // 找不到就抛错，不静默丢：主人明确点名了参考图，缺了必须让她知道。
  function chosenReferences(data,ids,day) {
    if (!Array.isArray(ids)) throw stateError('invalid_reference','refs 应为素材 ID 或分类名数组');
    const assets = data.rows('asset').filter(row => !row.archived);
    const picked = [], seen = new Set();
    for (const raw of ids) {
      if (typeof raw !== 'string' || !raw.trim())
        throw stateError('invalid_reference','refs 里只能是素材 ID、参考图名称或分类名');
      const token = raw.trim();
      let row;
      if (safeId(token)) {
        row = data.get('asset',token);
        if (!row) throw stateError('invalid_reference','参考素材不存在：' + token);
        if (row.archived) throw stateError('invalid_reference','参考素材已归档：' + token);
        if (!row.filename) throw stateError('invalid_reference','参考素材没有可用文件：' + token);
      } else {
        // 参考图名称直接匹配（用户按“自己-家居服-在家时候穿”命名）。
        const normalized = normalizeName(token);
        const named = assets.filter(row => normalizeName(row.name) === normalized ||
          normalizeName(row.filename) === normalized);
        if (named.length === 1) row = named[0];
        else if (named.length > 1) throw stateError('invalid_reference','参考图名称重复，请用 ID：' + token);
        if (!row) {
          const kind = Object.hasOwn(referenceGroups,token) || Object.hasOwn(kindLabels,token)
            ? token : Object.keys(kindLabels).find(key => kindLabels[key] === token);
          if (!kind) throw stateError('invalid_reference','参考素材分类无效：' + token);
          row = pickKind(day,data,kind);
          if (!row) throw stateError('invalid_reference','「' + (kindLabels[kind] ?? kind) + '」没有可用素材');
        }
      }
      if (!row.filename) throw stateError('invalid_reference','参考素材没有可用文件：' + token);
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      picked.push({...row,label:kindLabels[row.kind] ?? kindLabels[token] ?? '参考图'});
    }
    return picked;
  }
  // 「给主人画一张」：provider 就绪就会出现，配额由探针侧 imagePerDay 给（默认 1），
  // 失败任务不占额度（下一次还能重试）。不再读取已停用的 auto 设置。
  function manualImageCandidate(data,day,imagePerDay = 1) {
    const cfg = settings(data);
    if (!providerReady(cfg,'image')) return null;
    const limit = Math.max(0,Math.trunc(Number.isFinite(imagePerDay) ? imagePerDay : 1));
    if (!limit) return null;
    const used = data.rows('job').filter(job => job.kind === 'image' && job.date === day.date &&
      job.origin === 'probe' && job.status !== 'failed').length;
    const remaining = Math.max(0,limit-used);
    if (!remaining) return null;
    return {id:'create.image',kind:'image',audience:'owner',label:'给主人画一张',limit,remaining,
      reset:'次日 00:00',delta:[0,0],reason:'',origin:'creation'};
  }
  const automaticId = (kind,sourceId) => operationKey('creation',sourceId,kind).slice(0,32);
  function publicJob(job) {
    if (!job) return null;
    const {id,kind,title,status,createdAt,date,origin,progress,refs,files,error,deliveries,assetId,
      estimate,usage,cost,duration,tracks,deliver} = job;
    const sending = Object.fromEntries(Object.entries(deliveries ?? {}).map(([index,row]) =>
      [index,row.status === 'sending' && now() - row.at >= 2*min ? {...row,status:'unknown'} : row]));
    // publicJob 是 submit/status/list 共用的对外投影，也是 companion_create 的返回值来源。
    // refs 对外给 {id,kind,name}：她能直接看到这次用了哪几张参考图（label 只留在内部）。
    // delivery 是第 1 个文件的发送状态；发送失败时 error 写明原因，成品 job.files 不受影响。
    // 这里的 error/progress/assetId/... 对未完成的任务就是 undefined，DSH 的无损 JSON
    // 校验会因此拒绝整个工具结果（invalid output: value is not lossless JSON）；
    // 所以对外投影统一过 jsonSafe()，内部 job 对象不动。
    return jsonSafe({id,kind,title,status,createdAt,date,origin,progress,error,assetId,estimate,usage,cost,
      duration,tracks,deliver:deliver === true,refs:refs?.map(({id:refId,kind:refKind,name}) =>
        ({id:refId,kind:refKind,name})),files:files ?? [],deliveries:sending,
      delivery:sending[1] ?? null});
  }
  function save(job) { store.write(data => data.put('job',job.id,job)); }
  function finish(job,status,error) {
    const {input,remoteId,lease,api,sources,...summary} = job;
    save({...summary,status,error,progress:status === 'done' ? 100 : job.progress});
    if(job.origin==='owner'&&error)ownerBridge?.notice('生图未完成 · '+error);
  }
  function jobById(data,jobId) {
    if (!safeId(jobId)) throw stateError('invalid_job','任务 ID 无效');
    const job = data.get('job',jobId);
    if (!job) throw stateError('not_found','当前会话找不到该作品',404);
    return job;
  }
  async function receive(job,sources,key,extra = {}) {
    const folder = join(works,job.id);
    await mkdir(folder,{recursive:true});
    const files = [];
    for (let index=0; index<sources.length; index++) {
      const bytes = await transport.download(sources[index],job.api,key);
      const {mime,ext} = mediaType(bytes,job.kind);
      const name = (index+1) + '.' + ext;
      await atomic(join(folder,name),bytes);
      files.push({index:index+1,name,mime,bytes:bytes.length});
    }
    const done = {...job,files,...extra};
    finish(done,'done');
    // 会话级授权（deliver:true）在任务真正完成、文件落盘后自动发送。
    // 发送失败只写 deliveries + 回执原因，不改 job.status、不清空 files。
    if (done.deliver === true) await autoSend(done.id,1);
  }
  async function pump() {
    if (stopped || active.size) return;
    let job;
    try {
      job = store.write(data => {
        const at = now();
        const jobs = data.rows('job').reverse();
        for (const row of jobs) {
          if (row.status === 'submitting' && row.lease <= at) {
            const {input,api,...summary} = row;
            data.put('job',row.id,{...summary,status:'unknown',error:'提交结果待核对'});
          }
        }
        const waiting = jobs.find(row => row.status === 'queued' ||
          ['remote','downloading'].includes(row.status) && (row.nextCheck ?? 0) <= at);
        if (!waiting) return null;
        const local = settings(data)[waiting.kind];
        if (waiting.api.base !== local.base) {
          const paused = {...waiting,nextCheck:at+min,error:'请恢复任务原服务地址以继续'};
          if (paused.status === 'queued') paused.status = 'waiting_settings';
          data.put('job',paused.id,paused);
          return null;
        }
        const claimed = waiting.status === 'queued' ? {...waiting,status:'submitting',lease:at+4*min}
          : {...waiting,nextCheck:at+4*min};
        data.put('job',claimed.id,claimed);
        return {row:claimed,isNew:waiting.status === 'queued',key:local.key};
      });
    } catch (error) { report('creation.queue',error); return; }
    if (!job) return;
    const {row,key,isNew} = job;
    active.add(row.id);
    try {
      if (isNew) {
        const refs = await Promise.all((row.refs ?? []).map(async ref => {
          if(ref.kind==='temporary'){
            const pic=ownerBridge?.cached(ref.cacheId);
            if(!pic)throw Error('图片缓存已过期');
            return {...ref,bytes:pic.bytes};
          }
          return {...ref,bytes:await readFile(join(refsDir,ref.filename))};
        })).catch(() => { throw stateError('reference_invalid','无法读取基底或参考图，请检查素材或重新发送图片'); });
        const answer = await transport.submit(row,key,refs);
        if (answer.remoteId) {
          const {input,lease,...pending} = row;
          save({...pending,remoteId:answer.remoteId,status:'remote',
            ...(answer.estimate ? {estimate:answer.estimate} : {}),
            nextCheck:now()+(row.kind === 'image' || row.api?.flavor === 'seedance' ? 4_000 : 12_000)});
        } else if (answer.sources.every(source => source.url)) {
          const {input,lease,...recoverable} = row;
          const ready = {...recoverable,sources:answer.sources,status:'downloading',nextCheck:now()+4*min};
          save(ready);
          try { await receive(ready,ready.sources,key); }
          catch { save({...ready,error:'作品下载待重试',nextCheck:now()+30_000}); }
        } else {
          // Image providers return the result in the submit response.
          await receive(row,answer.sources,key);
        }
      } else if (row.kind === 'image' && !row.remoteId) {
        await receive(row,row.sources,key);
      } else {
        const answer = await transport.poll(row,key);
        if (answer.failed) finish(row,'failed',answer.error ??
          (row.kind === 'image' ? '生图服务报告失败' : '服务报告歌曲生成失败'));
        else if (answer.sources) {
          const extra = {};
          if (answer.usage) {
            extra.usage = answer.usage;
            const amount = Number(answer.usage.amount);
            if (Number.isFinite(amount)) extra.cost = amount;
          }
          // 时长（秒）与全部音轨信息写进 job 元数据；文件字节数由 receive() 记进 files[]。
          if (Number.isFinite(Number(answer.duration))) extra.duration = Number(answer.duration);
          if (Array.isArray(answer.tracks)) extra.tracks = answer.tracks;
          await receive({...row,...extra},answer.sources,key);
        } else save({...row,status:'remote',progress:answer.progress,error:undefined,
          nextCheck:now()+(row.kind === 'image' ? 4_000 : row.api?.flavor === 'seedance' ? 5_000 : 15_000)});
      }
    } catch (error) {
      if (isNew) {
        const definitive = ['reference_invalid','estimate_limit'].includes(error.stateCode) ||
          error.stateCode === 'provider_http' && [400,401,403,404,413,422,429].includes(error.status);
        finish(row,definitive ? 'failed' : 'unknown',error.stateCode ? error.message : '服务响应中断，提交结果待核对');
      } else if (row.kind === 'image' && now() - Number(row.createdAt ?? 0) > seedanceTimeoutMs) {
        finish(row,'failed','生图超时（超过 5 分钟）');
      } else if (row.kind === 'song' && row.api?.flavor === 'seedance' &&
          now() - Number(row.createdAt ?? 0) > songTimeoutMs) {
        finish(row,'failed','SUNO 生成超时（超过 10 分钟）');
      } else save({...row,error:'暂未取得完整作品，稍后再查',nextCheck:now()+30_000});
    } finally { active.delete(row.id); }
  }
  function fileOf(jobId,index) {
    const job = store.read(data => jobById(data,jobId));
    const file = job.files?.find(row => row.index === index);
    if (job.status !== 'done' || !file) throw stateError('not_found','作品文件尚未保存',404);
    return {...file,path:join(works,job.id,file.name),downloadName:
      (job.title.replace(/[<>:"/\\|?*\r\n]/gu,'_').trim() || '作品') + '-' + job.id.slice(0,8) + '-' + file.name};
  }
  async function send(jobId,index = 1) {
    const job = store.read(data => jobById(data,jobId));
    if (!job) throw stateError('not_found','创作任务不存在',404);
    const targetKey = ownerBridge ? 'private:'+ownerBridge.owner() : job.deliverTo || config.conversationKey;
    if(ownerBridge&&job.deliverTo&&job.deliverTo!==targetKey)
      throw stateError('invalid_target','主人账号已变化，已阻止跨账号发送');
    if (!/^(?:private|group):\d{5,15}$/u.test(targetKey))
      throw stateError('invalid_target','请绑定有效 QQ 会话');
    const file = fileOf(jobId,index);
    const command = store.write(data => {
      const job = jobById(data,jobId);
      const prior = job.deliveries?.[index];
      if (prior && prior.status !== 'failed') return {prior};
      const cfg = settings(data).delivery;
      if (!ownerBridge && !cfg.base && !nativeSend) throw stateError('delivery_unconfigured','请先配置本机 QQ 文件服务');
      data.put('job',job.id,{...job,deliveries:{...job.deliveries,[index]:{status:'sending',at:now()}}});
      return {cfg, useNativeOnly: !cfg.base};
    });
    if (command.prior) return command.prior;
    let result;
    if(ownerBridge){
      // 独立版只允许走已核验的主人私聊。回执不明确时不走其他通道重复发送。
      try {
        const bytes=await readFile(file.path);
        result={...await ownerBridge.send(targetKey.slice(8),job.account,bytes,file),target:targetKey,at:now()};
      }catch(error){result={status:'failed',error:error.message,at:now()}}
      if(result.status!=='submitted')ownerBridge.notice('作品已保存，QQ 未确认发送 · '+result.error);
    } else if (command.useNativeOnly) {
      try {
        file.deliverKey = targetKey;
        const receipt = await nativeSend(file);
        result = {status:'submitted',target:targetKey,...receipt,fallback:'native',at:now()};
      } catch (nativeError) {
        report('creation.delivery-native', nativeError);
        result = {status:'failed',error:nativeError?.message || '原生 QQ 发送失败',at:now()};
      }
    } else {
      try {
        const receipt = await transport.send(command.cfg,targetKey,file.path,file.downloadName);
        result = {status:'submitted',target:targetKey,...receipt,at:now()};
      } catch (error) {
        if (nativeSend) {
          try {
            file.deliverKey = targetKey;
            const receipt = await nativeSend(file);
            result = {status:'submitted',target:targetKey,...receipt,fallback:'native',at:now()};
          } catch (nativeError) {
            report('creation.delivery-native', nativeError);
            result = {status:'failed',error:nativeError?.message || error.message,at:now()};
          }
        } else {
          result = error.stateCode === 'delivery_failed' || error.stateCode === 'provider_http' && error.status < 500
            ? {status:'failed',error:error.message,at:now()}
            : {status:'unknown',error:'QQ 上传响应中断，请核对会话',at:now()};
        }
      }
    }
    store.write(data => {
      const job = jobById(data,jobId);
      data.put('job',job.id,{...job,deliveries:{...job.deliveries,[index]:result}});
    });
    return result;
  }
  // 自动发送：send() 只把传输层异常写进 deliveries，配置/会话/文件类错误会抛出。
  // 这里统一兜住并把原因写进 deliveries[1]，作品本身保持 done、files 不动。
  async function autoSend(jobId,index = 1) {
    try { return await (typeof api?.send === 'function' ? api.send : send)(jobId,index); }
    catch (error) {
      // 本机 QQ 文件服务没配/上传失败时，走魂核原生 桥接程序 发送；成功后
      // delivery 记为 submitted 并带 fallback:'native'，不再算作发送失败。
      if (nativeSend && (error.stateCode === 'delivery_unconfigured' || error.stateCode === 'delivery_failed')) {
        try {
          const job = store.read(data => jobById(data,jobId));
          const file = fileOf(jobId,index);
          file.deliverKey = job?.deliverTo || config.conversationKey;
          const receipt = await nativeSend(file);
          const result = {status:'submitted',target:file.deliverKey,...receipt,fallback:'native',at:now()};
          store.write(data => {
            const job = data.get('job',jobId);
            if (!job) return;
            data.put('job',jobId,{...job,deliveries:{...(job.deliveries ?? {}),[index]:result}});
          });
          return result;
        } catch (nativeError) { report('creation.delivery-native', nativeError); }
      }
      const failure = {status:'failed',code:error.stateCode ?? 'delivery_failed',
        error:error.stateCode ? error.message : 'QQ 发送失败',at:now()};
      try {
        store.write(data => {
          const job = data.get('job',jobId);
          if (!job) return;
          const prior = job.deliveries?.[index];
          if (prior && prior.status !== 'failed') return;
          data.put('job',jobId,{...job,deliveries:{...job.deliveries,[index]:failure}});
        });
      } catch (writeError) { report('creation.delivery',writeError); }
      return failure;
    }
  }

  const api = {
    bindOwner(bridge){ownerBridge=bridge},
    get busy(){return active.size>0},
    settings:() => ({...publicSettings(readSettings()),works,provider:health(readSettings()),
      deprecated:{auto:'自主创作已由魂核探针接管'}}),
    configure(input) {
      return store.write(data => {
        const old = settings(data);
        if (input?.revision !== old.revision) throw stateError('revision_conflict','创作设置已变更，请刷新',409);
        const next = validated(old,input);
        data.put('settings','main',next);
        for (const job of data.rows('job')) if (job.status === 'waiting_settings' && job.api.base === next[job.kind].base)
          data.put('job',job.id,{...job,status:'queued',error:undefined});
        return {...publicSettings(next),works,provider:health(next),deprecated:{auto:'自主创作已由魂核探针接管'}};
      });
    },
    // 素材库列表：分页 + 按新口径筛选（cast=人物 / wardrobe=我的衣柜 / scene=场景）。
    // 旧分类 self/friends 并入对应口径，props/work 不设筛选、只在「全部」里出现。
    // 默认不含软删除的素材；includeArchived=1 时才返回。
    assets(date,options = {}) {
      const day = life(date);
      const category = typeof options.category === 'string' ? options.category : '';
      const kind = typeof options.kind === 'string' ? options.kind : '';
      const size = Math.max(1,Math.min(100,Number.isSafeInteger(options.pageSize) ? options.pageSize : 30));
      const page = Math.max(1,Number.isSafeInteger(options.page) ? options.page : 1);
      const includeArchived = options.includeArchived === true;
      return store.read(data => {
        const all = data.rows('asset');
        const shown = includeArchived ? all : all.filter(row => !row.archived);
        const wanted = category && referenceGroups[category] ? new Set(referenceGroups[category])
          : kind && Object.hasOwn(kindLabels,kind) ? new Set([kind]) : null;
        const filtered = wanted ? shown.filter(row => wanted.has(row.kind)) : shown;
        const pages = Math.max(1,Math.ceil(filtered.length / size));
        const current = Math.min(page,pages);
        const count = names => shown.filter(row => names.includes(row.kind)).length;
        const links = canonicalLinks(data.get('links',day.date) ?? {});
        const base = activeBase(data);
        return {entries:filtered.slice((current-1)*size,current*size),total:filtered.length,
          page:current,pageSize:size,pages,includeArchived,
          archived:all.filter(row => row.archived).length,
          base: base ? {...base,path:join(refsDir,base.filename)} : null,
          categories:Object.fromEntries(Object.entries(referenceGroups).map(([name,kinds]) => [name,count(kinds)])),
          kinds:Object.fromEntries(Object.keys(kindLabels).map(k => [k,shown.filter(row => row.kind === k).length])),
          choices:all.filter(row => row.kind !== 'work' && !row.archived).map(({id,kind,name}) => ({id,kind,name})),
          date:day.date,links,resolved:resolveReferences(day,data),
          schedule:{activity:day.current?.activity,companion:day.day?.companion}};
      });
    },
    baseCharacter() {
      return store.read(data => {
        const base = activeBase(data);
        return base ? {...base,path:join(refsDir,base.filename),downloadName:base.filename} : null;
      });
    },
    setBase(assetId) {
      if (assetId === null || assetId === '') {
        store.write(data => data.remove('meta','base'));
        return {base:null};
      }
      if (!safeId(assetId)) throw stateError('invalid_reference','素材 ID 无效');
      return store.write(data => {
        const row = data.get('asset',assetId);
        if (!row) throw stateError('not_found','找不到该素材',404);
        if (row.archived) throw stateError('invalid_reference','已归档素材不能设为固定人物基底');
        if (!row.filename) throw stateError('invalid_reference','参考素材没有可用文件');
        const next = row.kind === 'base' ? {...row,updatedAt:now()} : {...row,kind:'base',updatedAt:now()};
        data.put('asset',assetId,next);
        data.put('meta','base',{id:assetId,updatedAt:now()});
        return {base:{...next,path:join(refsDir,next.filename)}};
      });
    },
    asset(assetId) {
      if (!safeId(assetId)) throw stateError('invalid_reference','素材 ID 无效');
      return store.read(data => {
        const row = data.get('asset',assetId);
        if (!row) throw stateError('not_found','找不到该素材',404);
        return row;
      });
    },
    assetFile(assetId) {
      const row = this.asset(assetId);
      return {...row,path:join(refsDir,row.filename),downloadName:row.filename};
    },
    assetURL(assetId) {
      return '/dsh-companion/api/creation/file?asset=' + encodeURIComponent(assetId) + '&inline=1';
    },
    async addAsset(input) {
      if (!object(input) || !Object.hasOwn(referenceKinds,input.kind) ||
          typeof input.base64 !== 'string' || input.base64.length > Math.ceil(maxReference/3)*4 ||
          !/^[a-z0-9+/]+={0,2}$/iu.test(input.base64))
        throw stateError('invalid_reference','请选择人物基底 / 人物 / 我的衣柜 / 场景分类，并上传 4 MiB 内的参考图');
      const name = textValue(input.name,60,'素材名称');
      const bytes = Buffer.from(input.base64,'base64');
      if (bytes.length > maxReference) throw stateError('file_too_large','参考图超过 4 MiB');
      const {mime,ext} = mediaType(bytes,'image');
      const itemId = id();
      const filename = itemId + '.' + ext;
      await mkdir(refsDir,{recursive:true});
      await atomic(join(refsDir,filename),bytes);
      const row = {id:itemId,kind:input.kind,name,filename,mime,tags:assetTags(input.tags),
        note:assetNote(input.note),createdAt:now()};
      store.write(data => {
        data.put('asset',row.id,row);
        if (row.kind === 'base' || input.setAsBase === true) {
          data.put('meta','base',{id:row.id,updatedAt:now()});
        }
      });
      return row;
    },
    async saveGarment(pic,name,meta = {}) {
      const digest=operationKey(pic.bytes.toString('base64'));
      const prior=store.read(data=>data.rows('asset').find(a=>a.kind==='wardrobe'&&!a.archived&&a.digest===digest));
      const tags=assetTags(meta?.tags);
      const note=assetNote(meta?.note);
      if(prior){
        if((tags.length&&!(prior.tags?.length))||(note&&!prior.note)){
          const patched={...prior,tags:prior.tags?.length?prior.tags:tags,note:prior.note||note,updatedAt:now()};
          store.write(data=>data.put('asset',prior.id,patched));
          return patched;
        }
        return prior;
      }
      const row=await this.addAsset({kind:'wardrobe',name,base64:pic.bytes.toString('base64'),tags,note});
      store.write(data=>data.put('asset',row.id,{...row,digest}));
      return row;
    },
    // 编辑素材：改标题、标签、备注、归属（kind）。只允许改这几个字段。
    updateAsset(input) {
      if (!object(input) || !safeId(input.id)) throw stateError('invalid_reference','素材 ID 无效');
      const patch = {updatedAt:now()};
      if ('name' in input) patch.name = textValue(input.name,60,'素材名称');
      if ('note' in input) patch.note = assetNote(input.note);
      if ('tags' in input) patch.tags = assetTags(input.tags);
      if ('archived' in input) patch.archived = input.archived === true;
      return store.write(data => {
        const row = data.get('asset',input.id);
        if (!row) throw stateError('not_found','找不到该素材',404);
        if ('kind' in input) {
          // 新分类只允许三块；历史素材保留原分类时（编辑下拉里的禁用项）仍可保存改名/备注。
          if (!Object.hasOwn(referenceKinds,input.kind) && input.kind !== row.kind)
            throw stateError('invalid_reference','素材分类无效');
          patch.kind = input.kind;
        }
        const next = {...row,...patch};
        data.put('asset',input.id,next);
        if (next.kind === 'base' && !next.archived) {
          data.put('meta','base',{id:input.id,updatedAt:now()});
        }
        return next;
      });
    },
    // 删除：默认软删除（archived=true，文件保留）；hard=true 时要求 confirm 等于素材 ID。
    async removeAsset(input) {
      if (!object(input) || !safeId(input.id)) throw stateError('invalid_reference','素材 ID 无效');
      const row = this.asset(input.id);
      if (input.hard === true) {
        if (input.confirm !== input.id) throw stateError('confirm_required','彻底删除需要二次确认',409);
        try { await unlink(join(refsDir,row.filename)); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        store.write(data => {
          data.remove('asset',input.id);
          for (const job of data.rows('job'))
            if (job.assetId === input.id) data.put('job',job.id,{...job,assetId:undefined});
        });
        return {id:input.id,removed:true};
      }
      const next = {...row,archived:true,archivedAt:now()};
      store.write(data => data.put('asset',next.id,next));
      return next;
    },
    link(date,links) {
      if (!object(links) || Object.keys(links).some(key => !Object.hasOwn(kindLabels,key)))
        throw stateError('invalid_reference','请选择素材库里的参考分类');
      const day = life(date);
      return store.write(data => {
        for (const [key,selected] of Object.entries(links)) {
          const row = selected === null ? null : data.get('asset',selected);
          const compatible = referenceGroups[key] ?? [key];
          if (selected !== null && (!safeId(selected) || !row || row.archived || !compatible.includes(row.kind)))
            throw stateError('invalid_reference','参考图不存在、已归档或分类已变更');
        }
        // 旧键 self/friends 在此归并到 wardrobe/cast；props/work 保持原键，历史关联不丢。
        const saved = canonicalLinks(links);
        data.put('links',day.date,saved);
        return {date:day.date,links:saved,resolved:resolveReferences(day,data)};
      });
    },
    // 自主创作已停用（由魂核探针接管）：这几个 API 保留只为兼容旧调用方，
    // 永远返回空/false，不再读 auto 设置，也不会产生任何自动任务。
    autoOptions() { return []; },
    candidates() { return []; },
    // 探针菜单：「给主人画一张」（image provider 就绪才出现）。
    // song 的两个行动由 blockedActions() 从经济候选里摘掉，不走这里。
    menuCandidates(day,{imagePerDay = 1} = {}) {
      let manual = null;
      try { manual = store.read(data => manualImageCandidate(data,day,imagePerDay)); }
      catch (error) { report('creation.menu',error); }
      return manual ? [manual] : [];
    },
    blockedActions() {
      return providerReady(readSettings(),'song') ? [] : ['sing.owner','sing.group'];
    },
    defaultRefs(kind = 'image') {
      return this.defaultRefDetails(kind).map(row => row.id);
    },
    defaultRefDetails(kind = 'image') {
      if (kind !== 'image') return [];
      try {
        const day = typeof life === 'function' ? life() : {};
        return store.read(data => autoReferences(day,data).map(row => ({
          id:row.id,kind:row.kind,name:row.name,filename:row.filename,tags:row.tags,note:row.note,
        })));
      } catch (error) { report('creation.default-refs',error); return []; }
    },
    // 把“等会儿拍/晚点拍”排进探针队列；到点由 probe 自动执行，不靠主会话记住。
    defer(input,source = {}) {
      if (!isTask(input?.kind)) throw stateError('invalid_kind','请选择生图或 SUNO 唱歌');
      const prompt = textValue(input.prompt,5000,input.kind === 'image' ? '画面要求' : '歌词');
      const nowAt = now();
      const day = life();
      let dueAt = 0;
      if (input.deferMinutes !== undefined) {
        const minutes = Number(input.deferMinutes);
        if (!Number.isFinite(minutes) || minutes < 1 || minutes > 1440)
          throw stateError('invalid_input','deferMinutes 需要 1–1440 分钟');
        dueAt = nowAt + Math.round(minutes * min);
      } else if (typeof input.deferAt === 'string' && /^\d{2}:\d{2}$/u.test(input.deferAt)) {
        const [hour,minute] = input.deferAt.split(':').map(Number);
        const [nowHour,nowMinute] = String(day.time ?? '00:00').split(':').map(Number);
        const offset = hour*60+minute - (nowHour*60+nowMinute);
        if (!Number.isFinite(offset) || offset <= 0)
          throw stateError('invalid_input','deferAt 已经过了；请改用 deferMinutes');
        dueAt = nowAt + offset*min;
      } else {
        throw stateError('invalid_input','请给 deferMinutes 或 deferAt');
      }
      const id = randomUUID();
      const request = {
        kind:input.kind,prompt,title:value(input.title ?? '',80,'作品名'),style:value(input.style ?? '',400,'曲风'),
        refs:Array.isArray(input.refs) ? input.refs : undefined,
        extraRefs:Array.isArray(input.extraRefs) ? input.extraRefs : undefined,
        autoRefs:input.autoRefs !== false,
        deliver:false,
      };
      const row = {id,at:dueAt,createdAt:nowAt,status:'pending',input:request,
        source:{kind:source.kind ?? 'manual',id:source.id ?? ''}};
      store.write(data => data.put('defer',id,row));
      report?.('creation.defer', {id, at:dueAt});
      return {deferred:true,id,at:dueAt,kind:input.kind};
    },
    dueDeferred(at = now()) {
      return store.read(data => data.rows('defer')
        .filter(row => row.status === 'pending' && row.at <= at)
        .sort((a,b) => a.at - b.at));
    },
    async runDeferred(id) {
      const row = store.read(data => data.get('defer',id));
      if (!row || row.status !== 'pending') return null;
      store.write(data => {
        const current = data.get('defer',id);
        if (current) data.put('defer',id,{...current,status:'running'});
      });
      try {
        const result = await this.run({...row.input,deliver:false},
          {kind:'probe',id:'defer:' + id}, {intervalMs:500});
        store.write(data => {
          const current = data.get('defer',id);
          if (current) data.put('defer',id,{...current,status:result.ok ? 'done' : 'failed',
            finishedAt:Date.now(),jobId:result.job?.id ?? null});
        });
        return {...result,deferredId:id};
      } catch (error) {
        store.write(data => {
          const current = data.get('defer',id);
          if (current) data.put('defer',id,{...current,status:'failed',
            finishedAt:Date.now(),error:error?.message ?? String(error)});
        });
        return {ok:false,deferredId:id,stage:'deferred',error:error?.message ?? String(error)};
      }
    },
    readiness() { return health(readSettings()); },
    statusLine() { return statusLine(readSettings()); },
    statusReport() {
      return {ready:health(readSettings()),deprecated:{auto:'自主创作已由魂核探针接管'},
        works,jobs:this.list().slice(0,12)};
    },
    reserveAuto() { return false; },
    finishAuto() { return null; },
    submit(input,source) {
      if (!isTask(input?.kind)) throw stateError('invalid_kind','请选择生图或 SUNO 唱歌');
      if (source?.kind === 'auto')
        throw stateError('auto_deprecated','自主创作已由魂核探针接管，请改从探针菜单发起',409);
      if (input.refs !== undefined && !Array.isArray(input.refs))
        throw stateError('invalid_reference','refs 应为素材 ID 或分类名数组');
      if (input.extraRefs !== undefined && !Array.isArray(input.extraRefs))
        throw stateError('invalid_reference','extraRefs 应为素材 ID 或分类名数组');
      if (input.autoRefs !== undefined && typeof input.autoRefs !== 'boolean')
        throw stateError('invalid_input','autoRefs 应为布尔值');
      if (input.deliver !== undefined && typeof input.deliver !== 'boolean')
        throw stateError('invalid_input','deliver 应为布尔值');
      if (input.deliverTo !== undefined &&
          (typeof input.deliverTo !== 'string' || (input.deliverTo && !/^(?:private|group):\d{5,15}$/u.test(input.deliverTo))))
        throw stateError('invalid_target','deliverTo 必须是 private:QQ 或 group:群号');
      const deliverTo = ownerBridge ? (input.deliver===true?'private:'+ownerBridge.owner():'')
        : typeof input.deliverTo === 'string' ? input.deliverTo.trim() : '';
      if(ownerBridge&&input.deliver===true&&!/^private:[1-9]\d{4,11}$/.test(deliverTo))
        throw stateError('invalid_target','先在连接设置中绑定主人 QQ');
      const {kind} = input;
      const request = {prompt:textValue(input.prompt,5000,kind === 'image' ? '画面要求' : '歌词'),
        title:value(input.title ?? '',80,'作品名'),style:value(input.style ?? '',400,'曲风')};
      const at = now();
      const day = life();
      const workId = automaticId(kind,source.id);
      let sendNow = false;
      const job = store.write(data => {
        const previous = data.get('job',workId);
        const fingerprint = input.schedule||source.photos?.length ? operationKey(signature(request),input.schedule===true,source.photos?.map(r=>r.cacheId)??[]) : operationKey(signature(request));
        if (previous) {
          if (previous.fingerprint !== fingerprint) throw stateError('operation_conflict','该轮已有创作任务，请查询原任务',409);
          // 同一轮重试可能从 deliver:false 翻成 true：补上标记；已完成的任务立即补发。
          if (input.deliver === true && previous.deliver !== true) {
            const next = {...previous,deliver:true};
            data.put('job',workId,next);
            if (next.status === 'done') sendNow = true;
            return next;
          }
          return previous;
        }
        const cfg = settings(data);
        if (!providerReady(cfg,kind)) throw stateError('provider_unconfigured',kind === 'image'
          ? '请填写生图 API 与模型'
          : (cfg.song.flavor ?? 'openai') === 'seedance'
            ? '请填写 SUNO API 与音乐模型'
            : '请填写 SUNO API 与私人音色 ID');
        const jobs = data.rows('job');
        if (jobs.filter(row => taskCodes.includes(row.status)).length >= 12) throw stateError('queue_full','创作队列已满',409);
        const {key,...api} = cfg[kind];
        const refs = kind === 'image'
          ? (() => {
            const requestHint = [input.requestText, request.prompt].filter(Boolean).join(' ');
            const picked = Array.isArray(input.refs) ? chosenReferences(data,input.refs,day)
              : input.autoRefs === false ? [] : autoReferences(day,data,requestHint);
            // extraRefs 用于「主人刚发的参考图」：追加到自动/显式选择之后，
            // 不替换她自己的衣柜/人物；去重后最多 4 张。
            const extras = Array.isArray(input.extraRefs) ? chosenReferences(data,input.extraRefs,day) : [];
            const combined = [...picked,...extras].filter((row,index,rows) => rows.findIndex(item => item.id === row.id) === index);
            // 只要已配置固定人物基底且未显式关闭（useBase !== false），确保基底常驻第 1 位，
            // 这样换装（衣柜/素体模特/他模图）每次都锚定同一张人物三视图。
            const baseRow = input.useBase === false ? null : activeBase(data);
            if(source.photos?.length){
              if(!baseRow)throw stateError('invalid_reference','请先在参考图页设置人物基底');
              // 临时来图优先于自动挑选的服装，留余位给人物和场景。
              return [{...baseRow,label:'人物基底'},...source.photos,
                ...combined.filter(r=>referenceGroups.cast.includes(r.kind)||r.kind==='scene')].slice(0,4);
            }
            if(source.kind==='owner'&&!baseRow)throw stateError('invalid_reference','请先在参考图页设置人物基底');
            if (baseRow && !combined.some(row => row.id === baseRow.id || row.kind === 'base')) {
              combined.unshift({...baseRow,label:kindLabels[baseRow.kind] ?? '人物基底'});
            }
            return combined.slice(0,4);
          })()
          : [];
        const scene=kind==='image'&&(input.schedule===true||source.kind==='owner')
          ? '当前日程：'+[day.time,scheduleText(day)].filter(Boolean).join(' ').slice(0,500)+'。按此设计动作和环境，指定的画面要求优先。\n':'';
        const finalPrompt = kind === 'image'
          ? withReferenceNames(withImageFormat(scene+request.prompt,refs),refs)
          : request.prompt;
        const job = {id:workId,kind,input:{...request,prompt:finalPrompt},api,fingerprint,origin:source.kind,date:day.date,createdAt:at,
          title:request.title || short(finalPrompt.replace(/\s+/gu,' '),48),status:'queued',
          deliver:input.deliver === true,
          deliverTo,account:source.account,
          refs};
        data.put('job',workId,job);
        return job;
      });
      if (sendNow) void autoSend(job.id,1).catch(error => report('creation.delivery',error));
      void pump().catch(error => report('creation.worker',error));
      return publicJob(job);
    },
    // 把成品登记进素材库（kind=work）。作品页和历史数据仍用它；
    // work 已不属于「参考图分类」，不会再出现在分类下拉/筛选里。
    async archive(jobId) {
      const found = store.read(data => {
        const job = jobById(data,jobId);
        return {job,asset:job.assetId ? data.get('asset',job.assetId) : null};
      });
      if (found.asset) return found.asset;
      if (found.job.status !== 'done' || !found.job.files?.length)
        throw stateError('not_found','作品尚未保存',404);
      const file = found.job.files[0];
      const bytes = await readFile(join(works,found.job.id,file.name));
      const {ext,mime} = mediaType(bytes,found.job.kind === 'song' ? 'song' : 'image');
      const itemId = id();
      const filename = itemId + '.' + ext;
      await mkdir(refsDir,{recursive:true});
      await atomic(join(refsDir,filename),bytes);
      const row = {id:itemId,kind:'work',name:found.job.title,filename,mime,jobId:found.job.id,
        tags:[],note:'',createdAt:now()};
      store.write(data => {
        const job = jobById(data,found.job.id);
        if (job.assetId) return;
        data.put('asset',itemId,row);
        data.put('job',job.id,{...job,assetId:itemId});
      });
      return row;
    },
    // 轮询到终态（done/failed/unknown/waiting_settings）或超时。pump 也顺手推进，
    // 不依赖宿主里那个 3 秒定时器；同一任务可重复调用。
    async wait(jobId,{timeoutMs = 300_000,intervalMs = 500,signal} = {}) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        if (signal?.aborted) throw signal.reason ?? new Error('创作任务已取消');
        const job = this.status(jobId);
        if (['done','failed','unknown','waiting_settings'].includes(job.status)) return job;
        if (Date.now() >= deadline) return job;
        await new Promise(resolve => setTimeout(resolve,intervalMs));
        try { await pump(); } catch (error) { report('creation.wait',error); }
      }
    },
    // 运行链路：submit → 轮询 status → 归档 asset → 发到绑定 QQ。
    // 失败分阶段返回（submit/generate/archive），发送失败不算作品失败，单独放 delivery。
    async run(input,source,{timeoutMs = 300_000,intervalMs = 500,send = true,signal} = {}) {
      let job;
      try { job = this.submit(input,source); }
      catch (error) { return {ok:false,stage:'submit',code:error.stateCode ?? 'creation_failed',
        error:error.stateCode ? error.message : '提交创作任务失败',job:null}; }
      const finished = await this.wait(job.id,{timeoutMs,intervalMs,signal});
      if (finished.status !== 'done') return {ok:false,stage:'generate',code:finished.status,
        error:finished.error || (finished.status === 'failed' ? '生成失败' : '生成未完成（' + finished.status + '）'),
        job:finished};
      let asset;
      try { asset = await this.archive(finished.id); }
      catch (error) { return {ok:false,stage:'archive',code:error.stateCode ?? 'archive_failed',
        error:error.stateCode ? error.message : '作品归档失败',job:finished}; }
      let delivery = null;
      if (send) {
        // 必须走 autoSend：本机文件服务没配/上传失败时，autoSend 会回退到
        // 魂核原生 桥接程序 发文件；直接 this.send 会绕过 nativeSend，导致
        // 探针 create.image 生成成功却 delivery=failed。
        delivery = await autoSend(finished.id,1);
      }
      return {ok:true,job:finished,asset,delivery};
    },
    list:() => store.read(data => data.rows('job').slice(0,50).map(publicJob)),
    status:jobId => store.read(data => publicJob(jobById(data,jobId))),
    file:fileOf,
    send,
    pump,
    stop() { stopped = true; },
  };
  return api;
}
