import { readFileSync } from 'node:fs';
import { schedulePreview } from '../features/schedule.js';
import { bindFeatures } from '../features/integrated.js';

const normalize = text => text.normalize('NFKC').toLowerCase().trim();

function words(values, field, allowEmpty = false) {
  if (!Array.isArray(values) || (!allowEmpty && !values.length) ||
      values.some(value => typeof value !== 'string' || !normalize(value))) {
    throw new TypeError(`规则字段 ${field} 应为有效词组`);
  }
  return values.map(normalize);
}

export function createRouter(config, features = [schedulePreview]) {
  const registry = new Map(features.map(feature => [feature.id, feature]));
  if (registry.size !== features.length) throw new Error('功能 ID 重复');
  if (!Number.isSafeInteger(config.maxChars) || config.maxChars < 0 || !Array.isArray(config.rules)) {
    throw new TypeError('请检查 maxChars 和 rules');
  }
  // Declaration order determines block priority when the budget is tight.
  const rules = config.rules.map(rule => {
    const feature = registry.get(rule.feature);
    if (!feature || typeof rule.enabled !== 'boolean' ||
        (rule.always !== true && (!Array.isArray(rule.phrases) || !rule.phrases.length))) {
      throw new TypeError(`功能或规则无效：${rule.feature}`);
    }
    return {
      feature, enabled: rule.enabled,
      always: rule.always === true, phrases: (rule.phrases ?? []).map(group => words(group, 'phrases')),
      exclude: words(rule.exclude ?? [], 'exclude', true),
    };
  });

  return function route(messages, context) {
    const texts = messages.map(message => normalize(message.text));
    const blocks = new Map();
    // Hit ids are collected per accepted block so the caller can flush recall
    // bookkeeping after search, without slowing the read path itself.
    const hits = new Set();
    let used = 0;
    for (const { feature, enabled, always, phrases, exclude } of rules) {
      if (!enabled || blocks.has(feature.id)) continue;
      const matches = texts.filter(text => !exclude.some(word => text.includes(word)) &&
        (always || phrases.some(group => group.every(word => text.includes(word)))));
      if (!matches.length) continue;
      const rendered = feature.render(matches, context);
      const body = typeof rendered === 'string' ? rendered : rendered?.text ?? '';
      const size = [...body].length + (blocks.size ? 2 : 0);
      if (!body || used + size > config.maxChars) continue;
      blocks.set(feature.id, body);
      used += size;
      for (const id of Array.isArray(rendered?.hits) ? rendered.hits : [])
        if (typeof id === 'string' && id) hits.add(id);
    }
    return { features: [...blocks.keys()], text: [...blocks.values()].join('\n\n'),
      ...(hits.size ? { hits: [...hits] } : {}) };
  };
}

export function loadRouter(features = bindFeatures({conversationKey:'private:10001'}).features) {
  const file = new URL('../rules.json', import.meta.url);
  const config = JSON.parse(readFileSync(file, 'utf8'));
  return createRouter(config, features);
}

export function openFeatures(config, recent, report) {
  const { features, life, whale } = bindFeatures(config,recent,report);
  return { route:loadRouter(features), life, whale };
}
