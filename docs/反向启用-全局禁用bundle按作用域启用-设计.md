# 反向启用：全局未启用的 host bundle 按工作区/会话启用 — 设计 v6（按复审 910a21d6 修订；待审；**尚未实施**）

> 状态：仅设计。现有实现未变（Patch 1–10 / manifest 9 文件）。
> v6 只修 910a21d6 的必改/小修：① **deny 同源**：deny 归 app-boot 内建规范 `scopeDenyContext()`（自身/PROTECTED/manager ownerEntryId/management-required；常量由 Patch 11 从 plugin-manager 原文复制并断言一致），boot 与 plugin-manager `scopeCandidates` 都调同一 `scopeBundleCandidate`（**不再由调用方传 deny**）；② **同 seq 成对事件**：客户端按事件类型分别幂等合并（`lastHostSaveSeq` 管 effective-saved(host)；`lastProvSeq` 管 provisional-changed；同 seq 不互相吞），并把最近 runtime 放进 `/state.host.provisional.lastRuntime`（重拉不丢 needsRestart/error）；③ **seq 分配点**：config store 的 `#commitLocked` 共同提交区（save/update/rollback 全走），rollback 的**整个** store 调用（提交+事件+host 变 reconcile）包在插件 `withHostOpLock` 内；④ **6 格矩阵**（selected：normal / last-good / unknown × config：ok / bad）逐格公式；⑤ onTokens 伪代码写全（workspaces[*].on、sessions[*].on；坏结构按 schema 报 `config-unavailable` 类警告）。
> 目标不变：已安装但全局未启用的 bundle，可由某工作区/会话 `覆盖·开` 使**模型可见四类**（工具/命令/提示与上下文注入/技能）生效，其它范围默认屏蔽；不改 `dsh.profile.bundles`；非模型副作用（HTTP/MCP/连接/事件/UI）仍全局生效（用户允许名单即确认）。

## 1. 身份映射（同 v4；`scopeOwners` 纯身份）

| 名 | 例 | 用途 |
|---|---|---|
| `bundleKey` | `@local/dsh-scope-switch` | profile `bundles`/deps 键、`listBundles().name`、UI `row.id`、**配置 off/on 令牌**、允许名单 |
| `packageName` | `dsh-scope-switch` | `package.json.name`、包目录身份 |
| `fullEntryId` | `group:child`（`EntryTree.sep`=`:`） | Loader entry 完整身份（`loader.entries()` 的 `id`） |
| `ownerKey` | `dsh-scope-switch` | 四过滤服务比较键 = `barePackageName(entry.options.name)` |

- `scopeOwners(bundleKey)`（plugin-manager 暴露、同步、**纯身份**——不看 allowlist/安全门/selected；失败**不** fallback `barePackageName(bundleKey)`）：
  1. `dir = realpath(resolveBundleDir(...))`、`manifest.name`（读失败→`{mapping:'unmapped',reasons:['manifest-unreadable']}`）；
  2. app-boot 新 helper `scopeBundleEntriesRaw(binName, context, bundleKey)`（§4）→ 锚定前 raw 行、`fullId` 递归（`EntryTree.sep` join；**缺 id 行 → `id-unmapped`，不出现在 entryIds**）；
  3. 叶子 `ownerKey = barePackageName(rawName)`（拿不到→`unmappedEntryIds`）；group 只入 entryIds；
  4. 返回 `{bundleKey, packageName, dir, entryIds[], ownerKeys[], ownersByEntryId, unmappedEntryIds[], mapping:'ok'|'partial'|'unmapped', reasons[]}`；
- 缓存：key = realpath + mtimeMs + size 覆盖 profile `package.json`、bundle `package.json`、全部 bundle patch 文件、allowlist、config.json（+ selected 层涉及文件）；`pluginManager.invalidateScopeCache()` 在 install/remove/apply 后清；mtime 变化自动失效。
- Settings `listPlugins` 过滤 provisional：full entryId 归属（bundle 的 `entryIds` ∩ loader entries）。
- 行源（plugin-manager `applicableBundles()`）：`selectedKeys` ∪ `listBundles` 中 `installed===true || availability==='installation'` ∪ 现有 config 令牌（`stale`）。

## 2. 安全门（可执行契约；同 v4）

- **AND**：作者 `dsh.scopeSafe === true` **且** 用户 `<profileContext.home>/plugin-scope/scope-safe-bundles.json` 的 `bundles` 含该 `bundleKey`（元素 string；格式坏→无候选+warning）。
- 路径：`dsh.bundle` 存在；`bundlePatchPaths(dir,bundle)` 每个文件 `realpath` 在 `realpath(dir)+sep` 内（`patch-outside`）。
- **raw 锚定前校验**（§4 helper；不用 `applyPatches` 宽容行为）：任意 `isJsExpr`→`js-expression`；op 键 ⊆ `{id,insert}`（非 insert→`overrides-not-allowed`；`id` 若出现须字面 string）；insert 行键 ⊆ `{id,name,group,config}`：**`id` 必须非空字面 string**（`missing-id`/`duplicate-id`）；group 行须 `group:true`+非空 `config` 数组递归、不得带 name；叶子须字面 `name` 且无 group/config；其余键（`disabled` 即使 false、`inject`、顶层 `disabled` 等）→`disallowed-field`；顶层 `insert+id` 目标须本 bundle 先前引入的 group 容器（`foreign-group`）。
- **全层 ledger**（§4 同一 pass）：按序 selected bundles' raw patches（`dsh.profile.bundles` 序、bundle patch 文件声明序）→ profile `cordis.patch.yml` → `<home>/cordis.patch.yml` → `context.overlays` → 候选 provisional（按 config on 去重序逐个）；记录 `ids→fullId`、`groups`、owner 层信息；**前置层存在 id-less 行（无法确定真实 Loader fullId）→ 候选全部 `prior-idless` 不可加载（fail-closed）**；候选 insert 的 fullId 已存在→`foreign-id`；group-insert 目标须本 bundle 集合；通过才并入 ledger。
- **name/包身份**：叶子 `rawName` 必须 `===packageName` 或 `packageName+'/'` 前缀（拒相对/绝对/file URL/`node:`/内建/跨包→`non-package-name`）；从 `packageDir/package.json` resolve 后 realpath 必须在 `realpath(dir)` 内（`name-outside-package`）。
- **deny（v6 同源；app-boot 内建规范）**：`scopeDenyContext()` 由 app-boot helper 自带 = `{self: ['dsh-scope-switch'], protected: <PROTECTED_PLUGINS 同列表常量>, managerOwnerIds: <ownerEntryId 同常量>}`；常量由 `make-patches.mjs` 在生成 Patch 11 时从原始 `dsh-plugin-manager` 文本中**提取并断言相等**（漂移则生成失败）。判定：bundle（bundleKey 或 packageName）∈ self/protected，或其 raw rows 含 protected 名 / `include:${id}` === managerOwnerId → `management-required`；`scopeBundleCandidate(binName, context, bundleKey)` **不接收 deny 参数**；plugin-manager 的 `scopeCandidates()` 也只做行枚举后调它（无私有 deny）。额外运行态拒绝（`removing` 等）走 §3 校验，不在候选安全门内。`assertBundlePlatform`、`evaluatePluginCompatibility`（未豁免）照旧。
- 失败 → `eligible=false + reasons[]`（码集同 v4：`no-user-ack/no-author-decl/not-bundle/unresolved/patch-outside/bad-patch/js-expression/overrides-not-allowed/missing-id/duplicate-id/disallowed-field/foreign-id/foreign-group/non-package-name/name-outside-package/id-unmapped/owner-unmapped/prior-idless/protected/self/manager/platform/compat`）；app-boot 加载时 skip + warn。

## 3. 策略 / resolver / fail-closed 公式（v5 统一）

- **启动/运行时 on-set 来源（统一）**：`config.hostPlugins`；显式提取：
  ```
  const onOf = (layer) => Array.isArray(layer?.on) ? layer.on.filter((x) => typeof x === 'string') : []
  const onTokens = [...new Set([
    ...Object.values(config?.hostPlugins?.workspaces ?? {}).flatMap(onOf),
    ...Object.values(config?.hostPlugins?.sessions ?? {}).flatMap(onOf),
  ])].sort()
  ```
  - 缺 `hostPlugins`/`workspaces`/`sessions` → 各自缺省视作 `{}`（旧配置兼容，`onTokens=[]`，无警告）；
  - `config` 缺失/不可读/JSON 坏 / 结构坏（`hostPlugins` 非对象、`workspaces/sessions` 非对象、层非对象或 `on` 非 string[]）→ `onTokens=[]` + 警告 `config-unavailable`（boot 不追加 provisional；运行时 desired=∅）；与 `lib/config.js` `isValidConfig`（`validHost`/`validRows`）同判据；
- **resolver（ownerKey 集合运算；v5 明确翻译）**：
  - `scopeOwners(k).ownerKeys` 翻译每个令牌；`translate(layer) = union(layer.off/on tokens 各自 ownerKeys)`；unmapped 令牌不产生 key（warnings `unmappedEntries`）。
  - `offKeys(ws, sess) = (baseOff ∪ T(ws.off) ∪ T(sess.off)) − T(ws.on) − T(sess.on)`。
  - `inheritedOff`：workspace 面板 = `baseOff`；session 面板 = `(baseOff ∪ T(ws.off)) − T(ws.on)`。
- **`hostOffForSession(sessionId)`（同步）**：
  - `selectedKeys`（三态，v6 明确）：读 `<profileContext.dir>/package.json` 的 `dsh.profile.bundles`（缓存 dir+mtime+size）：
    - **normal**：本次读成功 → 用新值并更新缓存；
    - **last-good**：本次读失败但缓存有上次成功值 → 用缓存值 + 警告 `selected-lastgood`；
    - **unknown**：从未成功读过（含首次即失败）→ `selectedUnknown=true`；
  - `loadedProvisionals`：loader entries 完整 `id` ∩ 各 `scopeOwners.entryIds`（非 selected 的 bundle）；`loadedOwners = ownerKeys(loadedProvisionals)`；unmapped loader entries → `unmappedEntries` 警告；
  - `desiredP = onTokens ∩ provisionalEligible`；`desiredOwners`；`pendingLoad = desiredP \ loadedProvisionals`；`pendingRemoval = loadedProvisionals \ desiredP`；
  - **统一公式（6 格矩阵；v6 修正）**：`allOwnedOwners = ownerKeys(所有 loader entries 可归属包)`；`baseOff = selectedUnknown ? allOwnedOwners : (loadedOwners ∪ desiredOwners)`；`configUnavailable → desiredOwners=∅、scope 层（T(ws/sess off/on)）=∅`；**`selectedUnknown=true` 时额外忽略 scope on（不允许 on 解掩码）**。
    | selected 状态 × config | baseOff | scope 层（ws/sess T） | warnings |
    |---|---|---|---|
    | normal × ok | `loadedOwners ∪ desiredOwners` | 生效（公式 §3 resolver） | — |
    | normal × bad | `loadedOwners`（desired=∅） | ∅ | `config-unavailable` |
    | last-good × ok | `loadedOwners ∪ desiredOwners`（用缓存 selected） | 生效 | `selected-lastgood` |
    | last-good × bad | `loadedOwners` | ∅ | `selected-lastgood` + `config-unavailable` |
    | unknown × ok | `allOwnedOwners`（全可归属掩码；忽略 scope on） | ∅ | `selected-unknown` |
    | unknown × bad | `allOwnedOwners` | ∅ | `selected-unknown` + `config-unavailable` |
    （`loaded`/`desired` 为空且 normal 时 baseOff 可为 ∅。）
  - `/state`：`host.rows[]`（并集行源；`{id,label,selected,installed,scopable,provisionalEligible,provisionalLoaded,eligibleReasons[],stale?}`；`scopable = selected || provisionalEligible`）；`host.ownerKeys`；`host.provisional = {desired,loaded,pendingLoad,pendingRemoval,unmappedEntries,version,seq,lastRuntime}`（`lastRuntime = {version,seq,changed,reconciled,needsRestart?,restartReason?,error?,warnings?}|null`：最近一次 host 保存触发的 reconcile 结果，**内存保存，重启 null**；重拉 `/state` 不丢 needsRestart/error；无变化保存 → lastRuntime 保留上一次或置 `{version,seq,changed:false}` 由实现统一为“最近一次 host 操作”），**`host.provisional.lastRuntime` 供保存后/刷新后渲染**；`host.inheritedOff`（ownerKey 数组，按上式）；`effectiveOff`（完整公式）；`warnings` 去重（`selected-unknown` 出现时不再重复 `config-unavailable` 之外的口径冲突——按实际违规项各自列出）。
  - 行源并集含 selected 缺失行（`installed:false`, `selected:true`, `scopable:true` 保持现有 off/on 行为）；`orphanOn` 保留+warn；`dsh-scope-switch` 自身永不候选。
- **stale 校验（在 `store.update` mutator 锁内、与同 `(kind,id)` 旧层比）**：顺序：1) 形状（string[]，section 合法）；2) `pluginManager.scopeRemoving(name)` → 409；3) 逐令牌：valid（selected∪eligible∪行源存在）keep；invalid 且 ∈旧层 → 丢并记 `droppedStale`；invalid 且 ∉旧层 → throw（400 `invalid` / `invalidFields`）；4) `on` 胜归一化 → 写；返回 `{saved,version,seq,droppedStale?}`。

## 4. 预加载 / raw helper（宿主补丁 A：`dsh-app-boot`）

- **数据流（v5 明确）**：
  - app-boot 自己解析 bundle（不依赖 plugin-manager，避免循环）：`realDir = realpath(resolveBundleDir(binName, bundleKey, context.installAnchor, context.dir))`；`manifest = readProfileManifest`；`patchPaths = bundlePatchPaths(realDir, manifest.dsh.bundle)`（声明顺序，逐个 realpath 校验在 realDir 内）；`loadRawBundlePatches`：以 `entryListSchema`（yaml JSON_SCHEMA + JsExpr）读文件**不锚定/不改写**（保留 `!!js` 与原始 name）。
  - `scopeBundleCandidate(binName, context, bundleKey)`（**v6：不接收 deny 参数**，内部 `scopeDenyContext()` 规范） = §1 映射 + §2 全套（raw 校验→ledger→包身份→deny）；`scopeProvisionalPatches(binName, context)` 在 `readProfilePatches` 内用 **onTokens（§3 公式）** 逐 bundleKey 调候选；**selected 不可读（profile manifest 读取失败）→ 不追加任何 provisional + warn `selected-unknown`**。
  - plugin-manager 只做行枚举（`applicableBundles()`），其 `scopeCandidates()` 调 app-boot 同一 `scopeBundleCandidate(binName, context, bundleKey)`（**无私有 deny**；两边 deny 完全同一套 `scopeDenyContext()`）；行源里的 `bundleKey` 即 `listBundles().name`/selected keys。
- **ledger 在同一 `readProfilePatches` pass 构建**（§2）：需要各前置层的 raw rows：
  - selected bundles：`readBundlePatches` 同时返回/另取各 bundle 的 raw patch 数组与顺序（app-boot 以 `loadRawBundlePatches` 读同文件）；
  - profile patch 文件 `<profile.dir>/cordis.patch.yml`、`<home>/cordis.patch.yml`、`context.overlays`：以 raw 读（同 schema）逐个 op 应用到 ledger（只记 id/group 归属，不执行 `!!js`/不解析 name；出现无法静态归属的 op → `prior-opaque` → 候选 fail-closed）；
  - **前置层（含 selected/profile/home/overlays）存在 id-less 行 → `prior-idless`，候选全部不可加载**（不能确定真实 Loader auto-id，不能证明无碰撞）；
  - ledger 结果在通过后并入候选行，供后续候选/`applyPatches` 实际 compose 使用（compose 仍走 `loadOverlayPatches`+`composeEntries` 得到真实 entries）。
- 导出 helper：`scopeBundleCandidate`、`scopeBundleEntriesRaw`、`loadRawBundlePatches`、`scopeProvisionalPatches`、`scopeBuildLedger(binName, context)`（测试用，返回 ledger 摘要）。
- `readProfilePatches` 在 `readBundlePatches(...)` 之后追加 `scopeProvisionalPatches(...)`（每调用一次算一次，不缓存跨调用；boot/HMR 一致）；失败逐 bundle try/catch+warn（限频）；不改 profile 文件、不写盘。

## 5. 运行时保存 / reconcile / seq / 并发（v5 明确）

- **锁与队列**：
  - 插件暴露 `scopeSwitch.withHostOpLock(fn)`（插件级 Promise 队列互斥）；`/apply` host 节保存整段（校验写→reconcile→事件）在 `withHostOpLock` 内；`store.update` 只锁写入，随后 `hmr.runExclusive(reconcile)`；**任何路径都不得“持有 store 锁等待 HMR”**（update 先完成释放）。
  - rows 节保存不进 `withHostOpLock`（仅 store 锁）。
- **`seq` 域（v6 明确）**：`seq` = 插件全局写序号，分配点在 **config store 共同提交区 `#commitLocked` 内**（`save`/`update`/`rollback` 都经过它；锁内 `seq = ++this.#seq`，与 `version` 同序；不持久化，重启归 0）；`#commitLocked` 返回/带出 `seq`，`#emitSaved` 一律写入 `{version, seq}`；**所有 `effective-saved` 事件都带 `{version, seq}`**（rows/host 同规则）。
  - host 保存的 `effective-saved` 与其触发的 `provisional-changed` **同 `seq`/同 `version`**。
  - `dropBundleEverywhere`：走 `store.update`（新 seq；`target.section:'hostPlugins'`；发 `effective-saved`）——它不自带 `provisional-changed`（调用方 remove 流程随后 reload 并各自 emit 事件见 §6）。
  - `rollback`：config.rollback 提交同样经 `#commitLocked`（分配 `{version,seq}`，按差异 section 发 `effective-saved`，同一 seq）；**插件 service 的 `rollback(applyFn, opts)` 包装把整个 `store.rollback` 调用（提交+事件+若 host 节变则 reconcile+provisional-changed 同 version/seq；无 hmr→`restartReason:'no-hmr'`）包在 `withHostOpLock` 内**——回滚提交不得在等锁期间被 remove/drop 交错。
- **host `/apply` 流程**（`withHostOpLock` 内）：
  1. `store.update(mutator)`（§3 校验）；失败→400/409（无 seq/无事件）；成功→`{version, seq, droppedStale?}` + `effective-saved{version,seq, target.section:'hostPlugins'}`。
  2. 计算新旧 desiredP vs loadedProvisionals：相同 → 无 reconcile/无 provisional-changed，返回 `runtime:{version,seq,changed:false}`；
     不同 → no hmr：`runtime:{version,seq,changed:true,reconciled:false,needsRestart:true,restartReason:'no-hmr'}`；有 hmr：`await hmr.runExclusive(() => hmr.reconcileProfile([]))`，`rr = r?.restartReason ?? r?.pending?.[0]?.reason`：`rr===undefined` → reconciled:true；否则 `needsRestart:true,restartReason:rr`；throw → `error:String(e)`；
     然后 emit `provisional-changed {version, seq, runtime, provisional:{desired,loaded,pendingLoad,pendingRemoval}}`（失败也发，带 error；无变化不发）。
  3. 响应 `{saved:true, version, seq, droppedStale?, runtime?, provisional?}`。
- **客户端合并/去旧规则（v6：按事件类型分别幂等，不互吞）**：
  - 三个游标：`lastHostSaveSeq`（`effective-saved` 且 `target.section==='hostPlugins'`）、`lastProvSeq`（`provisional-changed`）、`lastRowsSeq`（其它 `effective-saved`）。
  - `effective-saved(host)` seq n → 若 `n >= lastHostSaveSeq` 则合并（更新 layer/version），`lastHostSaveSeq=n`；若 n < 忽略。
  - `provisional-changed` seq n → 若 `n >= lastProvSeq` 则合并（runtime/provisional/loaded 等），`lastProvSeq=n`；**同一次保存的 effective-saved(n) 与 provisional-changed(n) 各自更新各自游标，先到的 effective-saved 不会吞掉后到的 provisional-changed（反之亦然）**；同 seq 重复事件幂等（重放合并相同字段）。
  - `effective-saved(rows)` seq n → 与 `lastRowsSeq` 比较；rows 保存插进 host 保存 reconcile 期间得到更高全局 seq **不影响** host/prov 游标比较。
  - **重拉 `/state`**：`/state.host.provisional.{version,seq}` 设 `lastProvSeq`（若更大）；**`/state.host.provisional.lastRuntime` 作为 runtime 展示来源**（needsRestart/restartReason/error/warnings 不因刷新丢失）；`/state.version` 为配置版本；`/state` 到达后以它为准重画（local 未消费的 runtime 以 seq 大者为准）。
  - 保存/事件后一律重拉 `/state`（断线/错过事件最终一致）；请求 in-flight 禁按钮。
- 客户端 UI：in-flight 禁用保存；`saved` toast；runtime needsRestart（含 restartReason）/error 另条；`droppedStale`/`invalid`/409 `removing` 文案；banner（pendingLoad/pendingRemoval/orphanOn/unmappedEntries/needsRestart/error）；行判定 `!row.scopable → 不可用+reasons`；`selected` 行照旧；候选行继承=继承·关。

## 6. 卸载与库存（宿主补丁 B：`dsh-plugin-manager`，Patch 12）

1. `listPlugins()`：按 **fullEntryId** 剔除 provisional（`entryId ∈ owners.entryIds` 且 bundle 非 selected）；bundle 卡片（selected）仍 `enabled=false`。
2. `scopeCandidates()`/`scopeOwners(bundleKey)`/`invalidateScopeCache()`/`scopeRemoving(name)`：行源 `applicableBundles()`；候选逐行调 app-boot `scopeBundleCandidate(binName, context, bundleKey)`（**同一规范 deny，无私有 deny**）；映射缓存 §1。
3. **`removeBundle(name)` 改写（v5 明确锁序与结果合并）**：
   - 入口：`this.scopeRemoving.add(name)`（覆盖整个 `change()`，含 pnpm、两次 configure；`finally delete`）；然后 **先取插件 host 操作锁**（若 `ctx.get('scopeSwitch')?.withHostOpLock` 存在）：
     `return await scope.withHostOpLock(() => this.#removeBundleFlow(name))`（原 `change(...)` 逻辑移入）。**锁序固定**：`withHostOpLock`（先）→ `change` 的 `withFileLock` → `configure=hmr.runExclusive`；host `/apply` 同序（`withHostOpLock` → store 锁释放 → hmr）。因此：remove 不会在持有 HMR 锁时等待正等 HMR 的 host 保存；在途 host 保存持锁 → remove 等待其（完成 reconcile）→ 再进入；`removing` 已置位使之后的 `/apply` 在锁内校验 409；无死锁（任何路径不同时持 store 与 HMR 等待对方）。
   - 在 HMR exclusive 的 configure op 内：
     - provisional 存活判定：`name` 非 selected 且（`bundleEntryFullIds(name)` ∩ `loader.entries()` 的 `id` ≠ ∅ 或 onTokens 含 name）；
     - **无 hmr**：存活 → 抛 `ManagementFailure('provisional-loaded')`（不改 config、不 pnpm remove；提示清 on/重启后移除）；
     - **有 hmr**：`drop = await scopeSwitch.dropBundleEverywhere(name)`（`saved!==true` → 抛错中止，不 deselect、不 pnpm）；`const rel = await this.reload()`（已在 exclusive，内部直接 `hmr.reconcileProfile`）；`rr = rel?.restartReason ?? rel?.pending?.[0]?.reason`；`rr!==undefined` → 抛错中止（需重启）；**再确认** `bundleEntryFullIds(name)` 与 `loader.entries()` 交集为空（否则抛 `provisional-still-loaded`）；`Object.assign(result, rel)`（合并 warnings/restartReason 等新结果：`delete result.restartReason` 当无 rr；原 change 结尾 `delete result.restartReason` 仅当 application!=='restart-required' 保持）；复查 config onTokens 无 name（若又被写入→再 drop；`removing` 409 已挡并发 `/apply`）；
     - 原逻辑：bundle 检查 →（selected 才 deselect+reload）→ `bundle-in-use`（用 **fullEntryId** 与 loader 的 entry id 比较）；
   - `runPnpm(['remove', name])`（**在 `withHostOpLock` 与 `change` 的 fileLock 内，但不在 HMR exclusive 内**——与现状一致；`removing` 已覆盖）。pnpm 成功 → 第二次 `configure(() => this.publishAndReload())`：
     - 该次 configure 若失败/返回 restart-required：`change` 现有 catch 语义 → `result.application='failed'`（包已物理删除、config 已 drop，`result.changed` 反映磁盘变化，`packageResult` 保留；需重启/重试完成卸载）；scope config 不回写；调用方据 `application/error` 处理。
   - 成功后 `invalidateScopeCache()`；`finally scopeRemoving.delete(name)`。
   - 插件缺 `scopeSwitch` 服务：保持原行为（无 provisional 可清）。
4. 残留（声明）：`pluginInventory.list()` 远程与 `dsh-config-editor.configuration()` 可能看到 provisional entries；v1 不补。

## 7. 兼容（同 v4）

- `/state.host.inheritedOff/effectiveOff` 为 **ownerKey** 数组；`host.layer.{off,on}` 仍 bundleKey 令牌；客户端 `inheritedOff.has(row.id)` 改为用 `rows[].selected/scopable` + `host.ownerKeys[row.id]` 显示；单测同步；**alias bundle（@local/dsh-scope-switch）现有 off/on 不命中 owner 的 bug 一并修正**（回归必测）。
- 旧 config 缺 `hostPlugins` 兼容不变；限制：unmapped entry 无法掩码（明示）；安全门/允许名单文件独立。

## 8. 改动清单（实施阶段）

同 v4：`stage.mjs` FILES += app-boot、plugin-manager（manifest 9→11）；`make-patches.mjs` Patch 11（app-boot：raw loader/候选/ledger/`scopeProvisionalPatches`/`readProfilePatches` 追加）、Patch 12（plugin-manager：`scopeOwners/scopeCandidates/invalidateScopeCache/scopeRemoving/withHostOpLock 调用/removeBundle 改写/listPlugins 过滤`）；插件 `lib/policy.js`（`resolveHostOff(baseOff)`）、`lib/index.js`（`profileContext.home` 权威、`withHostOpLock`、`scopeOwners` 翻译、`hostSaveQueue`/`withHostOpLock`、`seq`、`hostOffForSession` 统一公式、`/state` 字段、`/apply`+`rollback` 包装、`dropBundleEverywhere`、`listHostPlugins` 行并集、缓存在 apply/rollback 清）、`lib/config.js`（`update/save/rollback` 返回并 emit `seq`、`#emitSaved` 增 seq）、`lib/client.js`（如 §5 客户端规则）、README。

## 9. 验证（A→B→C1→C2→E→F）

- **A. app-boot 探针**（临时 home/profile/假 bundles）：
  - alias 映射（`@probe/alias-pkg` → owner `dsh-alias-pkg`；映射失败不 fallback alias 名 → unmapped）；
  - startup on-set：`hostPlugins.workspaces/sessions[*].on` 去重合一；缺/坏 config → 空 + 不加载；selected 不可读 → 不追加 + `selected-unknown`；
  - 双重声明 AND；raw 坏形态（缺 id、重复 id、`!!js`、`disabled:false`、额外键、override op、foreign-id、foreign-group、跨 bundle 重复 id、`patch-outside`、非包名/相对/file URL/跨包、`name-outside-package`、PROTECTED/self/manager/platform/compat）；`group:child` 完整 id；
  - **deny 同源**：Patch 11 生成的 `scopeDenyContext()` 常量与原始 plugin-manager 的 PROTECTED/ownerEntryId 相等（make-patches 断言）；同一 bundle 在 boot `scopeProvisionalPatches` 与 manager `scopeCandidates` 判定一致（例：含 manager 保护 names 的 bundle 两边都拒）；
  - selected 读失败时 app-boot 不追加 + `selected-unknown`；onTokens 去重（同一 token 在 ws 与 session 的 on 都出现只算一次）；坏结构 `hostPlugins`（如 `workspaces` 为数组）→ `config-unavailable` 不抛；
  - ledger：前置 selected/profile/home/overlays 顺序；跨层 foreign-id；**前置层 id-less → `prior-idless` fail-closed**；候选通过后影响后一候选；
  - 缓存键（manifest/patch/allowlist/config 的 mtime/size）变化与 `invalidateScopeCache` 生效。
- **B. policy/service/HTTP**：ownerKey 翻译公式（alias selected + provisional；`translate(token)=scopeOwners(token).ownerKeys`；`offKeys=(baseOff∪T(ws.off)∪T(sess.off))−T(ws.on)−T(sess.on)`）与 `inheritedOff/effectiveOff`；**6 格矩阵逐格断言**（selected normal/last-good/unknown × config ok/bad：baseOff、scope 层是否生效、warnings、unknown 时忽略 on）；precedence/会话覆盖；pendingLoad/pendingRemoval；行并集与 scopable/reasons；`/apply`：校验 400（无 seq/无事件）/旧 invalid→droppedStale/removing 409；`withHostOpLock` 串行 host 保存（并发两次：version/seq/事件顺序与同 seq 配对）；runtime 分支（成功/pending[0].reason/restartReason/throw/no-hmr）；**`seq` 在 `#commitLocked` 分配**（save/update/rollback 同点、同 version 单调）与 **rollback 整段（提交+事件+reconcile）在 `withHostOpLock` 内**；事件同 seq 配对合并（客户端 VM 冒烟：同 seq effective-saved(host)+provisional-changed 不互吞；rows 中间 seq 不影响 host/prev 流；`/state.host.provisional.lastRuntime` 刷新不丢 needsRestart/error）；`dropBundleEverywhere`（target.section=hostPlugins、失败不吞、seq）；selected alias off/on 回归生效；旧 33 单测全绿。
- **C1. plugin-manager mock/单测**：`applicableBundles/scopeCandidates/scopeOwners` 缓存失效；`listPlugins` 按 fullEntryId 过滤（alias）；`scopeRemoving` 同步；`removeBundle`：**锁序测试**（在途 host 保存暂停于 reconcile → remove 等锁；保存完成后 remove 执行；remove 期间 `/apply` 409；无嵌套 runExclusive 断言）；HMR 路径 drop→reload→pending/restartReason→fullId 消失确认→原检查；drop 失败中止；reconcile restartReason 中止；无 hmr 拒绝（配置未动）；`Object.assign(result, rel)`/二次 configure 失败语义；pnpm 阶段在锁内但不在 exclusive（按 mock 调序断言）；成功清缓存。
- **C2. 真实 Loader/HMR（必做）**：临时 home 真实 Cordis/Loader：selected+provisional 加载/卸载、`group:child` fullId 对齐、alias；`readProfilePatches` 采用 helper 输出；失败 bundle 不影响其它。
- **E. E2E（部署后）**：真实 bundle 临时加 allowlist+`dsh.scopeSafe:true` → 面板 scopable → 当前会话 on 生效（`ayu_capability` 工具仅本会话可见）→ 设置库存不显示启用、卡片未启用 → off 卸载 → 带 on removeBundle 自动 drop+移除；`@local/dsh-scope-switch` alias selected off/on 回归；`/state` 字段核对；恢复 config。
- **F. 回归**：四探针（8/5/16/13/8）+ 33 单测 + apply/restore dry-run + rebase dry 全绿。

## 10. 待审（v5）

1. 上述 7 处契约是否已闭合 4242436b（on-set、raw 数据流/ledger id-less、resolver 翻译公式、remove 锁序、remove reload 结果/确认、seq 域/去旧、统一公式）。
2. `prior-idless` fail-closed 是否过严（按你意见：不能确定就 fail-closed）；若要放宽需另定“可证明无碰撞”的规则。
3. `withHostOpLock` 暴露为插件服务方法、`removeBundle` 包住整个 `change()` 是否可行（manager 与插件耦合面）；锁序（hostOp→store(释放)→hmr；remove：hostOp→fileLock→hmr→store(短)）确认。
4. `seq` 重启归 0（不持久化）是否接受（`/state.version` 仍持久）。
5. 结论：可实施（A→B→C1→C2→E→F）/ 仍需改（必改点）。
