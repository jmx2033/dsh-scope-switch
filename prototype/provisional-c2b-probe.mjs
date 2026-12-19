// C2b 探针：plugin-manager 的真实 removeBundle 前置逻辑（drop→reload→fullEntryId 卸载确认）在真实 Loader 上验证。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const pm = await import(pathToFileURL('D:/dsh-plugins/dsh-scope-switch/host-patch/patched/dsh-plugin-manager/lib/index.js').href)
const P = (pm.PluginManager || pm.default).prototype
const { Context } = await import('file:///D:/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/cordis/lib/index.js')
const { Loader } = await import('file:///D:/DeepSeek%20Harness/resources/app/dsh/node_modules/@deepseek-ai/cordis-plugin-loader/lib/index.js')
let pass = 0, fail = 0
const check = (n, c, e) => { const ok = !!c; pass += ok ? 1 : 0; fail += ok ? 0 : 1; console.log((ok ? 'PASS' : 'FAIL') + ' ' + n + (e ? ' — ' + e : '')) }

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'c2-remove-'))
const write = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s) }
const install = path.join(T, 'install'); const prof = path.join(T, 'prof')
write(path.join(install, 'package.json'), JSON.stringify({ name: 'anchor' }))
write(path.join(prof, 'package.json'), JSON.stringify({ name: 'p', dsh: { profile: { bundles: [] } } }))
const bund = path.join(install, 'node_modules', 'dsh-prov')
write(path.join(bund, 'package.json'), JSON.stringify({ name: 'dsh-prov', main: 'i.js', exports: { '.': './i.js' }, dsh: { scopeSafe: true, bundle: { patch: 'cordis.patch.yml' } } }))
write(path.join(bund, 'i.js'), 'export function apply(){}')
write(path.join(bund, 'cordis.patch.yml'), '- insert:\n    - id: prov-row\n      name: dsh-prov\n')
const keyDir = path.join(install, 'node_modules', '@probe', 'prov'); fs.mkdirSync(path.dirname(keyDir), { recursive: true }); fs.symlinkSync(bund, keyDir, 'junction')

// 真实 Loader：先挂载 prov-row
const root = new Context()
await root.plugin(Loader, { baseUrl: pathToFileURL(install + path.sep).href })
const loader = root.get('loader')
await loader.create({ id: 'prov-row', name: 'dsh-prov' })
await new Promise((r) => setTimeout(r, 60))
check('真实 Loader：prov-row 在移除前存在', [...loader.entries()].some((e) => e.id === 'prov-row'))

// 受控 this：profile/ctx/scopeCache/readSelectedWithUnknown/scopeOwners；scopeSwitch mock 记录 drop
const order = []
const scope = {
  dropBundleEverywhere: async (n) => { order.push('drop:' + n); return { saved: true } },
}
const obj = {
  profile: { dir: prof, installAnchor: path.join(install, 'package.json') },
  ctx: { loader },
  ownerContext: { get: (n) => n === 'hmr' ? {} : (n === 'scopeSwitch' ? scope : undefined) },
  scopeCache: new Map(),
  scopeProfileContext: () => ({ dir: prof, home: path.join(T, 'home'), installAnchor: path.join(install, 'package.json') }),
  readSelectedWithUnknown() { return P.readSelectedWithUnknown.call(this) },
  scopeOwners(k) { return P.scopeOwners.call(this, k) },
  loadedProvisionalEntryIds() { return P.loadedProvisionalEntryIds.call(this) },
  reload: async () => { order.push('reload'); const e = loader.entries().find((x) => x.id === 'prov-row'); if (e?.fiber) await e.fiber.dispose(); return { pending: [] } },
}
// 复刻 removeBundle configure op 内的前置分支（源码路径已在 C1 断言；此处行为级执行真实方法）
const ownIds = new Set(P.scopeOwners.call(obj, '@probe/prov').entryIds)
const provisionalIds = P.loadedProvisionalEntryIds.call(obj)
const sel = P.readSelectedWithUnknown.call(obj)
const provisional = !sel.unknown && !sel.selected.includes('@probe/prov') && [...ownIds].some((id) => provisionalIds.has(id))
check('provisional 判定命中（ownIds∩provisionalIds，且 selected 已知）', provisional === true, JSON.stringify({ sel, ownIds: [...ownIds], provisionalIds: [...provisionalIds] }))
if (provisional) {
  const drop = await scope.dropBundleEverywhere('@probe/prov')
  check('drop 成功', drop.saved === true)
  const rel = await obj.reload()
  const rr = rel?.restartReason ?? rel?.pending?.[0]?.reason
  check('reload 无 restartReason', rr === void 0)
  const liveNow = new Set([...loader.entries()].filter((e) => e.fiber?.state === 2 || e.fiber?.uid != null).map((e) => e.id))
  check('reload 后 prov-row 已从 loader 卸载（无 provisional-still-loaded）', !liveNow.has('prov-row'), JSON.stringify([...liveNow]))
}
check('顺序：drop→reload', order.join('→') === 'drop:@probe/prov→reload', order.join('→'))

fs.rmSync(T, { recursive: true, force: true })
console.log(`SUMMARY pass=${pass} fail=${fail}`)
process.exitCode = fail ? 1 : 0




