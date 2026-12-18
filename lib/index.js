// dsh-scope-switch 宿主侧入口：服务 + HTTP 路由（agentPresets 钩子/宿主补丁阶段再接）
import { ScopeConfigStore, defaultDir } from './config.js'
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
    if (opts.epoch) ev.epoch = opts.epoch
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
    rollback: (applyFn, o = {}) => store.rollback(applyFn, o),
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
      const { selectedUnknown = false, loadedOwners = [], desiredOwners = [], allOwnedOwners = [], translate, warnings = [] } = status
      const baseOff = selectedUnknown ? allOwnedOwners : [...loadedOwners, ...desiredOwners]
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
      let baseOff = selectedUnknown ? (status.allOwnedOwners ?? []) : [...(status.loadedOwners ?? []), ...(status.desiredOwners ?? [])]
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
      const inheritedOff = [...new Set([...baseOff, ...(ignoreScope ? [] : offOf(ws))].filter((x) => !(ignoreScope ? false : onOf(ws).includes(x))))].sort()
      const effectiveOff = [...new Set([...inheritedOff, ...(ignoreScope ? [] : offOf(sess))].filter((x) => !(ignoreScope ? false : onOf(sess).includes(x))))].sort()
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
    listHostPlugins: opts.listHostPlugins ?? (async () => []),
    /** 宿主注入：bundleKey → ownerKey 映射表（调试/UI 展示） */
    ownerKeys: opts.ownerKeys ?? (() => ({})),
    /** 宿主注入：保存后热重组 provisional（返回 {restartReason?, pending?, warnings?, error?}）；无则 needsRestart */
    reconcileProvisional: opts.reconcileProvisional,
    /** 宿主注入：SSE 同源围栏（返回 401/403/undefined） */
    sseFence: opts.sseFence,
    /** 手动补发 effective-saved（deferEmit 保存后由 handler 调用） */
    emitEffectiveSaved: (ev) => { try { opts.emit?.(ev) } catch {} },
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
export function createHttpHandler(svc) {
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
        const hostRows = (await Promise.resolve(svc.listHostPlugins?.() ?? [])) ?? []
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
            selected: hs.selected ?? [], ownerKeys: typeof svc.ownerKeys === 'function' ? svc.ownerKeys() : {},
            warnings: [...new Set([...(hs.warnings ?? []), ...warnings])],
            version: svc.store.seq,
            seq: svc.lastRuntime?.seq ?? 0,
            lastRuntime: svc.lastRuntime ?? null,
          },
        })
      }
      if (req.method === 'POST' && url.pathname === ROUTE_BASE + '/dropBundleEverywhere') {
        let body
        try { body = await readBody(req) } catch (e) { return json(res, 400, { error: String(e && e.message || e) }) }
        const name = body?.name
        if (typeof name !== 'string' || name === '') return json(res, 400, { error: 'name required' })
        const out = svc.update((cur) => {
          const hp = cur.hostPlugins ?? { workspaces: {}, sessions: {} }
          const strip = (rows) => Object.fromEntries(Object.entries(rows ?? {}).map(([k, layer]) => [k, { off: (layer?.off ?? []).filter((x) => x !== name), on: (layer?.on ?? []).filter((x) => x !== name) }]))
          return { workspaces: cur.workspaces, sessions: cur.sessions, hostPlugins: { workspaces: strip(hp.workspaces), sessions: strip(hp.sessions) } }
        }, { target: { kind: 'bundle', id: name, section: 'hostPlugins' }, epoch: svc.epoch })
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
    try {
      const pm = ctx.get?.('pluginManager')
      if (pm === void 0 || typeof pm.listBundles !== 'function') return []
      const bundles = await pm.listBundles()
      const list = Array.isArray(bundles) ? bundles : []
      return list.filter((b) => b && typeof b.name === 'string' && b.installed !== false).map((b) => ({ id: b.name, label: typeof b.title === 'string' && b.title !== '' ? b.title : b.name, enabled: b.enabled !== false, installed: true }))
    } catch (e) {
      ctx.logger?.warn?.('[dsh-scope-switch] listHostPlugins failed: ' + String(e))
      return []
    }
  }
  // host 状态（C 阶段 plugin-manager 的 scopeCandidates/scopeOwners 就绪后走完整路径；
  // 当前降级：从 pluginManager.listBundles 的 enabled 取 selected；loader entries 取 loaded owners；
  // 候选/on 翻译待 C 阶段补齐 → 现在 translate 为恒等（bundleKey 即 ownerKey 的常见情形），unmapped 走 warning）
  const scopeStatus = () => {
    let selectedKeys = [], loaded = [], loadedOwners = [], allOwnedOwners = [], desired = [], desiredOwners = [], warnings = []
    let selectedUnknown = false
    try {
      const pm = ctx.get?.('pluginManager')
      if (pm && typeof pm.listBundles === 'function') {
        // listBundles 是 async；scopeStatus 同步 → 用缓存（apply 时预热，见 apply 末尾）
        selectedKeys = scopeStatusCache.selectedKeys ?? []
      } else selectedUnknown = true
    } catch { selectedUnknown = true }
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
        loadedOwners = allOwnedOwners.filter((k) => !selectedKeys.includes(k))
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
  const scopeStatusCache = { selectedKeys: [] }
  // 预热 selected（listBundles async）
  try {
    const pm = ctx.get?.('pluginManager')
    if (pm && typeof pm.listBundles === 'function') pm.listBundles().then((rows) => {
      scopeStatusCache.selectedKeys = (Array.isArray(rows) ? rows : []).filter((b) => b && b.enabled === true).map((b) => b.name)
    }).catch(() => {})
  } catch {}
  const svc = createScopeSwitchService({
    emit: (ev) => { try { ctx.emit?.(ev?.target?.section === 'hostPlugins' ? 'host-plugins/effective-saved' : 'agent-preset/effective-saved', ev) } catch {} },
    workspaceIdForSession,
    listRows,
    listHostPlugins,
    scopeStatus,
    ownerKeys: () => scopeStatus().ownerKeys,
    sseFence: typeof ctx.get?.('connection')?.requestRejection === 'function' ? (req) => ctx.get('connection').requestRejection(req) : undefined,
    reconcileProvisional: typeof ctx.get?.('pluginManager')?.reconcileProvisional === 'function' ? () => ctx.get('pluginManager').reconcileProvisional() : undefined,
  })
  try { ctx.provide?.('scopeSwitch', svc) } catch (e) { ctx.logger?.warn?.('[dsh-scope-switch] provide scopeSwitch failed: ' + String(e)) }
  const disposers = []
  try {
    ctx.inject?.(['webServer'], (c) => {
      const handler = createHttpHandler(svc)
      for (const path of [ROUTE_BASE + '/state', ROUTE_BASE + '/apply']) {
        try { const d = c.webServer?.register?.({ kind: 'exact', path, handler }); if (typeof d === 'function') disposers.push(d) } catch (e) { ctx.logger?.warn?.('[dsh-scope-switch] route ' + path + ' failed: ' + String(e)) }
      }
    })
  } catch (e) { ctx.logger?.warn?.('[dsh-scope-switch] webServer inject failed: ' + String(e)) }
  ctx.effect?.(() => () => { for (const d of disposers) { try { d() } catch {} } }, 'dsh-scope-switch.routes')
  return svc
}
