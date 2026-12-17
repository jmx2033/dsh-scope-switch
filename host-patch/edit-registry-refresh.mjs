// 增补：注册表订阅 agent-preset/effective-saved → 已挂载 agent 重新 mount（运行期生效）
import fs from 'node:fs'
const mf = 'D:/dsh-plugins/dsh-scope-switch/host-patch/make-patches.mjs'
let t = fs.readFileSync(mf, 'utf8')
const rep = (a, b, label) => { if (!t.includes(a)) { console.log('MISS', label); process.exitCode = 1; return } t = t.replace(a, b); console.log('OK', label) }

// a) applied 记录存 sessionCtx
rep(String.raw`epochScopeRef: epochScope };`,
    String.raw`epochScopeRef: epochScope, sessionCtx: sessionCtx ?? null };`, 'applied-sessionCtx')

// b) 在 emitApplied 之前插入 refresh 方法
rep(String.raw`\t\temitApplied(payload) {\n\t\t\ttry {`,
    String.raw`\t\tscheduleRefresh() {\n\t\t\tif (this.refreshing !== void 0) return this.refreshing;\n\t\t\tthis.refreshing = Promise.resolve().then(() => this.refreshApplied()).finally(() => { this.refreshing = void 0; });\n\t\t\treturn this.refreshing;\n\t\t}\n\t\tasync refreshApplied() {\n\t\t\tconst entries = [...this.applied.entries()];\n\t\t\tfor (const [ctx, record] of entries) {\n\t\t\t\ttry {\n\t\t\t\t\tif (this.applied.get(ctx) !== record) continue;\n\t\t\t\t\tawait this.mount(ctx, record.requestedBaseId, record.sessionCtx ?? void 0);\n\t\t\t\t} catch (error) {\n\t\t\t\t\tthis.emitApplied({ sessionId: record.sessionCtx?.sessionId, ok: false, appliedVersion: record.configVersion, appliedSignature: record.signature, requestedConfigVersion: 0, requestedSignature: "", reason: String(error && error.message || error) });\n\t\t\t\t}\n\t\t\t}\n\t\t}\n\t\temitApplied(payload) {\n\t\t\ttry {`, 'refresh-methods')

// c) Service.init 订阅 effective-saved
rep(String.raw`\t\tasync [Service.init]() {\n\t\t\tconst ctx = this.owner;\n\t\t\tthis.agentPresetProjectionHandle = await ctx.sessionProjections.register(agentPresetProjectionDefinition);`,
    String.raw`\t\tasync [Service.init]() {\n\t\t\tconst ctx = this.owner;\n\t\t\tctx.on("agent-preset/effective-saved", () => { void this.scheduleRefresh(); });\n\t\t\tthis.agentPresetProjectionHandle = await ctx.sessionProjections.register(agentPresetProjectionDefinition);`, 'init-subscribe')

fs.writeFileSync(mf, t)

// verify-registry：方法存在列表加 scheduleRefresh/refreshApplied
const vf = 'D:/dsh-plugins/dsh-scope-switch/host-patch/verify-registry.mjs'
let v = fs.readFileSync(vf, 'utf8')
v = v.replace("['acquireEffectiveScope', 'resolveEffective', 'ensureVariant', 'commitApplied', 'emitApplied', 'recordSelection']",
  "['acquireEffectiveScope', 'resolveEffective', 'ensureVariant', 'commitApplied', 'emitApplied', 'recordSelection', 'scheduleRefresh', 'refreshApplied']")
fs.writeFileSync(vf, v)
console.log('OK verify-methods')
