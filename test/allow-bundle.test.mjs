// S4: /allow-bundle HTTP 契约测试（9 错误码 + 顺序 + 并发去重 + 原子写 + D 降级行 + 归一层一致）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createScopeSwitchService, createHttpHandler, ROUTE_BASE } from '../lib/index.js'

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'allow-'))
function callHttp(handler, method, urlPath, body) {
  return new Promise((resolve) => {
    const listeners = {}
    const req = {
      method, url: urlPath, headers: { host: 'localhost' },
      on: (e, f) => { (listeners[e] ||= []).push(f) },
    }
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v }, end(s) { resolve({ code: res.statusCode, body: s ? JSON.parse(s) : undefined }) } }
    Promise.resolve(handler(req, res)).catch((e) => resolve({ code: 500, body: { error: String(e && e.message || e) } }))
    // handler 同步注册完监听后立即投递（setImmediate 确保 readBody 的 on 已挂上）
    setImmediate(() => {
      if (body !== undefined) for (const f of listeners.data || []) f(Buffer.from(JSON.stringify(body)))
      for (const f of listeners.end || []) f()
    })
  })
}
const row = (o = {}) => ({ id: 'b', label: 'b', selected: false, installed: true, provisionalEligible: true, userAllowable: true, eligibleReasons: ['no-user-ack'], selectedUnknown: false, ...o })

function setup(opts = {}) {
  const dir = mk(), home = path.join(dir, 'home')
  fs.mkdirSync(path.join(home, 'plugin-scope'), { recursive: true })
  const warns = []
  const svc = createScopeSwitchService({
    dir,
    candidateRows: opts.candidateRows ?? (async () => [row()]),
    getPluginManager: opts.getPluginManager ?? (() => ({ invalidateScopeCache: () => { warns.push('invalidate') } })),
  })
  const handler = createHttpHandler(svc, { getHome: opts.getHome ?? (() => home), logger: { warn: (m) => warns.push(m) } })
  return { dir, home, svc, handler, warns, file: path.join(home, 'plugin-scope', 'scope-safe-bundles.json') }
}
const POST = (h, body) => callHttp(h, 'POST', ROUTE_BASE + '/allow-bundle', body)

test('S4-1: allow 成功写 allowlist + 去重 + invalidate', async () => {
  const t = setup()
  let r = await POST(t.handler, { name: 'b' })
  assert.equal(r.code, 200); assert.deepEqual(r.body.bundles, ['b'])
  assert.ok(t.warns.includes('invalidate'))
  r = await POST(t.handler, { name: 'b' })
  assert.equal(r.code, 200); assert.deepEqual(r.body.bundles, ['b'])
  assert.deepEqual(JSON.parse(fs.readFileSync(t.file, 'utf8')).bundles, ['b'])
})

test('S4-2: 九个稳定错误码与顺序', async () => {
  // HOME 缺失（先于 candidates）
  let t = setup({ getHome: () => null })
  assert.deepEqual((await POST(t.handler, { name: 'b' })).body, { error: 'profile-context-unavailable' })
  // ctx.get 抛错（getHome 内被捕获返回 null）
  t = setup({ getHome: () => { throw new Error('x') } })
  assert.equal((await POST(t.handler, { name: 'b' })).body.error, 'profile-context-unavailable')
  // candidates 抛错
  t = setup({ candidateRows: async () => { throw new Error('x') } })
  assert.equal((await POST(t.handler, { name: 'b' })).body.error, 'scope-candidates-unavailable')
  t = setup({ candidateRows: async () => null })
  assert.equal((await POST(t.handler, { name: 'b' })).body.error, 'scope-candidates-unavailable')
  // invalid-name / unknown-bundle
  t = setup()
  assert.equal((await POST(t.handler, { name: 42 })).body.error, 'invalid-name')
  assert.equal((await POST(t.handler, {})).body.error, 'invalid-name')
  assert.equal((await POST(t.handler, { name: 'nope' })).body.error, 'unknown-bundle')
  // selected / not-installed / selected-unknown / not-user-allowable
  for (const [o, code] of [
    [{ selected: true }, 'already-selected'],
    [{ installed: false }, 'not-installed'],
    [{ selectedUnknown: true }, 'selected-unknown'],
    [{ userAllowable: false, eligibleReasons: ['foreign-id'] }, 'not-user-allowable'],
  ]) {
    const tt = setup({ candidateRows: async () => [row(o)] })
    const r = await POST(tt.handler, { name: 'b' })
    assert.equal(r.body.error, code, JSON.stringify(o))
    assert.equal(fs.existsSync(tt.file), false, '拒绝时不得写 allowlist')
  }
})

test('S4-3: selectedUnknown + no-user-ack 共存 → selected-unknown（不误放行）', async () => {
  const t = setup({ candidateRows: async () => [row({ selectedUnknown: true, userAllowable: true, eligibleReasons: ['no-user-ack'] })] })
  assert.equal((await POST(t.handler, { name: 'b' })).body.error, 'selected-unknown')
})

test('S4-4: 坏 allowlist 视空 + 告警一次 + 恢复合法', async () => {
  const t = setup()
  fs.writeFileSync(t.file, '{ bad json')
  const r = await POST(t.handler, { name: 'b' })
  assert.equal(r.code, 200); assert.deepEqual(r.body.bundles, ['b'])
  assert.deepEqual(JSON.parse(fs.readFileSync(t.file, 'utf8')).bundles, ['b'])
  assert.ok(t.warns.some((w) => String(w).includes('invalid, treating as empty')))
})

test('S4-5: 并发 allow 不同 bundle 不丢更新', async () => {
  const t = setup({ candidateRows: async () => [row({ id: 'x' }), row({ id: 'y', provisionalEligible: true, userAllowable: true })] })
  const [a, b] = await Promise.all([POST(t.handler, { name: 'x' }), POST(t.handler, { name: 'y' })])
  assert.equal(a.code, 200); assert.equal(b.code, 200)
  assert.deepEqual(JSON.parse(fs.readFileSync(t.file, 'utf8')).bundles.sort(), ['x', 'y'])
})

test('S4-6: /state 的 host.rows 用 candidateRows 且 D 降级行', async () => {
  let t = setup({ candidateRows: async () => [row({ id: 'z', userAllowable: false })] })
  let r = await callHttp(t.handler, 'GET', ROUTE_BASE + '/state?kind=workspace&workspaceId=w')
  assert.equal(r.code, 200); assert.equal(r.body.host.rows[0].id, 'z')
  t = setup({ candidateRows: async () => { throw new Error('x') } })
  r = await callHttp(t.handler, 'GET', ROUTE_BASE + '/state?kind=workspace&workspaceId=w')
  assert.equal(r.body.host.rows[0].id, '__scope-candidates-unavailable__')
  assert.deepEqual(r.body.host.rows[0].eligibleReasons, ['scope-candidates-unavailable'])
})

test('S4-7: 顺序冲突：candidates 不可用 + 非法 name → 先报 scope-candidates-unavailable', async () => {
  const t = setup({ candidateRows: async () => { throw new Error('x') } })
  const r = await POST(t.handler, { name: 42 })
  assert.equal(r.body.error, 'scope-candidates-unavailable')
})
