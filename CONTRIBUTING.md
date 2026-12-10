# 贡献指南

## 先决条件

- Windows 10/11 x64
- Node.js `>= 22.13`（CI 同时跑 22 与 24）
- pnpm（`corepack enable` 即可）

## 本地起手

```powershell
git clone <repo>
cd <repo>\bridge
pnpm install --prod
node ..\scripts\preflight.mjs
```

DSH 侧接入见 [安装说明.md](安装说明.md) 第 5 节。

## 提交前必须通过

```powershell
node scripts/preflight.mjs
```

CI 跑同一套检查，不通过不会合入。本机联调目录里有真实的 `config.json` / `state/` 时，用 `node scripts/preflight.mjs --allow-runtime` 跳过运行态文件检查（打发行包请用 `git archive`，只带走受控文件）。它检查：

- 硬编码的本机绝对路径（`D:\...`、`C:\Users\...`）——这类东西会让别人装完就跑不起来；
- 疑似凭据（cookie、csrf、access_token、api key）；
- `package.json` 里指向不存在文件的脚本；
- 不该入库的 `config.json` / `state/` / `*.log`；
- 许可证与声明文件是否齐备。

单文件语法检查：

```powershell
node --check path\to\file.js
```

## 代码约定

- ESM，`node:` 前缀内置模块。
- 不新增运行时依赖，除非在 PR 里说明理由、许可和体积影响。`companion-gate/` 目前零 npm 依赖，请保持。
- 文件头写清"这个模块负责什么、不负责什么"。改动涉及状态文件格式时，同时更新读取端的兼容分支。
- 面向用户的文案用中文；标识符、配置键用英文。
- 涉及凭据、外发消息、自动行动的改动，在 PR 描述里单独列一节说明影响面。

## 提交信息

```text
<范围>: <做了什么>
```

范围用目录名或模块名，例如 `bridge: 修复重连退避`、`companion-gate/panel: 增加导出`。

## 许可

本项目采用 MPL-2.0，派生自 SurfCore 的部分保留 MIT。提交 PR 即表示你同意你的贡献以 MPL-2.0 提供，且你有权这样做。

不需要签署 CLA，但请注意 MPL 的文件级 copyleft：你修改过的 MPL 文件必须以 MPL-2.0 保持可得。

## 不要提交的东西

`bridge/config.json`、`tts/豆包API.txt`、`bridge/state/`、`~/.dsh/surfcore/` 下的任何内容、任何 `*.log`。`.gitignore` 已覆盖，**不要用 `git add -f` 绕过**。
