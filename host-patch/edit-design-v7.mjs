// 生成设计 v7：按 910a21d6/f9b8415e 余项做定点更新
import fs from 'node:fs'
const f = 'D:/dsh-plugins/dsh-scope-switch/docs/反向启用-全局禁用bundle按作用域启用-设计.md'
let lines = fs.readFileSync(f, 'utf8').split('\n')
const idxOf = (pred, from = 0) => { for (let i = from; i < lines.length; i++) if (pred(lines[i])) return i; return -1 }
const setLine = (pred, text) => { const i = idxOf(pred); if (i < 0) { console.log('MISS line', String(pred)); process.exitCode = 1; return } lines[i] = text; console.log('OK', i + 1, String(pred).slice(0, 30)) }
const blockReplace = (startPred, endPred, newLines) => { const s = idxOf(startPred); if (s < 0) { console.log('MISS block', String(startPred)); process.exitCode = 1; return } let e = s + 1; while (e < lines.length && !endPred(lines[e])) e++; lines.splice(s, e - s, ...newLines); console.log('OK block', s + 1, '->', e) }

setLine((l) => l.startsWith('# 反向启用：全局未启用的 host bundle'), '# 反向启用：全局未启用的 host bundle 按工作区/会话启用 — 设计 v7（按复审 f9b8415e 修订；待审；**尚未实施**）')
setLine((l) => l.startsWith('> 状态：仅设计。'), '> 状态：仅设计。现有实现未变（Patch 1–10 / manifest 9 文件）。')
setLine((l) => l.startsWith('> v6 只修 910a21d6'), '> v7 修 f9b8415e 的 5 处余项：① **静态同源 deny**（app-boot `scopeDenyContext()` = self + 从 `@deepseek-ai/dsh-official-bundles` import 的 `PROTECTED_PLUGINS` ∪ manager/self 包名 + raw 行 `id/fullId` 以 `include:` 前缀一律拒；不抽 manager 原文、不依赖运行时 ownerEntryId；boot 与 manager 完全同一静态规则）；② **客户端事件传输 = SSE** `GET /plugins/dsh-scope-switch/events` + 三流游标 + **快照 seq 防回退**（迟到 `/state` seq < 已见游标 → 丢弃并重拉）；③ 6 格 **unknown 时忽略整层 scope（off 与 on 都不应用）**；④ onTokens **先做完整 `validScopeConfigShape`（isValidConfig 等价）**，坏 → `config-unavailable`（不部分过滤）；⑤ `lastRuntime` **每次 host 保存覆盖**（无变化→ `{changed:false,reconciled:false,needsRestart:false}` 清旧 needsRestart/error）。另：`stage.mjs` FILES += app-boot、plugin-manager（manifest 11）；`make-patches` 新增 `mustUnique`（锚点 0/多 → 抛错）+ official-bundles 依赖/导出断言；Patch 12 manager 调 app-boot 同 helper。')

blockReplace((l) => l.startsWith('- **deny（v6 同源'), (l) => l.startsWith('- **启动/运行时 on-set 来源'), [
  '- **deny（v7 静态同源；app-boot 内建 `scopeDenyContext()`，无参数、boot/manager 完全一致）**：`{ selfKeys: [\'dsh-scope-switch\',\'@local/dsh-scope-switch\'], protectedNames: PROTECTED_PLUGINS ∪ {\'@deepseek-ai/dsh-scope-switch\'}, forbidIdPrefix: \'include:\' }`；`PROTECTED_PLUGINS` 由 Patch 11 在 app-boot 里 **从 `@deepseek-ai/dsh-official-bundles` import**（app-boot `package.json` 已声明该依赖；make-patches 前置断言它存在、official-bundles 文件导出 `PROTECTED_PLUGINS`、锚点唯一）。判定（按 raw rows）：bundleKey 或 packageName ∈ selfKeys/protectedNames；或任一 raw 行解析后 `name` 的 barePackageName ∈ protectedNames/selfKeys；或任一 raw 行 `id`/fullId 以 `include:` 开头（静态覆盖 manager `protectsManager` 的 `include:${row.id}===ownerEntryId` 情形）→ 拒（`protected/manager/self`）。**不抽 manager 原文常量、不依赖运行时 ownerEntryId**；`assertBundlePlatform`、`evaluatePluginCompatibility`（未豁免）照旧。',
])

blockReplace((l) => l.startsWith('- **启动/运行时 on-set 来源（统一）**'), (l) => l.startsWith('- **resolver（ownerKey 集合运算'), [
  '- **启动/运行时 on-set 来源（统一；v7 完整校验后再提取）**：',
  '  1. **`validScopeConfigShape(cfg)`（与 `lib/config.js isValidConfig` 同判据）**：`isPlain(cfg)`；`version` 整数 ≥1；`workspaces`、`sessions` 为 plain object 且每值 plain 且 `off`/`on` 均 string[]（validRows）；`hostPlugins` 缺省或 plain object 且其 `workspaces`/`sessions` 同 validRows（validHost）。任何一项失败（含不可读/JSON 坏/缺失/字段类型错）→ **`onTokens=[]` + `config-unavailable`**（**不部分过滤坏 `on`**；boot 不追加 provisional；运行时 desired=∅、scope 层=∅）。',
  '  2. 通过后（缺 `hostPlugins` 视作空，旧配置兼容无警告）：',
  '     ```',
  '     const onOf = (layer) => layer.on',
  '     const onTokens = [...new Set([',
  '       ...Object.values(cfg.hostPlugins?.workspaces ?? {}).flatMap(onOf),',
  '       ...Object.values(cfg.hostPlugins?.sessions ?? {}).flatMap(onOf),',
  '     ])].sort()',
  '     ```',
])

setLine((l) => l.startsWith('- **统一公式（6 格矩阵'), '- **统一公式（6 格矩阵；v7 修正）**：`allOwnedOwners = ownerKeys(所有 loader entries 可归属包)`；`baseOff = selectedUnknown ? allOwnedOwners : (loadedOwners ∪ desiredOwners)`；`configUnavailable → desiredOwners=∅、scope 层（T(ws/sess off/on)）=∅`；**`selectedUnknown=true` 时忽略整个 scope 层（off 与 on 都不应用；矩阵 scope 层一律 ∅）**。')

setLine((l) => l.startsWith('  - `/state`：`host.rows[]`'), '  - `/state`：顶层 `version` + **`seq`**（store 最近提交序号＝快照序号，§5）；`host.rows[]`（并集行源；`{id,label,selected,installed,scopable,provisionalEligible,provisionalLoaded,eligibleReasons[],stale?}`；`scopable = selected || provisionalEligible`）；`host.ownerKeys`；`host.provisional = {desired,loaded,pendingLoad,pendingRemoval,unmappedEntries,version,seq,lastRuntime}`；**`lastRuntime` 规则（v7 选定：每次 host 保存覆盖，不保留上次）**：无变化 host 保存 = `{version,seq,changed:false,reconciled:false,needsRestart:false}`（清旧 needsRestart/restartReason/error/warnings）；发生 reconcile（含失败/needsRestart）写该次完整 runtime；rollback host 变同规则；重启/首启 `null`；`host.inheritedOff`（ownerKey 数组，按上式）；`effectiveOff`（完整公式）；`warnings` 去重。')

setLine((l) => l.startsWith('  - `scopeBundleCandidate(binName, context, bundleKey)`（**v6'), '  - `scopeBundleCandidate(binName, context, bundleKey)`（v7：**无 deny 参数**；内部静态 `scopeDenyContext()`） = §1 映射 + §2 全套（raw 校验→ledger→包身份→静态 deny）；`scopeProvisionalPatches(binName, context)` 在 `readProfilePatches` 内用 **onTokens（§3，完整形状校验后）** 逐 bundleKey 调候选；**selected 不可读 → 不追加任何 provisional + warn `selected-unknown`**。')
setLine((l) => l.startsWith('  - plugin-manager 只做行枚举'), '  - plugin-manager 只做行枚举（`applicableBundles()`）并调 app-boot 同一 `scopeBundleCandidate(binName, context, bundleKey)`（**无私有 deny；静态 deny 规则 boot 与 UI 完全一致**）；行源里的 `bundleKey` = `listBundles().name`/selected keys。')

// §5：seq bullet 补 /state 顶层 seq；客户端块后插入 SSE 传输+防回退
setLine((l) => l.startsWith('- **`seq` 域（v6 明确）**'), '- **`seq` 域（v6 明确；v7 补 /state 快照字段）**：`seq` = 插件全局写序号，分配点在 **config store 共同提交区 `#commitLocked` 内**（`save`/`update`/`rollback` 都经过它；锁内 `seq = ++this.#seq`，与 `version` 同序；不持久化，重启归 0）；`#commitLocked` 返回/带出 `seq`，`#emitSaved` 一律写入 `{version, seq}`；**所有 `effective-saved` 事件都带 `{version, seq}`**（rows/host 同规则）；**`/state` 顶层 `seq` = 当前快照序号（store 最近提交 seq，供 §5 客户端防回退）**。')
{
  const i = idxOf((l) => l.startsWith('- 客户端 UI：in-flight 禁用保存'))
  if (i < 0) { console.log('MISS client UI anchor'); process.exitCode = 1 } else {
    lines.splice(i, 0,
      '- **事件传输与并发 `/state` 防回退（v7 新增）**：',
      '  - 插件 webServer 新路由 `GET /plugins/dsh-scope-switch/events`（`text/event-stream`，`cache-control: no-cache`，同源 GET；连接即发 `hello {version,seq,provSeq}`；15s `: ping` 心跳；`req.close` 清理；`close()` 时清客户端）；把插件 `emit` 的 `host-plugins/effective-saved`、`provisional-changed`（及可选 `agent-preset/effective-saved`，仅面板打开时）序列化为 `data: {type, version, seq, target?:{section}, runtime?, provisional?}` 推出。',
      '  - 客户端：面板打开时 `EventSource(events)`；失败/断开 → 退化为每 3s 轮询 `/state`（面板关闭即停）；保存后一律 `GET /state`。',
      '  - **快照防回退规则**：所有输入带 seq（`/state` 顶层 `seq` + `host.provisional.seq`；SSE 同）。SSE 事件按三游标（§上）比较合并；`/state` 响应到达时若 `resp.seq < max(lastHostSaveSeq, lastProvSeq, lastRowsSeq)` → **过期快照整体丢弃并立即重拉一次**；否则应用并以 `resp` 更新游标（`/state.seq`→全局、`/state.host.provisional.seq`→prov、`/state.version`→配置）；同一 seq 的重复/迟到者幂等（不覆盖同 seq 已合并字段）。',
      '  - `/state.host.provisional.lastRuntime` 是保存后/刷新后 runtime 的展示来源（覆盖规则 §3）；`does not rely on` 事件必达（断线后重拉即一致）。',
    )
    console.log('OK inserted SSE block before', i + 1)
  }
}

setLine((l) => l.startsWith('2. `scopeCandidates()`/`scopeOwners(bundleKey)`'), '2. `scopeCandidates()`/`scopeOwners(bundleKey)`/`invalidateScopeCache()`/`scopeRemoving(name)`：行源 `applicableBundles()`；候选逐行调 app-boot `scopeBundleCandidate(binName, context, bundleKey)`（**同一静态 deny，无私有 deny**）；映射缓存 §1。')

setLine((l) => l.startsWith('同 v4：`stage.mjs` FILES'), '同 v4 结构，v7 明确：`stage.mjs` FILES += `dsh-app-boot/lib/index.js`、`dsh-plugin-manager/lib/index.js`（manifest 9→11；两文件均从未 patch）。`make-patches.mjs`：新增 `mustUnique(s, old, new, label)` —— 新锚点出现次数必须 **恰为 1**（0=missing / >1=duplicate → 抛错失败）；Patch 11 前置断言：app-boot `package.json.dependencies["@deepseek-ai/dsh-official-bundles"]` 存在、安装目录 `dsh-official-bundles/lib/index.js` 含 `PROTECTED_PLUGINS` 定义且被导出（缺失/格式漂移 → make-patches 失败、不生成）；Patch 11（app-boot：import `{PROTECTED_PLUGINS}`、`scopeDenyContext`、`validScopeConfigShape`、raw loader、ledger、`scopeProvisionalPatches`、`readProfilePatches` 追加）、Patch 12（plugin-manager：`scopeOwners/scopeCandidates/invalidateScopeCache/scopeRemoving/withHostOpLock` 调用、`listPlugins` fullEntryId 过滤、`removeBundle` 改写）。插件 `lib/index.js`：`events` SSE 路由、`withHostOpLock`、`/state.seq`、`lastRuntime` 覆盖、`rollback` 包装；`lib/config.js`：`#commitLocked` 分配 seq 入 `#emitSaved`、`save/update/rollback` 返回 seq；`lib/client.js`：EventSource/轮询回退、三游标、快照 seq 防回退。')

setLine((l) => l.startsWith('  - **deny 同源**：Patch 11'), '  - **静态 deny 同源**：make-patches 断言 official-bundles 依赖/`PROTECTED_PLUGINS` 导出、锚点唯一（缺/多/漂移 fail）；boot `scopeProvisionalPatches` 与 manager `scopeCandidates` 对（含 PROTECTED 名、manager 包名、`include:` id、self）bundle 判定完全一致（同一 helper）；两类拒绝用例（protected name 与 manager/`include:`）均测。')
setLine((l) => l.startsWith('  - selected 读失败时 app-boot 不追加'), '  - selected 读失败时 app-boot 不追加 + `selected-unknown`；onTokens：完整 `validScopeConfigShape`（顶层 version/workspaces/sessions/hostPlugins 两层且每层 off/on string[]）任一坏 → `onTokens=[]`+`config-unavailable`（不部分过滤）；良好形状 ws/session on 去重；`hostPlugins.workspaces=[]` 等坏结构同拒。')

setLine((l) => l.startsWith('- **B. policy/service/HTTP**'), '- **B. policy/service/HTTP**：ownerKey 翻译公式（alias selected + provisional；`translate(token)=scopeOwners(token).ownerKeys`；`offKeys=(baseOff∪T(ws.off)∪T(sess.off))−T(ws.on)−T(sess.on)`）与 `inheritedOff/effectiveOff`；**6 格矩阵逐格断言**（selected normal/last-good/unknown × config ok/bad；**unknown 时 scope off 与 on 均忽略 → scope 层 ∅**）；precedence/会话覆盖；pendingLoad/pendingRemoval；行并集与 scopable/reasons；`/apply`：校验 400（无 seq/无事件）/旧 invalid→droppedStale/removing 409；`withHostOpLock` 串行 host 保存（并发两次：version/seq/事件顺序与同 seq 配对）；runtime 分支（成功/pending[0].reason/restartReason/throw/no-hmr）；**`seq` 在 `#commitLocked` 分配**（save/update/rollback 同点、同 version 单调）与 **rollback 整段（提交+事件+reconcile）在 `withHostOpLock` 内**；**无变化 host 保存覆盖 `lastRuntime`（changed:false, reconciled:false, needsRestart:false，清旧 needsRestart/error）**；**SSE 端点**（路由/事件输出/hello/心跳/close 清理）与 **客户端合并单测（VM）**：三游标同 seq 两事件不互吞、同 seq 幂等；**迟到 `/state`（seq < max 游标）丢弃并重拉**；事件先到/响应后到不回退；EventSource 失败退化轮询；`dropBundleEverywhere`（target.section=hostPlugins、失败不吞、seq）；selected alias off/on 回归生效；旧 33 单测全绿。')

{
  const s = idxOf((l) => l.startsWith('## 10. 待审'))
  if (s < 0) { console.log('MISS §10'); process.exitCode = 1 } else {
    lines.splice(s, lines.length - s,
      '## 10. 待审（v7）',
      '',
      '1. 5 处修订（静态同源 deny / SSE 传输+快照防回退 / unknown 忽略整层 scope / onTokens 完整 shape 校验 / lastRuntime 覆盖）是否闭合 910a21d6→f9b8415e 的余项。',
      '2. 静态 deny 规则（PROTECTED_PLUGINS import + include: 前缀 + self/manager/自身包名；无运行时 ownerEntryId）是否接受。',
      '3. stage 加 2 文件、make-patches 的 mustUnique/前置断言（official-bundles 依赖与导出、锚点唯一、漂移失败）是否满足可核对声明锚点。',
      '4. SSE 路由（同 webServer handler 原 Node req/res；同源 GET；轮询回退；快照 seq 防回退规则）是否可行。',
      '5. 结论：通过（可实施 A→B→C1→C2→E→F）/ 仍需改（必改点）。',
      '',
    )
    console.log('OK §10 replaced from', s + 1)
  }
}
fs.writeFileSync(f, lines.join('\n'))
console.log('written', lines.length, 'lines')

