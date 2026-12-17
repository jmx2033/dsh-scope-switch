// 静态验证 dsh-tools 补丁（当前实现：owner 记录 + sessionIdOfScope/hostOffOf + 逐层先过滤再合并 + admit(off) +
// knownNames/restrictableNames 未过滤 + restrict 校验未过滤）
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve('host-patch')
const patched = fs.readFileSync(path.join(ROOT, 'patched', 'dsh-tools', 'lib', 'index.js'), 'utf8')
const original = fs.readFileSync(path.join(ROOT, 'original', 'dsh-tools', 'lib', 'index.js'), 'utf8')
let pass = 0, fail = 0
const check = (name, cond, extra) => { const ok = !!cond; pass += ok ? 1 : 0; fail += ok ? 0 : 1; console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' — ' + extra : '')) }
const count = (s, sub) => s.split(sub).length - 1
const has = (s) => patched.includes(s)

// 旧行为保留：数组 view 自己取首 key，chainLayers 仍传整个 scope
check('view 数组：own = layers.peek(Array.isArray(scope) ? scope[0] : scope)', has('const own = this.layers.peek(Array.isArray(scope) ? scope[0] : scope);'))
check('chainLayers(scope) 调用次数不变', count(patched, 'this.layers.chainLayers(scope)') === count(original, 'this.layers.chainLayers(scope)'), `${count(patched, 'this.layers.chainLayers(scope)')} vs ${count(original, 'this.layers.chainLayers(scope)')}`)
// owner / off 读取
check('view(scope, hostFilter = true) 签名 + hostOffOf(this.ctx, scope)', has('view(scope, hostFilter = true) {') && has('const off = hostFilter === false ? void 0 : hostOffOf(this.ctx, scope);'))
check('owner 上溯含防环（seen）+ fiber.parent?.fiber', has('fiber.parent?.fiber') && has('seen.has(fiber)'))
check('sessionIdOfScope：session.id / sessionId / 数组', has('typeof session.id === "string"') && has('typeof scope.sessionId === "string"') && has('Array.isArray(scope)'))
// R4：known/restrictable 未过滤，effective 逐层先过滤后再合并
check('inheritedAll 仅用于 known/restrictable（unfiltered 全集）', has('for (const [name] of inheritedAll) {') && has('knownNames.add(name);') && has('restrictableNames.add(name);'))
check('effective：先按 masked 过滤再 set（2 处：global + layer loop）', count(patched, 'if (!masked(registration)) effective.set(name, registration);') === 2, String(count(patched, 'if (!masked(registration)) effective.set(name, registration);')))
check('effective 的 admits 检查用 off', has('if (layers.every((layer) => layer.admits(name, off))) {'))
check('own 层注册仍过滤 masked 后直入 visible', has('if (own !== void 0) for (const [name, registration] of own.tools.entries()) {') && has('if (masked(registration)) continue;'))
// register/restrict
check('register 记 hostOwner（owner undefined 时不加字段）', has('...hostOwner === void 0 ? {} : { hostOwner }') && has('const hostOwner = hostOwnerOfCtx(this.ctx);'))
check('restrict：compiled 记 hostOwner + 校验用 view(scope, false).restrictableNames', has('const known = this.view(scope, false).restrictableNames;') && has('const hostOwner = hostOwnerOfCtx(this.ctx);'))
check('ToolLayer.admits(name, off)：跳过 off-owner restriction', has('admits(name, off) {') && has('if (off !== void 0 && filter.hostOwner !== void 0 && off.has(filter.hostOwner)) continue;'))
check('补丁已应用（字符数变大）', patched.length > original.length, `patched=${patched.length} original=${original.length}`)
console.log(`SUMMARY pass=${pass} fail=${fail}`)
process.exitCode = fail ? 1 : 0
