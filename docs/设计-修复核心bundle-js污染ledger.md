# 设计：修复 selected 核心 bundle 的 !!js 污染 ledger 导致反向启用全阻断（待审）

> 现象：`@local/ayu-dialog-binding` 等所有未启用候选都显示「不可用」，原因 `prior-opaque`。用户要求让 DSH-ayu 相关插件能反向启用。
> 根因（实测）：宿主核心 bundle `@deepseek-ai/dsh-base` **必然 selected**，其 `cordis.patch.yml` 有 **16 处 `!!js` 表达式**（如 `desktopPlatform: !!js "ctx.get('profileContext')..."`）。`hostScopeBuildLedger` 扫所有 selected bundle 的 patch 时，`hostScopeEntriesRaw` 把任何 `!!js`/`__jsExpr` 标为 opaque → 整个 ledger `opaque=true` → `hostScopeBundleCandidate` 对所有候选加 `prior-opaque` → **任何反向启用都被阻断**。
> 这是安全门过严：`dsh-base` 是宿主自带、必然加载，它的 `!!js` 是宿主合法配置，不应污染候选判定。

## 1. 设计目标
- 保持：候选**自身** patch 的严格校验（含 `!!js`/JS 表达式 → js-expression 拒绝，安全边界不变）。
- 修正：ledger 收集 selected bundle 的"已占用 id"时，`!!js` 字段值不应导致 opaque——ledger 只关心 id/name/group 结构，不关心 config 字段里的表达式值。
- 效果：核心 bundle 的 `!!js` 不再阻断新候选；真正的结构不透明（如候选 id 是 `!!js`、group 无 config）仍拒绝。

## 2. 已确认事实与修复边界
- **实测（二分脚本，用真实 `hostScopeBuildLedger`）**：临时 profile 逐个加入 selected bundle，加入 `@deepseek-ai/dsh-base` 后 ledger 由 transparent 变 `opaque=true`；dsh-base 的 `cordis.patch.yml` 有 16 处 `!!js` 表达式（如 `desktopPlatform: !!js "ctx.get('profileContext')..."`）。这是宿主核心 bundle，必然 selected。
- **对照**：同一 patch 用 `loadOptionalPatches`（宽松解析）喂 `hostScopeEntriesRaw` 得 `opaque=false`（99 entries），说明 `!!js` 不在 id/name/group 结构上——是 `hostScopeReadPatchRows` 的严格 schema 路径把它变 opaque/null。
- **安全边界不变**：候选**自身** patch 里 id/name/group 或 insert 的 `!!js` 仍必须拒绝（js-expression）；这里只放宽"从 selected bundle 收集已占用 id"的 ledger 用途。

## 3. 实施方案（实现时按真实 helper 二选一）
- 方案 A：给 `hostScopeReadPatchRows(file, opts)` 加 `opts.forLedger=true`，ledger 收集时用宽松解析（等同 `loadOptionalPatches`）只提取 id/name/group，不把 config 内 `!!js` 判 opaque；候选自身校验仍用严格路径。
- 方案 B：ledger 收集 selected bundle 时，若严格解析返回 null，降级用宽松解析只提 id 集合。
- 实现时先跑二分脚本确认修复后 ledger 不再因 dsh-base opaque，再定最终机制（不改候选自身严格校验）。

## 4. 验证计划
1. 复刻验证：dsh-base patch 严格解析=null、宽松解析有 entries；修复后 ledger 不再因 dsh-base opaque。
2. 助手探针：`allow-helper-probe` 增加"ledger 含 !!js 的 selected bundle 但不阻断干净候选"用例；候选自身 `!!js` 仍拒（负例）。
3. 真机：ayu-dialog-binding 的 `prior-opaque` 消失→若只剩 `no-user-ack` 则变「可允许」；点允许→on→工具出现。
4. 回归：全套 82 + 8 探针 + apply dry-run。

## 5. 部署
patch11-helpers.js 单一真源 → make-patches → 核对生成物 → 更新 deployed-previous → 关 DSH → apply → 重启。属宿主补丁改动，需重启。

## 6. 结论待审
① 根因判断是否成立（dsh-base !!js 经严格 schema 返回 null）；② 修复机制选哪种、是否保住候选自身严格校验；③ 验证计划是否充分；④ 结论：可实施 / 先改。
