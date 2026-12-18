# 反向启用：全局未启用的 host bundle 按工作区/会话启用 — 设计 v4（按复审 9cb30956 修订；待审；**尚未实施**）

> **状态**：仅设计文档。`make-patches.mjs`/`stage.mjs`/`manifest.json` 目前只有 Patch 1–10 / 9 文件；本设计通过后才按 §10 的 A→B→C1→C2→E 实施。
> v4 修订（按 9cb30956）：
> 1. **身份**：`scopeOwners` 为纯身份映射（不走安全门）；**fail 不 fallback 到 alias 裸名**（先用已读 manifest.name，否则 unmapped）；`entryIds` 必须是 **Loader 完整 id**（嵌套 group 按 `EntryTree.sep` 拼 `group:child`，要求每行显式 `id`）；app-boot 不再有 `scopeCandidatesFor`（行源由 plugin-manager 提供）；缓存键含 manifest/patch/allowlist/profile/config 输入并在操作后失效。
> 2. **安全门可执行契约**：按**锚定前 raw 方言**校验（`loadOverlayPatches` 会把相对/绝对 name 锚成 file URL）；全层 **ownership ledger**（selected 层→profile/home/overlays→候选 provisional 逐个）；只允许字面 `{id?, insert}`；行白名单 `{id,name,group,config}` 显式 `id`；拒 `!!js`/缺 id/重复/foreign-id/foreign-group/`disabled` 等额外字段；patch 路径 realpath 在 bundle dir 内；裸名===packageName 且解析文件在包目录内；deny 含 PROTECTED、自身、plugin-manager ownerEntryId/management-required。
> 3. **removeBundle**：`removing` 覆盖整个 `change()`（含 pnpm remove）；HMR 下在既有 `configure` exclusive 内：`dropBundleEverywhere`（失败→抛，中止）→ `this.reload()`（已在 exclusive，内部 `hmr.reconcileProfile` 不嵌套）→ 再原检查；**无 HMR 时拒绝**（不 drop、不改配置，提示清 on/重启后移除）；`bundle-in-use` 用完整 entryId 比较；成功后复查配置+清缓存。
> 4. **HMR/并发**：`seq` 在 store.update 锁内分配（与 version 单调），`effective-saved` 与 `provisional-changed` 都带 `{version, seq}`；host 保存走插件级 `hostSaveQueue` 串行（写→reconcile→emit 完成前下一 host 保存不开始）；rows 保存只走 store 锁；`/state` 增 `host.provisional.{version, seq}`；无变化不发 provisional-changed；no-hmr / `restartReason` / `pending[0].reason` / 抛错语义固定。
> 5. **fail-closed**：boot 时 selected 不可读 → **不追加 provisional**（不加载）+ warn；运行时 selected 从未读成功 → 可归属 owner 全掩码 + `selected-unknown`（unmapped 不可掩码，单列）；config 坏 → desired∅ + baseOff=loadedOwners。
> 6. **stale/校验顺序**：校验放进 `store.update` mutator（锁内，与旧层比较）；400/409/droppedStale/客户端重拉；行源并集；客户端处理全部响应。
> 7. 验证：补 alias 映射失败、selected 不走安全门、`group:child`、缺 id/`!!js`/跨文件 foreign、缓存失效、selected/config fail-closed、remove 无 HMR 拒绝、removing 覆盖 pnpm、禁嵌套 exclusive、事件交错/version+seq、客户端；D 改为必做（C 拆 C1 mock / C2 真实 Loader+HMR）。
> 目标不变：已安装但全局未启用的 bundle 可由某工作区/会话 `覆盖·开` 使**模型可见四类**生效，其它范围默认屏蔽；不改 `dsh.profile.bundles`；非模型副作用（HTTP/MCP/事件/UI）仍全局生效（允许名单=用户确认）。
> 已证事实：`readProfilePatches` 被 boot（`profile-boot-*.js:313`）与 `dsh-hmr.reconcileProfile` 共用；`configure = hmr ? hmr.runExclusive(op) : op`；`reconcileProfile` 返回 `{warnings, pending[], restartReason?}`；`pluginManager.reload()` 在 exclusive 内直接 `hmr.reconcileProfile(requiredIds)`；`removeBundle` = `change(async result => { if (!await configure(op)) return; await runPnpm(remove); result.packageResult=…; this.configure(() => publishAndReload()) })`，`change` 用 `withFileLock(profile/package.json)` 包住；`bundleRows(name)` 调 `composeEntries([...bundlePatchPaths...loadOverlayPatches])`；`applyPatches` 规则：`{id?, insert}`（id 指 group 追加）/其它 `{id, name?, …}` 覆盖 target key；`entryListSchema = yaml.JSON_SCHEMA.extend(JsExpr)`（`!!js` 可出现在任意字段）。

## 1. 身份映射（canonical identity；`scopeOwners` 只做身份）

| 名 | 例 | 用途 |
|---|---|---|
| `bundleKey` | `@local/dsh-scope-switch` | profile `bundles`/deps 键、`listBundles().name`、UI `row.id`、**配置 off/on 令牌**、允许名单 |
| `packageName` | `dsh-scope-switch` | `package.json.name`、包目录身份 |
| `fullEntryId` | `group:child`（`EntryTree.sep` = `:`） | Loader entry 完整身份；`loader.entries()` 的 `id` |
| `ownerKey` | `dsh-scope-switch` | 四过滤服务比较键 = `barePackageName(entry.options.name)` |

- **`scopeOwners(bundleKey)`（plugin-manager 暴露，同步；纯身份，不看 allowlist/安全门/selected）**：
  1. `dir = resolveBundleDir(...)`、`manifest.name`（读失败 → `{unmapped:true, reasons:['manifest-unreadable']}`）；
  2. 用 app-boot 新 helper `scopeBundleEntriesRaw(binName, context, bundleKey)`：**锚定前 raw patch** 逐行递归（group 子行完整 id = 父 ids 用 `EntryTree.sep` join；**缺 `id` 的行记为 `id-unmapped`**）→ 返回 `entries:[{fullId, rawName, name, group}]`；
  3. 叶子：`ownerKey = barePackageName(rawName)`（rawName 必须是包 specifier；拿不到 → `unmappedEntryIds`）；group 容器只入 `entryIds`；
  4. 返回 `{bundleKey, packageName, dir, entryIds:[fullId…], ownerKeys:[…], ownersByEntryId, unmappedEntryIds, mapping:'ok'|'partial'|'unmapped', reasons[]}`；
  5. 失败/部分：**绝不 fallback `barePackageName(bundleKey)`**（alias 会变 `@local/dsh-scope-switch` 错键）。
- 缓存：key = `dir + [profile package.json, allowlist, config.json, bundle package.json, 每个 bundle patch 文件, selected 层涉及文件].map(realpath+mtimeMs+size)`；`pluginManager.invalidateScopeCache()` 在 put/install/remove、`/apply` 保存后调用；mtime 变化自然失效。
- 插件 `hostOffForSession`：生效 bundleKey 集合 → `scopeOwners(k)` → `ownerKeys`（**selected 与 provisional 同一路径**）；`mapping !== 'ok'`：仍用其得到的 ownerKeys 中可用部分，`unmappedEntryIds` 进警告（unmapped 无法掩码——既有局限，明示）。
- Settings `listPlugins` 过滤 provisional：用 `entryIds` 归属（`plugin-manager` 内部以 `scopeOwners` + loader entry 完整 id 求 `loadedProvisional`），不看名字。
- 行源/候选：app-boot 不再做 `scopeCandidatesFor`；**plugin-manager**（Patch 12）持有行源 `applicableBundles()` = `selectedKeys` ∪ `listBundles` 里 `installed===true || availability==='installation'` ∪ 现有 config 令牌（stale）；逐行调 app-boot `scopeBundleCandidate(...)` 得候选报告。

## 2. 安全门（可执行契约；provisionalEligible = 全部通过）

1. **双重声明（AND）**：① 作者：bundle `package.json` `dsh.scopeSafe === true`；② 用户：`<profileContext.home>/plugin-scope/scope-safe-bundles.json`（`{bundles:["<bundleKey>",…]}`，元素 string；格式坏 → 无候选 + warning）。仅作者或仅用户都不 eligible。
2. **路径**：`dsh.bundle` 存在；`bundlePatchPaths(dir, bundle)` 每个文件 `realpath` 在 `realpath(dir)+sep` 内（否则 `patch-outside`）；patch 可解析。
3. **Raw 方言校验（锚定前；不用 `applyPatches` 的宽容行为做安全判断）**：app-boot 新 helper `loadRawBundlePatches(binName, context, bundleKey)` 以 `entryListSchema` 读 raw（保留 `!!js` 与原始 name），以下全拒并给 reason：
   - 任意位置 `isJsExpr`（`!!js` 表达式）→ `js-expression`；
   - 顶层 patch op 键 ⊆ `{id, insert}`；非 insert op（`{id, …overrides}` 等）→ `overrides-not-allowed`；`id` 若出现须字面 string；
   - `insert` 是非空数组，元素为字面对象；每行键 ⊆ `{id, name, group, config}`：
     - **`id` 必须存在且为非空字面 string**（缺失 → `missing-id`；重复 → `duplicate-id`）；
     - `group` 存在时必须为字面 `true` 且 `config` 为非空行数组（递归校验）；容器行不得带 `name`；
     - 叶子行必须 `name` 为字面 string 且无 `group`/`config`；
     - **任何其它键**（含 `disabled`（即使 false）、`inject`、`name` 在 group 上、顶层 op 的 `disabled` 等）→ `disallowed-field`；extra metadata 一律拒；
   - 顶层 `insert + id`：目标 id 必须是**本 bundle 先前 op 引入的 group 容器**（同 bundle ledger）→ 否则 `foreign-group`。
4. **全层 ownership ledger**（按有效组合顺序）：`dsh.profile.bundles`（按序，各 bundle patches 按文件顺序）→ profile `cordis.patch.yml` → `<home>/cordis.patch.yml` → `context.overlays` → 然后候选 provisional（按 config 中 `on` 出现顺序逐个）：
   - 记录 `ids: Map<fullId, {layer, bundleKey?}>`、`groups: Set<fullId>`；
   - 候选插入的每个 fullId 不得已存在于 ledger（`foreign-id`）；同 bundle 内重复已在 §3 拒；
   - 候选的 group-insert 目标 id 必须 ∈ 同 bundle 已引入集合。
   - 通过后才把候选行并入 ledger（后续候选与它冲突则后者拒）。
5. **name / package 身份**：叶子 `rawName` 必须 === `packageName` 或 `packageName + '/'` 前缀（包 specifier；拒相对/绝对/file URL/`node:`/内建/跨包 → `non-package-name`）；用 `createRequire(join(dir,'package.json')).resolve(rawName)`（ESM `import.meta.resolve` 同义）→ realpath 必须在 `realpath(dir)` 内（`name-outside-package`）。
6. **deny**：`PROTECTED_PLUGINS`、本插件自身（bundleKey 与 packageName）、`plugin-manager` 的 `ownerEntryId`/`management-required`、`protectsManager(bundleKey)` 为真；平台 `assertBundlePlatform`、兼容 `evaluatePluginCompatibility`（未豁免冲突）；任一失败 → `reasons[]`。
7. reasons 码集（例）：`no-user-ack / no-author-decl / not-bundle / unresolved / patch-outside / bad-patch / js-expression / overrides-not-allowed / missing-id / duplicate-id / disallowed-field / foreign-id / foreign-group / non-package-name / name-outside-package / owner-unmapped / protected / self / manager / platform / compat`。
8. 非模型副作用（连接/事件/UI）全局仍生效——用户允许名单即对每个 bundle 的确认；UI/README 明示。

## 3. 策略 / fail-closed 状态

- `resolveHostOff({baseOff=[], workspace, session})`（ownerKey 语义）：`off = (baseOff ∪ ws.off ∪ sess.off) − ws.on − sess.on`。
- `hostOffForSession(sessionId)`（同步）：
  - `selectedKeys`：读 `<profileContext.dir>/package.json`（`dsh.profile.bundles`；缓存 dir+mtime+size；失败 last-good；**从未成功**→ `selectedUnknown=true`）；
  - `loadedProvisionals`：`loader.entries()` 的**完整 id** ∩ 各 bundle `scopeOwners.entryIds` → bundleKey 集合（unmapped loader entries → `unmappedEntries` 警告）；`loadedOwners = ownerKeys(loadedProvisionals)`；
  - `desiredP = on-set ∩ provisionalEligible`（候选缓存来自 `pluginManager.scopeCandidates()`；未暖→ `on ∩ ¬selectedKeys` 保守）；`desiredOwners`；
  - **`baseOff = (selectedUnknown ? allOwnedOwners : loadedOwners) ∪ desiredOwners`**；config 不可读 → desired=∅、scope 层=∅、`baseOff = selectedUnknown ? allOwnedOwners : loadedOwners`；
  - `pendingLoad = desiredP \ loadedProvisionals`；`pendingRemoval = loadedProvisionals \ desiredP`；
  - `orphanOn`：config `on` 里不属于任何已知 workspace/session 的令牌（workspaceRegistry；无法判定不报）→ warnings（保留不删）。
- `/state`（顶层已有 `version`）增：
  - `host.rows[] = {id:bundleKey,label,selected,installed,scopable,provisionalEligible,provisionalLoaded,eligibleReasons[],stale?}`（行源并集 §1；selected 缺失依赖仍有行）；
  - `host.scopable = selected || provisionalEligible`；
  - `host.ownerKeys = {bundleKey: [ownerKey…]}`（映射透明）；
  - `host.provisional = {desired, loaded, pendingLoad, pendingRemoval, unmappedEntries, version, seq}`（version/seq = 最近一次完成的 host 保存/重算；初值 0/null）；
  - `host.inheritedOff`（ownerKey 数组）: workspace=`baseOff`; session=`(baseOff ∪ ws.offOwners) − ws.onOwners`；`effectiveOff` 完整公式；`warnings[]`（`selected-unknown/config-unavailable/unmappedEntries/orphanOn/scope-removing/…` 去重）。
  - 兼容：既有 `rows/baseDisabled/layer/inherited/effectiveOff`（preset 行）语义不变；`host.layer.{off,on}` 保持 **bundleKey 令牌**（UI 显示）；`host.inheritedOff/effectiveOff` 变 ownerKey（**行为修正**，见 §8 兼容）。
- stale 令牌（校验在 `store.update` mutator 内、锁内、与同一 `(kind,id)` 旧层比）：顺序：1) 形状（string[]）→ 2) `scopeRemoving` → 409；3) 逐令牌：有效（selected∪eligible∪行源存在）保留；无效但**在旧层**→丢并记 `droppedStale`；无效且不在旧层 → throw `invalid:token`；4) 归一化（on 胜）→ 写。不在走前锁外读旧层（避免竞态）。

## 4. 预加载（宿主补丁 A：`dsh-app-boot`，Patch 11）

- 导出：`scopeBundleCandidate(binName, context, bundleKey, deny?)`（§1 映射 + §2 全套；不加载模块）、`scopeBundleEntriesRaw`、`loadRawBundlePatches`、`scopeProvisionalPatches(binName, context)`。
- `readProfilePatches`：`readBundlePatches(...)` 后追加 `scopeProvisionalPatches`：
  - 读 `<context.home>/plugin-scope/config.json` 的 `on` 集；**先读 selected**（`readProfileManifest(binName, context.dir).dsh.profile.bundles`）——**selected 不可读 → 不追加任何 provisional（不加载）+ warn `selected-unknown`**（与运行时 fail-closed 对齐）；
  - 对每个 on 令牌（去重）调 `scopeBundleCandidate`：eligible → `bundlePatchPaths + loadOverlayPatches` 返回；否则 skip + warn（含 reasons，限频）；
  - 不改 profile 文件、不写盘。
- boot（`profile-boot` 已调）与 HMR reconcile 同源；loading 失败不会使 boot 崩（逐 bundle try/catch + warn）。
- 不改 app-boot 的 `applyPatches/composeEntries` 宽容语义（只作为 compose 使用；安全判断全在 raw validator）。

## 5. 运行时 apply / reconcile / 并发（插件）

- 插件级 `hostSaveQueue`（Promise 链互斥）：**host 节保存整个过程**（校验写入→reconcile→事件）在队列内串行；rows 节保存不走队列（只 store 锁）。
- `seq`：`store.update` 锁内分配（每 `(kind,id,section)` 更新事件一个递增整数；与 `version` 同序）；随返回值 `{saved, version, seq}` 返回；生效事件带同一 seq。`/apply` 校验失败（400/409）不分配 seq、无事件。
- `POST /apply`（host 节；在 `hostSaveQueue` 内）：
  1. `store.update(mutator)`：mutator 内做 §3 stale/校验/归一化；throw `invalid` → 400 `{error:'invalid', invalid:[…], errorField}`；removing → 409 `{error:'removing', removing:[…]}`；成功 → `{saved:true, version, seq, droppedStale?}`；store 在保存后 emit `host-plugins/effective-saved`（`{type,target:{kind,id,section:'hostPlugins'},version,seq}`）。
  2. desiredP 与 loadedProvisionals 比较：相同 → 无 reconcile、无 provisional-changed；不同 →
     - no hmr → `runtime = {version, seq, changed:true, reconciled:false, needsRestart:true, restartReason:'no-hmr'}`；emit `host-plugins/provisional-changed`（同 version/seq）；
     - hmr → `await hmr.runExclusive(() => hmr.reconcileProfile([]))`（**此调用只在无已持有 exclusive 的路径**；removeBundle 有自己的 exclusive 路径，不调用此函数）：
       - `rr = r?.restartReason ?? r?.pending?.[0]?.reason`；无错且 `rr===undefined` → `reconciled:true`；`rr!==undefined` → `needsRestart:true, restartReason:rr`；抛错 → `error:String(e)`（`baseOff` 仍含 loaded∪desired）；
       - `runtime = {version,seq,changed:true,reconciled,needsRestart?,restartReason?,error?,warnings?}`；emit `provisional-changed` `{version,seq,...runtime, provisional:{desired,loaded,pendingLoad,pendingRemoval}}`。
  3. 响应：`{saved:true, version, seq, droppedStale?, runtime?, provisional?}`（`saved` 与运行时生效分离）；`/state.host.provisional.{version,seq}` 由插件内存记最近完成值（重启后 0/null）。
  - 线性化：`hostSaveQueue` 保证 host 保存 n 的 `effective-saved(n) → reconcile(n) → provisional-changed(n)` 不被 n+1 打断；rows 保存可能穿插（各带自己 version/seq，不影响 provisional），客户端按 `seq` 忽略旧事件、每次保存/事件后重拉 `/state`。
- 客户端：保存请求 in-flight 禁用按钮；处理 400（invalid 提示）/409（removing）/`droppedStale` toast；toast 只对 `saved` 说“已保存”，再按 `runtime`（成功/needsRestart+restartReason/error）显示第二条；重拉 `/state` 刷新 rows/provisional/warnings；banner 显示 pendingLoad/pendingRemoval/orphanOn/unmappedEntries/needsRestart；行三态按 `row.scopable`（`!scopable → 不可用 + reasons tooltip`；`selected` 行照旧；候选行继承=继承·关）。

## 6. 卸载与库存（宿主补丁 B：`dsh-plugin-manager`，Patch 12）

1. `listPlugins()`：按 **fullEntryId** 剔除 `loadedProvisionals`（`entryId ∈ owners.entryIds` 且 bundle 非 selected）。bundle 卡片（`listBundles`，靠 selected）仍 `enabled=false`。
2. `scopeCandidates()`（async）：行源 `applicableBundles()`（§1）→ 调 `scopeBundleCandidate(..., deny PRO TECTED+self)` → `[{bundleKey,selected,installed,eligible,reasons[],ownerKeys,entryIds}]`；`scopeOwners(bundleKey)`（同步、缓存 §1）；`invalidateScopeCache()`；`scopeRemoving(name)`（同步，见下）。
3. `removeBundle(name)` 补丁（改写为包 try/finally）：
   - `this.scopeRemoving.add(name)`（**覆盖整个 `change()`**，含 `runPnpm remove` 与两次 `configure`）；`finally scopeRemoving.delete(name)`；
   - 在 HMR exclusive 的 `configure` op 内（**不调用 runExclusive**）：
     - 判定 provisional 存活：`name` 非 selected 且 `bundleEntries(name)` full ids ∩ `loader.entries()` ids ≠ ∅ 或 config on 含 name；
     - **no hmr**（`this.ownerContext.get('hmr')===void 0`）：若 provisional 存活 → 抛 `ManagementFailure('provisional-loaded')`（提示先清 on / 重启后移除）；**不 drop、不改配置、不做 pnpm remove**；
     - **hmr**：`const scope = this.ownerContext.get('scopeSwitch'); if (typeof scope?.dropBundleEverywhere !== 'function') throw …`；`const d = await scope.dropBundleEverywhere(name)`（写入 `hostPlugins`、target.section='hostPlugins'、store 锁内；失败 `saved!==true` → **抛错中止**，不 deselect/pnpm）；`await this.reload()`（当前 exclusive 内 `hmr.reconcileProfile` → 卸载 provisional entries；`restartReason` 非空 → 抛/中止提醒重启）；复查 config 若又有该 name（并发 /apply 已被 `scopeRemoving` 409 挡，仅兜底）→ 再 drop；
     - 之后原逻辑：bundle 检查 →（selected 才会 deselect+reload）→ `bundle-in-use` 检查改用 **fullEntryId** 与 loader `entry.id` 比较；
   - `runPnpm remove` 之后、最终 `configure(publishAndReload)`；成功后 `invalidateScopeCache()`；`finally` 保证 removing 释放。
   - 若 `scopeSwitch` 服务缺失（插件未装）：保留原行为（provisional 不存在）。
4. 残留（写明）：`dsh-host-plugin-inventory` 的 `pluginInventory.list()`（Loader entries）与 `dsh-config-editor.configuration()`（`loadProfileDirectory` selected）都可能看到 provisional entries；v1 不做补丁，UI/README 注明（需要显示的 bundle 暂不列入 allowlist）。

## 7. 行源 / 孤儿 on / 其它

- 行源并集 §1（selected 缺失也保留，`installed:false`；仍可 off/on 现有行为）；`stale:true` 行展示 + 可清除；`orphanOn` 保留 + warnings + 横幅；`dsh-scope-switch` 自身永不候选。
- 既有 selected bundle（含 protected/alias）off/on 行为：走同一 `scopeOwners` 翻译（**alias 修正**）；`mapping` 失败不崩溃，warn。

## 8. 兼容性 / 已知行为修正

- `/state` `host.inheritedOff/effectiveOff` 语义变为 **ownerKey**（以前为原 token 字符串混拼）；`host.layer.{off,on}` 仍 bundleKey 令牌。`lib/client.js` 现行 `inheritedOff.has(row.id)`/`effectiveOff` 展示需同步改为：状态判定用 `host.rows[].selected/scopable` + `host.layer` + `warnings`；如需显示有效 off 用 `host.ownerKeys[row.id]` 映射或只显示计数；单测更新。
- alias bundle（`@local/dsh-scope-switch`→`dsh-scope-switch`）现行 off/on 实际不能命中 owner 的潜伏 bug 被修正（回归测试：selected alias bundle off → 四服务 owner 过滤生效）。
- 旧 config 无 `hostPlugins` / 缺字段兼容不变；`hostPlugins` 结构不变（令牌=bundleKey）。permitted 允许名单/候选缓存独立文件，不写入 config.json。

## 9. 改动清单（实施阶段）

- `host-patch/stage.mjs` FILES += `dsh-app-boot/lib/index.js`、`dsh-plugin-manager/lib/index.js`（manifest 9→11；只追加新条目）。
- `host-patch/make-patches.mjs`：Patch 11（app-boot：raw loader、身份/候选/安全门/ledger、`scopeProvisionalPatches`、`readProfilePatches` 追加 + selected 不可读不追加）、Patch 12（plugin-manager：`scopeOwners/scopeCandidates/invalidateScopeCache/scopeRemoving`、`listPlugins` 按 fullEntryId 过滤、`removeBundle` 改写）。
- 插件：`lib/policy.js`（`resolveHostOff(baseOff)`）；`lib/index.js`（`profileContext.home` 权威；`scopeOwners` 翻译；`hostSaveQueue`；`seq`；`hostOffForSession` fail-closed；`/state` 新字段；`/apply` mutator 内校验 + runtime 结构 + 事件；`dropBundleEverywhere`；`listHostPlugins` 行并集；缓存失效 hook）；`lib/client.js`（scopable/reasons、banner、toast、重拉 state、seq 去旧事件）；`lib/config.js`（`update` 返回 seq、`#emitSaved` 带 seq/version；`dropBundleEverywhere` 用 update+target.section）；README/设计 §。
- 部署：新增 2 宿主文件 → stage(new) → make-patches → dry-run → 关 DSH → `apply.mjs --apply` → 重启。

## 10. 验证（A→B→C1→C2→E→F；切片顺序）

**A. app-boot helper 探针（先做；临时 home/profile/假 bundles）**：
- alias：bundleKey `@probe/alias-pkg`、manifest `dsh-alias-pkg`、patch `insert {id:'a1',name:'dsh-alias-pkg'}` → `scopeOwners` = {packageName:'dsh-alias-pkg', ownerKeys:['dsh-alias-pkg'], entryIds:['a1']}；**映射失败（缺 id/manifest 读失败）→ unmapped，不出现 `@probe/alias-pkg` 为 ownerKey**；
- `group:child`：group 容器 `{id:'g1',group:true,config:[{id:'c1',name:'dsh-alias-pkg/x'}]}` → entryIds `['g1','g1:c1']`；
- 双重声明（作者+用户 AND；各缺一拒）；坏形态逐一：缺 id、重复 id、`!!js`、`disabled:false`、额外字段、override op、foreign-id（与 selected 层冲突，如 selected 里 entry id 'x'）、foreign-group、跨 bundle 同 id（第二个候选拒）、`patch-outside`（`../`）、相对/file URL/跨包/非包名、name-outside-package、PROTECTED/self/manager deny、platform/compat；
- 全层 ledger：selected 层（多个 bundle 顺序覆盖）→ profile/home/overlays 的 id 计入；候选通过后并入 ledger 影响后一候选；
- selected 不可读 → 不追加 provisional + warn；好/坏 bundle 混排只跳过坏；无 config/坏 config 不追加；
- 缓存：改 manifest/patch/allowlist/config mtime → 重新计算；`invalidateScopeCache` 生效。
**B. policy/service/HTTP 单测（mock pluginManager/hmr/loader/store）**：
- ownerKey 翻译（selected alias：off `@local/dsh-scope-switch` → owner `dsh-scope-switch` 过滤生效；provisional 同）；
- `resolveHostOff(baseOff)` 全分支；`hostOffForSession`：selected 从未成功（可归属 owner 全掩码 + selected-unknown + unmappedEntries 警告）、last-good、config 坏、desired/loaded/pending；orphanOn；
- `/state` 行并集（selected 缺失、installation、stale 行、reasons）、`host.provisional.{...,version,seq}`、`ownerKeys`、inheritedOff/effectiveOff 公式（workspace/session）；
- `/apply`（mutator 锁内校验）：新增 invalid→400（不落盘无 seq）；旧 invalid（stale）提交→droppedStale 不 400；removing→409；selected normal off/on 回归；`hostSaveQueue` 并发两个 host 保存不乱序、各自 version/seq；事件顺序 `effective-saved → provisional-changed` 同 seq；runtime：成功 / restartReason / `pending[0].reason` / 抛错 / no-hmr→restartReason:'no-hmr' / 无变化不发 provisional-changed；rows 保存穿插带自己的 seq；客户端逻辑（若可测）处理 400/409/droppedStale/needsRestart/error、忽略旧 seq 事件、保存后重拉；
- `dropBundleEverywhere`：写盘 + target.section=hostPlugins；失败返回 saved:false 不抛出吞错。
**C1. plugin-manager mock/单测**：`applicableBundles` 行源；`scopeCandidates`；`scopeOwners` 缓存/invalidate；`listPlugins` 按 fullEntryId 剔除 provisional（alias 场景正确）；`scopeRemoving` 同步；`removeBundle`：hmr 路径（drop→this.reload→bundle-in-use full id 通过）、drop 失败中止、reconcile restartReason 中止、无 hmr 拒绝且配置未改、removing 覆盖 pnpm 阶段（并发 `/apply` → 409）、成功后清缓存/复查、**断言路径内无嵌套 runExclusive**。
**C2. 真实 Loader/HMR（必做）**：临时 home 真实 Cordis+Loader：selected+provisional 两包（provisional entry 存在、full id 一致）；reconcile 后加载/卸载；`@local/...` alias + group:child；`scopeProvisionalPatches` 输出被 `readProfilePatches` 采用；失败时不到 vendored 其它范围。
**E. E2E（部署后，真实机器）**：见前 —— 对真实无副作用小的 bundle 做 allowlist+`dsh.scopeSafe:true`（本地临时改其 package.json）→ 面板行 scopable → 当前会话 on → reconcile 生效 → `ayu_capability` 见其工具、另会话无 → 设置库存不显示已启用、卡片未启用 → off 卸载 → removeBundle 带 on 自动 drop+移除；`@local/dsh-scope-switch` alias selected off/on 回归；reset config 后 dry-run/diff 确认无残留。
**F. 回归**：四探针（8/5/16/13/8）+ 33 单测 + apply/restore dry-run + rebase dry 全绿。

## 11. 待审

1. 以上 v4 是否闭合 9cb30956 的 6 组必改；还有无真实方言/流程不符。
2. `scopeBundleCandidate` 的 raw 校验位置：在 app-boot 内使用 `entryListSchema`（yaml JSON_SCHEMA+JsExpr）读 raw——需新增 raw loader（`loadOverlayPatches` 现状会在加载时 resolve name→file URL；v4 用 raw 旁路）；是否接受在 app-boot 加这份 helper（体积/锚点）。
3. `seq` 取 store.update 内分配（与 version 同序）是否满足「version+seq」验收；`/state.host.provisional.{version,seq}` 语义（最近完成值，重启归 0）是否接受。
4. `removeBundle` 无 HMR + provisional：**拒绝**（保留 on，提示清 on/重启）——是否接受（vs 允许 drop+restart-required 文案）。
5. 行源并集下 `selected` 但缺失依赖行 `scopable`：v4 取 `scopable=true`（保持现有 off/on）；缺失=installed:false 仅显示。是否接受。
6. `dsh.scopeSafe:true` 字段名/AND 规则；允许名单格式；`pluginInventory.list`/config-editor 残留接受否。
7. 实施顺序 A→B→C1→C2→E→F 与新增 2 宿主补丁文件（stage/manifest 9→11、需一次关 DSH 部署重启）是否批准。
