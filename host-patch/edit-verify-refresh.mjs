import fs from 'node:fs'
const vf = 'D:/dsh-plugins/dsh-scope-switch/host-patch/verify-registry.mjs'
let v = fs.readFileSync(vf, 'utf8')
if (!v.includes('refresh-wire')) {
  const block = [
    "// ---- 静态：refresh 接线（refresh-wire） ----",
    "{",
    "  const src = fs.readFileSync(path.join(ROOT, 'patched', 'dsh-agent-preset-registry', 'lib', 'index.js'), 'utf8')",
    "  check('Service.init 订阅 agent-preset/effective-saved → scheduleRefresh', src.includes('ctx.on(\"agent-preset/effective-saved\", () => { void this.scheduleRefresh(); });'))",
    "  check('refreshApplied 逐条 mount（record.sessionCtx）+ 失败 emitApplied ok:false', src.includes('await this.mount(ctx, record.requestedBaseId, record.sessionCtx ?? void 0);') && src.includes('ok: false, appliedVersion: record.configVersion'))",
    "  check('applied 记录含 sessionCtx', src.includes('sessionCtx: sessionCtx ?? null };'))",
    "}",
    "",
  ].join('\n')
  v = v.replace("console.log(`SUMMARY pass=${pass} fail=${fail}`)", block + "console.log(`SUMMARY pass=${pass} fail=${fail}`)")
  fs.writeFileSync(vf, v)
  console.log('OK refresh-wire')
} else console.log('already')
