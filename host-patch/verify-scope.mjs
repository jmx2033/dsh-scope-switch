// 隔离验证 dsh-scope 补丁：patched 版 vs original 版行为（多 key view 合并、scopeTarget 数组）
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = path.resolve('host-patch')
const APP_MODULES = 'D:\\DeepSeek Harness\\resources\\app\\dsh\\node_modules'
// 让 patched/dsh-scope/lib/index.js 能解析 @deepseek-ai/cordis：在 host-patch 下建 node_modules junction
const link = path.join(ROOT, 'node_modules')
if (!fs.existsSync(link)) fs.symlinkSync(APP_MODULES, link, 'junction')
const original = await import(pathToFileURL(path.join(ROOT, 'original', 'dsh-scope', 'lib', 'index.js')).href)
const patched = await import(pathToFileURL(path.join(ROOT, 'patched', 'dsh-scope', 'lib', 'index.js')).href)
const { Context } = await import(pathToFileURL(path.join(APP_MODULES, '@deepseek-ai', 'cordis', 'lib', 'index.js')).href)

let pass = 0, fail = 0
const check = (name, cond) => { const ok = !!cond; pass += ok ? 1 : 0; fail += ok ? 0 : 1; console.log((ok ? 'PASS' : 'FAIL') + ' ' + name) }

function mk(mod) {
  const root = new Context()
  const genKey = {}, epochKey = {}, agentKey = {}
  const gen = mod.createScope(root, genKey)
  const agent = mod.createScope(root, agentKey)
  const epoch = mod.createScope(root, epochKey)
  mod.bindScopeParent(epochKey, genKey)
  return { mod, root, genKey, epochKey, agentKey, gen, agent, epoch }
}
{
  const o = mk(original)
  const arr = [o.epochKey, o.agentKey]
  const oChain = o.mod.scopeChainOf(arr)
  check('original：scopeChainOf(数组) 长度为 1 且元素就是该数组引用（旧行为：数组被当成单个 key）', oChain.length === 1 && oChain[0] === arr)
  const c = mk(patched)
  const chain = c.mod.scopeChainOf([c.epochKey, c.agentKey])
  check('patched：scopeChainOf([epoch,agent]) = [epoch, gen, agent] 逐项对象身份', chain.length === 3 && chain[0] === c.epochKey && chain[1] === c.genKey && chain[2] === c.agentKey)
  const single = c.mod.scopeChainOf(c.epochKey)
  check('patched：scopeChainOf(单 key) 逐项对象身份 = [epoch, gen]', single.length === 2 && single[0] === c.epochKey && single[1] === c.genKey)
  // 去重：重复 key + 共享祖先（两个 epoch 绑同一个 gen）
  const dup = c.mod.scopeChainOf([c.epochKey, c.epochKey])
  check('patched：重复 key 去重 → [epoch, gen]', dup.length === 2 && dup[0] === c.epochKey && dup[1] === c.genKey)
  const otherEpochKey = {}
  const otherEpoch = c.mod.createScope(c.root, otherEpochKey)
  c.mod.bindScopeParent(otherEpochKey, c.genKey)
  const shared = c.mod.scopeChainOf([c.epochKey, otherEpochKey])
  check('patched：共享祖先去重 → [epoch, gen, otherEpoch]（gen 只出现一次）', shared.length === 3 && shared[0] === c.epochKey && shared[1] === c.genKey && shared[2] === otherEpochKey)

  class L { constructor() { this.items = new c.mod.NamedEntries((n) => new Error('dup ' + n)) } }
  const layers = new c.mod.ScopedLayers(() => new L(), () => {})
  layers.effect(c.agent.ctx, (l) => l.items.insert('lt', 1), { label: 'a' })
  layers.effect(c.gen.ctx, (l) => l.items.insert('gn', 2), { label: 'g' })
  layers.effect(c.epoch.ctx, (l) => l.items.insert('ep', 3), { label: 'e' })
  const merged = layers.merge([c.epochKey, c.agentKey], (l) => l.items)
  check('patched：ScopedLayers.merge(view) 同时见 lt/gn/ep', merged.has('lt') && merged.has('gn') && merged.has('ep'))
  const m2 = layers.merge(c.epochKey, (l) => l.items)
  check('patched：merge(epochKey) 只含 ng/ep（旧单 key 语义不变，看不到长期 lt）', m2.has('gn') && m2.has('ep') && !m2.has('lt'))

  const carrier = c.mod.scopeTarget({}, [c.epochKey, c.agentKey])
  const filter = carrier[Context.filter]
  check('patched：scopeTarget(view) 放行 epoch 标签', filter(c.epoch.ctx) === true)
  check('patched：scopeTarget(view) 放行 agent 标签（长期层）', filter(c.agent.ctx) === true)
  check('patched：scopeTarget(view) 放行 generation 标签（祖先）', filter(c.gen.ctx) === true)
  const otherKey = {}; const other = c.mod.createScope(c.root, otherKey)
  check('patched：scopeTarget(view) 拒绝无关标签', filter(other.ctx) === false)
  check('patched：scopeTarget(view) 放行无标签全局监听者', filter(c.root) === true)
}
console.log(`SUMMARY pass=${pass} fail=${fail}`)
process.exitCode = fail ? 1 : 0
