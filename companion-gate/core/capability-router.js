// 能力路由器 v2：标签 + 短语 + 否定窗口的确定性打分。
// 纯函数：不读文件、不发网络请求、不读时钟；同一输入永远得到同一输出。
// 注册表由 core/capability-registry.js 从 data/capabilities.json 载入。
import { tokens } from './tokens.js';

export const capabilityThresholds = Object.freeze({ active: 6, weak: 3 });

const compiledRegistries = new WeakSet();
const phraseScore = 4;
const maxCapabilities = 100;

// 否定窗口：否定词之后 8 个字符内命中本能力 tag/phrase 即否决。
// 窗口遇到标点/分句符立即截断，避免「不用上班，画一张」被跨句误杀。
const negationWindow = 8;
const negationMarkers = Object.freeze(['不用', '不要', '不必', '无需', '懒得', '算了', '别']);
const clauseBreaks = new Set([...'，。！？；、,.!?;…~～：:（）()【】[]《》']);
const tailParticles = new Set([...'了啦吧呀啊哦嘛呢哈嗯咯嘞呗']);
// 「别」也是常用词素：特别/区别/别人/别墅……这些不是否定词。
const negatorGuards = Object.freeze([
  '特别', '区别', '分别', '告别', '别人', '别的', '别处', '别墅', '别扭', '性别',
  '派别', '类别', '级别', '识别', '鉴别', '辨别', '个别', '送别', '惜别', '临别',
  '拜别', '别致', '别样', '别具', '别称', '别名', '别离', '诀别', '阔别',
]);

const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().trim();
const compact = value => normalize(value).replace(/\s+/gu, '');

function stringList(value, field, { required = false } = {}) {
  if (value == null) {
    if (required) throw new TypeError(field + ' 至少需要一项');
    return [];
  }
  if (!Array.isArray(value)) throw new TypeError(field + ' 应为字符串数组');
  const result = value.map(item => {
    if (typeof item !== 'string') throw new TypeError(field + ' 应为字符串数组');
    const normalized = normalize(item);
    if (!normalized) throw new TypeError(field + ' 不能包含空字符串');
    return normalized;
  });
  if (required && !result.length) throw new TypeError(field + ' 至少需要一项');
  return result;
}

function tagMatcher(value) {
  const text = compact(value);
  const length = [...text].length;
  return {
    value,
    text,
    keys:[...tokens(value)],
    // 单字 tag 歧义大、长 tag 更具体：按字符数分档，phrase 仍固定 +4。
    weight:length <= 1 ? 1 : length === 2 ? 2 : 3,
  };
}

function phraseMatcher(value) {
  return { value, text:compact(value) };
}

// 标签可以是单字（"画"）、词（"照片"）或长短语（"听听你的声音"）。
// 两字及以上用 tokens() 的词片覆盖判定，单字和纯停用词标签退回全文包含。
// 这样既能复用记忆召回的分词，又不会让单字标签永远无法命中。
function matchTag(tag, text) {
  if (!tag.text || !text.compact) return false;
  if (!tag.keys.length) return text.compact.includes(tag.text);
  return tag.keys.every(key => text.keys.has(key));
}

export function compileCapabilities(registry) {
  if (compiledRegistries.has(registry)) return registry;
  if (!registry || typeof registry !== 'object' || Array.isArray(registry))
    throw new TypeError('能力注册表应为对象');
  if (registry.version !== 1) throw new TypeError('能力注册表版本必须为 1');
  if (!Array.isArray(registry.capabilities) || !registry.capabilities.length)
    throw new TypeError('能力注册表 capabilities 不能为空');
  if (registry.capabilities.length > maxCapabilities)
    throw new TypeError('能力注册表最多支持 ' + maxCapabilities + ' 项');

  const ids = new Set();
  const capabilities = registry.capabilities.map((item, index) => {
    const field = 'capabilities[' + index + ']';
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new TypeError(field + ' 应为对象');
    if (typeof item.id !== 'string' || !/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u.test(item.id))
      throw new TypeError(field + '.id 无效');
    if (ids.has(item.id)) throw new TypeError('能力 ID 重复：' + item.id);
    ids.add(item.id);
    const title = String(item.title ?? item.id).normalize('NFKC').trim();
    if (!title) throw new TypeError(field + '.title 不能为空');
    const weight = item.weight === undefined ? 1 : item.weight;
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0 || weight > 100)
      throw new TypeError(field + '.weight 应为 0–100 之间的正数');
    return {
      id:item.id,
      title,
      weight,
      tags:stringList(item.tags, field + '.tags', { required:true }).map(tagMatcher),
      phrases:stringList(item.phrases, field + '.phrases').map(phraseMatcher),
      negative:stringList(item.negative, field + '.negative').map(phraseMatcher),
      tools:stringList(item.tools, field + '.tools'),
    };
  });

  // 成语/习语豁免是全局的：它们是跨能力共享的汉语片段，逐能力复制会漂移。
  const idiomExceptions = stringList(registry.idiomExceptions, 'idiomExceptions').map(compact);
  const result = Object.freeze({
    version:1,
    idiomExceptions:Object.freeze(idiomExceptions),
    capabilities:Object.freeze(capabilities),
  });
  compiledRegistries.add(result);
  return result;
}

function statusOf(score, vetoed) {
  if (vetoed) return 'vetoed';
  if (score >= capabilityThresholds.active) return 'active';
  if (score >= capabilityThresholds.weak) return 'weak';
  return 'ignored';
}

function hasIdiom(text, idioms) {
  return idioms.some(idiom => text.includes(idiom));
}

// 能力在某个窗口片段里的命中：tag 走 matchTag，phrase 走完整子串。
function matchInWindow(capability, windowText) {
  const info = { compact:windowText, keys:tokens(windowText) };
  const tags = capability.tags.filter(tag => matchTag(tag, info)).map(tag => 'tag:' + tag.value);
  const phrases = capability.phrases
    .filter(phrase => phrase.text && info.compact.includes(phrase.text))
    .map(phrase => 'phrase:' + phrase.value);
  return tags.concat(phrases);
}

// 旧版 negative 短语仍然保留，但同样受成语豁免保护，避免「别画蛇添足」被字面误杀。
function literalNegatives(capability, textInfo, idioms) {
  const hits = [];
  for (const term of capability.negative) {
    if (!term.text) continue;
    let from = 0;
    while (true) {
      const at = textInfo.compact.indexOf(term.text, from);
      if (at < 0) break;
      from = at + 1;
      const around = textInfo.compact.slice(Math.max(0, at - 3), at + term.text.length + 3);
      if (!hasIdiom(around, idioms)) {
        hits.push(term.value);
        break;
      }
    }
  }
  return hits;
}

// 单字「别」只有不在常见词素里时才算否定词；多字否定词不设这个限制。
function guardedNegator(text, at, marker) {
  if (marker !== '别') return false;
  for (const word of negatorGuards) {
    const offset = word.indexOf('别');
    if (offset < 0) continue;
    let from = 0;
    while (true) {
      const pos = text.indexOf(word, from);
      if (pos < 0) break;
      if (pos + offset === at) return true;
      from = pos + 1;
    }
  }
  return false;
}

// 句尾否定：否定词之后只剩语气词/标点/别的否定词，用来回指前一句请求。
function isTailNegator(text, at, marker) {
  let rest = text.slice(at + marker.length);
  rest = rest.replace(/[\s，。！？；、,.!?;…~～：:（）()【】\[\]《》]/gu, '');
  rest = rest.replace(/[了啦吧呀啊哦嘛呢哈嗯咯嘞呗]/gu, '');
  for (const negator of negationMarkers) rest = rest.split(negator).join('');
  return rest === '';
}

// 「算了」在句首常是话语标记（算了，画一张吧），不能一律当否定：
// 只有句尾回指，或后面紧接另一个明确否定词（算了别画了）时才计入窗口。
function suanleCounts(text, at) {
  if (isTailNegator(text, at, '算了')) return true;
  let rest = text.slice(at + 2);
  rest = rest.replace(/^[\s，。！？；、,.!?;…~～：:（）()【】\[\]《》]+/u, '');
  rest = rest.replace(/^[了啦吧呀啊哦嘛呢哈嗯咯嘞呗]+/u, '');
  return negationMarkers.some(marker => marker !== '算了' && rest.startsWith(marker));
}

// 返回所有否定窗口命中；exception=true 的命中只记录、不 veto。
function negationWindows(capability, textInfo, idioms) {
  const text = textInfo.compact;
  const hits = [];
  for (const marker of negationMarkers) {
    let from = 0;
    while (true) {
      const at = text.indexOf(marker, from);
      if (at < 0) break;
      from = at + 1;
      if (guardedNegator(text, at, marker)) continue;
      if (marker === '算了' && !suanleCounts(text, at)) continue;
      const end = at + marker.length;
      let stop = Math.min(text.length, end + negationWindow);
      for (let index = end; index < stop; index++) {
        if (clauseBreaks.has(text[index])) {
          stop = index;
          break;
        }
      }
      const forward = text.slice(end, stop);
      const forwardMatched = matchInWindow(capability, forward);
      if (forwardMatched.length) {
        const exception = hasIdiom(forward, idioms);
        hits.push({ negator:marker, at, direction:'forward', window:forward,
          matched:forwardMatched, exception, veto:!exception });
      }
      if (isTailNegator(text, at, marker)) {
        const backward = text.slice(Math.max(0, at - negationWindow), at);
        const backwardMatched = matchInWindow(capability, backward);
        if (backwardMatched.length) {
          const exception = hasIdiom(backward, idioms);
          hits.push({ negator:marker, at, direction:'backward', window:backward,
            matched:backwardMatched, exception, veto:!exception });
        }
      }
    }
  }
  return hits;
}

function evaluate(text, registry) {
  const source = String(text ?? '');
  const normalized = normalize(source);
  const textInfo = { compact:normalized.replace(/\s+/gu, ''), keys:tokens(normalized) };
  return registry.capabilities.map(capability => {
    const tags = capability.tags.filter(tag => matchTag(tag, textInfo));
    const phrases = capability.phrases.filter(phrase => phrase.text && textInfo.compact.includes(phrase.text));
    const negative = literalNegatives(capability, textInfo, registry.idiomExceptions);
    const negation = negationWindows(capability, textInfo, registry.idiomExceptions);
    const why = tags.map(tag => 'tag:' + tag.value).concat(phrases.map(phrase => 'phrase:' + phrase.value));
    const raw = tags.reduce((sum, tag) => sum + tag.weight, 0) + phrases.length * phraseScore;
    const vetoed = negative.length > 0 || negation.some(hit => hit.veto);
    // 一票否决必须先于阈值：否定词命中时无论标签/短语加了多少分都直接归零。
    const score = vetoed ? 0 : Math.round(raw * capability.weight * 100) / 100;
    return {
      id:capability.id,
      title:capability.title,
      tools:capability.tools,
      weight:capability.weight,
      raw,
      score,
      vetoed,
      status:statusOf(score, vetoed),
      why,
      matched:{
        tags:tags.map(tag => tag.value),
        phrases:phrases.map(phrase => phrase.value),
        negative,
        negation,
      },
    };
  });
}

const byScoreThenId = (a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function routeCapabilities(text, registry) {
  const source = String(text ?? '');
  const rows = evaluate(source, compileCapabilities(registry));
  return {
    active:rows.filter(row => row.status === 'active').sort(byScoreThenId)
      .map(({ id, score, why }) => ({ id, score, why })),
    weak:rows.filter(row => row.status === 'weak').sort(byScoreThenId)
      .map(({ id, score }) => ({ id, score })),
    vetoed:rows.filter(row => row.status === 'vetoed').map(row => row.id).sort(),
    text:source,
  };
}

// 调试接口用的富结果：保留 active/weak/vetoed 原形，同时给出每条能力的完整命中细节。
export function explainCapabilities(text, registry) {
  const source = String(text ?? '');
  const checked = compileCapabilities(registry);
  const rows = evaluate(source, checked);
  const route = routeCapabilities(source, checked);
  return {
    ...route,
    version:checked.version,
    thresholds:{ ...capabilityThresholds },
    ignored:rows.filter(row => row.status === 'ignored')
      .map(({ id, title, score, why }) => ({ id, title, score, why })),
    details:rows.map(row => ({
      id:row.id,
      title:row.title,
      tools:row.tools,
      weight:row.weight,
      raw:row.raw,
      score:row.score,
      status:row.status,
      why:row.why,
      matched:row.matched,
    })),
  };
}

// 一行日志：active 和 weak 带分数，vetoed 只列 id；超长原句截断，避免刷屏。
export function formatCapabilityLine(result) {
  const list = (rows, withScore) => rows.length
    ? rows.map(row => row.id + (withScore ? '(' + row.score + ')' : '')).join(',')
    : '-';
  const input = result && typeof result === 'object' ? result : {};
  const full = [...String(input.text ?? '')];
  const preview = full.length > 80 ? full.slice(0, 80).join('') + '…' : full.join('');
  return JSON.stringify(preview) + ' → active=' + list(Array.isArray(input.active) ? input.active : [], true) +
    ' weak=' + list(Array.isArray(input.weak) ? input.weak : [], true) +
    ' vetoed=' + (Array.isArray(input.vetoed) && input.vetoed.length ? input.vetoed.join(',') : '-');
}
