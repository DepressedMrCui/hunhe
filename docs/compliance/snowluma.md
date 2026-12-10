# SnowLuma 与 `@snowluma/*` 依赖的许可情况

本文只记录事实与工程边界，不构成法律意见。

## 1. SnowLuma 网关本体

- 上游：<https://github.com/SnowLuma/SnowLuma>
- 许可：SnowLuma Source-Available Non-Commercial License（自研 EULA），**不是 OSI 认可的开源许可**。
- 本仓库**不包含、不内嵌、不再分发** SnowLuma 的任何源码、二进制或原生组件。
- 本项目只通过 OneBot v11 协议（WebSocket / HTTP）与它通信，因此 SnowLuma 是本项目的**外部可选依赖**，不是本仓库的一部分。

EULA §5.4 的原文大意：除事先取得著作权人书面授权外，不得复制、修改、单独再分发或再许可其专有组件；不得把组件并入第三方安装包或 Docker 镜像、不得通过自动化脚本部署、不得用于商业用途。

对应的工程约束：

| 约束 | 当前实现 |
| --- | --- |
| 不随包分发 SnowLuma | 发行包不含它，README 只给出官方下载入口 |
| 不自动安装 / 不做静默部署 | 无下载器、无解包器；缺网关时只提示用户自行安装 |
| 不启动用户没装的东西 | `snowluma.allowLaunch` 默认 `false`；开启后也只是打开本机已安装的 `launcher.bat`，仍需用户本人扫码 |
| 不代用户同意 EULA | 用户自行下载、自行同意 |

## 2. `@snowluma/sdk` / `@snowluma/mcp`（npm 依赖）

事实（`npm pack --dry-run` 可复核）：两个包的 `package.json` 声明 `"license": "SEE LICENSE IN LICENSE"`，但**发布的 tarball 里没有 LICENSE 文件**。

由此带来的判断：

1. 本仓库只在 `bridge/package.json` 里把它们列为依赖，**不把这两个包的代码打进发行物**。`pnpm install --prod` 由使用者从 npm 拉取，等于使用者自己成为该依赖的使用者，适用其上游条款。
2. 但"依赖条款未明示"意味着我们**无法替使用者确认它是否可商用**。所以：发行包里不含 `node_modules/`，README 与本文都要写明这一点。
3. 若要彻底消除这条不确定性，替代路径是把 `bridge` 依赖的 SDK 面替换成自研 OneBot v11 客户端。实际用量很小：`src/bridge.js` 里 1 处 `new SnowLumaWebSocketClient(...)`、若干处 `text()` 构造消息段，以及约 20 个 `bot.*` 方法（`sendPrivateMessage` / `sendGroupMessage` / `getGroupInfo` / `request` / `on*` 回调等）。`@snowluma/mcp` 在 `src/` 中**零运行时引用**。

## 3. 红线

以下行为会让 §5.4 直接落地，**不要做**（与代码是否开源无关）：

- 提供付费的托管 / 部署 / 代搭 / 代运营；
- 并入任何付费产品或服务；
- 以收费方式运行它对外提供服务；
- 把赞助、捐赠与"可获得服务"绑定；
- 把 SnowLuma 的二进制或原生组件重新打包、放进安装器或镜像。

## 4. 商业使用

本项目本体采用 MPL-2.0，允许与闭源程序组合。但若你的产品形态需要分发 SnowLuma 本体，或需要把 `bridge`（含 `@snowluma/*` 依赖）作为你 APP 的组成部分整体打包，请先取得 SnowLuma 版权人的书面授权，或先完成 §2 第 3 条的替换工作。
