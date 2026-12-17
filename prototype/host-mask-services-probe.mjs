// 探针 2 前置：在隔离 cordis root 里装载四个真实服务（systemPrompt → tools → commands → skills）
// 目的：确认可实例化、服务名/方法可用；为后续 owner 记录 + 按 session off 过滤做准备。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const MOD = 'file:///D:/DeepSeek%20Harness/resources/app/dsh/node_modules/'
const { Context } = await import(MOD + '@deepseek-ai/cordis/lib/index.js')
const { Loader } = await import(MOD + '@deepseek-ai/cordis-plugin-loader/lib/index.js')
const sp = await import(MOD + '@deepseek-ai/dsh-system-prompt/lib/index.js')
const toolsMod = await import(MOD + '@deepseek-ai/dsh-tools/lib/index.js')
const cmdMod = await import(MOD + '@deepseek-ai/dsh-commands/lib/index.js')
const skillMod = await import(MOD + '@deepseek-ai/dsh-skill/lib/index.js')

let pass = 0, fail = 0
const check = (name, cond, extra) => { const ok = !!cond; pass += ok ? 1 : 0; fail += ok ? 0 : 1; console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' — ' + extra : '')) }

const root = new Context()
const load = async (label, cls, config) => {
  try {
    const f = config === void 0 ? root.plugin(cls) : root.plugin(cls, config)
    await f
    console.log('loaded', label, 'fiber state=', f.state)
    return true
  } catch (e) { console.log('LOAD FAIL', label, String(e && e.message || e).slice(0, 300)); return false }
}

const okSP = await load('systemPrompt', sp.SystemPrompt, { includeHarnessIdentity: false, includeRuntimeContext: true, personaPrefix: '', personaSuffix: '', toolOrder: undefined })
check('SystemPrompt 服务装载', okSP && !!root.get('systemPrompt'))
const okTools = await load('tools', toolsMod.ToolsService, {})
check('ToolsService 装载（依赖 systemPrompt）', okTools && !!root.get('tools'))
const CommandsCls = cmdMod.default
console.log('commands default export typeof:', typeof CommandsCls, CommandsCls && CommandsCls.name)
const okCmd = await load('commands', CommandsCls, {})
check('commands 服务装载', okCmd && !!root.get('commands'))
const okSkill = await load('skills', skillMod.SkillRegistry, {})
check('SkillRegistry 装载', okSkill && !!root.get('skills'))

const has = (svc, names) => names.filter((n) => typeof svc?.[n] === 'function')
check('tools API（register/view/definitions/restrict）', has(root.get('tools'), ['register', 'view', 'definitions', 'restrict']).length === 4, has(root.get('tools'), ['register', 'view', 'definitions', 'restrict']).join(','))
check('systemPrompt API（section/context/variable/tools/suppressRuntimeContext/assemble/refreshContext）', has(root.get('systemPrompt'), ['section', 'context', 'variable', 'tools', 'suppressRuntimeContext', 'assemble', 'refreshContext']).length === 7, has(root.get('systemPrompt'), ['section', 'context', 'variable', 'tools', 'suppressRuntimeContext', 'assemble', 'refreshContext']).join(','))
check('commands API（register/list/find/view）', has(root.get('commands'), ['register', 'list', 'find', 'view']).length === 4, has(root.get('commands'), ['register', 'list', 'find', 'view']).join(','))
check('skills API（registerProvider/register/list/get）', has(root.get('skills'), ['registerProvider', 'register', 'list', 'get']).length === 4, has(root.get('skills'), ['registerProvider', 'register', 'list', 'get']).join(','))

console.log(`SUMMARY pass=${pass} fail=${fail}`)
process.exitCode = fail ? 1 : 0
