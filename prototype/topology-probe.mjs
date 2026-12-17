// 限时原型 1/5：作用域拓扑（不改安装包；只读 import 安装版 lib，隔离 Node 进程）
// 目标：验证「长期 Agent key + epoch key」两层能否用现有 dsh-scope 原语合并读取，
// 以及哪些现有 API 不认多 key。
const MOD = 'file:///D:/DeepSeek%20Harness/resources/app/dsh/node_modules/'
const cordis = await import(MOD + '@deepseek-ai/cordis/lib/index.js')
const scope = await import(MOD + '@deepseek-ai/dsh-scope/lib/index.js')
const { createScope, ScopedLayers, NamedEntries, scopeTarget, carrierKeyOf, scopeChainOf, bindScopeParent } = scope

const root = new cordis.Context()
console.log('cordis Context ok:', typeof root.plugin === 'function', typeof root.effect === 'function')

class Layer {
  constructor() { this.items = new NamedEntries(name => new Error('dup item ' + name)) }
  isEmpty() { return this.items.isEmpty() }
}
const layers = new ScopedLayers(() => new Layer(), () => {})

const agentKey = {}, genKey = {}, epochKey = {}
const agentS = createScope(root, agentKey)
const genS = createScope(root, genKey)
const epochS = createScope(root, epochKey)
bindScopeParent(epochKey, genKey) // 模拟 presets.mount：epoch → generation

const add = (ctx, name, value) => layers.effect(ctx, l => l.items.insert(name, value), { label: 'probe:' + name })
add(root, 'global-tool', 'global')
add(agentS.ctx, 'lifetime-tool', 'L')
add(genS.ctx, 'preset-tool', 'P')
add(epochS.ctx, 'epoch-tool', 'E')
add(agentS.ctx, 'dup', 'L')
add(epochS.ctx, 'dup', 'E')

// 原型 helper：高优先在前的 keys → 低到高合并（远→近）
function mergedView(keys) {
  const seen = new Set(), ordered = []
  for (const key of [...keys].reverse()) {
    for (const layer of layers.chainLayers(key)) {
      if (seen.has(layer)) continue
      seen.add(layer)
      ordered.push(layer)
    }
  }
  const m = new Map(layers.global.items.entries())
  for (const layer of ordered) for (const [k, v] of layer.items.entries()) m.set(k, v)
  return m
}

const viewA = mergedView([epochKey])            // 只 epoch
const viewB = mergedView([epochKey, agentKey])  // epoch + 长期
console.log('existing merge(epochKey):', [...layers.merge(epochKey, l => l.items).keys()].join(','))
console.log('existing merge(agentKey):', [...layers.merge(agentKey, l => l.items).keys()].join(','))
console.log('proto view [epoch]:', [...viewA.keys()].join(','))
console.log('proto view [epoch,agent]:', [...viewB.keys()].join(','))
console.log('proto dup winner:', viewB.get('dup'))

// 现有 API 对多 key 的兼容性
console.log('chainLayers([epoch,agent]) len:', layers.chainLayers([epochKey, agentKey]).length)
console.log('scopeChainOf([epoch,agent]):', scopeChainOf([epochKey, agentKey]).length, scopeChainOf([epochKey, agentKey])[0] === undefined ? 'undefined' : JSON.stringify(scopeChainOf([epochKey, agentKey]).map(k => typeof k)))
const t1 = scopeTarget(root, epochKey)
const t2 = scopeTarget(root, [epochKey, agentKey])
console.log('carrier single key === epochKey:', carrierKeyOf(t1) === epochKey)
console.log('carrier multi key is array:', Array.isArray(carrierKeyOf(t2)))
