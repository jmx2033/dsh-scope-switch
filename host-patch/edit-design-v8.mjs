// 生成设计 v8：按 4de8ed48 的 3 必改 + 2 实施缺口修 v7
import fs from 'node:fs'
const f = 'D:/dsh-plugins/dsh-scope-switch/docs/反向启用-全局禁用bundle按作用域启用-设计.md'
let lines = fs.readFileSync(f, 'utf8').split('\n')
const idx = (pred) => lines.findIndex(pred)
const setLine = (pred, text) => { const i = idx(pred); if (i < 0) { console.log('MISS', String(pred).slice(0, 40)); process.exitCode = 1; return } lines[i] = text; console.log('OK line', i + 1) }
const setBlock = (startPred, endPred, newLines) => { const s = idx(startPred); if (s < 0) { console.log('MISS block', String(startPred).slice(0, 40)); process.exitCode = 1; return } let e = s + 1; while (e < lines.length && !endPred(lines[e])) e++; lines.splice(s, e - s, ...newLines); console.log('OK block', s + 1, '->', e) }
const replaceInLine = (pred, a, b) => { const i = idx(pred); if (i < 0) { console.log('MISS line-replace', String(pred).slice(0, 40)); process.exitCode = 1; return } if (!lines[i].includes(a)) { console.log('MISS substr', a.slice(0, 30)); process.exitCode = 1; return } lines[i] = lines[i].replace(a, b); console.log('OK replace', i + 1) }

setLine((l) => l.startsWith('# 反向启用：全局未启用的 host bundle'), '# 反向启用：全局未启用的 host bundle 按工作区/会话启用 — 设计 v8（按复审 4de8ed48 修订；待审；**尚未实施**）')
setLine((l) => l.startsWith('> 状态：仅设计。'), '> 状态：仅设计。现有实现未变（Patch 1–10 / manifest 9 文件；stage/rebase FILES 仍 9 项，实施第一步同步）。')
setLine((l) => l.startsWith('> v7 修 f9b8415e'), [
  '> v8 修 4de8ed48 的 3 必改 + 2 实施缺口：① **deny 去掉 `include:` 前缀禁令**（根 include id 就是 `include`，所有正常 bundle 行 runtime fullId 都是 `include:<row.id>`）；deny 只按 **bundleKey/packageName 与 raw 行 name 的 barePackageName ∈ self/protectedNames**（manager 包名 ∈ PROTECTED_PLUGINS；`protectsManager` 的 `include:${row.id}` 情形等价覆盖）；测试：普通 `include:<row.id>` 候选通过、manager/受保护名候选拒。② **runtime `epoch`**：seq 不持久化（重启归 0）→ 插件进程随机 UUID epoch；`/state.epoch`、SSE hello/事件带 epoch；客户端见新 epoch **原子重置三游标**并接受新快照；hello 同 epoch 且 seq/provSeq 更大 → 触发一次 `/state` 对齐。③ **lastRuntime 与事件原子**：host 保存 `deferEmit`——store.update 提交拿 `{version,seq}`（不发事件）→ reconcile / 无变化覆盖 lastRuntime → **再发 `effective-saved(host)` →（changed 时）`provisional-changed`**；插件维护 `pendingHostSave` promise；`GET /state` 先 `await pendingHostSave`（不阻塞 remove 的 pnpm 阶段）。④ **SSE 同源围栏**：handler 调宿主 webServer 的 trusted-origin fence（`connection.requestRejection` 或等价；不可用则 Origin/Host 同源 + `Accept: text/event-stream`，失败 403）；`req.close`+`res.close` 双清理。⑤ **stage 与 rebase 的 FILES 同步**（都 +app-boot、+plugin-manager → 11）；实施顺序：先 FILES/stage/manifest（只追加）→ 再 make-patches Patch 11/12。另：hello 语义与面板 close 统一 abort/清理。',
].join('\n'))

setLine((l) => l.startsWith('- **deny（v7 静态同源'), '- **deny（v8 修正；app-boot 内建 `scopeDenyContext()`，无参数，boot/manager 完全一致）**：`{ selfKeys: [\'dsh-scope-switch\',\'@local/dsh-scope-switch\'], protectedNames: PROTECTED_PLUGINS ∪ {\'@deepseek-ai/dsh-scope-switch\'} }`（`PROTECTED_PLUGINS` 由 Patch 11 从 `@deepseek-ai/dsh-official-bundles` import；make-patches 前置断言依赖/导出/锚点唯一）。判定：bundleKey 或 packageName ∈ selfKeys/protectedNames，或任一 raw 行解析后 name 的 barePackageName ∈ protectedNames/selfKeys → 拒（`protected/manager/self`）。**不按 id/fullId 的 `include:` 前缀拒绝**（根 include id 是 `include`，正常 bundle 行 runtime fullId 亦为 `include:<row.id>`）；manager `protectsManager` 的 `include:${row.id}` 情形由「manager 行 name 的包 ∈ PROTECTED_PLUGINS（含 @deepseek-ai/dsh-plugin-manager）」等价覆盖，且候选行 name 已被要求 === 候选 packageName（跨包行被 §2 包身份拒）。**不抽 manager 原文、不依赖运行时 ownerEntryId**。`assertBundlePlatform`、`evaluatePluginCompatibility`（未豁免）照旧。')

replaceInLine((l) => l.startsWith('  - `/state`：顶层 `version` + **`seq`**'), '（store 最近提交序号＝快照序号，§5）；', '（store 最近提交序号＝快照序号，§5）+ **`epoch`**（插件进程随机 UUID；见 §5 epoch 规则）；')

setLine((l) => l.startsWith('- **`seq` 域（v6 明确；v7 补 /state 快照字段）**'), '- **`seq` / `epoch` 域（v8）**：`seq` = 插件全局写序号，分配点在 **config store 共同提交区 `#commitLocked` 内**（`save`/`update`/`rollback`；锁内 `seq = ++this.#seq`，与 `version` 同序；**不持久化，重启归 0**）；`#commitLocked` 带出 `seq`；`#emitSaved` 写入 `{version, seq}`；**所有 `effective-saved` 带 `{version,seq}`**；**`/state` 顶层 `seq` = 当前快照序号**。**`epoch`** = 插件进程级随机 UUID（apply 时生成、不落盘、重启即新）；`/state.epoch`、SSE `hello`/每条事件、`provisional-changed` 均带；**seq 游标只在同 epoch 内可比**（跨 epoch → 重置，见 §5 客户端）。')

setBlock((l) => l.startsWith('- **host `/apply` 流程（`withHostOpLock` 内）：'), (l) => l.startsWith('- **客户端合并/去旧规则'), [
  '- **host `/apply` 流程（`withHostOpLock` 内；v8 deferEmit + pendingHostSave 原子序）**：',
  '  1. `pendingHostSave` = 本次 host 保存/reconcile 的 promise（开始设、结束清）；`store.update(mutator, { deferEmit: true })`（§3 校验）：失败→400/409（无 seq、无事件、无 pending）；成功（**宿主 effective-saved 暂不发**）→ `{version, seq, droppedStale?}`。',
  '  2. 比较 desiredP vs loadedProvisionals：',
  '     - 相同 → `lastRuntime = runtime = {version,seq,changed:false,reconciled:false,needsRestart:false}`（**清旧 needsRestart/restartReason/error/warnings**）；',
  '     - 不同 → no hmr：`lastRuntime = runtime = {version,seq,changed:true,reconciled:false,needsRestart:true,restartReason:\'no-hmr\'}`；有 hmr：`await hmr.runExclusive(() => hmr.reconcileProfile([]))`，`rr = r?.restartReason ?? r?.pending?.[0]?.reason`：`rr===undefined` → reconciled:true；`rr!==undefined` → needsRestart:true+restartReason:rr；throw → error（**baseOff 仍含 loaded∪desired**）；写 `lastRuntime = runtime`。',
  '  3. **现在才发事件**（锁内、lastRuntime 已定）：`effective-saved {version,seq,epoch,target:{kind,id,section:\'hostPlugins\'}}`；若 changed → `provisional-changed {version,seq,epoch,runtime,provisional:{desired,loaded,pendingLoad,pendingRemoval}}`（失败/needsRestart 也发，带 error/restartReason）；无变化 → 不发 provisional-changed。',
  '  4. 响应 `{saved:true, version, seq, epoch, droppedStale?, runtime?, provisional?}`；随后清 `pendingHostSave`。',
  '  - **`GET /state`**：若 `pendingHostSave` 存在 → 先 `await pendingHostSave.catch(()=>{})` 再构建快照（host 保存进行中不返回「新 seq + 旧 lastRuntime」的半态；无变化覆盖也在 await 之后可见）；remove 的 pnpm 阶段不设 pendingHostSave（不阻塞 /state）。rows 保存不设 pendingHostSave（只 store 锁，事件即时）。',
])

setLine((l) => l.startsWith('  - `rollback`：config.rollback 提交同样经'), '  - `rollback`：config.rollback 提交经 `#commitLocked`（写盘用 `deferEmit:true`，带出 `{version,seq}`）；**插件 service `rollback(applyFn,opts)` 包装在 `withHostOpLock` + `pendingHostSave` 内**：先提交（不发事件）→ 若 host 节变：reconcile（hmr 锁；无 hmr→needsRestart）并写 `lastRuntime` → 再按差异 section 补发 `effective-saved`（同 version/seq）→ 若 host 变 `provisional-changed`（同 version/seq）；无 host 变只发 rows 的 effective-saved；无变化不发。')

setBlock((l) => l.startsWith('- **事件传输与并发 `/state` 防回退（v7 新增）**'), (l) => l.startsWith('- 客户端 UI：in-flight 禁用保存'), [
  '- **事件传输与并发 `/state` 防回退（v8）**：',
  '  - 路由 `GET /plugins/dsh-scope-switch/events`（`text/event-stream`、`cache-control:no-cache`、GET）：**同源围栏**——handler 先调宿主 `webServer` 的 trusted-origin fence（`connection.requestRejection(req)` 或等价 API；若不可用则自检 `Origin` 缺失或与 `Host` 同源、`Accept` 含 `text/event-stream`；不通过 → 403）；`req.on(\'close\')` 与 `res.on(\'close\')` 双清理客户端集合；连接即发 `hello {epoch, version, seq, provSeq}`；15s `: ping`；输出 `data: {type, version, seq, epoch, target?:{section}, runtime?, provisional?}`（effective-saved、provisional-changed；可选 agent-preset 仅面板打开时）。',
  '  - 客户端打开面板：`EventSource(events)`（同源）；失败/断开 → 3s 轮询 `/state`（面板关闭即停）；保存后必 `GET /state`；**面板 close：`AbortController.abort()` 在途 fetch、`EventSource.close()`、`clearInterval` 轮询 timer，关闭后不再更新状态**。',
  '  - **epoch 规则**：客户端记 `epoch`；收到 `hello`/SSE 事件/`/state` 的 epoch ≠ 当前 → **原子重置三游标（hostSave/prov/rows = 0）与所有 seq 比较状态**，然后按新 epoch 接受首个 `/state`（或马上拉一次）；**同 epoch 才比较 seq**。',
  '  - `hello`：同 epoch → 只作游标初始化（若其 `seq`/`provSeq` > 本端游标 → 触发一次 `/state` 对齐）；新 epoch → 按上重置并拉 `/state`。',
  '  - `/state` 快照（顶层 `seq`+`epoch`；`host.provisional.seq`）：若 `resp.epoch === 当前 epoch` 且 `resp.seq < max(lastHostSaveSeq,lastProvSeq,lastRowsSeq)` → **过期快照整体丢弃并立即重拉一次**；否则应用并以 resp 更新游标（epoch 不同→先重置再应用）。',
  '  - **同 seq 成对事件**：`effective-saved(host)`→`lastHostSaveSeq`；`provisional-changed`→`lastProvSeq`；`effective-saved(rows)`→`lastRowsSeq`；同 seq 各更各游标、互不吞、幂等；rows 更高 seq 不影响 host/prov 比较。',
  '  - `/state.host.provisional.lastRuntime` 为 runtime 展示来源；断线/空窗由重拉兜底。',
])

setLine((l) => l.startsWith('同 v4 结构，v7 明确：'), '同 v4 结构，v8 明确：**`stage.mjs` 与 `rebase.mjs` 的 FILES 数组都加 `dsh-app-boot/lib/index.js`、`dsh-plugin-manager/lib/index.js`（两处同步 → 11 项；rebase 的 same/patched-kept 分类与 archive 亦覆盖新文件）**；实施次序：① 改 stage+rebase FILES → `stage.mjs`（只追加两原件，旧 9 项 kept，manifest 9→11）→ ② make-patches：新增 `mustUnique`（新锚点恰 1 次；0/多 → 抛错），Patch 11 前置断言（app-boot `package.json.dependencies["@deepseek-ai/dsh-official-bundles"]` 存在、安装 `dsh-official-bundles/lib/index.js` 定义并导出 `PROTECTED_PLUGINS`、锚点唯一；缺失/漂移 → 失败不生成）→ 生成 Patch 11/12；③ 其余同 v7（Patch 11 app-boot：import PROTECTED_PLUGINS、`scopeDenyContext`、`validScopeConfigShape`、raw loader、ledger、`scopeProvisionalPatches`、`readProfilePatches` 追加；Patch 12 plugin-manager：`scopeOwners/scopeCandidates/invalidateScopeCache/scopeRemoving/withHostOpLock` 调用、`listPlugins` fullEntryId 过滤、`removeBundle` 改写；插件：SSE `/events` 路由、`withHostOpLock`、`pendingHostSave`、`epoch`、`/state.seq`、`/state.epoch`、`lastRuntime` 覆盖、`rollback` 包装；config：`#commitLocked` 分配 seq、`deferEmit` 选项、`#emitSaved` 带 seq；client：EventSource/轮询回退/epoch/close abort/三游标/快照 seq 防回退）。')

// §9 追加断言
{
  const i = idx((l) => l.startsWith('  - **静态 deny 同源**'))
  if (i >= 0) lines.splice(i + 1, 0, '  - **include 正常放行 / manager 拒绝**：普通候选的 runtime fullId 形如 `include:<row.id>` → 允许加载（不得被 deny）；候选 bundleKey/packageName 或行 name 的包 ∈ PROTECTED_PLUGINS（含 @deepseek-ai/dsh-plugin-manager）/self → 拒；boot/manager 判定一致；')
  const j = idx((l) => l.startsWith('- **B. policy/service/HTTP**'))
  if (j >= 0) {
    lines[j] = lines[j].replace(/(。旧 33 单测全绿。)$|(旧 33 单测全绿。)$/, '') 
    lines[j] += ' 另测：**epoch**（新 epoch → 客户端重置游标并接受新 seq；同 epoch hello 触发对齐）；**/state await pendingHostSave**（保 存中 GET 等完成才返回新 lastRuntime）；**无变化保存 lastRuntime 覆盖 + effective-saved 延后**（事件顺序 effective-saved→provisional-changed；无变化不发 prov）；**SSE 同源围栏**（宿主 fence 或 Origin/Host/Accept；403 拒）；**面板 close 清理**（abort fetch/close ES/清 timer）；**stage 与 rebase FILES 均 11 项**。'
  }
  const k = idx((l) => l.startsWith('- **C1. plugin-manager mock/单测**'))
  if (k >= 0) lines[k] += '；`listPlugins` 过滤与 removeBundle 锁序同前；**drop 的 effective-saved 即时（remove 流程内），不阻塞 /state**。'
}

// §10 重写
{
  const s = idx((l) => l.startsWith('## 10. 待审'))
  if (s >= 0) lines.splice(s, lines.length - s,
    '## 10. 待审（v8）',
    '',
    '1. 3 必改 + 2 实施缺口是否闭合（deny 去 include: 前缀 / epoch 重置游标 / deferEmit+pendingHostSave 原子序 + /state 等 pendingHostSave / SSE 同源围栏 / stage+rebase FILES 同步与次序）。',
    '2. deny 静态规则（bundleKey/packageName/raw 行 name 的 barePackageName ∈ self/protected；无 include 前缀、无运行时 ownerEntryId）是否充分（`protectsManager` 的 include:${row.id} 由 name∈PROTECTED 覆盖）。',
    '3. `/state` await `pendingHostSave` 的阻塞窗口（仅 host 保存+reconcile，不含 remove 的 pnpm）是否可接受；host 保存失败（400/409）不设 pendingHostSave；reconcile 抛错时 pending 释放且 lastRuntime 写 error。',
    '4. SSE 同源围栏 API 名称实现时核对（`connection.requestRejection` 或等价）；无则 Origin/Host/Accept 自检。',
    '5. 结论：通过（可实施 A→B→C1→C2→E→F）/ 仍需改（必改点）。',
    '',
  )
}
fs.writeFileSync(f, lines.join('\n'))
console.log('written', lines.length)
