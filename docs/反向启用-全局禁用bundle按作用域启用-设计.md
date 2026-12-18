# 反向启用：全局未启用的 host bundle 按工作区/会话启用 — 设计 v3（按复审 ee40c011 修订；待审）

> v3 修订（按 ee40c011）：① **身份映射**（bundleKey / packageName / ownerKey / entryId，alias `@local/dsh-scope-switch` ↔ `dsh-scope-switch`）；② 安全门细化（**用户允许名单与作者声明同时要求（AND）**；逐 bundle 顺序归属证明 insert/group/跨 id；解析后名必须解析到 bundle 包内）；③ removeBundle 在 HMR 同事务内强制卸载、失败中止、无 HMR 保留 stop-profile/重启语义、`removing` 集合与并发；④ HMR 结果取 `restartReason ?? pending[0]?.reason`，响应/事件统一 `restartReason` + `version`/`seq`；⑤ selected 失败 fail-closed 只对可归属 owner（unmapped 明确无法掩码）；⑥ 行源并集（selected 缺失也保留）；⑦ stale 配置名策略；⑧ `dropBundleEverywhere` 写 `target.section='hostPlugins'`。
> 目标不变（用户 2026-12-18）：已安装但全局未启用的 bundle，可在某工作区/会话 `覆盖·开` 让它的**模型可见四类**（工具/命令/提示与上下文注入/技能）生效；其它范围默认屏蔽；不改 `dsh.profile.bundles`（设置页仍显示未启用）。
> 已证事实：`dsh-app-boot readProfilePatches` 被 boot（`dsh/lib/profile-boot-*.js:313`）与 `dsh-hmr.reconcileProfile`（`runExclusive` 锁内）共用；`hmr.runExclusive`/`reconcileProfile` 公开；`pluginManager.configure = hmr ? hmr.runExclusive(op) : op()`；`reconcileProfile` 返回 `{warnings, pending[], restartReason?}`（`restartReason` 与 `pending[0].reason` 都表示需重启）；`bundleRows(bundleKey)` compose bundle patches；`pluginPackages.metaOf` 只显示元数据；现有四探针（premise 8/8、commands 5/5、tools 16/16、prompt 13/13、skill 8/8）与单测 33/33 是**现状基线**。

## 1. 身份映射（canonical identity）—— v3 新

同一 bundle 有四个名字空间，必须显式映射，不能再按裸名字比较：

| 名称 | 例（本插件） | 用途 |
|---|---|---|
| `bundleKey` | `@local/dsh-scope-switch` | `dsh.profile.bundles` / profile `dependencies` 键 / `listBundles().name` / **UI row.id / 配置 `off`,`on` 令牌** |
| `packageName` | `dsh-scope-switch` | bundle `package.json` 的 `name`、`resolveBundleDir` 目录的包 |
| `entryId` | bundle patch 插入行的 `id`（compose 后） | Loader entry 身份（`loader.entries()` 的 `id`） |
| `ownerKey` | `dsh-scope-switch` | 四个过滤服务比较的键 = `barePackageName(entry.options.name)`（可能含相对/filed URL → 无包名=unmapped） |

**映射推导（权威、单一实现，放在 app-boot 新 helper，plugin-manager 暴露给插件）**：
- `bundleOwnerInfo(bundleKey)`（读盘/可缓存）：
  1. `dir = resolveBundleDir("dsh", bundleKey, installAnchor, profileDir)` → `manifest.name` = packageName；
  2. `bundleRows(bundleKey)` 按顺序 compose bundle 自己的 patches → 记录 **由本 bundle 引入的 entry id 集合** `entryIds`（含 group 容器的子 id，用 EntryTree.sep 规则）与每个叶子 entry 的解析后 `name`：
     - `ownerKey` = `barePackageName(resolvedName)`（必须存在，且该包解析结果**在 bundle dir 内 / 包身份=packageName 或 alias**；否则该 entry `ownerKey=null`（unmapped，见 §2 拒绝））。
  3. 返回 `{bundleKey, packageName, dir, entryIds:[...], ownerKeys:[...], ownersByEntryId:{entryId→ownerKey}}`。
- **映射当前实例已暴露的别名场景**：`@local/dsh-scope-switch`（bundleKey）→ packageName `dsh-scope-switch`，patch 插入 `name: dsh-scope-switch` → ownerKey `dsh-scope-switch`。UI/配置用 bundleKey；过滤器比较 ownerKey；**plugin `hostOffForSession` 负责把生效的 bundleKey 集合翻译成 ownerKey 集合**（四个过滤服务不改）。
- plugin-manager 补丁（Patch 12）新增 `scopeOwners(bundleKey) → {bundleKey, packageName, entryIds, ownerKeys}`（同步、带 mtime 缓存）；插件同步读它。映射缺失/解析失败：
  - 已 `selected` 的 bundle 用于现有 off/on：fallback `ownerKey = barePackageName(bundleKey)`，如无包名（unmapped）→ 该 token 不产生 owner 掩码 + warning（既有能力限制）。
  - provisional：映射不完整（有 entry 无 ownerKey）→ 不 eligible（fail-closed）。
- Settings `listPlugins` 过滤：用 **entryId 归属**（`entryId ∈ loadedProvisional 的 entryIds`），不是名字比较。
- `loadedP`（provisional 已加载）：以 **loaded entry id ∩ 各 bundle 的 entryIds**（来自 `scopeOwners`），再得 bundleKey 集合；unmapped 的 remainder 记 warning `unmappedEntries`（不可掩码、不称“全掩码”）。

## 2. 安全门（v3 细化）

**provisionalEligible（bundleKey）= 全部满足**：
1. **双重声明（AND）**：
   - 作者侧：bundle `package.json` 里 `dsh.scopeSafe === true`（作者声明的边界句）；**且**
   - 用户侧：`<profileContext.home>/plugin-scope/scope-safe-bundles.json` 的 `{ "bundles": ["<bundleKey>", …] }` 列出该 bundleKey（**用户对「加载后非模型副作用全局生效」的显式同意**；仅作者声明不生效）。
2. **解析**：`resolveBundleDir` 成功、`dsh.bundle` 存在、patch 文件可 `loadOverlayPatches` 且 compose 成功。
3. **结构校验（逐 patch 文件按顺序、bundle 局部归属）**：
   - 只允许 **insert** 类补丁；出现覆盖既有（非本 bundle 先前引入的）id 的 patch、`remove`、或任何针对既有 entry 的 update → 拒（`foreign-id`）。
   - 逐 op 维护 bundle 局部 `introduced ids` 与 `group containers`：
     - `insert` 一行/一组：若其 `id` 已被先前（非本 bundle）层占用 → 拒；若带 `group` → 记容器；其子项只可引用本 bundle 自己组的 id；
     - 叶子 entry：解析后 `name` 必须满足 `barePackageName(resolvedName) === packageName` **且** 解析模块位于 bundle dir 内（拒绝：相对路径、绝对路径、file URL、跨包 specifier、匿名 owner、外部 include/group 指向 bundle 外）；
     - 不得带 `disabled:false`/其它去解锁被上层禁用的语义（拒）。
   - 拒绝：`PROTECTED_PLUGINS`、`management-required`、`dsh-scope-switch` 自身、平台 `assertBundlePlatform` 失败、`evaluatePluginCompatibility` 未豁免冲突。
4. 任一失败 → `eligible=false`, `reasons[]`（细分类：`no-user-ack/no-author-decl/not-bundle/unresolved/bad-patch/foreign-id/foreign-name/foreign-group/protected/self/platform/compat/owner-unmapped/…`）；`/state` 行带 reasons tooltip；app-boot 加载时同样拒绝并 `console.warn`（不静默）。
5. **残留已披露**：通过安全门只保证 owner/过滤边界；非模型副作用（HTTP/MCP/连接/事件/UI）仍全局生效（用户允许名单即确认）。

## 3. 策略与 fail-closed 状态（v3）

- `resolveHostOff({ baseOff = [], workspace, session })`：`off = (baseOff ∪ ws.off ∪ sess.off) − ws.on − sess.on`（`baseOff` 为 **ownerKey** 集合；`on` 可撤 baseOff）。
- 插件服务 `hostOffForSession(sessionId)`（同步）：
  - `selectedKeys`：读 `<profileContext.dir>/package.json` 的 `dsh.profile.bundles`（**权威 profileContext**；按 dir+mtime+size 缓存；失败用 last-good；**从没成功**→ `failClosed=true`：把**可归属**的所有 loaded entry 的 ownerKey 全放入 baseOff + warning `selected-unknown`；unmapped 条目明确记 `unmappedEntries`（无法掩码，既有局限）——不把警告写成“无条件全掩码”）；
  - `loadedBundleKeys`：`loader.entries()`（非 group）的 entry id ∪ `scopeOwners` 的 `entryIds` 映射；`loadedProvisional = loadedBundleKeys \ selectedKeys`；`baseOffKeys = ownerKeys(loadedProvisional)`；
  - `desiredP`：config `hostPlugins.{workspaces,sessions}.*.on` ∩ `provisionalEligible`（候选缓存来自 `pluginManager.scopeCandidates()`）；`desiredOwners = ownerKeys(desiredP)`；
  - **`baseOff = loadedOwners ∪ desiredOwners`**（fail-closed：加载着/desired 未加载都掩码）；config 不可读 → desired=∅、scope 层=∅、`baseOff=loadedOwners`；
  - `pendingLoad = desiredP \ loadedProvisional`；`pendingRemoval = loadedProvisional \ desiredP`。
- 跨 bundle 同名 owner？映射按 bundle 归属优先；ownerKey 相同的两个 bundle（同 packageName 不可能装两份）不处理。
- `/state`：
  - `host.rows[] = { id: bundleKey, label, selected, scopable, provisionalEligible, provisionalLoaded, eligibleReasons[] }`，行源 = **并集**：`selectedKeys` ∪ `listBundles` 中 `installed===true || availability==='installation'` ∪ 已有 config 令牌（未知令牌行带 `stale:true`；selected 缺失依赖仍有行，`installed:false`、`scopable:true?`→selected 行保持可 off/on 现状）；
  - `host.provisional = { desired:[bundleKey], loaded:[…], pendingLoad:[…], pendingRemoval:[…], unmappedEntries:[…] }`；
  - `host.inheritedOff`（**ownerKey** 数组）：workspace 面板 = `baseOff`；session 面板 = `(baseOff ∪ ws.offOwners) − ws.onOwners`；`effectiveOff` 完整公式（ws/sess 的 off/on 先翻译 ownerKeys 再合并）；`host.ownerKeys = { <bundleKey>: [ownerKeys…] }`（调试/可验证）；warnings：`selected-unknown / config-unavailable / unmappedEntries / orphanOn / scope-removing` 去重。
- stale 令牌策略（v3）：`/apply` 中：
  - `off/on` 每个字符串：若 ∈ selectedKeys ∪ eligible ∪ **当前已存于该 (kind,id) 层的旧令牌** → 接受；
  - 旧令牌保留（不新增）但在新数组里没有 → 自然被移除；旧令牌被**继续提交**且仍无效 → 服务端**剔除**并响应 `droppedStale:[…]`（不 400，避免 UI 提交隐藏旧值被卡）；
  - **新增**的无效令牌（不在旧层也不是 selected/eligible）→ **400** `{error, invalid:[…]}` 不落盘；removeBundle 进行中的 bundle → 409 `{error:'removing', removing:[…]}`。
  - 把 `off/on` 拆成 ownerKeys 时只认有效令牌。

## 4. 预加载（宿主补丁 A：`dsh-app-boot`）

新增 **Patch 11**：
- 新 helper（导出）：
  - `scopeBundleCandidate(binName, context, bundleKey, deny?)` → §2 全套校验 + §1 映射（返回 `{eligible, reasons, bundleKey, packageName, dir, entryIds, ownerKeys, ownersByEntryId, patches?}`）；
  - `scopeCandidatesFor(binName, context)`：扫描 selected ∪ installed/availability 行做候选报告；
  - `scopeProvisionalPatches(binName, context)`：读 `<context.home>/plugin-scope/config.json` 的 `on` 集合 → 对 `on` 中的候选（通过 §2）返回 `loadOverlayPatches` 结果；失败者 skip + `console.warn("scope-switch provisional skip <bundleKey>: <reasons>")`（限频）。
- `readProfilePatches` 在 `readBundlePatches(...)` 之后追加 `scopeProvisionalPatches(binName, context)`（**不**改 selected/profile；不写任何文件）。
- boot（`dsh/lib/profile-boot-*.js` 已调）与 HMR reconcile 同源生效。
- 注意：App-boot 在 compose 中会把相对插入 name 解析为 file URL —— 归属校验用**解析后的值**（§2 规则），helper 在返回前完成，不需要调用方二次校验。

## 5. 运行时 apply / reconcile（v3）

- `POST /apply`（section `hostPlugins`）：
  1. 校验（§3 stale 规则 + 400/409）；
  2. `store.update(...)`（写盘 + 事件 `effective-saved`，`target:{kind,id,section:'hostPlugins'}`；并发锁内串行）；
  3. 计算 desiredP 新值 vs `loadedProvisional`：
     - 相等 → `runtime:{version, changed:false}`，不发额外事件；
     - 不等：`hmr = ctx.get('hmr')`：
       - 无 hmr → `runtime:{version, changed:true, reconciled:false, needsRestart:true, restartReason:'no-hmr'}`（**统一字段名 restartReason**）；配置保留；UI「已保存，需重启 DSH 生效」；baseOff 仍含 loaded∪desired（不泄露）；
       - 有 hmr → `await hmr.runExclusive(() => hmr.reconcileProfile([]))`：
         - 结果 `rr = r?.restartReason ?? r?.pending?.[0]?.reason`；`rr === void 0 && !error` → `reconciled:true`；
         - `rr !== undefined` → `reconciled:false, needsRestart:true, restartReason:rr`；
         - 抛错 → `reconciled:false, error:String(e)`（baseOff 仍 include loaded∪desired）；
         - 响应 `runtime:{version, changed:true, reconciled, needsRestart?, restartReason?, error?, warnings?}`（`version` = 本次写入 version；`seq` = 插件内单调 reconcile 序号，事件也不带/或带同一 seq）；
  4. 若 changed 且 reconcile 完成（无论成败）→ emit `host-plugins/provisional-changed` `{version, seq, provisional:{desired,loaded,pendingLoad,pendingRemoval}, reconciled, needsRestart?, restartReason?, error?}`；事件顺序：`effective-saved` → `provisional-changed`。
- 并发：两次保存由 store 锁串行写；reconcile 在 hmr 锁内串行；每次响应带自己的 `version/seq`；后一次 reconcile 以最新 config 为准。客户端只认 `saved`；rerender 用响应里的 `runtime` + 重拉 `/state`（以 `/state.provisional.version` 为准）。
- `host-plugins/effective-saved` 事件与现有 emit 路由：`target.section === 'hostPlugins'`（插件 emit callback 已按此分流）；`dropBundleEverywhere` 写 config 时也带 `target:{section:'hostPlugins', kind:'bundle', id:bundleKey}`（不是默认 rows！v3）。
- 保存按钮文案/提示：`saved` 成功 toast；`runtime.needsRestart` → 黄色提示含 restartReason；`runtime.error` → 红色；绝不把失败当已生效。

## 6. 卸载与插件库存（宿主补丁 B：`dsh-plugin-manager`）

新增 **Patch 12**：
1. `listPlugins()`：过滤 provisional entries —— 按 **entryId**：`loadedProvisional`（§1/§3 由 plugin-manager patch 自己算：selected(profile manifest) + loader entries→scopeOwners 映射）的 `entryIds` 从结果中剔除。设置库存不再把 provisional 显示“已启用”；bundle 卡片仍 `enabled=false`。
2. `scopeCandidates()`（async）：扫描行源（selected ∪ installed/installation 行）→ 调 app-boot `scopeBundleCandidate` + deny `{PROTECTED_PLUGINS, 自身}` → `[{bundleKey, selected, installed, eligibility, reasons[], ownerKeys, entryIds}]`；`scopeOwners(bundleKey)`（同步，mtime 缓存）供插件 `hostOffForSession` 翻译 ownerKeys。
3. `removeBundle(name)`（Patch 12）：检查现有流程并在其 **HMR exclusive 事务内**前置：
   - `removing.add(name)`（插件 `/apply` 校验读 `scopeRemoving(name)`）；
   - 若 `name` 有 provisional entries 存活（loadedProvisional 含它）：
     - drop config：`await ctx.get('scopeSwitch')?.dropBundleEverywhere(name)`（**同步/异步落盘**；失败 → **抛出/中止 removeBundle**，不留半截）；
     - 无 `hmr`：沿用原 stop-profile / 需重启语义（提示重启后移除；不得在进程里报成功 remove）；
     - 有 `hmr`：**在同一 `hmr.runExclusive` 内强制重组一次**（`reconcileProfile(requiredIds)`，使 provisional entries 真正卸载），再继续原 deselect/reload + `bundle-in-use` 检查；
   - 成功移除后复查 config（移除期间若有并发 `/apply` 重新写入该 name 的令牌 → 再 drop 一次并在响应 warnings 报告；`/apply` 因 `removing` 拒绝新写）；
   - 结束 `removing.delete(name)`（finally）。
   - `dropBundleEverywhere(name)`：插件方法 —— 用 `store.update` 从 `hostPlugins.{workspaces,sessions}.*` 的 `off`/`on` 删 name，`target:{kind:'bundle', id:name, section:'hostPlugins'}`；失败返回 `{saved:false,error}` → removeBundle 中止。
4. 残留（明确写出，不装作闭环）：`dsh-host-plugin-inventory` 的 `pluginInventory.list()` 远程/设置侧若直接用 Loader entries 仍会列出 provisional entries；`dsh-config-editor.configuration()` 用 `loadProfileDirectory`（selected）但 entries 有 provisional（其 inherited config 可能显示为空）。可后续再补（或把“需在该处显示”的 bundle 排除在允许名单之外）。

## 7. 行源、孤儿 `on` 与其它边界（v3）

- `listHostPlugins()`（插件）行源 = `selectedKeys` ∪ `listBundles` 中 `installed===true || availability==='installation'` 的行 ∪ 现有 config 令牌（`stale` 行）；**selected 但不 installed/解析失败的 bundle 仍保留行**（`selected:true, installed:false`，off/on 照旧；不因反向功能改动既有行为）。
- 孤儿/过期 scope 的 `on`：保留（不自动删），启动时会被计入 desiredP 从而加载（副作用全局但被 baseOff 掩码，不泄露模型能力）；`/state` `warnings` 给 `orphanOn:[bundleKey…]`（按 workspaceRegistry/session 列表对照）；UI 横幅提示，用户可手动删。
- `pluginInventory.list`/config-editor 残留见 §6.4；`dsh-scope-switch` 自身永不作为 provisional 候选（§2 deny self）。
- `baseOff`/`inheritedOff`/`effectiveOff` 全部是 **ownerKey** 语义；`host.ownerKeys` 映射外露便于核对。

## 8. 改动清单（预计）

- `host-patch/stage.mjs` FILES += `dsh-app-boot/lib/index.js`、`dsh-plugin-manager/lib/index.js`（manifest 9→11；新条目只追加不覆盖旧原件）。
- `host-patch/make-patches.mjs`：Patch 11（app-boot helper + readProfilePatches 追加）、Patch 12（plugin-manager：listPlugins 过滤 entryId、scopeCandidates、scopeOwners、removeBundle 流程 + removing 集合、drop 调用）。
- 插件 `lib/policy.js`：`resolveHostOff({baseOff})`（ownerKey 语义；纯函数）。
- 插件 `lib/index.js`：
  - 存储目录 `profileContext.home` 权威（回退 defaultDir）；
  - 候选/映射缓存（`pluginManager.scopeCandidates/scopeOwners`，TTL/mtime）；
  - `hostOffForSession(sessionId)`：selected/loaded/desired → ownerKeys（fail-closed 三分支：selected-unknown、config-unavailable、unmapped 警告）；§7 orphanOn；
  - `/state`：行并集 + flags + `host.provisional`/`warnings`/`ownerKeys`；`inheritedOff/effectiveOff` 公式；
  - `/apply`：§3 stale/400/409 校验、`runtime` 统一字段（含 `restartReason ?? pending[0]?.reason`、`version/seq`）、事件 `effective-saved` → `provisional-changed`、reconcile 调用（`hmr.runExclusive`）；
  - `dropBundleEverywhere(name)`（service；`target.section:'hostPlugins'`）；`apply(ctx)` 尽早 `provide('scopeSwitch')`；
  - `listHostPlugins` 并集行源 + flags（selected/scopable/eligibility reasons）。
- 插件 `lib/client.js`：`!row.scopable → 不可用`（reasons tooltip）；候选行三态（继承=继承·关）；banner（pendingLoad/pendingRemoval/orphanOn/needsRestart/error）；保存 toast 按 `saved` vs `runtime` 分开；行源含 selected 缺失提示。
- `lib/config.js`：schema 不变；`dropBundleEverywhere` 走 `update`（锁内）。
- README/设计：允许名单文件格式（`scope-safe-bundles.json`）、bundle 作者声明 `dsh.scopeSafe:true`；边界（非模型副作用全局、unmapped 不可掩码、库存/配置编辑器残留）；升级/部署（新增 2 宿主补丁）。
- 部署：新增 2 宿主补丁文件 → `stage`（追加）→ `make-patches` → dry-run → 关 DSH → apply → 重启。

## 9. 验证计划（最小切片 A→B→C）

**A. app-boot helper 探针（先做；临时 home + 假 profile + 假 bundle）**：用例必含
1. alias 形态：`bundleKey=@probe/alias-pkg`，manifest name `dsh-alias-pkg`，patch `insert name: dsh-alias-pkg` → 映射 ownerKey `dsh-alias-pkg`；`scopeOwners('@probe/alias-pkg')` 返回 entryIds+ownerKeys；config 令牌用 bundleKey。
2. selected vs 非 selected：selected bundle 不重复追加；未 selected + 双重声明（作者 `dsh.scopeSafe:true` + 用户 allowlist）=eligible 被追加；只作者声明无用户 allowlist → 拒 `no-user-ack`；只 allowlist 无作者 → 拒 `no-author-decl`。
3. 坏形态逐一拒：override 既有 id（foreign-id）、同 bundle 正常 group+子项（通过）、子项跨 bundle id、相对/绝对/file URL/跨包 name、`disabled:false`、PROTECTED/自身、平台/兼容失败、owner-unmapped。
4. 无 config/坏 config（不追加不多加）；坏 bundle 跳过不影响好 bundle；`on` 的某 name 不再是候选 → 不追加。
**B. policy / service / HTTP 单测**：
- `resolveHostOff(baseOff)` 全分支；ownerKey 翻译（alias bundle off → filter owner dsh-alias-pkg；`@local/dsh-scope-switch` 形态回归：selected 时 off/on 翻译到 `dsh-scope-switch` owner）。
- `hostOffForSession`：selected 读失败 last-good / 从没成功 fail-closed（可归属 owner 全掩码 + unmappedEntries 警告）、config 坏→baseOff=loaded；desired/loaded/pendingLoad/pendingRemoval；unmapped 不入 owner 集合但 warning。
- `/state` 行并集（selected 缺失仍保留、stale 令牌行、installed/installation 行、reasons）；inheritedOff/effectiveOff 公式（ownerKey 数组）；`warnings` 去重。
- `/apply`：新增无效令牌 400；旧无效令牌（stale）提交 → droppedStale 不 400；`removing` → 409；selected 普通 bundle off/on 回归（原 33 测 + 探针全绿）；响应 runtime 三分支（成功 / `restartReason` / `pending[0].reason` / 抛错 / 无 hmr 的 `restartReason:'no-hmr'`）+ `version/seq` + 事件顺序 + 并发两次保存。
- `dropBundleEverywhere`：写盘 target.section=hostPlugins、失败返回不吞、删名后 owner off 不再含它。
**C. plugin-manager 补丁（mock/app 级）**：`scopeCandidates`（含 deny/行源/eligibility）；`listPlugins` 按 entryId 剔除 provisional（不按名字；alias 场景正确）；`removeBundle`：provisional 存活 + 有 hmr → drop→强制 reconcile（同 exclusive）→ deselect→通过 bundle-in-use；drop 保存失败 → 中止（不 deselect）；无 hmr → stop-profile/需重启语义；`removing` 期间 `/apply` 409；并发重写 on 的复查清理。
**D. 真实 Cordis+Loader 探针**（可选加强）：临时 home 的真实 Loader entries：selected+provisional 两包 → loader 含 provisional entry（entryId 来自 bundle patch）；移除 on 后重跑 helper → entry 不在；四个过滤服务对 provisional bundle 的 owner 在 baseOff 时被过滤（复用现有四探针模式）。
**E. E2E（部署后，真实机器）**：选一个已安装未启用 bundle 加 allowlist+作者声明（本地临时改该包 package.json 或选一个自带支持的）→ 面板行可操作（不再是不可用）→ 当前会话 `覆盖·开` → runtime reconciled → 工具只在本会话出现、其它会话无；设置→插件库存不显示为已启用；bundle 卡片仍「未启用」；删 `on` → 卸载；带 on 时 removeBundle 交互（自动 drop 后移除成功）；`@local/dsh-scope-switch` alias 自身 selected 时 off/on 正常（回归）。
**F. 回归**：现有四探针（8/5/16/13/8）+ 33 单测全绿；apply/restore dry-run EXIT=0；`rebase.mjs` dry 无误。

## 10. 待审/风险

1. 双重声明（作者 `dsh.scopeSafe:true` AND 用户 allowlist）是否合适？若不想改第三方 package.json，是否允许用户 allowlist 单独作为确认（=放弃作者声明）？v3 取 AND（gates.md 式安全优先）。
2. package 的 author 声明字段名 `dsh.scopeSafe`（与 `dsh.bundle` 同级）是否接受。
3. `loadedP` 由「loaded entry id ∩ bundle entryIds」+ 映射（`scopeOwners`）推导；host extra（非 bundle、直接 insert 的）entry 不属于任何 bundle → 不在 loadedProvisionals，不参与 baseOff；unmapped 明确不可掩码（沿用四过滤 service 现状）。
4. `removeBundle` 无 HMR 时保持 stop-profile/需重启：是否允许“先 drop config、提示重启后移除”而不是拒绝？v3 表述：不报告成功移除；按原 stop-profile 语义。
5. 配置编辑器/`pluginInventory.list` 残留：v1 接受（写明），后续可补。
6. 新增 2 个宿主补丁文件（app-boot / plugin-manager）→ 需再关 DSH 部署一次；升级走 rebase。
7. `host.inheritedOff`/`effectiveOff` 从「字符串令牌（现有 UI 用 row.id）」变为 **ownerKey**——会改变 `/state` 既有字段含义与现有客户端判定（`inheritedOff.has(row.id)`、`effectiveOff` 展示）。**必须同步改客户端/单测**：UI 的 row.id=bundleKey（selected 行）与 ownerKey（可能不同，alias 场景）；v3 规定客户端用 `host.effectiveOff` 只作状态展示，判定用 `host.rows[].selected/scopable` + `host.layer.{off,on}`（bundleKey 令牌）；`inheritedOff` 展示也按 `host.ownerKeys[row.id]` 翻译。这是一处**行为修正**（原实现 alias bundle 的 off/on 实际不匹配 owner → 不生效），需回归测试覆盖 `@local/dsh-scope-switch` 形态。
