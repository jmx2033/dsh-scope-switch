// 加强探针 1 断言（A/B owner、精确 entries、NOTE 措辞）
import fs from 'node:fs'
const f = 'D:/dsh-plugins/dsh-scope-switch/prototype/host-mask-premise-probe.mjs'
let t = fs.readFileSync(f, 'utf8')
const rep = (a, b) => { if (!t.includes(a)) { console.log('MISS', a.slice(0, 50)); process.exitCode = 1; return } t = t.replace(a, b); console.log('OK', a.slice(0, 30)) }
rep('sameCtx: this.ctx === callerCtx,', 'sameCtx: this.ctx === callerCtx, sameFiber: this.ctx?.fiber === callerCtx?.fiber,')
rep("check('两个 dummy 插件都注册成功（records.length===2）'", "check('两个 dummy 插件都注册成功（A/B 都有记录）'")
rep("const rA = records.find((r) => r.tag === 'a')", "const rA = records.find((r) => r.tag === 'a'); const rB = records.find((r) => r.tag === 'b')")
const oldChk = "  check('服务方法里 owner 可取：this.ctx.fiber.entry.options.id === 调用方 entry id（pkg-a）', rA.svcCtxFiberEntryId === rA.callerFiberEntryId && rA.svcCtxFiberEntryId === 'pkg-a')"
const newChk = [
  "  check('A：owner 可取且两方一致：this.ctx.fiber.entry.options.id === 调用方 entry id === pkg-a', rA.svcCtxFiberEntryId === rA.callerFiberEntryId && rA.svcCtxFiberEntryId === 'pkg-a')",
  "  check('B：同上，=== pkg-b', rB !== void 0 && rB.svcCtxFiberEntryId === rB.callerFiberEntryId && rB.svcCtxFiberEntryId === 'pkg-b')",
  "  check('fiber 引用是否相同（仅记录，不作为 owner 断言）', typeof rA.sameFiber === 'boolean', 'sameFiber=' + rA.sameFiber)",
].join('\n')
rep(oldChk, newChk)
rep("  console.log('NOTE: this.ctx !== callerCtx (sameCtx=false)，但 fiber 相同 → this.ctx.fiber.entry === 调用方 entry')",
  "  console.log('NOTE: this.ctx !== callerCtx (sameCtx=false)；owner 依据是 fiber.entry.options.id/name 与调用方一致，不是对象同一性')")
rep("check('loader.entries() 含两个 entry（id 形如 pkg-a/pkg-b 或含分隔）', entries.length >= 2)",
  "check('loader.entries() 恰为 pkg-a、pkg-b（精确集合）', entries.length === 2 && entries.map(e => e.id).sort().join(',') === 'pkg-a,pkg-b', JSON.stringify(entries.map(e => e.id)))")
fs.writeFileSync(f, t)
