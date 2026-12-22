import { build } from 'esbuild';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

// 1. Build standalone browser UI (`runtime/ui.js` + `runtime/ui.css`)
await build({
  entryPoints: [join(ROOT, 'runtime', 'ui.jsx')],
  bundle: true,
  minify: true,
  outfile: join(ROOT, 'runtime', 'ui.js'),
});

// 2. Build self-contained MCP App HTML (`mcp/panel-app.html`)
const res = await build({
  entryPoints: [join(ROOT, 'mcp', 'panel-entry.jsx')],
  bundle: true,
  minify: true,
  format: 'iife',
  write: false,
  outdir: join(ROOT, 'mcp', '_tmp_out'),
  jsx: 'automatic',
});

const jsFile = res.outputFiles.find((f) => f.path.endsWith('.js'));
const cssFile = res.outputFiles.find((f) => f.path.endsWith('.css'));
const jsCode = (jsFile?.text ?? '').replace(/<\/script/gi, '<\\/script');
const cssCode = (cssFile?.text ?? '').replace(/<\/style/gi, '<\\/style');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>魂核 Antigravity 0.2.23-ag.1</title>
<style>${cssCode}</style>
</head>
<body>
<div id="root">正在载入魂核 0.2.23…</div>
<script>${jsCode}</script>
</body>
</html>
`;

const outHtml = join(ROOT, 'mcp', 'panel-app.html');
writeFileSync(outHtml, html, 'utf8');
console.log(`Built ${outHtml} (${Buffer.byteLength(html, 'utf8')} bytes)`);
