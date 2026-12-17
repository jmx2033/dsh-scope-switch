// 静态验证 dsh-tools 补丁（view 数组时 own 取首 key；chainLayers 仍传整个 view）
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve('host-patch')
const patched = fs.readFileSync(path.join(ROOT, 'patched', 'dsh-tools', 'lib', 'index.js'), 'utf8')
const original = fs.readFileSync(path.join(ROOT, 'original', 'dsh-tools', 'lib', 'index.js'), 'utf8')
let pass = 0, fail = 0
const check = (name, cond, extra) => { const ok = !!cond; pass += ok ? 1 : 0; fail += ok ? 0 : 1; console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' — ' + extra : '')) }
const count = (s, sub) => s.split(sub).length - 1

check('view(scope)：own = layers.peek(Array.isArray(scope) ? scope[0] : scope)', patched.includes('const own = this.layers.peek(Array.isArray(scope) ? scope[0] : scope);') && count(original, 'const own = this.layers.peek(scope);') === 1)
check('chainLayers 仍传整个 scope（支持数组 view）', patched.includes('const layers = this.layers.chainLayers(scope);') && count(patched, 'this.layers.chainLayers(scope)') === count(original, 'this.layers.chainLayers(scope)'))
check('view() 其余结构不变（inherited/visible/registrations 逻辑计数一致）', count(patched, 'this.layers.global.tools.entries()') === count(original, 'this.layers.global.tools.entries()') && count(patched, 'layers.every((layer) => layer.admits(name))') === count(original, 'layers.every((layer) => layer.admits(name))'))
check('字符数变大（补丁已应用）', patched.length > original.length, `patched=${patched.length} original=${original.length}`)
console.log(`SUMMARY pass=${pass} fail=${fail}`)
process.exitCode = fail ? 1 : 0

