// 生命周期探针 3/5（隔离 Node 进程；只读 import 安装版 lib，不改宿主/安装副本）
// 真实实现：@deepseek-ai/cordis Context/effect/on、dsh-scope createScope/ScopedLayers/NamedEntries/scopeOf/bindScopeParent、
//           cordis-plugin-loader Loader、dsh-agent-preset-registry 的 register/mount/acquireScope/unregister 与真实 PresetTree 挂载。
// 原型模拟（harness，不是宿主已有 API）：CompositionHost、epoch 指针、provider 登记表、版本提交/取消/重试、租约与 holders 计数、多 key view 合并。
const MOD = 'file:///D:/DeepSeek%20Harness/resources/app/dsh/node_modules/'
const { Context } = await import(MOD + '@deepseek-ai/cordis/lib/index.js')
const { AgentPresetRegistry } = await import(MOD + '@deepseek-ai/dsh-agent-preset-registry/lib/index.js')
const { createScope, ScopedLayers, NamedEntries, scopeOf, bindScopeParent, scopeTarget } = await import(MOD + '@deepseek-ai/dsh-scope/lib/index.js')

const results = []
const check = (scen, name, cond, detail) => {
  const ok = !!cond
  results.push({ scen, name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} [${scen}] ${name}${detail === undefined ? '' : ' — ' + detail}`)
  return ok
}
let unhandled = 0
process.on('unhandledRejection', (e) => { unhandled++; console.log('UNHANDLED_REJECTION', String(e && e.message || e).slice(0, 200)) })

class Layer {
  constructor(scopeKey) { this.scopeKey = scopeKey; this.items = new NamedEntries((n) => new Error('duplicate ' + n)) }
  isEmpty() { return this.items.isEmpty() }
}

const host = {
  root: null, registry: null,
  tools: new ScopedLayers(() => new Layer(), () => {}),
  prompts: new ScopedLayers(() => new Layer(), () => {}),
  guards: new ScopedLayers(() => new Layer(), () => {}),
  services: new ScopedLayers(() => new Layer(), () => {}),
  gens: new Map(), providers: [], providerCalls: [], appliedPlugins: [], cleanups: [],
  ping: {}, ticks: {}, timersCleared: {},
  cleanupFailures: [], failedCleanups: [], cleanedEpochs: [], epochSeq: 0, errors: [], epochsAll: [],
  currentAgentKey: null,
  apply(ctx, tag) {
    const genKey = scopeOf(ctx)
    host.appliedPlugins.push({ tag, genKey })
    for (const [tbl, suffix] of [[host.tools, '-tool'], [host.prompts, '-prompt'], [host.guards, '-guard'], [host.services, '-svc']]) {
      tbl.effect(ctx, (layer) => layer.items.insert(tag + suffix, { tag, genKey }), { label: 'fx:' + tag + suffix })
    }
    ctx.on('probe/ping', () => { host.ping[tag] = (host.ping[tag] ?? 0) + 1 })
    const timer = setInterval(() => { host.ticks[tag] = (host.ticks[tag] ?? 0) + 1 }, 5)
    ctx.effect(() => () => { clearInterval(timer); host.timersCleared[tag] = (host.timersCleared[tag] ?? 0) + 1 }, 'fx:' + tag + ':timer')
    ctx.effect(() => () => { host.cleanups.push({ tag, genKey }) }, 'fx:' + tag + ':cleanup')
    host.providers.push({
      owner: genKey, tag,
      run: ({ agent, epoch, signal }) => {
        host.providerCalls.push({ tag, agent: agent.name, epochKey: epoch.key, signal: signal ?? null })
        host.prompts.effect(epoch.scope.ctx, (layer) => layer.items.insert('context:' + tag, { tag, epochKey: epoch.key }), { label: 'fx:' + tag + ':epoch' })
      },
    })
  },
  applyBad(ctx, tag) {
    // 负对照 1：provider 登记在【长期 agent.ctx】的 scope key 上（错误归属）
    host.providers.push({ owner: host.currentAgentKey, tag, run: () => {} })
  },
  applyLeaky(ctx, tag) {
    // 负对照 2：登记 owner 正确（generation），但把 prompt 写进长期 agent scope
    const genKey = scopeOf(ctx)
    host.appliedPlugins.push({ tag, genKey })
    host.providers.push({
      owner: genKey, tag,
      run: ({ agent, epoch }) => {
        host.providerCalls.push({ tag, agent: agent.name, epochKey: epoch.key, signal: null })
        host.prompts.effect(agent.scope.ctx, (layer) => layer.items.insert('leak:prompt', { tag, epochKey: epoch.key }), { label: 'leak:long-term' })
      },
    })
  },
}
globalThis.__probeHost = host

const VARIANTS = {
  base: [{ id: 'row-a', name: './fixture-a.mjs' }, { id: 'row-b', name: './fixture-b.mjs' }],
  off: [{ id: 'row-a', name: './fixture-a.mjs' }, { id: 'row-b', name: './fixture-b.mjs', disabled: true }],
  bad: [{ id: 'row-a', name: './fixture-a.mjs' }, { id: 'row-b', name: './fixture-b.mjs' }, { id: 'row-c', name: './bad-provider.mjs' }],
  leak: [{ id: 'row-a', name: './fixture-a.mjs' }, { id: 'row-b', name: './fixture-b.mjs' }, { id: 'row-c', name: './leak-provider.mjs' }],
  s5: [{ id: 'row-a', name: './fixture-a.mjs' }, { id: 'row-b', name: './fixture-b.mjs' }],
  s5b: [{ id: 'row-a', name: './fixture-a.mjs' }],
}

function chainLayersForView(table, view) { // view 高→低：[epochKey, agentKey]
  const seen = new Set(), ordered = []
  for (const key of [...view].reverse()) { // 低→高
    for (const layer of table.chainLayers(key)) { if (seen.has(layer)) continue; seen.add(layer); ordered.push(layer) }
  }
  return ordered
}
function mergedNames(table, view) {
  const map = new Map([...table.global.items.entries()])
  for (const layer of chainLayersForView(table, view)) for (const [k, v] of layer.items.entries()) map.set(k, v)
  return map
}

async function registerPreset(id, plugins) {
  const existing = host.gens.get(id)
  if (existing) return existing
  const unregister = await host.registry.register({ id, name: id, order: 9999, plugins })
  const rec = host.registry.definitions?.get?.(id) // 原型读取 registry 内部 generation key（TS private，运行时字段）
  const genKey = rec?.generation?.key
  if (!genKey) throw new Error('no generation key for ' + id + ' | broken=' + String(rec && rec.broken))
  const g = { id, key: genKey, unregister, holders: 0, retireRequested: false, retired: false }
  host.gens.set(id, g)
  return g
}
function maybeRetire(g) {
  if (!g || g.retired || !g.retireRequested || g.holders > 0) return
  g.retired = true
  Promise.resolve(g.unregister()).catch((e) => host.errors.push('unregister ' + g.id + ': ' + String(e)))
}
function requestUnregister(id) { const g = host.gens.get(id); if (!g) return; g.retireRequested = true; maybeRetire(g) }

function returnGenRef(epoch) {
  if (epoch.genRefReturned) return
  epoch.genRefReturned = true
  epoch.gen.holders--
  maybeRetire(epoch.gen)
}
async function rawDisposeEpoch(epoch) {
  if (epoch.failNextDispose > 0) {
    epoch.failNextDispose--
    const err = new Error('injected cleanup failure')
    err.injected = true
    throw err
  }
  await epoch.scope.dispose()
}
async function disposeEpoch(epoch) {
  if (epoch.disposed === true) return true
  if (epoch.disposePromise) return epoch.disposePromise
  epoch.disposePromise = (async () => {
    let attempt = 0
    while (attempt < 3) {
      attempt++
      try {
        await rawDisposeEpoch(epoch)
        epoch.disposed = true
        host.cleanedEpochs.push(epoch.id)
        returnGenRef(epoch) // 只有资源真的清理成功后才交还 generation 引用（且只一次）
        return true
      } catch (e) {
        host.cleanupFailures.push({ epoch: epoch.id, attempt, err: String(e && e.message || e), injected: Boolean(e && e.injected) })
      }
    }
    epoch.disposed = 'failed'
    epoch.disposePromise = null // 允许之后显式重试（仍不交还引用）
    host.failedCleanups.push({ epoch: epoch.id, err: host.cleanupFailures[host.cleanupFailures.length - 1].err })
    return false
  })()
  return epoch.disposePromise
}

function raceAbort(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(new Error('candidate aborted'))
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new Error('candidate aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    Promise.resolve(promise).then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v) },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e) },
    )
  })
}

async function buildEpoch(agent, variantId, opts = {}) {
  const g = await registerPreset(variantId, VARIANTS[variantId])
  const badProviders = host.providers.filter((p) => ![...host.gens.values()].some((x) => x.key === p.owner))
  if (badProviders.length) throw new Error('provider registered outside any generation (e.g. long-term agent.ctx): ' + badProviders.map((p) => p.tag).join(','))
  const ltBefore = new Set([...mergedNames(host.prompts, [agent.scopeKey]).keys()])
  const epochKey = {}
  const eScope = createScope(agent.scope.ctx, epochKey)
  bindScopeParent(epochKey, g.key) // epoch 链：epoch → generation
  const epoch = { id: agent.name + ':' + variantId + ':' + (++host.epochSeq), key: epochKey, scope: eScope, gen: g, agent, leases: 0, leaseWaiters: [], retiring: false, disposed: false, disposePromise: null, genRefReturned: false, failNextDispose: 0, turnSignal: opts.turnSignal ?? null }
  g.holders++
  agent.epochsAll.push(epoch)
  host.epochsAll.push(epoch)
  try {
    const providers = host.providers.filter((p) => p.owner === g.key)
    for (const p of providers) {
      if (opts.signal?.aborted) throw new Error('candidate aborted')
      await p.run({ agent, epoch, signal: opts.signal })
    }
    host.candidateDispatches = (host.candidateDispatches ?? 0) + 1
    await host.root.waterfall(scopeTarget(host.root, epoch.key), 'probe/ping')
    // 负对照 2：检查 provider 的实际写入是否污染长期 agent scope
    const ltAdded = [...mergedNames(host.prompts, [agent.scopeKey]).keys()].filter((k) => !ltBefore.has(k))
    if (ltAdded.length) throw new Error('provider wrote into long-term agent scope: ' + ltAdded.join(','))
    if (opts.failAfterProviders) throw new Error('injected build failure after providers')
    if (opts.hang) await raceAbort(opts.hang, opts.signal)
    if (opts.signal?.aborted) throw new Error('candidate aborted')
    return epoch
  } catch (e) {
    await disposeEpoch(epoch) // 候选失败/取消：释放候选 scope
    throw e
  }
}
function retireEpoch(epoch) {
  if (!epoch || epoch.disposed === true) return
  epoch.retiring = true
  if (epoch.leases === 0) { void disposeEpoch(epoch).catch((e) => host.errors.push(String(e))) }
}
async function switchAgent(agent, variantId, opts = {}) {
  if (agent.disposing) throw new Error('agent disposing: no new switch')
  const targetVersion = agent.effectiveVersion // 不可变快照
  const localCtl = new AbortController()
  if (opts.signal) {
    if (opts.signal.aborted) localCtl.abort()
    else opts.signal.addEventListener('abort', () => localCtl.abort(), { once: true })
  }
  agent.candidates.add(localCtl)
  try {
    const epoch = await buildEpoch(agent, variantId, { ...opts, signal: localCtl.signal })
    if (agent.disposing || agent.disposed || localCtl.signal.aborted) { await disposeEpoch(epoch); throw new Error('aborted before commit') }
    const old = agent.applied ? agent.applied.epoch : null
    agent.applied = { version: targetVersion, variantId, epoch }
    if (old) retireEpoch(old)
    return agent.applied
  } finally {
    agent.candidates.delete(localCtl)
  }
}
function newAgent(name) {
  const key = {}
  const sc = createScope(host.root, key)
  const agent = { name, key, scopeKey: key, scope: sc, effectiveVersion: 1, applied: null, disposed: false, disposing: false, releasing: false, releasePromise: null, model: 'model-X', epochsAll: [], candidates: new Set() }
  host.tools.effect(sc.ctx, (l) => l.items.insert('lifetime-tool', { tag: 'lifetime', scopeKey: key }), { label: 'life:tool' })
  return agent
}
function waitLeases(epoch) {
  if (epoch.leases === 0) return Promise.resolve()
  return new Promise((r) => epoch.leaseWaiters.push(r))
}
function beginRead(agent) {
  if (agent.disposing || agent.disposed) throw new Error('agent disposing/released: new read not admitted')
  const epoch = agent.applied.epoch
  epoch.leases++
  let released = false
  return {
    view: [epoch.key, agent.scopeKey],
    epoch,
    release: async () => {
      if (released) return
      released = true
      epoch.leases--
      if (epoch.leases === 0) {
        for (const w of epoch.leaseWaiters.splice(0)) w()
        if (epoch.retiring && epoch.disposed !== true) await disposeEpoch(epoch)
      }
    },
  }
}
async function releaseAgent(agent) {
  if (agent.releasing) return agent.releasePromise
  agent.disposing = true
  agent.releasing = true
  agent.releasePromise = (async () => {
    // 1) 关闭新操作准入（beginRead/switchAgent 已检查 disposing）并取消进行中的候选
    for (const c of agent.candidates) c.abort(new Error('agent disposed'))
    // 2) 等待已有读取租约完成（旧 epoch 的贡献在租约完成前保持可读）
    while (true) {
      const busy = agent.epochsAll.filter((e) => e.leases > 0 && e.disposed !== true)
      if (!busy.length) break
      await Promise.all(busy.map(waitLeases))
    }
    // 3) 释放 epoch（此时无租约）后才释放长期 Agent scope（避免连带提前清掉仍有租约的 epoch）
    for (const e of agent.epochsAll) { if (e.disposed !== true) await disposeEpoch(e) }
    await agent.scope.dispose()
    agent.disposed = true
    agent.releasing = false
  })()
  return agent.releasePromise
}
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms))
const viewOf = (agent) => [agent.applied.epoch.key, agent.scopeKey]
const withTimeout = (p, ms = 800) => Promise.race([
  p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, e })),
  new Promise((r) => setTimeout(() => r({ ok: false, e: new Error('timeout ' + ms + 'ms') }), ms)),
])
function planLayersEmpty(table, key) { return ![...mergedNames(table, [key]).keys()].some((k) => k.startsWith('context:')) }

// ---------------- setup ----------------
const { Loader } = await import(MOD + '@deepseek-ai/cordis-plugin-loader/lib/index.js')
const root = new Context()
root.baseUrl = 'file:///D:/dsh-plugins/dsh-scope-switch/prototype/'
const loaderFiber = root.plugin(Loader, { baseUrl: root.baseUrl })
await loaderFiber.ready
let probeHostCtx
root.plugin({ name: 'probe-host', inject: ['loader'], apply(ctx) { probeHostCtx = ctx } })
for (let i = 0; i < 100 && !probeHostCtx; i++) await new Promise((r) => setTimeout(r, 5))
if (!probeHostCtx) throw new Error('probe-host ctx not ready')
host.root = probeHostCtx
host.registry = new AgentPresetRegistry(probeHostCtx, { default: 'base', selectedDefault: undefined })
console.log('setup: loader + registry constructed; baseUrl =', root.baseUrl)

// ===== S1 组成初始化与卸载 =====
{
  const scen = 'S1'
  const a = newAgent('a1')
  await switchAgent(a, 'base')
  const e1 = a.applied.epoch
  check(scen, 'base 挂载后 fixture A/B 的 apply 各 1 次', host.appliedPlugins.filter((x) => x.tag === 'A').length === 1 && host.appliedPlugins.filter((x) => x.tag === 'B').length === 1)
  const t1 = mergedNames(host.tools, viewOf(a))
  check(scen, 'view 同时见 lifetime-tool + A-tool + B-tool', t1.has('lifetime-tool') && t1.has('A-tool') && t1.has('B-tool'), [...t1.keys()].join(','))
  const p1 = mergedNames(host.prompts, viewOf(a))
  check(scen, 'epoch 初始化 prompt(context:A) 只在 epoch 层（agentKey 链上没有）', p1.has('context:A') && p1.get('context:A').epochKey === e1.key && !mergedNames(host.prompts, [a.scopeKey]).has('context:A'))
  check(scen, 'provider 调用记录：A/B 各 1 次且 epochKey 正确', host.providerCalls.filter((c) => c.epochKey === e1.key && c.tag === 'A').length === 1 && host.providerCalls.filter((c) => c.epochKey === e1.key && c.tag === 'B').length === 1)
  check(scen, '长期 Agent 对象字段未被替换（model 仍为 model-X；Session/收件箱未在此验证）', a.model === 'model-X')
  await switchAgent(a, 'off')
  const e2 = a.applied.epoch
  await tick()
  const t2 = mergedNames(host.tools, viewOf(a))
  check(scen, '切 off 后 B-tool 不在 view、A-tool 在', !t2.has('B-tool') && t2.has('A-tool'))
  const p2 = mergedNames(host.prompts, viewOf(a))
  check(scen, 'off 后 context:B 不在 view、context:A 来自新 epoch', p2.has('context:A') && p2.get('context:A').epochKey === e2.key && !p2.has('context:B'))
  check(scen, '旧 epoch1 已 dispose（真实 cordis scope）', e1.disposed === true && host.cleanedEpochs.includes(e1.id))
  check(scen, 'off epoch 只调 A 的 provider（不调 B）', host.providerCalls.filter((c) => c.epochKey === e2.key).map((c) => c.tag).join(',') === 'A')
  check(scen, 'provider 注册 epoch 层 prompt 后旧 epoch dispose 不残留（按 e1 读不到 context:A）', !mergedNames(host.prompts, [e1.key]).has('context:A'))
}

// ===== S2 双向切换（开→关→开） =====
{
  const scen = 'S2'
  const a = newAgent('a2')
  await switchAgent(a, 'base')
  const e1 = a.applied.epoch
  await switchAgent(a, 'off')
  const e2 = a.applied.epoch
  await switchAgent(a, 'base')
  const e3 = a.applied.epoch
  await tick()
  const p3 = mergedNames(host.prompts, viewOf(a))
  check(scen, '关→开后 B provider 重新初始化（epoch3 调 A/B 各 1 次）', host.providerCalls.filter((c) => c.epochKey === e3.key).map((c) => c.tag).sort().join(',') === 'A,B')
  check(scen, '关→开后 view 里 context:A/B 的 epochKey 是新 epoch3（无旧残留）', p3.get('context:A')?.epochKey === e3.key && p3.get('context:B')?.epochKey === e3.key)
  check(scen, '旧 epoch e1/e2 各 dispose 一次', e1.disposed === true && e2.disposed === true && host.cleanedEpochs.filter((x) => x === e1.id || x === e2.id).length === 2)
  check(scen, '每次 epoch 的 provider 调用次数：e1=A,B; e2=A; e3=A,B', host.providerCalls.filter((c) => c.epochKey === e1.key).map((c) => c.tag).sort().join(',') === 'A,B' && host.providerCalls.filter((c) => c.epochKey === e2.key).map((c) => c.tag).sort().join(',') === 'A' && host.providerCalls.filter((c) => c.epochKey === e3.key).map((c) => c.tag).sort().join(',') === 'A,B')
  check(scen, '新 epoch 重新初始化后同名 prompt 只出现一次（Map 唯一条目）', [...p3.keys()].filter((k) => k === 'context:A').length === 1)
}

// ===== S3 provider 隔离 / 长期监听 / 错误归属拦截（owner 与 实际写入） =====
{
  const scen = 'S3'
  const a = newAgent('a3')
  await switchAgent(a, 'off') // off：只有 A 的 provider
  const e1 = a.applied.epoch
  check(scen, 'off composition 只调当前 generation 的 provider（A，不调 B）', host.providerCalls.filter((c) => c.epochKey === e1.key).map((c) => c.tag).join(',') === 'A')
  let lifetimeHits = 0
  a.scope.ctx.on('probe/ping', () => { lifetimeHits++; host.ping.lifetime = lifetimeHits })
  const dispatchesBefore = host.candidateDispatches ?? 0
  const aBefore = host.ping.A ?? 0
  await switchAgent(a, 'base')
  check(scen, '候选构建期间实际发出 probe/ping（build 内分发计数增加）', (host.candidateDispatches ?? 0) > dispatchesBefore, 'dispatches=' + host.candidateDispatches)
  check(scen, '按 epoch scope 分发：generation 标签监听者收到（事件真送达），长期(agent key)监听者不被误触发', (host.ping.A ?? 0) > aBefore && lifetimeHits === 0, 'A=' + host.ping.A + ' lifetimeHits=' + lifetimeHits)
  // 负对照 1：provider 登记在长期 agent.ctx（错误 owner）
  host.currentAgentKey = a.scopeKey
  let err = null
  try { await switchAgent(a, 'bad') } catch (e) { err = e }
  check(scen, 'provider 登记在长期 agent.ctx 时 build 报告失败（reject）', err !== null && /provider registered outside any generation/.test(String(err && err.message)), err ? err.message.slice(0, 80) : 'no error')
  const bi = host.providers.findIndex((p) => p.tag === 'BAD')
  if (bi >= 0) host.providers.splice(bi, 1)
  check(scen, '错误 provider 未污染 applied（仍为上一个已提交 epoch）', a.applied && a.applied.variantId === 'base')
  // 负对照 2：owner 正确但把 prompt 写进长期 agent scope → build 必须检查实际写入并拒绝
  let leakErr = null
  try { await switchAgent(a, 'leak') } catch (e) { leakErr = e }
  check(scen, 'provider owner 正确但写进长期 agent scope → build 拒绝', leakErr !== null && /wrote into long-term agent scope/.test(String(leakErr && leakErr.message)), leakErr ? leakErr.message.slice(0, 80) : 'no error')
  check(scen, '（对照）该写入确实留在长期层 → 证明抓到的是实际写入，不只是 owner 检查', mergedNames(host.prompts, [a.scopeKey]).has('leak:prompt'))
  check(scen, '拒绝后 applied 仍为 base', a.applied.variantId === 'base')
  await a.scope.dispose() // 清理该测试 agent 的长期层残留（含 leak:prompt / lifetime 工具）
}

// ===== S4 提交与版本 =====
{
  const scen = 'S4'
  const a = newAgent('a4')
  await switchAgent(a, 'base')
  const e1 = a.applied.epoch
  a.effectiveVersion = 1
  let releaseHang
  const hang = new Promise((r) => { releaseHang = r })
  const buildP = switchAgent(a, 'off', { hang })
  await tick()
  a.effectiveVersion = 2
  releaseHang()
  await buildP
  const e2 = a.applied.epoch
  check(scen, '构建 v1 期间保存 v2 → 先提交 v1（applied.version === 1，不是 2）', a.applied.version === 1 && a.applied.variantId === 'off')
  check(scen, '提交后仍需重建（applied.version !== effectiveVersion）', a.applied.version !== a.effectiveVersion)
  await switchAgent(a, 'off')
  await tick()
  check(scen, '下一轮再提交 v2', a.applied.version === 2 && a.applied.variantId === 'off' && host.cleanedEpochs.includes(e2.id))
  const e3 = a.applied.epoch
  let failed = null
  try { await switchAgent(a, 'base', { failAfterProviders: true }) } catch (e) { failed = e }
  check(scen, '候选构建失败 → 抛错', failed !== null)
  check(scen, '失败后 applied 仍是旧 epoch e3', a.applied.epoch === e3 && e3.disposed === false)
  const e2failed = host.providerCalls.filter((c) => c.agent === 'a4' && c.epochKey !== e1.key && c.epochKey !== e2.key && c.epochKey !== e3.key)
  check(scen, '失败候选的 provider 已执行、其 epoch scope 已 dispose（按该 key 读不到 context:）', e2failed.length >= 1 && e2failed.every((c) => planLayersEmpty(host.prompts, c.epochKey)))
  // (c) 候选取消：不预先放行 hang；signal 必须让候选等待退出；迟到的 continuation 不能提交
  const turnCtl = new AbortController()
  const extCtl = new AbortController()
  let releaseHang2
  const hang2 = new Promise((r) => { releaseHang2 = r })
  const p2 = switchAgent(a, 'base', { hang: hang2, signal: extCtl.signal, turnSignal: turnCtl.signal })
  await tick()
  extCtl.abort()
  const r2 = await withTimeout(p2, 500)
  check(scen, '候选取消只 abort signal 即生效（不手动解除 hang）', r2.ok === false && /candidate aborted/.test(String(r2.e && r2.e.message)), r2.ok ? 'resolved' : (r2.e && r2.e.message))
  check(scen, '回合控制器未被取消', turnCtl.signal.aborted === false)
  const turnCand = a.epochsAll[a.epochsAll.length - 1]
  check(scen, '回合取消信号已接入被测候选（epoch.turnSignal === turnCtl.signal）且候选已释放', turnCand.turnSignal === turnCtl.signal && turnCand.disposed === true)
  check(scen, '取消后 applied 仍为 e3（未撤销已提交 epoch）', a.applied.epoch === e3 && e3.disposed === false)
  const cancelledCalls = host.providerCalls.filter((c) => c.agent === 'a4' && c.signal && c.signal.aborted === true)
  check(scen, 'signal 已传给 provider（取消候选的 provider 调用带 aborted signal）', cancelledCalls.length >= 2)
  releaseHang2() // 迟到的 continuation
  await tick(30)
  check(scen, '迟到的 continuation 不能提交（applied 仍 e3，无新 epoch 提交）', a.applied.epoch === e3)
  // (d) Agent 构建期间销毁（候选取消 + 释放，无未处理拒绝）
  let releaseHang3
  const hang3 = new Promise((r) => { releaseHang3 = r })
  const a5 = newAgent('a5')
  await switchAgent(a5, 'base')
  const p3 = switchAgent(a5, 'off', { hang: hang3 })
  await tick()
  a5.disposed = true
  await releaseAgent(a5)
  const r3 = await withTimeout(p3, 500)
  check(scen, '构建中 Agent 销毁 → 候选被取消/释放，无未处理拒绝', r3.ok === false && unhandled === 0)
  check(scen, '销毁后 applied 未更新为候选', a5.applied.variantId === 'base')
}

// ===== S5 读取租约与回收（harness holders） =====
{
  const scen = 'S5'
  const x = newAgent('x5'), y = newAgent('y5')
  await switchAgent(x, 's5')
  await switchAgent(y, 's5')
  const gS5 = host.gens.get('s5')
  check(scen, '两 Agent 共享同一 generation（harness holders=2）', gS5.holders === 2)
  await releaseAgent(x)
  check(scen, '释放一个 Agent 不销毁共享 generation（harness holders=1）', gS5.holders === 1 && gS5.retired === false)
  check(scen, '共享 generation 的 fixture 清理未发生（A 的 generation 层还在）', !host.cleanups.some((c) => c.tag === 'A' && c.genKey === gS5.key))
  const lease = beginRead(y)
  const oldEpoch = y.applied.epoch
  await switchAgent(y, 'off')
  check(scen, '异步读取跨提交点：旧 epoch 在租约未释放前不被销毁', oldEpoch.disposed === false && oldEpoch.leases === 1)
  await lease.release()
  check(scen, '租约释放后旧 epoch 才销毁', oldEpoch.disposed === true)
  const t = newAgent('t5')
  await switchAgent(t, 's5b')
  const gB = host.gens.get('s5b')
  const rd = beginRead(t)
  gB.holders++
  requestUnregister('s5b')
  await tick()
  check(scen, '定义注销但仍有读取租约 → generation 不清理（retired 未置位）', gB.retired === false, 'holders=' + gB.holders)
  await rd.release()
  gB.holders--
  await tick()
  check(scen, '释放读租约后仍有绑定 epoch → generation 暂留', gB.retired === false)
  await releaseAgent(t)
  await tick()
  check(scen, '最后一个持有者释放后才清理（unregister 完成）', gB.retired === true)
  const a6 = newAgent('a6')
  await switchAgent(a6, 'base')
  const eOld = a6.applied.epoch
  const leakLease = beginRead(a6)
  a6.effectiveVersion = 2
  await switchAgent(a6, 'off')
  check(scen, '负对照：未释放读取租约时旧 epoch 仍存活（若忽略租约就 dispose 会在此抓到）', eOld.disposed === false && eOld.leases === 1)
  await leakLease.release()
  check(scen, '负对照释放后旧 epoch 被清理', eOld.disposed === true)
}

// ===== S6 旧 epoch 清理失败 =====
{
  const scen = 'S6'
  const a = newAgent('a6b')
  await switchAgent(a, 'base')
  const eOld = a.applied.epoch
  eOld.failNextDispose = 1
  await switchAgent(a, 'off')
  await tick()
  const eNew = a.applied.epoch
  check(scen, '清理失败只报告错误，不回滚已提交指针（applied = 新 epoch）', a.applied.epoch === eNew && a.applied.epoch !== eOld)
  check(scen, '有限重试（1 次失败后成功 dispose）', host.cleanupFailures.some((f) => f.epoch === eOld.id) && eOld.disposed === true)
  check(scen, '重试成功后资源释放记录在 cleanedEpochs', host.cleanedEpochs.includes(eOld.id))
  const e2 = a.applied.epoch
  e2.failNextDispose = 99
  await switchAgent(a, 'base')
  await tick()
  check(scen, '清理持续失败：进入 failedCleanups 并有明确错误（不静默）', host.failedCleanups.some((f) => f.epoch === e2.id && /injected cleanup failure/.test(f.err)))
}

// ===== S7 Agent 销毁 vs 读取租约（回归） =====
{
  const scen = 'S7'
  const a = newAgent('a7')
  await switchAgent(a, 'base')
  const e = a.applied.epoch
  const lease = beginRead(a)
  let done = false
  const rp = releaseAgent(a).then(() => { done = true })
  await tick(30)
  check(scen, '有未释放读取租约时销毁不完成（仍在等待）', done === false && a.releasing === true)
  check(scen, '等待期间旧 epoch 的贡献仍可读（lease.view 里 context:A 仍来自 e）', mergedNames(host.prompts, lease.view).get('context:A')?.epochKey === e.key)
  check(scen, '等待期间 epoch 未 dispose', e.disposed === false)
  let blocked = null
  try { beginRead(a) } catch (err) { blocked = err }
  check(scen, '销毁开始后新读取被拒（准入关闭）', blocked !== null && /not admitted/.test(String(blocked.message)))
  await lease.release()
  const rr = await withTimeout(rp, 1000)
  check(scen, '租约释放后销毁完成：epoch dispose + 长期 scope dispose', rr.ok === true && done === true && e.disposed === true && a.disposed === true)
  check(scen, '销毁完成后旧 epoch 贡献不可见（按 e 读不到 context:A）', !mergedNames(host.prompts, [e.key]).has('context:A'))
}

// ===== S8 清理失败/重复/并发 与 generation 引用 =====
{
  const scen = 'S8'
  const a = newAgent('a8')
  await switchAgent(a, 'base')
  const e = a.applied.epoch
  const g = host.gens.get('base')
  const before = g.holders
  e.failNextDispose = 99
  const r1 = await disposeEpoch(e)
  check(scen, '清理 3 次全失败 → disposeEpoch 返回 false 且状态 failed', r1 === false && e.disposed === 'failed')
  check(scen, '失败后 generation 引用不交还（holders 不变）', g.holders === before, `holders=${g.holders} before=${before}`)
  await disposeEpoch(e)
  check(scen, '重复失败调用仍不交还引用、不重复扣减', g.holders === before)
  check(scen, '（对照）失败时 epoch 的 prompt 仍在（资源尚未释放）', mergedNames(host.prompts, [e.key]).has('context:A'))
  e.failNextDispose = 0
  const ok = await disposeEpoch(e)
  check(scen, '之后清理成功才交还一次引用（holders -1）', ok === true && g.holders === before - 1)
  await disposeEpoch(e)
  check(scen, '已成功 epoch 再调用不重复减引用', g.holders === before - 1)
  // 并发共享同一清理任务
  const b = newAgent('a8b')
  await switchAgent(b, 'base')
  const e2 = b.applied.epoch
  const before2 = g.holders
  const [c1, c2] = await Promise.all([disposeEpoch(e2), disposeEpoch(e2)])
  check(scen, '并发 disposeEpoch 共享同一任务：都返回成功、holders 只减一次', c1 === true && c2 === true && g.holders === before2 - 1)
  check(scen, '并发清理后 epoch 注册已不存在（按 e2 读不到 context:A）', !mergedNames(host.prompts, [e2.key]).has('context:A'))
}

// ===== S9 真实 registry 引用计数（mount / acquireScope / unregister） =====
{
  const scen = 'S9'
  const id = 'rc-s9'
  const unreg = await host.registry.register({ id, name: id, order: 9999, plugins: [{ id: 'row-a', name: './fixture-a.mjs' }, { id: 'row-b', name: './fixture-b.mjs' }] })
  const gen = host.registry.definitions.get(id).generation
  const key = gen.key
  const s1 = createScope(host.root, {}), s2 = createScope(host.root, {})
  await host.registry.mount(s1.ctx, id)
  await host.registry.mount(s2.ctx, id)
  check(scen, '真实 mount：两个绑定后 generation.users = 2', gen.users === 2, 'users=' + gen.users)
  const lease = await host.registry.acquireScope(id)
  check(scen, '真实 acquireScope：users = 3', gen.users === 3, 'users=' + gen.users)
  const cleanCount = () => host.cleanups.filter((c) => c.genKey === key)
  const beforeA = cleanCount().filter((c) => c.tag === 'A').length
  const beforeB = cleanCount().filter((c) => c.tag === 'B').length
  await unreg() // 先注销定义（retired）——读租约仍持有
  check(scen, '定义已注销但读租约仍在：generation 未清理（A/B cleanup 未发生）', gen.retired === true && cleanCount().filter((c) => c.tag === 'A').length === beforeA && cleanCount().filter((c) => c.tag === 'B').length === beforeB)
  await s1.dispose()
  check(scen, '释放第一个绑定：users 3→2，仍不清理', gen.users === 2 && cleanCount().filter((c) => c.tag === 'A').length === beforeA)
  await s2.dispose()
  check(scen, '释放第二个绑定：users 2→1，仍不清理', gen.users === 1 && cleanCount().filter((c) => c.tag === 'A').length === beforeA)
  await lease[Symbol.asyncDispose]()
  check(scen, '释放最后读租约：users 0 → 清理，A/B 各清理一次', gen.users === 0 && cleanCount().filter((c) => c.tag === 'A').length === beforeA + 1 && cleanCount().filter((c) => c.tag === 'B').length === beforeB + 1)
}

// ---------------- teardown ----------------
for (const e of host.epochsAll) { e.failNextDispose = 0; if (e.disposed !== true) { e.retiring = true; e.leases = 0; await disposeEpoch(e) } }
for (const g of host.gens.values()) { g.retireRequested = true; maybeRetire(g) }
await tick(200)

// ---------------- summary ----------------
const fails = results.filter((r) => !r.ok)
const unexpectedCleanupFailures = host.cleanupFailures.filter((f) => !f.injected)
const injectedFailures = host.cleanupFailures.length - unexpectedCleanupFailures.length
const exitFail = fails.length > 0 || unhandled > 0 || host.errors.length > 0 || unexpectedCleanupFailures.length > 0
console.log(`\nSUMMARY total=${results.length} pass=${results.length - fails.length} fail=${fails.length} unhandledRejection=${unhandled} unexpectedCleanupFailures=${unexpectedCleanupFailures.length} injectedCleanupFailures=${injectedFailures} failedCleanups(injected/expected)=${host.failedCleanups.length} hostErrors=${host.errors.length}`)
if (fails.length) for (const f of fails) console.log('  FAILED:', f.scen, f.name, '—', f.detail ?? '')
if (host.errors.length) for (const e of host.errors) console.log('  HOST_ERROR:', e)
process.exitCode = exitFail ? 1 : 0


