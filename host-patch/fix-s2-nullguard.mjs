import fs from 'node:fs'
const f='host-patch/make-patches.mjs'
let t=fs.readFileSync(f,'utf8')
const reps=[
  // scopeOwners: ctx null guard
  ["    '  const ctx = this.scopeProfileContext();',\n    '  const key = String(bundleKey);',",
   "    '  const ctx = this.scopeProfileContext();',\n    '  const key = String(bundleKey);',\n    '  if (ctx === null) return { bundleKey: key, ownerKeys: [], entryIds: [], eligible: false, reasons: [\"profile-context-unavailable\"] };',"],
  // allBundleKeys: ctx null → skip config read
  ["    '  let cfg = null; try { cfg = JSON.parse(readFileSync(join(this.scopeProfileContext().home, \"plugin-scope\", \"config.json\"), \"utf8\")); } catch {}',",
   "    '  const c0 = this.scopeProfileContext(); let cfg = null;',\n    '  if (c0 !== null) { try { cfg = JSON.parse(readFileSync(join(c0.home, \"plugin-scope\", \"config.json\"), \"utf8\")); } catch {} }',"],
  // applicableBundles: ctx null → [] + per-candidate try/catch
  ["    '  const ctx = this.scopeProfileContext();',\n    '  const ledger = hostScopeBuildLedger(\"dsh\", ctx);',\n    '  return names.map((name) => { const cand = hostScopeBundleCandidate(\"dsh\", ctx, name, ledger); return { bundleKey: name, selected: selected.includes(name), selectedUnknown: unknown, eligible: cand.eligible, reasons: cand.reasons, ownerKeys: cand.ownerKeys, entryIds: cand.entryIds }; });',",
   "    '  const ctx = this.scopeProfileContext();',\n    '  if (ctx === null) return [];',\n    '  const ledger = hostScopeBuildLedger(\"dsh\", ctx);',\n    '  return names.map((name) => { try { const cand = hostScopeBundleCandidate(\"dsh\", ctx, name, ledger); return { bundleKey: name, selected: selected.includes(name), selectedUnknown: unknown, installed: (Array.isArray(installedSet) && installedSet.has(name)), eligible: cand.eligible, reasons: cand.reasons, ownerKeys: cand.ownerKeys, entryIds: cand.entryIds }; } catch { return { bundleKey: name, selected: false, selectedUnknown: unknown, installed: false, eligible: false, reasons: [\"compat-error\"], ownerKeys: [], entryIds: [] }; } });',"],
  // loadedProvisionalEntryIds: ctx null → empty
  ["    '  const ctx = this.scopeProfileContext();',\n    '  for (const key of this.scopeCache.keys()) {',",
   "    '  const ctx = this.scopeProfileContext();',\n    '  if (ctx === null) return out;',\n    '  for (const key of this.scopeCache.keys()) {',"],
]
for (const [a,b] of reps){ if(!t.includes(a)){ console.log('MISS',a.slice(0,70)); process.exitCode=1 } else { t=t.replace(a,b); console.log('OK',a.slice(0,50)) } }
fs.writeFileSync(f,t)
