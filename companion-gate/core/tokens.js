// 公共分词：中文按 2/3 字片段切分，英文/数字保留整词，并剔除高频虚词。
// 原实现位于 providers/whale.js，抽到 core 后由记忆召回和能力路由共用。
const stopWords = new Set(['什么','我们','你们','怎么','今天','记得','还记','的是','时候','可以','现在','以前']);

export function tokens(text) {
  const result = new Set();
  for (const [word] of text.normalize('NFKC').toLowerCase().matchAll(/[\p{Script=Han}]+|[a-z0-9]+/gu)) {
    if (/^[a-z0-9]+$/.test(word)) { result.add(word); continue; }
    for (const n of [2, 3]) for (let i = 0; i <= word.length - n; i++) {
      const key = word.slice(i, i + n);
      if (!stopWords.has(key)) result.add(key);
    }
  }
  return result;
}

export { stopWords };
