// 探针 2d：dsh-skill 补丁（owner + cache key off + 调 provider.list 前过滤 + runtime 过滤）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const MOD = 'file:///D:/DeepSeek%20Harness/resources/app/dsh/node_modules/'
const { Context, Service } = await import(MOD + '@deepseek-ai/cordis/lib/index.js')
const { Loader } = await import(MOD + '@deepseek-ai/cordis-plugin-loader/lib/index.js')
const skillPatched = await import(pathToFileURL('D:/dsh-plugins/dsh-scope-switch/host-patch/patched/dsh-skill/lib/index.js').href)

let pass = 0, fail = 0
const check = (name, cond, extra) => { const ok = !!cond; pass += ok ? 1 : 0; fail += ok ? 0 : 1; console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' — ' + extra : '')) }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'host-mask-skill-'))
for (const n of ['a', 'b']) {
  const dir = path.join(tmp, 'node_modules', '@probe', 'plugin-' + n)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@probe/plugin-' + n, version: '1.0.0', type: 'module', main: 'index.js' }))
  fs.writeFileSync(path.join(dir, 'index.js'), `
export const name = '@probe/plugin-${n}'
export const inject = ['skills']
export function apply(ctx) {
  const inv = { modelInvocable: true, userInvocable: true }
  const cand = (nm) => ({ name: nm, description: 'from ${n}', invocation: inv, source: '${n}', rank: 0, provider: 'prov-${n}' })
  ctx.skills.registerProvider((control) => ({
    name: 'prov-${n}',
    async list(options) { return [cand('dup'), cand('skill-${n}1')] },
    async get(candidate, options) { return { name: candidate.name, description: 'd', content: 'body', invocation: inv, source: '${n}', provider: 'prov-${n}' } }
  }))
  ctx.skills.register({ name: 'rt-${n}', description: 'runtime ${n}', invocation: inv })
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
await root.plugin(skillPatched.SkillRegistry, {})
await root.plugin(Loader, { baseUrl: pathToFileURL(tmp + path.sep).href })
const loader = root.get('loader')
await loader.create({ id: 'ea', name: '@probe/plugin-a' })
await loader.create({ id: 'eb', name: '@probe/plugin-b' })
await new Promise((r) => setTimeout(r, 100))

const skills = root.get('skills')
const agent = (id) => ({ session: { id } })
const names = async (id) => (await skills.list({ scope: agent(id), cwd: tmp })).map((s) => s.name).sort().join(',')

const noOff = await names('sess-b')
console.log('no off list =', noOff)
check('no off：含 skill-a1, skill-b1, rt-a, rt-b, dup（5 个）', noOff === 'dup,rt-a,rt-b,skill-a1,skill-b1', noOff)

offMap.set('sess-a', ['@probe/plugin-a'])
const offA = await names('sess-a')
console.log('A off=a list =', offA)
check('A off=plugin-a：只剩 b 的（dup,rt-b,skill-b1）', offA === 'dup,rt-b,skill-b1', offA)
check('A off=plugin-a 不影响 B（仍 5 个）', (await names('sess-b')) === 'dup,rt-a,rt-b,skill-a1,skill-b1')
const snapA = await skills.snapshot({ scope: agent('sess-a'), cwd: tmp })
check('snapshot(A, off a)：complete=true 且不含 a 的 skill', snapA.complete === true && snapA.skills.every((s) => !['skill-a1', 'rt-a'].includes(s.name)) && snapA.skills.some((s) => s.name === 'dup' && s.provider === 'prov-b'), JSON.stringify(snapA.skills.map((s) => s.name + '/' + s.provider)))
check('get(A, skill-a1)=undefined；get(A, skill-b1) 有定义', (await skills.get('skill-a1', { scope: agent('sess-a'), cwd: tmp })) === void 0 && (await skills.get('skill-b1', { scope: agent('sess-a'), cwd: tmp }))?.name === 'skill-b1')

// 缓存：off 变更后 key 变化重算；撤销后恢复（B 的缓存可能热，A 的 off 键各自缓存）
offMap.set('sess-a', [])
const back = await names('sess-a')
check('撤销 off 后 A 恢复 5 个（缓存 key 含 off → 不会命中旧过滤结果）', back === 'dup,rt-a,rt-b,skill-a1,skill-b1', back)
offMap.set('sess-a', ['@probe/plugin-a'])
check('再次 off → 重算回 3 个', (await names('sess-a')) === 'dup,rt-b,skill-b1')

// R1：冷 lease viewKey 形态 { sessionId } 也按 session 身份屏蔽
offMap.set('sess-a', ['@probe/plugin-a'])
const coldNames = (await skills.list({ scope: { sessionId: 'sess-a' }, cwd: tmp })).map((s) => s.name).sort().join(',')
check('R1: 冷 lease scope {sessionId:"sess-a"} off=a → 仅 b 的（dup,rt-b,skill-b1）', coldNames === 'dup,rt-b,skill-b1', coldNames)
offMap.set('sess-a', [])

try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
console.log(`SUMMARY pass=${pass} fail=${fail}`)
process.exitCode = fail ? 1 : 0
