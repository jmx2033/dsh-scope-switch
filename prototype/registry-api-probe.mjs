// 2/5 注册表 API 映射探针（隔离 Node 进程；只读 import 安装版 lib，不改宿主/安装副本）
// 真实：@deepseek-ai/cordis、dsh-scope（createScope/bindScopeParent/scopeOf/scopeParentOf）、cordis-plugin-loader Loader、
//       dsh-agent-preset-registry（register/list/compositionInventory/resolve/acquireScope/mount/select/composedPreset）
// 原型 harness（2/5 设计的模拟，不是宿主已有 API）：effectiveByAgent 映射、请求/有效分离包装、冷读 ScopeConfig 快照、
//       effective-saved / effective-applied / effective-cleanup-failed 事件与前端状态 reducer。
const MOD = 'file:///D:/DeepSeek%20Harness/resources/app/dsh/node_modules/'
const { Context } = await import(MOD + '@deepseek-ai/cordis/lib/index.js')
const { AgentPresetRegistry } = await import(MOD + '@deepseek-ai/dsh-agent-preset-registry/lib/index.js')
const { createScope, scopeOf, scopeParentOf, bindScopeParent } = await import(MOD + '@deepseek-ai/dsh-scope/lib/index.js')
const { Loader } = await import(MOD + '@deepseek-ai/cordis-plugin-loader/lib/index.js')

const results = []
const check = (scen, name, cond, detail) => {
  const ok = !!cond
  results.push({ scen, name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} [${scen}] ${name}${detail === undefined ? '' : ' — ' + detail}`)
  return ok
}
let unhandled = 0
process.on('unhandledRejection', (e) => { unhandled++; console.log('UNHANDLED_REJECTION', String(e && e.message || e).slice(0, 200)) })
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms))
const stats = { applied: [], cleanups: [] }
globalThis.__probeHost = {
  apply(ctx, tag) {
    stats.applied.push(tag)
    ctx.effect(() => () => { stats.cleanups.push(tag) }, 'fx:' + tag)
  },
}

// ---------------- setup ----------------
const root = new Context()
root.baseUrl = 'file:///D:/dsh-plugins/dsh-scope-switch/prototype/'
await root.plugin(Loader, { baseUrl: root.baseUrl }).ready
let hostCtx
root.plugin({ name: 'probe-host', inject: ['loader'], apply(ctx) { hostCtx = ctx } })
for (let i = 0; i < 100 && !hostCtx; i++) await tick(5)
if (!hostCtx) throw new Error('probe-host ctx not ready')
// config: selectedDefault 用最小响应式（get()）让 defaultId 可用（list/compositionInventory/resolve 需要）
const registry = new AgentPresetRegistry(hostCtx, { default: 'standard', selectedDefault: { get: () => undefined } })
console.log('setup: loader + registry constructed')

// ===== P1 固定 fixture：已注册+挂载+fixture applied 后，composedPreset(agent.ctx) 才测 undefined =====
let genStd, agentKey, agentScope, epochKey, epochScope, epochP, genP
const fixtureOk = { def: false, gen: false, applied: false }
{
  const scen = 'P1'
  const unregStandard = await registry.register({ id: 'standard', name: 'standard', order: 1, plugins: [{ id: 'a', name: './fixture-a.mjs' }, { id: 'b', name: './fixture-b.mjs' }] })
  const defStd = registry.definitions.get('standard')
  genStd = defStd && defStd.generation
  fixtureOk.def = registry.definitions.has('standard')
  fixtureOk.gen = !!genStd
  fixtureOk.applied = stats.applied.includes('A') && stats.applied.includes('B')
  check(scen, '固定 fixture：standard 已注册 + generation 存在 + fixture A/B 已 apply', fixtureOk.def && fixtureOk.gen && fixtureOk.applied, JSON.stringify(fixtureOk))
  agentKey = {}
  agentScope = createScope(hostCtx, agentKey) // 长期 agent key
  epochKey = {}
  epochScope = createScope(agentScope.ctx, epochKey) // epoch 子 scope
  bindScopeParent(epochKey, genStd.key) // epoch → generation
  check(scen, '旧 API：composedPreset(agentScope.ctx) === undefined（长期 key 无 generation parent，需新映射）', registry.composedPreset(agentScope.ctx) === undefined, String(registry.composedPreset(agentScope.ctx)))
  check(scen, '旧 API：composedPreset(epochScope.ctx) === "standard"（旧路径只在 epoch/generation 层可用）', registry.composedPreset(epochScope.ctx) === 'standard', String(registry.composedPreset(epochScope.ctx)))
  epochP = {}
  const epochPScope = createScope(agentScope.ctx, epochP)
  bindScopeParent(epochP, genStd.key)
  genP = genStd
  void epochPScope
}

// ===== P2 泄漏面（包装前）+ 包装后过滤/拒绝（含 users 不变 / select 不改 agent） =====
{
  const scen = 'P2'
  const gateId = 'gate:standard:leak01'
  await registry.register({ id: gateId, name: gateId, order: 9999, plugins: [{ id: 'a', name: './fixture-a.mjs' }, { id: 'b', name: './fixture-b.mjs', disabled: true }] })
  const listBefore = await registry.list()
  check(scen, '包装前：list() 含内部 gate id（泄漏）', listBefore.some((r) => r.id === gateId))
  const invBefore = await registry.compositionInventory()
  check(scen, '包装前：compositionInventory() 含内部 gate id（泄漏）', invBefore.some((c) => c.id === gateId))
  let resolveBefore = null
  try { resolveBefore = await registry.resolve(gateId) } catch (e) { resolveBefore = { err: String(e && e.message) } }
  check(scen, '包装前：resolve(gate) 成功（泄漏）', resolveBefore && resolveBefore.id === gateId)
  let acqBefore = null
  try { acqBefore = await registry.acquireScope(gateId) } catch (e) { acqBefore = null }
  check(scen, '包装前：acquireScope(gate) 成功（泄漏）', !!acqBefore && !!acqBefore.key)
  if (acqBefore) await acqBefore[Symbol.asyncDispose]()

  // 包装（原型：instance 上替换；真实实现进 registry 源码）
  const orig = {
    list: registry.list.bind(registry), compositionInventory: registry.compositionInventory.bind(registry),
    resolve: registry.resolve.bind(registry), acquireScope: registry.acquireScope.bind(registry),
    mount: registry.mount.bind(registry), select: registry.select.bind(registry),
  }
  const isInternal = (id) => typeof id === 'string' && id.startsWith('gate:')
  const notFound = (id) => Object.assign(new Error('agent-preset/not-found: ' + id), { code: 'agent-preset/not-found' })
  registry.list = async () => (await orig.list()).filter((r) => !isInternal(r.id))
  registry.compositionInventory = async () => (await orig.compositionInventory()).filter((c) => !isInternal(c.id))
  registry.resolve = async (id) => { if (isInternal(id)) throw notFound(id); return orig.resolve(id) }
  registry.acquireScope = async (id) => { if (isInternal(id)) throw notFound(id); return orig.acquireScope(id) }
  registry.mount = async (ctx, id) => { if (isInternal(id)) throw notFound(id); return orig.mount(ctx, id) }
  registry.select = async (agent, id) => { if (isInternal(id)) throw notFound(id); return orig.select(agent, id) }

  const listAfter = await registry.list()
  check(scen, '包装后：list() 不含 gate', !listAfter.some((r) => r.id === gateId) && listAfter.some((r) => r.id === 'standard'))
  const invAfter = await registry.compositionInventory()
  check(scen, '包装后：compositionInventory() 不含 gate', !invAfter.some((c) => c.id === gateId) && invAfter.some((c) => c.id === 'standard'))
  const throwOf = async (fn) => { try { await fn(); return null } catch (e) { return e } }
  const rErr = await throwOf(() => registry.resolve(gateId))
  check(scen, '包装后：resolve(gate) → agent-preset/not-found', !!rErr && (rErr.code === 'agent-preset/not-found' || /not-found/.test(String(rErr.message))))
  const aErr = await throwOf(() => registry.acquireScope(gateId))
  check(scen, '包装后：acquireScope(gate) 拒绝', !!aErr)

  // mount 基线：先挂一个合法 binding 看 users，再试 gate 拒绝并确认 users 不变
  const baseCtx = createScope(hostCtx, {}).ctx
  await registry.mount(baseCtx, 'standard')
  const usersBase = genStd.users
  const mErr = await throwOf(() => registry.mount(createScope(hostCtx, {}).ctx, gateId))
  check(scen, '包装后：mount(gate) 拒绝且未产生 bind（users 不变）', !!mErr && genStd.users === usersBase, `users=${genStd.users} base=${usersBase}`)
  // select 拒绝：最小 Agent fixture，确认未被触碰
  let fakeAppends = 0
  const fakeAgent = { id: 'fake-agent', session: { append() { fakeAppends++ } } }
  const sErr = await throwOf(() => registry.select(fakeAgent, gateId))
  check(scen, '包装后：select(gate) 拒绝且未触碰 agent（append 未被调用）', !!sErr && fakeAppends === 0)
}

// ===== P3 映射（requestedPresetOf / effectivePresetOf / epochGenerationFor + 提交/失败对照） =====
const effectiveByAgent = new Map() // agentKey -> {baseId, epochScopeKey, generation, signature}
let appliedState = null // {baseId, epochScopeKey, generationKey, signature}
{
  const scen = 'P3'
  const snapshotHandle = (agentCtx) => {
    const e = effectiveByAgent.get(scopeOf(agentCtx))
    return e ? { baseId: e.baseId, signature: e.signature, epochScopeKey: e.epochScopeKey, generationKey: e.generation.key } : undefined
  }
  const requestedPresetOf = (agentCtx) => {
    const e = effectiveByAgent.get(scopeOf(agentCtx))
    return e ? e.baseId : registry.composedPreset(agentCtx)
  }
  const epochGenerationFor = (agentCtx) => {
    const direct = effectiveByAgent.get(scopeOf(agentCtx))
    if (direct) return direct.generation
    let cursor = scopeOf(agentCtx)
    const seen = new Set()
    while (cursor !== undefined && !seen.has(cursor)) {
      seen.add(cursor)
      for (const e of effectiveByAgent.values()) if (cursor === e.epochScopeKey || cursor === e.generation.key) return e.generation
      cursor = scopeParentOf(cursor)
    }
    return undefined
  }
  const mkEpoch = (genKey) => { const k = {}; createScope(agentScope.ctx, k); bindScopeParent(k, genKey); return k }
  const commit = (epochK, baseId, sig) => {
    // 原子：applied 指针 + 映射同一同步块
    appliedState = { baseId, epochScopeKey: epochK, generationKey: genStd.key, signature: sig }
    effectiveByAgent.set(agentKey, { baseId, epochScopeKey: epochK, generation: genStd, signature: sig })
    return snapshotHandle(agentScope.ctx)
  }
  const commitFail = () => { throw new Error('injected build/commit failure') }

  const eA = mkEpoch(genStd.key)
  const h1 = commit(eA, 'standard', 'sig-A')
  check(scen, 'requestedPresetOf(agent.ctx) === "standard"（base，不含变体）', requestedPresetOf(agentScope.ctx) === 'standard')
  check(scen, 'effectivePresetOf 返回句柄：epochScopeKey=eA / generationKey=genStd', h1 && h1.epochScopeKey === eA && h1.generationKey === genStd.key && h1.signature === 'sig-A')
  const eB = mkEpoch(genStd.key)
  const h2 = commit(eB, 'standard', 'sig-B')
  check(scen, '第二次提交后：旧 handle 仍指旧 epoch eA（捕获不变），新 handle 指 eB', h1.epochScopeKey === eA && h2.epochScopeKey === eB && h2.signature === 'sig-B')
  check(scen, '提交/失败前后 requestedPresetOf 始终 base "standard"', requestedPresetOf(agentScope.ctx) === 'standard')
  // 提交失败对照：状态不变、handle 不变
  const beforeFailHandle = snapshotHandle(agentScope.ctx)
  const beforeFailApplied = appliedState
  let fErr = null
  try { commitFail() } catch (e) { fErr = e }
  check(scen, '提交失败不改 applied/映射（handle 与 applied 保持提交前）', !!fErr && snapshotHandle(agentScope.ctx).epochScopeKey === beforeFailHandle.epochScopeKey && appliedState === beforeFailApplied)
  // 任意深度子 scope：沿 scopeParentOf 找到 epoch/generation
  const deepK = {}
  const deepScope = createScope(agentScope.ctx, deepK)
  bindScopeParent(deepK, eB) // deep → eB(epoch) → generation
  check(scen, 'epochGenerationFor(agent.ctx) 直达映射 → genStd', epochGenerationFor(agentScope.ctx) === genStd)
  check(scen, 'epochGenerationFor(任意深度子 scope) 沿 scopeParentOf 找到 generation', epochGenerationFor(deepScope.ctx) === genStd, String(!!epochGenerationFor(deepScope.ctx)))
}

// ===== P4 冷读 acquireEffectiveScope：优先级/baseDisabled/未知、原子版本固定、真实 users/unregister =====
{
  const scen = 'P4'
  const baseDisabled = ['row.baseOff']
  let store = {
    version: 1,
    workspaces: { w1: { off: ['row-b'], on: [] }, w2: { off: [], on: [] } },
    sessions: { s1: { off: [], on: ['row-b'] }, s2: { off: [], on: ['row.baseOff'] } },
  }
  const workspacePaths = { w1: 'd:/proj' }
  const warnings = []
  const clone = (x) => JSON.parse(JSON.stringify(x))
  const normPath = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  const sigOf = (baseId, off) => 'sig:' + baseId + ':' + [...off].sort().join(',')
  const resolveFromSnapshot = (snap, args) => {
    let ws = undefined
    if (args.workspaceId !== undefined) {
      if (Object.prototype.hasOwnProperty.call(snap.workspaces, args.workspaceId)) ws = snap.workspaces[args.workspaceId]
      else warnings.push('unknown workspaceId ' + args.workspaceId)
    } else if (args.cwd !== undefined) {
      const c = normPath(args.cwd)
      const wid = Object.keys(workspacePaths).find((id) => normPath(workspacePaths[id]) === c)
      if (wid !== undefined) ws = snap.workspaces[wid]
    }
    let sess = undefined
    if (args.sessionId !== undefined) {
      if (Object.prototype.hasOwnProperty.call(snap.sessions, args.sessionId)) sess = snap.sessions[args.sessionId]
      else warnings.push('unknown sessionId ' + args.sessionId)
    }
    const off = new Set(baseDisabled)
    if (ws) { for (const x of ws.off || []) off.add(x); for (const x of ws.on || []) if (!baseDisabled.includes(x)) off.delete(x) }
    if (sess) { for (const x of sess.off || []) off.add(x); for (const x of sess.on || []) if (!baseDisabled.includes(x)) off.delete(x) }
    for (const x of baseDisabled) off.add(x) // baseDisabled 最后强制并入
    return { off, sig: sigOf(args.requestedBaseId, off) }
  }
  const acquireEffectiveScope = async (args) => {
    const snap = clone(store) // 一次原子快照（version + 内容）
    const warnBefore = warnings.length
    const r = resolveFromSnapshot(snap, args)
    const lease = await registry.acquireScope(args.requestedBaseId) // 真实 generation 租约（users 记账）
    const viewScopeKey = {}
    bindScopeParent(viewScopeKey, lease.key)
    return {
      configVersion: snap.version, signature: r.sig, baseId: args.requestedBaseId,
      generationKey: lease.key, viewScopeKey,
      off: [...r.off].sort(), warnings: warnings.slice(warnBefore),
      [Symbol.asyncDispose]: async () => { await lease[Symbol.asyncDispose]() },
    }
  }
  const hWs = await acquireEffectiveScope({ requestedBaseId: 'standard', cwd: 'D:/proj' })
  check(scen, 'workspace 覆盖（cwd 精确匹配 w1）：off = row-b + row.baseOff', JSON.stringify(hWs.off) === JSON.stringify(['row-b', 'row.baseOff']), JSON.stringify(hWs.off))
  const hS1 = await acquireEffectiveScope({ requestedBaseId: 'standard', sessionId: 's1', cwd: 'D:/proj' })
  check(scen, 'session 覆盖 workspace（s1.on 消掉 row-b）：off 只剩 row.baseOff', JSON.stringify(hS1.off) === JSON.stringify(['row.baseOff']), JSON.stringify(hS1.off))
  const hS2 = await acquireEffectiveScope({ requestedBaseId: 'standard', sessionId: 's2' })
  check(scen, 'baseDisabled 强制：s2.on 不能打开 row.baseOff', hS2.off.includes('row.baseOff'))
  const hBase = await acquireEffectiveScope({ requestedBaseId: 'standard' })
  check(scen, '缺 session/cwd/workspace：只 baseDisabled，且静默无 warning', JSON.stringify(hBase.off) === JSON.stringify(['row.baseOff']) && hBase.warnings.length === 0)
  const hUnkS = await acquireEffectiveScope({ requestedBaseId: 'standard', sessionId: 'no-such' })
  check(scen, '未知 sessionId：按无覆盖并记 warning', hUnkS.warnings.some((w) => /unknown sessionId/.test(w)) && JSON.stringify(hUnkS.off) === JSON.stringify(['row.baseOff']))
  const hUnkW = await acquireEffectiveScope({ requestedBaseId: 'standard', workspaceId: 'nope' })
  check(scen, '未知 workspaceId：按无覆盖并记 warning', hUnkW.warnings.some((w) => /unknown workspaceId/.test(w)))
  await hWs[Symbol.asyncDispose](); await hS1[Symbol.asyncDispose](); await hS2[Symbol.asyncDispose](); await hBase[Symbol.asyncDispose](); await hUnkS[Symbol.asyncDispose](); await hUnkW[Symbol.asyncDispose]()

  // 原子版本固定 + 真实 users
  const u0 = genStd.users
  const v1 = await acquireEffectiveScope({ requestedBaseId: 'standard', cwd: 'D:/proj' })
  check(scen, '取 lease 后真实 users 增加 1', genStd.users === u0 + 1, `users=${genStd.users} u0=${u0}`)
  const v1Sig = v1.signature, v1Ver = v1.configVersion
  store = { ...clone(store), version: 2, workspaces: { ...clone(store.workspaces), w1: { off: [], on: [] } } }
  const v2 = await acquireEffectiveScope({ requestedBaseId: 'standard', cwd: 'D:/proj' })
  check(scen, '原子版本固定：旧 lease 仍 v1（版本/签名不变），新 lease 为 v2 且签名不同', v1.configVersion === v1Ver && v1.signature === v1Sig && v2.configVersion === 2 && v2.signature !== v1Sig)
  check(scen, '两个 lease 同时持有时 users 再 +1', genStd.users === u0 + 2)
  await v1[Symbol.asyncDispose]()
  check(scen, '释放一个 lease 后 users -1', genStd.users === u0 + 1)
  await v2[Symbol.asyncDispose]()
  check(scen, '全部释放后 users 回到基线', genStd.users === u0)

  // unregister 前/后获取 + 已有 lease
  const unregCold = await registry.register({ id: 'coldbase', name: 'coldbase', order: 2, plugins: [{ id: 'a', name: './fixture-a.mjs' }] })
  const genCold = registry.definitions.get('coldbase').generation
  const cl1 = await acquireEffectiveScope({ requestedBaseId: 'coldbase' })
  check(scen, 'coldbase：取 lease 后真实 users = 1', genCold.users === 1)
  const cleanBefore = stats.cleanups.filter((t) => t === 'A').length // 在 unregister 之前记录：lease 持有期间的基线
  await unregCold()
  check(scen, 'unregister 后（retired）但 lease 仍在：users=1 且 cleanup 计数未变（未清理）', genCold.retired === true && genCold.users === 1 && stats.cleanups.filter((t) => t === 'A').length === cleanBefore, `cleanups=${stats.cleanups.filter((t) => t === 'A').length} before=${cleanBefore}`)
  let afterUnregErr = null
  try { await acquireEffectiveScope({ requestedBaseId: 'coldbase' }) } catch (e) { afterUnregErr = e }
  check(scen, 'unregister 后新 acquireEffectiveScope 被拒（not-found）', !!afterUnregErr)
  await cl1[Symbol.asyncDispose]()
  await tick(30)
  check(scen, '释放最后 lease：users→0 且 fixture cleanup 发生一次', genCold.users === 0 && stats.cleanups.filter((t) => t === 'A').length === cleanBefore + 1)
}

// ===== P5 事件契约 + 前端 reducer（保存失败/构建提交失败/清理失败三类） =====
{
  const scen = 'P5'
  const events = []
  const emit = (ev) => events.push(ev)
  const state = { appliedVersion: 1, appliedSignature: 'sig0' }
  let ui = { activeSignature: 'sig0', pendingSignature: null, error: null }
  const onEvent = (u, ev) => {
    if (ev.type === 'effective-saved') return { ...u, pendingSignature: ev.requestedSignature }
    if (ev.type === 'effective-applied') {
      if (ev.ok) return { ...u, activeSignature: ev.appliedSignature, pendingSignature: u.pendingSignature === ev.appliedSignature ? null : u.pendingSignature, error: null }
      return { ...u, error: ev.reason }
    }
    if (ev.type === 'effective-cleanup-failed') return { ...u, error: 'cleanup: ' + ev.error }
    return u
  }
  const dispatch = (ev) => { emit(ev); ui = onEvent(ui, ev) }

  // 保存失败：不产生 saved
  const beforeEvents = events.length
  const saveFail = () => { throw new Error('store write failed') }
  let sfErr = null
  try { saveFail() } catch (e) { sfErr = e }
  check(scen, '保存失败：不产生 effective-saved（事件数不变）', !!sfErr && events.length === beforeEvents)

  // 保存成功 → saved（含 target）
  dispatch({ type: 'effective-saved', target: { kind: 'workspace', id: 'w1' }, configVersion: 2, requestedBaseId: 'standard', requestedSignature: 'sig1' })
  const savedEv = events[events.length - 1]
  check(scen, '保存成功发 effective-saved（带 target / configVersion / requestedSignature）', savedEv.type === 'effective-saved' && savedEv.target.id === 'w1' && savedEv.configVersion === 2 && savedEv.requestedSignature === 'sig1')
  check(scen, '前端规则：saved 后只标 pending，活跃视图仍旧 sig0', ui.pendingSignature === 'sig1' && ui.activeSignature === 'sig0')

  // 应用成功：事件在指针提交之后
  const applyOk = (sig, version, requestedSig) => {
    state.appliedVersion = version; state.appliedSignature = sig
    if (state.appliedSignature !== sig) throw new Error('order broken')
    dispatch({ type: 'effective-applied', sessionId: 's1', ok: true, appliedVersion: version, appliedSignature: sig, requestedSignature: requestedSig })
  }
  applyOk('sig1', 2, 'sig1')
  const okEv = events[events.length - 1]
  check(scen, '提交成功：applied(ok:true, appliedVersion=2, appliedSignature=sig1) 在指针提交后发', okEv.ok === true && okEv.appliedVersion === 2 && okEv.appliedSignature === 'sig1' && state.appliedSignature === 'sig1')
  check(scen, '前端规则：applied ok 后活跃视图更新为 sig1、pending 清空', ui.activeSignature === 'sig1' && ui.pendingSignature === null)

  // 构建/提交失败：applied(ok:false) 带旧 applied 版本/签名
  const applyFail = (reason, requestedSig) => {
    dispatch({ type: 'effective-applied', sessionId: 's1', ok: false, appliedVersion: state.appliedVersion, appliedSignature: state.appliedSignature, requestedSignature: requestedSig, reason })
  }
  applyFail('injected build failure', 'sig2')
  const failEv = events[events.length - 1]
  check(scen, '构建/提交失败：applied(ok:false) 携带旧 applied 版本/签名 + 请求签名 + reason', failEv.ok === false && failEv.appliedVersion === 2 && failEv.appliedSignature === 'sig1' && failEv.requestedSignature === 'sig2' && /injected/.test(failEv.reason))
  check(scen, '前端规则：失败保留旧活跃 sig1 并显示错误', ui.activeSignature === 'sig1' && /injected/.test(ui.error))

  // 提交成功后清理失败：不得误报 ok:false，发 cleanup-failed，applied 仍是新值
  const applyOk2 = (sig, version, requestedSig) => {
    state.appliedVersion = version; state.appliedSignature = sig
    dispatch({ type: 'effective-applied', sessionId: 's1', ok: true, appliedVersion: version, appliedSignature: sig, requestedSignature: requestedSig })
  }
  applyOk2('sig3', 3, 'sig3')
  dispatch({ type: 'effective-cleanup-failed', sessionId: 's1', error: 'injected cleanup failure' })
  const clEv = events[events.length - 1], okEv2 = events[events.length - 2]
  check(scen, '提交后清理失败：applied(ok:true) 已发 + 另发 cleanup-failed；不误报 ok:false', okEv2.ok === true && clEv.type === 'effective-cleanup-failed' && !events.some((e) => e.type === 'effective-applied' && e.ok === false && e.appliedVersion === 3))
  check(scen, '前端规则：cleanup-failed 只记错误，活跃视图保持新值 sig3', ui.activeSignature === 'sig3' && /cleanup/.test(ui.error))
}

// ===== P6 记录项（非行为断言）：真实 users 读数 + 包装函数清单 =====
{
  const scen = 'P6'
  console.log(`RECORD [${scen}] real gen.users: standard=${genStd.users} / appliedPlugins=${JSON.stringify(stats.applied)} / cleanups=${JSON.stringify(stats.cleanups)}`)
  console.log(`RECORD [${scen}] wrapped functions (prototype instance-level): registry.list, compositionInventory, resolve, acquireScope, mount, select; new helpers: requestedPresetOf, effectivePresetOf, epochGenerationFor, acquireEffectiveScope`)
  check(scen, '记录项：genStd.users 为数字（真实读取）', typeof genStd.users === 'number')
  check(scen, '记录项：包装函数清单已打印（见 RECORD 行）', true)
}

const fails = results.filter((r) => !r.ok)
console.log(`\nSUMMARY total=${results.length} pass=${results.length - fails.length} fail=${fails.length} unhandledRejection=${unhandled}`)
if (fails.length) for (const f of fails) console.log('  FAILED:', f.scen, f.name, '—', f.detail ?? '')
process.exitCode = fails.length > 0 || unhandled > 0 ? 1 : 0
