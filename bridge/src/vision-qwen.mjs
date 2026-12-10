// 视觉转述层：把「主模型看不了的东西」交给 Qwen-VL（DashScope / 百炼的 OpenAI 兼容接口）
// 转成文字描述。
//
// 现在默认**不参与 GIF**：GIF 由 gif-grid.mjs 抽 9 帧拼九宫格，主模型自己看（更准）。
// 只有把开关 `vision.qwen.enabled` 设成 true（或环境变量 QWEN_VL_ENABLED=1）时，
// qq_get_message_images 的 GIF 分支才会先尝试这里的转述；失败则落回九宫格。
// 保留它主要是给「视频/其它看不了的媒体」将来用。
//
// 静态图（png/jpeg/webp…）从来不走这里：直接以 image block 返回给主模型。
// 视频这轮不做：桥接把视频渲染成 `[视频]` 占位符（bridge.js 约 1697 行），
// 不下载、不进图片通道。
//
// 设计取舍：
// - 失败必须能被调用方接住并回退，所以这里不做任何“兜底式静默成功”，一律抛错。
// - 只用 node 内置能力（fetch / fs / os），不引入图片库。
// - 日志/报错里绝不出现 apiKey。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
export const DEFAULT_MODEL = 'qwen-vl-max';
export const DEFAULT_TIMEOUT_MS = 60000;

// DashScope 单个请求体上限 16 MiB（兼容模式文档），base64 会膨胀 4/3。
// 这里留余量：只把总量控制在 12M 字符以内，超出部分按顺序省略并在描述里注明。
const MAX_TOTAL_BASE64_CHARS = 12 * 1024 * 1024;
const MAX_IMAGES = 8;
const MAX_DESCRIPTION_CHARS = 4000;

const DEFAULT_QUESTION = [
  '请用中文客观描述我发来的图片/表情，供一个看不到图的聊天模型使用：',
  '1) 画面主体：人物/物体/场景/界面，有几个人、在做什么、彼此什么关系；',
  '2) 文字信息：图中出现的文字、数字、按钮/标题文案尽量原样摘录；',
  '3) 类型判断：是表情包就说明笑点和情绪、适合什么语境；是截图就说明页面类型和关键信息；是照片就说明场景、氛围和明显细节；',
  '4) 动图/视频：按时间顺序说明各帧的变化和最终动作结果。',
  '看不清的细节直接说看不清，不要编造；控制在 400 字以内。'
].join('\n');

function toText(value) {
  if (typeof value === 'string') return value.trim();
  if (value == null) return '';
  return String(value).trim();
}

function readJsonFile(file) {
  try {
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** 配置候选文件：先合体层（~/.dsh/surfcore/config.json），再 qqbot 根目录的 config.json。 */
function configFiles() {
  const dshHome = toText(process.env.DSH_HOME) || path.join(os.homedir(), '.dsh');
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  return [...new Set([
    path.join(dshHome, 'surfcore', 'config.json'),
    path.join(repoRoot, 'config.json')
  ])];
}

function normalizeBaseUrl(raw) {
  let url = toText(raw) || DEFAULT_BASE_URL;
  url = url.replace(/\/+$/, '');
  // 用户可能直接贴了完整端点，容错一下，避免拼出 /chat/completions/chat/completions。
  url = url.replace(/\/chat\/completions$/i, '');
  return url;
}

function normalizeMime(raw) {
  const mime = toText(raw).toLowerCase();
  if (!mime) return 'image/jpeg';
  if (mime === 'image/jpg') return 'image/jpeg';
  return mime;
}

/** 接受纯 base64，也接受已经带 data: 前缀的字符串（防调用方重复拼接）。 */
function normalizeBase64(raw) {
  let data = toText(raw);
  if (!data) return '';
  const comma = data.indexOf(',');
  if (/^data:[^,]+;base64,/i.test(data) && comma > 0) data = data.slice(comma + 1);
  return data.replace(/\s+/g, '');
}

/**
 * 读取 Qwen 视觉配置。按「环境变量 → 合体层 config.json → qqbot 根 config.json → 默认值」
 * 逐字段取第一个非空值（不同字段可以来自不同来源）。
 *
 * `enabled`：GIF 是否走 Qwen 转述（默认 false → 走 gif-grid 的九宫格）。
 * 环境变量 QWEN_VL_ENABLED（1/true/yes/on）优先，其次 config 的 `vision.qwen.enabled`。
 *
 * @returns {{enabled: boolean, configured: boolean, apiKey: string, baseUrl: string, model: string, timeoutMs: number, sources: string[]}}
 */
export function getQwenVisionConfig() {
  const env = process.env;
  let enabled = null;
  const envEnabled = toText(env.QWEN_VL_ENABLED);
  if (envEnabled) enabled = /^(1|true|yes|on)$/i.test(envEnabled);
  let apiKey = toText(env.QWEN_API_KEY);
  let baseUrl = toText(env.QWEN_BASE_URL);
  let model = toText(env.QWEN_VL_MODEL);
  let timeoutMs = Number(env.QWEN_VL_TIMEOUT_MS) > 0 ? Number(env.QWEN_VL_TIMEOUT_MS) : 0;
  const sources = [];

  for (const file of configFiles()) {
    if (apiKey && baseUrl && model && timeoutMs && enabled !== null) break;
    const qwen = readJsonFile(file)?.vision?.qwen;
    if (!qwen || typeof qwen !== 'object') continue;
    let used = false;
    if (enabled === null && typeof qwen.enabled === 'boolean') {
      enabled = qwen.enabled;
      used = true;
    }
    if (!apiKey) {
      const value = toText(qwen.apiKey);
      if (value) { apiKey = value; used = true; }
    }
    if (!baseUrl) {
      const value = toText(qwen.baseUrl);
      if (value) { baseUrl = value; used = true; }
    }
    if (!model) {
      const value = toText(qwen.model);
      if (value) { model = value; used = true; }
    }
    if (!timeoutMs) {
      const value = Number(qwen.timeoutMs);
      if (Number.isFinite(value) && value > 0) { timeoutMs = value; used = true; }
    }
    if (used) sources.push(file);
  }

  return {
    enabled: enabled === true,
    configured: Boolean(apiKey),
    apiKey,
    baseUrl: normalizeBaseUrl(baseUrl),
    model: model || DEFAULT_MODEL,
    timeoutMs: Math.min(180000, Math.max(5000, timeoutMs || DEFAULT_TIMEOUT_MS)),
    sources
  };
}

function extractCompletionText(data) {
  const message = data?.choices?.[0]?.message;
  const content = message?.content;
  const parts = [];
  if (typeof content === 'string') parts.push(content);
  else if (Array.isArray(content)) {
    for (const part of content) {
      if (typeof part === 'string') parts.push(part);
      else if (typeof part?.text === 'string') parts.push(part.text);
    }
  } else if (content && typeof content === 'object' && typeof content.text === 'string') {
    parts.push(content.text);
  }
  return parts.join('\n').trim();
}

/**
 * 调 Qwen-VL 把一批图片转成一段中文描述。
 *
 * @param {{images?: Array<{mimeType?: string, data?: string, label?: string}>, question?: string}} params
 * @returns {Promise<string>} 纯文本描述（已 trim）
 * @throws 未配置 key（err.code = 'QWEN_NOT_CONFIGURED'）/ 网络失败 / HTTP 非 2xx / 空结果
 */
export async function describeImages({ images, question } = {}) {
  const conf = getQwenVisionConfig();
  if (!conf.configured) {
    const error = new Error('未配置 Qwen 视觉模型（vision.qwen.apiKey / 环境变量 QWEN_API_KEY）');
    error.code = 'QWEN_NOT_CONFIGURED';
    throw error;
  }

  const list = [];
  const input = Array.isArray(images) ? images : [];
  for (let i = 0; i < input.length; i += 1) {
    const data = normalizeBase64(input[i]?.data);
    if (!data) continue;
    list.push({
      mimeType: normalizeMime(input[i]?.mimeType),
      data,
      label: toText(input[i]?.label) || `图${i + 1}`
    });
  }
  if (!list.length) throw new Error('没有可识别的图片数据（缺少 base64）');

  const picked = [];
  const omitted = [];
  let totalChars = 0;
  for (const item of list) {
    if (picked.length >= MAX_IMAGES) { omitted.push(item.label); continue; }
    if (totalChars + item.data.length > MAX_TOTAL_BASE64_CHARS) { omitted.push(item.label); continue; }
    totalChars += item.data.length;
    picked.push(item);
  }
  if (!picked.length) throw new Error('图片体积超过单次识别上限，未能送入视觉模型');

  const notes = [];
  if (omitted.length) notes.push(`（${omitted.join('、')} 因单次识别上限未送入，共 ${list.length} 张）`);

  const inventory = picked.map((item, i) => `图${i + 1}：${item.label}`).join('；');
  const gifCount = picked.filter((item) => item.mimeType === 'image/gif').length;
  const promptText = [
    toText(question) || DEFAULT_QUESTION,
    '',
    ...(gifCount
      ? [`请分析这个画面/动图讲了什么事，不要只描述第一帧，而是根据首尾帧及中间多帧连贯分析。先说清画面里有几个人、他们各自在做什么、彼此是什么关系或正在发生什么（是亲昵、教训、求助、冲突、还是各干各的；人少人多都要按实际说，不要硬凑关系）。为了理解的准确性：允许直接描述冲突、惩罚、欺负、拉扯等动作，不要美化、不要委婉。然后：主要人物特征描写 200 字以内；事件与简评 200 字以内；整体情绪与笑点或泪点 100 字以内。`, '']
      : []),
    `图片清单（按消息里的顺序）：${inventory}`,
    ...(notes.length ? ['', ...notes] : []),
    '',
    '请按“图1、图2……”的顺序分别描述，不要漏图。'
  ].join('\n');

  const content = [{ type: 'text', text: promptText }];
  for (const item of picked) {
    // 目前只送静态图/动图（image/*）。视频这轮不做：桥接把视频渲染成 [视频] 占位符
    // （bridge.js 约 1697 行），不下载、不进图片通道；等桥接能给出视频帧时再按
    // video/* 分流（DashScope 兼容模式对应 {type:'video_url', video_url:{url}}）。
    content.push({ type: 'image_url', image_url: { url: `data:${item.mimeType};base64,${item.data}` } });
  }

  const url = `${conf.baseUrl}/chat/completions`;
  const body = {
    model: conf.model,
    messages: [{ role: 'user', content }],
    max_tokens: 900,
    temperature: 0.2,
    stream: false
  };

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${conf.apiKey}`
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(conf.timeoutMs)
    });
  } catch (error) {
    // 注意：错误信息里不能带 apiKey（会进 tool result / 日志）。
    throw new Error(`调用 Qwen 视觉接口失败（${url}）：${error?.message ?? error}`);
  }

  const raw = await res.text().catch(() => '');
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch {}
  if (!res.ok) {
    const reason = data?.error?.message || data?.message || raw.slice(0, 300) || '未知错误';
    throw new Error(`Qwen 视觉接口 HTTP ${res.status}：${reason}`);
  }

  const description = extractCompletionText(data);
  if (!description) {
    const reason = data?.error?.message || data?.message || '返回内容为空';
    throw new Error(`Qwen 视觉接口没有给出描述：${reason}`);
  }
  return description.length > MAX_DESCRIPTION_CHARS ? `${description.slice(0, MAX_DESCRIPTION_CHARS)}…` : description;
}

