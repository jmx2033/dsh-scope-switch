# 2/5 注册表 API 映射与冷读设计（v2，按审查意见修订；待审；不改宿主代码）

> 前置：3/5 生命周期探针 v3 通过（71/71，EXIT=0）。本文件只定 2/5 的契约/API/改动清单；
> 不改宿主，不写正式 `lib/`。v2 逐条回应上轮审查 3 条阻断 + 3 条重要。
> 安装源码在审查者仓库外不可读：本文所有路径:行号由**来源会话 grep** 给出（2026-12-15），供核验。

## 0. 已实测/已核实事实（2/5 要解决的）

- `generationFor(ctx)` = `scopeOf(ctx)` → `scopeParentOf` → `generations.get(parent)`（`dsh-agent-preset-registry/src/index.ts:170-173`）。在 3/5 拓扑（`agent.ctx` 为长期 agent key，epoch 是独立子 scope）下 `composedPreset(agent.ctx)`（`:333` 调 `generationFor`）返回 undefined；`serviceFor`（`:341`）、`composeFrom`（`:314`）同理。
- 变体若经公开 `registry.register({id:'gate:…'})`：`definitions` 会收录它 → `list()`（`:193-205`）/ `compositionInventory()`（`:403-412`）/ `resolve(id)`（`:220-227`）/ `select(agent,id)`（`:364-383`）/ `acquireScope(id)`（`:389-397`）都可见/接受 → 泄漏面。
- 真实引用计数（3/5 S9）：`mount` 绑定（`:297-306`，`bind/join:266-289`）+ `acquireScope`（`:389-397`）使 `users` 2→3；先 `unregister()`（`record.generation.retired=true`，users>0 不 collect）不清理；释放绑定→1；释放租约→0→`scope.dispose()`，A/B 各 cleanup 一次。

**来源会话 grep 的调用方清单**（`D:\DeepSeek Harness\resources\app\dsh\node_modules\@deepseek-ai\*\src\*.ts`，排除 `api-catalog`）：

- `composedPreset(` 5 处：`dsh-agent-preset-registry/src/index.ts:316,333`、`dsh-cua/src/index.ts:388`、`dsh-subagent/src/child-agent.ts:142`、`dsh-tool-schedule/src/index.ts:332`
- `generationFor(`：只在 `dsh-agent-preset-registry/src/index.ts`（`:170,181,314,333,341,372`）
- `compositionInventory(`：`dsh-agent-preset-registry/src/index.ts:403`、`dsh-host-plugin-inventory/src/index.ts:107`
- `acquireScope(`：`dsh-agent-preset-registry/src/index.ts:389`、`dsh-api-session-controller/src/skill-catalog.ts:100`
- `serviceFor(`：`dsh-api-session-controller/src/skill-catalog.ts:65`
- `agent-preset/selected`：`dsh-agent-preset-registry/src/index.ts:77,375`、`session.ts:30,41`、`types.ts:66`、`dsh-api-remotes/src/remote-events.ts:28`、`dsh-api-session-controller/src/agent.ts:216,410`、`dsh-cua/src/index.ts:403`、`dsh-headless/src/index.ts:201,210,215`
- 前端：`dsh-client-ui-agent-preset/src/client/settings-store.ts`（默认预设/列表；客户端源码由来源会话再补 grep 行号，标「待核」）

## 1. API 映射（公开/base vs 内部/effective）

| 调用方（全部见 §0 清单） | 现状 | 2/5 新语义 / 新 API |
| --- | --- | --- |
| `composedPreset(agentCtx)`（registry `:333`；cua:388；subagent child-agent:142；tool-schedule:332） | 经 `generationFor` 找 generation | **返回 base 预设 id**（内部改走 §2 映射）；定时任务/子代理 meta/清单等只拿 base。**新增 `requestedPresetOf(agentCtx)` 作为同义正名**，`composedPreset` 保留为兼容 shim（同实现） |
| 需要「实际能力」的消费者（cua:388-407 用预设比较决定工具注册） | 比较 `config.agentPreset` | **`effectivePresetOf(agentCtx)` → 捕获句柄** `{ baseId, signature, epochScopeKey, generationKey }`（来自 **applied** epoch）；CUA 改为 composition provider 内按「该 epoch 的组成是否含该行」判定，不做 id 比较 |
| `serviceFor(agent, name)`（`:341`；skill-catalog:65 经它取服务） | `generationFor(agent.ctx)` | **`epochGenerationFor(agentCtx)`**：① `effectiveByAgent.get(scopeOf(agentCtx))` → generation → `serviceForMount`；② 沿 `scopeParentOf` 向上找（任意深度子 scope）；③ 旧 `generationFor` |
| `composeFrom(child, parent)`（`:314`） | `generationFor(parent.ctx)` | 父的 applied epoch 的 generation（同一映射）；新子代理继承父**基础选择**、按自己 scope 重算有效组成 |
| `mount(ctx, id)`（`:297-306`） | 任意 id | 只接受 base id：`resolvePublic(id)` 拒 `gate:` 内部 id（**在 `retain` 之前**，不产生 bind/users 副作用） |
| `select(agent, id)`（`:364-383`） | 直接 recompose | 只接受 base id（在进入队列/读 turnBoundary 前校验）；内部有效组成走新映射；`agent-preset/selected` 只写 base id；空白锁保持 |
| `list()`（`:193-205`）/ `compositionInventory()`（`:403`）/ `resolve(id)`（`:220`） | 列全部 definitions | 过滤内部变体定义；`resolve(gateId)` → `agent-preset/not-found` |
| `acquireScope(id)`（`:389`；skill-catalog:100 冷读） | 任意 id | 只接受 base id；**新增** `acquireEffectiveScope`（§3）；skill-catalog 改走新 API |
| `remoteExportList` / 前端选择器 / settings-store / host-plugin-inventory | 看到全部 definitions | 只见 base 列表 |

内部变体：不进 `definitions`；放 `internalVariants: Map<signature, GenerationRecord>`，内部入口 `effectiveGeneration(baseId, scope)` 懒构建（签名 = baseId + base 规范化 dump 哈希 + 排序关闭行）；`register` 的 loader-inject owner ctx 与 entry 相对 specifier 约束沿用 3/5。
`generationFor` 旧实现保留为回退分支。

## 2. `agentCtx → epoch → generation` 映射与提交原子性

- 新 `effectiveByAgent: WeakMap<agentScopeKey, { baseId, signature, epochScopeKey, generation }>`（key = `scopeOf(agent.ctx)`，长期 agent key）。
- **写入点 = applied 指针同一次同步提交**：宿主提交步骤内先 `effectiveByAgent.set(agentKey, …)` 再（同一 tick 无 await 间隙）设置 `agent.applied = { …, epoch }`（或反之但同一同步块）；**构建/取消/提交失败不改 map**（旧 applied 对应旧 map 原样）。
- **撤下旧 epoch 用 compare-delete**：`effectiveByAgent` 的值带 `epochScopeKey`；清理旧 epoch 时 `if (map.get(key)?.epochScopeKey === oldEpochKey) map.delete(key)`。旧 epoch 的迟到清理（3/5 的 `retire`/dispose 异步）不得删除新 epoch 的映射。
- **`scopeOf(ctx)` 契约**：
  - 长期：`scopeOf(agent.ctx) === agentScopeKey`（`agent.ctx` 始终长期 scope）。
  - epoch 子 scope：`scopeOf(epoch.scope.ctx) === epochScopeKey`；其 `scopeParentOf(epochScopeKey) === generationKey`（生成链：epoch → generation → …）。
  - `epochGenerationFor(ctx)` 沿 `scopeParentOf` 逐级向上查（**任意深度子 scope 都支持**，不只一层），命中 `effectiveByAgent`（其 epochScopeKey）或 generation key 即止；再回退旧 `generationFor`。
- `generationFor` 旧分支：仅当 `scopeOf(ctx)` 的 parent 就是 generation key 时命中（兼容现有直接以 generation scope 传 ctx 的内部调用）。

## 3. 配置快照与冷读 `acquireEffectiveScope`

**配置模型（configVersion 的来源）**：插件自有 store（4/5 的持久化并入；2/5 先定契约、原型用内存实现）：

```
ScopeConfig = {
  version: number,                              // 单调递增；与内容同一次原子写（temp→rename）
  updatedAt: string,
  workspaces: { [workspaceId]: { off: string[], on: string[] } },
  sessions:   { [sessionId]:   { off: string[], on: string[] } },
}
```

- `configVersion` = 上述 store 的 `version`（**不是** agent-preset 配置/默认预设版本）。
- `requestedBaseId` = **调用方传入的基础预设选择**（会话记录的 `agentPreset` 投影/头，或新建/`select` 的请求，缺省 `agentPresets.defaultId`）；**不是** store 的字段，也不改。
- **原子快照**：`acquireEffectiveScope` 进入时取一次 `{ config: structuredClone(store), version }`，全部解析基于此快照，保证 signature/baseDisabled/覆盖/version 来自同一版本（不混读 v1/v2）。

**解析规则（同一快照内）**：
1. 工作区：显式 `workspaceId` 优先；否则 `cwd` 规范化后与各工作区 **path 精确相等**（`dsh-workspace` 的 canonical path 规则）确定；都没有 → 无工作区。`workspaceId` 未知 → 无工作区（记 warning，不抛错）；`workspaceId` 与 `cwd` 同时给且不一致 → 以 `workspaceId` 为准。
2. 会话：`sessionId` 在 `sessions` 中 → 应用；**未知 `sessionId`（有值但不在 `sessions` 里）→ 按无会话覆盖并记 warning**；**未提供 `sessionId` → 无会话覆盖且静默**（不记 warning）。
3. `off = ((baseDisabled ∪ ws.off) − ws.on ∪ s.off) − s.on`，最后 ∪ `baseDisabled`（**base 禁用行永远不可被 on 打开**）。
4. `signature = h(baseId + sha256(base 规范化 YAML dump) + sorted(off))`。
5. 返回值（**固定句柄**）：
   ```
   { configVersion, signature, baseId, generationKey, viewScopeKey, [Symbol.asyncDispose] }
   ```
   - `viewScopeKey` 是**仅冷读的 composition view scope key**（父链 = generation scope）；**不含 agent 长期层**（冷读没有 agent）。
   - 活跃 Agent 的读取用 `[epochScopeKey, agentScopeKey]`（3/5 view），其中 `epochScopeKey = effectivePresetOf(agentCtx).epochScopeKey`（仅 applied）。
   - `[Symbol.asyncDispose]` 归还 generation 引用（`users--` + collect，复用真实 registry 语义；持有期间 `unregister` 不清理）。
- **冷读 = 已保存（saved）配置版本**；**活跃读取 = applied 版本**。取 lease 后配置变化不影响该 lease 的 `configVersion/signature/viewScopeKey`；新 lease 用新版本。
- 与 `acquireScope(baseId)` 共存（后者只按 base，无覆盖）。

## 4. 通知契约与前端刷新

| 事件 | 何时发 | payload | 语义 |
| --- | --- | --- | --- |
| `agent-preset/effective-saved` | **保存成功**（store 写入+version 自增成功）后；保存失败**不发** | `{ target: { kind: 'workspace' \| 'session', id }, configVersion, requestedBaseId, requestedSignature }` | 前端只更新「已保存/待生效」（冷视图、pending 标志）；**活跃视图不动** |
| `agent-preset/effective-applied` | applied 指针提交成功 / 构建提交失败 时 | 成功：`{ sessionId, ok: true, appliedVersion: 新 configVersion, appliedSignature: 新签名, requestedConfigVersion, requestedSignature }`；失败：`{ sessionId, ok: false, appliedVersion: 旧版本, appliedSignature: 旧签名, requestedConfigVersion, requestedSignature, reason }` | 成功事件在指针与 §2 映射提交**之后**发；失败只描述请求版本 + 实际旧 applied |
| `agent-preset/effective-cleanup-failed` | 提交成功后旧 epoch 清理失败（3/5 S6 路径） | `{ sessionId, epochId?, error }` | **不是应用失败**：applied 仍是新版本；只报错误、前端提示 |

前端规则：saved → pending/冷视图；applied ok → 用 `appliedVersion/appliedSignature` 更新活跃视图，`requestedSignature===appliedSignature` 清 pending；applied ok=false → 保留旧 applied 视图 + 错误提示；cleanup-failed → 只提示错误，不改活跃视图；保存失败 → 无 saved，保留旧保存态 + 错误。
探针必须分别覆盖：保存失败（无 saved）、构建/提交失败（applied ok=false + 旧 applied）、成功提交后清理失败（applied ok=true + cleanup-failed，**不**误报应用失败）。
（真实 GUI 前端刷新只按事件规则模拟断言，标注「未验证真实 GUI」。）

## 5. 改动范围（2/5 vs 3/5 已验 vs 后续）

- **2/5 必改（本设计要实现的契约/API）**：`dsh-agent-preset-registry`（§1/§2/§3）、**view 多 key 机制**（`dsh-scope` 或 helper：同时合并 agent 长期层与当前 epoch 层；优先级/去重按 v8 §1.1；3/5 只模拟了 NamedEntries 合并，**真实多 key 派发未验证**）、`dsh-tools`/`dsh-system-prompt`/`dsh-skill` 读取改 view（**`ResolvedToolSet.view(scope)` 不能用 view 对象与 agent 对象引用恒等** `scope !== agent`，要按稳定 view/agent 身份（view 句柄里的 agent key / scopeViewId）比较）、`dsh-subagent`（childSessionMeta 读 base）、`dsh-tool-schedule`（读 base）、`dsh-cua`（provider 能力谓词 + 读 base）、`dsh-host-plugin-inventory`/`dsh-client-ui-agent-preset` settings（列 base、默认预设只存 base）、**saved 配置版本/事件生产者**（scope-switch store + `effective-saved`）、**Web 前端订阅者**（`dsh-web-app` 侧读取 `effective-*` 刷新；具体包/文件由来源会话补核，标 TODO）。
- **3/5 已验（不再改，只接）**：epoch 生命周期、provider 隔离、版本快照、候选失败/取消/销毁、读租约/共享 generation 计数（harness 层）、清理重试（真实 `scope.dispose` 前注入）。
- **后续**：4/5 degraded / lastGood 持久化 / 保存失败回滚；5/5 部署（先修 `standard.patch.yml` 0 字节、`app.asar` 改名实验、回滚清单）。

## 6. 2/5 原型探针断言（`prototype/registry-api-probe.mjs`，不改宿主）

1. **固定 fixture（防恒真）**：先建 base 预设 `standard`（真实 `register` 成功 + generation 存在 + fixture apply 过）→ 建 agentScope（长期 key）+ epoch 子 scope（`bindScopeParent(epochKey, genKey)`，已 mount）→ 断言 `composedPreset(agent.ctx) === undefined` 仅在这种已注册已挂载条件下测（附断言 `registry.definitions.has('standard') && !!def.generation && appliedPlugins`）。
2. **泄漏面 + 包装**：真实 `register` 一个 `gate:…` 变体后：`list()` 含 gate、`compositionInventory()` 含 gate、`resolve(gate)` 成功、`acquireScope(gate)` 成功；包装（过滤/拒绝）后：`list()`/`compositionInventory()` 不含、`resolve(gate)` → not-found、`acquireScope(gate)` 拒绝、`mount(validCtx, gate)` 拒绝且**真实 `gen.users` 前后不变**（基线：base 已 mount 一个绑定）、`select(fakeAgent, gate)` 拒绝且 `fakeAgent` 的 `requested`/`applied` 标记不变（用最小 Agent fixture：至少 `{ id, session:{append}, ctx }`；校验发生在消费 agent 之前）。
3. **映射**：`requestedPresetOf(agentCtx)` 在两次提交/失败后始终 base；`effectivePresetOf(agentCtx)` 返回 handle；**两次真实提交对照**：提交 A → handle1；提交 B → handle1 仍记 A（epochScopeKey 不变）、handle2=B；构建/提交失败 → handle 仍旧（= applied 未变）。
4. **冷读**：`acquireEffectiveScope` 覆盖优先级（session > workspace > base）、`baseDisabled` 强制（on 不能开 base 禁用行）、缺 session/cwd 行为、未知 workspace/session 行为；**原子版本固定**：v1 lease 期间 store 升到 v2 → 旧 lease `configVersion/signature/viewScopeKey` 不变、新 lease 为 v2；真实 `users` 关系：lease 前 `unregister` vs lease 后 `unregister`、lease 释放前后 `users` 与 cleanup 计数（复用 3/5 S9 语义）。
5. **通知**：保存成功→saved 1（含 target/configVersion/requestedSignature）；保存失败（注入 store 写错误）→ 无 saved；应用成功→applied(ok:true, appliedVersion=新, appliedSignature)（在指针/映射提交后发）；构建/提交失败→applied(ok:false, appliedVersion=旧, appliedSignature=旧)；**提交后清理失败**→applied(ok:true) + cleanup-failed（不误报 ok=false）。按事件序列断言前端规则：saved 后活跃视图仍旧；applied ok 后新；失败保留旧（说明真实 GUI 未验证）。
6. **记录项（非行为断言）**：列出被包装/替换的 registry 函数与新增函数清单，以及真实 `gen.users` 读数；文档里单列。

通过后进入 4/5 与 5/5。**审查者请核**：§0 调用方清单是否漏（对照其可访问范围）、§2 原子性与 compare-delete 是否成立、§3 版本/冲突/未知语义、§4 事件形状、§6 断言是否可测且非恒真。
