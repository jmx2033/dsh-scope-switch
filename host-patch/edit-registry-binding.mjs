// 把 commitApplied 的 agent scope 绑定挪到 ctx.effect 注册成功之后；并补测试与文档
import fs from 'node:fs'
const f = 'D:/dsh-plugins/dsh-scope-switch/host-patch/make-patches.mjs'
let t = fs.readFileSync(f, 'utf8')
const rep = (a, b, label) => { if (!t.includes(a)) { console.log('MISS', label); process.exitCode = 1; return } t = t.replace(a, b); console.log('OK', label) }

// 1) 去掉绑定块（从原位置）
rep(String.raw`\t\t\t\tconst agentKey = scopeOf(ctx);\n\t\t\t\tlet agentRebound = false;\n\t\t\t\tif (agentKey !== void 0) {\n\t\t\t\t\tconst existing = this.agentBindings.get(ctx);\n\t\t\t\t\tif (existing !== void 0) {\n\t\t\t\t\t\texisting.rebind(target.key);\n\t\t\t\t\t\tagentRebound = true;\n\t\t\t\t\t} else this.agentBindings.set(ctx, bindScopeParent(agentKey, target.key));\n\t\t\t\t}\n\t\t\t\ttarget.users++;`,
    String.raw`\t\t\t\ttarget.users++;`, 'remove-bind-before')

// 2) 去掉回滚里的 rebind（已无 rebind 在 effect 之前）
rep(String.raw`\t\t\t\t\tif (agentRebound && prevGen !== void 0) this.agentBindings.get(ctx)?.rebind(prevGen.key);\n`, ``, 'remove-rollback-rebind')

// 3) 在 prevGen 释放之前插入绑定（此时 effect 已注册成功）
rep(String.raw`\t\t\t\tif (prevGen !== void 0) {\n\t\t\t\t\tif (prevGen.users > 0) prevGen.users--;`,
    String.raw`\t\t\t\tconst agentKey = scopeOf(ctx);\n\t\t\t\tif (agentKey !== void 0) {\n\t\t\t\t\tconst existing = this.agentBindings.get(ctx);\n\t\t\t\t\tif (existing !== void 0) existing.rebind(target.key);\n\t\t\t\t\telse this.agentBindings.set(ctx, bindScopeParent(agentKey, target.key));\n\t\t\t\t}\n\t\t\t\tif (prevGen !== void 0) {\n\t\t\t\t\tif (prevGen.users > 0) prevGen.users--;`, 'insert-bind-after')

fs.writeFileSync(f, t)

// 4) verify-registry：在 SUMMARY 前插入“首次 scoped commit 失败”测试
const vf = 'D:/dsh-plugins/dsh-scope-switch/host-patch/verify-registry.mjs'
let v = fs.readFileSync(vf, 'utf8')
const marker = "console.log(`SUMMARY pass=${pass} fail=${fail}`)"
if (!v.includes(marker)) { console.log('MISS summary'); process.exitCode = 1 } else {
  const block = [
    "// ---- 行为：首次 scoped commit 的 ctx.effect 抛错 → 无 applied、users=0、scope 不被绑、agentBindings 无条目 ----",
    "{",
    "  const gg = { key: {}, users: 0, retired: false, mount: { presetId: 'standard' } }",
    "  reg.generations.set(gg.key, gg)",
    "  const scoped2 = scopeMod.createScope(root, {})",
    "  const failing = Object.create(scoped2.ctx)",
    "  failing.effect = () => { throw new Error('effect boom') }",
    "  let threw = false",
    "  try { reg.commitApplied(failing, gg, { requestedBaseId: 'standard', baseId: 'standard', signature: 'x', configVersion: 1 }, void 0, false) } catch { threw = true }",
    "  check('首次 scoped commit effect 抛错 → applied 无、users=0、scope 未绑到 generation、agentBindings 无条目', threw && reg.applied.get(failing) === void 0 && gg.users === 0 && scopeMod.scopeParentOf(scopeMod.scopeOf(failing)) === void 0 && !reg.agentBindings.has(failing))",
    "  await scoped2.dispose()",
    "  reg.generations.delete(gg.key)",
    "}",
    "",
  ].join('\n')
  v = v.replace(marker, block + marker)
  fs.writeFileSync(vf, v)
  console.log('OK verify-test')
}

// 5) 文档 §2.1 同步：agent 长期 scope 绑定到 generation（可 rebind）
const df = 'D:/dsh-plugins/dsh-scope-switch/docs/宿主补丁-Registry-实施设计.md'
let d = fs.readFileSync(df, 'utf8')
const old = '- **agent 长期 scope 不设 parent 到 generation**（每 agent 的 `agentKey` 保持独立 root）；epoch scope：`epochKey = {}`，`createScope(owner, epochKey)` + `bindScopeParent(epochKey, target.key)`（每 epoch 新 key，不复用）。'
const neu = '- **agent 长期 scope 的 parent 绑到当前 generation**（`bindScopeParent(agentKey, target.key)`，切换用返回的 binding `rebind(target.key)`；提交成功后绑定、失败/effect 抛错时未绑定）；`view(agent)` 链 = `[agent, generation]`，所以 tools/`system-prompt`/skill 的现有单 key 调用方即可见 preset 层（view 数组 `[epochKey, agentKey]` 仍保留可用）。epoch scope：`epochKey = {}`，`createScope(owner, epochKey)` + `bindScopeParent(epochKey, target.key)`（每 epoch 新 key，不复用）。'
if (!d.includes(old)) { console.log('MISS doc-2.1'); process.exitCode = 1 } else { d = d.replace(old, neu); fs.writeFileSync(df, d); console.log('OK doc-2.1') }
