// 能力路由使用独立的片段匹配，保持原短语和否定窗口语义。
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
