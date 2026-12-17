// 探针 2a：dsh-commands 补丁（owner 记录 + 按 session off 过滤）
// 隔离 cordis root + Loader(baseUrl=tmp) + 两个 @probe/plugin-a|b entry + mock scopeSwitch 服务。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const MOD = 'file:///D:/DeepSeek%20Harness/resources/app/dsh/node_modules/'
const { Context, Service } = await import(MOD + '@deepseek-ai/cordis/lib/index.js')
const { Loader } = await import(MOD + '@deepseek-ai/cordis-plugin-loader/lib/index.js')
const commandsMod = await import(MOD + '@deepseek-ai/dsh-commands/lib/index.js')
const cmdPatched = await import(pathToFileURL('D:/dsh-plugins/dsh-scope-switch/host-patch/patched/dsh-commands/lib/index.js').href)

let pass = 0, fail = 0
const check = (name, cond, extra) => { const ok = !!cond; pass += ok ? 1 : 0; fail += ok ? 0 : 1; console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' — ' + extra : '')) }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'host-mask-cmd-'))
for (const n of ['a', 'b']) {
  const dir = path.join(tmp, 'node_modules', '@probe', 'plugin-' + n)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@probe/plugin-' + n, version: '1.0.0', type: 'module', main: 'index.js' }))
  fs.writeFileSync(path.join(dir, 'index.js'), `
export const name = '@probe/plugin-${n}'
export const inject = ['commands']
export function apply(ctx) {
  ctx.commands.register({ name: 'probe-${n}', description: 'probe command ${n}', handler: () => ({ kind: 'ok' }) })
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
await root.plugin(cmdPatched.CommandRuntime, {})
console.log('commands loaded?', typeof root.get('commands')?.view)
await root.plugin(Loader, { baseUrl: pathToFileURL(tmp + path.sep).href })
const loader = root.get('loader')
let loaded = []
try {
  const eA = await loader.create({ id: 'ea', name: '@probe/plugin-a' })
  const eB = await loader.create({ id: 'eb', name: '@probe/plugin-b' })
  await new Promise((r) => setTimeout(r, 80))
  loaded = [...loader.entries()].map((e) => ({ id: e.id, name: e.options.name, disabled: !!e.disabled, fiber: e.fiber ? 'yes' : 'no' }))
  console.log('entries:', JSON.stringify(loaded))
} catch (e) { console.log('LOADER CREATE FAIL:', String(e && e.message || e).slice(0, 300)) }
check('两个 @probe 包 entry 成功加载（有 fiber）', loaded.length === 2 && loaded.every((e) => e.fiber === 'yes'), JSON.stringify(loaded))

const agentA = { id: 'sess-a', session: { id: 'sess-a' } }
const agentB = { id: 'sess-b', session: { id: 'sess-b' } }
const cmds = root.get('commands');
const entriesNow=[...loader.entries()]; for (const e of entriesNow) console.log('entry', e.id, 'fiber state', e.fiber?.state, 'err', String(e.fiber?.error || e.options?.disabled || '') ); const cmdsX=root.get('commands'); console.log('layers.global.commands.size=', cmdsX.layers?.global?.commands?.size, 'view size=', cmdsX.view(agentA)?.size); try { console.log('direct merge=', [...cmdsX.layers.merge(agentA, l=>l.commands)].length) } catch(e){ console.log('merge err', String(e).slice(0,200)) }
check('无 off 时 A/B 都能看到 probe-a 与 probe-b', cmds.list(agentA).map((c) => c.name).join(',') === 'probe-a,probe-b' && cmds.list(agentB).length === 2, cmds.list(agentA).map((c) => c.name).join(','))
offMap.set('sess-a', ['@probe/plugin-a'])
const listA = cmds.list(agentA).map((c) => c.name)
const listB = cmds.list(agentB).map((c) => c.name)
check('A off=@probe/plugin-a → A 仅 probe-b、B 仍 probe-a+probe-b', listA.join(',') === 'probe-b' && listB.join(',') === 'probe-a,probe-b', `A=[${listA}] B=[${listB}]`)
check('find(agentA, "probe-a") 不可见；agentB 可见', cmds.find(agentA, 'probe-a') === void 0 && cmds.find(agentB, 'probe-a') !== void 0)
offMap.set('sess-a', [])
check('off 撤销后 A 恢复可见 probe-a', cmds.list(agentA).map((c) => c.name).join(',') === 'probe-a,probe-b')

try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
console.log(`SUMMARY pass=${pass} fail=${fail}`)
process.exitCode = fail ? 1 : 0



