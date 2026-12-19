# 增量设计：面板一键允许 bundle（放宽作者声明）— 待审

> 背景：E2E 已验证反向启用可用（adb 工具只在 on 会话可见、其它会话屏蔽）。但用户反馈「人工还是不能调节」——从「不可用」到「可三态」只能手工改两个文件（`dsh.scopeSafe` + `scope-safe-bundles.json`），不可接受。
> 用户决定（2026-12-19）：**面板一键写 allowlist，放宽作者声明**。allowlist 即用户 opt-in（自行承担非模型副作用：HTTP/MCP/连接/事件/UI），不再要求 `dsh.scopeSafe:true`。
> 本设计是对已通过的设计 v8 §2 安全门的**增量修订**，只改放行条件与交互，其它（身份映射、ledger、fail-closed、锁序、事件）不变。

## 1. 改动点

### 1.1 安全门（app-boot Patch 11，`host-patch/patch11-helpers.js`）
- `hostScopeBundleCandidate`：删除 `if (manifest.dsh?.scopeSafe !== true) reasons.push("no-author-decl")`。放行条件从「作者 AND 用户」变为**仅用户 allowlist**（`no-user-ack` 保留）。
- 其余结构校验（raw 方言、id/group/foreign-id、包身份 realpath、deny PROTECTED/self、平台兼容）**全部保留**——面板「允许」只绕过作者声明，不绕过结构安全。
- 注释/文档同步：allowlist = 用户对非模型副作用的显式同意；不再要求插件作者声明。设计 v8 §2/§7/§10、README 相应文字更新。

### 1.2 allowlist 写入（插件 `lib/index.js`）
- 新 HTTP 路由 `POST /plugins/dsh-scope-switch/allow-bundle`，body `{name}`，`name` 必须是 string 且该 bundle 出现在 `/state` 的 `host.rows`（避免任意写）。
- 写 `<profileContext.home>/plugin-scope/scope-safe-bundles.json`（与 app-boot 同源）：
  - 读现有（`{bundles:string[]}`），格式坏 → 视作空并告警；
  - 追加 name（去重），原子写（tmp→fsync→rename）；
  - 写后不 `on` 任何 scope（只放行候选，用户再在面板点三态）；
  - 响应 `{saved:true, name, bundles:[...]}`。
- `HOME` 权威：`profileContext.home`（apply(ctx) 注入；回退 `defaultDir()` 的父目录）——与 app-boot `hostScopeProvisionalPatches` 读的 `context.home` 一致（两者都来自同一 profileContext）。
- 并发：写一个插件级 `allowWriteQueue`（Promise 链）串行，避免多面板并发丢写。
- 缓存失效：app-boot 的 `scopeProvisionalPatches` 不缓存 allowlist（每次调用读文件）；plugin-manager 的 `scopeOwners` stamp 已含 `scope-safe-bundles.json` 的 mtimeMs+size（C1b 已做）→ 写后自然失效。无需额外通知。

### 1.3 面板（`lib/client.js`）
- `renderRows` 的禁用分支：host 行若 `!row.scopable`：
  - 原因仅含 `no-user-ack`（无结构硬伤）→ 按钮显示「允许」，**可点击**，点击调 `POST /allow-bundle {name:row.id}`；成功后重拉 `/state` 并刷新两节；
  - 其它原因（foreign-id/bad-patch/protected/…）→ 仍是「不可用」+ tooltip（保留 `disabledTip`）。
- 判定"结构硬伤"：reasons 里没有匹配 `bad-patch|foreign|disallowed|overrides|patch-outside|protected|self|missing-id|duplicate|js-expression|owner-unmapped|name-outside`；仅 `no-user-ack` 时允许。
- 保留现有三态逻辑与「保存本节」；允许按钮与三态按钮互斥（同一行不同时显示）。

### 1.4 `/state` 行字段
- 现有 `host.rows[].eligibleReasons` 已透出（`no-user-ack` 等），client 据此判「允许」；无需新增字段。
- 加 `host.allowlist: string[]`（当前已允许的 bundleKey），供面板 tooltip/调试（可选但建议）。

## 2. 验证计划

1. **helper 单测**：patched `hostScopeBundleCandidate` 在「无 allowlist」→ `no-user-ack`、**不再** `no-author-decl`；有 allowlist 无 scopeSafe → eligible（结构干净时）；结构坏（foreign-id 等）+ allowlist → 仍拒。
2. **HTTP 单测**：`POST /allow-bundle` 写文件（临时 DSH_HOME）、重复 name 去重、非法 name（不在 rows）400、格式坏 allowlist 恢复为空、写后 `/state` 行 scopable 变化（mock scopeCandidates 反映 allowlist）。
3. **client VM 冒烟**：`!scopable` + reasons 仅 `no-user-ack` → 按钮显示「允许」且可点；有结构硬伤 → 仍「不可用」。
4. **E2E（真实宿主）**：面板对 `dsh-godot-mcp`/`@local/ayu-dialog-binding` 等结构干净的候选点「允许」→ 变三态 → on 启用并重启 → 工具出现；设置页仍显示未启用；清理。
5. 回归：全套单测、A/B/C1/C2 探针、`apply.mjs` dry-run。

## 3. 风险

- 用户自行 allow 的 bundle 可能有非模型副作用（连接/UI/事件）——这是用户明确选择，UI tooltip 要写清「允许后它的连接/UI/事件会在全局生效」。
- allowlist 文件损坏 → 视作空并告警（fail-closed），不静默放行。
- 作者声明字段 `dsh.scopeSafe` 从此**不再需要**，已加了该字段的插件（如之前 E2E 的 dsh-mobile-use）不受影响（多一个字段无害）。
- 部署：只改 `lib/index.js`（profile link，重启生效）+ `lib/client.js`（刷新）+ `patch11-helpers.js` 需重新 `make-patches` + apply 到 `dsh-app-boot`（一次关 DSH 部署 + 重启）。

## 4. 结论待审
① 放宽作者声明是否符合用户决定；② `/allow-bundle` 的安全边界（name 必须在 rows、原子写、HOME 权威）是否足够；③ client「允许」按钮判定（仅 no-user-ack）是否过松/过严；④ 缓存失效是否可靠；⑤ 是否可分两步（helper+HTTP 先，client 后）实施。
