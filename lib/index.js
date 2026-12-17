// dsh-scope-switch 宿主侧入口：服务 + HTTP 路由（agentPresets 钩子/宿主补丁阶段再接）
import { ScopeConfigStore, defaultDir } from './config.js'
import { effectiveFor, isGateId, resolveHostOff, resolveOffRows } from './policy.js'

export const ROUTE_BASE = '/plugins/dsh-scope-switch'

const normalizeLayer = (layer) => {
  const on = new Set((layer?.on ?? []).filter((x) => typeof x === 'string'))
  const off = (layer?.off ?? []).filter((x) => typeof x === 'string' && !on.has(x))
  return { off, on: [...on] }
}
const isStrArr = (a) => Array.isArray(a) && a.every((x) => typeof x === 'string')

export function createScopeSwitchService(opts = {}) {
  const store = new ScopeConfigStore(opts.dir ?? defaultDir(), { emit: opts.emit })
  return {
    store,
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
    /** host 插件层 off（按 sessionId 取；无配置→[]） */
    hostOffForSession: (sessionId) => {
      try {
        if (typeof sessionId !== 'string') return []
        const hp = store.readState().config?.hostPlugins
        if (hp === void 0) return []
        let wsid
        if (typeof opts.workspaceIdForSession === 'function') { try { wsid = opts.workspaceIdForSession(sessionId) } catch {} }
        return resolveHostOff({ workspace: wsid === void 0 ? undefined : hp.workspaces?.[wsid], session: hp.sessions?.[sessionId] })
      } catch { return [] }
    },
    /** host 插件行清单（设置→插件/已安装同源 bundle；apply 注入） */
    listHostPlugins: opts.listHostPlugins ?? (async () => []),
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

/** 标准 (req, res) HTTP handler：GET /state，POST /apply（严格校验；锁内读改写由 store.update 完成） */
export function createHttpHandler(svc) {
  return async (req, res) => {
    try {
      const url = new URL(req.url, 'http://local')
      if (req.method === 'GET' && url.pathname === ROUTE_BASE + '/state') {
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
        // workspace 的继承层只有 base；session 的继承层 = base + workspace 层
        const inheritedOff = kind === 'workspace' ? [...baseDisabled].sort() : resolveOffRows({ baseDisabled, workspace: wsForEffective })
        const effectiveOff = resolveOffRows({ baseDisabled, workspace: wsForEffective, session: kind === 'session' ? sessLayer : undefined })
        const hp = config.hostPlugins
        const hostRows = (await Promise.resolve(svc.listHostPlugins?.() ?? [])) ?? []
        const hostWsLayer = normalizeLayer(workspaceIdParam ? hp?.workspaces?.[workspaceIdParam] : undefined)
        const hostSessLayer = normalizeLayer(sessionId ? hp?.sessions?.[sessionId] : undefined)
        const hostLayer = kind === 'session' ? hostSessLayer : hostWsLayer
        const hostWsForEffective = kind === 'session' && workspaceIdParam === undefined ? undefined : hostWsLayer
        const hostInheritedOff = kind === 'workspace' ? [] : resolveHostOff({ workspace: hostWsForEffective })
        const hostEffectiveOff = resolveHostOff({ workspace: hostWsForEffective, session: kind === 'session' ? hostSessLayer : undefined })
        const warnings = []
        if (kind === 'session' && workspaceIdParam === undefined) warnings.push('session workspace not resolved: workspace layer not applied')
        return json(res, 200, {
          version: st.config?.version ?? 0,
          rows,
          baseDisabled,
          layer: { off: layer.off, on: layer.on },
          inherited: { off: inheritedOff },
          effectiveOff,
          host: { rows: hostRows, layer: { off: hostLayer.off, on: hostLayer.on }, inheritedOff: hostInheritedOff, effectiveOff: hostEffectiveOff },
          warnings,
        })
      }
      if (req.method === 'POST' && url.pathname === ROUTE_BASE + '/apply') {
        let body
        try { body = await readBody(req) } catch (e) { return json(res, 400, { error: String(e && e.message || e) }) }
        const kind = body?.kind
        const id = body?.id
        if ((kind !== 'workspace' && kind !== 'session') || typeof id !== 'string' || id === '') return json(res, 400, { error: 'bad request: kind and non-empty id required' })
        if (!isStrArr(body.off) || !isStrArr(body.on)) return json(res, 400, { error: 'bad request: off/on must be string arrays' })
        const layer = normalizeLayer({ off: body.off, on: body.on }) // on wins；冲突项从 off 去除
        const section = body?.section === undefined ? 'rows' : body.section
        if (section !== 'rows' && section !== 'hostPlugins') return json(res, 400, { error: 'bad request: section must be rows|hostPlugins' })
        const out = svc.update((cur) => {
          const hp = cur.hostPlugins ?? { workspaces: {}, sessions: {} }
          if (section === 'hostPlugins') {
            return { workspaces: cur.workspaces, sessions: cur.sessions, hostPlugins: kind === 'workspace'
              ? { workspaces: { ...hp.workspaces, [id]: layer }, sessions: hp.sessions }
              : { workspaces: hp.workspaces, sessions: { ...hp.sessions, [id]: layer } } }
          }
          return { workspaces: kind === 'workspace' ? { ...cur.workspaces, [id]: layer } : cur.workspaces, sessions: kind === 'session' ? { ...cur.sessions, [id]: layer } : cur.sessions, hostPlugins: hp }
        }, { target: { kind, id, section } })
        if (!out.saved) return json(res, STEP_TO_CODE[out.step] ?? 409, { error: out.error || 'save failed', step: out.step ?? 'save' })
        return json(res, 200, { saved: true, version: out.version })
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
  const svc = createScopeSwitchService({
    emit: (ev) => { try { ctx.emit?.(ev?.target?.section === 'hostPlugins' ? 'host-plugins/effective-saved' : 'agent-preset/effective-saved', ev) } catch {} },
    workspaceIdForSession,
    listRows,
    listHostPlugins,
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
