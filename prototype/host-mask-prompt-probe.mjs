// 探针 2c：dsh-system-prompt 补丁（owner 记录 + off 过滤：注册表/merge 前、variables、toolProviders、waterfall listener、suppressor、refreshContext accepted）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const MOD = 'file:///D:/DeepSeek%20Harness/resources/app/dsh/node_modules/'
const { Context, Service } = await import(MOD + '@deepseek-ai/cordis/lib/index.js')
const { Loader } = await import(MOD + '@deepseek-ai/cordis-plugin-loader/lib/index.js')
const spPatched = await import(pathToFileURL('D:/dsh-plugins/dsh-scope-switch/host-patch/patched/dsh-system-prompt/lib/index.js').href)

let pass = 0, fail = 0
const check = (name, cond, extra) => { const ok = !!cond; pass += ok ? 1 : 0; fail += ok ? 0 : 1; console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' — ' + extra : '')) }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'host-mask-sp-'))
const dummy = (n) => {
  const dir = path.join(tmp, 'node_modules', '@probe', 'plugin-' + n)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@probe/plugin-' + n, version: '1.0.0', type: 'module', main: 'index.js' }))
  const a = n === 'a'
  fs.writeFileSync(path.join(dir, 'index.js'), `
export const name = '@probe/plugin-${n}'
export const inject = ['systemPrompt']
export function apply(ctx) {
  const register = (sp) => {
    sp.section({ name: 'sec-${n}', order: 100, text: 'SEC-${n.toUpperCase()} {{${a ? "provider" : "model"}}}' })
    sp.context({ name: 'ctx-${n}', order: 100, text: 'CTX-${n.toUpperCase()}' })
    sp.variable('var_${n}', () => 'V${n.toUpperCase()}')
    sp.variable('${a ? "model" : "provider"}', () => '${a ? "probe-model" : "probe-provider"}')
    sp.tools(() => ({ schemas: [{ name: 'schema-${n}', description: 'd', parameters: { type: 'object', properties: {} } }] }))
  }
  ${a ? 'ctx.inject(["systemPrompt"], (scoped) => register(scoped.systemPrompt))' : 'register(ctx.systemPrompt)'}
  ${a ? '' : 'ctx.systemPrompt.suppressRuntimeContext()'}
  ctx.on('system-prompt/assemble', async (...args) => {
    const [assembly] = args
    const next = args.length >= 3 && typeof args[args.length - 1] === 'function' ? args[args.length - 1] : null
    let cur = assembly
    if (next !== null) cur = await next()
    return { ...cur, sections: [...(cur.sections ?? []), { name: 'wf-${n}', text: 'WF-${n.toUpperCase()}' }] }
  })
}
`)
}
dummy('a'); dummy('b')

const offMap = new Map()
class MockSwitch extends Service {
  constructor(ctx) { super(ctx, 'scopeSwitch') }
  hostOffForSession(sid) { return offMap.get(sid) ?? [] }
}

const root = new Context()
await root.plugin(MockSwitch)
await root.plugin(spPatched.SystemPrompt, { includeHarnessIdentity: false, includeRuntimeContext: true, personaPrefix: '', personaSuffix: '', toolOrder: undefined })
await root.plugin(Loader, { baseUrl: pathToFileURL(tmp + path.sep).href })
console.log('DBG step-loader'); const loader = root.get('loader')
console.log('DBG step-create-a'); await loader.create({ id: 'ea', name: '@probe/plugin-a' }); console.log('DBG created-a')
console.log('DBG step-create-b'); await loader.create({ id: 'eb', name: '@probe/plugin-b' }); console.log('DBG created-b')
await new Promise((r) => setTimeout(r, 120))
console.log('entries:', JSON.stringify([...loader.entries()].map((e) => ({ id: e.id, state: e.fiber?.state }))))

const sp = root.get('systemPrompt')
const secNames = (asm) => (asm.sections ?? []).map((s) => s.name).sort().join(',')
const ctxNames = (asm) => (asm.contexts ?? []).map((c) => c.name).sort().join(',')
const schemaNames = (asm) => (asm.tools ?? []).map((t) => t.name).sort().join(',')
const render = (asm) => { try { return { text: spPatched.renderPrompt(asm) } } catch (e) { return { error: String(e && e.message || e) } } }
const agent = (id) => ({ session: { id } })

console.log('DBG step-assemble-b'); const asmB = await sp.assemble({ scope: agent('sess-b') })
console.log('B sections=', secNames(asmB), 'contexts=', ctxNames(asmB), 'vars=', Object.keys(asmB.variables ?? {}).join(','), 'tools=', schemaNames(asmB))
check('no off（B）：sections 含 sec-a/sec-b/wf-a/wf-b', ['sec-a', 'sec-b', 'wf-a', 'wf-b'].every((n) => secNames(asmB).split(',').includes(n)), secNames(asmB))
check('no off（B）：vars 含 var_a、var_b；tools 含 schema-a、schema-b', 'var_a' in (asmB.variables ?? {}) && 'var_b' in (asmB.variables ?? {}) && schemaNames(asmB) === 'schema-a,schema-b', schemaNames(asmB))
check('no off（B，b 的 suppressor 生效）：optional contexts 被抑制为空', ctxNames(asmB) === '', ctxNames(asmB))

offMap.set('sess-a', ['@probe/plugin-a'])
const asmA = await sp.assemble({ scope: agent('sess-a') })
console.log('A sections=', secNames(asmA), 'contexts=', ctxNames(asmA), 'vars=', Object.keys(asmA.variables ?? {}).join(','), 'tools=', schemaNames(asmA))
check('A off=plugin-a：sections 无 sec-a、无 wf-a，仍有 sec-b、wf-b', !secNames(asmA).split(',').includes('sec-a') && !secNames(asmA).split(',').includes('wf-a') && secNames(asmA).split(',').includes('sec-b') && secNames(asmA).split(',').includes('wf-b'), secNames(asmA))
check('A off=plugin-a：vars 无 var_a、有 var_b', !('var_a' in (asmA.variables ?? {})) && 'var_b' in (asmA.variables ?? {}))
check('A off=plugin-a：tools 仅 schema-b', schemaNames(asmA) === 'schema-b', schemaNames(asmA))
check('A off=plugin-a：b 的 suppressor 仍生效（a 无 suppressor）→ contexts 为空', ctxNames(asmA) === '', ctxNames(asmA))
const renderA = render(asmA)
check('A off=plugin-a：model（a 的 scope 层运行时变量）不被屏蔽 → sec-b 的 {{model}} 可渲染', asmA.variables?.model === 'probe-model' && !!renderA.text?.includes('SEC-B probe-model'), renderA.error ?? renderA.text?.slice(0, 80))

// C：off=plugin-b → b 的 suppressor 失效；b 的 ctx/provider 被过滤；a 的 ctx-a 可见
offMap.set('sess-c', ['@probe/plugin-b'])
const asmC = await sp.assemble({ scope: agent('sess-c') })
check('C off=plugin-b：suppressor 失效 → contexts 可见 ctx-a，且无 ctx-b', ctxNames(asmC) === 'ctx-a', ctxNames(asmC))
check('C off=plugin-b：sections 有 sec-a/wf-a、无 sec-b/wf-b', secNames(asmC).includes('sec-a') && secNames(asmC).includes('wf-a') && !secNames(asmC).includes('sec-b') && !secNames(asmC).includes('wf-b'), secNames(asmC))
const renderC = render(asmC)
check('C off=plugin-b：provider（b 的 global 层运行时变量）不被屏蔽 → sec-a 的 {{provider}} 可渲染', asmC.variables?.provider === 'probe-provider' && !!renderC.text?.includes('SEC-A probe-provider'), renderC.error ?? renderC.text?.slice(0, 80))

// refreshContext：C2 初始 off=b → asm 含 ctx-a；改为 off=a+b → 旧 accepted ctx-a 应被丢弃（raw provider masked）
offMap.set('sess-c2', ['@probe/plugin-b'])
const asmC2 = await sp.assemble({ scope: agent('sess-c2') })
const c2 = agent('sess-c2')
const same = sp.refreshContext(asmC2, { scope: c2 })
check('refreshContext（off 不变）：ctx-a 保留', ctxNames(same) === 'ctx-a', ctxNames(same))
offMap.set('sess-c2', ['@probe/plugin-a', '@probe/plugin-b'])
const refreshed = sp.refreshContext(asmC2, { scope: c2 })
check('refreshContext：新 off 使 ctx-a 的 provider 被关 → accepted 旧条目被丢弃（contexts 空）', ctxNames(refreshed) === '', ctxNames(refreshed))

// R3：同名 fallback——祖先（owner a）被关的 dup 不应遮住全局（owner b）required dup；refreshContext 保留有效 provider
{
  const scopeModP = await import(MOD + '@deepseek-ai/dsh-scope/lib/index.js')
  const mk = (desc) => ({ name: 'dup', order: 60, required: true, text: desc, hostOwner: '@probe/plugin-b' })
  sp.layers.effect(root, (layer) => layer.contexts.insert('dup', mk('DUP-GLOBAL-B')), { label: 'probe-global-dup' })
  const eKey = { session: { id: 'sess-e' } }
  const ancE = {}
  const ancSc = scopeModP.createScope(root, ancE)
  sp.layers.effect(ancSc.ctx, (layer) => layer.contexts.insert('dup', { name: 'dup', order: 50, required: true, text: 'DUP-ANC-A', hostOwner: '@probe/plugin-a' }), { label: 'probe-anc-dup' })
  scopeModP.bindScopeParent(eKey, ancE)
  offMap.set('sess-e', ['@probe/plugin-a'])
  const asmE = await sp.assemble({ scope: eKey })
  const dupE = (asmE.contexts ?? []).find((c) => c.name === 'dup')
  check('R3: 祖先 a 被关 → 全局 b 的 required dup 仍在 assemble 中', !!dupE, ctxNames(asmE))
  const refE = sp.refreshContext(asmE, { scope: eKey })
  check('R3: refreshContext（off 不变、有有效 fallback）保留 dup', ctxNames(refE) === 'dup', ctxNames(refE))
  offMap.set('sess-e', [])
}

try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
console.log(`SUMMARY pass=${pass} fail=${fail}`)
process.exitCode = fail ? 1 : 0

