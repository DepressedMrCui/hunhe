# 第三方组件与来源声明

本文件不是许可证正文。许可证正文见 [LICENSE](LICENSE)（Mozilla Public License 2.0）。

## 本项目

- 名称：魂核 / companion-gate
- 版本：0.1.1
- 许可：Mozilla Public License 2.0（`MPL-2.0`）
- 版权：Copyright (C) 2026 Depressed Mr. Cui (@DepressedMrCui)
- 覆盖范围：本仓库中由本项目作者编写或修改的文件

MPL-2.0 是**文件级 copyleft**：

- 修改过的 MPL 覆盖文件必须继续以 MPL-2.0 提供源码；
- 更大的应用可以把这些文件组合进闭源程序，不要求整个应用开源；
- 再分发时必须保留许可证、版权与来源声明，并说明你做过哪些修改。

## QQ 桥中的 SurfCore 派生部分

`bridge/` 包含由 **SurfCore / qq-bridge** 派生并修改的代码。

- 原项目：SurfCore / qq-bridge / QSH contributors
- 原版权：Copyright (c) 2026 Derpyu520 and qq-bridge / QSH contributors
- 原许可：MIT License
- MIT 正文：[LICENSES/MIT-SurfCore.txt](LICENSES/MIT-SurfCore.txt)

MIT 允许并入 MPL-2.0 作品。原 MIT 版权声明与许可继续对派生自它的文件有效；本项目新增与修改的部分按 MPL-2.0 提供。不要把这部分单独重新许可为闭源商业代码。

## 第三方依赖

以下依赖按各自许可证分发，不因本项目采用 MPL-2.0 而改变：

| 组件 | 许可 | 用途 |
| --- | --- | --- |
| `@deepseek-ai/dsh-host-apiproxy` | MIT | DSH API |
| `@modelcontextprotocol/sdk` | MIT | MCP |
| `@deepseek-ai/schemastery` | MIT | 配置 schema |
| `zod` | MIT | 校验 |
| `js-yaml` | MIT | YAML |
| `@snowluma/sdk` / `@snowluma/mcp` | ⚠️ 未明示（见下） | OneBot 客户端 / MCP |
| `ws` 等传递依赖 | 各自许可 | 运行时依赖 |

安装依赖后请以各包内 `LICENSE` 为准。

### `@snowluma/sdk` / `@snowluma/mcp`

这两个包的 `package.json` 声明 `"license": "SEE LICENSE IN LICENSE"`，但发布的 npm tarball 里没有 LICENSE 文件。据此：

- 本仓库只在 `bridge/package.json` 声明依赖，**不把它们的代码打进任何发行物**，也不随包分发 `node_modules/`；
- 使用者执行 `pnpm install` 时由 npm 侧拉取，适用其上游条款，本项目无法替使用者确认其是否允许特定用途；
- 若要彻底消除这条不确定性，可把 `bridge` 用到的 SDK 面替换为自研 OneBot v11 客户端——实际用量很小，见 [docs/compliance/snowluma.md](docs/compliance/snowluma.md)。

## SnowLuma 网关

SnowLuma 是**外部可选依赖**，不是本仓库的一部分。

- 上游：<https://github.com/SnowLuma/SnowLuma>
- 许可：SnowLuma Source-Available Non-Commercial License + 独立 EULA，**不是 OSI 开源许可**；
- 本项目不内嵌、不重新分发、不自动安装或部署 SnowLuma，也不对再许可它；
- 商业使用、公开修改版、把其专有组件并入第三方安装器或镜像，需要其版权人的事先书面授权。

完整边界见 [docs/compliance/snowluma.md](docs/compliance/snowluma.md)。

## 内容与角色

本仓库不包含角色人格卡、聊天记录、B 站凭据或任何用户数据。使用者自行导入的角色文本、头像、声音样本等，其权利由使用者自行确认。

## 免责声明

本声明只是组件来源与许可信息整理，不构成法律意见。正式商业发布前，建议让熟悉开源合规的律师复核 MPL-2.0 义务、`@snowluma/*` 依赖与 SnowLuma 网关授权。
