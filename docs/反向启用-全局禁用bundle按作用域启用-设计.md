# 反向启用：全局未启用的 host bundle 按工作区/会话启用 — 设计 v7（按复审 f9b8415e 修订；待审；**尚未实施**）

> 状态：仅设计。现有实现未变（Patch 1–10 / manifest 9 文件）。
> v7 修 f9b8415e 的 5 处余项：① **静态同源 deny**（app-boot `scopeDenyContext()` = self + 从 `@deepseek-ai/dsh-official-bundles` import 的 `PROTECTED_PLUGINS` ∪ manager/self 包名 + raw 行 `id/fullId` 以 `include:` 前缀一律拒；不抽 manager 原文、不依赖运行时 ownerEntryId；boot 与 manager 完全同一静态规则）；② **客户端事件传输 = SSE** `GET /plugins/dsh-scope-switch/events` + 三流游标 + **快照 seq 防回退**（迟到 `/state` seq < 已见游标 → 丢弃并重拉）；③ 6 格 **unknown 时忽略整层 scope（off 与 on 都不应用）**；④ onTokens **先做完整 `validScopeConfigShape`（isValidConfig 等价）**，坏 → `config-unavailable`（不部分过滤）；⑤ `lastRuntime` **每次 host 保存覆盖**（无变化→ `{changed:false,reconciled:false,needsRestart:false}` 清旧 needsRestart/error）。另：`stage.mjs` FILES += app-boot、plugin-manager（manifest 11）；`make-patches` 新增 `mustUnique`（锚点 0/多 → 抛错）+ official-bundles 依赖/导出断言；Patch 12 manager 调 app-boot 同 helper。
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
- **deny（v7 静态同源；app-boot 内建 `scopeDenyContext()`，无参数、boot/manager 完全一致）**：`{ selfKeys: ['dsh-scope-switch','@local/dsh-scope-switch'], protectedNames: PROTECTED_PLUGINS ∪ {'@deepseek-ai/dsh-scope-switch'}, forbidIdPrefix: 'include:' }`；`PROTECTED_PLUGINS` 由 Patch 11 在 app-boot 里 **从 `@deepseek-ai/dsh-official-bundles` import**（app-boot `package.json` 已声明该依赖；make-patches 前置断言它存在、official-bundles 文件导出 `PROTECTED_PLUGINS`、锚点唯一）。判定（按 raw rows）：bundleKey 或 packageName ∈ selfKeys/protectedNames；或任一 raw 行解析后 `name` 的 barePackageName ∈ protectedNames/selfKeys；或任一 raw 行 `id`/fullId 以 `include:` 开头（静态覆盖 manager `protectsManager` 的 `include:${row.id}===ownerEntryId` 情形）→ 拒（`protected/manager/self`）。**不抽 manager 原文常量、不依赖运行时 ownerEntryId**；`assertBundlePlatform`、`evaluatePluginCompatibility`（未豁免）照旧。
- **启动/运行时 on-set 来源（统一；v7 完整校验后再提取）**：
  1. **`validScopeConfigShape(cfg)`（与 `lib/config.js isValidConfig` 同判据）**：`isPlain(cfg)`；`version` 整数 ≥1；`workspaces`、`sessions` 为 plain object 且每值 plain 且 `off`/`on` 均 string[]（validRows）；`hostPlugins` 缺省或 plain object 且其 `workspaces`/`sessions` 同 validRows（validHost）。任何一项失败（含不可读/JSON 坏/缺失/字段类型错）→ **`onTokens=[]` + `config-unavailable`**（**不部分过滤坏 `on`**；boot 不追加 provisional；运行时 desired=∅、scope 层=∅）。
  2. 通过后（缺 `hostPlugins` 视作空，旧配置兼容无警告）：
     ```
     const onOf = (layer) => layer.on
     const onTokens = [...new Set([
       ...Object.values(cfg.hostPlugins?.workspaces ?? {}).flatMap(onOf),
       ...Object.values(cfg.hostPlugins?.sessions ?? {}).flatMap(onOf),
     ])].sort()
     ```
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
  - **统一公式（6 格矩阵；v7 修正）**：`allOwnedOwners = ownerKeys(所有 loader entries 可归属包)`；`baseOff = selectedUnknown ? allOwnedOwners : (loadedOwners ∪ desiredOwners)`；`configUnavailable → desiredOwners=∅、scope 层（T(ws/sess off/on)）=∅`；**`selectedUnknown=true` 时忽略整个 scope 层（off 与 on 都不应用）**。
    | selected 状态 × config | baseOff | scope 层（ws/sess T） | warnings |
    |---|---|---|---|
    | normal × ok | `loadedOwners ∪ desiredOwners` | 生效（公式 §3 resolver） | — |
    | normal × bad | `loadedOwners`（desired=∅） | ∅ | `config-unavailable` |
    | last-good × ok | `loadedOwners ∪ desiredOwners`（用缓存 selected） | 生效 | `selected-lastgood` |
    | last-good × bad | `loadedOwners` | ∅ | `selected-lastgood` + `config-unavailable` |
    | unknown × ok | `allOwnedOwners`（全可归属掩码；忽略整层 scope，off/on 均不应用） | ∅ | `selected-unknown` |
    | unknown × bad | `allOwnedOwners` | ∅ | `selected-unknown` + `config-unavailable` |
    （`loaded`/`desired` 为空且 normal 时 baseOff 可为 ∅。）
  - `/state`：顶层 `version` + **`seq`**（store 最近提交序号＝快照序号，§5）；`host.rows[]`（并集行源；`{id,label,selected,installed,scopable,provisionalEligible,provisionalLoaded,eligibleReasons[],stale?}`；`scopable = selected || provisionalEligible`）；`host.ownerKeys`；`host.provisional = {desired,loaded,pendingLoad,pendingRemoval,unmappedEntries,version,seq,lastRuntime}`；**`lastRuntime` 规则（v7 选定：每次 host 保存覆盖，不保留上次）**：无变化 host 保存 = `{version,seq,changed:false,reconciled:false,needsRestart:false}`（清旧 needsRestart/restartReason/error/warnings）；发生 reconcile（含失败/needsRestart）写该次完整 runtime；rollback host 变同规则；重启/首启 `null`；`host.inheritedOff`（ownerKey 数组，按上式）；`effectiveOff`（完整公式）；`warnings` 去重。
  - 行源并集含 selected 缺失行（`installed:false`, `selected:true`, `scopable:true` 保持现有 off/on 行为）；`orphanOn` 保留+warn；`dsh-scope-switch` 自身永不候选。
- **stale 校验（在 `store.update` mutator 锁内、与同 `(kind,id)` 旧层比）**：顺序：1) 形状（string[]，section 合法）；2) `pluginManager.scopeRemoving(name)` → 409；3) 逐令牌：valid（selected∪eligible∪行源存在）keep；invalid 且 ∈旧层 → 丢并记 `droppedStale`；invalid 且 ∉旧层 → throw（400 `invalid` / `invalidFields`）；4) `on` 胜归一化 → 写；返回 `{saved,version,seq,droppedStale?}`。

## 4. 预加载 / raw helper（宿主补丁 A：`dsh-app-boot`）

- **数据流（v5 明确）**：
  - app-boot 自己解析 bundle（不依赖 plugin-manager，避免循环）：`realDir = realpath(resolveBundleDir(binName, bundleKey, context.installAnchor, context.dir))`；`manifest = readProfileManifest`；`patchPaths = bundlePatchPaths(realDir, manifest.dsh.bundle)`（声明顺序，逐个 realpath 校验在 realDir 内）；`loadRawBundlePatches`：以 `entryListSchema`（yaml JSON_SCHEMA + JsExpr）读文件**不锚定/不改写**（保留 `!!js` 与原始 name）。
  - `scopeBundleCandidate(binName, context, bundleKey)`（v7：**无 deny 参数**；内部静态 `scopeDenyContext()`） = §1 映射 + §2 全套（raw 校验→ledger→包身份→静态 deny）；`scopeProvisionalPatches(binName, context)` 在 `readProfilePatches` 内用 **onTokens（§3，完整形状校验后）** 逐 bundleKey 调候选；**selected 不可读 → 不追加任何 provisional + warn `selected-unknown`**。
  - plugin-manager 只做行枚举（`applicableBundles()`）并调 app-boot 同一 `scopeBundleCandidate(binName, context, bundleKey)`（**无私有 deny；静态 deny 规则 boot 与 UI 完全一致**）；行源里的 `bundleKey` = `listBundles().name`/selected keys。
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
- **`seq` 域（v6 明确；v7 补 /state 快照字段）**：`seq` = 插件全局写序号，分配点在 **config store 共同提交区 `#commitLocked` 内**（`save`/`update`/`rollback` 都经过它；锁内 `seq = ++this.#seq`，与 `version` 同序；不持久化，重启归 0）；`#commitLocked` 返回/带出 `seq`，`#emitSaved` 一律写入 `{version, seq}`；**所有 `effective-saved` 事件都带 `{version, seq}`**（rows/host 同规则）；**`/state` 顶层 `seq` = 当前快照序号（store 最近提交 seq，供 §5 客户端防回退）**。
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
- **事件传输与并发 `/state` 防回退（v7 新增）**：
  - 插件 webServer 新路由 `GET /plugins/dsh-scope-switch/events`（`text/event-stream`，`cache-control: no-cache`，同源 GET；连接即发 `hello {version,seq,provSeq}`；15s `: ping` 心跳；`req.close` 清理；`close()` 时清客户端）；把插件 `emit` 的 `host-plugins/effective-saved`、`provisional-changed`（及可选 `agent-preset/effective-saved`，仅面板打开时）序列化为 `data: {type, version, seq, target?:{section}, runtime?, provisional?}` 推出。
  - 客户端：面板打开时 `EventSource(events)`；失败/断开 → 退化为每 3s 轮询 `/state`（面板关闭即停）；保存后一律 `GET /state`。
  - **快照防回退规则**：所有输入带 seq（`/state` 顶层 `seq` + `host.provisional.seq`；SSE 同）。SSE 事件按三游标（§上）比较合并；`/state` 响应到达时若 `resp.seq < max(lastHostSaveSeq, lastProvSeq, lastRowsSeq)` → **过期快照整体丢弃并立即重拉一次**；否则应用并以 `resp` 更新游标（`/state.seq`→全局、`/state.host.provisional.seq`→prov、`/state.version`→配置）；同一 seq 的重复/迟到者幂等（不覆盖同 seq 已合并字段）。
  - `/state.host.provisional.lastRuntime` 是保存后/刷新后 runtime 的展示来源（覆盖规则 §3）；`does not rely on` 事件必达（断线后重拉即一致）。
- 客户端 UI：in-flight 禁用保存；`saved` toast；runtime needsRestart（含 restartReason）/error 另条；`droppedStale`/`invalid`/409 `removing` 文案；banner（pendingLoad/pendingRemoval/orphanOn/unmappedEntries/needsRestart/error）；行判定 `!row.scopable → 不可用+reasons`；`selected` 行照旧；候选行继承=继承·关。

## 6. 卸载与库存（宿主补丁 B：`dsh-plugin-manager`，Patch 12）

1. `listPlugins()`：按 **fullEntryId** 剔除 provisional（`entryId ∈ owners.entryIds` 且 bundle 非 selected）；bundle 卡片（selected）仍 `enabled=false`。
2. `scopeCandidates()`/`scopeOwners(bundleKey)`/`invalidateScopeCache()`/`scopeRemoving(name)`：行源 `applicableBundles()`；候选逐行调 app-boot `scopeBundleCandidate(binName, context, bundleKey)`（**同一静态 deny，无私有 deny**）；映射缓存 §1。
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

同 v4 结构，v7 明确：`stage.mjs` FILES += `dsh-app-boot/lib/index.js`、`dsh-plugin-manager/lib/index.js`（manifest 9→11；两文件均从未 patch）。`make-patches.mjs`：新增 `mustUnique(s, old, new, label)` —— 新锚点出现次数必须 **恰为 1**（0=missing / >1=duplicate → 抛错失败）；Patch 11 前置断言：app-boot `package.json.dependencies["@deepseek-ai/dsh-official-bundles"]` 存在、安装目录 `dsh-official-bundles/lib/index.js` 含 `PROTECTED_PLUGINS` 定义且被导出（缺失/格式漂移 → make-patches 失败、不生成）；Patch 11（app-boot：import `{PROTECTED_PLUGINS}`、`scopeDenyContext`、`validScopeConfigShape`、raw loader、ledger、`scopeProvisionalPatches`、`readProfilePatches` 追加）、Patch 12（plugin-manager：`scopeOwners/scopeCandidates/invalidateScopeCache/scopeRemoving/withHostOpLock` 调用、`listPlugins` fullEntryId 过滤、`removeBundle` 改写）。插件 `lib/index.js`：`events` SSE 路由、`withHostOpLock`、`/state.seq`、`lastRuntime` 覆盖、`rollback` 包装；`lib/config.js`：`#commitLocked` 分配 seq 入 `#emitSaved`、`save/update/rollback` 返回 seq；`lib/client.js`：EventSource/轮询回退、三游标、快照 seq 防回退。

## 9. 验证（A→B→C1→C2→E→F）

- **A. app-boot 探针**（临时 home/profile/假 bundles）：
  - alias 映射（`@probe/alias-pkg` → owner `dsh-alias-pkg`；映射失败不 fallback alias 名 → unmapped）；
  - startup on-set：`hostPlugins.workspaces/sessions[*].on` 去重合一；缺/坏 config → 空 + 不加载；selected 不可读 → 不追加 + `selected-unknown`；
  - 双重声明 AND；raw 坏形态（缺 id、重复 id、`!!js`、`disabled:false`、额外键、override op、foreign-id、foreign-group、跨 bundle 重复 id、`patch-outside`、非包名/相对/file URL/跨包、`name-outside-package`、PROTECTED/self/manager/platform/compat）；`group:child` 完整 id；
  - **静态 deny 同源**：make-patches 断言 official-bundles 依赖/`PROTECTED_PLUGINS` 导出、锚点唯一（缺/多/漂移 fail）；boot `scopeProvisionalPatches` 与 manager `scopeCandidates` 对（含 PROTECTED 名、manager 包名、`include:` id、self）bundle 判定完全一致（同一 helper）；两类拒绝用例（protected name 与 manager/`include:`）均测。
  - selected 读失败时 app-boot 不追加 + `selected-unknown`；onTokens：完整 `validScopeConfigShape`（顶层 version/workspaces/sessions/hostPlugins 两层且每层 off/on string[]）任一坏 → `onTokens=[]`+`config-unavailable`（不部分过滤）；良好形状 ws/session on 去重；`hostPlugins.workspaces=[]` 等坏结构同拒。
  - ledger：前置 selected/profile/home/overlays 顺序；跨层 foreign-id；**前置层 id-less → `prior-idless` fail-closed**；候选通过后影响后一候选；
  - 缓存键（manifest/patch/allowlist/config 的 mtime/size）变化与 `invalidateScopeCache` 生效。
- **B. policy/service/HTTP**：ownerKey 翻译公式（alias selected + provisional；`translate(token)=scopeOwners(token).ownerKeys`；`offKeys=(baseOff∪T(ws.off)∪T(sess.off))−T(ws.on)−T(sess.on)`）与 `inheritedOff/effectiveOff`；**6 格矩阵逐格断言**（selected normal/last-good/unknown × config ok/bad；**unknown 时 scope off 与 on 均忽略 → scope 层 ∅**）；precedence/会话覆盖；pendingLoad/pendingRemoval；行并集与 scopable/reasons；`/apply`：校验 400（无 seq/无事件）/旧 invalid→droppedStale/removing 409；`withHostOpLock` 串行 host 保存（并发两次：version/seq/事件顺序与同 seq 配对）；runtime 分支（成功/pending[0].reason/restartReason/throw/no-hmr）；**`seq` 在 `#commitLocked` 分配**（save/update/rollback 同点、同 version 单调）与 **rollback 整段（提交+事件+reconcile）在 `withHostOpLock` 内**；**无变化 host 保存覆盖 `lastRuntime`（changed:false, reconciled:false, needsRestart:false，清旧 needsRestart/error）**；**SSE 端点**（路由/事件输出/hello/心跳/close 清理）与 **客户端合并单测（VM）**：三游标同 seq 两事件不互吞、同 seq 幂等；**迟到 `/state`（seq < max 游标）丢弃并重拉**；事件先到/响应后到不回退；EventSource 失败退化轮询；`dropBundleEverywhere`（target.section=hostPlugins、失败不吞、seq）；selected alias off/on 回归生效；旧 33 单测全绿。
- **C1. plugin-manager mock/单测**：`applicableBundles/scopeCandidates/scopeOwners` 缓存失效；`listPlugins` 按 fullEntryId 过滤（alias）；`scopeRemoving` 同步；`removeBundle`：**锁序测试**（在途 host 保存暂停于 reconcile → remove 等锁；保存完成后 remove 执行；remove 期间 `/apply` 409；无嵌套 runExclusive 断言）；HMR 路径 drop→reload→pending/restartReason→fullId 消失确认→原检查；drop 失败中止；reconcile restartReason 中止；无 hmr 拒绝（配置未动）；`Object.assign(result, rel)`/二次 configure 失败语义；pnpm 阶段在锁内但不在 exclusive（按 mock 调序断言）；成功清缓存。
- **C2. 真实 Loader/HMR（必做）**：临时 home 真实 Cordis/Loader：selected+provisional 加载/卸载、`group:child` fullId 对齐、alias；`readProfilePatches` 采用 helper 输出；失败 bundle 不影响其它。
- **E. E2E（部署后）**：真实 bundle 临时加 allowlist+`dsh.scopeSafe:true` → 面板 scopable → 当前会话 on 生效（`ayu_capability` 工具仅本会话可见）→ 设置库存不显示启用、卡片未启用 → off 卸载 → 带 on removeBundle 自动 drop+移除；`@local/dsh-scope-switch` alias selected off/on 回归；`/state` 字段核对；恢复 config。
- **F. 回归**：四探针（8/5/16/13/8）+ 33 单测 + apply/restore dry-run + rebase dry 全绿。

## 10. 待审（v7）

1. 5 处修订（静态同源 deny / SSE 传输+快照防回退 / unknown 忽略整层 scope / onTokens 完整 shape 校验 / lastRuntime 覆盖）是否闭合 910a21d6→f9b8415e 的余项。
2. 静态 deny 规则（PROTECTED_PLUGINS import + include: 前缀 + self/manager/自身包名；无运行时 ownerEntryId）是否接受。
3. stage 加 2 文件、make-patches 的 mustUnique/前置断言（official-bundles 依赖与导出、锚点唯一、漂移失败）是否满足可核对声明锚点。
4. SSE 路由（同 webServer handler 原 Node req/res；同源 GET；轮询回退；快照 seq 防回退规则）是否可行。
5. 结论：通过（可实施 A→B→C1→C2→E→F）/ 仍需改（必改点）。

