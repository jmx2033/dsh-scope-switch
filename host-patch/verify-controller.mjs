// 隔离验证 controller 补丁（静态断言 + 语法检查）：composeAgent 传上下文、recordSelection、
// select 上下文、scopeFor→acquireEffectiveScope、所有 composeAgent(request.agentPreset) 带上下文。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'

const ROOT = path.resolve('host-patch')
const patched = fs.readFileSync(path.join(ROOT, 'patched', 'dsh-api-session-controller', 'lib', 'index.js'), 'utf8')
const original = fs.readFileSync(path.join(ROOT, 'original', 'dsh-api-session-controller', 'lib', 'index.js'), 'utf8')
let pass = 0, fail = 0
const check = (name, cond, extra) => { const ok = !!cond; pass += ok ? 1 : 0; fail += ok ? 0 : 1; console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' — ' + extra : '')) }
const count = (s, sub) => s.split(sub).length - 1

check('composeAgent 增加 ctxInfo 形参', patched.includes('async composeAgent(presetId, ctxInfo) {') && count(original, 'async composeAgent(presetId) {') === 1)
check('setup(agentCtx, agent) 调用 mount 第三参 sessionContextFor(agent, ctxInfo)', patched.includes('await presets.mount(agentCtx, resolvedId, this.sessionContextFor(agent, ctxInfo));') && !patched.includes('await presets.mount(agentCtx, resolvedId);'))
check('存在 sessionContextFor 方法（sessionId / cwd / workspaceId）', patched.includes('sessionContextFor(agent, ctxInfo) {') && patched.includes('agent?.session?.header?.cwd') && patched.includes('workspaceId: ctxInfo.workspaceId'))
check('createSession 调用传 { cwd: request.cwd }', patched.includes('await this.composeAgent(request.agentPreset, { cwd: request.cwd })));'))
check('resumeObserved 调用传 { sessionId, cwd: observation.header.cwd }', patched.includes('this.composeAgent(this.presetForObservation(observation), { sessionId, cwd: observation.header.cwd })'))
check('claim 内 const composition 调用带 { sessionId, cwd: request.cwd }（2 处）', count(patched, 'const composition = await this.composeAgent(request.agentPreset, { sessionId, cwd: request.cwd });') === 2)
check('claim 内 createAgent 内联调用带 { sessionId, cwd: request.cwd }', patched.includes('return this.createAgent(sessionId, request.cwd, await this.composeAgent(request.agentPreset, { sessionId, cwd: request.cwd }));'))
check('无遗留无上下文的 composeAgent(request.agentPreset) 调用', count(patched, 'composeAgent(request.agentPreset)') === 0)
check('select 调用传 this.sessionContextFor(live)', patched.includes('await presets.select(live, target, this.sessionContextFor(live));'))
check('reuseSetup：append 改为 recordSelection（原 append 行不存在）', !patched.includes('agent.session.append("agent-preset/selected", { agentPreset: target })') && patched.includes('presets.recordSelection(agent.session, target)'))
check('scopeFor 改 acquireEffectiveScope 且保留 acquireScope 回退', patched.includes('presets.acquireEffectiveScope({ requestedBaseId: agentPreset, ...ctxInfo })') && patched.includes('return await presets.acquireScope(agentPreset);'))
check('scopeFor 调用传 { sessionId, cwd }', patched.includes('await this.scopeFor(agentPreset, { sessionId, cwd })'))
check('fork 路径 composeAgent 传 { sessionId: childId, cwd: source.header.cwd, workspaceId: workspace.id }',
  patched.includes('this.agents.composeAgent(this.agents.presetForObservation(source), { sessionId: childId, cwd: source.header.cwd, ...workspace?.id === void 0 ? {} : { workspaceId: workspace.id } })')
  && !patched.includes('composeAgent(this.agents.presetForObservation(source))'))
check('全部 composeAgent 调用与原件数量一致，且没有无 ctxInfo 的调用', count(original, 'composeAgent(') === count(patched, 'composeAgent(') && !/composeAgent\((request\.agentPreset|this\.presetForObservation\(observation\)|this\.agents\.presetForObservation\(source\))\)/.test(patched))
check('scopeFor：acquireEffectiveScope 结果映射 key = viewScopeKey（供 skills.list 的 lease.key 使用）', patched.includes('const lease = await presets.acquireEffectiveScope({ requestedBaseId: agentPreset, ...ctxInfo });') && patched.includes('return { ...lease, key: lease.viewScopeKey };'))
console.log(`SUMMARY pass=${pass} fail=${fail}`)
process.exitCode = fail ? 1 : 0
