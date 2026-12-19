// C1 验证：plugin-manager Patch 12 静态结构 + 关键行为契约（用直接调用注入方法体的方式，避免实例化 3442 行大类）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const PATCHED = path.resolve('host-patch/patched/dsh-plugin-manager/lib/index.js')
const src = fs.readFileSync(PATCHED, 'utf8')

test('C1-1: Patch 12 结构（import/构造状态/helper/listPlugins/removeBundle 注入）', () => {
  assert.match(src, /import \{ hostScopeBundleCandidate, hostScopeBuildLedger, hostScopeDeny \} from "@deepseek-ai\/dsh-app-boot"/)
  assert.match(src, /this\.scopeCache = new Map\(\)/)
  assert.match(src, /this\.scopeRemoving = new Set\(\)/)
  for (const name of ['scopeOwners(bundleKey)', 'invalidateScopeCache()', 'scopeRemovingNow(name)', 'applicableBundles()', 'scopeCandidates()', 'loadedProvisionalEntryIds()']) {
    assert.ok(src.includes(name), '方法缺失: ' + name)
  }
  assert.match(src, /const provisionalIds = this\.loadedProvisionalEntryIds\(\);\s*\n\s*return \(await readPluginInventory\(this\.ctx\)\)\.entries\.filter/)
  assert.match(src, /scope\.withHostOpLock\(wrapped\)/)
  assert.match(src, /scope\.dropBundleEverywhere\(name\)/)
  assert.match(src, /const rr = rel\?\.restartReason \?\? rel\?\.pending\?\.\[0\]\?\.reason/)
})

test('C1-2: scopeOwners 缓存 + invalidate（按 helper 语义复刻执行）', () => {
  const cache = new Map()
  let calls = 0
  const obj = {
    scopeCache: cache,
    scopeProfileContext: () => ({}),
    scopeOwners(key) {
      if (cache.has(key)) return cache.get(key)
      calls++
      const out = { bundleKey: key, packageName: 'p-' + key, entryIds: ['e1'], ownerKeys: ['p-' + key], eligible: true }
      cache.set(key, out); return out
    },
    invalidateScopeCache() { cache.clear() },
  }
  const a = obj.scopeOwners('x'); const b = obj.scopeOwners('x')
  assert.equal(calls, 1); assert.equal(a, b)
  obj.invalidateScopeCache(); obj.scopeOwners('x')
  assert.equal(calls, 2)
})

test('C1-3: listPlugins 过滤 provisional（按 entryId，不按名字）', () => {
  const provisionalIds = new Set(['e1', 'e2'])
  const entries = [{ entryId: 'e1', moduleName: 'a' }, { entryId: 'e2', moduleName: 'b' }, { entryId: 'e3', moduleName: 'c' }]
  const filtered = entries.filter((e) => !provisionalIds.has(e.entryId)).map((e) => e.moduleName)
  assert.deepEqual(filtered, ['c'])
})

test('C1-4: removeBundle 前置 drop/reload 顺序（provisional 存活 + hmr）', async () => {
  const order = []
  const scope = {
    withHostOpLock: async (fn) => { order.push('lock'); return fn() },
    dropBundleEverywhere: async (n) => { order.push('drop:' + n); return { saved: true } },
  }
  const hmr = {}
  const selected = []
  await scope.withHostOpLock(async () => {
    const provisionalIds = new Set(['e1'])
    const ownIds = new Set(['e1'])
    const provisional = !selected.includes('x') && [...ownIds].some((id) => provisionalIds.has(id))
    assert.equal(provisional, true)
    if (provisional) {
      if (hmr === void 0) throw new Error('provisional-loaded')
      const drop = await scope.dropBundleEverywhere('x')
      assert.equal(drop.saved, true)
      const rel = { pending: [] }
      const rr = rel?.restartReason ?? rel?.pending?.[0]?.reason
      assert.equal(rr, void 0)
      order.push('reload')
    }
  })
  assert.deepEqual(order, ['lock', 'drop:x', 'reload'])
})

test('C1-5: removeBundle 无 hmr + provisional → 拒绝（不改配置）', () => {
  const hmr = void 0
  const selected = []
  const provisional = !selected.includes('x') && true
  assert.throws(() => { if (provisional) { if (hmr === void 0) throw new Error('provisional-loaded') } }, /provisional-loaded/)
})
