// C2 探针：真实 readProfilePatches（patched app-boot）+ 真实 Cordis Loader，验证 provisional bundle 的加载/卸载生命周期。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ab = await import(pathToFileURL('D:/dsh-plugins/dsh-scope-switch/host-patch/patched/dsh-app-boot/lib/index.js').href)
const { Context } = await import('file:///D:/DeepSeek%20Harness/resources/app/dsh/node_modules/@deepseek-ai/cordis/lib/index.js')
const { Loader } = await import('file:///D:/DeepSeek%20Harness/resources/app/dsh/node_modules/@deepseek-ai/cordis-plugin-loader/lib/index.js')
let pass = 0, fail = 0
const check = (n, c, e) => { const ok = !!c; pass += ok ? 1 : 0; fail += ok ? 0 : 1; console.log((ok ? 'PASS' : 'FAIL') + ' ' + n + (e ? ' — ' + e : '')) }

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'c2-loader-'))
const home = path.join(T, 'home'), prof = path.join(home, 'profiles', 'desktop'), install = path.join(T, 'install')
const write = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s) }
write(path.join(install, 'package.json'), JSON.stringify({ name: 'anchor' }))
write(path.join(prof, 'package.json'), JSON.stringify({ name: 'desktop', dsh: { profile: { bundles: [] } } }))
write(path.join(home, 'plugin-scope', 'scope-safe-bundles.json'), JSON.stringify({ bundles: ['@probe/prov'] }))
const cfg = (on) => JSON.stringify({ version: 1, workspaces: {}, sessions: { s1: { off: [], on } }, hostPlugins: { workspaces: {}, sessions: { s1: { off: [], on } } } })
write(path.join(home, 'plugin-scope', 'config.json'), cfg(['@probe/prov']))
// 真 bundle：目录在 install/node_modules/dsh-prov（package name），bundleKey @probe/prov 用 symlink
const bund = path.join(install, 'node_modules', 'dsh-prov')
write(path.join(bund, 'package.json'), JSON.stringify({ name: 'dsh-prov', main: 'index.js', exports: { '.': './index.js' }, dsh: { scopeSafe: true, bundle: { patch: 'cordis.patch.yml' } } }))
write(path.join(bund, 'index.js'), 'export function apply(){}')
write(path.join(bund, 'cordis.patch.yml'), '- insert:\n    - id: prov-row\n      name: dsh-prov\n')
const keyDir = path.join(install, 'node_modules', '@probe', 'prov')
fs.mkdirSync(path.dirname(keyDir), { recursive: true }); fs.symlinkSync(bund, keyDir, 'junction')

const ctx = { dir: prof, home, installAnchor: path.join(install, 'package.json'), patchPath: path.join(prof, 'cordis.patch.yml'), overlays: [] }
const idsOf = () => ab.composeEntries(ab.readProfilePatches('dsh', ctx)).map((e) => e.id)

const onIds = idsOf()
check('on 命中：readProfilePatches 输出含 prov-row', onIds.includes('prov-row'), JSON.stringify(onIds))
// 移除 on
write(path.join(home, 'plugin-scope', 'config.json'), cfg([]))
const offIds = idsOf()
check('on 移除：不再含 prov-row（卸载）', !offIds.includes('prov-row'), JSON.stringify(offIds))

// 真实 Loader 挂载 on 状态的 patches
write(path.join(home, 'plugin-scope', 'config.json'), cfg(['@probe/prov']))
const patches = ab.readProfilePatches('dsh', ctx)
const root = new Context()
await root.plugin(Loader, { baseUrl: pathToFileURL(install + path.sep).href })
const loader = root.get('loader')
for (const p of patches) {
  if (p.insert) for (const row of p.insert) {
    try { await loader.create({ id: row.id, name: row.name }) } catch (e) { /* 重复 id 等 */ }
  }
}
await new Promise((r) => setTimeout(r, 80))
const liveIds = [...loader.entries()].map((e) => e.id)
check('真实 Loader：provisional entry prov-row 已加载', liveIds.includes('prov-row'), JSON.stringify(liveIds))

// apply 后 drop config + reload 视觉：移除 on 再重算 patches → 新 loader 不含 prov-row（冷 loader）
write(path.join(home, 'plugin-scope', 'config.json'), cfg([]))
const patches2 = ab.readProfilePatches('dsh', ctx)
const root2 = new Context()
await root2.plugin(Loader, { baseUrl: pathToFileURL(install + path.sep).href })
const loader2 = root2.get('loader')
for (const p of patches2) if (p.insert) for (const row of p.insert) { try { await loader2.create({ id: row.id, name: row.name }) } catch {} }
await new Promise((r) => setTimeout(r, 80))
check('真实 Loader：on 移除后冷 loader 不含 prov-row', ![...loader2.entries()].map((e) => e.id).includes('prov-row'))

fs.rmSync(T, { recursive: true, force: true })
console.log(`SUMMARY pass=${pass} fail=${fail}`)
process.exitCode = fail ? 1 : 0
