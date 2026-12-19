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


const tmp = (prefix) => fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', prefix))
const write = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s) }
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
    readSelectedWithUnknown() { return P.readSelectedWithUnknown.call(this) },
    profile: { dir: 'D:/nonexistent-prof' },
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
    ctx: { loader: { entries: () => [{ id: 'e1', fiber: { state: 2, uid: 1 } }, { id: 'e2', fiber: { state: 2, uid: 2 } }] } },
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
test('C1-6: patch 文件变化（package.json 不变）→ scopeOwners stamp drift 失效', () => {
  const root = tmp('c1-drift-')
  const prof = path.join(root, 'prof'); const bund = path.join(root, 'install', 'node_modules', 'b')
  write(path.join(prof, 'package.json'), JSON.stringify({ name: 'p', dsh: { profile: { bundles: [] } } }))
  write(path.join(root, 'install', 'package.json'), JSON.stringify({ name: 'anchor' }))
  write(path.join(bund, 'package.json'), JSON.stringify({ name: 'b', main: 'i.js', dsh: { bundle: { patch: 'cordis.patch.yml' } } }))
  write(path.join(bund, 'i.js'), 'export function apply(){}')
  const patch = path.join(bund, 'cordis.patch.yml')
  write(patch, '- insert:\n    - id: a\n      name: b\n')
  const obj = {
    scopeCache: new Map(), profile: { dir: prof },
    scopeProfileContext: () => ({ dir: prof, home: path.join(root, 'home'), installAnchor: path.join(root, 'install', 'package.json') }),
    readSelectedWithUnknown() { return P.readSelectedWithUnknown.call(this) },
  }
  const a = P.scopeOwners.call(obj, 'b')
  const b = P.scopeOwners.call(obj, 'b')
  assert.equal(a, b, '未变化时缓存命中')
  // 只改 patch 文件（mtime 增大）
  fs.writeFileSync(patch, '- insert:\n    - id: a\n      name: b\n    - id: c\n      name: b\n')
  const st = fs.statSync(patch); fs.utimesSync(patch, st.atime, new Date(Date.now() + 5000))
  const c = P.scopeOwners.call(obj, 'b')
  assert.notEqual(c, a, 'patch 文件变化应使缓存失效（返回新对象）')
  fs.rmSync(root, { recursive: true, force: true })
})

test('C1-7: selected 结构错误（bundles 为字符串）→ unknown=true（fail-closed）', () => {
  const root = tmp('c1-sel-')
  write(path.join(root, 'package.json'), JSON.stringify({ name: 'p', dsh: { profile: { bundles: 'not-array' } } }))
  const obj = { profile: { dir: root } }
  assert.deepEqual(P.readSelectedWithUnknown.call(obj), { selected: [], unknown: true })
  fs.rmSync(root, { recursive: true, force: true })
})

test('C1-8: cold-path ownIds-first（removeBundle 判定顺序：先 scopeOwners 后 loadedProvisionalEntryIds）', () => {
  // 从源码静态确认顺序（行为级顺序由真实 removeBundle 集成测试覆盖，此处断言生成物文本顺序）
  const m = SRC.match(/const ownIds = new Set\(this\.scopeOwners\(name\)\?\.entryIds \?\? \[\]\);\s*\n\s*const provisionalIds = this\.loadedProvisionalEntryIds\(\)/)
  assert.ok(m, 'removeBundle 必须先 scopeOwners(name) 填缓存再取 provisionalIds')
})

test('C1-9: reload 后仍 loaded → provisional-still-loaded 中止（源码路径断言）', () => {
  assert.match(SRC, /if \(\[\.\.\.ownIds\]\.some\(\(id\) => liveNow\.has\(id\)\)\) throw new ManagementFailure\("provisional-still-loaded"\)/)
})

test('C1-10: scopeOwners 在 scopeProfileContext()=null 时返回确定失败（不解引用空值）', () => {
  const obj = { scopeCache: new Map(), scopeProfileContext: () => null }
  let out
  try { out = P.scopeOwners.call(obj, '@probe/x') } catch (e) { assert.fail('scopeOwners 不应抛错: ' + e.message) }
  assert.equal(out.eligible, false)
  assert.deepEqual(out.entryIds, [])
  assert.deepEqual(out.ownerKeys, [])
  assert.ok(out.reasons.includes('profile-context-unavailable'))
})
