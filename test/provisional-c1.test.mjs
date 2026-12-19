// C1 测试：直接调用生成补丁里 PluginManager.prototype 的真实方法（受控 this），不是手写副本
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const SRC = fs.readFileSync(path.resolve('host-patch/patched/dsh-plugin-manager/lib/index.js'), 'utf8')
const mod = await import(pathToFileURL(path.resolve('host-patch/patched/dsh-plugin-manager/lib/index.js')).href)
const PM = mod.PluginManager || mod.default
const P = PM.prototype

test('C1-1: Patch 12 结构（import/构造状态/helper/listPlugins/removeBundle 注入）', () => {
  assert.match(SRC, /import \{ hostScopeBundleCandidate, hostScopeBuildLedger, hostScopeDeny \} from "@deepseek-ai\/dsh-app-boot"/)
  assert.match(SRC, /this\.scopeCache = new Map\(\)/)
  assert.match(SRC, /this\.scopeRemoving = new Set\(\)/)
  for (const name of ['scopeOwners', 'invalidateScopeCache', 'scopeRemovingNow', 'applicableBundles', 'scopeCandidates', 'loadedProvisionalEntryIds', 'readSelectedWithUnknown']) assert.equal(typeof P[name], 'function', '方法缺失: ' + name)
  assert.match(SRC, /const provisionalIds = this\.loadedProvisionalEntryIds\(\);\s*\n\s*return \(await readPluginInventory\(this\.ctx\)\)\.entries\.filter/)
  assert.match(SRC, /scope\.withHostOpLock\(wrapped\)/)
  assert.match(SRC, /provisional-still-loaded/)
})

test('C1-2: 真实 scopeOwners 缓存 + drift 失效（prototype 方法）', () => {
  // 受控 this：scopeProfileContext 指向假目录；statSync 由真实 fs 提供（用不存在的目录 → stamp='x' 稳定）
  const obj = {
    scopeCache: new Map(),
    scopeProfileContext: () => ({ dir: 'D:/nonexistent-prof', home: 'D:/home', installAnchor: 'D:/anchor' }),
  }
  // scopeOwners 内部调 hostScopeBundleCandidate（真实 import 到 patched 模块作用域）→ 在假目录返回 unresolved，out 稳定
  const a = P.scopeOwners.call(obj, '@probe/x')
  const b = P.scopeOwners.call(obj, '@probe/x')
  assert.equal(a, b, '缓存命中应返回同一对象')
  assert.equal(obj.scopeCache.size, 1)
  // 缓存结构为 {stamp,out}
  assert.ok(obj.scopeCache.get('@probe/x') && 'stamp' in obj.scopeCache.get('@probe/x'))
  P.invalidateScopeCache.call(obj)
  assert.equal(obj.scopeCache.size, 0)
})

test('C1-3: 真实 readSelectedWithUnknown（prototype 方法）selected 不可读 → unknown', () => {
  const obj = { profile: { dir: 'D:/nonexistent-prof' } }
  const r = P.readSelectedWithUnknown.call(obj)
  assert.deepEqual(r, { selected: [], unknown: true })
})

test('C1-4: 真实 loadedProvisionalEntryIds（prototype 方法）unknown 不误判 + 冷缓存', () => {
  const obj = {
    ctx: { loader: { entries: () => [{ id: 'e1' }, { id: 'e2' }] } },
    profile: { dir: 'D:/nonexistent-prof' },
    scopeCache: new Map(),
    scopeProfileContext: () => ({ dir: 'D:/nonexistent-prof', home: 'D:/home', installAnchor: 'D:/anchor' }),
    readSelectedWithUnknown() { return P.readSelectedWithUnknown.call(this) },
  }
  // unknown（profile 不存在）→ 空，避免误 drop
  assert.deepEqual([...P.loadedProvisionalEntryIds.call(obj)], [])
  // 模拟 selected 可读：用一个假 profile 目录写 package.json
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'c1-prof-'))
  fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'p', dsh: { profile: { bundles: [] } } }))
  const obj2 = { ...obj, profile: { dir: tmp }, scopeProfileContext: () => ({ dir: tmp, home: 'D:/home', installAnchor: 'D:/anchor' }) }
  obj2.scopeCache.set('b', { stamp: 'x', out: { entryIds: ['e1'] } })
  const ids = [...P.loadedProvisionalEntryIds.call(obj2)]
  assert.ok(ids.includes('e1'), '非 selected 且 live 的 entryId 应返回')
  assert.ok(!ids.includes('e2'))
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('C1-5: 真实 scopeRemovingNow（prototype 方法）', () => {
  const obj = { scopeRemoving: new Set(['x']) }
  assert.equal(P.scopeRemovingNow.call(obj, 'x'), true)
  assert.equal(P.scopeRemovingNow.call(obj, 'y'), false)
})
