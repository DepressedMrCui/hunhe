# 安全策略

## 报告漏洞

请不要开公开 issue。两条私密渠道，任选其一：

- GitHub 的 **Private vulnerability reporting**（仓库 Security 页）；
- 邮件至 `a64142914@gmail.com`，标题以 `[魂核 security]` 开头。

请在报告里写清：影响版本、复现步骤、影响范围（能否读到凭据 / 能否代替使用者发消息 / 是否需要本机访问）。48 小时内会有人回应；确认后会在修复发布时致谢（除非你要求匿名）。

## 这个项目会碰到什么数据

魂核以使用者本人的身份操作真实账号，因此它的"资产面"比普通工具大：

| 数据 | 落点 | 属于谁 |
| --- | --- | --- |
| SnowLuma 网关 accessToken | `bridge/config.json` | 本机使用者 |
| 豆包语音 appid / access_token | `tts/豆包API.txt` 或环境变量 | 本机使用者 |
| B 站 cookie（SESSDATA / bili_jct） | `~/.dsh/surfcore/bili/credentials.json` | 本机使用者 |
| 人格卡、记忆卡、日程 | `~/.dsh/surfcore/` | 本机使用者 |
| QQ 会话映射、聊天快照、日志 | `bridge/state/` | 本机使用者 |
| 模型调用与 token 账本 | `~/.dsh/surfcore/billing/` 等 | 本机使用者 |

设计上的既有约束（改动请勿破坏）：

- 凭据只从上述路径读，**不回显、不进日志、不写进提示词**；
- 面板 API 与桌宠 API 都走本机 HTTP 护栏（`http-guard`），默认只监听回环；
- 主动行动有每日上限、冷却与白名单，默认不对外群开放；
- 本仓库**没有遥测**：不上报使用数据，不请求作者控制的任何服务端。

## 已知的信任边界

1. **install 钩子**：`bridge` 的 `postinstall` 会改写 `node_modules/@snowluma/*/dist/*.js`（只补 `.js` 扩展名）。脚本见 [bridge/scripts/patch-snowluma-sdk.mjs](bridge/scripts/patch-snowluma-sdk.mjs)。不接受自动改写的话，用 `pnpm install --ignore-scripts` 再手动执行该脚本。
2. **自更新**：插件的"检查更新"会读 GitHub 上的仓库信息并支持从发行包覆盖安装。只应指向你信任的仓库地址；评审时请特别留意这部分。
3. **本机进程**：桥可以启动/停止自己的子进程；`snowluma.allowLaunch` 默认关闭，开启后只会打开使用者本机已安装的网关。

## 不在范围内

- 使用者自己把凭据提交进 Git、或把 `state/` 打进发行包导致的泄露；
- 上游网关（SnowLuma）、QQ、B 站、模型提供方的行为与其条款；
- 使用者自行导入的角色卡、语音包、模型权重中的内容与权利问题。

## 维护者自查

每次发版前跑：

```powershell
node scripts/preflight.mjs
```

它会拦下：硬编码的本机绝对路径、疑似凭据、断掉的 npm 脚本引用、不该入库的配置/状态文件、缺失的许可文件。
