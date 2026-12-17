export const associationMax = 3;
export const associationRuleChars = 4000;
export const defaultAssociationRules = [
  '落汤鸡、雨里跑回来 -> 雨伞、忘带伞、伞落在、避雨',
  '借来的那本送回去、借来的书送回去 -> 还书、借书',
  '车发时刻推迟、班车延后 -> 列车改期、发车时间',
].join('\n');

const normalize = text => text.normalize('NFKC').toLowerCase().trim();
const cueLimit = 6;
const wordChar = /[a-z0-9]/u;

export function parseAssociationRules(value) {
  if (typeof value !== 'string' || [...value].length > associationRuleChars)
    throw new TypeError('联想词表最长 ' + associationRuleChars + ' 字');
  const lines = normalize(value).split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  if (lines.length > 40) throw new TypeError('联想词表最多 40 行');
  return lines.map((line, index) => {
    const parts = line.split('->').map(part => part.trim());
    const groups = parts.map(part => [...new Set(part.split(/[、,]/u).map(term => term.trim()))]);
    if (groups.length !== 2 || groups.some(terms => terms.length > cueLimit ||
      terms.some(term => [...term].length < 2 || [...term].length > 32 || !/[\p{L}\p{N}]/u.test(term))))
      throw new TypeError('联想词表第 ' + (index + 1) + ' 条须用「线索 -> 检索词」，每侧最多 6 个 2–32 字的词组');
    const [aliases, cues] = groups;
    return { aliases, cues };
  });
}

function containsPhrase(text, phrase) {
  for (let start = text.indexOf(phrase); start !== -1; start = text.indexOf(phrase, start + 1)) {
    const left = start > 0 && wordChar.test(phrase[0]) && wordChar.test(text[start - 1]);
    const end = start + phrase.length;
    const right = end < text.length && wordChar.test(phrase.at(-1)) && wordChar.test(text[end]);
    if (!left && !right) return true;
  }
  return false;
}

export function recallCues(queries, rules) {
  const texts = queries.map(normalize);
  const found = new Set();
  for (const { aliases, cues } of rules) {
    if (!texts.some(text => aliases.some(alias => containsPhrase(text, alias)))) continue;
    for (const cue of cues) {
      found.add(cue);
      if (found.size === cueLimit) return [...found];
    }
  }
  return [...found];
}

const rank = { normal:0, important:1, core:2, frozen:3 };

export function associationMatches(records, cues, limit) {
  const matches = [];
  for (const record of new Map(records.map(row => [row.id,row])).values()) {
    const tags = Array.isArray(record.tags) ? record.tags : [];
    const exactTags = new Set(tags.filter(tag => typeof tag === 'string').map(normalize));
    const text = normalize(record.text);
    const matchedCues = cues.filter(cue => exactTags.has(cue) || containsPhrase(text, cue));
    if (!matchedCues.length) continue;
    const baseLevel = ['core','important'].includes(record.level) ? record.level : 'normal';
    const level = record.frozen === true ? 'frozen' : baseLevel;
    const tagCount = matchedCues.filter(cue => exactTags.has(cue)).length;
    matches.push({ record, level, matchedCues, tagCount });
  }
  return matches.sort((a,b) => rank[b.level] - rank[a.level] || b.tagCount - a.tagCount ||
    b.matchedCues.length - a.matchedCues.length || a.record.id.localeCompare(b.record.id)).slice(0,limit);
}
