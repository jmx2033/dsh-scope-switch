// A 阶段探针：app-boot Patch 11 的 provisional helper（身份/安全门/ledger/onTokens/scopeProvisionalPatches）
// 隔离临时 home + profile + 假 bundle；直接 import patched app-boot 的 helper。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ab = await import(pathToFileURL('D:/dsh-plugins/dsh-scope-switch/host-patch/patched/dsh-app-boot/lib/index.js').href)
const { hostScopeDeny, hostScopeValidConfig, hostScopeOnTokens, hostScopeBundleCandidate, hostScopeProvisionalPatches } = ab
let pass = 0, fail = 0
const check = (name, cond, extra) => { const ok = !!cond; pass += ok ? 1 : 0; fail += ok ? 0 : 1; console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' — ' + extra : '')) }

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'provisional-A-'))
const home = path.join(T, 'home'); const prof = path.join(home, 'profiles', 'desktop'); const inst = path.join(T, 'installAnchor')
fs.mkdirSync(prof, { recursive: true }); fs.mkdirSync(inst, { recursive: true }); fs.mkdirSync(path.join(home, 'plugin-scope'), { recursive: true })
const write = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s) }
const ctx = { dir: prof, home, installAnchor: path.join(inst, 'package.json'), patchPath: path.join(prof, 'cordis.patch.yml'), overlays: [] }
write(path.join(inst, 'package.json'), JSON.stringify({ name: 'anchor' }))

// 定义一个假 bundle：bundleKey alias、manifest name、dsh.bundle patch、scopeSafe
const makeBundle = (key, pkgName, rows, opts = {}) => {
  // 真实场景：node_modules 目录用 packageName；bundleKey（如 @local/x）用 symlink 指向它
  const dir = path.join(inst, 'node_modules', pkgName)
  write(path.join(dir, 'package.json'), JSON.stringify({ name: pkgName, main: 'index.js', exports: { '.': './index.js' }, dsh: { bundle: { patch: 'cordis.patch.yml' }, ...(opts.scopeSafe ? { scopeSafe: true } : {}) } }))
  const keyDir = path.join(inst, 'node_modules', ...key.split('/'))
  if (keyDir !== dir) { fs.mkdirSync(path.dirname(keyDir), { recursive: true }); try { fs.symlinkSync(dir, keyDir, 'junction') } catch (e) {} }
  write(path.join(dir, 'index.js'), 'export function apply(){}')
  write(path.join(dir, 'cordis.patch.yml'), rows)
  return dir
}
// 正常候选：alias bundleKey @probe/alias-pkg、manifest name dsh-alias-pkg；2 行含 group:child（fullId include 正常由 loader 生成，这里 raw id 显式）
makeBundle('@probe/alias-pkg', 'dsh-alias-pkg', '- insert:\n    - id: g1\n      group: true\n      config:\n        - id: c1\n          name: dsh-alias-pkg\n    - id: r1\n      name: dsh-alias-pkg\n', { scopeSafe: true })
// 用户 allowlist
write(path.join(home, 'plugin-scope', 'scope-safe-bundles.json'), JSON.stringify({ bundles: ['@probe/alias-pkg'] }))
// config：合法，on 含该 token（在 session）
const goodCfg = { version: 1, workspaces: {}, sessions: { s1: { off: [], on: ['@probe/alias-pkg'] } }, hostPlugins: { workspaces: {}, sessions: { s1: { off: [], on: ['@probe/alias-pkg'] } } } }
write(path.join(home, 'plugin-scope', 'config.json'), JSON.stringify(goodCfg))
// profile manifest：bundles 不含该 token
write(path.join(prof, 'package.json'), JSON.stringify({ name: 'desktop', dsh: { profile: { bundles: [] } } }))

check('hostScopeDeny：self + PROTECTED 含 manager', hostScopeDeny().selfKeys.has('dsh-scope-switch') && hostScopeDeny().names.has('@deepseek-ai/dsh-plugin-manager'))
check('hostScopeValidConfig：合法 config 为 true', hostScopeValidConfig(goodCfg) === true)
check('hostScopeValidConfig：坏结构 hostPlugins.workspaces=[] 为 false', hostScopeValidConfig({ ...goodCfg, hostPlugins: { workspaces: [], sessions: {} } }) === false)
check('hostScopeOnTokens：去重并含 token', JSON.stringify(hostScopeOnTokens(goodCfg)) === JSON.stringify(['@probe/alias-pkg']))
check('hostScopeOnTokens：坏 config → []', JSON.stringify(hostScopeOnTokens({ ...goodCfg, hostPlugins: { workspaces: [], sessions: {} } })) === '[]')

const cand = hostScopeBundleCandidate('dsh', ctx, '@probe/alias-pkg')
check('候选 alias：eligible=true（作者声明+用户 allowlist+alias 身份）', cand.eligible === true, JSON.stringify(cand.reasons))
check('候选 alias：ownerKeys 去重后=dsh-alias-pkg（非 @probe/alias-pkg）', JSON.stringify([...new Set(cand?.ownerKeys ?? [])]) === JSON.stringify(['dsh-alias-pkg']), JSON.stringify(cand?.ownerKeys))
check('候选 alias：group:child fullId 对齐（g1、g1:c1、r1）', (cand?.entryIds ?? []).includes('g1') && (cand?.entryIds ?? []).includes('g1:c1') && (cand?.entryIds ?? []).includes('r1'), JSON.stringify(cand?.entryIds))
check('候选 alias：普通 include 行不被 include 前缀误拒（含正常 group 行）', cand.eligible === true && !cand.reasons.includes('protected'))

// 只作者声明、无用户 allowlist → no-user-ack
write(path.join(home, 'plugin-scope', 'scope-safe-bundles.json'), JSON.stringify({ bundles: [] }))
const c2 = hostScopeBundleCandidate('dsh', ctx, '@probe/alias-pkg')
check('AND：无用户 allowlist → no-user-ack', c2.eligible === false && c2.reasons.includes('no-user-ack'), JSON.stringify(c2.reasons))
// v10：作者声明不再参与门禁，只靠用户 allowlist
write(path.join(home, 'plugin-scope', 'scope-safe-bundles.json'), JSON.stringify({ bundles: ['@probe/alias-pkg'] }))
{
  const pj = path.join(inst, 'node_modules', '@probe', 'alias-pkg', 'package.json')
  const m = JSON.parse(fs.readFileSync(pj, 'utf8')); delete m.dsh.scopeSafe; fs.writeFileSync(pj, JSON.stringify(m))
}
const c3 = hostScopeBundleCandidate('dsh', ctx, '@probe/alias-pkg')
check('v10：无作者声明但 allowlist 命中 → eligible（不再要 no-author-decl）', c3.eligible === true && !c3.reasons.includes('no-author-decl'), JSON.stringify(c3.reasons))
{
  const pj = path.join(inst, 'node_modules', '@probe', 'alias-pkg', 'package.json')
  const m = JSON.parse(fs.readFileSync(pj, 'utf8')); m.dsh.scopeSafe = true; fs.writeFileSync(pj, JSON.stringify(m))
}
// 坏形态：缺 id
makeBundle('@probe/bad-id', 'dsh-bad-id', '- insert:\n    - name: dsh-bad-id\n', { scopeSafe: true })
write(path.join(home, 'plugin-scope', 'scope-safe-bundles.json'), JSON.stringify({ bundles: ['@probe/bad-id'] }))
const c4 = hostScopeBundleCandidate('dsh', ctx, '@probe/bad-id')
check('坏形态：缺 id → missing-id 且 eligible=false', c4.eligible === false && c4.reasons.includes('missing-id'), JSON.stringify(c4.reasons))
// 受保护：bundleKey 命中 manager 名
write(path.join(home, 'plugin-scope', 'scope-safe-bundles.json'), JSON.stringify({ bundles: ['@deepseek-ai/dsh-plugin-manager'] }))
const c5 = hostScopeBundleCandidate('dsh', ctx, '@deepseek-ai/dsh-plugin-manager')
check('受保护：manager bundle → protected 且 eligible=false', c5.eligible === false && c5.reasons.includes('protected'), JSON.stringify(c5.reasons))

// scopeProvisionalPatches：合法 config+allowlist → 追加候选 patch
makeBundle('@probe/ok2', 'dsh-ok2', '- insert:\n    - id: o1\n      name: dsh-ok2\n', { scopeSafe: true })
write(path.join(home, 'plugin-scope', 'scope-safe-bundles.json'), JSON.stringify({ bundles: ['@probe/ok2'] }))
write(path.join(home, 'plugin-scope', 'config.json'), JSON.stringify({ version: 1, workspaces: {}, sessions: { s1: { off: [], on: ['@probe/ok2'] } }, hostPlugins: { workspaces: {}, sessions: { s1: { off: [], on: ['@probe/ok2'] } } } }))
const prov = hostScopeProvisionalPatches('dsh', ctx)
check('scopeProvisionalPatches：返回候选 patch（insert 含 ok2）', JSON.stringify(prov).includes('dsh-ok2'), JSON.stringify(prov).slice(0, 200))
// selected 含该 token → 不追加
write(path.join(prof, 'package.json'), JSON.stringify({ name: 'desktop', dsh: { profile: { bundles: ['@probe/ok2'] } } }))
const prov2 = hostScopeProvisionalPatches('dsh', ctx)
check('scopeProvisionalPatches：selected 已含 → 不重复追加', JSON.stringify(prov2).includes('dsh-ok2') === false, JSON.stringify(prov2).slice(0, 120))



// ===== ledger 二次复审必改：{id,insert} 嵌套 fullId + !!js opaque + warn 不加载 =====
{
  const { hostScopeBuildLedger, hostScopeEntriesRaw } = ab
  // {id,insert} 的插入行 fullId 必须是 g:c（不是裸 c）
  const nested = [{ id: 'g', insert: [{ id: 'c', name: 'x' }] }]
  const ex = hostScopeEntriesRaw(nested)
  check('entriesRaw：{id,insert} 生成 g:c fullId', ex.entries.some(e => e.fullId === 'g:c'), JSON.stringify(ex.entries))
  // 前置层已有 g:c → 候选同 id 冲突 foreign-id
  write(path.join(prof, 'cordis.patch.yml'), '- id: g\n  insert:\n    - id: c\n      name: dsh-prior\n')
  write(path.join(prof, 'package.json'), JSON.stringify({ name: 'desktop', dsh: { profile: { bundles: [] } } }))
  const ledN = hostScopeBuildLedger('dsh', ctx)
  check('ledger：前置嵌套 g:c 进入 ledger', ledN.ids.has('g:c'), JSON.stringify([...ledN.ids]))
  // 候选 patch 也是 {id:g2, insert:[{id:c}]} → 生成 g2:c，不与 g:c 冲突（验证前缀不误报）
  makeBundle('@probe/nest', 'dsh-nest', '- insert:\n    - id: g2\n      group: true\n      config:\n        - id: c\n          name: dsh-nest\n', { scopeSafe: true })
  write(path.join(home, 'plugin-scope', 'scope-safe-bundles.json'), JSON.stringify({ bundles: ['@probe/nest'] }))
  const cN = hostScopeBundleCandidate('dsh', ctx, '@probe/nest', ledN)
  check('候选嵌套 {id:g2,insert:[c]} → 生成 g2:c 不与前置 g:c 冲突', cN.eligible === true, JSON.stringify(cN.reasons))
  // 候选与前置同 g:c → foreign-id
  makeBundle('@probe/nest2', 'dsh-nest2', '- insert:\n    - id: g\n      group: true\n      config:\n        - id: c\n          name: dsh-nest2\n', { scopeSafe: true })
  write(path.join(home, 'plugin-scope', 'scope-safe-bundles.json'), JSON.stringify({ bundles: ['@probe/nest2'] }))
  const cN2 = hostScopeBundleCandidate('dsh', ctx, '@probe/nest2', ledN)
  check('候选 {id:g,insert:[c]} 与前置 g:c 冲突 → foreign-id', cN2.eligible === false && cN2.reasons.includes('foreign-id'), JSON.stringify(cN2.reasons))
  // !!js 前置层 → opaque → 候选 prior-opaque
  write(path.join(prof, 'cordis.patch.yml'), '- insert:\n    - id: x\n      name: !!js "1+1"\n')
  const ledO = hostScopeBuildLedger('dsh', ctx)
  check('ledger：前置 !!js → opaque=true', ledO.opaque === true, JSON.stringify({ idless: ledO.idless, opaque: ledO.opaque }))
  const cO = hostScopeBundleCandidate('dsh', ctx, '@probe/nest', ledO)
  check('候选：前置 opaque → prior-opaque fail-closed', cO.eligible === false && cO.reasons.includes('prior-opaque'), JSON.stringify(cO.reasons))
  // selectedUnknown：scopeProvisionalPatches 应 warn 且不加载（捕获 stderr）
  write(path.join(prof, 'cordis.patch.yml'), '')
  const badCtx = { ...ctx, dir: path.join(T, 'missing-prof') }
  const origErr = process.stderr.write
  let warned = ''
  process.stderr.write = (s) => { warned += String(s); return true }
  let provSu
  try { provSu = hostScopeProvisionalPatches('dsh', badCtx) } finally { process.stderr.write = origErr }
  check('scopeProvisionalPatches：selectedUnknown → warn 输出且不加载 provisional', warned.includes('selected-unknown') && Array.isArray(provSu) && provSu.length === 0, 'warned=' + warned.slice(0, 80))
}

// ===== 三复审：空字符串 id 根插入语义 + 非字符串目标 fail-closed =====
{
  const { hostScopeBuildLedger, hostScopeEntriesRaw } = ab
  // 空字符串 id = 根插入 → fullId 为裸 c（不是 :c）
  const exEmpty = hostScopeEntriesRaw([{ id: '', insert: [{ id: 'c', name: 'x' }] }])
  check('entriesRaw：id="" 按根插入 → 裸 c（非 :c）', exEmpty.entries.some(e => e.fullId === 'c') && !exEmpty.entries.some(e => e.fullId === ':c'), JSON.stringify(exEmpty.entries))
  // 前置层根插入 c → 候选根插入 c 冲突 → foreign-id
  write(path.join(prof, 'cordis.patch.yml'), '- id: ""\n  insert:\n    - id: c\n      name: dsh-prior\n')
  write(path.join(prof, 'package.json'), JSON.stringify({ name: 'desktop', dsh: { profile: { bundles: [] } } }))
  const ledE = hostScopeBuildLedger('dsh', ctx)
  check('ledger：空 id 根插入 c 进入 ledger', ledE.ids.has('c'), JSON.stringify([...ledE.ids]))
  makeBundle('@probe/rootc', 'dsh-rootc', '- id: ""\n  insert:\n    - id: c\n      name: dsh-rootc\n', { scopeSafe: true })
  write(path.join(home, 'plugin-scope', 'scope-safe-bundles.json'), JSON.stringify({ bundles: ['@probe/rootc'] }))
  const cE = hostScopeBundleCandidate('dsh', ctx, '@probe/rootc', ledE)
  check('候选根插入 c 与前置 c 冲突 → foreign-id（不漏放）', cE.eligible === false && cE.reasons.includes('foreign-id'), JSON.stringify(cE.reasons))
  // 非字符串 id（数字）→ entriesRaw opaque；候选 bad-patch
  write(path.join(prof, 'cordis.patch.yml'), '')
  const exNum = hostScopeEntriesRaw([{ id: 123, insert: [{ id: 'c', name: 'x' }] }])
  check('entriesRaw：非字符串 id → opaque=true', exNum.opaque === true, JSON.stringify(exNum))
  makeBundle('@probe/rawbad', 'dsh-rawbad', '- id: 123\n  insert:\n    - id: c\n      name: dsh-rawbad\n', { scopeSafe: true })
  write(path.join(home, 'plugin-scope', 'scope-safe-bundles.json'), JSON.stringify({ bundles: ['@probe/rawbad'] }))
  const cBad = hostScopeBundleCandidate('dsh', ctx, '@probe/rawbad', hostScopeBuildLedger('dsh', ctx))
  check('候选非字符串 id → bad-patch fail-closed', cBad.eligible === false && cBad.reasons.includes('bad-patch'), JSON.stringify(cBad.reasons))
}
// ===== ledger 用例（复审必改） =====
{
  const { hostScopeBuildLedger, hostScopeEntriesRaw } = ab
  // 前置层 profile cordis.patch.yml 含 id-less 行 → ledger.idless → 候选 fail-closed
  write(path.join(prof, 'cordis.patch.yml'), '- insert:\n    - name: dsh-no-id\n')
  write(path.join(prof, 'package.json'), JSON.stringify({ name: 'desktop', dsh: { profile: { bundles: [] } } }))
  const led1 = hostScopeBuildLedger('dsh', ctx)
  check('ledger：前置层 id-less → idless=true', led1.idless === true)
  const cLed = hostScopeBundleCandidate('dsh', ctx, '@probe/ok2', led1)
  check('ledger：前置 id-less → 候选 prior-idless fail-closed', cLed.eligible === false && cLed.reasons.includes('prior-idless'), JSON.stringify(cLed.reasons))
  // 前置层含与候选同 id（o1）→ foreign-id
  write(path.join(prof, 'cordis.patch.yml'), '- insert:\n    - id: o1\n      name: dsh-prior\n')
  const led2 = hostScopeBuildLedger('dsh', ctx)
  check('ledger：前置层 entry id 收集（o1）', led2.ids.has('o1'))
  const cLed2 = hostScopeBundleCandidate('dsh', ctx, '@probe/ok2', led2)
  check('ledger：候选 fullId 与前置层冲突 → foreign-id', cLed2.eligible === false && cLed2.reasons.includes('foreign-id'), JSON.stringify(cLed2.reasons))
  // 前置层顺序：selected bundle 的 patch id 也进 ledger
  write(path.join(prof, 'cordis.patch.yml'), '')
  makeBundle('@probe/sel', 'dsh-sel', '- insert:\n    - id: sel-row\n      name: dsh-sel\n', { scopeSafe: true })
  write(path.join(prof, 'package.json'), JSON.stringify({ name: 'desktop', dsh: { profile: { bundles: ['@probe/sel'] } } }))
  const led3 = hostScopeBuildLedger('dsh', ctx)
  check('ledger：selected bundle 行 id 进入 ledger（顺序生效）', led3.ids.has('sel-row'), JSON.stringify([...led3.ids]))
  // 候选通过 → 并入 ledger 影响后一候选（同 id 的第二个候选被 foreign-id 拒）
  makeBundle('@probe/ok3', 'dsh-ok3', '- insert:\n    - id: o1\n      name: dsh-ok3\n', { scopeSafe: true })
  write(path.join(home, 'plugin-scope', 'scope-safe-bundles.json'), JSON.stringify({ bundles: ['@probe/ok2', '@probe/ok3'] }))
  write(path.join(prof, 'package.json'), JSON.stringify({ name: 'desktop', dsh: { profile: { bundles: [] } } }))
  const led4 = hostScopeBuildLedger('dsh', ctx)
  const cA = hostScopeBundleCandidate('dsh', ctx, '@probe/ok2', led4)
  check('ledger：候选 A（ok2）通过', cA.eligible === true, JSON.stringify(cA.reasons))
  for (const e of cA.entryIds) led4.ids.add(e)
  const cB = hostScopeBundleCandidate('dsh', ctx, '@probe/ok3', led4)
  check('ledger：候选 B 同 id(o1) → foreign-id（A 通过后并入 ledger 生效）', cB.eligible === false && cB.reasons.includes('foreign-id'), JSON.stringify(cB.reasons))
  // hostScopeEntriesRaw 导出可用
  check('ledger：hostScopeEntriesRaw 导出可用（fullId 含 group:child）', typeof hostScopeEntriesRaw === 'function' && hostScopeEntriesRaw([{insert:[{id:'g',group:true,config:[{id:'c',name:'x'}]}]}]).entries.some(e=>e.fullId==='g:c'))
  // foreign-group：顶层 patch {id:'g', insert:[...]} 指向非本 bundle 引入的 group
  makeBundle('@probe/fgroup', 'dsh-fgroup', '- id: notmine\n  insert:\n    - id: x\n      name: dsh-fgroup\n', { scopeSafe: true })
  write(path.join(home, 'plugin-scope', 'scope-safe-bundles.json'), JSON.stringify({ bundles: ['@probe/fgroup'] }))
  const cFg = hostScopeBundleCandidate('dsh', ctx, '@probe/fgroup', hostScopeBuildLedger('dsh', ctx))
  check('foreign-group：顶层 insert id 指向非本 bundle group → foreign-group', cFg.eligible === false && cFg.reasons.includes('foreign-group'), JSON.stringify(cFg.reasons))
  // selected-unknown：profile manifest 不可读 → reasons 含 selected-unknown（candidate 直调）
  const brokenCtx = { ...ctx, dir: path.join(T, 'nonexistent') }
  const cSu = hostScopeBundleCandidate('dsh', brokenCtx, '@probe/ok2')
  check('selected-unknown：profile manifest 不可读 → reasons 含 selected-unknown', cSu.reasons.includes('selected-unknown'), JSON.stringify(cSu.reasons))
}

// ===== A 阶段复审 5 必改回归 =====
{
  const { hostScopeBundleCandidate, hostScopeBuildLedger } = ab
  const baseCfg = { version: 1, workspaces: {}, sessions: { s1: { off: [], on: [] } }, hostPlugins: { workspaces: {}, sessions: { s1: { off: [], on: [] } } } }
  write(path.join(home, 'plugin-scope', 'config.json'), JSON.stringify(baseCfg))
  write(path.join(home, 'plugin-scope', 'scope-safe-bundles.json'), JSON.stringify({ bundles: ['@probe/review'] }))
  // 1) insert 为 !!js → js-expression fail-closed
  makeBundle('@probe/review', 'dsh-review', '- insert: !!js "[]"\n', { scopeSafe: true })
  const cJs = hostScopeBundleCandidate('dsh', ctx, '@probe/review', hostScopeBuildLedger('dsh', ctx))
  check('复审1：insert 为 !!js → eligible=false + js-expression', cJs.eligible === false && cJs.reasons.includes('js-expression'), JSON.stringify(cJs.reasons))
  // 2) group 带 name（非 string 也算）→ bad-group
  makeBundle('@probe/review', 'dsh-review', '- insert:\n    - id: g\n      group: true\n      name: 42\n      config:\n        - id: c\n          name: dsh-review\n', { scopeSafe: true })
  const cGn = hostScopeBundleCandidate('dsh', ctx, '@probe/review', hostScopeBuildLedger('dsh', ctx))
  check('复审2：group 带 name(42) → bad-group', cGn.eligible === false && cGn.reasons.includes('bad-group'), JSON.stringify(cGn.reasons))
  // 3) selected bundle 解析失败 → ledger.opaque → 候选 prior-opaque
  write(path.join(prof, 'package.json'), JSON.stringify({ name: 'desktop', dsh: { profile: { bundles: ['@probe/missing'] } } }))
  const ledSel = hostScopeBuildLedger('dsh', ctx)
  check('复审3：selected bundle 解析失败 → ledger.opaque=true', ledSel.opaque === true, JSON.stringify({ opaque: ledSel.opaque, selectedUnknown: ledSel.selectedUnknown }))
  const cSel = hostScopeBundleCandidate('dsh', ctx, '@probe/review', ledSel)
  check('复审3：候选 prior-opaque fail-closed', cSel.eligible === false && cSel.reasons.includes('prior-opaque'), JSON.stringify(cSel.reasons))
  // 4) ownerKeys 输出直接唯一化（无 Set 包装）
  write(path.join(prof, 'package.json'), JSON.stringify({ name: 'desktop', dsh: { profile: { bundles: [] } } }))
  makeBundle('@probe/review', 'dsh-review', '- insert:\n    - id: a\n      name: dsh-review\n    - id: b\n      name: dsh-review\n', { scopeSafe: true })
  const cUni = hostScopeBundleCandidate('dsh', ctx, '@probe/review', hostScopeBuildLedger('dsh', ctx))
  check('复审4：ownerKeys 直接输出唯一（无重复 dsh-review）', JSON.stringify(cUni.ownerKeys) === JSON.stringify(['dsh-review']), JSON.stringify(cUni.ownerKeys))
}
fs.rmSync(T, { recursive: true, force: true })
console.log(`SUMMARY pass=${pass} fail=${fail}`)
process.exitCode = fail ? 1 : 0





