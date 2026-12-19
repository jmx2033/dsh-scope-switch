import fs from 'node:fs'
const f='host-patch/make-patches.mjs'
let lines=fs.readFileSync(f,'utf8').split('\n')
// 找 applicableBundles 方法里的 ledger 行（唯一）
const li=lines.findIndex(l=>l.includes('const ledger = hostScopeBuildLedger("dsh", ctx)'))
if(li<0){console.log('ledger line not found');process.exit(1)}
console.log('ledger at',li+1)
// 在 ledger 前插 null guard + installedSet（一次 listBundles）
lines.splice(li,0,
  "    '  if (ctx === null) return [];',",
  "    '  const bl = await this.listBundles(); const installedSet = new Set((Array.isArray(bl) ? bl : []).filter((b) => b && typeof b.name === \"string\" && (b.installed === true || b.availability === \"installation\")).map((b) => b.name));',"
)
// 现在 map 行在 li+2
const mi=lines.findIndex(l=>l.includes('return names.map((name) => { const cand = hostScopeBundleCandidate'))
if(mi<0){console.log('map line not found');process.exit(1)}
lines[mi]="    '  return names.map((name) => { try { const cand = hostScopeBundleCandidate(\"dsh\", ctx, name, ledger); return { bundleKey: name, selected: selected.includes(name), selectedUnknown: unknown, installed: installedSet.has(name), eligible: cand.eligible, reasons: cand.reasons, ownerKeys: cand.ownerKeys, entryIds: cand.entryIds }; } catch { return { bundleKey: name, selected: false, selectedUnknown: unknown, installed: false, eligible: false, reasons: [\"compat-error\"], ownerKeys: [], entryIds: [] }; } });',"
console.log('map at',mi+1,'replaced')
// loadedProvisionalEntryIds: 在 'for (const key of this.scopeCache.keys())' 前插 null guard
const fi=lines.findIndex(l=>l.includes('for (const key of this.scopeCache.keys())'))
if(fi<0){console.log('for line not found');process.exit(1)}
lines.splice(fi,0,"    '  if (ctx === null) return out;',")
console.log('null guard inserted before',fi+1)
fs.writeFileSync(f,lines.join('\n'))
