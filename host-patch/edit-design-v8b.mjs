import fs from 'node:fs'
const f = 'D:/dsh-plugins/dsh-scope-switch/docs/反向启用-全局禁用bundle按作用域启用-设计.md'
let lines = fs.readFileSync(f, 'utf8').split('\n')
const s = lines.findIndex((l) => l.startsWith('- **host `/apply` 流程**'))
const e0 = lines.findIndex((l) => l.startsWith('- **客户端合并/去旧规则'))
if (s < 0 || e0 < 0) { console.log('MISS', s, e0); process.exit(1) }
const block = [
  '- **host `/apply` 流程**（`withHostOpLock` 内；v8 deferEmit + pendingHostSave 原子序）：',
  '  1. `pendingHostSave` = 本次 host 保存/reconcile 的 promise（开始设、结束清）；`store.update(mutator, { deferEmit: true })`（§3 校验）：失败→400/409（无 seq、无事件、无 pending）；成功（**宿主 effective-saved 暂不发**）→ `{version, seq, droppedStale?}`。',
  '  2. 比较 desiredP vs loadedProvisionals：',
  '     - 相同 → `lastRuntime = runtime = {version,seq,changed:false,reconciled:false,needsRestart:false}`（**清旧 needsRestart/restartReason/error/warnings**）；',
  '     - 不同 → no hmr：`lastRuntime = runtime = {version,seq,changed:true,reconciled:false,needsRestart:true,restartReason:\'no-hmr\'}`；有 hmr：`await hmr.runExclusive(() => hmr.reconcileProfile([]))`，`rr = r?.restartReason ?? r?.pending?.[0]?.reason`：`rr===undefined` → reconciled:true；`rr!==undefined` → needsRestart:true+restartReason:rr；throw → error（**baseOff 仍含 loaded∪desired**）；写 `lastRuntime = runtime`。',
  '  3. **现在才发事件**（锁内、lastRuntime 已定）：`effective-saved {version,seq,epoch,target:{kind,id,section:\'hostPlugins\'}}`；若 changed → `provisional-changed {version,seq,epoch,runtime,provisional:{desired,loaded,pendingLoad,pendingRemoval}}`（失败/needsRestart 也发，带 error/restartReason）；无变化 → 不发 provisional-changed。',
  '  4. 响应 `{saved:true, version, seq, epoch, droppedStale?, runtime?, provisional?}`；随后清 `pendingHostSave`。',
  '  - **`GET /state`**：若 `pendingHostSave` 存在 → 先 `await pendingHostSave.catch(()=>{})` 再构建快照（不返回「新 seq + 旧 lastRuntime」半态；无变化覆盖也在 await 后可见）；remove 的 pnpm 阶段不设 pendingHostSave（不阻塞 /state）。rows 保存不设 pendingHostSave（只 store 锁、事件即时）。',
]
lines.splice(s, e0 - s, ...block)
fs.writeFileSync(f, lines.join('\n'))
console.log('host-apply block replaced', s + 1, '->', e0, '; lines', lines.length)
