# 0.1.1 内部集成说明

本目录是外部 0.1.1 修补版 + 2026-12-10 下午/晚间调测设置合并后的版本。

## 保留的 0.1.1 修补

- 首次安装角色目录自动初始化。
- `data/whale` 空记忆库随包。
- `release-paths.js` 相对发布目录推导。
- B 站页面/扫码/命令套件移除，`biliBridge.enabled` 默认 false。
- MPL-2.0 许可证与第三方声明。
- `scripts/preflight.mjs` / `scripts/smoke.mjs`。

## 本次集成的调测设置

- `talk.owner` / `talk.group`：每日 18，每时段 6。
- `comfort.owner` / `comfort.group`：每日 3。
- `snack.owner`：每日 3。
- `rest.short`：每日 3。
- 新增 `snack.buy`：买点零食，+1 心情 / +5 精力，每日 2 次；会通过 `qq_send_message` 告诉主人买了什么。
- `owner-tone` 每小时/每日心情上限 23 → 30。
- `state-writes` 主人对话被动恢复上限 23 → 30。
- 桥接唤醒成功后，动作回合标记为 `done`，并结算 `probe.action` delta；不再出现“发了但记成 cancelled、额度已扣”的情况。

## 说明

- `snack.buy` 是交互动作，不再是自己默默加数值。
- 外部 0.1.1 的 B 站移除和 SnowLuma 许可边界未改动。
- 版本号仍为 `0.1.1`；这是内部集成构建，不是新的公开版本号。
