适用于 **Google Antigravity**，基于魂核 0.2.23。插件源码在 [antigravity 分支](https://github.com/DepressedMrCui/hunhe/tree/antigravity)。Windows 独立版用户请继续使用 [community 分支](https://github.com/DepressedMrCui/hunhe/tree/community)，请勿混装。

### 安装

1. 下载 `Hunhe-0.2.23-ag.1-antigravity-oss.zip`，解压到新目录。包内含源码和预构建面板。
2. 安装 Node.js 24 或更高版本，在解压后的项目目录运行 `npm ci` 和 `npm run deploy`。
3. 在 Antigravity 的插件管理器中启用魂核并重启。可用 `companion_panel` 打开面板，或访问本机端口 `17373`。

### 版本与存档

- 支持 Antigravity 订阅窗口、Nano Banana 生图、MCP 交互面板及 OneBot v11 接入。
- 插件单独检查带 `-ag.N` 标签及对应插件 ZIP 的发布，不自动下载安装。旧版社区缓存不会触发插件更新。
- 更新前请先备份插件数据目录 `~/.gemini/hunhe-0.2.23-data/` 或自定义目录，停止旧服务。端口变更后请同步核对 MCP 和 Sidecar 配置。
- 附带 Gemini 角色和月记模板、SHA-256 校验清单。更多配置见[本版说明](https://github.com/DepressedMrCui/hunhe/blob/v0.2.23-ag.1/README.md)。
