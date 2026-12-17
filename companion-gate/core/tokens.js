// 记忆检索专用。能力路由器仍用自己的片段匹配。
const segmenter = new Intl.Segmenter('zh-CN', {granularity:'word'});
export const stopWords = new Set((
  '我们 咱们 你们 他们 她们 它们 自己 大家 别人 这个 那个 这些 那些 这么 那么 ' +
  '什么 什么的 为什么 怎么 怎么样 如何 哪里 哪个 有点 一点 一些 一下 这样 那样 这种 那种 ' +
  '时候 的时候 现在 今天 昨天 明天 之前 以前 以后 后来 上次 这次 下次 刚才 刚刚 最近 之前 目前 当时 一直 ' +
  '不是 是不是 也是 就是 还是 都是 的是 这是 那是 这个是 是有 我在 我也 我也没 我也没有 你在 在吗 也没 没有 没什么 有没有 ' +
  '不会 不能 不要 可以 可能 觉得 知道 记得 记不记得 还记 想起 事情 发生 过的 的时 这不 ' +
  '如果 因为 所以 但是 可是 不过 然后 其实 已经 真的 确实 当然 好像 看来 应该 需要 好的 好吧 ' +
  '你好 早安 晚安 哈哈 哈哈哈 嘿嘿 嗯嗯 噢噢 哦哦 谢谢 没事 没关系 对呀 是啊 对了'
).split(/\s+/u));

// ICU 有时把“卖家”“摊主”拆成两个单字。先保留词典里的整词，再切分其余正文。
// 等价词只作低权重的匹配证据，同组不会叠加次数。
const groups = [['缎带','丝带'],['卖家','摊主','卖方']];
const aliases = new Map(groups.flatMap(group => group.map(word => [word,group[0]])));
const dictionary = new RegExp('('+[...aliases.keys()].join('|')+')','gu');
export const canonical = word => aliases.get(word) ?? word;

export function cleanText(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase()
    .replace(/(?:\[|【)\s*(?:cq:[^\]】]*|(?:表情|图片|动图|语音|视频|动画表情|贴纸|文件|face|image|emoji)(?:\s*[:#,_-]?\s*\d+|\s*:[^\]】]*)?)\s*(?:\]|】)/gu,' ');
}

export function terms(value) {
  const result = [];
  for (const part of cleanText(value).split(dictionary)) {
    if (!part) continue;
    if (aliases.has(part)) { result.push(part); continue; }
    for (const {segment, isWordLike} of segmenter.segment(part)) {
      if (!isWordLike || [...segment].length < 2 || !/\p{L}/u.test(segment) ||
          stopWords.has(segment) || /^[嗯啊哈嘿哦噢呵啦]+$/u.test(segment)) continue;
      result.push(segment);
    }
  }
  return result;
}

export const tokens = value => new Set(terms(value));
