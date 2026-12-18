// 复审必改回归：host-off 屏蔽 toolProvider 后，显式 toolOrder 仍列被关工具，assemble 不抛且被关工具 schema 不暴露。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const MOD = 'file:///D:/DeepSeek Harness/resources/app/dsh/node_modules/'
const { Context, Service } = await import(MOD + '@deepseek-ai/cordis/lib/index.js')
const { Loader } = await import(MOD + '@deepseek-ai/cordis-plugin-loader/lib/index.js')
const spPatched = await import(pathToFileURL('D:/dsh-plugins/dsh-scope-switch/host-patch/patched/dsh-system-prompt/lib/index.js').href)
let pass = 0, fail = 0
const check = (n, c, e) => { const ok = !!c; pass += ok ? 1 : 0; fail += ok ? 0 : 1; console.log((ok ? 'PASS' : 'FAIL') + ' ' + n + (e ? ' — ' + e : '')) }

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'toolorder-'))
const write = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s) }
const root = new Context()
class MockSwitch extends Service { constructor(ctx) { super(ctx, 'scopeSwitch') } hostOffForSession() { return globalOff } }
let globalOff = []
await root.plugin(MockSwitch)
await root.plugin(spPatched.SystemPrompt, { includeHarnessIdentity: false, includeRuntimeContext: true, personaPrefix: 'ok', personaSuffix: '', toolOrder: ['tool-a', 'tool-b', '<unlisted-tools>'] })
await root.plugin(Loader, { baseUrl: pathToFileURL(T + path.sep).href })
for (const [pkg, tool] of [['@probe/a', 'tool-a'], ['@probe/b', 'tool-b']]) {
  const dir = path.join(T, 'node_modules', pkg)
  write(path.join(dir, 'package.json'), JSON.stringify({ name: pkg, main: 'index.js' }))
  write(path.join(dir, 'index.js'), `export const name='${pkg}';export const inject=['systemPrompt'];export function apply(ctx){ctx.systemPrompt.tools(()=>({schemas:[{name:'${tool}',description:'d',parameters:{type:'object',properties:{}}}]}))}`)
}
const loader = root.get('loader')
await loader.create({ id: 'ea', name: '@probe/a' })
await loader.create({ id: 'eb', name: '@probe/b' })
await new Promise((r) => setTimeout(r, 80))
const sp = root.get('systemPrompt')
const agent = { session: { id: 's1' } }
// 无 off：两个工具都在
let asm
try { asm = await sp.assemble({ scope: agent }); check('无 off：assemble 不抛且含 tool-a/tool-b', asm.tools.map((t) => t.name).sort().join(',') === 'tool-a,tool-b') }
catch (e) { check('无 off：assemble 不抛', false, e.message) }
// off = plugin-a（注册 tool-a 的 owner）：assemble 不抛，tool-a 不暴露，tool-b 仍在
globalOff = ['@probe/a']
try {
  asm = await sp.assemble({ scope: agent })
  check('off=plugin-a：assemble 不抛（toolOrder 仍列 tool-a 不报 unregistered）', true)
  check('off=plugin-a：tool-a 不暴露、tool-b 仍在', asm.tools.map((t) => t.name).join(',') === 'tool-b', JSON.stringify(asm.tools.map((t) => t.name)))
  const rendered = spPatched.renderPrompt(asm)
  check('off=plugin-a：renderPrompt 不抛', typeof rendered === 'string' || rendered !== undefined)
} catch (e) { check('off=plugin-a：assemble/renderPrompt 不抛', false, e.message) }
// off = 两个 owner：assemble 不抛（空工具表）
globalOff = ['@probe/a', '@probe/b']
try { asm = await sp.assemble({ scope: agent }); check('off=全部：assemble 不抛（空工具表）', asm.tools.length === 0, JSON.stringify(asm.tools.map((t) => t.name))) }
catch (e) { check('off=全部：assemble 不抛', false, e.message) }
fs.rmSync(T, { recursive: true, force: true })
console.log(`SUMMARY pass=${pass} fail=${fail}`)
process.exitCode = fail ? 1 : 0

