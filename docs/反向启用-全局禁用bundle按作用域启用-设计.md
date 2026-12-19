# 反向启用：全局未启用的 host bundle 按工作区/会话启用 — 设计 v8（按复审 4de8ed48 修订；待审；**尚未实施**）

> 状态：仅设计。现有实现未变（Patch 1–10 / manifest 9 文件；stage/rebase FILES 仍 9 项，实施第一步同步）。
> v8 修 4de8ed48 的 3 必改 + 2 实施缺口：① **deny 去掉 `include:` 前缀禁令**（根 include id 就是 `include`，所有正常 bundle 行 runtime fullId 都是 `include:<row.id>`）；deny 只按 **bundleKey/packageName 与 raw 行 name 的 barePackageName ∈ self/protectedNames**（manager 包名 ∈ PROTECTED_PLUGINS；`protectsManager` 的 `include:${row.id}` 情形等价覆盖）；测试：普通 `include:<row.id>` 候选通过、manager/受保护名候选拒。② **runtime `epoch`**：seq 不持久化（重启归 0）→ 插件进程随机 UUID epoch；`/state.epoch`、SSE hello/事件带 epoch；客户端见新 epoch **原子重置三游标**并接受新快照；hello 同 epoch 且 seq/provSeq 更大 → 触发一次 `/state` 对齐。③ **lastRuntime 与事件原子**：host 保存 `deferEmit`——store.update 提交拿 `{version,seq}`（不发事件）→ reconcile / 无变化覆盖 lastRuntime → **再发 `effective-saved(host)` →（changed 时）`provisional-changed`**；插件维护 `pendingHostSave` promise；`GET /state` 先 `await pendingHostSave`（不阻塞 remove 的 pnpm 阶段）。④ **SSE 同源围栏**：handler 调宿主 webServer 的 trusted-origin fence（`connection.requestRejection` 或等价；不可用则 Origin/Host 同源 + `Accept: text/event-stream`，失败 403）；`req.close`+`res.close` 双清理。⑤ **stage 与 rebase 的 FILES 同步**（都 +app-boot、+plugin-manager → 11）；实施顺序：先 FILES/stage/manifest（只追加）→ 再 make-patches Patch 11/12。另：hello 语义与面板 close 统一 abort/清理。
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

- **用户 opt-in（2026-12-20 修订）**：用户 `<profileContext.home>/plugin-scope/scope-safe-bundles.json` 的 bundles 含该 bundleKey 即放行（面板「允许」按钮一键写此文件）；作者 `dsh.scopeSafe` 声明不再要求。结构/平台/兼容门仍全部保留。
- 路径：`dsh.bundle` 存在；`bundlePatchPaths(dir,bundle)` 每个文件 `realpath` 在 `realpath(dir)+sep` 内（`patch-outside`）。
- **raw 锚定前校验**（§4 helper；不用 `applyPatches` 宽容行为）：任意 `isJsExpr`→`js-expression`；op 键 ⊆ `{id,insert}`（非 insert→`overrides-not-allowed`；`id` 若出现须字面 string）；insert 行键 ⊆ `{id,name,group,config}`：**`id` 必须非空字面 string**（`missing-id`/`duplicate-id`）；group 行须 `group:true`+非空 `config` 数组递归、不得带 name；叶子须字面 `name` 且无 group/config；其余键（`disabled` 即使 false、`inject`、顶层 `disabled` 等）→`disallowed-field`；顶层 `insert+id` 目标须本 bundle 先前引入的 group 容器（`foreign-group`）。
- **全层 ledger**（§4 同一 pass）：按序 selected bundles' raw patches（`dsh.profile.bundles` 序、bundle patch 文件声明序）→ profile `cordis.patch.yml` → `<home>/cordis.patch.yml` → `context.overlays` → 候选 provisional（按 config on 去重序逐个）；记录 `ids→fullId`、`groups`、owner 层信息；**前置层存在 id-less 行（无法确定真实 Loader fullId）→ 候选全部 `prior-idless` 不可加载（fail-closed）**；候选 insert 的 fullId 已存在→`foreign-id`；group-insert 目标须本 bundle 集合；通过才并入 ledger。
- **name/包身份**：叶子 `rawName` 必须 `===packageName` 或 `packageName+'/'` 前缀（拒相对/绝对/file URL/`node:`/内建/跨包→`non-package-name`）；从 `packageDir/package.json` resolve 后 realpath 必须在 `realpath(dir)` 内（`name-outside-package`）。
- **deny（v8 修正；app-boot 内建 `scopeDenyContext()`，无参数，boot/manager 完全一致）**：`{ selfKeys: ['dsh-scope-switch','@local/dsh-scope-switch'], protectedNames: PROTECTED_PLUGINS ∪ {'@deepseek-ai/dsh-scope-switch'} }`（`PROTECTED_PLUGINS` 由 Patch 11 从 `@deepseek-ai/dsh-official-bundles` import；make-patches 前置断言依赖/导出/锚点唯一）。判定：bundleKey 或 packageName ∈ selfKeys/protectedNames，或任一 raw 行解析后 name 的 barePackageName ∈ protectedNames/selfKeys → 拒（`protected/manager/self`）。**不按 id/fullId 的 `include:` 前缀拒绝**（根 include id 是 `include`，正常 bundle 行 runtime fullId 亦为 `include:<row.id>`）；manager `protectsManager` 的 `include:${row.id}` 情形由「manager 行 name 的包 ∈ PROTECTED_PLUGINS（含 @deepseek-ai/dsh-plugin-manager）」等价覆盖，且候选行 name 已被要求 === 候选 packageName（跨包行被 §2 包身份拒）。**不抽 manager 原文、不依赖运行时 ownerEntryId**。`assertBundlePlatform`、`evaluatePluginCompatibility`（未豁免）照旧。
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
  - `/state`：顶层 `version` + **`seq`**（store 最近提交序号＝快照序号，§5）+ **`epoch`**（插件进程随机 UUID；见 §5 epoch 规则）；`host.rows[]`（并集行源；`{id,label,selected,installed,scopable,provisionalEligible,provisionalLoaded,eligibleReasons[],stale?}`；`scopable = selected || provisionalEligible`）；`host.ownerKeys`；`host.provisional = {desired,loaded,pendingLoad,pendingRemoval,unmappedEntries,version,seq,lastRuntime}`；**`lastRuntime` 规则（v7 选定：每次 host 保存覆盖，不保留上次）**：无变化 host 保存 = `{version,seq,changed:false,reconciled:false,needsRestart:false}`（清旧 needsRestart/restartReason/error/warnings）；发生 reconcile（含失败/needsRestart）写该次完整 runtime；rollback host 变同规则；重启/首启 `null`；`host.inheritedOff`（ownerKey 数组，按上式）；`effectiveOff`（完整公式）；`warnings` 去重。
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
- **`seq` / `epoch` 域（v8）**：`seq` = 插件全局写序号，分配点在 **config store 共同提交区 `#commitLocked` 内**（`save`/`update`/`rollback`；锁内 `seq = ++this.#seq`，与 `version` 同序；**不持久化，重启归 0**）；`#commitLocked` 带出 `seq`；`#emitSaved` 写入 `{version, seq}`；**所有 `effective-saved` 带 `{version,seq}`**；**`/state` 顶层 `seq` = 当前快照序号**。**`epoch`** = 插件进程级随机 UUID（apply 时生成、不落盘、重启即新）；`/state.epoch`、SSE `hello`/每条事件、`provisional-changed` 均带；**seq 游标只在同 epoch 内可比**（跨 epoch → 重置，见 §5 客户端）。
  - host 保存的 `effective-saved` 与其触发的 `provisional-changed` **同 `seq`/同 `version`**。
  - `dropBundleEverywhere`：走 `store.update`（新 seq；`target.section:'hostPlugins'`；发 `effective-saved`）——它不自带 `provisional-changed`（调用方 remove 流程随后 reload 并各自 emit 事件见 §6）。
  - `rollback`：config.rollback 提交经 `#commitLocked`（写盘用 `deferEmit:true`，带出 `{version,seq}`）；**插件 service `rollback(applyFn,opts)` 包装在 `withHostOpLock` + `pendingHostSave` 内**：先提交（不发事件）→ 若 host 节变：reconcile（hmr 锁；无 hmr→needsRestart）并写 `lastRuntime` → 再按差异 section 补发 `effective-saved`（同 version/seq）→ 若 host 变 `provisional-changed`（同 version/seq）；无 host 变只发 rows 的 effective-saved；无变化不发。
- **host `/apply` 流程**（`withHostOpLock` 内；v8 deferEmit + pendingHostSave 原子序）：
  1. `pendingHostSave` = 本次 host 保存/reconcile 的 promise（开始设、结束清）；`store.update(mutator, { deferEmit: true })`（§3 校验）：失败→400/409（无 seq、无事件、无 pending）；成功（**宿主 effective-saved 暂不发**）→ `{version, seq, droppedStale?}`。
  2. 比较 desiredP vs loadedProvisionals：
     - 相同 → `lastRuntime = runtime = {version,seq,changed:false,reconciled:false,needsRestart:false}`（**清旧 needsRestart/restartReason/error/warnings**）；
     - 不同 → no hmr：`lastRuntime = runtime = {version,seq,changed:true,reconciled:false,needsRestart:true,restartReason:'no-hmr'}`；有 hmr：`await hmr.runExclusive(() => hmr.reconcileProfile([]))`，`rr = r?.restartReason ?? r?.pending?.[0]?.reason`：`rr===undefined` → reconciled:true；`rr!==undefined` → needsRestart:true+restartReason:rr；throw → error（**baseOff 仍含 loaded∪desired**）；写 `lastRuntime = runtime`。
  3. **现在才发事件**（锁内、lastRuntime 已定）：`effective-saved {version,seq,epoch,target:{kind,id,section:'hostPlugins'}}`；若 changed → `provisional-changed {version,seq,epoch,runtime,provisional:{desired,loaded,pendingLoad,pendingRemoval}}`（失败/needsRestart 也发，带 error/restartReason）；无变化 → 不发 provisional-changed。
  4. 响应 `{saved:true, version, seq, epoch, droppedStale?, runtime?, provisional?}`；随后清 `pendingHostSave`。
  - **`GET /state`**：若 `pendingHostSave` 存在 → 先 `await pendingHostSave.catch(()=>{})` 再构建快照（不返回「新 seq + 旧 lastRuntime」半态；无变化覆盖也在 await 后可见）；remove 的 pnpm 阶段不设 pendingHostSave（不阻塞 /state）。rows 保存不设 pendingHostSave（只 store 锁、事件即时）。
- **客户端合并/去旧规则（v6：按事件类型分别幂等，不互吞）**：
  - 三个游标：`lastHostSaveSeq`（`effective-saved` 且 `target.section==='hostPlugins'`）、`lastProvSeq`（`provisional-changed`）、`lastRowsSeq`（其它 `effective-saved`）。
  - `effective-saved(host)` seq n → 若 `n >= lastHostSaveSeq` 则合并（更新 layer/version），`lastHostSaveSeq=n`；若 n < 忽略。
  - `provisional-changed` seq n → 若 `n >= lastProvSeq` 则合并（runtime/provisional/loaded 等），`lastProvSeq=n`；**同一次保存的 effective-saved(n) 与 provisional-changed(n) 各自更新各自游标，先到的 effective-saved 不会吞掉后到的 provisional-changed（反之亦然）**；同 seq 重复事件幂等（重放合并相同字段）。
  - `effective-saved(rows)` seq n → 与 `lastRowsSeq` 比较；rows 保存插进 host 保存 reconcile 期间得到更高全局 seq **不影响** host/prov 游标比较。
  - **重拉 `/state`**：`/state.host.provisional.{version,seq}` 设 `lastProvSeq`（若更大）；**`/state.host.provisional.lastRuntime` 作为 runtime 展示来源**（needsRestart/restartReason/error/warnings 不因刷新丢失）；`/state.version` 为配置版本；`/state` 到达后以它为准重画（local 未消费的 runtime 以 seq 大者为准）。
  - 保存/事件后一律重拉 `/state`（断线/错过事件最终一致）；请求 in-flight 禁按钮。
- **事件传输与并发 `/state` 防回退（v8）**：
  - 路由 `GET /plugins/dsh-scope-switch/events`（`text/event-stream`、`cache-control:no-cache`、GET）：**同源围栏**——handler 先调宿主 `webServer` 的 trusted-origin fence（`connection.requestRejection(req)` 或等价 API；若不可用则自检 `Origin` 缺失或与 `Host` 同源、`Accept` 含 `text/event-stream`；不通过 → 403）；`req.on('close')` 与 `res.on('close')` 双清理客户端集合；连接即发 `hello {epoch, version, seq, provSeq}`；15s `: ping`；输出 `data: {type, version, seq, epoch, target?:{section}, runtime?, provisional?}`（effective-saved、provisional-changed；可选 agent-preset 仅面板打开时）。
  - 客户端打开面板：`EventSource(events)`（同源）；失败/断开 → 3s 轮询 `/state`（面板关闭即停）；保存后必 `GET /state`；**面板 close：`AbortController.abort()` 在途 fetch、`EventSource.close()`、`clearInterval` 轮询 timer，关闭后不再更新状态**。
  - **epoch 规则**：客户端记 `epoch`；收到 `hello`/SSE 事件/`/state` 的 epoch ≠ 当前 → **原子重置三游标（hostSave/prov/rows = 0）与所有 seq 比较状态**，然后按新 epoch 接受首个 `/state`（或马上拉一次）；**同 epoch 才比较 seq**。
  - `hello`：同 epoch → 只作游标初始化（若其 `seq`/`provSeq` > 本端游标 → 触发一次 `/state` 对齐）；新 epoch → 按上重置并拉 `/state`。
  - `/state` 快照（顶层 `seq`+`epoch`；`host.provisional.seq`）：若 `resp.epoch === 当前 epoch` 且 `resp.seq < max(lastHostSaveSeq,lastProvSeq,lastRowsSeq)` → **过期快照整体丢弃并立即重拉一次**；否则应用并以 resp 更新游标（epoch 不同→先重置再应用）。
  - **同 seq 成对事件**：`effective-saved(host)`→`lastHostSaveSeq`；`provisional-changed`→`lastProvSeq`；`effective-saved(rows)`→`lastRowsSeq`；同 seq 各更各游标、互不吞、幂等；rows 更高 seq 不影响 host/prov 比较。
  - `/state.host.provisional.lastRuntime` 为 runtime 展示来源；断线/空窗由重拉兜底。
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

同 v4 结构，v8 明确：**`stage.mjs` 与 `rebase.mjs` 的 FILES 数组都加 `dsh-app-boot/lib/index.js`、`dsh-plugin-manager/lib/index.js`（两处同步 → 11 项；rebase 的 same/patched-kept 分类与 archive 亦覆盖新文件）**；实施次序：① 改 stage+rebase FILES → `stage.mjs`（只追加两原件，旧 9 项 kept，manifest 9→11）→ ② make-patches：新增 `mustUnique`（新锚点恰 1 次；0/多 → 抛错），Patch 11 前置断言（app-boot `package.json.dependencies["@deepseek-ai/dsh-official-bundles"]` 存在、安装 `dsh-official-bundles/lib/index.js` 定义并导出 `PROTECTED_PLUGINS`、锚点唯一；缺失/漂移 → 失败不生成）→ 生成 Patch 11/12；③ 其余同 v7（Patch 11 app-boot：import PROTECTED_PLUGINS、`scopeDenyContext`、`validScopeConfigShape`、raw loader、ledger、`scopeProvisionalPatches`、`readProfilePatches` 追加；Patch 12 plugin-manager：`scopeOwners/scopeCandidates/invalidateScopeCache/scopeRemoving/withHostOpLock` 调用、`listPlugins` fullEntryId 过滤、`removeBundle` 改写；插件：SSE `/events` 路由、`withHostOpLock`、`pendingHostSave`、`epoch`、`/state.seq`、`/state.epoch`、`lastRuntime` 覆盖、`rollback` 包装；config：`#commitLocked` 分配 seq、`deferEmit` 选项、`#emitSaved` 带 seq；client：EventSource/轮询回退/epoch/close abort/三游标/快照 seq 防回退）。

## 9. 验证（A→B→C1→C2→E→F）

- **A. app-boot 探针**（临时 home/profile/假 bundles）：
  - alias 映射（`@probe/alias-pkg` → owner `dsh-alias-pkg`；映射失败不 fallback alias 名 → unmapped）；
  - startup on-set：`hostPlugins.workspaces/sessions[*].on` 去重合一；缺/坏 config → 空 + 不加载；selected 不可读 → 不追加 + `selected-unknown`；
  - 双重声明 AND；raw 坏形态（缺 id、重复 id、`!!js`、`disabled:false`、额外键、override op、foreign-id、foreign-group、跨 bundle 重复 id、`patch-outside`、非包名/相对/file URL/跨包、`name-outside-package`、PROTECTED/self/manager/platform/compat）；`group:child` 完整 id；
  - **静态 deny 同源**：make-patches 断言 official-bundles 依赖/`PROTECTED_PLUGINS` 导出、锚点唯一（缺/多/漂移 fail）；boot `scopeProvisionalPatches` 与 manager `scopeCandidates` 对（含 PROTECTED 名、manager 包名、`include:` id、self）bundle 判定完全一致（同一 helper）；两类拒绝用例（protected name 与 manager/`include:`）均测。
  - **include 正常放行 / manager 拒绝**：普通候选的 runtime fullId 形如 `include:<row.id>` → 允许加载（不得被 deny）；候选 bundleKey/packageName 或行 name 的包 ∈ PROTECTED_PLUGINS（含 @deepseek-ai/dsh-plugin-manager）/self → 拒；boot/manager 判定一致；
  - selected 读失败时 app-boot 不追加 + `selected-unknown`；onTokens：完整 `validScopeConfigShape`（顶层 version/workspaces/sessions/hostPlugins 两层且每层 off/on string[]）任一坏 → `onTokens=[]`+`config-unavailable`（不部分过滤）；良好形状 ws/session on 去重；`hostPlugins.workspaces=[]` 等坏结构同拒。
  - ledger：前置 selected/profile/home/overlays 顺序；跨层 foreign-id；**前置层 id-less → `prior-idless` fail-closed**；候选通过后影响后一候选；
  - 缓存键（manifest/patch/allowlist/config 的 mtime/size）变化与 `invalidateScopeCache` 生效。
- **B. policy/service/HTTP**：ownerKey 翻译公式（alias selected + provisional；`translate(token)=scopeOwners(token).ownerKeys`；`offKeys=(baseOff∪T(ws.off)∪T(sess.off))−T(ws.on)−T(sess.on)`）与 `inheritedOff/effectiveOff`；**6 格矩阵逐格断言**（selected normal/last-good/unknown × config ok/bad；**unknown 时 scope off 与 on 均忽略 → scope 层 ∅**）；precedence/会话覆盖；pendingLoad/pendingRemoval；行并集与 scopable/reasons；`/apply`：校验 400（无 seq/无事件）/旧 invalid→droppedStale/removing 409；`withHostOpLock` 串行 host 保存（并发两次：version/seq/事件顺序与同 seq 配对）；runtime 分支（成功/pending[0].reason/restartReason/throw/no-hmr）；**`seq` 在 `#commitLocked` 分配**（save/update/rollback 同点、同 version 单调）与 **rollback 整段（提交+事件+reconcile）在 `withHostOpLock` 内**；**无变化 host 保存覆盖 `lastRuntime`（changed:false, reconciled:false, needsRestart:false，清旧 needsRestart/error）**；**SSE 端点**（路由/事件输出/hello/心跳/close 清理）与 **客户端合并单测（VM）**：三游标同 seq 两事件不互吞、同 seq 幂等；**迟到 `/state`（seq < max 游标）丢弃并重拉**；事件先到/响应后到不回退；EventSource 失败退化轮询；`dropBundleEverywhere`（target.section=hostPlugins、失败不吞、seq）；selected alias off/on 回归生效； 另测：**epoch**（新 epoch → 客户端重置游标并接受新 seq；同 epoch hello 触发对齐）；**/state await pendingHostSave**（保 存中 GET 等完成才返回新 lastRuntime）；**无变化保存 lastRuntime 覆盖 + effective-saved 延后**（事件顺序 effective-saved→provisional-changed；无变化不发 prov）；**SSE 同源围栏**（宿主 fence 或 Origin/Host/Accept；403 拒）；**面板 close 清理**（abort fetch/close ES/清 timer）；**stage 与 rebase FILES 均 11 项**。
- **C1. plugin-manager mock/单测**：`applicableBundles/scopeCandidates/scopeOwners` 缓存失效；`listPlugins` 按 fullEntryId 过滤（alias）；`scopeRemoving` 同步；`removeBundle`：**锁序测试**（在途 host 保存暂停于 reconcile → remove 等锁；保存完成后 remove 执行；remove 期间 `/apply` 409；无嵌套 runExclusive 断言）；HMR 路径 drop→reload→pending/restartReason→fullId 消失确认→原检查；drop 失败中止；reconcile restartReason 中止；无 hmr 拒绝（配置未动）；`Object.assign(result, rel)`/二次 configure 失败语义；pnpm 阶段在锁内但不在 exclusive（按 mock 调序断言）；成功清缓存。；`listPlugins` 过滤与 removeBundle 锁序同前；**drop 的 effective-saved 即时（remove 流程内），不阻塞 /state**。
- **C2. 真实 Loader/HMR（必做）**：临时 home 真实 Cordis/Loader：selected+provisional 加载/卸载、`group:child` fullId 对齐、alias；`readProfilePatches` 采用 helper 输出；失败 bundle 不影响其它。
- **E. E2E（部署后）**：真实 bundle 通过面板「允许」写 allowlist（无需 dsh.scopeSafe）→ 面板 scopable → 当前会话 on 生效（`ayu_capability` 工具仅本会话可见）→ 设置库存不显示启用、卡片未启用 → off 卸载 → 带 on removeBundle 自动 drop+移除；`@local/dsh-scope-switch` alias selected off/on 回归；`/state` 字段核对；恢复 config。
- **F. 回归**：四探针（8/5/16/13/8）+ 33 单测 + apply/restore dry-run + rebase dry 全绿。

## 10. 实施核对点（复审通过所附，实施时处理）

1. **SSE 围栏归属**：实测 `ctx.connection.requestRejection(req)` 来自 `connection` 服务（dsh-plugin-manager inject `['webServer','connection',…]`）；`webServer.register` 只接 `(req,res)`。插件 client/host 侧需 `inject` 加 `'connection'`；无 `connection` 时回退 Origin/Host/Accept 自检。
2. **围栏状态码**：`requestRejection` 返回 `401|403|undefined`（非固定 403）；按返回值原样回写状态，测试覆盖 401 与 403 两种。
3. **rollback 差异 section**：`deferEmit` 提交结果需带出差异 section（`rows`/`hostPlugins`/`both`/`none`），供 service `rollback` wrapper 在 `withHostOpLock` 内补发 `effective-saved` 与 `provisional-changed`；不能沿用当前只回 `{version}` 的形状。
4. **epoch 注入 emit**：`epoch` 由 service 生成后注入 config store 的 emit 选项（每个 `#emitSaved` 事件附 epoch），或由 service 统一补 epoch 后再 emit；避免事件缺 epoch 导致客户端游标失效。

## 11. 待审（v8）

1. 3 必改 + 2 实施缺口是否闭合（deny 去 include: 前缀 / epoch 重置游标 / deferEmit+pendingHostSave 原子序 + /state 等 pendingHostSave / SSE 同源围栏 / stage+rebase FILES 同步与次序）。
2. deny 静态规则（bundleKey/packageName/raw 行 name 的 barePackageName ∈ self/protected；无 include 前缀、无运行时 ownerEntryId）是否充分（`protectsManager` 的 include:${row.id} 由 name∈PROTECTED 覆盖）。
3. `/state` await `pendingHostSave` 的阻塞窗口（仅 host 保存+reconcile，不含 remove 的 pnpm）是否可接受；host 保存失败（400/409）不设 pendingHostSave；reconcile 抛错时 pending 释放且 lastRuntime 写 error。
4. SSE 同源围栏 API 名称实现时核对（`connection.requestRejection` 或等价）；无则 Origin/Host/Accept 自检。
5. 结论：通过（可实施 A→B→C1→C2→E→F）/ 仍需改（必改点）。

