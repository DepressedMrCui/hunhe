# 更新日志

本项目从 0.1.0 起遵循 [语义化版本](https://semver.org/lang/zh-CN/)。0.x 阶段次要版本可能包含不兼容变更，会在条目里标注 **BREAKING**。

## [0.1.1] — 2026-12-10

修新装首次运行会撞到的两个报错。其余内容与 0.1.0 相同。

### 修复

- **人格页报「找不到当前角色目录」。** 角色目录只会在第一次创建角色时生成，新机器上桥跑起来了、目录却还是空的。现在桥启动时若 `~/.dsh/surfcore/characters/` 里没有任何角色，会建 `characters/default/`（`persona.md`、`persona.full.md`、`character.json`、`index.json`、`current.json`）并设为当前；面板保存时若仍无角色也会自建，读取时则返回空态而不是抛错。
- **记忆页报「无法读取该记忆库，请核对目录与文件」。** `data/whale/` 整个目录原先被打包白名单漏掉，`state/mind_graph.json` 从来没进过包，读取直接 ENOENT。现在补上随包的空识海，并让 `whale.info()` 在自带示例库缺文件时按空库返回；**外部记忆库缺文件仍然照常报错**，不吞真实故障。
- `companion-gate/package.json` 的 `files` 增加 `data/whale`，避免打包时又把它丢掉。

### 工具

- `scripts/preflight.mjs` 新增 `--allow-runtime`：本机联调目录里有真实的 `config.json` / `state/` 时用它；同时把 `data/*/state/` 排除出「运行态目录」判定（那是随包数据，不是运行态）。

### 其它调整

本轮实机调测带进来的行为改动，逐条见 [INTEGRATION-NOTES.md](INTEGRATION-NOTES.md)。

- 新增动作 `snack.buy`：买点零食，+1 心情 / +5 精力，每日 2 次；不是默默加数值，会通过 `qq_send_message` 告诉主人买了什么。
- 行动上限调整：`talk.owner` / `talk.group` 每日 18、每时段 6；`comfort.owner` / `comfort.group` 每日 3；`snack.owner` 每日 3；`rest.short` 每日 3。
- 心情恢复上限 23 → 30：`owner-tone` 的每小时/每日上限，以及主人对话时的被动恢复上限。
- 桥接唤醒成功后，动作回合标记为 `done` 并结算 delta，不再出现「消息发出去了、却记成 cancelled 且额度已扣」。
- 移除面板里残留的 B 站页面代码（`BiliPage`）。

## [0.1.0] — 内部预览

首个可运行版本（内部预览，未公开发布）。

### 新增

- `companion-gate`：DSH 插件本体。人格卡（四层拆分）、分层记忆与记忆卡、日程与日型、探针（主动行动）、状态机（心情/精力）、语音工具、本地面板。
- `bridge`：OneBot v11 ↔ DSH 的 QQ 桥。私聊/群聊唤醒、白名单、历史补收、Token 额度、回复等待、B 站接入。
- `tts`：豆包语音的本地 shim，可选。
- `config/`：DSH bundle、桥、语音的配置模板。

### 相对内部预览版的改动

- **摘除 `bridge/plugins/surfcore`**（旧版合体插件，180 个文件）。B 站工具链、B 站页签、扫码登录随之移除；`biliBridge` 示例配置默认关闭。摘除后 `companion-gate` 是唯一的 DSH 插件。
- 移除硬编码的本机绝对路径，改为按发行目录推导（新增 `companion-gate/host/release-paths.js`，可用 `SURFCORE_ROOT` 覆盖）；受影响的模块：桥接根、QQ 配置候选、B 站扫码模块、语音 shim、日程生成器、会话兜底工作目录。
- 清理文档中的真实 B 站 CSRF token。
- 把内部工作日志移出仓库（其中记录了私有目录与备份路径）。
- 把 SnowLuma 许可分析从 `MIT-SurfCore.txt` 拆出为独立文档 `docs/compliance/snowluma.md`，MIT 正文恢复为原文。
- `bridge/package.json` 删去 69 个指向不存在文件的脚本（发布包不含这些脚本，保留会让人以为能跑测试）。
- 修正安装说明里不存在的 `botQQ` 配置项。
- `agentPreset` 默认值从 `qq-chat`（随旧插件一起摘除）改为 `qq-chat-v2`（由 `companion-gate` 原生注册）。
- 新增 `scripts/smoke.mjs` 与 `docs/本机验证.md`：解压后可直接验证"能不能起来"。
- 新增：`SECURITY.md`、`CONTRIBUTING.md`、`CODE_OF_CONDUCT.md`、CI 与 `scripts/preflight.mjs`。

### 已知问题

- **本版不含 B 站能力。** 旧的 `bridge/plugins/surfcore` 插件（MIT，0.8.9）已整体摘除：面板的「B站」页签、扫码登录、`tools/bili.mjs` 命令套件都不在本版里。桥内的 `biliBridge` 代码保留但示例配置默认 `false`，作为 0.2.0 的落点。
- 日程生成向导依赖外部 `gen-month.mjs`，未随包分发，需通过 `COMPANION_GEN_MONTH_CLI` 指定。
- 仅支持 Windows；`node:sqlite` 需要 Node `>= 22.13`（低版本需 `--experimental-sqlite`）。
- `bridge` 的测试脚本未随发行包分发，仓库内没有可直接运行的桥测试。
