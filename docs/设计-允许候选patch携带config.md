# 设计：允许候选 patch 普通行携带 config 字段（让 dsh-ayu 可反向启用）— 待审

> 目标：`@local/dsh-ayu`（全局启用的核心人格插件）改为全局未启用后，能按工作区/会话反向启用。
> 前置已完成（实测）：移除 profile 幽灵 bundle `dsh-doubao-director` 后 ledger 干净；`ayu-dialog-binding` 已成功反向启用（allow→on→工具在本会话可见、其它会话屏蔽、热更新无需重启）。

## 1. 根因（实测确凿）
- 把 `@local/dsh-ayu` 从 selected 移除后，它的候选检查结果是 `reasons=["bad-patch","no-user-ack"]`（`foreign-id` 是幽灵 bundle 未移除时的假象，移除后消失）。
- `bad-patch` 来自 `hostScopeBundleCandidate` 的 `checkRows`：`if (typeof row.name !== "string" || row.group !== void 0 || row.config !== void 0) { reasons.push("bad-patch"); continue; }` —— 普通行带 `config` 被拒。
- dsh-ayu 的 patch 只有 1 个 entry：`{id: ayu, name: '@local/dsh-ayu', config: {enabled, scope, variant, ...}}`，config 是它传参的**必要且合法**方式。
- **对照**：宿主核心 patch `dsh-base/cordis.patch.yml` 有 **35 处 `config:`**，说明 config 是宿主 patch 方言的标准合法字段。我们安全门拒绝 config 属于过严，与宿主实际方言不符。

## 2. 修复（最小、证据扎实）
- 在 `hostScopeBundleCandidate` 的 `checkRows` 普通行分支，允许 `config` 字段存在，但校验其形态为 plain object（非数组、非 null、非 JS 表达式），与宿主 patch 方言一致：
  ```
  if (typeof row.name !== "string" || row.group !== void 0
      || (row.config !== void 0 && (!hostScopePlain(row.config) || isJsExpr(row.config)))) { reasons.push("bad-patch"); continue; }
  ```
  - `hostScopePlain` 是 helper 已有的判定：`o !== null && typeof o === "object" && !Array.isArray(o)`（即"解析后的字面 record"，非 null、非数组；不强制原型为 Object.prototype）。候选来自 YAML/JSON 解析，config 必为字面 record，故足够；嵌套 `!!js` 值是宿主标准 config 方言（如 dsh-base 的 disabled 表达式），`isJsExpr(row.config)` 只检查 config 本身是否为根级 JS 表达式，不拒绝嵌套值。
- 保留：id/name/group 的 JS 表达式拒绝、字段白名单（id/name/group/config）、foreign-id/foreign-name、包身份 realpath、平台/兼容、allowlist——安全边界不降。
- 仅放宽"普通行可带合法 config object"，与宿主原生 patch 对齐。

## 3. 安全性论证
- 不放宽：任意字段（白名单仍只允许 id/name/group/config）、JS 表达式、包身份、id 冲突、allowlist。
- config 只作为插件自身配置传入，不参与 loader 装配结构（entry id/name/group 才是结构），允许 config object 不改变"候选必须解析到该包目录内"的核心约束。
- 与宿主方言一致：宿主自己大量用 config，我们允许它只是"看得懂宿主能看懂的东西"。

## 4. 验证计划
1. 助手探针（allow-helper-probe 扩充）：正例——普通行带合法 config object（含嵌套 !!js 值）→ 配合 allowlist eligible；负例——config 为 null/标量/数组/根级 !!js 表达式 → bad-patch；交叉负例——带合法 config 但 disallowed-field / foreign-id / foreign-name / name-outside-package 仍分别拒绝；保留原有字段白名单负例。
2. 实测：dsh-ayu 从 selected 移除后，候选 reasons 从 `bad-patch` 变为只剩 `no-user-ack`；allow→on→人格注入/工具按会话生效。
3. 真机：dsh-ayu 全局未启用，当前会话 on 生效、其它会话不注入；设置页仍显示未启用。
4. 回归：精确命令 `node --test test/*.test.mjs`（实跑数为准，当前 82：10 文件）+ 8 个 `prototype/*-probe.mjs`（逐个跑，记录 pass/fail）+ `node host-patch/apply.mjs` dry-run。注意：测试须隔离 DSH_HOME（G3-1/G3-2 已改为临时 home），否则真实 allowlist 会污染"无禁用配置 off=[]"断言。

## 5. 部署
patch11-helpers.js 单一真源 → make-patches → 核对生成物 → 更新 deployed-previous → 关 DSH → apply → 重启（宿主补丁改动）。

## 6. 结论待审
① 根因是否成立（dsh-ayu config→bad-patch、宿主原生 patch 普遍用 config）；② 放宽是否安全（config 仅 object、其它边界不变）；③ 验证计划是否充分；④ 结论：可实施 / 先改。
