// S1 helper 新行为：无 scopeSafe 仍可 eligible、平台/兼容门、compat-error 不中断、坏 allowlist 限频告警
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const ab = await import(pathToFileURL('D:/dsh-plugins/dsh-scope-switch/host-patch/patched/dsh-app-boot/lib/index.js').href)
const { hostScopeBundleCandidate } = ab
let pass = 0, fail = 0
const check = (n, c, e) => { const ok = !!c; pass += ok ? 1 : 0; fail += ok ? 0 : 1; console.log((ok ? 'PASS' : 'FAIL') + ' ' + n + (e ? ' — ' + e : '')) }
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'allow-helper-'))
const home = path.join(T, 'home'), prof = path.join(home, 'profiles', 'desktop'), inst = path.join(T, 'inst')
const write = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s) }
write(path.join(inst, 'package.json'), JSON.stringify({ name: 'anchor' }))
write(path.join(prof, 'package.json'), JSON.stringify({ name: 'desktop', dsh: { profile: { bundles: [] } } }))
const ctx = { dir: prof, home, installAnchor: path.join(inst, 'package.json'), patchPath: path.join(prof, 'cordis.patch.yml'), overlays: [] }
const mkBundle = (key, pkg, extra = {}) => {
  const dir = path.join(inst, 'node_modules', pkg)
  write(path.join(dir, 'package.json'), JSON.stringify({ name: pkg, main: 'i.js', exports: { '.': './i.js' }, dsh: { bundle: { patch: 'cordis.patch.yml', ...extra } } }))
  write(path.join(dir, 'i.js'), 'export function apply(){}')
  write(path.join(dir, 'cordis.patch.yml'), '- insert:\n    - id: r\n      name: ' + pkg + '\n')
  const kd = path.join(inst, 'node_modules', ...key.split('/'))
  if (kd !== dir) { fs.mkdirSync(path.dirname(kd), { recursive: true }); try { fs.symlinkSync(dir, kd, 'junction') } catch {} }
}
const allow = (arr) => write(path.join(home, 'plugin-scope', 'scope-safe-bundles.json'), JSON.stringify({ bundles: arr }))

// 1) 无 scopeSafe 声明 + allowlist → eligible（原 no-author-decl 路径已删）
mkBundle('@probe/plain', 'dsh-plain'); allow(['@probe/plain'])
const c1 = hostScopeBundleCandidate('dsh', ctx, '@probe/plain')
check('无 scopeSafe + allowlist → eligible（无 no-author-decl）', c1.eligible === true && !c1.reasons.includes('no-author-decl'), JSON.stringify(c1.reasons))

// 2) 平台不符 → 拒（即便 allowlist）
mkBundle('@probe/plat', 'dsh-plat', { platforms: ['plan9'] }); allow(['@probe/plat'])
const c2 = hostScopeBundleCandidate('dsh', ctx, '@probe/plat')
check('平台不符 + allowlist → 拒（platform）', c2.eligible === false && c2.reasons.includes('platform'), JSON.stringify(c2.reasons))

// 3) 坏 allowlist → no-user-ack + stderr 限频一次（同 home 两次调用）
const badFile = path.join(home, 'plugin-scope', 'scope-safe-bundles.json')
write(badFile, '{bad json')
let stderr = ''
const origErr = process.stderr.write
process.stderr.write = function (s) { stderr += String(s); return true }
try {
  hostScopeBundleCandidate('dsh', ctx, '@probe/plain')
  hostScopeBundleCandidate('dsh', ctx, '@probe/plain')
} finally { process.stderr.write = origErr }
const warns = (stderr.match(/scope-safe-bundles\.json invalid/g) || []).length
check('坏 allowlist → 限频一次 stderr（2 次调用只告警 1 次）', warns === 1, 'warns=' + warns)
check('坏 allowlist → no-user-ack', hostScopeBundleCandidate('dsh', ctx, '@probe/plain').reasons.includes('no-user-ack'))


// 4) 普通行带合法 config object（含嵌套 !!js）→ eligible，且嵌套 !!js 保留在 provisional patch 中
{
  const dir = path.join(inst, 'node_modules', 'dsh-cfg')
  write(path.join(dir, 'package.json'), JSON.stringify({ name: 'dsh-cfg', main: 'i.js', exports: { '.': './i.js' }, dsh: { bundle: { patch: 'cordis.patch.yml' } } }))
  write(path.join(dir, 'i.js'), 'export function apply(){}')
  // 经 YAML load 解析：config 为字面 record，内部嵌套 !!js 是宿主标准方言
  write(path.join(dir, 'cordis.patch.yml'), "- insert:\n    - id: cfg-row\n      name: dsh-cfg\n      config:\n        enabled: true\n        scope: workspace\n        dynamic: !!js process.platform === 'win32'\n")
  const kd = path.join(inst, 'node_modules', '@probe', 'cfg')
  fs.mkdirSync(path.dirname(kd), { recursive: true }); try { fs.symlinkSync(dir, kd, 'junction') } catch {}
  allow(['@probe/cfg'])
  const c = hostScopeBundleCandidate('dsh', ctx, '@probe/cfg')
  check('普通行带合法 config object（含嵌套 !!js）→ eligible', c.eligible === true && !c.reasons.includes('bad-patch'), JSON.stringify(c.reasons))
  // 嵌套 !!js 保留在 hostScopeProvisionalPatches 返回 patch 中
  const cfg2 = JSON.parse(fs.readFileSync(path.join(prof, 'package.json'), 'utf8'))
  // 保持未 selected（bundles=[]），只靠 config on 触发 provisional 装载
  cfg2.dsh.profile.bundles = []
  write(path.join(prof, 'package.json'), JSON.stringify(cfg2))
  write(path.join(home, 'plugin-scope', 'config.json'), JSON.stringify({ version: 1, workspaces: {}, sessions: { s1: { off: [], on: ['@probe/cfg'] } }, hostPlugins: { workspaces: {}, sessions: { s1: { off: [], on: ['@probe/cfg'] } } } }))
  const prov = ab.hostScopeProvisionalPatches('dsh', ctx)
  const hasNestedJs = prov.some((p) => Array.isArray(p.insert) && p.insert.some((row) => row.config && row.config.dynamic && typeof row.config.dynamic === 'object' && '__jsExpr' in row.config.dynamic))
  check('嵌套 !!js 节点保留在 provisional patch 中', hasNestedJs, JSON.stringify(prov).slice(0, 200))
  // 复原 profile（避免影响后续用例）
  cfg2.dsh.profile.bundles = []
  write(path.join(prof, 'package.json'), JSON.stringify(cfg2))
}

// 5) 负例：config 为 null / 标量 / 数组 / 根级 !!js → bad-patch（经 YAML load 解析）
{
  const mkCfgPatch = (yml, label) => {
    const dir = path.join(inst, 'node_modules', 'dsh-neg')
    write(path.join(dir, 'package.json'), JSON.stringify({ name: 'dsh-neg', main: 'i.js', exports: { '.': './i.js' }, dsh: { bundle: { patch: 'cordis.patch.yml' } } }))
    write(path.join(dir, 'i.js'), 'export function apply(){}')
    write(path.join(dir, 'cordis.patch.yml'), yml)
    const kd = path.join(inst, 'node_modules', '@probe', 'neg')
    if (!fs.existsSync(kd)) { fs.mkdirSync(path.dirname(kd), { recursive: true }); try { fs.symlinkSync(dir, kd, 'junction') } catch {} }
    allow(['@probe/neg'])
    const c = hostScopeBundleCandidate('dsh', ctx, '@probe/neg')
    check('负例 ' + label + ' → bad-patch', c.reasons.includes('bad-patch'), JSON.stringify(c.reasons))
  }
  mkCfgPatch("- insert:\n    - id: neg\n      name: dsh-neg\n      config: null\n", 'config=null')
  mkCfgPatch("- insert:\n    - id: neg\n      name: dsh-neg\n      config: 123\n", 'config=标量')
  mkCfgPatch("- insert:\n    - id: neg\n      name: dsh-neg\n      config: [1, 2]\n", 'config=数组')
  mkCfgPatch("- insert:\n    - id: neg\n      name: dsh-neg\n      config: !!js process.platform\n", 'config=根级!!js')
}

fs.rmSync(T, { recursive: true, force: true })
console.log(`SUMMARY pass=${pass} fail=${fail}`)
process.exitCode = fail ? 1 : 0
