// ── 交给 DSH 的返回值必须先变成“无损 JSON” ───────────────────────────────
// DSH 0.2.2-rc.5 的 @deepseek-ai/dsh-tools 在提交工具结果前会调用
// @deepseek-ai/dsh-util-values#snapshotJsonValue 拍一份快照；快照失败时工具直接报
//   tool "xxx" returned invalid output: value is not lossless JSON
// 它比 JSON.stringify 严格：undefined 属性、Date/Map/Set、BigInt、NaN/Infinity/-0、
// 函数/Symbol、循环引用都会被判成“有损”。providers/creation.js 的 publicJob() 会显式
// 写出 error/progress/assetId 等 undefined 字段，真实 submit 因此必然踩中。
//
// 这里只处理“要交出去的返回值”，providers/creation.js 内部的 job 对象保持原样（不改写、
// 不冻结），所以落盘的账本仍是原来的形状。规则：
//   undefined / 函数 / Symbol → 丢弃（对象属性）或 null（数组元素）
//   NaN / Infinity / -0       → null / null / 0
//   Date                      → ISO 字符串（选 ISO 而不是毫秒数：日志/面板直接可读，
//                               且与 state-core 的 at 字段口径一致）
//   BigInt                    → 十进制字符串（JSON 没有 BigInt 类型）
//   Map                       → 普通对象（键转 String），Set → 数组
//   循环引用                  → "[circular]"（只认祖先链；同一对象被多处引用但不成环时
//                               每个位置都完整展开，不会误判成循环）
// 返回的对象用 defineProperty 写键，避免 "__proto__" 之类键污染原型。
export const circularMarker = '[circular]';

const define = (target, key, value) => {
  Object.defineProperty(target, key, {
    value, enumerable:true, writable:true, configurable:true,
  });
};

export function jsonSafe(value, ancestors = new Set()) {
  if (value === null) return null;
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value;
    case 'number':
      // DSH 的 snapshotJsonValue 明确拒绝 -0（JSON 往返会变成 0），这里先归一。
      return Number.isFinite(value) ? (Object.is(value, -0) ? 0 : value) : null;
    case 'bigint':
      return value.toString();
    case 'undefined':
    case 'function':
    case 'symbol':
      return undefined;
    default:
      break;
  }
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (value instanceof Map) {
    const out = {};
    for (const [key, item] of value) {
      const safe = jsonSafe(item, ancestors);
      if (safe !== undefined) define(out, String(key), safe);
    }
    return out;
  }
  if (value instanceof Set) {
    const out = [];
    for (const item of value) {
      const safe = jsonSafe(item, ancestors);
      out.push(safe === undefined ? null : safe);
    }
    return out;
  }
  if (ancestors.has(value)) return circularMarker;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const out = new Array(value.length);
      for (let index = 0; index < value.length; index++) {
        const safe = jsonSafe(value[index], ancestors);
        out[index] = safe === undefined ? null : safe;
      }
      return out;
    }
    const out = {};
    for (const key of Object.keys(value)) {
      const safe = jsonSafe(value[key], ancestors);
      if (safe !== undefined) define(out, key, safe);
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}
