// 静态验证 subagent 补丁（applyChildComposition 传子上下文）
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve('host-patch')
const patched = fs.readFileSync(path.join(ROOT, 'patched', 'dsh-subagent', 'lib', 'index.js'), 'utf8')
const original = fs.readFileSync(path.join(ROOT, 'original', 'dsh-subagent', 'lib', 'index.js'), 'utf8')
let pass = 0, fail = 0
const check = (name, cond, extra) => { const ok = !!cond; pass += ok ? 1 : 0; fail += ok ? 0 : 1; console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' — ' + extra : '')) }
const count = (s, sub) => s.split(sub).length - 1

check('applyChildComposition 增加 ctxInfo 形参', patched.includes('function applyChildComposition(childCtx, parent, composition, ctxInfo) {') && count(original, 'function applyChildComposition(childCtx, parent, composition) {') === 1)
check('路径 A：presets.mount(childCtx, composition.agentPreset, ctxInfo)', patched.includes('presets.mount(childCtx, composition.agentPreset, ctxInfo)') && !patched.includes('presets.mount(childCtx, composition.agentPreset)'))
check('两处 applyChildComposition 调用都传 { sessionId: childId, cwd: create.cwd }（create 可缺省）', count(patched, 'await applyChildComposition(childCtx, create?.parent, inputs.composition, { sessionId: childId, ...create?.cwd === void 0 ? {} : { cwd: create.cwd } });') === 2)
check('无遗留无上下文的 applyChildComposition(childCtx, create?.parent, inputs.composition);', count(patched, 'await applyChildComposition(childCtx, create?.parent, inputs.composition);') === 0)
check('路径 B composeFrom 保持不变（1 处）', count(patched, 'composeFrom(childCtx, parent.ctx)') === 1 && count(original, 'composeFrom(childCtx, parent.ctx)') === 1)
check('其余结构不变：applyChildOverrides 调用数一致', count(patched, 'applyChildOverrides(childCtx, composition)') === count(original, 'applyChildOverrides(childCtx, composition)'))
check('文件总字节数变大（补丁已应用）', patched.length > original.length, `patched=${patched.length} original=${original.length}`)
check('subagent 不再直接 append agent-preset/selected，改调 recordSelection helper', !patched.includes('child.session.append("agent-preset/selected", { agentPreset: inputs.composition.agentPreset })') && patched.includes('recordSelection(child.session, inputs.composition.agentPreset)'))
console.log(`SUMMARY pass=${pass} fail=${fail}`)
process.exitCode = fail ? 1 : 0
