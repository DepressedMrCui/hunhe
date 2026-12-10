# 魂核 · companion-gate 0.1.1

魂核是一个独立的 DSH 宿主插件：把 QQ 桥、人格卡、记忆、日程、主动行动和语音接进 DSH 主会话。

这是**第一个公开预览版**，只包含 DSH 插件本体，不包含 QQ 桥、SnowLuma 网关、豆包语音服务或 B 站扫码模块。那些是运行时外部依赖，需要单独安装。

## 包含什么

```text
host/        宿主侧：QQ 桥接入、人格卡、面板 API、语音、B 站扫码
core/        状态、经济、探针、行动结算
features/    人格、记忆、日程、语音、创作、工具策略
client/      魂核侧栏页面
data/        行动表、探针规则、QQ 聊天 preset
docs/        故事生成模板
cordis.patch.yml  bundle 配置模板
```

## 运行要求

- DSH `0.2.2-rc.5` 或兼容版本
- Node.js `>= 22.13`
- SnowLuma OneBot 网关（`ws://127.0.0.1:3001` / `http://127.0.0.1:3000`）
- 一个可用的 QQ 桥目录（原生桥或 SurfCore 剥离目录）
- 可选：豆包 TTS shim、B 站登录模块

## 安装

1. 把整个目录放到本机任意位置。
2. 在 DSH profile 的 `package.json` 中加入：

```json
"companion-gate": "link:D:/path/to/companion-gate-0.1.1"
```

3. 把 `cordis.patch.yml` 复制/合并到 profile 的 `cordis.patch.yml`，至少填写：

```yaml
testSessionId: "<绑定到 QQ 会话的 DSH 主会话 ID>"
conversationKey: "private:<QQ号>"   # 或 group:<群号>
roleId: "<角色 id>"
surfcoreRoot: "D:/path/to/native-bridge/surfcore-qq"
```

`testSessionId` 和 `conversationKey` 必须是同一段对话；`surfcoreRoot` 指向 QQ 桥根目录（里面有 `config.json`、`src/bridge.js`、`state/`）。

4. 启动 SnowLuma 网关，确认：

```text
ws://127.0.0.1:3001
http://127.0.0.1:3000
```

5. 如果使用语音，启动豆包 TTS shim（默认 `http://127.0.0.1:8768`），或在配置里改 `voice.doubaoUrl` / `voice.doubaoShim`。

6. 重启 DSH。魂核会出现在侧栏，QQ 桥页面可管理白名单、唤醒条件、Token 防爆破、人格卡和语音。

## 面板

- **QQ 桥**：SnowLuma 连接、白名单、桥接令牌、群唤醒条件、Token 防爆破、社交回复
- **人格**：直接编辑 `persona.full.md` / `persona.md`
- **魂核**：探针行动、行动会话、主动搭话目标群
- **语音**：豆包设置和分析
- **记忆体**：记忆卡与召回设置
- **B站**：账号、动态、分享、互动（需要外部 B 站登录模块）

所有页面都是可编辑的，没有只读展示。

## 已知边界

- 本包**不包含** QQ 桥和 SnowLuma；缺少它们时插件可以加载，但 QQ 收发和唤醒不可用。
- B 站扫码默认从外部剥离目录动态导入；公共环境需要自行提供 `bili-qr-login.mjs` 并改配置。
- 语音依赖外部豆包 TTS 服务；未启动时只影响语音，不影响文字聊天。
- 原生文件发送的旧回退路径里仍有开发机默认值，公共安装建议在 `qq.configPath` 显式指定桥的 `config.json`。
- 本包不携带任何 `state/`、凭据、聊天记录、记忆或人格卡。首次运行会创建本地状态。

## 安全

魂核会读取本地 QQ 桥的 `config.json` 和 SnowLuma 访问令牌，用于发消息与唤醒。不要把 `state/`、`config.json`、`~/.dsh/surfcore/` 或本插件配置上传到公开仓库。

## 版本

`0.1.1` · 公开预览
