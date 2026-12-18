// B 阶段：反向启用的 policy/config/service/HTTP/SSE（不含宿主补丁 C）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { resolveHostOff } from '../lib/policy.js'
import { ScopeConfigStore } from '../lib/config.js'
import { createScopeSwitchService, createHttpHandler, apply } from '../lib/index.js'

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'provisional-B-'))
const T = (map) => (k) => map[k] ?? []

test('B1: resolveHostOff baseOff + translate + 6 格 ignoreScope', () => {
  const base = ['@a']
  const tr = T({ '@a': ['a'], '@b': ['b'], '@c': ['c'] })
  assert.deepEqual(resolveHostOff({ baseOff: base, translate: tr }), ['@a'])
  assert.deepEqual(resolveHostOff({ baseOff: base, workspace: { off: ['@b'], on: ['@c'] }, translate: tr }), ['@a', 'b'])
  assert.deepEqual(resolveHostOff({ baseOff: base, workspace: { off: ['@b'], on: ['@a'] }, session: { off: ['@c'], on: ['@b'] }, translate: tr }), ['@a', 'c'])
  // ignoreScope：unknown 时忽略整层 scope（off/on 都不应用）
  assert.deepEqual(resolveHostOff({ baseOff: base, workspace: { off: ['@b'], on: ['@a'] }, session: { off: ['@c'] }, translate: tr, ignoreScope: true }), ['@a'])
  // 无 translate 时保持旧 token 行为
  assert.deepEqual(resolveHostOff({ workspace: { off: ['@b'], on: ['@a'] }, session: { off: ['@c'] } }), ['@b', '@c'])
})

test('B2: seq 在 #commitLocked 分配（save/update/rollback 同序，重启归零）', () => {
  const dir = mk()
  const store = new ScopeConfigStore(dir)
  const a = store.save({ workspaces: {}, sessions: {} })
  const b = store.update((cur) => ({ ...cur, workspaces: { w1: { off: [], on: [] } } }))
  assert.equal(a.seq, 1); assert.equal(b.seq, 2)
  assert.equal(a.version, 1); assert.equal(b.version, 2)
  const fresh = new ScopeConfigStore(dir)
  assert.equal(fresh.seq, 0)
})

test('B2: deferEmit 保存不发事件；rollback 带差异 section + seq', async () => {
  const dir = mk()
  const events = []
  const store = new ScopeConfigStore(dir, { emit: (e) => events.push(e) })
  store.save({ workspaces: {}, sessions: {}, hostPlugins: { workspaces: { w: { off: ['a'], on: [] } }, sessions: {} } })
  store.writeLastGood(store.readState().config)
  const out = store.update((cur) => ({ ...cur, hostPlugins: { workspaces: {}, sessions: {} } }), { deferEmit: true, target: { kind: 'session', id: 's', section: 'hostPlugins' } })
  assert.equal(out.saved, true)
  assert.equal(events.length, 1) // 仅初始 save 的事件，deferEmit 未发
  const rb = await store.rollback(() => true, { epoch: 'E' })
  assert.equal(rb.saved, true)
  assert.deepEqual(rb.sections, ['hostPlugins'])
  assert.equal(typeof rb.seq, 'number')
  assert.ok(events.some((e) => e.target?.section === 'hostPlugins' && e.epoch === 'E'))
})

test('B3/B4: hostOffForSession 6 格 + /state seq/epoch/lastRuntime + host apply runtime 分支', async () => {
  const dir = mk()
  let status = { selectedKeys: [], selectedUnknown: false, loadedOwners: [], desiredOwners: [], allOwnedOwners: [], desired: [], loaded: [], warnings: [] }
  const onTokens = () => [...new Set(Object.values(svc.readState().config?.hostPlugins?.sessions ?? {}).flatMap((l) => l?.on ?? []))]
  const svc = createScopeSwitchService({
    dir,
    scopeStatus: () => ({ ...status, desired: onTokens() }),
    listHostPlugins: async () => [{ id: '@local/x', label: '@local/x', enabled: true }],
    reconcileProvisional: async () => ({ pending: [{ reason: 'package-moved' }], warnings: ['w'] }),
  })
  assert.equal(typeof svc.epoch, 'string')
  assert.deepEqual(svc.hostOffForSession('s'), [])
  status = { ...status, loadedOwners: ['x'], desiredOwners: ['y'], allOwnedOwners: ['x', 'y'], warnings: ['unmappedEntries'] }
  assert.deepEqual(svc.hostOffForSession('s'), ['x', 'y'])
  // unknown（预热未完成）→ 不施加 host 屏蔽（不能把全部 owner 当 off；否则全工具/提示段被屏蔽）
  status = { ...status, selectedUnknown: true }
  assert.deepEqual(svc.hostOffForSession('s'), [])

  const call = async (method, url, body) => {
    const h = createHttpHandler(svc)
    const req = new EventEmitter(); req.method = method; req.url = url
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v }, end(s) { this.out = s } }
    const p = h(req, res)
    if (method === 'POST') { if (body !== undefined) req.emit('data', JSON.stringify(body)); req.emit('end') }
    await p
    return { code: res.statusCode, body: res.out ? JSON.parse(res.out) : {}, res }
  }
  status = { ...status, selectedUnknown: false }
  const s0 = await call('GET', '/plugins/dsh-scope-switch/state?kind=workspace&workspaceId=w1')
  assert.equal(s0.code, 200)
  assert.equal(s0.body.epoch, svc.epoch)
  assert.equal(typeof s0.body.seq, 'number')
  assert.equal(s0.body.host.lastRuntime, null)
  // host apply：reconcile 返回 pending[0].reason → needsRestart + restartReason，lastRuntime 覆盖
  const a1 = await call('POST', '/plugins/dsh-scope-switch/apply', { kind: 'session', id: 's1', section: 'hostPlugins', off: [], on: ['@local/x'] })
  assert.equal(a1.code, 200)
  assert.equal(a1.body.saved, true)
  assert.equal(a1.body.runtime.needsRestart, true)
  assert.equal(a1.body.runtime.restartReason, 'package-moved')
  assert.deepEqual(a1.body.runtime.warnings, ['w'])
  assert.equal(svc.lastRuntime.seq, a1.body.seq)
  const s1 = await call('GET', '/plugins/dsh-scope-switch/state?kind=session&sessionId=s1')
  assert.equal(s1.body.host.lastRuntime.restartReason, 'package-moved')
  // 无变化保存 → lastRuntime 覆盖为 changed:false（清旧 needsRestart）
  const a2 = await call('POST', '/plugins/dsh-scope-switch/apply', { kind: 'session', id: 's1', section: 'hostPlugins', off: [], on: ['@local/x'] })
  assert.equal(a2.code, 200)
  assert.equal(a2.body.runtime.changed, false)
  assert.equal(a2.body.runtime.needsRestart, false)
  assert.equal(svc.lastRuntime.error, undefined)
})

test('B4: SSE /events 输出 hello 且同源围栏返回 401/403', async () => {
  const dir = mk()
  const svc = createScopeSwitchService({ dir, scopeStatus: () => ({}), sseFence: (req) => req.bad ? 401 : undefined })
  const h = createHttpHandler(svc)
  const mkRes = () => { const r = new EventEmitter(); r.statusCode = 200; r.headers = {}; r.chunks = []; r.setHeader = (k, v) => { r.headers[k] = v }; r.write = (s) => { r.chunks.push(s) }; r.end = (s) => { if (s) r.chunks.push(s) }; return r }
  // 通过围栏
  const req1 = new EventEmitter(); req1.method = 'GET'; req1.url = '/plugins/dsh-scope-switch/events'; req1.bad = false; req1.headers = { host: 'localhost:1234', accept: 'text/event-stream' }
  const res1 = mkRes()
  await h(req1, res1)
  assert.equal(res1.statusCode, 200)
  assert.match(res1.headers['content-type'], /text\/event-stream/)
  assert.ok(res1.chunks.some((c) => c.includes('"type":"hello"') && c.includes('"epoch":"' + svc.epoch + '"')))
  req1.emit('close')
  // 围栏拒绝
  const req2 = new EventEmitter(); req2.method = 'GET'; req2.url = '/plugins/dsh-scope-switch/events'; req2.bad = true; req2.headers = { host: 'localhost:1234', accept: 'text/event-stream' }
  const res2 = mkRes()
  await h(req2, res2)
  assert.equal(res2.statusCode, 401)
})

test('B4: dropBundleEverywhere 从所有层删除 name 并写 hostPlugins', async () => {
  const dir = mk()
  const svc = createScopeSwitchService({ dir, scopeStatus: () => ({}) })
  svc.update((cur) => ({ ...cur, hostPlugins: { workspaces: { w1: { off: ['@local/x'], on: ['@local/y'] } }, sessions: { s1: { off: [], on: ['@local/x'] } } } }))
  const call = async (body) => {
    const h = createHttpHandler(svc)
    const req = new EventEmitter(); req.method = 'POST'; req.url = '/plugins/dsh-scope-switch/dropBundleEverywhere'
    const res = { statusCode: 200, setHeader() {}, end(s) { this.out = s } }
    const p = h(req, res)
    req.emit('data', JSON.stringify(body)); req.emit('end'); await p
    return { code: res.statusCode, body: JSON.parse(res.out) }
  }
  const r = await call({ name: '@local/x' })
  assert.equal(r.code, 200)
  const hp = svc.readState().config.hostPlugins
  assert.deepEqual(hp.workspaces.w1.off, [])
  assert.deepEqual(hp.sessions.s1.on, [])
  assert.deepEqual(hp.workspaces.w1.on, ['@local/y'])
})

test('复审：普通保存/rollback 事件都带 service epoch（非 undefined）', async () => {
  const dir = mk()
  const events = []
  const svc = createScopeSwitchService({ dir, scopeStatus: () => ({}), emit: (e) => events.push(e) })
  svc.save({ workspaces: {}, sessions: {} })
  assert.equal(events.length, 1)
  assert.equal(events[0].epoch, svc.epoch)
  // 无变化 host apply：emitEffectiveSaved 也带 epoch
  svc.emitEffectiveSaved({ version: 1, seq: 1, target: { section: 'hostPlugins' } })
  assert.equal(events[1].epoch, svc.epoch)
  // rollback 事件（含 provisional-changed）带 epoch
  svc.save({ workspaces: {}, sessions: {}, hostPlugins: { workspaces: { w: { off: ['a'], on: [] } }, sessions: {} } })
  svc.writeLastGood(svc.readState().config)
  svc.update((cur) => ({ ...cur, hostPlugins: { workspaces: {}, sessions: {} } }))
  events.length = 0
  await svc.rollback(() => true)
  assert.ok(events.length > 0)
  for (const e of events) assert.equal(e.epoch, svc.epoch)
})

test('复审：SSE 无 fence 时严格同源，拒绝 evil 后缀 Origin', async () => {
  const dir = mk()
  const svc = createScopeSwitchService({ dir, scopeStatus: () => ({}) })
  const h = createHttpHandler(svc)
  const mkRes = () => { const r = new EventEmitter(); r.statusCode = 200; r.headers = {}; r.chunks = []; r.setHeader = (k, v) => { r.headers[k] = v }; r.write = (s) => { r.chunks.push(s) }; r.end = (s) => { if (s) r.chunks.push(s) }; return r }
  const call = async (origin) => {
    const req = new EventEmitter(); req.method = 'GET'; req.url = '/plugins/dsh-scope-switch/events'
    req.headers = { host: 'localhost:1234', origin, accept: 'text/event-stream' }
    const res = mkRes(); await h(req, res); req.emit('close'); return res
  }
  assert.equal((await call('http://localhost:1234')).statusCode, 200)
  // 跨 scheme 同 Host：HTTP 请求带 HTTPS Origin → 403；x-forwarded-proto:https（代理）→ 200
  assert.equal((await call('https://localhost:1234')).statusCode, 403)
  const callHttps = async (origin) => {
    const req = new EventEmitter(); req.method = 'GET'; req.url = '/plugins/dsh-scope-switch/events'
    req.headers = { host: 'localhost:1234', origin, accept: 'text/event-stream', 'x-forwarded-proto': 'https' }
    const res = mkRes(); await h(req, res); req.emit('close'); return res
  }
  assert.equal((await callHttps('https://localhost:1234')).statusCode, 200)
  assert.equal((await call('http://evil-localhost:1234')).statusCode, 403)
  assert.equal((await call('http://evil.com/?x=localhost:1234')).statusCode, 403)
})

test('复审：hostState session.off 覆盖 workspace.on（层优先级）', () => {
  const dir = mk()
  const svc = createScopeSwitchService({ dir, scopeStatus: () => ({}) })
  svc.update((cur) => ({ ...cur, hostPlugins: { workspaces: { w1: { off: [], on: ['x'] } }, sessions: { s1: { off: ['x'], on: [] } } } }))
  const hs = svc.hostState('s1', 'w1')
  assert.ok(hs.effectiveOff.includes('x'), 'session.off 应覆盖 workspace.on，effectiveOff 含 x')
})

test('复审：rollback provisional-changed 事件类型与 SSE 广播', async () => {
  const dir = mk()
  const names = []
  const ctx = { emit: (n) => names.push(n), get: () => undefined, provide: () => {}, inject: () => {}, logger: { warn() {} } }
  const orig = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    const svc = apply(ctx)
    svc.save({ workspaces: {}, sessions: {}, hostPlugins: { workspaces: { w: { off: ['a'], on: [] } }, sessions: {} } })
    svc.writeLastGood(svc.readState().config)
    svc.update((cur) => ({ ...cur, hostPlugins: { workspaces: {}, sessions: {} } }))
    names.length = 0
    await svc.rollback(() => true)
    assert.ok(names.includes('host-plugins/provisional-changed'), 'rollback 应发 host-plugins/provisional-changed（不是 agent-preset/effective-saved）')
  } finally { if (orig === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = orig }
})

