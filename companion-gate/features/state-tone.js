import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { BOND_STAGES, stageMeta } from '../providers/owner-bond.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const BUILTIN_TONE_PACKS_DIR = join(__dirname, '..', 'data', 'tone-packs');
export const DEFAULT_TONE_PACK_ID = 'tsundere';

// 心情/精力的三档状态：显示词、回话语气、行动倾向共用同一套阈值。
// 40/80 与旧的「疲惫/一般/良好/充沛」分界对齐：<40 低档，40–79 中档，>=80 高档。
export const MOOD_TIERS = Object.freeze({ low: 39, high: 80 });
export const ENERGY_TIERS = Object.freeze({ low: 39, high: 80 });

export const CELL_KEYS = Object.freeze([
  'low:low', 'low:normal', 'low:high',
  'normal:low', 'normal:normal', 'normal:high',
  'high:low', 'high:normal', 'high:high',
]);

const valid = (value) => (Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : null);

export function moodTier(points) {
  const value = valid(points);
  if (value === null) return null;
  return value <= MOOD_TIERS.low ? { key: 'low', label: '低落' }
    : value < MOOD_TIERS.high ? { key: 'normal', label: '正常' }
      : { key: 'high', label: '亢奋' };
}

export function energyTier(points) {
  const value = valid(points);
  if (value === null) return null;
  return value <= ENERGY_TIERS.low ? { key: 'low', label: '疲惫' }
    : value < ENERGY_TIERS.high ? { key: 'normal', label: '正常' }
      : { key: 'high', label: '旺盛' };
}

function safePackId(id) {
  const clean = String(id ?? '').trim().toLowerCase();
  return /^[a-z0-9][a-z0-9_-]{0,39}$/u.test(clean) ? clean : '';
}

function readJsonFile(file) {
  try {
    if (!existsSync(file)) return null;
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function customPacksDir(stateDir) {
  return stateDir ? join(stateDir, 'tone-packs') : '';
}

// 列出所有内置 + 用户自定义性格九宫格包（同名时用户覆盖优先）
export function listTonePacks({ stateDir = '' } = {}) {
  const byId = new Map();
  const scan = (dir, source) => {
    if (!dir || !existsSync(dir)) return;
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.json')) continue;
      const pack = readJsonFile(join(dir, file));
      if (!pack?.id || !pack?.stages) continue;
      byId.set(pack.id, {
        id: pack.id,
        name: pack.name || pack.id,
        description: pack.description || '',
        coreDrive: pack.coreDrive || '',
        source,
      });
    }
  };
  scan(BUILTIN_TONE_PACKS_DIR, 'builtin');
  scan(customPacksDir(stateDir), 'custom');
  return [...byId.values()].sort((a, b) => {
    const order = { tsundere: 1, gentle: 2, possessive: 3 };
    return (order[a.id] ?? 99) - (order[b.id] ?? 99) || a.id.localeCompare(b.id);
  });
}

// 加载完整性格包（自动优先读取 stateDir 下的用户自定义版本，回退内置包，再回退 tsundere）
export function loadTonePack(packId = DEFAULT_TONE_PACK_ID, { stateDir = '' } = {}) {
  const id = safePackId(packId) || DEFAULT_TONE_PACK_ID;
  const cDir = customPacksDir(stateDir);
  const candidates = [
    ...(cDir ? [join(cDir, `${id}.json`)] : []),
    join(BUILTIN_TONE_PACKS_DIR, `${id}.json`),
    ...(id !== DEFAULT_TONE_PACK_ID ? [join(BUILTIN_TONE_PACKS_DIR, `${DEFAULT_TONE_PACK_ID}.json`)] : []),
  ];
  for (const file of candidates) {
    const parsed = readJsonFile(file);
    if (parsed && parsed.stages) return parsed;
  }
  return null;
}

// 保存单个格位或整个性格包的自定义修改到 stateDir/tone-packs/<id>.json（不修改插件内置源文件）
export function saveTonePackCell({ stateDir, packId, stage, cellKey, patch }) {
  if (!stateDir) throw new Error('stateDir required');
  const id = safePackId(packId) || DEFAULT_TONE_PACK_ID;
  const stageKey = String(Math.max(1, Math.min(5, Math.trunc(Number(stage) || 1))));
  if (!CELL_KEYS.includes(cellKey)) throw new Error('无效的九宫格坐标：' + cellKey);
  const base = loadTonePack(id, { stateDir });
  if (!base) throw new Error('找不到性格包：' + id);
  const next = JSON.parse(JSON.stringify(base));
  if (!next.stages[stageKey]) throw new Error('无效阶段：' + stageKey);
  const curCell = next.stages[stageKey].cells?.[cellKey] ?? {};
  const cleanStr = (v, max) => String(v ?? '').trim().slice(0, max);
  const stickers = Array.isArray(patch?.stickers)
    ? patch.stickers.map((s) => String(s ?? '').trim()).filter(Boolean).slice(0, 6)
    : (curCell.stickers ?? []);
  next.stages[stageKey].cells[cellKey] = {
    name: patch?.name !== undefined ? cleanStr(patch.name, 40) : (curCell.name ?? ''),
    subtitle: patch?.subtitle !== undefined ? cleanStr(patch.subtitle, 80) : (curCell.subtitle ?? ''),
    want: patch?.want !== undefined ? cleanStr(patch.want, 260) : (curCell.want ?? ''),
    transform: patch?.transform !== undefined ? cleanStr(patch.transform, 260) : (curCell.transform ?? ''),
    avoid: patch?.avoid !== undefined ? cleanStr(patch.avoid, 260) : (curCell.avoid ?? ''),
    do: patch?.do !== undefined ? cleanStr(patch.do, 300) : (curCell.do ?? ''),
    say: patch?.say !== undefined ? cleanStr(patch.say, 360) : (curCell.say ?? ''),
    stickers,
  };
  const dir = customPacksDir(stateDir);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${id}.json`);
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
  renameSync(tmp, file);
  return next;
}

export function toneGridForStage(stage = 2, packId = DEFAULT_TONE_PACK_ID, { stateDir = '' } = {}) {
  const meta = stageMeta(stage);
  const pack = loadTonePack(packId, { stateDir });
  const stageBlock = pack?.stages?.[String(meta.stage)] ?? pack?.stages?.['2'] ?? null;
  return {
    packId: pack?.id ?? DEFAULT_TONE_PACK_ID,
    packName: pack?.name ?? '傲娇',
    coreDrive: pack?.coreDrive ?? '',
    stage: meta.stage,
    meta,
    stageTitle: stageBlock?.stageTitle ?? meta.name,
    intimacyRule: stageBlock?.intimacyRule ?? meta.intimacyRule,
    allowedStickers: stageBlock?.allowedStickers ?? [],
    forbiddenStickers: stageBlock?.forbiddenStickers ?? [],
    cells: stageBlock?.cells ?? {},
  };
}

function cellOf(moodKey, energyKey, stage = 2, packId = DEFAULT_TONE_PACK_ID, opts = {}) {
  const { cells } = toneGridForStage(stage, packId, opts);
  return cells[moodKey + ':' + energyKey] ?? null;
}

function formatCellPromptLine(key, cell) {
  const [m, e] = key.split(':');
  const mood = m === 'low' ? '低落' : m === 'high' ? '亢奋' : '正常';
  const energy = e === 'low' ? '疲惫' : e === 'high' ? '旺盛' : '正常';
  const header = `### ${mood} + ${energy}｜${cell.name}${cell.subtitle ? `（${cell.subtitle}）` : ''}`;
  const stickerLine = Array.isArray(cell.stickers) && cell.stickers.length
    ? `推荐表情（qq_send_sticker_file，偶发单发）：${cell.stickers.map((s) => `[表情: ${s}]`).join(' / ')}`
    : '推荐表情：本格尽量纯文字，不主动发表情。';
  return [
    header,
    `- 想（需求→转化→雷点）：底层渴望：${cell.want}；性格转化：${cell.transform}；雷点：${cell.avoid}`,
    `- 做：${cell.do}`,
    `- 说：${cell.say}`,
    `- 表情引导：${stickerLine}`,
  ].join('\n');
}

const EXPRESSION_BOUNDARIES = [
  '【通用表达硬边界】',
  '- 这里的“对方”按当前会话判断：私聊是主人，群聊是当前说话的人/群友；不要把群友当主人。',
  '- 雷点只触发心理防御或情绪波动，不等于对方有恶意；绝不翻旧账、不恶意人身攻击、不把“不理你了”当控制筹码。',
  '- 严格按照【当前性格九宫格】的“底层渴望 → 性格转化 → 做 → 说”四步映射执行，禁止脱离当前性格或越过当前好感阶段提前粘人/疏远。',
  '- 表情包使用：优先按当前格位的推荐表情调用 `qq_send_sticker_file`（本地角色表情包），严格遵守本阶段禁发表情列表；表情必须单独一条发送、不刷屏、普通事务接话不硬发。',
  '- 正文严禁提及好感分数、“Stage X”、性格包名或九宫格格位名。',
];

export function toneSystemForStage(stage = 2, packId = DEFAULT_TONE_PACK_ID, opts = {}) {
  const grid = toneGridForStage(stage, packId, opts);
  const rows = CELL_KEYS
    .map((key) => (grid.cells[key] ? formatCellPromptLine(key, grid.cells[key]) : ''))
    .filter(Boolean);
  const stickerPolicy = [
    grid.allowedStickers.length ? `本阶段允许使用的本地表情包：${grid.allowedStickers.join('、')}` : '',
    grid.forbiddenStickers.length ? `本阶段严禁使用的亲密/越界表情包：${grid.forbiddenStickers.join('、')}` : '',
  ].filter(Boolean).join('；');

  return [
    `【当前性格底色】${grid.packName}`,
    grid.coreDrive ? `核心心理驱动：${grid.coreDrive}` : '',
    `【当前长期关系阶段】Stage ${grid.stage} · ${grid.stageTitle}`,
    grid.intimacyRule,
    ...(stickerPolicy ? [`【本阶段表情包尺度】${stickerPolicy}`] : []),
    '',
    `【状态九宫格（${grid.packName} · Stage ${grid.stage} 完整心理映射字典）】`,
    '说明：心情分三档（低落 / 正常 / 亢奋），精力分三档（疲惫 / 正常 / 旺盛）。每轮先按当前格位的「底层渴望 → 性格转化」确定内心活动，再严格按「做」和「说（字数、句式、禁用项与示范口吻）」组织回复。',
    ...rows,
    '',
    ...EXPRESSION_BOUNDARIES,
  ].filter(Boolean).join('\n');
}

export function replyDirective(mood, energy, stage = 2, packId = DEFAULT_TONE_PACK_ID, opts = {}) {
  const m = moodTier(mood), e = energyTier(energy);
  if (!m || !e) return '';
  const grid = toneGridForStage(stage, packId, opts);
  const cell = cellOf(m.key, e.key, grid.stage, grid.packId, opts);
  const moodPoints = valid(mood), energyPoints = valid(energy);
  const stickerHint = cell?.stickers?.length
    ? `推荐表情（可选偶发 1 张，单独发送）：${cell.stickers.map((s) => `[表情: ${s}]`).join(' / ')}`
    : '本格建议纯文字回应，不强行发表情';
  return [
    '【本轮回话规则（动态锁定）】',
    grid.coreDrive ? '核心心理驱动：'+grid.coreDrive : '',
    grid.intimacyRule ? '本阶段边界：'+grid.intimacyRule : '',
    `当前性格与阶段：${grid.packName} ｜ Stage ${grid.stage} · ${grid.stageTitle}（严守本阶段亲密尺度，正文绝不提分数/阶段/性格名）`,
    `当前状态：心情 ${moodPoints}（${m.label}） × 精力 ${energyPoints}（${e.label}）`,
    `锁定格位：${cell?.name ?? '日常基准'}${cell?.subtitle ? `（${cell.subtitle}）` : ''}`,
    ...(cell ? [
      `1. 底层需求：${cell.want}`,
      `2. 性格转化（关键）：${cell.transform}`,
      `3. 本格雷点：${cell.avoid}`,
      `4. 行为规范：${cell.do}`,
      `5. 话术与硬约束：${cell.say}`,
      `6. 表情引导：${stickerHint}${grid.forbiddenStickers.length ? `（本阶段禁用：${grid.forbiddenStickers.join('、')}）` : ''}`,
    ] : []),
    '执行要求：先在心里走完「需求 → 性格转化 → 动作 → 话术」四步，再用自然口语发出去；非「亢奋 + 旺盛」格位绝不连发刷屏，一句话能说完不拆句。',
  ].join('\n');
}

// 语音九宫格：精力决定语速，心情决定音调；阈值与上面的回话九宫格共用。
export const VOICE_RATE = Object.freeze({ high: -8, normal: -20, low: -35 });
export const VOICE_STYLE = Object.freeze({
  high: '轻松自然的日常口吻，音调偏高，声音明亮上扬',
  normal: '轻松自然的日常口吻，音调正常',
  low: '轻松自然的日常口吻，音调偏低，声音低沉',
});

export function voiceProfile(mood, energy) {
  const m = moodTier(mood), e = energyTier(energy);
  if (!m || !e) return null;
  return { moodBand: m.key, energyBand: e.key, rate: VOICE_RATE[e.key], style: VOICE_STYLE[m.key] };
}

export function voiceNote(mood, energy) {
  const m = moodTier(mood), e = energyTier(energy);
  if (!m || !e) return '';
  const rate = { high: '偏快', normal: '正常', low: '偏慢' }[e.key];
  const pitch = { high: '偏高', normal: '正常', low: '偏低' }[m.key];
  return '语音表现：语速' + rate + '、音调' + pitch +
    '（语速快就多说几个字；音调高别用尖叫、拔高、夸张感叹这种会破音的词）';
}

// 兼容旧调用与静态预览
export function getAllStageGrids(packId = DEFAULT_TONE_PACK_ID, opts = {}) {
  const pack = loadTonePack(packId, opts);
  const out = {};
  for (let s = 1; s <= 5; s++) {
    out[s] = pack?.stages?.[String(s)]?.cells ?? {};
  }
  return out;
}

export const toneDirective = replyDirective;
export const STAGE_TONE_GRIDS = new Proxy({}, {
  get(_t, prop) {
    const num = Number(prop);
    if (num >= 1 && num <= 5) return toneGridForStage(num, DEFAULT_TONE_PACK_ID).cells;
    return undefined;
  },
  ownKeys() { return ['1', '2', '3', '4', '5']; },
  getOwnPropertyDescriptor(_t, prop) {
    if (['1', '2', '3', '4', '5'].includes(String(prop))) {
      return { enumerable: true, configurable: true, value: toneGridForStage(Number(prop), DEFAULT_TONE_PACK_ID).cells };
    }
    return undefined;
  },
});
export const toneSystem = toneSystemForStage(2, DEFAULT_TONE_PACK_ID);
export { BOND_STAGES };
