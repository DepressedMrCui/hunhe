# 魂核

把 DeepSeek Harness（DSH）接到 QQ 的陪伴插件：人格卡、分层记忆、日程与主动行动、语音。

> **状态：0.1.1 公开预览。** 功能可用但接口会变，配置项可能重命名，不承诺向后兼容。

## 这是什么

魂核不是聊天机器人框架，而是一层**陪伴运行时**：它让 DSH 里的 agent 有了"作息"和"记忆"，再通过 QQ 桥把消息送进送出。

```text
QQ ──OneBot v11──▶ bridge ──▶ DSH session ──▶ 模型
                     ▲                            │
                     └────── 回复 / 提问 / 审批 ◀─┘
                                  │
companion-gate（DSH 插件）：人格、记忆卡、日程、探针（主动行动）、状态、语音
```

三块东西：

| 目录 | 是什么 | 许可 |
| --- | --- | --- |
| `companion-gate/` | DSH 插件本体。人格卡、记忆、日程、主动行动、状态机、面板 | MPL-2.0 |
| `bridge/` | OneBot v11 ↔ DSH 的 QQ 桥。含由 SurfCore / qq-bridge 派生并修改的代码 | MPL-2.0（派生部分保留 MIT） |
| `tts/` | 豆包语音的本地 shim，可选 | MPL-2.0 |

## 它不包含什么

- **不包含 SnowLuma。** QQ 网关是外部依赖，需要你自行从官方渠道下载并同意其许可。魂核只通过 OneBot v11 协议与它通信，不内嵌、不自动安装、不重新分发。
- **不包含任何角色卡、聊天记录、账号凭据。** 人格、记忆、B 站 cookie 都由使用者自己导入，落在 `~/.dsh/surfcore/`。
- **不含 `node_modules`。** 依赖由 `pnpm install` 从 npm 拉取，见[依赖说明](docs/compliance/snowluma.md)。

## 版本与可用性

- 平台：Windows 10/11 x64（桥与网关都依赖 Windows 进程模型；Linux/macOS 未验证）
- Node.js `>= 22.13`
- DSH `0.2.2-rc.5` 或兼容版本

> **本版不含 B 站能力。** B 站工具链随旧插件一起从本版摘除：面板里没有 B 站页签，配置示例里 `biliBridge.enabled` 默认为 `false`。桥内相关代码仍在，作为 0.2.0 重新接入的落点，但本版不会尝试登录、抓取或发言。

## 安装

见 **[安装说明.md](安装说明.md)**，从解压到在 QQ 里收到第一条回复的完整步骤、路径替换、常见错误和验收项都在里面。

最短路径：

```powershell
# 1. 装桥依赖
cd bridge && pnpm install --prod

# 2. 复制配置并填 ownerQQ / allow
Copy-Item .\config.example.json .\config.json

# 3. 把 companion-gate 以 link: 方式接入 DSH profile，合入 config/cordis.patch.yml
# 4. 启动顺序：SnowLuma → bridge → TTS（可选）→ DSH
```

## 安全与风险（请先读这一节）

这是一个**会以你的身份操作真实账号**的工具，公开预览版请只在你能承担后果的账号上使用。

- **平台条款**：用自动化脚本读写 QQ、B 站账号，通常违反这两个平台的用户协议。可能导致限流、封禁，且平台没有申诉通道保障。相关功能默认关闭或受限，请自行判断。
- **凭据**：`bridge/config.json`（网关令牌）、`tts/豆包API.txt`（语音密钥）、`~/.dsh/surfcore/bili/credentials.json`（B 站 cookie）都只应留在本机。`.gitignore` 已覆盖这些路径，但**不要**用 `git add -f` 强行提交。
- **无人值守**：主动行动（探针）会在你不看着的时候发消息。默认有每日上限与冷却，仍在 `companion-gate/data/` 里可调。
- **install 钩子**：`bridge` 的 `postinstall` 会对 `@snowluma/*` 的 `dist` 补全缺失的 `.js` 扩展名（上游打包 bug）。它不联网、不改逻辑、不执行远程代码，脚本本身是 [scripts/patch-snowluma-sdk.mjs](bridge/scripts/patch-snowluma-sdk.mjs)，可审计；介意的话用 `pnpm install --ignore-scripts` 后手动执行它。

细节与威胁模型见 [SECURITY.md](SECURITY.md)。

## 许可

核心采用 **MPL-2.0**（文件级 copyleft：改过的核心文件要继续开源；更大的闭源程序可以组合使用）。

- 许可证正文：[LICENSE](LICENSE)
- 第三方组件、SurfCore 派生部分与 SnowLuma 边界：[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
- SnowLuma / `@snowluma/*` 依赖的许可现状与替代路径：[docs/compliance/snowluma.md](docs/compliance/snowluma.md)

## 开发

```powershell
node scripts/preflight.mjs      # 提交前自检：硬编码路径、凭据、断链脚本、导入不存在的文件
node scripts/smoke.mjs          # 本机冒烟：模块能不能加载
node scripts/smoke.mjs --boot 10  # 装好依赖后：真启动一次桥
node --check <file>             # 单文件语法检查
```

CI 会跑同一套 `preflight`。完整验证流程见 [docs/本机验证.md](docs/本机验证.md)，贡献方式见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 免责声明

本项目与腾讯（QQ）、哔哩哔哩、DeepSeek、SnowLuma 均无隶属关系，未获其背书。使用者自行承担账号、数据与合规风险。本项目不提供任何形式的担保。

---

© 2026 Depressed Mr. Cui (@DepressedMrCui) · 以 [MPL-2.0](LICENSE) 授权
