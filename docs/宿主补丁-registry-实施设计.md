# 宿主补丁第 2 包：`dsh-agent-preset-registry` 实施设计（v3，按审查 d10f20b9 修订）

> 依据：`host-patch/original/{dsh-agent-preset-registry,dsh-api-session-controller,dsh-subagent,dsh-skill}/lib/index.js`。
> 状态：设计稿 v3；无代码。v3 只改审查 d10f20b9 列出的 6 个未闭合项（§2/§3/§4.1/§4.2/§4.4/§5/§9）。

## 1. 现状与调用点（同 v2，已核对）

- `presets.mount(agentCtx, resolvedId)`：controller `:268`（composeAgent setup）；`select`：`:381`；`serviceFor`：`:3199`；`acquireScope`：`:3230`。
- `composedPreset(parent)`：subagent `:294`；`mount(childCtx, …)`：subagent `:324`；`composeFrom(childCtx, parentCtx)`：subagent `:328`。
- `mountPreset(ctx,id,plugins)`（`:219`）→ `mount.presetId = id`（`:231-236`），无 tools/prompt/skill 读取它 → variant 传 baseId。
- `flattenRows` `:305-310` 用 `row.id`→`entryId`；`entryListProblem` 不查 id 唯一性（§6）。
- `composeFrom` 现实现为子直接 `join(childScope, parentGeneration)`。
- 现状：`dsh-agent-loop/lib/index.js:552-553` 只创建 Agent 生命周期 scope；**epoch scope 的创建/提交责任见 §2.3**。
- `subagent` 的 `mount` 与 `composeFrom` 是**互斥分支**（`applyChildComposition` `:320-329`：`composition.agentPreset` 有值走 `mount`，无值走 `composeFrom`）——§4.4 按两条路径分别定义。

## 2. applied 记录与 epoch 提交事务

### 2.1 记录形状（base 与 variant 路径都必须写全字段）

```
applied: Map<agentCtx, {
  requestedBaseId, baseId, signature, configVersion,
  generationKey, epochKey, epochScopeKey, viewScopeKey: null,
}>
```
- base 路径：`requestedBaseId = baseId = id`、`signature = ''`、`configVersion`、`generationKey = base.key`、`epochKey = 新不透明 key`、`epochScopeKey = epochKey`。
- variant 路径：`requestedBaseId = id`、`baseId = id`（仍 base）、`signature = 解析出的签名`、`generationKey = variant.key`、`epochKey = 新不透明 key`。
- 所有路径都用不透明对象 `{}` 作 scope key（`dsh-scope` WeakMap）；`gate:` 字符串只用于诊断。
- **agent 长期 scope 的 parent 绑到当前 generation**（`bindScopeParent(agentKey, target.key)`，切换用返回的 binding `rebind(target.key)`；提交成功后绑定、失败/effect 抛错时未绑定）；`view(agent)` 链 = `[agent, generation]`，所以 tools/`system-prompt`/skill 的现有单 key 调用方即可见 preset 层（view 数组 `[epochKey, agentKey]` 仍保留可用）。epoch scope：`epochKey = {}`，`createScope(owner, epochKey)` + `bindScopeParent(epochKey, target.key)`（每 epoch 新 key，不复用）。
- `generationFor(ctx)` 规则：① `scopeOf(ctx)` 的 parent 在 `generations` → 命中（epoch ctx）；② `scopeOf(ctx)` 是 agent 长期 scope → `applied.get(ctx)` 的 `generationKey` → `generations.get`（且 `!retired`）；③ 旧拓扑：沿 parent 链向上找；无 → undefined。
- `composedPreset(ctx)`：`applied` 记录 → `requestedBaseId`；无 → 旧拓扑 `generationFor(ctx)?.mount.presetId`。
- `serviceFor(agent, name)`：用 `applied.get(agent.ctx)` 的 generation 的 mount 取服务；无 applied → 旧回退。

### 2.2 提交事务（顺序固定，失败不留半状态）

`mount(ctx, id, sessionCtx?)`：
1. `base = await retain(id)`（基础定义的用户保留；用于构建/提取 base 内容哈希）；
2. 解析有效覆盖（§3）→ `target` = base 或 variant（variant 走 `ensureVariant`，此时 `users` 仍 0）；
3. **创建 epoch**：`epochKey = {}`；`epochScope = createScope(owner, epochKey)`；`bindScopeParent(epochKey, target.key)`（失败即抛）；
4. `target.users++`；构造完整 `record`（§2.1）；
5. **提交点（单次原子替换）**：`const prev = applied.get(ctx)`；`applied.set(ctx, record)`；若 `prev` 存在：`prev` 的 generation `users--` → `collect(prev.generation)`（compare-delete 见 §3）；注册 `ctx.effect` 销毁时释放（`users--`、collect、`applied.delete(ctx)`、`epochScope.dispose()`）。
6. 成功后：`emit('effective-applied', {sessionId?, ok:true, appliedVersion: record.configVersion, appliedSignature: record.signature, requestedConfigVersion, requestedSignature})`（单次）。
7. 失败路径（步骤 1–4 任一失败）：`epochScope.dispose()`、`target.users` 保持原值、**不碰 `applied`**（旧记录原样）→ 抛错（初次 setup）/发 `effective-applied ok:false`（带旧 applied 版本/签名，已有 agent）。
- 返回 `{ id: baseId }`；`agent-preset/selected` 由 §4.2 的单一 helper 写。
- **错误场景**：`collect(prev)` 失败（dispose 抛错）必须不影响新记录已提交的状态；只记 warn（`logger.warn`）。
- `finally`：`base.users--`（原逻辑），不影响 target 的 users（target 若 = base 则 bind 后 users 置 1，base 的 retain 计数另算——即最终 base users 计数 = 1（若 target=base）或 0（target=variant））。

### 2.3 epoch 创建方

- 本设计把「按当前生效版本建 epoch」的责任放在 **registry.mount（由 controller/subagent 的 setup 调用）**；`dsh-agent-loop` 只负责 turn 生命周期与消费 `view`（`[epochKey, agentKey]`），不在 agent-loop 内建 epoch（与现状 agent-loop 仅建 lifecycle scope 一致）。该点列为 §9 待确认（需与 3/5 探针的 buildEpoch 对齐；若改为 agent-loop 建 epoch，则 mount 只登记 applied）。

## 3. variant generation：键、并发、退役

- `baseContentHash` = `sha256( canonicalJson( { id: baseRecord.config.id, plugins: baseRecord.config.plugins } ) )`（**整个 base 配置内容**，不是「plugins 哈希再加 id」）。
- `variantKey` = `sha256( baseId + "\u0000" + baseContentHash + "\u0000" + canonicalJson(sorted off tuple) )` 的 **64 个十六进制字符**（完整摘要，不截断）。
- `variants` Map：`variantKey → generation`（generation 额外字段 `variantKey`、`variantOf: baseId`、`signature`）。
- `ensureVariant`：
  - 查 `variants.get(variantKey)`：`gen && generations.has(gen.key) && !gen.retired` → 复用；
  - **并发去重**：`building: Map<variantKey, Promise>`；清理放在 async 构建函数自身的 `finally` 里，不用会派生未消费 Promise 的 `.finally()`：
    `const p = (async () => { try { return await buildVariant(...) } finally { if (building.get(k) === p) building.delete(k) } })()`，随后 `building.set(k, p)`；**成功/失败都删除同一 Promise 项**（避免过期 Promise 被复用），且 `p` 的拒绝由 `await` 它的调用方消费（上层 catch 转 `effective-applied ok:false` / 抛错）；失败：`scope.dispose()`、不写 `variants`/`generations`；
  - build：`createScope(owner, opaqueKey)` → `context = scope.ctx.extend({baseUrl: baseRecord.context.baseUrl})` → `mountPreset(context, baseId, filterPlugins(plugins, off))` → `generation = {scope, key: opaqueKey, mount, users:0, retired:false, variantKey, variantOf: baseId, signature}` → `generations.set(opaqueKey, generation)`、`variants.set(variantKey, generation)`。
- **collect（compare-delete）**：`if (!gen.retired || gen.users !== 0) return`；先 `generations.delete(gen.key)`、`if (variants.get(gen.variantKey) === gen) variants.delete(gen.variantKey)`，再 `try { await gen.scope.dispose() } catch (e) { log warn }` —— **索引清理在 dispose 之前、且不受 dispose 抛错影响**；重复 collect 幂等（`gen.collected` 标志）。
- 旧 variant 只在 `users===0` 后被回收；退役（retired）在 desired 版本变化或 base 定义重载时由 registry 标记（`collect` 亦可延迟回收）。

## 4. mount / select / recompose / composeFrom

### 4.1 `mount(ctx, id, sessionCtx?)`
- 第三参 `sessionCtx = { sessionId, cwd, workspaceId }`（可选）：由 controller `:268` 的 setup 闭包（把 `session.id`/workspace 从闭包传给 `presets.mount`）与 subagent `:324`（子 session）显式传；缺省 → 无覆盖（保持原行为）。
- 流程见 §2.2。解析：`this.owner.get('scopeSwitch')?.resolve({ baseId: id, baseDumpHash: baseContentHash, sessionId, cwd, workspaceId, workspacePaths })`（无服务/无 off → target = base）；返回 `{ id: baseId }`。

### 4.2 `select(agent, target)`
- 幂等：`record = applied.get(agent.ctx)`；`record?.requestedBaseId === target && record.signature === resolve(...).signature` → 视为已满足（不重挂）；否则走 `recompose`-等价重建 epoch（用 §2.2 的 mount 内部流程，保留第三参上下文默认从 agent 取）。`locked` 判定不变（`openTurnStartSeq!==null || lastTurn>0`）。
- **`agent-preset/selected` 写入：单一 helper `recordSelection(session, baseId)`**（`stateOf(session) === baseId` 时跳过 append；只写 base id；最多一次）——本包供 `select` 用；controller `reuseSetup :394` 的 append 在**第 3 包必须改为调用同一个 helper `recordSelection`**（不接受在调用点写独立等价 guard）。
- 顺序：epoch 提交成功 → `effective-applied`（单次）→ `recordSelection`；失败：只发 `effective-applied ok:false`（旧 applied），不 append。

### 4.3 `recompose(ctx, id)`
- 保留现语义（仅 blank agent 的切换，由 select 调用）；不是通用运行期配置应用路径；运行期生效走「新 epoch + applied 提交」（dsh-agent-loop 在 turn 边界触发，4/5 degraded 由插件/agent-loop 负责）。

### 4.4 `composeFrom(childCtx, parentCtx)` 与 subagent 的两条互斥路径
- **路径 A（`composition.agentPreset` 有值）**：subagent `:324` `mount(childCtx, id, childSessionCtx)` → 子按**自己**的 session/workspace 解析 effective（有自己的签名则用子 variant；无子上下文则与父同签名）。**不走 composeFrom**。
- **路径 B（无值，`:328`）**：`composeFrom(childCtx, parentCtx)` → 继承父的 `requestedBaseId` 与 `applied` 的 generation：子 `applied` 记录 = `{requestedBaseId: parentRecord.requestedBaseId, baseId, signature: parentRecord.signature, generationKey: parentRecord.generationKey, …子自己的 epochKey}`，`generation.users++`（子与父共享同一 generation）；不重新 resolve。父无 applied（旧拓扑）→ 原 `join(childCtx, parentGeneration)` 回退。
- `composedPreset(parent)` 在路径 A 之前先给 base id（`:294` 的 base 选择读取），保持返回 base。

## 5. `acquireEffectiveScope` 租约

- 解析（同 §4.1 的 resolve，仅用入参 sessionId/cwd/workspaceId）→ `target` = base 或 variant。
- **对实际租赁的 generation**（base 或 variant）都 `target.users++`；`viewScopeKey` = 新不透明 child scope key（`createScope(owner, viewKey)` + `bindScopeParent(viewKey, target.key)`，无长期层）。
- 返回 `{ configVersion, signature, baseId, generationKey, viewScopeKey, [Symbol.asyncDispose] }`。
- dispose（幂等，`disposed` 标志）：`viewScope.dispose()` → `target.users--` → `collect(target)`；重复调用 no-op。
- 冷读调用方迁移：controller `:3230` 的 `acquireScope(agentPreset)` → `acquireEffectiveScope({ requestedBaseId, sessionId, cwd, workspaceId })`（第 3 包改；该文件已在 stage/manifest，8/8）。
- controller `:266-269` `composeAgent` 的 setup 回调目前只收 `agentCtx` → **第 3 包把 session 上下文用闭包传入 setup，再作为 `mount` 第三参传入**（不依赖 ctx 反查）；workspaceId 从 `dsh-workspace` 服务取（§9）。

## 6. 行过滤（同 v2）

`row.id` 为稳定键；缺 ID 不命中；重复 ID 全过滤 + warning；递归规则（读 `flattenRows` 确认）：组行判据 `row.group===true`，子行在 `row.config` 数组；叶子 `row.id`→`entryId`、`row.name`→`moduleName`、`row.disabled`（可为 `!!js` 表达式）。组行自身 id 命中 off → 整组移除；否则递归 `row.config` 过滤子行；叶子 id 命中 → 移除该叶子；缺 id 原样。`list`/`resolve`/`compositionInventory` 只枚举 `definitions`。

## 7. `inspectCompositions`

带 ctx → 该 agent 有效 composition（base id + signature）；无 ctx → 按 base id 去重并附 `variants: [signature…]`。

## 8. 改动清单（同 v2）

- 本包：`dsh-agent-preset-registry/lib/index.js`（§2–§7）。
- 后续包：`dsh-api-session-controller/lib/index.js`（mount 第三参、`:3230` 冷读、`reuseSetup :394` 与 `recordSelection` 幂等）、`dsh-subagent/lib/index.js`（:324 子 session 传递、:328 composeFrom 语义）、`dsh-skill`、`dsh-tools`（`ToolsService.view`：数组 view 时 own 取首 key、`chainLayers` 传整个 view、执行器/guards 传 view）、`dsh-system-prompt`、`dsh-agent-loop`。
- 每个 patched 文件配隔离验证 + 输出归档再送审；全过后 `apply.mjs --apply` → 改 `app.asar` → 重启。

## 9. 待确认（实现前核）

1. `dsh-workspace` 服务接口：从 session/agent 取 `workspaceId`（给 mount 第三参）。
2. ~~`flattenRows` 组行的子列表字段名~~ 已确认：`row.group===true` 组行的子行在 `row.config` 数组；叶子 `row.id`/`row.name`/`row.disabled`。
3. epoch 的创建/提交方：本设计=registry.mount（对照 3/5 探针的 buildEpoch）；若决定由 agent-loop 建 epoch，则 mount 只登记 applied。
4. `serviceFor(agent,name)` 调用点（controller `:3199`、skill-catalog）传的是 agent 还是 ctx；`agent.ctx` 在分离拓扑下的 scope key 归属（长期层）。
5. controller `:3230` 冷读能拿到哪些参数（sessionId/cwd/workspaceId）。

