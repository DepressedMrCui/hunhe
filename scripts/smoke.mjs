#!/usr/bin/env node
// 本机冒烟：验证"解压后这份代码在这台机器上能起来"。
//
// 用法：
//   node scripts/smoke.mjs                 # 默认检查
//   node scripts/smoke.mjs --boot 8        # 额外把桥启动 8 秒再关掉
//
// 它做四件事：
//   1. 环境检查（Node 版本、平台）
//   2. 加载 companion-gate 的全部模块（零 npm 依赖，必须全过）
//   3. 检查 bridge 的依赖是否装好；装好了就加载 bridge/src 的全部模块
//   4. --boot：真启动一次桥，抓启动日志，超时后关掉
//
// 退出码：0 = 通过（允许"依赖没装所以跳过 bridge"），1 = 有失败。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const bootArg = argv.indexOf('--boot');
const BOOT_SECONDS = bootArg >= 0 ? Math.max(1, Number(argv[bootArg + 1]) || 8) : 0;

const failures = [];
const notes = [];
const fail = (msg) => failures.push(msg);

function walkJs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJs(full, out);
    else if (/\.(js|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const rel = (f) => path.relative(ROOT, f).replace(/\\/g, '/');

// ── 1. 环境 ────────────────────────────────────────────
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  fail(`Node ${process.versions.node} 太旧：需要 >= 22.13（companion-gate 用 node:sqlite）`);
} else {
  notes.push(`Node ${process.versions.node} · ${os.platform()} ${os.arch()}`);
}
if (process.platform !== 'win32') {
  notes.push('⚠ 非 Windows：桥只验证过 Windows，可能起不来（这里不判失败）');
}

// 把状态目录指到临时位置，避免在 ~/.dsh 里留下东西
const TMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'hn-smoke-'));
process.env.DSH_HOME = TMP_HOME;
process.env.HOMEDRIVE = TMP_HOME;
process.env.HOMEPATH = '';

// ── 2. companion-gate 全量加载（零 npm 依赖）─────────────
const cgRoot = path.join(ROOT, 'companion-gate');
const cgFiles = walkJs(cgRoot).filter((f) => !rel(f).startsWith('companion-gate/client/'));
let cgOk = 0;
for (const file of cgFiles) {
  try {
    const mod = await import(pathToFileURL(file).href);
    if (mod && typeof mod === 'object') cgOk += 1;
  } catch (error) {
    fail(`companion-gate 模块加载失败 ${rel(file)}: ${error?.message ?? error}`);
  }
}
notes.push(`companion-gate：${cgOk}/${cgFiles.length} 个模块可加载`);

// 入口导出形状检查
try {
  const entry = await import(pathToFileURL(path.join(cgRoot, 'host', 'dsh.js')).href);
  for (const key of ['name', 'apply', 'inject']) {
    if (!(key in entry)) fail(`companion-gate 入口缺少导出：${key}`);
  }
  if (entry.name !== 'companion-gate') fail(`companion-gate 入口 name 应该是 companion-gate，实际 ${entry.name}`);
} catch (error) {
  fail(`companion-gate 入口不可加载：${error?.message ?? error}`);
}

// ── 3. bridge 依赖与模块 ───────────────────────────────
const bridgeRoot = path.join(ROOT, 'bridge');
const REQUIRED_DEPS = ['js-yaml', '@snowluma/sdk'];
const missingDeps = REQUIRED_DEPS.filter((dep) => !fs.existsSync(path.join(bridgeRoot, 'node_modules', dep)));
if (missingDeps.length) {
  notes.push(`bridge 依赖未安装（缺 ${missingDeps.join(', ')}）→ 跳过 bridge 模块加载。先跑：cd bridge && pnpm install --prod`);
} else {
  // 入口脚本 import 即执行 main()，不能当模块加载；单独用 --boot 验。
  const ENTRY_POINTS = new Set(['bridge/src/bridge.js', 'bridge/src/self-test.js']);
  const bridgeFiles = walkJs(path.join(bridgeRoot, 'src'))
    .filter((file) => !ENTRY_POINTS.has(rel(file)));
  let ok = 0;
  for (const file of bridgeFiles) {
    try {
      await import(pathToFileURL(file).href);
      ok += 1;
    } catch (error) {
      fail(`bridge 模块加载失败 ${rel(file)}: ${error?.message ?? error}`);
    }
  }
  notes.push(`bridge：${ok}/${bridgeFiles.length} 个模块可加载（入口脚本用 --boot 验）`);
}

// ── 4. 真启动一次桥 ────────────────────────────────────
if (BOOT_SECONDS > 0) {
  if (missingDeps.length) {
    fail('--boot 需要 bridge 依赖已安装');
  } else {
    const cfgPath = path.join(bridgeRoot, 'config.json');
    const examplePath = path.join(bridgeRoot, 'config.example.json');
    const created = !fs.existsSync(cfgPath);
    if (created) fs.copyFileSync(examplePath, cfgPath);

    const child = spawn(process.execPath, [path.join(bridgeRoot, 'src', 'bridge.js')], {
      cwd: bridgeRoot,
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { out += d.toString(); });

    await new Promise((resolve) => {
      const timer = setTimeout(resolve, BOOT_SECONDS * 1000);
      child.on('exit', (code) => {
        clearTimeout(timer);
        if (code !== null && code !== 0) fail(`桥在 ${BOOT_SECONDS} 秒内退出，退出码 ${code}`);
        resolve();
      });
    });
    if (child.exitCode === null) {
      child.kill();
      await new Promise((r) => child.on('exit', r));
    }
    if (created) fs.rmSync(cfgPath, { force: true });

    const tail = out.trim().split('\n').slice(-12).join('\n');
    console.log('\n--- 桥启动日志（末尾 12 行）---');
    console.log(tail || '(没有输出)');
    if (/Error|ERR_|Cannot find|SyntaxError/.test(out)) fail('桥启动日志里出现错误');
  }
}

// ── 收尾 ──────────────────────────────────────────────
fs.rmSync(TMP_HOME, { recursive: true, force: true });

console.log('\n检查项：');
for (const n of notes) console.log('  · ' + n);
if (failures.length) {
  console.log(`\n✘ ${failures.length} 个失败：`);
  for (const f of failures) console.log('  • ' + f);
  process.exit(1);
}
console.log('\n✔ 冒烟通过');
