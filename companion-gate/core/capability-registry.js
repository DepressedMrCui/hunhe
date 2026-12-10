// data/capabilities.json 的薄加载层：校验交给纯函数 compileCapabilities。
// 按 mtime + size 缓存，编辑注册表后无需重启即可在下次调用时生效。
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compileCapabilities } from './capability-router.js';

const bundledFile = fileURLToPath(new URL('../data/capabilities.json', import.meta.url));
let cache = { file:null, mtime:-1, size:-1, registry:null };

export function capabilitiesFile() {
  return bundledFile;
}

export function loadCapabilities(file = bundledFile) {
  const stat = statSync(file);
  if (cache.registry && cache.file === file && cache.mtime === stat.mtimeMs && cache.size === stat.size)
    return cache.registry;
  const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''));
  cache = { file, mtime:stat.mtimeMs, size:stat.size, registry:compileCapabilities(raw) };
  return cache.registry;
}
