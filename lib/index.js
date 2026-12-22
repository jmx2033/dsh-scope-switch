// dsh-scope-switch 宿主侧入口：服务 + HTTP 路由（agentPresets 钩子/宿主补丁阶段再接）
import { ScopeConfigStore, defaultDir } from './config.js'
import fs from 'node:fs'
import { join as pathJoin, dirname as pathDirname } from 'node:path'
import { effectiveFor, isGateId, resolveHostOff, resolveOffRows } from './policy.js'
import { randomUUID } from 'node:crypto'

export const ROUTE_BASE = '/plugins/dsh-scope-switch'

const normalizeLayer = (layer) => {
  const on = new Set((layer?.on ?? []).filter((x) => typeof x === 'string'))
  const off = (layer?.off ?? []).filter((x) => typeof x === 'string' && !on.has(x))
  return { off, on: [...on] }
}
const isStrArr = (a) => Array.isArray(a) && a.every((x) => typeof x === 'string')

export function createScopeSwitchService(opts = {}) {
  // 进程级 epoch（不持久化，重启即新）；客户端用它重置 seq 游标
  const epoch = randomUUID()
  // host 保存串行队列（写→reconcile→事件，不被下一 host 保存打断）
  let hostOpTail = Promise.resolve()
  const withHostOpLock = (fn) => {
    const run = hostOpTail.then(fn, fn)
    hostOpTail = run.catch(() => {})
    return run
  }
  let pendingHostSave = null
  let lastRuntime = null
  const store = new ScopeConfigStore(opts.dir ?? defaultDir(), { emit: (ev) => {
    // epoch 统一注入（含普通 save/update/rollback 事件）；service epoch 是权威，调用方不可覆盖
    if (ev && typeof ev === 'object') ev.epoch = epoch
    if (opts.emit) opts.emit(ev)
  } })
  return {
    store,
    epoch,
    withHostOpLock,
    get pendingHostSave() { return pendingHostSave },
    set pendingHostSave(v) { pendingHostSave = v },
    get lastRuntime() { return lastRuntime },
    set lastRuntime(v) { lastRuntime = v },
    readState: () => store.readState(),
    resolve: (args) => {
      const st = store.readState()
      const config = st.config ?? { workspaces: {}, sessions: {} }
      let workspaceId = args.workspaceId
      if (workspaceId === void 0 && args.sessionId !== void 0 && typeof opts.workspaceIdForSession === 'function') {
        try { workspaceId = opts.workspaceIdForSession(args.sessionId) } catch {}
      }
      const r = effectiveFor({ ...args, workspaceId, config })
      return { ...r, configVersion: st.config?.version ?? 0 }
    },
    save: (body, o = {}) => store.save(body, o),
    update: (mutator, o = {}) => store.update(mutator, o),
    writeLastGood: (cfg) => store.writeLastGood(cfg),
    /**
     * rollback 包装：整个 store.rollback（提交+差异事件）在 withHostOpLock 内；
     * host 节变化时 deferEmit 提交 → reconcile → 写 lastRuntime → 补发 effective-saved(host)+provisional-changed。
     */
    rollback: async (applyFn, o = {}) => {
      const run = async () => {
        const r = await store.rollback((v) => applyFn ? applyFn(v) : true, { ...o, deferEmit: true })
        if (!r.saved) return r
        const hasHost = (r.sections ?? []).includes('hostPlugins')
        const hasRows = (r.sections ?? []).includes('rows')
        if (!hasHost) {
          for (const section of r.sections ?? []) {
            opts.emit?.({ type: 'effective-saved', target: { kind: 'rollback', section }, version: r.version, seq: r.seq, epoch })
          }
          return r
        }
        const runtime = { version: r.version, seq: r.seq, changed: true, reconciled: false, needsRestart: false }
        const reconcile = typeof opts.reconcileProvisional === 'function' ? opts.reconcileProvisional : null
        if (reconcile === null) { runtime.needsRestart = true; runtime.restartReason = 'no-hmr' }
        else {
          pendingHostSave = (async () => {
            try {
              const rr0 = await reconcile()
              const rr = rr0?.restartReason ?? rr0?.pending?.[0]?.reason
              if (rr === void 0 && !rr0?.error) runtime.reconciled = true
              else if (rr0?.error) runtime.error = String(rr0.error)
              else { runtime.needsRestart = true; runtime.restartReason = rr }
              if (rr0?.warnings) runtime.warnings = rr0.warnings
            } catch (e) { runtime.error = String(e && e.message || e) }
          })()
          try { await pendingHostSave } finally { pendingHostSave = null }
        }
        lastRuntime = runtime
        for (const section of r.sections ?? []) opts.emit?.({ type: 'effective-saved', target: { kind: 'rollback', section }, version: r.version, seq: r.seq, epoch })
        const pcEv = { type: 'provisional-changed', version: r.version, seq: r.seq, epoch, runtime, provisional: {} }
        opts.emit?.(pcEv)
        sseBroadcast({ epoch }, pcEv) // rollback 的 provisional-changed 也推送 SSE 客户端
        return r
      }
      return withHostOpLock(run)
    },
    isGateId,
    /** 行清单提供者（宿主补丁阶段注入：compositionInventory 的 base 行） */
    listRows: opts.listRows ?? (() => []),
    /**
     * host 插件层 off（ownerKey 数组；6 格 fail-closed）。
     * opts.scopeStatus() 由 apply(ctx) 注入：{selectedKeys, selectedUnknown, loadedOwners, desiredOwners, allOwnedOwners, translate, warnings}
     */
    hostOffForSession: (sessionId) => {
      let status = {}
      if (typeof opts.scopeStatus === 'function') { try { status = opts.scopeStatus() ?? {} } catch { status = {} } }
      const { selectedUnknown = false, loadedOwners = [], desiredOwners = [], translate } = status
      // selectedUnknown（预热未完成 / pluginManager 尚未就绪）≠ 全部宿主包都关：
      // 未知期间不施加 host 屏蔽（baseOff 为空）；否则一次预热竞态会把全部工具/提示段/skill 一起屏蔽。
      const baseOff = selectedUnknown ? [] : [...loadedOwners, ...desiredOwners]
      const configUnavailable = typeof opts.configUnavailable === 'function' ? !!opts.configUnavailable() : false
      const ignoreScope = selectedUnknown || configUnavailable
      try {
        if (typeof sessionId !== 'string') return [...new Set(baseOff)].sort()
        const hp = store.readState().config?.hostPlugins
        let wsid
        if (typeof opts.workspaceIdForSession === 'function') { try { wsid = opts.workspaceIdForSession(sessionId) } catch {} }
        const ws = wsid === void 0 ? undefined : hp?.workspaces?.[wsid]
        const sess = hp?.sessions?.[sessionId]
        const off = resolveHostOff({ baseOff, workspace: ws, session: sess, translate, ignoreScope })
        return [...new Set(off)].sort()
      } catch {
        return [...new Set(baseOff)].sort()
      }
    },
    /** host 插件层完整状态（/state 用；含 desired/loaded/pending/warnings） */
    hostState: (sessionId, workspaceId) => {
      let status = {}
      if (typeof opts.scopeStatus === 'function') { try { status = opts.scopeStatus() ?? {} } catch { status = {} } }
      const { selectedUnknown = false, desired = [], loaded = [], selectedKeys = [], warnings = [] } = status
      // 同 hostOffForSession：unknown 期间不把全部 owner 当 off
      let baseOff = selectedUnknown ? [] : [...(status.loadedOwners ?? []), ...(status.desiredOwners ?? [])]
      const configUnavailable = typeof opts.configUnavailable === 'function' ? !!opts.configUnavailable() : false
      const ignoreScope = selectedUnknown || configUnavailable
      let ws = undefined, sess = undefined
      try {
        const hp = store.readState().config?.hostPlugins
        ws = workspaceId === void 0 ? undefined : hp?.workspaces?.[workspaceId]
        sess = sessionId === void 0 ? undefined : hp?.sessions?.[sessionId]
      } catch {}
      const T = (x) => typeof status.translate === 'function' ? status.translate(x) : [x]
      const offOf = (layer) => (layer?.off ?? []).flatMap(T)
      const onOf = (layer) => (layer?.on ?? []).flatMap(T)
      // workspace 面板 inheritedOff = baseOff（不含该 workspace 自身 off/on）；session 面板 = (baseOff∪T(ws.off))−T(ws.on)
      // 分层覆盖：先 workspace（继承 + ws.off − ws.on），再 session（+ sess.off − sess.on）；
      // session 层后算，故 session.off 能覆盖 workspace.on（不能把所有 on 一次性减掉）。
      const wsEff = [...new Set([...baseOff, ...(ignoreScope ? [] : offOf(ws))].filter((x) => !(ignoreScope ? false : onOf(ws).includes(x))))]
      const effectiveOff = [...new Set([...wsEff, ...(ignoreScope ? [] : offOf(sess))].filter((x) => !(ignoreScope ? false : onOf(sess).includes(x))))].sort()
      const inheritedOff = [...new Set(ignoreScope ? baseOff : (sessionId === void 0 ? baseOff : wsEff))].sort()
      return {
        selected: selectedKeys,
        desired: [...new Set(desired)].sort(),
        loaded: [...new Set(loaded)].sort(),
        pendingLoad: [...new Set(desired.filter((x) => !loaded.includes(x)))].sort(),
        pendingRemoval: [...new Set(loaded.filter((x) => !desired.includes(x)))].sort(),
        inheritedOff, effectiveOff, ignoreScope, warnings: [...new Set(warnings)],
      }
    },
    /** host 插件行清单（设置→插件/已安装同源 bundle；apply 注入） */
    scopeRemovingNow: opts.scopeRemovingNow ?? (() => false),
    /** 强制重新预热 host bundle 选择（scopeStatusCache 失效入口；旧值保留到新结果到达） */
    invalidateScopeStatus: opts.invalidateScopeStatus ?? (() => {}),
    /** 候选归一层（apply 注入）：/state 与 /allow-bundle 的唯一消费入口，返回统一行（含 userAllowable） */
    getPluginManager: opts.getPluginManager ?? (() => undefined),
    candidateRows: opts.candidateRows ?? (async () => []),
    listHostPlugins: opts.listHostPlugins ?? (async () => []),
    /** 宿主注入：bundleKey → ownerKey 映射表（调试/UI 展示） */
    ownerKeys: opts.ownerKeys ?? (() => ({})),
    /** 宿主注入：保存后热重组 provisional（返回 {restartReason?, pending?, warnings?, error?}）；无则 needsRestart */
    reconcileProvisional: opts.reconcileProvisional,
    /** 宿主注入：SSE 同源围栏（返回 401/403/undefined） */
    sseFence: opts.sseFence,
    /** 手动补发 effective-saved（deferEmit 保存后由 handler 调用） */
    emitEffectiveSaved: (ev) => { try { opts.emit?.({ ...ev, epoch }) } catch {} },
    /** 清掉某 bundle 在所有 workspace/session 的 off/on（plugin-manager removeBundle 调用） */
    dropBundleEverywhere: (name) => store.update((cur) => {
      const hp = cur.hostPlugins ?? { workspaces: {}, sessions: {} }
      const strip = (rows) => Object.fromEntries(Object.entries(rows ?? {}).map(([k, layer]) => [k, { off: (layer?.off ?? []).filter((x) => x !== name), on: (layer?.on ?? []).filter((x) => x !== name) }]))
      return { workspaces: cur.workspaces, sessions: cur.sessions, hostPlugins: { workspaces: strip(hp.workspaces), sessions: strip(hp.sessions) } }
    }, { target: { kind: 'bundle', id: name, section: 'hostPlugins' } }),
    /** sessionId → workspaceId（apply 注入 workspaceRegistry 查表；GET /state 的 session 面板也用它补工作区层） */
    workspaceIdOfSession: (sessionId) => {
      try { return typeof opts.workspaceIdForSession === 'function' ? opts.workspaceIdForSession(sessionId) : undefined } catch { return undefined }
    },
  }
}

function json(res, code, obj) {
  res.statusCode = code
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(obj))
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = ''
    req.on('data', (c) => { s += c; if (s.length > 1e6) reject(new Error('body too large')) })
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}) } catch { reject(new Error('invalid JSON body')) } })
    req.on('error', reject)
  })
}
// allowlist 写队列：串行 read-modify-write，失败后仍释放（finally）
let allowWriteQueue = Promise.resolve()
const allowWarned = new Set()
async function allowBundle(home, name, logger, svc) {
  const file = pathJoin(home, 'plugin-scope', 'scope-safe-bundles.json')
  return new Promise((resolve) => {
    const task = allowWriteQueue.then(async () => {
      let bundles = []
      try {
        const raw = fs.readFileSync(file, 'utf8')
        const parsed = JSON.parse(raw)
        if (!Array.isArray(parsed?.bundles) || !parsed.bundles.every((x) => typeof x === 'string')) throw new Error('bad-format')
        bundles = [...parsed.bundles]
      } catch (e) {
        if (e && e.code !== 'ENOENT') {
          if (!allowWarned.has(file)) { allowWarned.add(file); try { logger?.warn?.('[dsh-scope-switch] scope-safe-bundles.json invalid, treating as empty') } catch {} }
        }
        bundles = []
      }
      if (!bundles.includes(name)) bundles.push(name)
      const tmp = file + '.tmp-' + randomUUID()
      try {
        fs.mkdirSync(pathDirname(file), { recursive: true })
        const fd = fs.openSync(tmp, 'w')
        try { fs.writeFileSync(fd, JSON.stringify({ bundles }, null, 2)); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
        fs.renameSync(tmp, file)
      } catch (e) {
        try { fs.unlinkSync(tmp) } catch {}
        return { saved: false, error: 'write-failed', code: 500 }
      }
      try {
        const pm = svc?.getPluginManager?.()
        if (pm && typeof pm.invalidateScopeCache === 'function') pm.invalidateScopeCache()
      } catch {}
      return { saved: true, bundles }
    })
    allowWriteQueue = task.catch(() => {})
    task.then(resolve, (e) => resolve({ saved: false, error: 'write-failed', code: 500 }))
  })
}

const STEP_TO_CODE = { corrupt: 409, lock: 409, input: 400, schema: 400, read: 409, hwm: 500, config: 500, backup: 500 }

/** SSE 客户端集合（每个元素是 res）；由 apply(ctx) 注入 same-origin fence */
const sseClients = new Set()
function sseBroadcast(svc, ev) {
  const line = 'data: ' + JSON.stringify({ ...ev, epoch: svc.epoch }) + '\n\n'
  for (const res of sseClients) { try { res.write(line) } catch { sseClients.delete(res) } }
}
function sseHandler(svc, req, res, fence) {
  if (typeof fence === 'function') {
    let code
    try { code = fence(req) } catch (e) { code = 403 }
    if (code === 401 || code === 403) { res.statusCode = code; return res.end() }
  } else {
    // 严格同源：Origin 的协议/host/port 必须与「实际请求协议 + Host」一致。
    // 协议来源优先级：可信代理的 x-forwarded-proto > req.protocol > socket.encrypted；不能只从 Origin 自己取协议（否则跨 scheme 同 Host 获准）。
    const headers = req.headers ?? {}
    const host = headers.host
    const origin = headers.origin
    const accept = String(headers.accept ?? '')
    let sameOrigin = origin === void 0
    if (!sameOrigin && typeof origin === 'string' && typeof host === 'string') {
      try {
        const ou = new URL(origin)
        const xfp = headers['x-forwarded-proto']
        const proto = (typeof xfp === 'string' && xfp.length > 0 ? xfp.split(',')[0].trim()
          : typeof req.protocol === 'string' ? req.protocol
          : req.socket?.encrypted || req.secure ? 'https' : 'http').toLowerCase()
        const expectedProto = proto === 'https' || proto === 'https:' ? 'https:' : 'http:'
        const expected = expectedProto + '//' + host
        sameOrigin = ou.protocol === expectedProto && ou.origin === expected
      } catch { sameOrigin = false }
    } else if (!sameOrigin) sameOrigin = false
    if (!sameOrigin || !accept.includes('text/event-stream')) { res.statusCode = 403; return res.end() }
  }
  res.statusCode = 200
  res.setHeader('content-type', 'text/event-stream; charset=utf-8')
  res.setHeader('cache-control', 'no-cache')
  res.setHeader('connection', 'keep-alive')
  res.write('data: ' + JSON.stringify({ type: 'hello', epoch: svc.epoch, version: svc.readState().config?.version ?? 0, seq: svc.store.seq, provSeq: svc.lastRuntime?.seq ?? 0 }) + '\n\n')
  sseClients.add(res)
  const timer = setInterval(() => { try { res.write(': ping\n\n') } catch {} }, 15000)
  const done = () => { clearInterval(timer); sseClients.delete(res) }
  req.on('close', done); res.on('close', done)
}

/** 标准 (req,res) HTTP handler：GET /state、GET /events(SSE)、POST /apply、POST /dropBundleEverywhere */
export function createHttpHandler(svc, deps = {}) {
  return async (req, res) => {
    try {
      const url = new URL(req.url, 'http://local')
      if (req.method === 'GET' && url.pathname === ROUTE_BASE + '/events') {
        return sseHandler(svc, req, res, typeof svc.sseFence === 'function' ? svc.sseFence : undefined)
      }
      if (req.method === 'GET' && url.pathname === ROUTE_BASE + '/state') {
        // 保存进行中不返回「新 seq + 旧 lastRuntime」半态
        if (svc.pendingHostSave) { try { await svc.pendingHostSave } catch {} }
        const kind = url.searchParams.get('kind')
        const sessionId = url.searchParams.get('sessionId') || undefined
        let workspaceIdParam = url.searchParams.get('workspaceId') || undefined
        if (kind === 'session' && workspaceIdParam === undefined && sessionId !== undefined && typeof svc.workspaceIdOfSession === 'function') {
          try { workspaceIdParam = svc.workspaceIdOfSession(sessionId) } catch {}
        }
        if (kind !== 'workspace' && kind !== 'session') return json(res, 400, { error: 'kind must be workspace|session' })
        if (kind === 'workspace' && !workspaceIdParam) return json(res, 400, { error: 'workspaceId required' })
        if (kind === 'session' && !sessionId) return json(res, 400, { error: 'sessionId required' })
        const st = svc.readState()
        const config = st.config ?? { workspaces: {}, sessions: {} }
        const rows = (await Promise.resolve(svc.listRows())) ?? []
        const baseDisabled = rows.filter((r) => r && r.enabled === false).map((r) => r.id)
        const wsLayer = normalizeLayer(workspaceIdParam ? config.workspaces?.[workspaceIdParam] : undefined)
        const sessLayer = normalizeLayer(sessionId ? config.sessions?.[sessionId] : undefined)
        const layer = kind === 'session' ? sessLayer : wsLayer
        const wsForEffective = kind === 'session' && workspaceIdParam === undefined ? undefined : wsLayer
        const inheritedOff = kind === 'workspace' ? [...baseDisabled].sort() : resolveOffRows({ baseDisabled, workspace: wsForEffective })
        const effectiveOff = resolveOffRows({ baseDisabled, workspace: wsForEffective, session: kind === 'session' ? sessLayer : undefined })
let hostRows;
try {
  const cr = await Promise.resolve(svc.candidateRows?.());
  hostRows = Array.isArray(cr) ? cr : [];
} catch {
  hostRows = [{ id: '__scope-candidates-unavailable__', label: '插件状态不可用', selected: false, installed: false, provisionalEligible: false, userAllowable: false, eligibleReasons: ['scope-candidates-unavailable'] }];
}
        const hostLayer = normalizeLayer(kind === 'session' ? config.hostPlugins?.sessions?.[sessionId] : config.hostPlugins?.workspaces?.[workspaceIdParam])
        const hs = typeof svc.hostState === 'function' ? svc.hostState(sessionId, workspaceIdParam) : {}
        const warnings = []
        if (kind === 'session' && workspaceIdParam === undefined) warnings.push('session workspace not resolved: workspace layer not applied')
        return json(res, 200, {
          version: st.config?.version ?? 0,
          seq: svc.store.seq,
          epoch: svc.epoch,
          rows,
          baseDisabled,
          layer: { off: layer.off, on: layer.on },
          inherited: { off: inheritedOff },
          effectiveOff,
          host: {
            rows: hostRows,
            layer: { off: hostLayer.off, on: hostLayer.on },
            inheritedOff: hs.inheritedOff ?? [],
            effectiveOff: hs.effectiveOff ?? [],
            desired: hs.desired ?? [], loaded: hs.loaded ?? [],
            pendingLoad: hs.pendingLoad ?? [], pendingRemoval: hs.pendingRemoval ?? [],
  // G3：host.provisional 嵌套视图（设计 §3）；顶层字段保留兼容，不改 hostState 与 off 集合计算
  provisional: {
    desired: hs.desired ?? [], loaded: hs.loaded ?? [],
    pendingLoad: hs.pendingLoad ?? [], pendingRemoval: hs.pendingRemoval ?? [],
    unmappedEntries: Array.isArray(hs.warnings) ? hs.warnings.filter((w) => typeof w === "string" && /unmapped/i.test(w)) : [],
    version: svc.store.seq,
    seq: svc.lastRuntime?.seq ?? 0,
    lastRuntime: svc.lastRuntime ?? null,
  },
            selected: hs.selected ?? [], ownerKeys: typeof svc.ownerKeys === 'function' ? svc.ownerKeys() : {},
            warnings: [...new Set([...(hs.warnings ?? []), ...warnings])],
            version: svc.store.seq,
            seq: svc.lastRuntime?.seq ?? 0,
            lastRuntime: svc.lastRuntime ?? null,
          },
        })
      }
if (req.method === 'POST' && url.pathname === ROUTE_BASE + '/allow-bundle') {
  let home = null; try { if (typeof deps.getHome === 'function') home = deps.getHome() } catch { home = null };
if (typeof home !== 'string' || home === '') return json(res, 400, { error: 'profile-context-unavailable' });
    // v10 固定顺序：HOME → candidates → invalid-name → ...
    let rows;
    try { rows = await Promise.resolve(svc.candidateRows?.()); } catch { return json(res, 400, { error: 'scope-candidates-unavailable' }); }
    if (!Array.isArray(rows)) return json(res, 400, { error: 'scope-candidates-unavailable' });
    let body;
    try { body = await readBody(req) } catch { return json(res, 400, { error: 'invalid-name' }) }
    const name = body && body.name;
    if (typeof name !== 'string' || name === '') return json(res, 400, { error: 'invalid-name' });
  const row = rows.find((r) => r && r.id === name);
  if (!row) return json(res, 400, { error: 'unknown-bundle' });
  if (row.selected === true) return json(res, 400, { error: 'already-selected' });
  if (row.installed !== true) return json(res, 400, { error: 'not-installed' });
  if (row.selectedUnknown === true) return json(res, 400, { error: 'selected-unknown' });
  if (row.userAllowable !== true) return json(res, 400, { error: 'not-user-allowable', reasons: row.eligibleReasons });
  const out = await allowBundle(home, name, deps.logger, svc);
  if (!out.saved) return json(res, out.code ?? 500, { error: out.error });
  try { svc.invalidateScopeStatus?.() } catch {}
  return json(res, 200, { saved: true, name, bundles: out.bundles });
}

      if (req.method === 'POST' && url.pathname === ROUTE_BASE + '/dropBundleEverywhere') {
        let body
        try { body = await readBody(req) } catch (e) { return json(res, 400, { error: String(e && e.message || e) }) }
        const name = body?.name
        if (typeof name !== 'string' || name === '') return json(res, 400, { error: 'name required' })
        const out = typeof svc.dropBundleEverywhere === 'function' ? svc.dropBundleEverywhere(name) : { saved: false, error: 'dropBundleEverywhere unavailable' }
        if (!out.saved) return json(res, STEP_TO_CODE[out.step] ?? 409, { error: out.error || 'save failed', step: out.step ?? 'save' })
        return json(res, 200, { saved: true, version: out.version, seq: out.seq })
      }
      if (req.method === 'POST' && url.pathname === ROUTE_BASE + '/apply') {
        let body
        try { body = await readBody(req) } catch (e) { return json(res, 400, { error: String(e && e.message || e) }) }
        const kind = body?.kind
        const id = body?.id
        if ((kind !== 'workspace' && kind !== 'session') || typeof id !== 'string' || id === '') return json(res, 400, { error: 'bad request: kind and non-empty id required' })
        if (!isStrArr(body.off) || !isStrArr(body.on)) return json(res, 400, { error: 'bad request: off/on must be string arrays' })
        const section = body?.section === undefined ? 'rows' : body.section
        if (section !== 'rows' && section !== 'hostPlugins') return json(res, 400, { error: 'bad request: section must be rows|hostPlugins' })
        const layer = normalizeLayer({ off: body.off, on: body.on })
        const run = async () => {
          // plugin-manager 正在移除某 bundle 时，拒绝写入该 bundle 的令牌（409 removing）
          if (typeof svc.scopeRemovingNow === 'function' && section === 'hostPlugins') {
            const removing = [...layer.off, ...layer.on].filter((n) => { try { return svc.scopeRemovingNow(n) } catch { return false } })
            if (removing.length > 0) return { code: 409, body: { error: 'removing', removing: [...new Set(removing)] } }
          }
          const oldDesired = section === 'hostPlugins' && typeof svc.hostState === 'function' ? JSON.stringify(svc.hostState().desired) : null
          const out = svc.update((cur) => {
            const hp = cur.hostPlugins ?? { workspaces: {}, sessions: {} }
            if (section === 'hostPlugins') {
              return { workspaces: cur.workspaces, sessions: cur.sessions, hostPlugins: kind === 'workspace'
                ? { workspaces: { ...hp.workspaces, [id]: layer }, sessions: hp.sessions }
                : { workspaces: hp.workspaces, sessions: { ...hp.sessions, [id]: layer } } }
            }
            return { workspaces: kind === 'workspace' ? { ...cur.workspaces, [id]: layer } : cur.workspaces, sessions: kind === 'session' ? { ...cur.sessions, [id]: layer } : cur.sessions, hostPlugins: hp }
          }, { target: { kind, id, section }, epoch: svc.epoch, deferEmit: section === 'hostPlugins' })
          if (!out.saved) return { code: STEP_TO_CODE[out.step] ?? 409, body: { error: out.error || 'save failed', step: out.step ?? 'save' } }
          if (section !== 'hostPlugins') {
            sseBroadcast(svc, { type: 'agent-preset/effective-saved', version: out.version, seq: out.seq, target: { kind, id, section } })
            return { code: 200, body: { saved: true, version: out.version, seq: out.seq } }
          }
          // host 节：比较 desiredP 新旧决定是否 reconcile
          const target = { kind, id, section }
          const newDesired = typeof svc.hostState === 'function' ? JSON.stringify(svc.hostState().desired) : null
          const changed = oldDesired !== newDesired
          const runtime = { version: out.version, seq: out.seq, changed, reconciled: false, needsRestart: false }
          if (!changed) {
            svc.lastRuntime = runtime
            svc.emitEffectiveSaved({ version: out.version, seq: out.seq, target })
            sseBroadcast(svc, { type: 'host-plugins/effective-saved', version: out.version, seq: out.seq, target })
            return { code: 200, body: { saved: true, version: out.version, seq: out.seq, droppedStale: out.droppedStale, runtime } }
          }
          const reconcile = typeof svc.reconcileProvisional === 'function' ? svc.reconcileProvisional : null
          if (reconcile === null) { runtime.needsRestart = true; runtime.restartReason = 'no-hmr' }
          else {
            svc.pendingHostSave = (async () => {
              try {
                const r = await reconcile()
                const rr = r?.restartReason ?? r?.pending?.[0]?.reason
                if (rr === void 0 && !r?.error) { runtime.reconciled = true }
                else if (r?.error) { runtime.error = String(r.error) }
                else { runtime.needsRestart = true; runtime.restartReason = rr }
                if (r?.warnings) runtime.warnings = r.warnings
              } catch (e) { runtime.error = String(e && e.message || e) }
            })()
            try { await svc.pendingHostSave } finally { svc.pendingHostSave = null }
          }
          svc.lastRuntime = runtime
          svc.emitEffectiveSaved({ version: out.version, seq: out.seq, target })
          sseBroadcast(svc, { type: 'host-plugins/effective-saved', version: out.version, seq: out.seq, target })
          sseBroadcast(svc, { type: 'provisional-changed', version: out.version, seq: out.seq, runtime, provisional: typeof svc.hostState === 'function' ? svc.hostState(undefined, id) : {} })
          return { code: 200, body: { saved: true, version: out.version, seq: out.seq, droppedStale: out.droppedStale, runtime } }
        }
        const result = await svc.withHostOpLock(run)
        return json(res, result.code, result.body)
      }
      return json(res, 404, { error: 'not found' })
    } catch (e) {
      try { json(res, 500, { error: String(e && e.message || e) }) } catch {}
    }
  }
}

export const name = 'dsh-scope-switch'
export const inject = []

export function apply(ctx) {
  // sessionId → workspaceId：用 workspaceRegistry.list() 的 sessionIds（不依赖 cwd 精确相等）
  const workspaceIdForSession = (sessionId) => {
    try {
      const reg = ctx.get?.('workspaceRegistry')
      const list = reg?.list?.()
      if (Array.isArray(list)) {
        for (const w of list) {
          const ids = w?.sessionIds
          if (ids && typeof ids.includes === 'function' && ids.includes(sessionId)) return w.id
        }
      }
    } catch {}
    return undefined
  }
  // 行清单：当前默认（无则首个）preset 的 compositionInventory rows → 面板行
  const listRows = async () => {
    try {
      const presets = ctx.get?.('agentPresets')
      if (presets === void 0 || typeof presets.compositionInventory !== 'function') return []
      const inv = await presets.compositionInventory()
      const list = Array.isArray(inv) ? inv : []
      const chosen = list.find((p) => p && p.isDefault === true) ?? list[0]
      const rows = Array.isArray(chosen?.rows) ? chosen.rows : []
      return rows
        .filter((r) => r && typeof r.entryId === 'string' && r.entryId !== '')
        .map((r) => ({ id: r.entryId, label: typeof r.moduleName === 'string' && r.moduleName !== '' ? r.moduleName : r.entryId, enabled: r.enabled !== false }))
    } catch (e) {
      ctx.logger?.warn?.('[dsh-scope-switch] listRows failed: ' + String(e))
      return []
    }
  }
  // host 插件行清单：设置→插件 / 已安装同源 bundle（pluginManager.listBundles）
const listHostPlugins = async () => {
  // 与 /state、/allow-bundle 共用 candidateRows 唯一归一层（不再自己转换 installed/userAllowable）
  try { return await svc.candidateRows() } catch { return [] }
}
  // host 状态（C 阶段 plugin-manager 的 scopeCandidates/scopeOwners 就绪后走完整路径；
  // 当前降级：从 pluginManager.listBundles 的 enabled 取 selected；loader entries 取 loaded owners；
  // 候选/on 翻译待 C 阶段补齐 → 现在 translate 为恒等（bundleKey 即 ownerKey 的常见情形），unmapped 走 warning）
  // selected 预热（pluginManager.listBundles）：apply 时该服务可能尚未注册，所以预热必须可重试
  // （之前只尝试一次：若当时 pm 缺位则 ready 永远 false → selectedUnknown 永远 true → 全宿主被屏蔽）。
  const scopeStatusCache = { selectedKeys: [], bundleNames: [], ready: false, at: 0 }
  // 兜底：即使没有事件通知，也要在 TTL 后重新预热（profile bundles 被外部改动时）
  const SCOPE_STATUS_TTL_MS = 5000
  let scopePreheat = null
  let scopePreheatWarned = false
  const kickScopePreheat = (force = false) => {
    if (scopePreheat !== null) return
    if (scopeStatusCache.ready && force !== true) return
    let pm
    try { pm = ctx.get?.('pluginManager') } catch { pm = undefined }
    if (pm === void 0 || typeof pm.listBundles !== 'function') return
    try {
      // 优先用 scopeCandidates 的 selected（语义 = 在 profile bundles 里），避免把「已安装但未启用」的 bundle 误算成 selected
      const useRows = async () => {
        if (typeof pm.scopeCandidates === 'function') {
          try {
            const rows = await pm.scopeCandidates()
            if (Array.isArray(rows)) return {
              names: rows.filter((r) => r && typeof r.bundleKey === 'string').map((r) => r.bundleKey),
              selected: rows.filter((r) => r && r.selected === true && typeof r.bundleKey === 'string').map((r) => r.bundleKey),
            }
          } catch {}
        }
        const rows = await pm.listBundles()
        const list = Array.isArray(rows) ? rows : []
        return {
          names: list.filter((b) => b && typeof b.name === 'string').map((b) => b.name),
          selected: list.filter((b) => b && b.enabled === true && typeof b.name === 'string').map((b) => b.name),
        }
      }
      scopePreheat = Promise.resolve(useRows()).then(({ names, selected }) => {
        scopeStatusCache.bundleNames = names
        scopeStatusCache.selectedKeys = selected
        scopeStatusCache.ready = true
        scopeStatusCache.at = Date.now()
      }).catch((e) => {
        if (!scopePreheatWarned) {
          scopePreheatWarned = true
          ctx.logger?.warn?.('[dsh-scope-switch] scopeStatus preheat failed (will retry): ' + String(e && e.message || e))
        }
      }).finally(() => { scopePreheat = null })
    } catch {
      scopePreheat = null
    }
  }
  // 失效入口：profile/pluginManager 的 bundle 选择可能已变（全局移除/恢复某 bundle）→ 强制重预热。
  // 旧 selectedKeys 保留到新结果到达（不把 ready 置 false，避免出现 unknown 空窗把全部 host owner 放行）。
  const invalidateScopeStatus = () => { kickScopePreheat(true) }
  const scopeStatus = () => {
    kickScopePreheat()
    if (scopeStatusCache.ready && Date.now() - scopeStatusCache.at > SCOPE_STATUS_TTL_MS) kickScopePreheat(true)
    let selectedKeys = scopeStatusCache.selectedKeys ?? [], loaded = [], loadedOwners = [], allOwnedOwners = [], desired = [], desiredOwners = [], warnings = []
    // 预热未完成（或 pluginManager 缺失）→ selectedUnknown=true；此时不屏蔽任何 host owner（见 hostOffForSession/hostState）
    let selectedUnknown = !scopeStatusCache.ready
    try {
      const pm = ctx.get?.('pluginManager')
      if (pm === void 0 || typeof pm.listBundles !== 'function') selectedUnknown = true
    } catch { selectedUnknown = true }
    // config 不可读（desired 损坏）→ 由 hostOffForSession/hostState 经 opts 注入；状态里带标记
    const configUnavailable = svc.store.classify('config.json') !== 'good' && svc.store.classify('config.json') !== 'missing'
    if (configUnavailable && !warnings.includes('config-unavailable')) warnings.push('config-unavailable')
    const loader = ctx.get?.('loader')
    if (loader && typeof loader.entries === 'function') {
      try {
        const bare = (spec) => {
          if (typeof spec !== 'string' || spec === '' || spec[0] === '.' || spec[0] === '/' || spec[0] === '\\' || spec[0] === '#' || spec.includes(':')) return undefined
          const first = spec.indexOf('/'); if (spec[0] !== '@') return first < 0 ? spec : spec.slice(0, first)
          if (first < 0) return; const second = spec.indexOf('/', first + 1); return second < 0 ? spec : spec.slice(0, second)
        }
        const owners = new Set()
        for (const e of loader.entries()) {
          const k = bare(e.options?.name)
          if (k !== undefined) owners.add(k)
          else warnings.push('unmappedEntries')
        }
        allOwnedOwners = [...owners].sort()
        // 只有「本身是 bundle 且未被启用」的 owner 才算 loadedProvisionals：
        // loader.entries() 里绝大多数是 bundle 内部的实现包（如 @deepseek-ai/dsh-tools），
        // 它们不属于任何 bundleKey；若直接拿 !selectedKeys.includes(k) 判定，
        // 会把所有内建包都当成「未选中 → off」，一次预热成功就把全部工具/技能/提示段屏蔽。
        const bundleNames = scopeStatusCache.bundleNames ?? []
        loadedOwners = allOwnedOwners.filter((k) => bundleNames.includes(k) && !selectedKeys.includes(k))
        loaded = [...loadedOwners]
      } catch {}
    }
    const hp = svc.store.readState().config?.hostPlugins
    const onTokens = [...new Set([
      ...Object.values(hp?.workspaces ?? {}).flatMap((l) => Array.isArray(l?.on) ? l.on : []),
      ...Object.values(hp?.sessions ?? {}).flatMap((l) => Array.isArray(l?.on) ? l.on : []),
    ])]
    desired = onTokens.filter((k) => !selectedKeys.includes(k))
    desiredOwners = desired
    const translate = (k) => typeof ctx.get?.('pluginManager')?.scopeOwners === 'function'
      ? (ctx.get('pluginManager').scopeOwners(k)?.ownerKeys ?? [k])
      : [k]
    const ownerKeys = Object.fromEntries(onTokens.map((k) => [k, translate(k)]))
    return { selectedKeys, selectedUnknown, loaded, loadedOwners, desired, desiredOwners, allOwnedOwners, warnings: [...new Set(warnings)], translate, ownerKeys }
  }
  // 预热：立刻试一次；service 还没就绪时，pluginManager 一出现就补触发（懒重试在 scopeStatus 里兜底）
  kickScopePreheat()
  try { ctx.inject?.(['pluginManager'], () => kickScopePreheat()) } catch {}
  // profile/bundles 变化（plugin-manager 的安装/启用/禁用/移除等）→ 失效缓存重预热
  try {
    if (typeof ctx.on === 'function') {
      const offChanged = ctx.on('plugin-manager/changed', () => { kickScopePreheat(true) })
      if (typeof offChanged === 'function') ctx.effect?.(() => offChanged)
    }
  } catch {}
  const svc = createScopeSwitchService({
    emit: (ev) => { try {
      const name = ev?.type === 'provisional-changed' ? 'host-plugins/provisional-changed'
        : ev?.target?.section === 'hostPlugins' ? 'host-plugins/effective-saved'
        : 'agent-preset/effective-saved'
      ctx.emit?.(name, ev)
    } catch {} },
    workspaceIdForSession,
    listRows,
    listHostPlugins,
candidateRows: async () => {
  let home = null;
  try { home = ctx.get?.('pluginManager')?.scopeProfileContext?.()?.home ?? ctx.get?.('profileContext')?.home ?? null } catch {}
  if (typeof home !== 'string' || home === '') throw new Error('scope-candidates-unavailable');
  let pm, raw;
  try {
    pm = ctx.get?.('pluginManager');
    if (!pm || typeof pm.scopeCandidates !== 'function') throw new Error('no-api');
    raw = await pm.scopeCandidates();
  } catch { throw new Error('scope-candidates-unavailable'); }
  if (!Array.isArray(raw)) throw new Error('scope-candidates-unavailable');
  return raw.map((r) => ({
    id: r.bundleKey, label: r.bundleKey,
    selected: r.selected === true, installed: r.installed === true,
    provisionalEligible: r.eligible === true,
    eligibleReasons: Array.isArray(r.reasons) ? r.reasons : [],
    selectedUnknown: r.selectedUnknown === true,
    userAllowable: r.selectedUnknown !== true && r.selected !== true && r.installed === true && Array.isArray(r.reasons) && r.reasons.length === 1 && r.reasons[0] === 'no-user-ack',
  }));
},
getPluginManager: () => { try { return ctx.get?.('pluginManager') } catch { return undefined } },
    scopeStatus,
    invalidateScopeStatus,
    configUnavailable: () => { const c = svc.store.classify('config.json'); return c !== 'good' && c !== 'missing' },
    scopeRemovingNow: (name) => { try { return !!ctx.get?.('pluginManager')?.scopeRemovingNow?.(name) } catch { return false } },
    ownerKeys: () => scopeStatus().ownerKeys,
    sseFence: typeof ctx.get?.('connection')?.requestRejection === 'function' ? (req) => ctx.get('connection').requestRejection(req) : undefined,
reconcileProvisional: () => { const pm = ctx.get?.('pluginManager'); if (!pm) return { restartReason: 'plugin-manager-unavailable' }; if (typeof pm.configure === 'function' && typeof pm.reload === 'function') return pm.configure(() => pm.reload()); if (typeof pm.publishAndReload === 'function') return pm.publishAndReload(); if (typeof pm.reload === 'function') return pm.reload(); return { restartReason: 'no-hmr' }; },
  })
  try { ctx.provide?.('scopeSwitch', svc) } catch (e) { ctx.logger?.warn?.('[dsh-scope-switch] provide scopeSwitch failed: ' + String(e)) }
  const disposers = []
  try {
    ctx.inject?.(['webServer'], (c) => {
const handler = createHttpHandler(svc, { getHome: () => { try { return ctx.get?.('profileContext')?.home ?? null } catch { return null } }, logger: ctx.logger })
      for (const path of [ROUTE_BASE + '/state', ROUTE_BASE + '/apply', ROUTE_BASE + '/events', ROUTE_BASE + '/dropBundleEverywhere', ROUTE_BASE + '/allow-bundle']) {
        try { const d = c.webServer?.register?.({ kind: 'exact', path, handler }); if (typeof d === 'function') disposers.push(d) } catch (e) { ctx.logger?.warn?.('[dsh-scope-switch] route ' + path + ' failed: ' + String(e)) }
      }
    })
  } catch (e) { ctx.logger?.warn?.('[dsh-scope-switch] webServer inject failed: ' + String(e)) }
  ctx.effect?.(() => () => { for (const d of disposers) { try { d() } catch {} } }, 'dsh-scope-switch.routes')
  return svc
}




