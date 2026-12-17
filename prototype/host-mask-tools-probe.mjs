// 探针 2b：dsh-tools 补丁（owner 记录 + off 过滤 visible/registrations；restrict 校验未过滤；admits 跳过 off-owner restriction）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const MOD = 'file:///D:/DeepSeek%20Harness/resources/app/dsh/node_modules/'
const { Context, Service } = await import(MOD + '@deepseek-ai/cordis/lib/index.js')
const { Loader } = await import(MOD + '@deepseek-ai/cordis-plugin-loader/lib/index.js')
const sp = await import(MOD + '@deepseek-ai/dsh-system-prompt/lib/index.js')
const scopeMod = await import(MOD + '@deepseek-ai/dsh-scope/lib/index.js')
const toolsPatched = await import(pathToFileURL('D:/dsh-plugins/dsh-scope-switch/host-patch/patched/dsh-tools/lib/index.js').href)

let pass = 0, fail = 0
const check = (name, cond, extra) => { const ok = !!cond; pass += ok ? 1 : 0; fail += ok ? 0 : 1; console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' — ' + extra : '')) }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'host-mask-tools-'))
for (const n of ['a', 'b']) {
  const dir = path.join(tmp, 'node_modules', '@probe', 'plugin-' + n)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@probe/plugin-' + n, version: '1.0.0', type: 'module', main: 'index.js' }))
  fs.writeFileSync(path.join(dir, 'index.js'), `
export const name = '@probe/plugin-${n}'
export const inject = ['tools']
export function apply(ctx) {
  ctx.tools.register({
    name: 'tool-${n}',
    description: 'probe tool ${n}',
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: () => 'ok' },
    execute: async () => 'ok'
  })
}
`)
}

const offMap = new Map()
class MockSwitch extends Service {
  constructor(ctx) { super(ctx, 'scopeSwitch') }
  hostOffForSession(sid) { return offMap.get(sid) ?? [] }
}

const root = new Context()
await root.plugin(MockSwitch)
await root.plugin(sp.SystemPrompt, { includeHarnessIdentity: false, includeRuntimeContext: true, personaPrefix: '', personaSuffix: '', toolOrder: undefined })
await root.plugin(toolsPatched.ToolsService, {})
await root.plugin(Loader, { baseUrl: pathToFileURL(tmp + path.sep).href })
const loader = root.get('loader')
try {
  await loader.create({ id: 'ea', name: '@probe/plugin-a' })
  await loader.create({ id: 'eb', name: '@probe/plugin-b' })
  await new Promise((r) => setTimeout(r, 100))
} catch (e) { console.log('loader create err:', String(e && e.message || e).slice(0, 300)) }
const tools = root.get('tools')
const agentA = { session: { id: 'sess-a' } }
const agentB = { session: { id: 'sess-b' } }
const vis = (a) => [...tools.view(a).visible.keys()].sort().join(',')

check('无 off：A/B 都可见 tool-a,tool-b', vis(agentA) === 'tool-a,tool-b' && vis(agentB) === 'tool-a,tool-b', vis(agentA))
check('definitions(A) 返回 2 个定义', tools.definitions(agentA).length === 2)
offMap.set('sess-a', ['@probe/plugin-a'])
check('A off=@probe/plugin-a → A 只见 tool-b；B 仍两者', vis(agentA) === 'tool-b' && vis(agentB) === 'tool-a,tool-b', `A=${vis(agentA)} B=${vis(agentB)}`)
check('A definitions 只剩 1 个', tools.definitions(agentA).map((d) => d.name).join(',') === 'tool-b')
check('knownNames/restrictableNames 保持未过滤全集（含 tool-a）', tools.view(agentA).knownNames.has('tool-a') && tools.view(agentA).restrictableNames.has('tool-a'))
offMap.set('sess-a', [])
check('off 撤销后 A 恢复 tool-a,tool-b', vis(agentA) === 'tool-a,tool-b')

// restrict：off 情况下校验用未过滤集合（不报 unknown），固定 allow 生效
const keyA = agentA
const scopedA = scopeMod.createScope(root, keyA)
offMap.set('sess-a', ['@probe/plugin-a'])
let restrictErr = null
try { (typeof scopedA.ctx.get === 'function' ? scopedA.ctx.get('tools') : scopedA.ctx.tools).restrict({ allow: ['tool-b'] }) } catch (e) { restrictErr = e }
check('off 时 restrict({allow:[tool-b]}) 校验通过（用未过滤 restrictableNames）', restrictErr === null, restrictErr && String(restrictErr.message).slice(0, 120))
offMap.set('sess-a', [])
check('撤销 off 后 fixed allow 仍生效（A 仅 tool-b）', vis(agentA) === 'tool-b', vis(agentA))

// 被关 owner 的 restriction 不生效（admits(name, off)）：再 append 一个 deny tool-b，owner=@probe/plugin-a
const scopeMod2 = scopeMod
try {
  scopeMod2; tools.layers.effect(scopedA.ctx, (layer) => layer.restrictions.append({ deny: new Set(['tool-b']), hostOwner: '@probe/plugin-a' }), { label: 'probe-owner-deny' })
} catch (e) { console.log('append deny err', String(e && e.message || e).slice(0, 200)) }
offMap.set('sess-a', ['@probe/plugin-a'])
check('off 时 owner 的 deny restriction 被跳过 → tool-b 仍可见', vis(agentA).includes('tool-b'), vis(agentA))
offMap.set('sess-a', [])
check('未 off 时 deny restriction 生效 → tool-b 被隐藏', !vis(agentA).includes('tool-b'), vis(agentA))
offMap.set('sess-a', [])
check('B 始终不受 A 的 restriction/off 影响（tool-a,tool-b）', vis(agentB) === 'tool-a,tool-b', vis(agentB))

// R1：多 key view（[agent, {}]）也按 session 身份屏蔽
offMap.set('sess-a', ['@probe/plugin-a'])
check('R1: tools.definitions([agentA, {}]) 不重新暴露被关 tool-a', tools.definitions([agentA, {}]).map((d) => d.name).sort().join(',') === 'tool-b', tools.definitions([agentA, {}]).map((d) => d.name).join(','))
// R4：祖先层被关同名项不遮蔽仍启用的全局同名项（用全新 session，不复用带 restrict 的 agentA）
const { createScope, bindScopeParent } = scopeMod
const ancKey = {}
const anc = createScope(root, ancKey)
const mkDef = (desc) => ({ name: 'shadow', description: desc, parameters: { type: 'object', properties: {} }, output: { schema: { type: 'string' }, render: () => desc }, execute: async () => desc })
const defB = mkDef('shadow B'); const defA = mkDef('shadow A')
tools.layers.effect(root, (layer) => layer.tools.insert('shadow', { definition: defB, when: undefined, hostOwner: '@probe/plugin-b' }), { label: 'probe-global-shadow' })
tools.layers.effect(anc.ctx, (layer) => layer.tools.insert('shadow', { definition: defA, when: undefined, hostOwner: '@probe/plugin-a' }), { label: 'probe-anc-shadow' })
const agentR4 = { session: { id: 'sess-r4' } }
bindScopeParent(agentR4, ancKey)
offMap.set('sess-r4', ['@probe/plugin-a'])
check('R4: off 祖先 a → shadow 回落到全局 b 定义', tools.view(agentR4).visible.get('shadow')?.description === 'shadow B', String(tools.view(agentR4).visible.get('shadow')?.description))
offMap.set('sess-r4', [])
check('R4: 不 off 时祖先 a 的 shadow 获胜', tools.view(agentR4).visible.get('shadow')?.description === 'shadow A', String(tools.view(agentR4).visible.get('shadow')?.description))

// toolOrder 回归：knownNames 未过滤（被关工具名可列入固定 toolOrder 不报 unknown；真正未知名仍失败）
{
  const spMod = await import(MOD + '@deepseek-ai/dsh-system-prompt/lib/index.js')
  const REST = spMod.TOOL_ORDER_REST
  const mkRoot = async (toolOrder) => {
    const r = new Context()
    await r.plugin(MockSwitch)
    await r.plugin(spMod.SystemPrompt, { includeHarnessIdentity: false, includeRuntimeContext: true, personaPrefix: '', personaSuffix: '', toolOrder })
    await r.plugin(toolsPatched.ToolsService, {})
    r.get('tools').setExecutor({
      describe: (defs) => ({ schemas: (defs ?? []).map((d) => ({ name: d.name, description: d.description ?? 'd', parameters: d.parameters ?? { type: 'object', properties: {} } })) }),
      execute: async () => ({}),
    })
    await r.plugin(Loader, { baseUrl: pathToFileURL(tmp + path.sep).href })
    const ld = r.get('loader')
    await ld.create({ id: 'to-a', name: '@probe/plugin-a' })
    await ld.create({ id: 'to-b', name: '@probe/plugin-b' })
    await new Promise((res) => setTimeout(res, 80))
    return r
  }
  offMap.set('sess-to', ['@probe/plugin-a'])
  const r2 = await mkRoot(['tool-a', 'tool-b', REST])
  const asm2 = await r2.get('systemPrompt').assemble({ scope: { session: { id: 'sess-to' } } })
  check('toolOrder: 含被关 tool-a 不报 unknown、输出只含 tool-b', (asm2.tools ?? []).map((t) => t.name).join(',') === 'tool-b', JSON.stringify((asm2.tools ?? []).map((t) => t.name)))
  let err3 = null
  try { const r3 = await mkRoot(['no-such-tool', REST]); await r3.get('systemPrompt').assemble({ scope: { session: { id: 'sess-to' } } }) } catch (e) { err3 = e }
  check('toolOrder: 真正未知名仍报错', err3 !== null, err3 && String(err3.message).slice(0, 80))
  offMap.set('sess-to', [])
}

try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
console.log(`SUMMARY pass=${pass} fail=${fail}`)
process.exitCode = fail ? 1 : 0

