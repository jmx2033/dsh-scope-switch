# 反向启用：全局未启用的 host bundle 按工作区/会话启用 — 设计 v1（待审）

> 用户需求（2026-12-18）：现在面板里「设置→插件」没启用的已安装 bundle 显示「不可用」，不能反向「全局关着、只在某工作区/会话用」。
> 要求：先出方案 → 送审 → 迭代到通过再给用户看。
> 沿用既有边界：本插件只按作用域屏蔽**模型可见四类**（工具 / 命令 / 系统提示与上下文注入 / 技能）；不卸载插件、不改历史。

## 1. 目标

1. 已安装、但**未在全局启用**（不在 `dsh.profile.bundles` 选择里）的 bundle：面板行可操作三态，`覆盖·开` = 该工作区/会话内它的**模型可见四类**生效；其它工作区/会话默认屏蔽（`继承·关`）。
2. **不改 Settings→插件 的全局启用状态**（profile `dsh.profile.bundles` 不变，设置页仍显示未启用）；面板关闭某 scope 或删掉 `on` 后应卸载该 bundle 的 entries。
3. 已全局启用的 bundle 行为不变（默认开；`off` 关 / `on` 撤销）。
4. 不重启即可热生效（DSH 带 `dsh-hmr` 时；无 hmr 退化为提示需重启）。

## 2. 核心取舍（必须明示）

**临时加载一个全局未启用的 bundle，它仍是一个 host 级单例插件**：
- 我们只屏蔽 **4 类模型可见效果**（四服务过滤，已有机制）；
- 它的**非模型效果**——HTTP 路由、MCP 连接/后台进程、会话事件监听、客户端 UI 槽位等——**全局生效、不按作用域**；
- 因此面板/README 必须标注：*「仅本范围对模型生效；它的连接/UI/事件等非模型效果仍全局存在」*；不能承诺「像没启用一样」。

被拒绝的备选：
- **改 `pluginManager.setBundleEnabled(name,true)`**：会写 profile `dsh.profile.bundles`（全局选择被改、设置页显示已启用、其它 scope 真实生效、需记得关回去）→ 不做。
- **按会话独立装载/实例化 bundle（agent scope 内挂载插件树）**：Cordis 服务多为 root 单例、bundle 假定 root 服务/HTTP/UI，工作量巨大且不可靠 → 不做。

## 3. 机制

### 3.1 词定义
- **候选（scopable）**：bundle 已安装（可解析目录）、**不在** `dsh.profile.bundles` 选择、有 `dsh.bundle` 补丁、非管理保护（`management-required`）、兼容/平台检查通过。
- **provisional 集 P**：所有 scope 的 `hostPlugins.<kind>.<id>.on` 里、属于「候选」的 bundle 名（去重）。
  - 是**派生量**（由插件每次从 `config.json` 的 `on` + `dsh.profile.bundles` 算，不落新字段）。

### 3.2 屏蔽（off）语义扩展（`resolveHostOff`）
- 现在：`off = workspace.off ∪ session.off − workspace.on − session.on`。
- 改：`baseOff = P`（provisional 默认关）；`off = (P ∪ workspace.off ∪ session.off) − workspace.on − session.on`；`on` 现在对 P 里成员也生效（**首次让 `on` 真正“启用”**）。
- 已全局启用的 bundle 不在 P → 默认开（与现在完全一致）。
- 服务 `scopeSwitch.hostOffForSession(sessionId)` 计算 P 时**同步**读：`ctx.get('profileContext')` 的 dir（`package.json` 的 `dsh.profile.bundles` 同步读）+ `config.json`；不引入异步缓存失效问题。
- 四个过滤服务不改（它们只拿 `hostOffForSession` → 后续 step 生效；边界同现有：不追溯已 accepted）。

### 3.3 预加载（host patch：`dsh-app-boot` 的 `readProfilePatches`）
- 已证：启动（`dsh/lib/profile-boot-*.js`）与 HMR（`dsh-hmr.reconcileProfile`）都调用 `readProfilePatches("dsh", profile)`；`pluginManager.listPlugins/listBundles` 也用它。
- **Patch 新文件 `dsh-app-boot/lib/index.js`**：在 `readProfilePatches` 里 `readBundlePatches(...)` 之后追加 `provisionalBundlePatches(binName, context)`：
  - 从 `context.home/plugin-scope/config.json` 读所有 `hostPlugins.{workspaces,sessions}.*.on` 的字符串集合 `onNames`；
  - `selected = readProfileManifest(binName, context.dir).dsh?.profile?.bundles ?? []`；
  - 对 `name ∈ onNames \ selected`：`resolveBundleDir` → manifest 有 `dsh.bundle` → `bundlePatchPaths` + `loadOverlayPatches` 得 patches（单包失败 catch 后跳过并 stderr 告警，不拖垮其它/不炸 boot）；平台/兼容检查同 pluginManager 规则失败则跳过。
  - 只追加 patch 层（不改 profile 文件，不改 bundle 选择、items）。
- 启动：boot 自动包含 P 的 entries。
- 运行时（保存 `on` 变化后由插件触发）：`const hmr = ctx.get('hmr'); await hmr.runExclusive(() => hmr.reconcileProfile([]))`（`runExclusive`/`reconcileProfile` 已确认公开）；recompose 会按新 `readProfilePatches` 增/删 provisional entries。
  - 无 `hmr`：`POST /apply` 返回 `{ needsRestart: true }`；UI toast「已保存，需重启 DSH 生效」。
  - reconcile 抛错/返回 `restartReason`：返回 `{ reconciled:false, error, warnings }`；**配置不回滚**（留待下次保存/重启，状态在 `/state` 可见 `provisionalPending`）。
  - 仅当 P 变化时才 reconcile（避免每次保存重载）。
- 注意：`reconcileProfile` 会做 module 比较与 stale 处理（与插件页启停同一套）；调用期间 `hmr` 串行锁避免与插件页操作并发。

### 3.4 卸载
- 当 P 里某 name 不再出现在任何 scope 的 `on`：reconcile 后 `readProfilePatches` 不再含它 → recompose 移除其 entries（与 hmr 重组同一语义）；插件服务 P 同步去掉 → 无 baseOff。
- 若用户同时在 Settings→Plugins 启用该 bundle（selected 含它）→ P 不含它、baseOff 去掉；成为普通已启用 bundle（scope `on/off` 照旧）。

### 3.5 UI / API
- `/state` `host.rows[]` 增加：`selected`（全局启用）、`provisional`（在 P 已加载/待加载）、`scopable`（候选）；`host.provisional: [names]`、`host.provisionalPending: [names]`（`on` 有但未加载/失败）。
  - 行显示规则：`scopable && !selected` → 可操作三态；**继承 = 继承·关**（baseOff）；`覆盖·开`=启用、`覆盖·关`=显式关（与继承同效但写 off）。tooltip 说明非模型效果全局生效。
  - 不可操作（非候选/不兼容/无法解析）仍显示「不可用」+ 原因 tooltip。
- `/apply`（section `hostPlugins`）：成功后计算 P 差量：有变 → 触发 reconcile；响应加 `{ provisional: { changed, names, reconciled, warnings?, needsRestart?, error? } }`。
- host 保存事件仍 `host-plugins/effective-saved`；reconcile 后再发 `host-plugins/provisional-changed`（可选，仅观测）。
- 客户端：三态逻辑不变；`scopable` 行用 host 的 `off/on`（layer）与 `inheritedOff`（baseOff 已体现为 inheritedOff 含 P）渲染即可——**前提**：`/state` 的 `host.inheritedOff` 对 session 面板要把 P 算进继承关（即 `inheritedOff = P ∪ workspaceOff − workspaceOn`；workspace 面板 `inheritedOff = P`）。这样 UI 仅需把「不可用」判定从 `row.enabled===false` 改成 `!row.scopable`。
- 保存 `on` 里含不可加载 name：校验拒绝/忽略并告知（服务端仅接受 `scopable` 或 selected 的 name，否则 400/警告；避免往配置塞垃圾）。

## 4. 改动清单（预计）
- `host-patch/stage.mjs`：FILES 加 `dsh-app-boot/lib/index.js`（下一个部署周期；届时 re-run stage 只会新增这一条（不改旧 original），manifest 10 条，然后 `make-patches`）。
- `host-patch/make-patches.mjs`：新增 Patch 11：`dsh-app-boot` `readProfilePatches` 追加 provisional bundle patches（helper 读取 config + profile manifest；`resolveBundleDir/bundlePatchPaths/loadOverlayPatches` 同模块可用）。
- 插件 `lib/policy.js`：`resolveHostOff({ baseOff = [], workspace, session })`；`hostInheritedOff` 派生。
- 插件 `lib/index.js`：
  - `readSelected()`（profileContext.dir 同步读 package.json）、`provisionalSet()`（on∩not-selected∩候选）；
  - `hostOffForSession` 传 `baseOff: P`；`/state` host 行加 `selected/provisional/scopable`、`host.provisional/provisionalPending`；`inheritedOff` 公式改（含 P）；
  - `listHostPlugins` 返回 selected/provisional/scopable（候选判定：`listBundles` 行 + `pluginManager.bundleRows?`/读 manifest；失败则 scopable=false）；
  - `POST /apply` host 节：写入前校验 name 合法（selected/scopable）；写后 P 差量 → `hmr.runExclusive(reconcileProfile)`；响应 `provisional` 字段；无 hmr → needsRestart。
- 插件 `lib/client.js`：`不可用` 判定改 `!row.scopable`；tooltip 文案（全局未启用 → 覆盖开后本范围模型可见四类生效，非模型效果仍全局）；保存后按响应 toast（含「已加载/需重启/失败」）。
- `lib/config.js`：schema 不改（on 仍是 string[]）；`hostPlugins` 校验不变。
- README/设计 §：更新「已知边界」与反向启用说明。
- 部署：新增 app-boot patch → 需一次关 DSH + `apply.mjs --apply` + 重启（部署后按惯例给用户确认）。

## 5. 验证计划（隔离探针 + 单测 + E2E）
1. **policy 单测**：`resolveHostOff({baseOff:['@x/b'], workspace:{on:['@x/b']}})` → 工作区开→ session 继承开；`workspace.off` 压 baseOff；session `on` 撤销 baseOff/workspace off；selected 不在 baseOff。
2. **service/HTTP 单测**：mock profileContext/pluginManager/hmr：
   - `/state` 行 `scopable/selected/provisional` 与 `host.inheritedOff` 含 P（session≈继承·关）；
   - `POST /apply` on P → 调 `hmr.runExclusive` 且 `reconcileProfile` 被调用、响应 `provisional.changed=true`；只改 off → 不调用 reconcile；无 hmr → `needsRestart:true`；
   - 非法 name（非 selected 非 scopable）→ 400；reconcile 抛错 → 响应 error 且配置保留。
3. **host-patch 探针（app-boot）**：临时 `DSH_HOME` + 假 profile（`package.json` 无 `bundles` 含该名）+ 假 `node_modules/@probe/pkga`（`dsh.bundle` patch）+ `plugin-scope/config.json` 有 `sessions.s1.on=['@probe/pkga']`：
   - 调 patched `readProfilePatches` → patches 含 pkga bundle 的 entries；把 pkga 加进 `dsh.profile.bundles` → 不再追加（不重复）；无 config → 不追加；坏 bundle 跳过不影响其它。
4. **真实 Cordis+Loader 探针（可选加强）**：在临时 home 装 2 个假 bundle（一个 selected 一个 provisional），验证 loader.entries 含 prov 但 baseOff 时 4 服务过滤（复用现有四探针模式）；至少保证 `readProfilePatches` 输出正确 + 现有四探针不回归。
5. **E2E（真实机器，部署后）**：对当前会话 `on` 一个全局停用的 bundle（如 `@local/ayu-dialog-binding` 或 `dsh-godot-mcp`）→ 保存 → 等 hmr 几秒 → `ayu_capability` 看其工具出现（仅本会话）；其它会话不出现；删除 `on` 保存 → 工具消失、loader entries 移除；Settings→插件仍显示未启用。
6. **兼容回归**：原 33 单测、现有四探针（tools 16 / prompt 13 / skill 8 / commands 5）、apply/restore dry-run 全绿；不改现有 `resolveHostOff` 对 selected bundle 的语义。

## 6. 风险 / 待确认
1. **非模型效果全局**（第 2 节）——需用户/复审接受这个代价；UI 与 README 必须写清（否则用户会以为没启用）。
2. `readProfilePatches` 是 app-boot 内部函数：DSH 升级后锚点可能变（rebase 已能报错定位）；新增第 10 个 host patch 文件，需再部署/重启一次。
3. HMR `reconcileProfile` 会做模块比较与可能停机（与插件页启停同路径）；保存 `on` 首次加载/删 `on` 卸载可能有短暂重载；无 hmr → 需重启。
4. bundle 自检/兼容失败：provisional 追加时跳过 + stderr；面板标 `scopable=false`/不可用 & 原因。
5. `PROTECTED_PLUGINS`/`management-required` bundle：不作为候选。
6. provisional bundle 的 entries 若 `options.name` 非 package 名（unmapped）→ owner 无法归属：面板应标不可用或保存时拒绝；不猜。
7. 多个 scope 同时 `on` 同一 bundle：只加载一份（P 去重），过滤按各 scope 的 on/off 独立计算。
8. 卸载 provisional 时 bundle 的全局副作用清理程度取决于 bundle 自身 dispose 语义（Cordis effect disposer）；不保证外部连接清理到位（同插件页停用）。
9. 待实现前核对：`bundlePatchPaths/loadOverlayPatches/resolveBundleDir/readProfileManifest` 在 app-boot 内的可见性与锚点；`listBundles` 行里判别「有 dsh.bundle / 兼容」的字段（或改用 `pluginManager.bundleRows(name)` / 读包 manifest）；`profileContext` 在插件 `ctx.get` 是否可得（plugin-manager 用 `profileContext` 注入）。
10. 性能：`provisionalSet()` 每次 `hostOffForSession` 同步读一次 `package.json`+`config.json`？→ 用 `store.readState()` + 读一次 profile manifest 缓存（按 dir + mtime 失效）；`/state` 可异步刷新缓存。
