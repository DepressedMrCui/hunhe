import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const TARGET = join(homedir(), '.gemini', 'config', 'plugins', 'companion-gate');

const include = [
  'plugin.json',
  'hooks.json',
  'mcp_config.json',
  'package.json',
  'package-lock.json',
  'LICENSE',
  'THIRD_PARTY_NOTICES.md',
  'README.md',
  'assets',
  'companion-gate',
  'runtime',
  'hooks',
  'mcp',
  'sidecars',
  'node_modules',
];

mkdirSync(TARGET, { recursive: true });

for (const rel of include) {
  const src = join(ROOT, rel);
  if (!existsSync(src)) continue;
  cpSync(src, join(TARGET, rel), {
    recursive: true,
    force: true,
    filter: (p) => !p.includes('SoulCoreData') && !p.includes('_tmp_out'),
  });
}

console.log(`Deployed companion-gate (SoulCore 0.2.23-ag.1) to ${TARGET}`);
