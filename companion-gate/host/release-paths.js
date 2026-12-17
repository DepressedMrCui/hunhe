// 发行目录布局下的默认路径解析。
//
// 目的：把原先写死在代码里的本机绝对路径（作者机器上的 D:/... ）换成
// 「相对发行目录推导 + 环境变量覆盖」，让别人解压后不用改代码就能跑。
//
// 约定布局：
//   <发行目录>/
//     companion-gate/     本插件（本文件位于 companion-gate/host/）
//     bridge/             QQ 桥
//     tts/                豆包 TTS shim
//     config/             配置模板
//
// 覆盖方式：SURFCORE_ROOT 指向 bridge 目录；其余路径都由它推导。
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)); // <发行目录>/companion-gate/host

/** 插件包根：<发行目录>/companion-gate */
export const PACKAGE_ROOT = resolve(HERE, '..');

/** 发行目录根：包含 companion-gate / bridge / tts / config 的那一层 */
export const RELEASE_ROOT = resolve(PACKAGE_ROOT, '..');

/** 发行目录内的某个路径。 */
export function releasePath(...parts) {
  return join(RELEASE_ROOT, ...parts);
}

/** 桥（SurfCore 派生的 QQ 桥）的根目录；SURFCORE_ROOT 优先。 */
export function surfcoreRoot() {
  const fromEnv = String(process.env.COMPANION_BRIDGE_ROOT ?? process.env.SURFCORE_ROOT ?? '').trim();
  if (fromEnv) return resolve(fromEnv);
  return releasePath('bridge');
}
