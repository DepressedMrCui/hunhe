import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';

const runFile = promisify(execFile);
const STAGES = ['window', 'types', 'items', 'stories', 'validate', 'done'];

const DEFAULT_PROMPTS = {
  window: '确认生成窗口：从明天起 31 天，保留今天原样；跨月自然延伸。只做窗口，不改任何日期。',
  types: '按自然周排七类日型。硬规则：高压日次日只能休息/摸鱼；普通日最多连 2 天；每周休息类不少于下限；非休息类每种每周最多一次。同种子同结果。先审阅 31 天日型，再保存。',
  items: '日型确定后，逐天生成 11～16 段 items：5:00–24:00 连续覆盖、至少两顿正餐、细节具体；affect 按日型固定表。先审阅时段，再保存。',
  stories: 'items 确认后挂 stories：每天 2～4 条，时间落在 item 区间内，同日间隔 ≥60 分钟；单日/周/月配额超限只降档不删件。先审阅故事，再保存。',
  validate: '只做三道校验：逐天 validateDay、六条日程规则、数值平衡；任何一道不过就整体不写盘。审阅校验结果后再提交。',
};

function tomorrow(date) {
  const d = new Date(Date.parse(String(date) + 'T00:00:00Z') + 86_400_000);
  return d.toISOString().slice(0, 10);
}

export function openScheduleWizard({ stateDir, store, activate, lifeSettings, liveDate }) {
  const file = join(stateDir, 'schedule-wizard.json');
  const out = join(stateDir, 'schedule-wizard.life.json');
  const cli = String(process.env.COMPANION_GEN_MONTH_CLI ?? '').trim();
  const read = () => {
    try {
      const value = JSON.parse(readFileSync(file, 'utf8'));
      if (value && typeof value === 'object' && STAGES.includes(value.stage)) return value;
    } catch { /* 首次打开 */ }
    return null;
  };
  const write = value => {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
  };
  const fresh = () => {
    const start = tomorrow(liveDate?.() ?? new Date().toISOString().slice(0, 10));
    return {
      stage: 'window', start, days: 31, preserve: liveDate?.() ?? '',
      prompts: { ...DEFAULT_PROMPTS }, daysData: null,
      types: null, items: null, stories: null, validation: null,
      validationText: '', updatedAt: Date.now(), committedRevision: null,
    };
  };
  const state = () => read() ?? fresh();
  const publicState = value => ({
    stage: value.stage, start: value.start, days: value.days, preserve: value.preserve,
    prompts: value.prompts, types: value.types, items: value.items,
    stories: value.stories, validation: value.validation,
    validationText: value.validationText, committedRevision: value.committedRevision,
    updatedAt: value.updatedAt,
  });

  async function generate(force = false) {
    if (!force && state().daysData) return state();
    const current = state();
    if (!cli) throw new Error('未配置参考生成器：设置环境变量 COMPANION_GEN_MONTH_CLI 指向 gen-month.mjs');
    if (!existsSync(cli)) throw new Error('找不到参考生成器：' + cli);
    let stdout = '', stderr = '';
    try {
      const result = await runFile(process.execPath, [cli, '--dry-run', '--start=' + current.start,
        '--days=' + current.days, '--out=' + out], {
        cwd: dirname(cli), timeout: 180_000, maxBuffer: 32 * 1024 * 1024,
      });
      stdout = result.stdout; stderr = result.stderr;
    } catch (error) {
      throw new Error('参考生成器失败：' + String(error?.stderr || error?.message || error).slice(-1200));
    }
    let life;
    try { life = JSON.parse(readFileSync(out, 'utf8')); }
    catch { throw new Error('参考生成器没有产出可读的 life JSON'); }
    const dateOf = date => life.dates?.[date] ?? null;
    const dates = [];
    for (let i=0;i<current.days;i++) {
      const date = new Date(Date.parse(current.start + 'T00:00:00Z') + i*86_400_000).toISOString().slice(0,10);
      const day = dateOf(date);
      if (day) dates.push({ ...day, date });
    }
    if (!dates.length) throw new Error('参考生成器没有生成任何日期');
    const types = dates.map(day => ({ date:day.date, type:day.dayType?.name ?? '', mood:day.mood ?? '', affect:day.affect ?? null }));
    const items = dates.map(day => ({ date:day.date, type:day.dayType?.name ?? '', count:day.items?.length ?? 0, items:day.items ?? [] }));
    const stories = dates.map(day => ({ date:day.date, type:day.dayType?.name ?? '',
      count:day.stories?.length ?? 0, stories:day.stories ?? [] }));
    const validationLines = String(stdout).split(/\r?\n/u).filter(line => /^(PASS|FAIL)\s/u.test(line));
    const validation = { pass: !validationLines.some(line => line.startsWith('FAIL')),
      checks: validationLines, at: Date.now() };
    const next = { ...current, daysData: dates, types, items, stories, validation,
      validationText: String(stdout).split(/\r?\n/u).slice(-40).join('\n'), updatedAt: Date.now() };
    write(next);
    return next;
  }

  async function action(input = {}) {
    const current = state();
    const act = String(input.action ?? '');
    if (act === 'reset') {
      const next = fresh(); write(next); return publicState(next);
    }
    if (act === 'generate') {
      const next = await generate(input.force === true);
      return publicState(next);
    }
    if (act === 'save') {
      const prompts = { ...current.prompts, ...(input.prompts && typeof input.prompts === 'object' ? input.prompts : {}) };
      const expected = current.stage;
      if (expected === 'window') {
        const next = { ...current, stage:'types', prompts, start: current.start, updatedAt:Date.now() };
        write(next); return publicState(next);
      }
      if (expected === 'types') {
        if (!current.types?.length) throw new Error('还没有日型结果，先生成');
        const next = { ...current, stage:'items', prompts, updatedAt:Date.now() };
        write(next); return publicState(next);
      }
      if (expected === 'items') {
        if (!current.items?.length) throw new Error('还没有时段结果，先生成');
        const next = { ...current, stage:'stories', prompts, updatedAt:Date.now() };
        write(next); return publicState(next);
      }
      if (expected === 'stories') {
        if (!current.stories?.length) throw new Error('还没有故事结果，先生成');
        const next = { ...current, stage:'validate', prompts, updatedAt:Date.now() };
        write(next); return publicState(next);
      }
      throw new Error('当前阶段不能保存：' + expected);
    }
    if (act === 'validate') {
      if (!current.validation) await generate(true);
      const next = state();
      if (!next.validation?.pass) throw new Error('校验未通过，不能提交；请回到生成阶段调整');
      const final = { ...next, stage:'validate', updatedAt:Date.now() };
      write(final); return publicState(final);
    }
    if (act === 'commit') {
      const next = state();
      if (!next.daysData?.length) throw new Error('没有可提交的日程');
      if (!next.validation?.pass) throw new Error('校验未通过，不能写盘');
      const effective = store.effective();
      const dates = { ...(effective.dates ?? {}) };
      for (const day of next.daysData) dates[day.date] = day;
      const value = lifeSettings({ ...effective, dates }, effective);
      const folder = join(stateDir, 'backups', 'schedule-regen-' + Date.now());
      mkdirSync(folder, { recursive:true });
      copyFileSync(file, join(folder, 'wizard.before.json'));
      writeFileSync(join(folder, 'settings.before.json'), JSON.stringify(effective, null, 2), 'utf8');
      const revision = store.update('life', store.revision('life'), value, activate);
      const done = { ...next, stage:'done', committedRevision:revision, updatedAt:Date.now() };
      write(done);
      return publicState(done);
    }
    if (act === 'updatePrompt') {
      const prompts = { ...current.prompts, ...(input.prompts ?? {}) };
      const next = { ...current, prompts, updatedAt:Date.now() };
      write(next); return publicState(next);
    }
    throw new Error('未知操作：' + act);
  }

  return { state: () => publicState(state()), reset: () => action({ action:'reset' }),
    generate: () => action({ action:'generate' }), action };
}
