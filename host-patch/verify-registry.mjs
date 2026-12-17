// 隔离验证 registry 补丁：导入 patched 版（真实 cordis 从安装版解析），验证导出、纯函数、
// 新方法可调用（acquireEffectiveScope 未知预设 → RemoteError；generationFor 走 applied 映射；
// recordSelection 幂等；generationFor 向上兜底）；原版对照 import 可用。
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import fs from 'node:fs'

const ROOT = path.resolve('host-patch')
const link = path.join(ROOT, 'node_modules')
if (!fs.existsSync(link)) fs.symlinkSync('D:\\DeepSeek Harness\\resources\\app\\dsh\\node_modules', link, 'junction')
const base = pathToFileURL(path.join(ROOT, 'patched', 'dsh-agent-preset-registry', 'lib', 'index.js')).href
const patched = await import(base)
const { Context } = await import(pathToFileURL(path.join('D:\\DeepSeek Harness\\resources\\app\\dsh\\node_modules', '@deepseek-ai', 'cordis', 'lib', 'index.js')).href)
const scopeMod = await import(pathToFileURL(path.join('D:\\DeepSeek Harness\\resources\\app\\dsh\\node_modules', '@deepseek-ai', 'dsh-scope', 'lib', 'index.js')).href)

let pass = 0, fail = 0
const check = (name, cond, extra) => { const ok = !!cond; pass += ok ? 1 : 0; fail += ok ? 0 : 1; console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' — ' + extra : '')) }

// ---- 纯函数 ----
const rows = [
  { id: 'a', name: 'mod-a' },
  { id: 'g', group: true, config: [{ id: 'a2', name: 'mod-a2' }, { id: 'b2', name: 'mod-b2' }] },
  { name: 'no-id' },
  { id: 'b', name: 'mod-b', disabled: true },
]
const f1 = patched.filterPlugins(rows, new Set(['a', 'b2']))
check('filterPlugins：叶子 a 移除、组 g 保留但子行 b2 移除、a2 保留、无 id 行原样', f1.length === 3 && f1[0].id === 'g' && f1[0].config.length === 1 && f1[0].config[0].id === 'a2' && f1[1].name === 'no-id' && f1[2].id === 'b', JSON.stringify(f1.map((r) => r.id || r.name)))
const f2 = patched.filterPlugins(rows, new Set(['g']))
check('filterPlugins：组行 id 命中 → 整组（含子行）移除', f2.length === 3 && f2.every((r) => r.id !== 'g') && !f2.some((r) => r.config), JSON.stringify(f2.map((r) => r.id || r.name)))
const f3 = patched.filterPlugins(rows, new Set(['nope']))
check('filterPlugins：无命中 → 行数/内容不变（引用同一叶行对象）', f3.length === 4 && f3[0] === rows[0] && f3[2] === rows[2])
check('canonicalJson：键顺序稳定（b,a → a,b 相同文本）', patched.canonicalJson({ b: 1, a: 2 }) === patched.canonicalJson({ a: 2, b: 1 }) && patched.canonicalJson({ b: 1, a: 2 }) === '{"a":2,"b":1}')
check('canonicalJson：嵌套数组/对象稳定', patched.canonicalJson({ x: [{ z: 1, a: 2 }, 3] }) === '{"x":[{"a":2,"z":1},3]}')

// ---- 类级：新方法存在 + 可用 ----
const proto = patched.AgentPresetRegistry.prototype
check('原型上有新方法（acquireEffectiveScope/resolveEffective/ensureVariant/commitApplied/emitApplied/recordSelection）', ['acquireEffectiveScope', 'resolveEffective', 'ensureVariant', 'commitApplied', 'emitApplied', 'recordSelection', 'scheduleRefresh', 'refreshApplied'].every((m) => typeof proto[m] === 'function'))

const root = new Context()
const reg = new patched.AgentPresetRegistry(root, { default: 'standard', selectedDefault: { get: () => undefined } })
reg.owner = root
reg.config = { default: 'standard', selectedDefault: { get: () => undefined } }

let threw = null
try { await reg.acquireEffectiveScope({ requestedBaseId: 'missing' }) } catch (e) { threw = e }
check('acquireEffectiveScope：未知预设 → RemoteError(agent-preset/not-found)', threw !== null && /agent-preset\/not-found/.test(String(threw.code ?? threw.message ?? threw)) && /Unknown agent preset/.test(String(threw.message ?? threw)), String(threw && (threw.code || threw.message)))

// generationFor：applied 映射（无需真实 scope 绑定）
const sc = scopeMod.createScope(root, {})
const genKey = {}
const fakeGen = { key: genKey, retired: false, users: 1, mount: { presetId: 'standard' } }
reg.generations.set(genKey, fakeGen)
reg.applied.set(sc.ctx, { generationKey: genKey, requestedBaseId: 'standard', baseId: 'standard', signature: '', configVersion: 0 })
const g = reg.generationFor(sc.ctx)
check('generationFor：长期（root）ctx 经 applied 映射找到 generation', g === fakeGen)
check('composedPreset：经 generationFor 返回 base id', reg.composedPreset(sc.ctx) === 'standard')
// generationFor：applied 指向已 retired/删除的 generation → 走 parent 链兜底（无 → undefined）
fakeGen.retired = true
check('generationFor：applied 的 generation 已 retired → 回退 parent 链（无 → undefined）', reg.generationFor(sc.ctx) === undefined)
fakeGen.retired = false

// recordSelection：幂等（stateOf 已是 base → 不再 append）
const appends = []
const session = { state: undefined, append(type, data) { appends.push([type, data]); this.state = data.agentPreset } }
reg.agentPresetProjectionHandle = { stateOf: (s) => s.state }
check('recordSelection：首次 append（base id）', reg.recordSelection(session, 'standard') === true && appends.length === 1 && appends[0][0] === 'agent-preset/selected' && appends[0][1].agentPreset === 'standard')
check('recordSelection：stateOf 已等于 base → 跳过（幂等）', reg.recordSelection(session, 'standard') === false && appends.length === 1)

check('导出：filterPlugins/canonicalJson 存在且 default 是 AgentPresetRegistry', typeof patched.filterPlugins === 'function' && typeof patched.canonicalJson === 'function' && patched.default === patched.AgentPresetRegistry)

// ---- 行为：select 幂等返回 base id 字符串（45c87ff3 必改 1） ----
{
  const agent = { id: 'sess-1', ctx: {}, session: {} }
  const def = { config: { id: 'standard', plugins: [] }, generation: { key: {}, mount: { presetId: 'standard' } }, context: { baseUrl: '' } }
  reg.definitions.set('standard', def)
  reg.generations.set(def.generation.key, def.generation)
  reg.agentPresetProjectionHandle = { stateOf: () => 'standard' }
  reg.owner.agents = { turnBoundaryOf: () => ({ openTurnStartSeq: null, lastTurn: 0 }) }
  reg.applied.set(agent.ctx, { requestedBaseId: 'standard', signature: '', generationKey: def.generation.key, configVersion: 0 })
  const origResolve = reg.resolveEffective
  reg.resolveEffective = () => ({ off: [], signature: '', configVersion: 0 })
  const out = await reg.select(agent, 'standard')
  check('select 幂等分支返回 base id 字符串（=== "standard"）', out === 'standard', JSON.stringify(out))
  reg.resolveEffective = origResolve
  reg.definitions.delete('standard'); reg.generations.delete(def.generation.key); reg.applied.delete(agent.ctx)
}

// ---- 行为：commitApplied 的 users/epoch/effect 回滚 ----
{
  const mkCtx = (throwAt) => { let n = 0, cleanup; return { effect(fn) { n++; if (n === throwAt) throw new Error('effect boom'); cleanup = fn(); }, cleanup: () => cleanup && cleanup() } }
  const target = { key: {}, users: 0, retired: false, mount: { presetId: 'standard' } }
  reg.generations.set(target.key, target)
  const meta = (sig, v) => ({ requestedBaseId: 'standard', baseId: 'standard', signature: sig, configVersion: v })
  // 同一个 agent ctx 两次提交（不同 signature）
  const cA = mkCtx()
  reg.commitApplied(cA, target, meta('sigA', 1), { sessionId: 's' }, false)
  check('commitApplied：首次提交 users=1、applied 记录齐', target.users === 1 && reg.applied.get(cA).requestedBaseId === 'standard' && reg.applied.get(cA).signature === 'sigA' && reg.applied.get(cA).generationKey === target.key)
  reg.commitApplied(cA, target, meta('sigB', 2), { sessionId: 's' }, false)
  check('commitApplied：同 generation 再次提交（同一 ctx）users 仍为 1', target.users === 1)
  cA.cleanup()
  check('commitApplied：ctx cleanup 后 users 归零', target.users === 0)
  // 首次注册 effect 抛错 → 回滚
  const cB = mkCtx(1)
  let threw = false
  try { reg.commitApplied(cB, target, meta('sigC', 3), void 0, false) } catch { threw = true }
  check('commitApplied：首次 effect 抛错 → 无 applied、users 回滚 0、抛出', threw && reg.applied.get(cB) === void 0 && target.users === 0)
  // 已有记录时 effect 抛错 → 旧 applied 保留
  const cC = mkCtx(2)
  reg.commitApplied(cC, target, meta('sigD', 4), void 0, false)
  const oldApplied = reg.applied.get(cC)
  let threw2 = false
  try { reg.commitApplied(cC, target, meta('sigE', 5), void 0, false) } catch { threw2 = true }
  check('commitApplied：已有记录时 effect 抛错 → 旧 applied 保留（sigD）、users 仍为 1', threw2 && reg.applied.get(cC) === oldApplied && oldApplied.signature === 'sigD' && target.users === 1)
  cC.cleanup()
  check('commitApplied：回滚后 cleanup → users 归零', target.users === 0)
  reg.generations.delete(target.key)
}

// ---- 行为：composedPreset 用 applied.requestedBaseId；composeFrom 继承/缺失抛错 ----
{
  const gen = { key: {}, users: 0, retired: false, mount: { presetId: 'standard' } }
  reg.generations.set(gen.key, gen)
  // composedPreset：applied.requestedBaseId 与 generation.mount.presetId 不同，才能区分新旧实现
  const gen2 = { key: {}, users: 0, retired: false, mount: { presetId: 'impl-base' } }
  reg.generations.set(gen2.key, gen2)
  const p1 = {}
  reg.applied.set(p1, { requestedBaseId: 'standard', baseId: 'standard', signature: 'sigP', configVersion: 7, generationKey: gen2.key })
  check('composedPreset：applied 存在时返回 requestedBaseId（standard），而非 generation.mount.presetId（impl-base）', reg.composedPreset(p1) === 'standard' && gen2.mount.presetId === 'impl-base')
  const parentCtx = {}
  reg.applied.set(parentCtx, { requestedBaseId: 'standard', baseId: 'standard', signature: 'sigP', configVersion: 7, generationKey: gen.key })
  const mkChild = () => { let cleanup; return { effect(fn) { cleanup = fn(); }, cleanup: () => cleanup && cleanup() } }
  const childCtx = mkChild()
  const outId = reg.composeFrom(childCtx, parentCtx)
  const childApplied = reg.applied.get(childCtx)
  check('composeFrom：父 applied → 子继承 requestedBaseId/signature 并共享 generation（users+1）', outId === 'standard' && childApplied !== void 0 && childApplied.requestedBaseId === 'standard' && childApplied.signature === 'sigP' && childApplied.generationKey === gen.key && gen.users === 1)
  childCtx.cleanup()
  check('composeFrom：子 cleanup → users 归零', gen.users === 0)
  const parent2 = { get: (name) => (name === 'agentPresets' ? reg : void 0) }
  reg.applied.set(parent2, { requestedBaseId: 'standard', baseId: 'standard', signature: '', configVersion: 1, generationKey: {} })
  let threw = false
  try { reg.composeFrom({}, parent2) } catch (e) { threw = /Parent preset revision is unavailable/.test(String(e.message)) }
  check('composeFrom：父 applied 指向缺失 generation → 抛 Parent preset revision is unavailable', threw === true)
  reg.generations.delete(gen.key)
}

// ---- 行为：commitApplied 把 agent scope 绑到 generation（单 key 读取链 [agent, generation]），切换 rebind ----
{
  const g1 = { key: {}, users: 0, retired: false, mount: { presetId: 'standard' } }
  const g2 = { key: {}, users: 0, retired: false, mount: { presetId: 'standard' } }
  reg.generations.set(g1.key, g1); reg.generations.set(g2.key, g2)
  const scoped = scopeMod.createScope(root, {})
  reg.commitApplied(scoped.ctx, g1, { requestedBaseId: 'standard', baseId: 'standard', signature: 'a', configVersion: 1 }, void 0, false)
  check('commitApplied：agent scope 绑到 generation（scopeParentOf(scopeOf(ctx)) === g1.key），users=1', scopeMod.scopeParentOf(scopeMod.scopeOf(scoped.ctx)) === g1.key && g1.users === 1)
  reg.commitApplied(scoped.ctx, g2, { requestedBaseId: 'standard', baseId: 'standard', signature: 'b', configVersion: 2 }, void 0, false)
  check('commitApplied：再次提交 rebind 到 g2（旧 g1 users=0）', scopeMod.scopeParentOf(scopeMod.scopeOf(scoped.ctx)) === g2.key && g2.users === 1 && g1.users === 0)
  await scoped.dispose()
  check('commitApplied：agent ctx 销毁 → applied 删除、g2 users 归零', reg.applied.get(scoped.ctx) === void 0 && g2.users === 0)
  reg.generations.delete(g1.key); reg.generations.delete(g2.key)
}

// ---- 行为：首次 scoped commit 的 ctx.effect 抛错 → 无 applied、users=0、scope 不被绑、agentBindings 无条目 ----
{
  const gg = { key: {}, users: 0, retired: false, mount: { presetId: 'standard' } }
  reg.generations.set(gg.key, gg)
  const scoped2 = scopeMod.createScope(root, {})
  const failing = Object.create(scoped2.ctx)
  failing.effect = () => { throw new Error('effect boom') }
  let threw = false
  try { reg.commitApplied(failing, gg, { requestedBaseId: 'standard', baseId: 'standard', signature: 'x', configVersion: 1 }, void 0, false) } catch { threw = true }
  check('首次 scoped commit effect 抛错 → applied 无、users=0、scope 未绑到 generation、agentBindings 无条目', threw && reg.applied.get(failing) === void 0 && gg.users === 0 && scopeMod.scopeParentOf(scopeMod.scopeOf(failing)) === void 0 && !reg.agentBindings.has(failing))
  await scoped2.dispose()
  reg.generations.delete(gg.key)
}
// ---- 静态：refresh 接线（refresh-wire） ----
{
  const src = fs.readFileSync(path.join(ROOT, 'patched', 'dsh-agent-preset-registry', 'lib', 'index.js'), 'utf8')
  check('Service.init 订阅 agent-preset/effective-saved → scheduleRefresh', src.includes('ctx.on("agent-preset/effective-saved", () => { void this.scheduleRefresh(); });'))
  check('refresh：pending 循环（并发事件不丢）', src.includes('this.refreshPending = true;') && src.includes('while (this.refreshPending) {'))
  check('refresh：与 select 的 switches 排队 + 走 recompose（emit tools/change）', src.includes('this.switches.set(sid, run.catch(() => void 0));') && src.includes('await this.recompose(ctx, cur.requestedBaseId, cur.sessionCtx ?? void 0);'))
  check('refresh：失败路径 emitApplied ok:false 带旧 applied', src.includes('ok: false, appliedVersion: old !== void 0 ? old.configVersion : 0'))
  check('composeFrom：继承父 sessionCtx（sessionId 用子 key.id）', src.includes('...parentApplied.sessionCtx, ...childKey !== void 0 && typeof childKey.id === "string" ? { sessionId: childKey.id } : {}'))
  check('applied 记录含 sessionCtx', src.includes('sessionCtx: sessionCtx ?? null };'))
}
console.log(`SUMMARY pass=${pass} fail=${fail}`)
process.exitCode = fail ? 1 : 0
