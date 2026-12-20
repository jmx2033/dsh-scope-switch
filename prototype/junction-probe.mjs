// junction 拓扑探针：包名目录本身是 junction（profile/node_modules/x → 真实仓库），name 从 profile 路径解析。
// 覆盖 name-outside-package 误判根因（旧实现从 realpath dir require 会 MODULE_NOT_FOUND）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const ab = await import(pathToFileURL('D:/dsh-plugins/dsh-scope-switch/host-patch/patched/dsh-app-boot/lib/index.js').href)
const { hostScopeBundleCandidate } = ab
let pass = 0, fail = 0
const check = (n, c, e) => { const ok = !!c; pass += ok ? 1 : 0; fail += ok ? 0 : 1; console.log((ok ? 'PASS' : 'FAIL') + ' ' + n + (e ? ' — ' + e : '')) }

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'junction-'))
const home = path.join(T, 'home'), prof = path.join(home, 'profiles', 'desktop'), inst = path.join(T, 'install')
const write = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s) }
write(path.join(inst, 'package.json'), JSON.stringify({ name: 'anchor' }))
write(path.join(prof, 'package.json'), JSON.stringify({ name: 'desktop', dsh: { profile: { bundles: [] } } }))
write(path.join(home, 'plugin-scope', 'scope-safe-bundles.json'), JSON.stringify({ bundles: ['@probe/junc'] }))
const ctx = { dir: prof, home, installAnchor: path.join(inst, 'package.json'), patchPath: path.join(prof, 'cordis.patch.yml'), overlays: [] }

// 真实仓库目录（"D:\Unity\..." 的模拟）：含 package.json + lib/index.js
const realRepo = path.join(T, 'realrepo', 'dsh-junc')
write(path.join(realRepo, 'package.json'), JSON.stringify({ name: 'dsh-junc', main: 'lib/index.js', exports: { '.': './lib/index.js' }, dsh: { bundle: { patch: 'cordis.patch.yml' } } }))
write(path.join(realRepo, 'lib', 'index.js'), 'export function apply(){}')
// patch 文件在真实仓库
write(path.join(realRepo, 'cordis.patch.yml'), '- insert:\n    - id: junc-row\n      name: dsh-junc\n')
// profile/node_modules/@probe/junc 是 junction → 真实仓库（模拟 unity 拓扑：包名目录本身是 junction）
const linkDir = path.join(inst, 'node_modules', '@probe', 'junc')
fs.mkdirSync(path.dirname(linkDir), { recursive: true })
try { fs.symlinkSync(realRepo, linkDir, 'junction') } catch (e) { console.log('symlink failed', e.message) }

const cand = hostScopeBundleCandidate('dsh', ctx, '@probe/junc')
check('junction 包：name 解析成功、无 name-outside-package', !cand.reasons.includes('name-outside-package'), JSON.stringify(cand.reasons))
check('junction 包：结构干净 + allowlist → eligible', cand.eligible === true, JSON.stringify(cand.reasons))
check('junction 包：entryIds 含 junc-row', (cand.entryIds ?? []).includes('junc-row'), JSON.stringify(cand.entryIds))

// 负例：name 指向包外（evil 包在真实仓库之外）
const evil = path.join(T, 'evil')
write(path.join(evil, 'package.json'), JSON.stringify({ name: 'dsh-evil', main: 'i.js' }))
write(path.join(evil, 'i.js'), 'export function apply(){}')
write(path.join(realRepo, 'cordis.patch-evil.yml'), '- insert:\n    - id: evil-row\n      name: dsh-evil\n')
// 让 patch 指向 evil patch，同时提供 dsh-evil 包入口
const evilLink = path.join(inst, 'node_modules', 'dsh-evil')
try { fs.symlinkSync(evil, evilLink, 'junction') } catch {}
write(path.join(realRepo, 'package.json'), JSON.stringify({ name: 'dsh-junc', main: 'lib/index.js', dsh: { bundle: { patch: 'cordis.patch-evil.yml' } } }))
const cand2 = hostScopeBundleCandidate('dsh', ctx, '@probe/junc')
check('负例：name 指向包外 → 仍拒（name-outside-package 或 foreign-name）', cand2.eligible === false && (cand2.reasons.includes('name-outside-package') || cand2.reasons.includes('foreign-name')), JSON.stringify(cand2.reasons))

fs.rmSync(T, { recursive: true, force: true })
console.log(`SUMMARY pass=${pass} fail=${fail}`)
process.exitCode = fail ? 1 : 0
