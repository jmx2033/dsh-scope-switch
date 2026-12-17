// 把 make-patches 里 3 个 hostOwnerOfCtx 的内核改为沿 fiber.parent.fiber 上溯找 package entry
import fs from 'node:fs'
const f = 'D:/dsh-plugins/dsh-scope-switch/host-patch/make-patches.mjs'
let t = fs.readFileSync(f, 'utf8')
const needle = String.raw`\t\tconst name = ctx?.fiber?.entry?.options?.name;\n\t\treturn typeof name === "string" ? hostPkgName(name) : void 0;`
const repl = String.raw`\t\tlet fiber = ctx?.fiber;\n\t\twhile (fiber !== void 0) {\n\t\t\tconst entry = fiber.entry;\n\t\t\tif (entry !== void 0) {\n\t\t\t\tconst name = entry.options?.name;\n\t\t\t\tif (typeof name === "string") {\n\t\t\t\t\tconst pkg = hostPkgName(name);\n\t\t\t\t\tif (pkg !== void 0) return pkg;\n\t\t\t\t}\n\t\t\t}\n\t\t\tfiber = fiber.parent?.fiber;\n\t\t}\n\t\treturn void 0;`
const parts = t.split(needle)
console.log('occurrences:', parts.length - 1)
t = parts.join(repl)
fs.writeFileSync(f, t)
