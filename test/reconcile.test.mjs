// reconcile 接线：apply 注入的 svc.reconcileProvisional 必须调用 pluginManager.reload()（非不存在的 reconcileProvisional）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../lib/index.js'

const mkCtx = (pm) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-direct-'))
  return { ctx: { get: (n) => n === 'pluginManager' ? pm : (n === 'profileContext' ? { home: dir } : undefined), emit: () => {}, provide: () => {}, inject: () => {} }, dir }
}

test('R-1: svc.reconcileProvisional() 调用 pluginManager.reload()', async () => {
  let reloaded = 0
  const pm = { configure: (fn) => fn(), reload: async () => { reloaded++; return { warnings: [] } } }
  const { ctx } = mkCtx(pm)
  const svc = apply(ctx)
  assert.equal(typeof svc.reconcileProvisional, 'function')
  const r = await svc.reconcileProvisional()
  assert.equal(reloaded, 1)
  assert.deepEqual(r, { warnings: [] })
})

test('R-2: pluginManager 迟到（apply 时未就绪）→ 调用时懒解析仍能 reload', async () => {
  let pm, reloaded = 0
  const { ctx } = mkCtx(undefined)
  const svc = apply(ctx)
  pm = { configure: (fn) => fn(), reload: async () => { reloaded++; return { warnings: [] } } }
  // ctx.get 闭包引用可变 pm
  ctx.get = (n) => n === 'pluginManager' ? pm : undefined
  await svc.reconcileProvisional()
  assert.equal(reloaded, 1)
})

test('R-3: reload 返回 restartReason 原样透传', async () => {
  const pm = { configure: (fn) => fn(), reload: async () => ({ restartReason: 'compat' }) }
  const { ctx } = mkCtx(pm)
  const svc = apply(ctx)
  assert.deepEqual(await svc.reconcileProvisional(), { restartReason: 'compat' })
})

test('R-4: 无 pluginManager → 返回 plugin-manager-unavailable（不抛）', async () => {
  const { ctx } = mkCtx(undefined)
  const svc = apply(ctx)
  const r = await svc.reconcileProvisional()
  assert.equal(r.restartReason, 'plugin-manager-unavailable')
})

test('R-5: reload 在 configure()（hmr.runExclusive）内调用', async () => {
  let exclusive = false, reloaded = false
  const pm = { configure: (fn) => { exclusive = true; try { return fn() } finally { exclusive = false } }, reload: async () => { reloaded = exclusive; return { warnings: [] } } }
  const { ctx } = mkCtx(pm)
  const svc = apply(ctx)
  await svc.reconcileProvisional()
  assert.equal(reloaded, true, 'reload 必须在 configure 回调（runExclusive）内执行')
})
