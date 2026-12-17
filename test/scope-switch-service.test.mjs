import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { createScopeSwitchService, createHttpHandler } from '../lib/index.js'
import { apply as pluginApply } from '../lib/index.js'

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'scope-switch-svc-'))

test('service：save + readState + resolve（覆盖与未知，带 configVersion）', () => {
  const dir = mk()
  const svc = createScopeSwitchService({ dir })
  assert.equal(svc.readState().config, null)
  const r = svc.save({ workspaces: { w1: { off: ['row-b'], on: [] } }, sessions: { s1: { off: [], on: ['row-b'] } } })
  assert.equal(r.saved, true); assert.equal(r.version, 1)
  assert.equal(svc.readState().config.version, 1)
  const a = svc.resolve({ baseId: 'standard', baseDumpHash: 'h', baseDisabled: [], workspaceId: 'w1', workspacePaths: { w1: 'D:/w' } })
  assert.deepEqual(a.off, ['row-b']); assert.match(a.variantId, /^gate:standard:/); assert.equal(a.configVersion, 1)
  const b = svc.resolve({ baseId: 'standard', baseDumpHash: 'h', baseDisabled: [], workspaceId: 'w1', sessionId: 's1' })
  assert.deepEqual(b.off, [])
  const c = svc.resolve({ baseId: 'standard', baseDumpHash: 'h', baseDisabled: [], sessionId: 'nope' })
  assert.match(c.warnings.join(','), /unknown sessionId/)
  assert.equal(svc.isGateId(a.variantId), true)
})

test('service：回滚走新版本（lastGood），apply 失败区分 saved/applied', async () => {
  const dir = mk()
  const svc = createScopeSwitchService({ dir })
  const r1 = svc.save({ workspaces: { w1: { off: ['row-b'], on: [] } }, sessions: {} })
  assert.equal(svc.writeLastGood(r1.config).ok, true)
  const rb = await svc.rollback(() => true)
  assert.equal(rb.saved, true); assert.equal(rb.version, 2); assert.equal(rb.applied, true)
  assert.equal(svc.readState().config.version, 2)
  const rb2 = await svc.rollback(() => { throw new Error('x') })
  assert.equal(rb2.saved, true); assert.equal(rb2.applied, false)
})

test('http：GET /state 需 kind+id；返回 layer/effectiveOff 与继承；POST /apply 严格校验', async () => {
  const dir = mk()
  const svc = createScopeSwitchService({ dir, listRows: () => [{ id: 'row-a', label: 'A', enabled: true }, { id: 'row-base', label: 'B', enabled: false }] })
  const h = createHttpHandler(svc)
  const call = async (method, url, body) => {
    const req = new EventEmitter(); req.method = method; req.url = url
    const res = { statusCode: 200, setHeader() {}, end(s) { this.out = s } }
    const p = h(req, res)
    if (body !== undefined) req.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)))
    req.emit('end')
    await p
    return { code: res.statusCode, json: JSON.parse(res.out) }
  }
  assert.equal((await call('GET', '/plugins/dsh-scope-switch/state')).code, 400)
  assert.equal((await call('GET', '/plugins/dsh-scope-switch/state?kind=workspace')).code, 400)
  const st = await call('GET', '/plugins/dsh-scope-switch/state?kind=workspace&workspaceId=w1')
  assert.equal(st.code, 200); assert.equal(st.json.rows.length, 2); assert.deepEqual(st.json.layer.off, []); assert.deepEqual(st.json.effectiveOff, ['row-base'])
  assert.deepEqual(st.json.baseDisabled, ['row-base'])
  assert.deepEqual(st.json.inherited.off, ['row-base'])
  const ap = await call('POST', '/plugins/dsh-scope-switch/apply', { kind: 'workspace', id: 'w1', off: ['row-a'], on: [] })
  assert.equal(ap.code, 200); assert.equal(ap.json.saved, true); assert.equal(ap.json.version, 1)
  const st2 = await call('GET', '/plugins/dsh-scope-switch/state?kind=workspace&workspaceId=w1')
  assert.deepEqual(st2.json.layer.off, ['row-a']); assert.deepEqual(st2.json.effectiveOff, ['row-a', 'row-base'])
  // 冲突：同项出现在 off 与 on → on 胜（归一化）
  const ap2 = await call('POST', '/plugins/dsh-scope-switch/apply', { kind: 'workspace', id: 'w1', off: ['row-a'], on: ['row-a'] })
  assert.equal(ap2.code, 200)
  const st3 = await call('GET', '/plugins/dsh-scope-switch/state?kind=workspace&workspaceId=w1')
  assert.deepEqual(st3.json.layer.off, []); assert.deepEqual(st3.json.layer.on, ['row-a'])
  // 非法请求：缺 off/on、坏 JSON、坏 kind → 400 且配置不变
  const verBefore = svc.readState().config.version
  assert.equal((await call('POST', '/plugins/dsh-scope-switch/apply', { kind: 'workspace', id: 'w1' })).code, 400)
  assert.equal((await call('POST', '/plugins/dsh-scope-switch/apply', '{not json')).code, 400)
  assert.equal((await call('POST', '/plugins/dsh-scope-switch/apply', { kind: 'nope', id: 'x', off: [], on: [] })).code, 400)
  assert.equal(svc.readState().config.version, verBefore)
  assert.equal((await call('GET', '/plugins/dsh-scope-switch/nope')).code, 404)
})

test('apply(ctx)：无 contextMenus/webServer 也不抛，provide scopeSwitch', () => {
  const calls = []
  const ctx = { provide: (n, v) => calls.push(['provide', n, typeof v?.resolve]), emit: () => {}, logger: { warn: () => {}, info: () => {} } }
  let svc
  try { svc = pluginApply(ctx) } catch (e) { assert.fail('apply threw: ' + e.message) }
  assert.ok(svc && typeof svc.resolve === 'function')
  assert.deepEqual(calls[0].slice(0, 2), ['provide', 'scopeSwitch'])
})


test('resolve：workspaceId 缺省时经 workspaceIdForSession(sessionId) 解析 → 工作区层生效', () => {
  const dir = mk()
  const svc = createScopeSwitchService({ dir, workspaceIdForSession: (sid) => (sid === 's1' ? 'w1' : undefined) })
  svc.save({ workspaces: { w1: { off: ['row-b'], on: [] } }, sessions: {} })
  const r = svc.resolve({ baseId: 'standard', baseDumpHash: 'h', baseDisabled: [], sessionId: 's1' })
  assert.deepEqual(r.off, ['row-b']); assert.equal(r.workspaceId, 'w1')
  const r2 = svc.resolve({ baseId: 'standard', baseDumpHash: 'h', baseDisabled: [], sessionId: 'nope' })
  assert.deepEqual(r2.off, [])
})

test('apply(ctx)：listRows 接 compositionInventory（默认 preset 行）→ GET /state rows 非空；resolve 经 workspaceRegistry.sessionIds 得 workspaceId', async () => {
  const old = process.env.DSH_HOME
  process.env.DSH_HOME = mk()
  try {
    const inv = [
      { id: 'other', rows: [{ entryId: 'x', moduleName: 'X', enabled: true }] },
      { id: 'standard', isDefault: true, rows: [{ entryId: 'row-a', moduleName: 'mod-a', enabled: true }, { entryId: 'row-b', moduleName: 'mod-b', enabled: false }, { entryId: '', moduleName: 'bad' }] },
    ]
    const ctx = {
      provide: () => {}, emit: () => {}, logger: { warn: () => {} },
      get: (name) => name === 'agentPresets' ? { compositionInventory: async () => inv }
        : name === 'workspaceRegistry' ? { list: () => [{ id: 'w1', path: 'D:/w', sessionIds: ['s1'] }] } : undefined,
    }
    const svc = pluginApply(ctx)
    const rows = await svc.listRows()
    assert.deepEqual(rows, [{ id: 'row-a', label: 'mod-a', enabled: true }, { id: 'row-b', label: 'mod-b', enabled: false }])
    const w = svc.resolve({ baseId: 'standard', baseDumpHash: 'h', baseDisabled: [], sessionId: 's1' })
    assert.equal(w.workspaceId, 'w1')
    const h = createHttpHandler(svc)
    const req = new EventEmitter(); req.method = 'GET'; req.url = '/plugins/dsh-scope-switch/state?kind=workspace&workspaceId=w1'
    const res = { statusCode: 200, setHeader() {}, end(s) { this.out = s } }
    await h(req, res)
    const body = JSON.parse(res.out)
    assert.equal(res.statusCode, 200); assert.equal(body.rows.length, 2); assert.deepEqual(body.baseDisabled, ['row-b'])
  } finally {
    if (old === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = old
  }
})

test('GET /state：kind=session 无 workspaceId 参数 → 回退 workspaceIdOfSession，继承层/有效层含工作区 off', async () => {
  const dir = mk()
  const svc = createScopeSwitchService({ dir, listRows: () => [{ id: 'row-a', label: 'A', enabled: true }], workspaceIdForSession: (sid) => (sid === 's1' ? 'w1' : undefined) })
  svc.save({ workspaces: { w1: { off: ['row-b'], on: [] } }, sessions: {} })
  const h = createHttpHandler(svc)
  const req = new EventEmitter(); req.method = 'GET'; req.url = '/plugins/dsh-scope-switch/state?kind=session&sessionId=s1'
  const res = { statusCode: 200, setHeader() {}, end(s) { this.out = s } }
  await h(req, res)
  const body = JSON.parse(res.out)
  assert.equal(res.statusCode, 200); assert.deepEqual(body.inherited.off, ['row-b']); assert.deepEqual(body.effectiveOff, ['row-b'])
})
