import fs from 'node:fs'
const f='prototype/provisional-A-probe.mjs'
let t=fs.readFileSync(f,'utf8')
const marker='fs.rmSync(T, { recursive: true, force: true })'
const i=t.indexOf(marker)
if(i<0){console.log('marker not found');process.exit(1)}
const ADD = `
// ===== ledger 用例（复审必改） =====
{
  const { hostScopeBuildLedger, hostScopeEntriesRaw } = ab
  // 前置层 profile cordis.patch.yml 含 id-less 行 → ledger.idless → 候选 fail-closed
  write(path.join(prof, 'cordis.patch.yml'), '- insert:\\n    - name: dsh-no-id\\n')
  write(path.join(prof, 'package.json'), JSON.stringify({ name: 'desktop', dsh: { profile: { bundles: [] } } }))
  const led1 = hostScopeBuildLedger('dsh', ctx)
  check('ledger：前置层 id-less → idless=true', led1.idless === true)
  const cLed = hostScopeBundleCandidate('dsh', ctx, '@probe/ok2', led1)
  check('ledger：前置 id-less → 候选 prior-idless fail-closed', cLed.eligible === false && cLed.reasons.includes('prior-idless'), JSON.stringify(cLed.reasons))
  // 前置层含与候选同 id（o1）→ foreign-id
  write(path.join(prof, 'cordis.patch.yml'), '- insert:\\n    - id: o1\\n      name: dsh-prior\\n')
  const led2 = hostScopeBuildLedger('dsh', ctx)
  check('ledger：前置层 entry id 收集（o1）', led2.ids.has('o1'))
  const cLed2 = hostScopeBundleCandidate('dsh', ctx, '@probe/ok2', led2)
  check('ledger：候选 fullId 与前置层冲突 → foreign-id', cLed2.eligible === false && cLed2.reasons.includes('foreign-id'), JSON.stringify(cLed2.reasons))
  // 前置层顺序：selected bundle 的 patch id 也进 ledger
  write(path.join(prof, 'cordis.patch.yml'), '')
  makeBundle('@probe/sel', 'dsh-sel', '- insert:\\n    - id: sel-row\\n      name: dsh-sel\\n', { scopeSafe: true })
  write(path.join(prof, 'package.json'), JSON.stringify({ name: 'desktop', dsh: { profile: { bundles: ['@probe/sel'] } } }))
  const led3 = hostScopeBuildLedger('dsh', ctx)
  check('ledger：selected bundle 行 id 进入 ledger（顺序生效）', led3.ids.has('sel-row'), JSON.stringify([...led3.ids]))
  // 候选通过 → 并入 ledger 影响后一候选（同 id 的第二个候选被 foreign-id 拒）
  makeBundle('@probe/ok3', 'dsh-ok3', '- insert:\\n    - id: o1\\n      name: dsh-ok3\\n', { scopeSafe: true })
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
  makeBundle('@probe/fgroup', 'dsh-fgroup', '- id: notmine\\n  insert:\\n    - id: x\\n      name: dsh-fgroup\\n', { scopeSafe: true })
  write(path.join(home, 'plugin-scope', 'scope-safe-bundles.json'), JSON.stringify({ bundles: ['@probe/fgroup'] }))
  const cFg = hostScopeBundleCandidate('dsh', ctx, '@probe/fgroup', hostScopeBuildLedger('dsh', ctx))
  check('foreign-group：顶层 insert id 指向非本 bundle group → foreign-group', cFg.eligible === false && cFg.reasons.includes('foreign-group'), JSON.stringify(cFg.reasons))
  // selected-unknown：profile manifest 不可读 → reasons 含 selected-unknown（candidate 直调）
  const brokenCtx = { ...ctx, dir: path.join(T, 'nonexistent') }
  const cSu = hostScopeBundleCandidate('dsh', brokenCtx, '@probe/ok2')
  check('selected-unknown：profile manifest 不可读 → reasons 含 selected-unknown', cSu.reasons.includes('selected-unknown'), JSON.stringify(cSu.reasons))
}
`
t=t.slice(0,i)+ADD+t.slice(i)
fs.writeFileSync(f,t)
console.log('ledger cases inserted')
