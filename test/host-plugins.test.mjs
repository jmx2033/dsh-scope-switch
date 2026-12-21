// host 插件层（hostPlugins）：policy / config 三块 / service hostOffForSession / HTTP host 节 / apply 事件分流与行源
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { createScopeSwitchService, createHttpHandler, apply as pluginApply } from '../lib/index.js'
import { resolveHostOff } from '../lib/policy.js'

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'scope-switch-host-'))

const callHttp = async (svc, method, url, body) => {
  const h = createHttpHandler(svc)
  const req = new EventEmitter(); req.method = method; req.url = url
  const res = { statusCode: 200, setHeader() {}, end(s) { this.out = s } }
  const p = h(req, res)
  if (method === 'POST') { if (body !== undefined) req.emit('data', JSON.stringify(body)); req.emit('end') }
  await p
  return { code: res.statusCode, body: JSON.parse(res.out) }
}
const hostLayer = (off = [], on = []) => ({ off, on })

test('policy：resolveHostOff（session > workspace；on 撤销 off）', () => {
  assert.deepEqual(resolveHostOff({}), [])
  assert.deepEqual(resolveHostOff({ workspace: hostLayer(['a', 'b'], []) }), ['a', 'b'])
  assert.deepEqual(resolveHostOff({ workspace: hostLayer(['a', 'b'], ['b']) }), ['a'])
  assert.deepEqual(resolveHostOff({ workspace: hostLayer(['a'], []), session: hostLayer(['c'], ['a']) }), ['c'])
  assert.deepEqual(resolveHostOff({ workspace: { off: ['a'], on: ['a'] } }), [])
})

test('config：hostPlugins 校验/保存/update 保留/rollback 三块（旧 lastGood 缺 host 按空）', async () => {
  const dir = mk()
  const svc = createScopeSwitchService({ dir })
  // 非法 hostPlugins → schema 拒绝
  const bad = svc.save({ workspaces: {}, sessions: {}, hostPlugins: { workspaces: { w1: { off: 'x', on: [] } }, sessions: {} } })
  assert.equal(bad.saved, false)
  // 合法保存三块
  const r1 = svc.save({ workspaces: { w1: { off: ['r'], on: [] } }, sessions: {}, hostPlugins: { workspaces: { w1: { off: ['@probe/a'], on: [] } }, sessions: { s1: { off: ['@probe/b'], on: [] } } } })
  assert.equal(r1.saved, true); assert.equal(r1.version, 1)
  assert.deepEqual(svc.readState().config.hostPlugins.workspaces.w1.off, ['@probe/a'])
  // lastGood（三块，version 与当前一致）→ 之后的改动可回滚回它
  assert.equal(svc.writeLastGood(r1.config).ok, true)
  // update 传入三块；只改 sessions → hostPlugins 保留
  const u = svc.update((cur) => {
    assert.deepEqual(cur.hostPlugins.workspaces.w1.off, ['@probe/a'])
    assert.deepEqual(cur.hostPlugins.sessions.s1.off, ['@probe/b'])
    return { workspaces: cur.workspaces, sessions: { s9: { off: ['r2'], on: [] } }, hostPlugins: cur.hostPlugins }
  })
  assert.equal(u.saved, true)
  assert.deepEqual(svc.readState().config.hostPlugins.sessions.s1.off, ['@probe/b'])
  // 改成空 host 后再 rollback → 恢复三块
  svc.save({ workspaces: {}, sessions: {}, hostPlugins: { workspaces: {}, sessions: { s1: { off: [], on: [] } } } })
  const rb = await svc.rollback(() => true)
  assert.equal(rb.saved, true); assert.equal(rb.applied, true)
  const after = svc.readState().config
  assert.deepEqual(after.workspaces.w1.off, ['r'])
  assert.deepEqual(after.hostPlugins.workspaces.w1.off, ['@probe/a'])
  assert.deepEqual(after.hostPlugins.sessions.s1.off, ['@probe/b'])
  // 旧 lastGood 缺 hostPlugins → 回滚后无 hostPlugins 字段（视作空）
  const oldLast = { ...after }; delete oldLast.hostPlugins
  assert.equal(svc.writeLastGood(oldLast).ok, true)
  svc.save({ workspaces: {}, sessions: {}, hostPlugins: { workspaces: { w2: { off: ['x'], on: [] } }, sessions: {} } })
  await svc.rollback(() => true)
  assert.equal(svc.readState().config.hostPlugins, undefined)
})

test('service：hostOffForSession（workspace 归属 + session 覆盖/on）', () => {
  const dir = mk()
  const svc = createScopeSwitchService({ dir, workspaceIdForSession: (sid) => (sid === 's1' || sid === 's2' ? 'w1' : undefined) })
  assert.deepEqual(svc.hostOffForSession('s1'), [])
  svc.save({ workspaces: {}, sessions: {}, hostPlugins: { workspaces: { w1: { off: ['@probe/a'], on: [] } }, sessions: { s1: { off: ['@probe/b'], on: ['@probe/a'] } } } })
  assert.deepEqual(svc.hostOffForSession('s1'), ['@probe/b'])
  assert.deepEqual(svc.hostOffForSession('s2'), ['@probe/a'])
  assert.deepEqual(svc.hostOffForSession('nope'), [])
  assert.deepEqual(svc.hostOffForSession(undefined), [])
})

test('HTTP：GET /state 含 host 节（rows/layer/inheritedOff/effectiveOff）；POST /apply section 分流且互不覆盖', async () => {
  const dir = mk()
  const svc = createScopeSwitchService({
    dir,
    listRows: () => [{ id: 'row-a', label: 'A', enabled: true }],
    listHostPlugins: async () => [{ id: '@local/dsh-xfy-status', label: '@local/dsh-xfy-status', enabled: true }],
candidateRows: async () => [{ id: '@local/dsh-xfy-status', label: '@local/dsh-xfy-status', selected: true, installed: true, provisionalEligible: true, userAllowable: false, eligibleReasons: [], enabled: true }],
  })
  const s0 = await callHttp(svc, 'GET', '/plugins/dsh-scope-switch/state?kind=workspace&workspaceId=w1')
  assert.equal(s0.code, 200)
  assert.equal(s0.body.host.rows.length, 1)
  assert.deepEqual(s0.body.host.layer, { off: [], on: [] })
  // host 层保存（workspace）→ rows 节不受影响；再保存 rows 节 → hostPlugins 不丢
  const a1 = await callHttp(svc, 'POST', '/plugins/dsh-scope-switch/apply', { kind: 'workspace', id: 'w1', section: 'hostPlugins', off: ['@local/dsh-xfy-status'], on: [] })
  assert.equal(a1.code, 200); assert.equal(a1.body.saved, true)
  assert.deepEqual(svc.readState().config.hostPlugins.workspaces.w1.off, ['@local/dsh-xfy-status'])
  assert.equal(svc.readState().config.workspaces.w1, undefined)
  const a2 = await callHttp(svc, 'POST', '/plugins/dsh-scope-switch/apply', { kind: 'workspace', id: 'w1', off: ['row-a'], on: [] })
  assert.equal(a2.code, 200)
  assert.deepEqual(svc.readState().config.workspaces.w1.off, ['row-a'])
  assert.deepEqual(svc.readState().config.hostPlugins.workspaces.w1.off, ['@local/dsh-xfy-status'])
  const s1 = await callHttp(svc, 'GET', '/plugins/dsh-scope-switch/state?kind=workspace&workspaceId=w1')
  assert.deepEqual(s1.body.host.effectiveOff, ['@local/dsh-xfy-status'])
  assert.deepEqual(s1.body.effectiveOff, ['row-a'])
  // session 继承 workspace host off + 自身 on 撤销
  await callHttp(svc, 'POST', '/plugins/dsh-scope-switch/apply', { kind: 'session', id: 's1', section: 'hostPlugins', off: [], on: ['@local/dsh-xfy-status'] })
  const s2 = await callHttp(svc, 'GET', '/plugins/dsh-scope-switch/state?kind=session&sessionId=s1&workspaceId=w1')
  assert.deepEqual(s2.body.host.inheritedOff, ['@local/dsh-xfy-status'])
  assert.deepEqual(s2.body.host.effectiveOff, [])
  assert.deepEqual(s2.body.host.layer, { off: [], on: ['@local/dsh-xfy-status'] })
  // 非法 section
  const bad = await callHttp(svc, 'POST', '/plugins/dsh-scope-switch/apply', { kind: 'workspace', id: 'w1', section: 'nope', off: [], on: [] })
  assert.equal(bad.code, 400)
})

test('rollback 事件按两节实际差异分流（仅 host → host；仅 rows → rows；都变 → 两个；都不变 → 无）', async () => {
  const dir = mk()
  const events = []
  const svc = createScopeSwitchService({ dir, emit: (ev) => events.push(ev) })
  const r1 = svc.save({ workspaces: { w1: { off: ['r'], on: [] } }, sessions: {}, hostPlugins: { workspaces: { w1: { off: ['@probe/a'], on: [] } }, sessions: {} } })
  assert.equal(r1.saved, true)
  assert.equal(svc.writeLastGood(r1.config).ok, true)
  // 仅 host 变化 → 回滚只发 host 事件
  svc.update((cur) => ({ ...cur, hostPlugins: { workspaces: { w1: { off: ['@probe/b'], on: [] } }, sessions: {} } }))
  events.length = 0
  await svc.rollback(() => true)
  assert.deepEqual(events.filter((e) => e.type === 'effective-saved').map((e) => e.target?.section), ['hostPlugins'])
  // 仅 rows 变化（host 不动）→ 回滚只发 rows 事件
  svc.save({ workspaces: { w1: { off: ['r2'], on: [] } }, sessions: {}, hostPlugins: { workspaces: { w1: { off: ['@probe/a'], on: [] } }, sessions: {} } })
  assert.equal(svc.writeLastGood(svc.readState().config).ok, true)
  svc.update((cur) => ({ ...cur, workspaces: { w1: { off: ['r3'], on: [] } } }))
  events.length = 0
  await svc.rollback(() => true)
  assert.deepEqual(events.filter((e) => e.type === 'effective-saved').map((e) => e.target?.section), ['rows'])
  // 都不变 → 回滚不发事件（内容与 lastGood 相同）
  assert.equal(svc.writeLastGood(svc.readState().config).ok, true)
  events.length = 0
  const rbSame = await svc.rollback(() => true)
  assert.equal(rbSame.saved, true); assert.equal(rbSame.applied, true)
  assert.deepEqual(events.filter((e) => e.type === 'effective-saved'), [])
  // 两节都变 → 两个事件
  svc.save({ workspaces: { w9: { off: ['rx'], on: [] } }, sessions: {}, hostPlugins: { workspaces: { w9: { off: ['@probe/x'], on: [] } }, sessions: {} } })
  assert.equal(svc.writeLastGood(svc.readState().config).ok, true)
  svc.save({ workspaces: { w9: { off: ['ry'], on: [] } }, sessions: {}, hostPlugins: { workspaces: { w9: { off: ['@probe/y'], on: [] } }, sessions: {} } })
  events.length = 0
  await svc.rollback(() => true)
  assert.deepEqual(events.filter((e) => e.type === 'effective-saved').map((e) => e.target?.section).sort(), ['hostPlugins', 'rows'])
})

test('apply(ctx)：pluginManager 迟到时预热可懒重试；unknown 期间不把全部 host owner 当 off', async () => {
  const dir = mk()
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  let pmReady = false
  const ctx = {
    get: (n) => {
      if (n === 'pluginManager' && pmReady) {
        return { listBundles: async () => [
          { name: '@probe/a', enabled: true },
          { name: '@probe/b', enabled: false },
        ] }
      }
      if (n === 'loader') return { entries: () => [{ options: { name: '@probe/a' } }, { options: { name: '@probe/b' } }] }
      return undefined
    },
    provide: () => {},
  }
  try {
    const svc = pluginApply(ctx)
    // apply 时 pluginManager 尚不可用：selectedUnknown=true，但不能把 a/b 都当 off（否则全工具被屏蔽）
    assert.deepEqual(svc.hostOffForSession('s1'), [])
    // 服务出现后：任一次查询触发懒预热，解析完成后按实际 enabled 计算（b 未启用 → off=['@probe/b']）
    pmReady = true
    assert.deepEqual(svc.hostOffForSession('s1'), [])
    await new Promise((r) => setTimeout(r, 0))
    assert.deepEqual(svc.hostOffForSession('s1'), ['@probe/b'])
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
  }
})

test('apply(ctx)：bundle 内部实现包（非 bundleKey）不会被当成 loaded owner 全量屏蔽', async () => {
  const dir = mk()
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  const ctx = {
    get: (n) => {
      if (n === 'pluginManager') return { listBundles: async () => [
        { name: '@probe/base', enabled: true },
        { name: '@local/dsh-session-collab', enabled: true },
        { name: '@probe/disabled', enabled: false },
      ] }
      // 真实 loader.entries()：bundle 展开后的实现包 + 本地插件自身包名 + 一个加载中的非选中 bundle
      if (n === 'loader') return { entries: () => [
        { options: { name: '@deepseek-ai/dsh-tools' } },
        { options: { name: '@deepseek-ai/dsh-system-prompt' } },
        { options: { name: '@local/dsh-session-collab' } },
        { options: { name: '@probe/disabled' } },
      ] }
      return undefined
    },
    provide: () => {},
  }
  try {
    const svc = pluginApply(ctx)
    await new Promise((r) => setTimeout(r, 0))
    const off = svc.hostOffForSession('s1')
    // 仅未启用的 bundle 自身 off；@deepseek-ai/* 内部实现包与已选中的本地插件都不在 off 里
    assert.deepEqual(off, ['@probe/disabled'])
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
  }
})

test('apply(ctx)：listHostPlugins 接 pluginManager.listBundles（installed 行）；事件按 section 分流', async () => {
  const dir = mk()
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  const emitted = []
  const ctx = {
    get: (n) => {
if (n === 'profileContext') return { home: dir };
      if (n === 'pluginManager') return { listBundles: async () => [
        { name: '@local/dsh-xfy-status', title: '', installed: true, enabled: true },
        { name: 'not-installed', installed: false },
        { name: 'no-flag' },
] , scopeCandidates: async () => [
  { bundleKey: '@local/dsh-xfy-status', selected: true, installed: true, eligible: true, reasons: [] },
  { bundleKey: 'no-flag', selected: true, installed: true, eligible: true, reasons: [] },
] }
      return undefined
    },
    emit: (name, ev) => emitted.push({ name, ev }),
    provide: () => {},
  }
  try {
    const svc = pluginApply(ctx)
    const rows = await svc.listHostPlugins()
    assert.deepEqual(rows.map((r) => r.id), ['@local/dsh-xfy-status', 'no-flag'])
    // host section 保存 → host-plugins/effective-saved；默认 rows → agent-preset/effective-saved
    svc.update((cur) => ({ ...cur, hostPlugins: { workspaces: { w1: { off: ['@local/dsh-xfy-status'], on: [] } }, sessions: {} } }), { target: { kind: 'workspace', id: 'w1', section: 'hostPlugins' } })
    svc.update((cur) => ({ ...cur, workspaces: { w1: { off: ['row-a'], on: [] } } }), { target: { kind: 'workspace', id: 'w1', section: 'rows' } })
    assert.deepEqual(emitted.map((e) => e.name), ['host-plugins/effective-saved', 'agent-preset/effective-saved'])
    assert.equal(emitted[0].ev.target.section, 'hostPlugins')
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
  }
})

test('apply(ctx)：listHostPlugins 走 candidateRows 唯一归一（selected/userAllowable/installed）', async () => {
const dir = mk()
const prevHome = process.env.DSH_HOME
process.env.DSH_HOME = dir
const ctx = {
get: (n) => {
if (n === 'profileContext') return { home: dir };
if (n === 'pluginManager') return {
listBundles: async () => [],
scopeCandidates: async () => [
{ bundleKey: '@local/on', selected: true, installed: true, eligible: true, reasons: [] },
{ bundleKey: '@local/off-cand', selected: false, installed: true, eligible: true, reasons: ['no-user-ack'] },
{ bundleKey: '@local/blocked', selected: false, installed: true, eligible: false, reasons: ['foreign-id'] },
],
}
return undefined
},
emit: () => {}, provide: () => {},
}
try {
const svc = pluginApply(ctx)
const rows = await svc.listHostPlugins()
assert.deepEqual(rows.map((r) => r.id), ['@local/on', '@local/off-cand', '@local/blocked'])
const on = rows[0], cand = rows[1], blocked = rows[2]
assert.equal(on.selected, true); assert.equal(on.userAllowable, false)
assert.equal(cand.selected, false); assert.equal(cand.provisionalEligible, true); assert.equal(cand.userAllowable, true)
assert.equal(blocked.selected, false); assert.equal(blocked.provisionalEligible, false); assert.equal(blocked.userAllowable, false)
assert.deepEqual(blocked.eligibleReasons, ['foreign-id'])
} finally {
if (prevHome === undefined) delete process.env.DSH_HOME
else process.env.DSH_HOME = prevHome
}
})


// ===== G3 防事故探针（对应 2026-12-18-tool-mask-owner-mismatch 复盘）=====
test('G3-1: 无禁用配置时 /state 的 host.inheritedOff/effectiveOff 均为 []', async () => {
  const dir = mk()
const prevHome = process.env.DSH_HOME; process.env.DSH_HOME = dir
  const ctx = {
    get: (n) => {
      if (n === 'profileContext') return { home: dir }
      if (n === 'pluginManager') return { listBundles: async () => [], scopeCandidates: async () => [], scopeProfileContext: () => ({ home: dir }), scopeOwners: (k) => ({ ownerKeys: [k] }) }
      return undefined
    },
    emit: () => {}, provide: () => {}, inject: () => {},
  }
  const svc = pluginApply(ctx)
  const handler = createHttpHandler(svc)
  const url = '/plugins/dsh-scope-switch/state?kind=session&sessionId=s1'
  // 用内联轻量 req/res（不依赖其它测试的导出）
  const out = await new Promise((resolve) => {
    const listeners = {}
    const req = { method: 'GET', url, headers: { host: 'localhost' }, on: (e, f) => { (listeners[e] ||= []).push(f) } }
    const res = { statusCode: 200, setHeader() {}, end(s) { resolve({ code: res.statusCode, body: s ? JSON.parse(s) : null }) } }
    Promise.resolve(handler(req, res)).catch((e) => resolve({ code: 500, body: { error: String(e && e.message || e) } }))
    setImmediate(() => { for (const f of listeners.end || []) f() })
  })
  assert.equal(out.code, 200)
  assert.deepEqual(out.body.host.inheritedOff, [])
  assert.deepEqual(out.body.host.effectiveOff, [])
  assert.ok(out.body.host.provisional, 'host.provisional 嵌套视图应存在')
  assert.deepEqual(out.body.host.provisional.desired, [])
  if (prevHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevHome
  if (prevHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevHome
})

test('G3-2: 预热迟到→恢复后，无禁用配置 off 仍为 []（等待预热真正完成）', async () => {
  const dir = mk()
const prevHome = process.env.DSH_HOME; process.env.DSH_HOME = dir
  let pm, injectCb
  const ctx = {
    get: (n) => n === 'pluginManager' ? pm : undefined,
    emit: () => {}, provide: () => {},
    inject: (deps, cb) => { if (Array.isArray(deps) && deps.includes('pluginManager')) injectCb = cb },
  }
  const svc = pluginApply(ctx)
  assert.deepEqual(svc.hostOffForSession('s1'), [], 'pm 迟到期间 off=[]（unknown 不屏蔽）')
  pm = { listBundles: async () => [{ name: '@deepseek-ai/dsh-tools', enabled: true }], scopeCandidates: async () => [{ bundleKey: '@deepseek-ai/dsh-tools', selected: true, installed: true }] }
  assert.equal(typeof injectCb, 'function', 'apply 应注册 pluginManager inject 回调')
  injectCb()
  let ready = false
  for (let i = 0; i < 30; i++) {
    const st = svc.hostState()
    if (st.selected && st.selected.includes('@deepseek-ai/dsh-tools') && st.ignoreScope === false) { ready = true; break }
    await new Promise((r) => setTimeout(r, 5))
  }
  assert.ok(ready, '预热必须真正完成（selected 恢复且 ignoreScope=false），不能用 unknown 状态蒙混')
  assert.deepEqual(svc.hostOffForSession('s1'), [], '预热恢复且无禁用配置时 off 应仍为 []')
  if (prevHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevHome
  if (prevHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevHome
})

test('G3-3: 真实 loader 内部实现包存在但只有未启用 bundle owner 进 off', async () => {
  const prev = process.env.DSH_HOME
  const dir = mk()
  process.env.DSH_HOME = dir
  fs.mkdirSync(path.join(dir, 'plugin-scope'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'plugin-scope', 'config.json'), JSON.stringify({
    version: 1, workspaces: {}, sessions: {},
    hostPlugins: { workspaces: { w1: { off: [], on: ['@local/disabled-one'] } }, sessions: {} },
  }))
  // 真实 loader entries：内部实现包（dsh-tools/dsh-skill）+ 未启用 bundle 的实现包
  const loader = { entries: () => [
    { options: { name: '@deepseek-ai/dsh-tools' } },
    { options: { name: '@deepseek-ai/dsh-skill' } },
    { options: { name: '@local/disabled-one' } },
  ] }
  // pluginManager 只声明未启用 bundle（内部实现包不是 bundle，不在 bundleNames）
  const pm = {
    listBundles: async () => [{ name: '@local/disabled-one', enabled: false }],
    scopeCandidates: async () => [{ bundleKey: '@local/disabled-one', selected: false, installed: true, eligible: true, reasons: ['no-user-ack'] }],
    scopeOwners: (k) => ({ entryIds: [], ownerKeys: [k], eligible: true }),
    scopeProfileContext: () => ({ home: dir }),
  }
  let injectCb
  const ctx = {
    get: (n) => n === 'pluginManager' ? pm : (n === 'loader' ? loader : (n === 'profileContext' ? { home: dir } : undefined)),
    emit: () => {}, provide: () => {},
    inject: (deps, cb) => { if (Array.isArray(deps) && deps.includes('pluginManager')) injectCb = cb },
  }
  try {
    const svc = pluginApply(ctx)
    if (typeof injectCb === 'function') injectCb()
    let ready = false
    for (let i = 0; i < 30; i++) {
      const st = svc.hostState()
      if (st.ignoreScope === false && st.loaded && st.loaded.includes('@local/disabled-one')) { ready = true; break }
      await new Promise((r) => setTimeout(r, 5))
    }
    assert.ok(ready, '预热应算出 loadedOwners 含未启用 bundle owner、ignoreScope=false')
    const off = svc.hostOffForSession('s1')
    assert.deepEqual(off, ['@local/disabled-one'], 'off 精确等于未启用 bundle owner（内部实现包 dsh-tools/dsh-skill 不进 off）')
  } finally { if (prev === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prev }
})
