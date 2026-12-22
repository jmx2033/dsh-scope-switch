// scopeStatusCache 失效机制：全局 bundle 被移除后（selected 变化）必须重新预热，
// 使未 on 的会话 effectiveOff 含其 owner（反向启用隔离生效）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply as pluginApply } from '../lib/index.js'

function fixtures() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scope-switch-refresh-'))
  const state = { selected: true }
  const onHandlers = {}
  const pm = {
    listBundles: async () => [
      { name: '@probe/a', enabled: state.selected, installed: true },
      { name: '@probe/base', enabled: true, installed: true },
    ],
    scopeCandidates: async () => [
      { bundleKey: '@probe/a', selected: state.selected, installed: true, eligible: true, reasons: [] },
      { bundleKey: '@probe/base', selected: true, installed: true, eligible: true, reasons: [] },
    ],
    scopeOwners: (k) => ({ ownerKeys: [k] }),
  }
  const ctx = {
    get: (n) => {
      if (n === 'pluginManager') return pm
      if (n === 'loader') return {
        entries: () => [
          { options: { name: '@probe/a' } },
          { options: { name: '@probe/base' } },
        ],
      }
      return undefined
    },
    emit: () => {}, provide: () => {}, inject: () => {},
    on: (name, cb) => { (onHandlers[name] ||= []).push(cb); return () => {} },
  }
  return { dir, state, onHandlers, ctx }
}

const tick = () => new Promise((r) => setTimeout(r, 8))

test('scopeStatus 缓存失效：全局 bundle 移除后未 on 的会话 effectiveOff 含其 owner', async () => {
  const { dir, state, ctx } = fixtures()
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    const svc = pluginApply(ctx)
    await tick()
    // 初始：@probe/a 是 selected（全局启用）→ 不在 off
    assert.deepEqual(svc.hostOffForSession('s1'), [])
    // 全局移除 @probe/a（profile bundles 不再含它）
    state.selected = false
    svc.invalidateScopeStatus()
    await tick()
    // 未 on 的会话必须屏蔽它（反向启用隔离生效）
    assert.ok(svc.hostOffForSession('s1').includes('@probe/a'), 'hostOffForSession 应含 @probe/a')
    const st = svc.hostState(undefined, 'w1')
    assert.deepEqual(st.selected, ['@probe/base'], 'selectedKeys 已重新预热')
    assert.ok(st.effectiveOff.includes('@probe/a'), 'effectiveOff 应含 @probe/a')
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
  }
})

test('plugin-manager/changed 事件触发 scopeStatus 重新预热', async () => {
  const { dir, state, onHandlers, ctx } = fixtures()
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    const svc = pluginApply(ctx)
    await tick()
    assert.deepEqual(svc.hostOffForSession('s1'), [])
    state.selected = false
    for (const cb of onHandlers['plugin-manager/changed'] ?? []) cb({ reason: 'remove' })
    await tick()
    assert.ok(svc.hostOffForSession('s1').includes('@probe/a'), '事件后应重新预热并屏蔽 @probe/a')
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
  }
})

test('重新预热失败不制造 unknown 空窗：保留旧 selectedKeys 直到拿到新结果', async () => {
  const { dir, state, ctx } = fixtures()
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    const svc = pluginApply(ctx)
    await tick()
    // 让重新预热抛错 → 旧 selectedKeys 仍可用（ready 不被重置）
    const pm = ctx.get('pluginManager')
    const orig = pm.scopeCandidates
    pm.scopeCandidates = async () => { throw new Error('boom') }
    pm.listBundles = async () => { throw new Error('boom') }
    state.selected = false
    svc.invalidateScopeStatus()
    await tick()
    // 仍以旧值判断（@probe/a 仍是 selected，不在 off）；不应变成“全部 off”或崩溃
    const off = svc.hostOffForSession('s1')
    assert.equal(off.includes('@probe/base'), false, '失败后不应误把 selected 的 base 屏蔽')
    pm.scopeCandidates = orig
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
  }
})
