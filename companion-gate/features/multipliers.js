// 全局数值乘数：gain 只作用于正向 delta，loss 只作用于负向 delta。
//
// 约定（改之前先读）：
// - 1.0 是基准；默认值下 scaleDelta() 原样返回，保证与迁移前的数值逐点一致。
// - 0 不缩放；正负号只看传入的 delta 本身，同一处 delta 不会同时乘两个乘数。
// - 只有乘数不是 1 时才四舍五入到整数点；调用方再做自己的 clamp（单条 / 单日 / 0–100）。
// - 乘数可以在每次结算时从配置读取（openLife/openWrites/openPressure 都接受函数源）。
export const multiplierStep = 0.05;
export const multiplierMin = 0;
export const multiplierMax = 3;
export const defaultMultipliers = Object.freeze({gain:1,loss:1});

const round2 = value => Math.round(value * 100) / 100;

export function normalizeMultipliers(value = defaultMultipliers) {
  if (value === undefined || value === null) return {...defaultMultipliers};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('乘数配置须为对象');
  const next = {...defaultMultipliers};
  for (const key of ['gain','loss']) {
    if (value[key] === undefined) continue;
    const number = value[key];
    if (!Number.isFinite(number) || number < multiplierMin || number > multiplierMax)
      throw new Error('乘数 ' + key + ' 须为 ' + multiplierMin + '~' + multiplierMax + ' 的数字');
    const steps = number / multiplierStep;
    if (Math.abs(steps - Math.round(steps)) > 1e-6)
      throw new Error('乘数 ' + key + ' 必须按 ' + multiplierStep + ' 步进');
    next[key] = round2(number);
  }
  return next;
}

export function multiplierFor(delta, multipliers = defaultMultipliers) {
  if (!Number.isFinite(delta) || delta === 0) return 1;
  const factor = delta > 0 ? multipliers?.gain : multipliers?.loss;
  return Number.isFinite(factor) ? factor : 1; // 缺键/脏值时按基准 1.0 处理
}

// 结算一处 delta：按符号选乘数，非 1 时四舍五入到整数点，0 保持 0。
export function scaleDelta(delta, multipliers = defaultMultipliers) {
  if (!Number.isFinite(delta) || delta === 0) return 0;
  const factor = multiplierFor(delta, multipliers);
  const scaled = factor === 1 ? delta : Math.round(delta * factor);
  return scaled === 0 ? 0 : scaled; // 避免 -0 泄漏到严格比较/序列化
}

// 先按乘数结算成整数点，再 clamp；用于需要显式上下限的调用点。
export function settleDelta(delta, multipliers = defaultMultipliers, min = -Infinity, max = Infinity) {
  const scaled = Math.max(min, Math.min(max, scaleDelta(delta, multipliers)));
  return scaled === 0 ? 0 : scaled;
}

// 配置源可以是对象，也可以是每次结算时读取配置的函数（面板保存后无需重启）。
export function readMultipliers(source = defaultMultipliers) {
  try {
    return normalizeMultipliers(typeof source === 'function' ? source() : source);
  } catch {
    return {...defaultMultipliers};
  }
}
