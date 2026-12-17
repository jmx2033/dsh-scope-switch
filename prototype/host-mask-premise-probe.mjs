// §8 探针 1：真实 cordis + Loader 起两个 dummy entry，验证「服务方法里的 this.ctx 是否=调用方 ctx」
// 与「ctx.fiber.entry（options.id/name）是否可取」——host 插件作用域屏蔽设计的前提。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const MOD = 'file:///D:/DeepSeek%20Harness/resources/app/dsh/node_modules/'
const { Context, Service } = await import(MOD + '@deepseek-ai/cordis/lib/index.js')
const { Loader } = await import(MOD + '@deepseek-ai/cordis-plugin-loader/lib/index.js')

let pass = 0, fail = 0
const check = (name, cond, extra) => { const ok = !!cond; pass += ok ? 1 : 0; fail += ok ? 0 : 1; console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' — ' + extra : '')) }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'host-mask-probe-'))
for (const n of ['a', 'b']) {
  fs.writeFileSync(path.join(tmp, 'plugin-' + n + '.mjs'), `
export const name = 'probe-plugin-${n}'
export function apply(ctx) {
  const svc = ctx.get('probeSvc')
  svc.register('${n}', ctx)
}
`)
}

const records = []
class ProbeSvc extends Service {
  constructor(ctx) { super(ctx, 'probeSvc') }
  register(tag, callerCtx) {
    records.push({
      tag,
      sameCtx: this.ctx === callerCtx, sameFiber: this.ctx?.fiber === callerCtx?.fiber,
      svcCtxFiberEntryId: this.ctx?.fiber?.entry?.options?.id,
      svcCtxFiberEntryName: this.ctx?.fiber?.entry?.options?.name,
      callerFiberEntryId: callerCtx?.fiber?.entry?.options?.id,
      callerIsRoot: callerCtx === root,
    })
  }
}

const root = new Context()
await root.plugin(ProbeSvc)
await root.plugin(Loader)
const loader = root.get('loader')
check('Loader 服务可用（root.get("loader") 有 create）', !!loader && typeof loader.create === 'function')

const eA = await loader.create({ id: 'pkg-a', name: pathToFileURL(path.join(tmp, 'plugin-a.mjs')).href })
const eB = await loader.create({ id: 'pkg-b', name: pathToFileURL(path.join(tmp, 'plugin-b.mjs')).href })
await new Promise((r) => setTimeout(r, 50))
console.log('entries created:', JSON.stringify({ eA, eB }), '| records:', JSON.stringify(records))
check('两个 dummy 插件都注册成功（A/B 都有记录）', records.length === 2, JSON.stringify(records.map((r) => r.tag)))
const rA = records.find((r) => r.tag === 'a'); const rB = records.find((r) => r.tag === 'b')
if (rA) {
  console.log('NOTE: this.ctx !== callerCtx (sameCtx=false)；owner 依据是 fiber.entry.options.id/name 与调用方一致，不是对象同一性')
  check('A：owner 可取且两方一致：this.ctx.fiber.entry.options.id === 调用方 entry id === pkg-a', rA.svcCtxFiberEntryId === rA.callerFiberEntryId && rA.svcCtxFiberEntryId === 'pkg-a')
  check('B：同上，=== pkg-b', rB !== void 0 && rB.svcCtxFiberEntryId === rB.callerFiberEntryId && rB.svcCtxFiberEntryId === 'pkg-b')
  check('fiber 引用是否相同（仅记录，不作为 owner 断言）', typeof rA.sameFiber === 'boolean', 'sameFiber=' + rA.sameFiber)
  check('this.ctx.fiber.entry.options.id 可取（=== "pkg-a"）', rA.svcCtxFiberEntryId === 'pkg-a', String(rA.svcCtxFiberEntryId))
  check('options.name 为模块 specifier（file URL）', typeof rA.svcCtxFiberEntryName === 'string' && rA.svcCtxFiberEntryName.includes('plugin-a.mjs'), String(rA.svcCtxFiberEntryName))
}
// loader entries 的 entryId 口径
const entries = [...loader.entries()]
console.log('loader.entries count=', entries.length, 'id sample=', entries.slice(0, 3).map((e) => e.id))
check('loader.entries() 恰为 pkg-a、pkg-b（精确集合）', entries.length === 2 && entries.map(e => e.id).sort().join(',') === 'pkg-a,pkg-b', JSON.stringify(entries.map(e => e.id)))
console.log(`SUMMARY pass=${pass} fail=${fail}`)
try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
process.exitCode = fail ? 1 : 0



