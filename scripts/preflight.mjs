#!/usr/bin/env node
// 发布前自检。目标：把"只有作者机器上才成立"的东西挡在仓库外面。
//
// 用法：
//   node scripts/preflight.mjs            # 检查，有 error 则退出码 1
//   node scripts/preflight.mjs --strict   # warning 也当 error
//
// 检查项：
//   1. 硬编码的本机绝对路径（只扫 .js/.mjs 的字符串字面量）
//   2. 疑似凭据（cookie / csrf / token / api key）
//   3. package.json 里指向不存在文件的脚本
//   4. 不该入库的配置、状态、日志
//   5. 公开发布必需的文件
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const STRICT = process.argv.includes('--strict');
// 本机联调时工作区里会有真实的 config.json / state/ / 日志；它们被 .gitignore 覆盖，
// 打发行包时用 `git archive` 只取受控文件。这种"活的"目录用 --allow-runtime 跳过。
const ALLOW_RUNTIME = process.argv.includes('--allow-runtime');
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'release', '.dsh']);

const errors = [];
const warnings = [];
const err = (msg) => errors.push(msg);
const warn = (msg) => warnings.push(msg);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') && entry.name !== '.github' && entry.name !== '.gitignore') {
      if (entry.isDirectory()) continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

const files = walk(ROOT);
const rel = (f) => path.relative(ROOT, f).replace(/\\/g, '/');
const TEXT = /\.(js|mjs|json|md|txt|ya?ml|bat|cmd|ps1|css|html)$/i;

// ── 1. 硬编码绝对路径 ────────────────────────────────────
// 只认「字符串字面量里的盘符路径」；含中文的（占位符/示例）和系统路径放行。
const PATH_LITERAL = /(['"])([A-Za-z]:[\\/][^'"\n]{2,})\1/g;
// 系统路径放行；用户盘符下的自定义目录一律拦下。
const PATH_ALLOW = [
  /^C:[\\/](Program Files|Windows|ProgramData)/i,
  /^C:[\\/]Users[\\/](Public|Default)/i,
  /^[A-Za-z]:[\\/]?tmp\b/i,
  /^[A-Za-z]:[\\/]test\b/i,
];
const hasCJK = (s) => /[\u4e00-\u9fff]/.test(s);
const unescape = (s) => s.replace(/\\\\/g, '\\');

for (const file of files) {
  if (!/\.(js|mjs)$/i.test(file)) continue;
  // scripts/test-*.mjs、scripts/ui-*.mjs 是夹具，里面的盘符路径是按构造写的假路径，
  // 不是"作者机器才成立"的默认值，跳过（生产代码仍然全查）。
  if (/\/scripts\/(?:test|ui)-[^/]+\.mjs$/i.test(file.replace(/\\/g, '/'))) continue;
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, i) => {
    if (line.includes('preflight-ignore')) return;
    if (/^\s*\/\//.test(line)) return;
    for (const m of line.matchAll(PATH_LITERAL)) {
      const value = unescape(m[2]);
      if (hasCJK(value)) continue;
      if (PATH_ALLOW.some((re) => re.test(value))) continue;
      err(`${rel(file)}:${i + 1} 硬编码绝对路径 -> ${value}`);
    }
  });
}

// ── 2. 疑似凭据 ─────────────────────────────────────────
const SECRET_RULES = [
  { name: 'SESSDATA', re: /SESSDATA\s*=\s*([A-Za-z0-9%]{20,})/ },
  { name: 'csrf', re: /csrf(?:_token)?\s*[=:]\s*['"]?([0-9a-f]{24,})/i },
  { name: 'api key / token 赋值', re: /['"]?(?:api[_-]?key|access[_-]?token|auth[_-]?token|secret|password)['"]?\s*[:=]\s*['"]([A-Za-z0-9_\-\.]{20,})['"]/i },
  { name: 'sk- 前缀密钥', re: /\b(sk-[A-Za-z0-9_\-]{20,})/ },
  { name: 'GitHub token', re: /\b((?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_\-]{16,})/ },
  { name: 'AWS access key', re: /\b(AKIA[0-9A-Z]{16})\b/ },
];

for (const file of files) {
  if (!TEXT.test(file)) continue;
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, i) => {
    if (line.includes('preflight-ignore')) return;
    for (const rule of SECRET_RULES) {
      const m = line.match(rule.re);
      if (m) err(`${rel(file)}:${i + 1} 疑似凭据（${rule.name}）-> ${String(m[1]).slice(0, 12)}…`);
    }
  });
}

// ── 3. package.json 脚本指向的文件是否存在 ───────────────
const pkgs = files.filter((f) => f.endsWith('package.json'));
for (const file of pkgs) {
  let pkg;
  try { pkg = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { err(`${rel(file)} 不是合法 JSON：${e.message}`); continue; }
  const dir = path.dirname(file);
  for (const [name, cmd] of Object.entries(pkg.scripts ?? {})) {
    for (const m of String(cmd).matchAll(/node\s+(?:--[\w-]+\s+)*([^\s&|;]+)/g)) {
      const target = path.resolve(dir, m[1].replace(/^["']|["']$/g, ''));
      if (!fs.existsSync(target)) err(`${rel(file)} 脚本 "${name}" 指向不存在的文件：${m[1]}`);
    }
  }
}

// ── 4. 不该入库的文件 ───────────────────────────────────
const FORBIDDEN = [
  'bridge/config.json',
  'tts/豆包API.txt',
];
if (ALLOW_RUNTIME) {
  console.log('（--allow-runtime：跳过运行态文件检查）');
} else {
  for (const f of FORBIDDEN) {
    if (fs.existsSync(path.join(ROOT, f))) err(`不应提交的文件存在：${f}（含凭据，只放 .example）`);
  }
  for (const file of files) {
    const r = rel(file);
    if (r.startsWith('node_modules/')) err(`不应提交 node_modules：${r}`);
    // data/ 下的是随包数据（例如 data/whale/state/mind_graph.json 的空识海种子），
    // 不算运行态目录。
    if (!/(?:^|\/)data\//.test(r) && /(?:^|\/)state\//.test(r)) err(`不应提交运行态目录：${r}`);
    if (/\.log$/i.test(r)) err(`不应提交日志：${r}`);
    if (/credentials\.json$/i.test(r)) err(`不应提交凭据文件：${r}`);
  }
}

// ── 5. 必需文件 ─────────────────────────────────────────
const REQUIRED = [
  'LICENSE', 'README.md', 'THIRD_PARTY_NOTICES.md', 'SECURITY.md',
  'CONTRIBUTING.md', 'CODE_OF_CONDUCT.md', 'CHANGELOG.md',
  'LICENSES/MIT-SurfCore.txt', '.gitignore',
];
for (const f of REQUIRED) {
  if (!fs.existsSync(path.join(ROOT, f))) err(`缺少必需文件：${f}`);
}

// ── 6. 相对导入可解析（"别人能复现"的底线）─────────────────
const IMPORT_RE = /(?:from\s*|import\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g;
const URL_ASSET_RE = /new\s+URL\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g;
for (const file of files) {
  if (!/\.(js|mjs)$/i.test(file)) continue;
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, i) => {
    for (const re of [IMPORT_RE, URL_ASSET_RE]) {
      re.lastIndex = 0;
      for (const m of line.matchAll(re)) {
        // 以 / 结尾的是「基准目录」（new URL('../backups/', import.meta.url) 这种），
        // 运行期才创建，不要求仓库里存在。
        if (m[1].endsWith('/')) continue;
        const target = path.resolve(path.dirname(file), m[1]);
        if (!fs.existsSync(target)) err(`${rel(file)}:${i + 1} 导入的文件不存在：${m[1]}`);
      }
    }
  });
}

// ── 7. package.json 的入口与 files 指向真实文件 ────────────
for (const file of pkgs) {
  let pkg;
  try { pkg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
  const dir = path.dirname(file);
  const entries = [];
  if (typeof pkg.main === 'string') entries.push(['main', pkg.main]);
  for (const [key, value] of Object.entries(pkg.exports ?? {})) {
    if (typeof value === 'string') entries.push([`exports["${key}"]`, value]);
    else if (value && typeof value === 'object') {
      for (const [sub, target] of Object.entries(value)) {
        if (typeof target === 'string') entries.push([`exports["${key}"].${sub}`, target]);
      }
    }
  }
  for (const [label, target] of entries) {
    if (!target.startsWith('./')) continue;
    if (!fs.existsSync(path.join(dir, target))) err(`${rel(file)} 的 ${label} 指向不存在的文件：${target}`);
  }
  for (const item of Array.isArray(pkg.files) ? pkg.files : []) {
    if (/[*?]/.test(item)) continue;
    if (!fs.existsSync(path.join(dir, item))) warn(`${rel(file)} 的 files 列了不存在的路径：${item}`);
  }
}

// ── 提示项 ─────────────────────────────────────────────
const notice = fs.existsSync(path.join(ROOT, 'THIRD_PARTY_NOTICES.md'))
  ? fs.readFileSync(path.join(ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8')
  : '';
if (notice.includes('魂核 contributors')) {
  warn('THIRD_PARTY_NOTICES.md 里版权人还是占位符「魂核 contributors」，发布前请换成你的法定名称/主体');
}

const exampleConfigs = ['bridge/config.example.json', 'config/bridge.config.example.json'];
for (const f of exampleConfigs) {
  const p = path.join(ROOT, f);
  if (!fs.existsSync(p)) continue;
  try {
    const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (cfg.biliBridge?.enabled === true) {
      warn(`${f} 里 biliBridge.enabled 是 true，但本版不含 B 站能力；建议保持 false`);
    }
  } catch { err(`${f} 不是合法 JSON`); }
}

const oldPlugin = ['bridge/plugins/', 'surfcore'].join('');
if (fs.existsSync(path.join(ROOT, oldPlugin))) {
  warn(`检测到 ${oldPlugin}：0.1.0 已声明整体摘除旧插件，确认这是有意恢复的`);
}

// ── 输出 ───────────────────────────────────────────────
const show = (title, list) => {
  if (!list.length) return;
  console.log(`\n${title} (${list.length})`);
  for (const item of list) console.log('  • ' + item);
};

console.log(`preflight: 扫描 ${rel(ROOT) || '.'}（${files.length} 个文件）`);
show('ERROR', errors);
show('WARN', warnings);

if (!errors.length && !warnings.length) console.log('\n✔ 通过');
if (errors.length || (STRICT && warnings.length)) {
  console.log(`\n✘ 未通过：${errors.length} 个错误${STRICT ? `、${warnings.length} 个警告` : ''}`);
  process.exit(1);
}
console.log('\n✔ 无阻塞项');
