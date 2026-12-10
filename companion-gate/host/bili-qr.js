// B站扫码登录入口 —— 0.1.0 未随包分发扫码实现，这里只保留接口形状。
//
// 历史：本模块曾默认加载剥离包里的 Edge-CDP 扫码实现（bridge/plugins/surfcore/lib/bili-qr-login.mjs）。
// 0.1.0 已整体摘除该插件，B 站能力不在本版范围内，因此默认没有可用实现：
// 调用方会拿到一条明确的 503 级错误，而不是「模块找不到」的堆栈。
// 自行实现时，用 BILI_QR_MODULE 指向一个导出 startQrLogin/pollQrLogin/cancelQrLogin 的模块即可。
import { pathToFileURL } from 'node:url';

const NOT_INSTALLED = 'B站扫码未安装：0.1.0 不包含扫码实现；如需接入，请设置 BILI_QR_MODULE 指向你的实现模块';

export function openBiliQr({ modulePath = process.env.BILI_QR_MODULE || '' } = {}) {
  let loaded = null;
  const configured = () => String(modulePath ?? '').trim();

  async function load() {
    const target = configured();
    if (!target) throw Object.assign(new Error(NOT_INSTALLED), { code: 'bili_qr_unavailable', status: 503 });
    loaded ??= import(pathToFileURL(target).href).catch((error) => {
      loaded = null;
      throw Object.assign(new Error(`B站扫码模块加载失败：${target}（${error?.message ?? error}）`), {
        code: 'bili_qr_unavailable',
        status: 503,
      });
    });
    return loaded;
  }

  return {
    get available() { return !!configured(); },
    async start(options = {}) {
      const module = await load();
      return module.startQrLogin({ target: 'fish', ...options });
    },
    async poll(id) {
      const module = await load();
      if (typeof id !== 'string' || !id.trim()) throw new Error('缺少扫码会话 id');
      return module.pollQrLogin(id);
    },
    async cancel(id) {
      if (!configured()) return { ok: true };
      const module = await load();
      if (typeof id !== 'string' || !id.trim()) return { ok: true };
      return module.cancelQrLogin(id) ?? { ok: true };
    },
  };
}
