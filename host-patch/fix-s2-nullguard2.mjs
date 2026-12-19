import fs from 'node:fs'
const f='host-patch/make-patches.mjs'
let t=fs.readFileSync(f,'utf8')
const reps=[
  // applicableBundles: 在 ledger 前加 null guard，map 加 try/catch + installedSet（从 listBundles 派生）
  { a: "    '  const ctx = this.scopeProfileContext();',\n    '  const ledger = hostScopeBuildLedger(\"dsh\", ctx);',\n    '  return names.map((name) => { const cand = hostScopeBundleCandidate(\"dsh\", ctx, name, ledger); return { bundleKey: name, selected: selected.includes(name), selectedUnknown: unknown, eligible: cand.eligible, reasons: cand.reasons, ownerKeys: cand.ownerKeys, entryIds: cand.entryIds }; });',",
    b: "    '  const ctx = this.scopeProfileContext();',\n    '  if (ctx === null) return [];',\n    '  const installedSet = new Set((Array.isArray((await this.listBundles())) ? await this.listBundles() : []).filter((b) => b && typeof b.name === \"string\" && (b.installed === true || b.availability === \"installation\")).map((b) => b.name));',\n    '  const ledger = hostScopeBuildLedger(\"dsh\", ctx);',\n    '  return names.map((name) => { try { const cand = hostScopeBundleCandidate(\"dsh\", ctx, name, ledger); return { bundleKey: name, selected: selected.includes(name), selectedUnknown: unknown, installed: installedSet.has(name), eligible: cand.eligible, reasons: cand.reasons, ownerKeys: cand.ownerKeys, entryIds: cand.entryIds }; } catch { return { bundleKey: name, selected: false, selectedUnknown: unknown, installed: false, eligible: false, reasons: [\"compat-error\"], ownerKeys: [], entryIds: [] }; } });'," },
  // loadedProvisionalEntryIds: null guard
  { a: "    '  const ctx = this.scopeProfileContext();',\n    '  for (const key of this.scopeCache.keys()) {',",
    b: "    '  const ctx = this.scopeProfileContext();',\n    '  if (ctx === null) return out;',\n    '  for (const key of this.scopeCache.keys()) {'," },
]
for (const {a,b} of reps){ if(!t.includes(a)){console.log('MISS',a.slice(0,60));process.exitCode=1}else{t=t.replace(a,b);console.log('OK')} }
fs.writeFileSync(f,t)
