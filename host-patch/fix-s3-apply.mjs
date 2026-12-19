import fs from 'node:fs'
const f='lib/index.js'
let lines=fs.readFileSync(f,'utf8').split('\n')
function find(sub,from=0){ const i=lines.findIndex((l,idx)=>idx>=from&&l.includes(sub)); if(i<0) throw new Error('not found: '+sub); return i }

// 1) svc 构造里加 candidateRows + getPluginManager（在 listHostPlugins, 之后）
let i=find('listHostPlugins,', find('const svc = createScopeSwitchService('))
lines.splice(i+1,0,
  'candidateRows: async () => {',
  '  let home = null;',
  '  try { home = ctx.get?.(\'pluginManager\')?.scopeProfileContext?.()?.home ?? ctx.get?.(\'profileContext\')?.home ?? null } catch {}',
  '  if (typeof home !== \'string\' || home === \'\') throw new Error(\'scope-candidates-unavailable\');',
  '  let pm, raw;',
  '  try {',
  '    pm = ctx.get?.(\'pluginManager\');',
  '    if (!pm || typeof pm.scopeCandidates !== \'function\') throw new Error(\'no-api\');',
  '    raw = await pm.scopeCandidates();',
  '  } catch { throw new Error(\'scope-candidates-unavailable\'); }',
  '  if (!Array.isArray(raw)) throw new Error(\'scope-candidates-unavailable\');',
  '  return raw.map((r) => ({',
  '    id: r.bundleKey, label: r.bundleKey,',
  '    selected: r.selected === true, installed: r.installed === true,',
  '    provisionalEligible: r.eligible === true,',
  '    eligibleReasons: Array.isArray(r.reasons) ? r.reasons : [],',
  '    selectedUnknown: r.selectedUnknown === true,',
  '    userAllowable: r.selectedUnknown !== true && r.selected !== true && r.installed === true && Array.isArray(r.reasons) && r.reasons.length === 1 && r.reasons[0] === \'no-user-ack\',',
  '  }));',
  '},',
  'getPluginManager: () => { try { return ctx.get?.(\'pluginManager\') } catch { return undefined } },'
)
console.log('1 candidateRows injected at',i+2)

// 2) handler 用 deps
i=find('const handler = createHttpHandler(svc)')
lines[i]="const handler = createHttpHandler(svc, { getHome: () => { try { return ctx.get?.('profileContext')?.home ?? null } catch { return null } }, logger: ctx.logger })"
console.log('2 handler deps at',i+1)

// 3) 第 5 路由
i=find("ROUTE_BASE + '/state', ROUTE_BASE + '/apply', ROUTE_BASE + '/events', ROUTE_BASE + '/dropBundleEverywhere'")
lines[i]=lines[i].replace("ROUTE_BASE + '/dropBundleEverywhere'", "ROUTE_BASE + '/dropBundleEverywhere', ROUTE_BASE + '/allow-bundle'")
console.log('3 route added at',i+1)
fs.writeFileSync(f,lines.join('\n'))
