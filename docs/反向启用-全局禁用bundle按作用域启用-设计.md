# 反向启用：全局未启用的 host bundle 按工作区/会话启用 — 设计 v2（按复审 6d1fe4bb 修订；待审）

> v2 修订（按 6d1fe4bb 的 6 个 P0 + P1）：selected/scopable 契约、fail-closed 运行时状态（desired/loaded/pending，baseOff 含 loadedP）、**显式 scope-safe 允许名单 + 结构校验**硬门槛、Settings 插件库存认知闭环（listPlugins 过滤 provisional + removeBundle 联动）、/state /apply 闭环（校验/结构化 runtime status/inheritedOff 公式/profileContext.home 权威/缓存）、removeBundle 前置、候选源含 installation bundle、孤儿 `on` 语义、事件顺序与并发、新增 2 个宿主补丁文件的部署范围。
> 目标不变（用户 2026-12-18）：已安装但全局未启用的 bundle，可在某工作区/会话用 `覆盖·开` 让它的**模型可见四类**（工具/命令/提示与上下文注入/技能）生效；其它范围默认屏蔽；**不改** `dsh.profile.bundles`（设置页仍显示未启用）。
> 已确认事实（复审已核）：`dsh-app-boot:1913 readProfilePatches` 可复用同模块 `resolveBundleDir/bundlePatchPaths/loadOverlayPatches/assertBundlePlatform/evaluatePluginCompatibility`；boot（`dsh/lib/profile-boot-*.js:313`）与 `dsh-hmr:1335`（`runExclusive` 内）都走它；`recomposeProfile` 可加载/删除 Loader entries，但可能返回 `restartReason` 或抛错；当前 profile 45 selected layers / 103 patches。

## 1. 术语与契约（定死）

- **selected**：bundle 在 `dsh.profile.bundles`（全局启用）。
- **provisionalEligible**：**未 selected** 且通过 §2 的安全门（允许名单 + 结构校验 + 非受保护/非自身 + 平台/兼容 + 可解析 + 有 `dsh.bundle`）。
- **scopable**（`/state` 行字段，供 UI 判断）`= selected || provisionalEligible`。
  - selected 的普通 bundle 恒 `scopable=true`（保持现有 scope off/on 回归不变；selected 受保护 bundle 也维持现状，可 off/on——不做新限制）。
  - `provisionalEligible=false` 的未启用行 `scopable=false` → UI 显示「不可用」。
  - UI 判定：`!row.scopable → 不可用`；`row.selected=false && row.scopable → 三态可用（继承=继承·关）`；`row.selected → 三态同现状`。
- **desiredP**：config `hostPlugins.{workspaces,sessions}.*.on` 里、**provisionalEligible** 的 name 集合。
- **loadedP**：当前 Loader entries 中、所属 package（`barePackageName(entry.options.name)`）**不在 selected** 且属于「已安装 bundle」的去重 package 集合（即实际被预加载的 provisional bundle；**从 loader entries 直接推导**，不依赖写过的标记）。
- **baseOff = loadedP ∪ desiredP**（**fail-closed**：只要 loaded 着就掩码；desired 还没加载也先掩码）。
  - `pendingLoad = desiredP \ loadedP`；`pendingRemoval = loadedP \ desiredP`（两者都可诊断；pendingRemoval 期间仍因 loadedP 被掩码）。

## 2. 安全门（v1 硬门槛；未知/坏 → 不加载、fail-closed）

**候选必须同时满足**：
1. **显式声明**：`<profileContext.home>/plugin-scope/scope-safe-bundles.json`（`{ "bundles": ["pkg", …] }`）里有该 package，**或** 该 bundle `package.json` 声明 `dsh.scopeSafe === true`。
2. **结构校验**（由 app-boot 新 helper 执行，插件/管理器共用同一判定）：
   - `dsh.bundle` 存在、可解析目录、patch 文件可解析（`loadOverlayPatches`）；
   - 该 bundle 的 patch 只允许 **`insert`**：不得含覆盖/删除/改其它 entry 的 op（`update/remove/…` 针对非本包插入的 id 一律拒绝）；插入行 `name` 的 `barePackageName(name) === 该 bundle 包名`（拒绝相对路径/绝对路径/file URL/跨包名/匿名 owner 的行）；不得带 `disabled: false` 去解锁被别的层禁用的行；
   - **拒绝受保护/自身**：`PROTECTED_PLUGINS`、`management-required`、`dsh-scope-switch` 自身；
   - 平台 `assertBundlePlatform` 通过、`evaluatePluginCompatibility` 无未豁免冲突。
3. 解析/校验任一失败 → `provisionalEligible=false` + `reasons[]`（`/state` 行带 reasons 供 tooltip；失败不静默）。

**附带说明（不变的产品前置）**：通过安全门只保证「owner/过滤边界」；bundle 的**非模型效果**（HTTP/MCP 连接、会话事件、客户端 UI）仍全局生效——允许名单本身就是用户对每个 bundle 的显式确认；README/UI 必须写清。

## 3. 屏蔽语义（policy）

`resolveHostOff({ baseOff = [], workspace, session })`：
```
off = (baseOff ∪ workspace.off ∪ session.off) − workspace.on − session.on
```
- `on` 现在对 baseOff 成员也生效（“开启”）。
- 插件 `scopeSwitch.hostOffForSession(sessionId)`（同步）：
  - `selected`：`profileContext.dir/package.json` 的 `dsh.profile.bundles`（**权威来源 `profileContext`**；按 `dir+stat mtime+size` 缓存；读失败用 last-good；**从没读成功 → fail-closed：`baseOff = 所有loader entries 的包`（全掩码）+ warnings['selected-unknown']**）；
  - `loadedP`：`ctx.get('loader')?.entries()`（非 group）的 `barePackageName(options.name)`，排除 selected；unmapped（无包名）忽略但计入警告（不猜）；
  - `desiredP`：`store.readState()` 的 `on` ∩ provisionalEligible（候选判定来自 `pluginManager.scopeCandidates()` 的缓存；缓存未暖 → desiredP 只计 on ∩ (不在 selected) 作为保守掩码，加载由 app-boot 再验）；
  - config 不可读/损坏 → `desiredP=∅`、scope 层=∅、`baseOff=loadedP`（仍 fail-closed）+ warnings。
  - 输出排序数组（现有契约）。
- `/state`：`host.inheritedOff`：workspace 面板 = `baseOff`；session 面板 = `(baseOff ∪ workspace.off) − workspace.on`；`effectiveOff` 按完整公式。`host.provisional = { desired:[], loaded:[], pendingLoad:[], pendingRemoval:[] }`；`host.rows[] = { id, label, selected, scopable, provisionalEligible, provisionalLoaded, reasons[] }`。
- 四个过滤服务不改（只拿 `hostOffForSession`）。

## 4. 预加载（宿主补丁 A：`dsh-app-boot`）

- 新增 **Patch 11**（`readProfilePatches`）：在 `readBundlePatches(...)` 之后追加 `scopeProvisionalPatches(binName, context)`：
  - 读 `<context.home>/plugin-scope/config.json` 的 `on` 集合 → 取 `provisionalEligible`（§2 判定；用与插件同一实现，导出的 helper）→ 返回这些 bundle 的 patches；
  - 单 bundle 校验/加载失败：**跳过 + `console.warn`**（不炸 boot，不静默）；不改变 selected/profile 文件。
- 导出的 helper（供插件/管理器共用，纯只读）：
  - `scopeBundleCandidate(binName, context, name, denyList?) → {eligible, reasons[], manifest?, patchFiles?}`（§2 全部结构校验；`deny` 用于受保护/自身）；
  - `scopeProvisionalPatches(binName, context, opts?) → patches[]`（内部调用候选 + `bundlePatchPaths/loadOverlayPatches`）；
  - `scopeLoadedProvisional(ctx) → names[]`（loader entries 中非 selected 的包；同一实现）。
- boot 自动包含（`dsh/lib/profile-boot-*.js:313` 已调 `readProfilePatches`）；HMR `reconcileProfile` 同源（`readProfilePatches("dsh", profile)`）→ `recomposeProfile` 增删 entries。

## 5. 运行时 apply / unload（插件触发）

- `POST /apply`（section `hostPlugins`）流程：
  1. **校验**（写前）：`off`、`on` 都必须是字符串数组，每个 name ∈ `selectedNames ∪ provisionalEligibleNames`（来自 `scopeCandidates` 缓存/实时）；否则 **400** `{error, invalid:[…]}`，**不落盘**。section `rows` 语义不变。
  2. `store.update(...)` 写 config（锁内；返回 saved/version）。
  3. 若 `host` 节保存：计算 `desiredP`（新旧）→ 与 `loadedP` 比：
     - `desiredP == loadedP`：不 reconcile；响应 `runtime:{changed:false}`；
     - 否则：`const hmr=ctx.get('hmr')`；
       - 无 hmr → 响应 `runtime:{changed:true, reconciled:false, needsRestart:true, reason:'no-hmr'}`；**配置保留**；UI toast「已保存，需重启 DSH 生效」；`/state` 仍显示对方在 `pendingLoad/pendingRemoval` 且 `baseOff` 掩码（不泄露）；
       - 有 hmr → `await hmr.runExclusive(() => hmr.reconcileProfile([]))`（try/catch）：
         - 成功且无 `restartReason` → `runtime:{changed:true, reconciled:true, loaded:loadedP(now), warnings}`；
         - 返回 `restartReason`（如 `package-moved`）→ `runtime:{changed:true, reconciled:false, needsRestart:true, restartReason}`；
         - 抛错 → `runtime:{changed:true, reconciled:false, error}`（`baseOff` 仍含旧 `loadedP`/新 `desiredP` → fail-closed；配置保留，不谎报成功）。
  4. 事件顺序：写盘成功 → emit `host-plugins/effective-saved`（含 target.section）→（若有 reconcile）完成后 emit `host-plugins/provisional-changed` `{desired, loaded, pendingLoad, pendingRemoval, reconciled, needsRestart?, error?}`。并发保存：store 锁串行写；reconcile 在 `hmr` 串行锁内、以“当时最新 config”为输入；后到者覆盖前者（一致），响应各自带自己的 runtime 结果。
- 响应形状：`{ saved:true, version, runtime:{ changed, reconciled?, needsRestart?, restartReason?, error?, warnings? }, provisional:{desired,loaded,pendingLoad,pendingRemoval} }`（`saved` 与运行时生效分离）。
- 客户端：保存按钮只对 `saved` 报“已保存”；`runtime.needsRestart/error` 用不同 toast 文案（不冒充已生效）；保存后重拉 `/state` 刷新 `provisional`/行状态/横幅。
- 并发/竞态：`scopeCandidates` 缓存（`listBundles` 行 + 校验）按短 TTL（如 3s）或保存后失效；`hostOffForSession` 只读缓存 + 同步读（见 §3）。
- 卸载：desired 移除后 reconcile 移除 entries → `loadedP` 自然下降（下次 `hostOffForSession` 直接读 loader entries）；若用户同时 `setBundleEnabled(true)` 全局启用 → 该 name 从 provisional 集合退出（baseOff 去掉），恢复普通语义。

## 6. Settings 认知闭环 & 卸载交互（宿主补丁 B：`dsh-plugin-manager`）

- **Patch 12**（`dsh-plugin-manager`，新增第 2 个宿主补丁文件）：
  1. `listPlugins()`：**过滤掉 provisional entries**（`moduleName` 的 `barePackageName` ∈ `loadedP`(非 selected)）→ 设置→插件库存不会再把这些 entry 显示为“已启用”；bundle 卡片保持 `enabled=false`（readBundles 只看 selected，不变）。注：`pluginInventory.list()` 远程方法仍列 Loader entries（含 provisional）——若其它 UI 用它显示，记为已知残留（P1）。
  2. 新方法 `scopeCandidates()`（async）→ `{ selected:[…], candidates:{name:{eligible, reasons[]}}, provisionalLoaded:[…] }`：调用 app-boot 新 helper（§4 `scopeBundleCandidate`，deny 加 `PROTECTED_PLUGINS`+自身）对已安装/installation bundles 判定；插件 `/state`、`/apply` 校验、UI 行 `scopable` 都取它。
  3. `removeBundle(name)`：在 deselect/reload 之前，若 `ctx.get('scopeSwitch')?.dropBundleEverywhere` 存在 → `await dropBundleEverywhere(name)`（插件新方法：把该 name 从 config 所有 workspace/session 的 `off/on` 里删掉并写盘），避免 provisional entries 还活着导致 `bundle-in-use`；随后正常 remove。`dropBundleEverywhere` 不存在（插件未装）→ 原行为。
- `listHostPlugins()`（插件）：行源改 `pluginManager.listBundles()` 中 `installed === true || availability === 'installation'` 的 bundle（**不再是 `installed !== false`**；catalog 未安装不算行/不可用）；`selected = row.enabled`；`scopable` 由 `scopeCandidates()` 决定。
- 已知残留（写明，不装作闭环）：`dsh-config-editor` 的 `configuration()` 读 `loadProfileDirectory`（selected）但 entries 可能看到 provisional → 临时 entry 的 inherited config 可能为空；`pluginInventory.list()` 远程接口仍含 provisional entries。这两处后续再补（或仅允许“无配置/无库存展示需求”的 scope-safe bundle）。

## 7. 孤儿 / 过期 scope 的 `on`

- `on` 里的 workspace/session id 如果不存在/过期：**保留**（不自动删，避免误删未来/离线数据），但：
  - `desiredP` 会计入它们 → 启动时 bundle 会被加载（全局副作用，但被 `baseOff` 掩码，不漏模型能力）；
  - `/state` `host.warnings` 给出 `orphanOn: [names…]`（用 `workspaceRegistry.list()` 的 workspace/sessionIds 对照；session 无法判定的不报）；UI 横幅提示「这些 on 指向不存在的范围，bundle 仍被临时加载」；提供保存清理路径（用户手动关）。
- 说明：因为“全局副作用存在”是已披露语义，孤儿 on 不构成泄露模型能力，只多加载一个 bundle。

## 8. 改动清单（预计）

- `host-patch/stage.mjs` FILES 增加：`dsh-app-boot/lib/index.js`、`dsh-plugin-manager/lib/index.js`（均尚未打过补丁；stage 新条目路径只追加不覆盖旧原件；manifest 9 → 11）。
- `host-patch/make-patches.mjs`：Patch 11（app-boot：`scopeProvisionalPatches` + helper 导出 + `readProfilePatches` 追加）、Patch 12（plugin-manager：`scopeCandidates`、`listPlugins` 过滤、`removeBundle` 联动）。
- 插件 `lib/policy.js`：`resolveHostOff({baseOff})`。
- 插件 `lib/index.js`：
  - 存储目录：**`profileContext.home` 为权威**（`ctx.get('profileContext')?.home`；拿不到才退回 `defaultDir()`）；app-boot 侧同读 `context.home`；两处一致。
  - 新：`selectedNames()`（读 profile manifest，缓存 mtime）、`loadedProvisional()`（loader entries）、`provisionalSets()`、`scopeCandidates` 缓存；`hostOffForSession` 用 `baseOff`（fail-closed 分支）；`/state` 新字段（§3）；`/apply` 校验 + runtime 结构 + 事件；`dropBundleEverywhere(name)` 服务方法；`listHostPlugins` 新行源/flags。
  - 注意：插件 `apply(ctx)` 里 `scopeSwitch` 服务要尽早 `provide`（plugin-manager 的 `removeBundle` 通过 `ctx.get('scopeSwitch')` 调用）。
- 插件 `lib/client.js`：`!row.scopable` → 不可用（带 reasons tooltip）；候选行三态；横幅（pendingLoad/pendingRemoval/orphanOn/needsRestart）；保存 toast 按 `runtime` 区分。
- `lib/config.js`：schema 不变（on 仍 string[]）。
- `README`、本设计：更新边界/反向启用用法/允许名单文件格式/风险；`docs/`。
- 部署：新增 2 个宿主补丁文件 + 重新 make-patches → 需用户关 DSH → `apply.mjs` dry-run → `--apply` → 重启；部署后再 README/实测。

## 9. 验证计划

**A. app-boot helper 探针（先做，最小切片）**：临时 `DSH_HOME`+假 profile（node_modules 里 2 个假 bundle：`@probe/scope-ok` 带 `dsh.scopeSafe:true` 的 insert-only patch；`@probe/scope-bad` 带 override/跨包 name/非包名 name 的坏 patch）+ `plugin-scope/config.json`：
- 调 patched `readProfilePatches("dsh", fakeContext)`：ok bundle 的 patches 被追加；bad bundle 被跳过并给理由（override/跨包/非包名/未声明/受保护/自身各一例）；
- selected 的 bundle 不重复追加；无 config/坏 config 不追加不多加；`scopeBundleCandidate` 逐项 reasons；`scopeLoadedProvisional` 结果正确。
**B. 真实 Cordis+Loader（可加）**：临时 home 用 boot/loader 或 hmr 路径加载 2 个假 bundle（一 selected 一 provisional），验证 provisional entries 存在、`hostOffForSession` baseOff 生效；卸掉 on（重跑 helper 不含它）→ entries 移除。
**C. policy/单测**：`resolveHostOff({baseOff})` 各分支（ws.on 开、ws.off 压、sess.on 撤、sess.off、排序）；`hostOffForSession`：selected 读取（含读失败 last-good / 从没成功 fail-closed 全掩码）、loadedP 从 loader entries、desiredP、pendingLoad/pendingRemoval、config 坏；`/state` 行 flags 与 inheritedOff/effectiveOff 公式（workspace/session）；`/apply`：非法 name 400、selected/scopable 接受、写后 reconcile 触发（mock hmr：成功/restartReason/抛错/无 hmr → needsRestart）、事件顺序、并发第二次保存、`dropBundleEverywhere`；**selected 普通 bundle off/on 回归**（现有 33 单测 + 四探针全绿）。
**D. plugin-manager 补丁**：`scopeCandidates`（含 PROTECTED/自身 deny、installation bundle 行）；`listPlugins` 过滤 provisional（不显示已启用）；`removeBundle` 调 dropBundleEverywhere（mock ctx）后不再 bundle-in-use。
**E. 真实 E2E（部署后）**：把某已安装但未启用的 bundle 加进 scope-safe 允许名单 → 面板该行不再是「不可用」（scopable）→ 当前会话 `覆盖·开` 保存 → runtime reconciled → 等 hmr → `ayu_capability` 看它的工具只在当前会话出现；设置→插件（库存）不显示它已启用、bundle 卡片仍「未启用」；另一会话（同工作区）看不到其工具；删 `on` 保存 → 卸载；`removeBundle` 交互（带 on 时先自动清 on）。

## 10. 待审/风险

1. §2 安全门（允许名单文件名/位置、OR 声明方式）是否合适？`scope-safe-bundles.json` 放在 `<profileContext.home>/plugin-scope/`（与 config 同目录）——是否要放插件 dir 或 profile 里？v2 取 home/plugin-scope。
2. §6 `listPlugins` 过滤 provisional + `pluginInventory.list()` 残留：是否可接受、或要求 v1 同时 patch pluginInventory/配置编辑器。
3. §7 孤儿 on 保留 + 警告 是否可接受（vs 自动清理/拒绝保存未知 scope）。
4. `selected` 受保护 bundle 是否允许 scope off（v2：维持现状允许）。
5. §5 runtime status 字段命名/结构（UI 用）与 `reconcileProfile` 的实际返回（`restartReason/warnings`）——实现时按真实返回适配。
6. 新补丁文件 2 个（app-boot、plugin-manager）→ 部署需要一次关 DSH；rebase 流程（anchor 变化）适用。
7. 需要用户确认：全局非模型副作用（HTTP/MCP/UI/事件）是产品前置（已披露；允许名单=逐 bundle 确认）。
