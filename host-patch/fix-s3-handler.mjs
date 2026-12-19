import fs from 'node:fs'
const f='lib/index.js'
let lines=fs.readFileSync(f,'utf8').split('\n')
function find(sub){ const i=lines.findIndex(l=>l.includes(sub)); if(i<0) throw new Error('not found: '+sub); return i }

// 1) handler 签名加 deps
let i=find('export function createHttpHandler(svc)')
lines[i]=lines[i].replace('createHttpHandler(svc)', 'createHttpHandler(svc, deps = {})')
console.log('1 handler sig line',i+1)

// 2) host.rows 来源：candidateRows + D 降级行
i=find('const hostRows = (await Promise.resolve(svc.listHostPlugins?.() ?? [])) ?? []')
lines[i]=[
  'let hostRows;',
  'try {',
  '  const cr = await Promise.resolve(svc.candidateRows?.());',
  '  hostRows = Array.isArray(cr) ? cr : [];',
  '} catch {',
  '  hostRows = [{ id: \'__scope-candidates-unavailable__\', label: \'插件状态不可用\', selected: false, installed: false, provisionalEligible: false, userAllowable: false, eligibleReasons: [\'scope-candidates-unavailable\'] }];',
  '}',
].join('\n')
console.log('2 hostRows line',i+1)

// 3) 新增 /allow-bundle 路由：插在 /dropBundleEverywhere 路由之前
i=find("req.method === 'POST' && url.pathname === ROUTE_BASE + '/dropBundleEverywhere'")
const allowRoute=[
  "if (req.method === 'POST' && url.pathname === ROUTE_BASE + '/allow-bundle') {",
  "  const home = typeof deps.getHome === 'function' ? deps.getHome() : null;",
  "  if (typeof home !== 'string' || home === '') return json(res, 400, { error: 'profile-context-unavailable' });",
  "  const body = await readBody(req);",
  "  const name = body && body.name;",
  "  if (typeof name !== 'string' || name === '') return json(res, 400, { error: 'invalid-name' });",
  "  let rows;",
  "  try { rows = await Promise.resolve(svc.candidateRows?.()); } catch { return json(res, 400, { error: 'scope-candidates-unavailable' }); }",
  "  if (!Array.isArray(rows)) return json(res, 400, { error: 'scope-candidates-unavailable' });",
  "  const row = rows.find((r) => r && r.id === name);",
  "  if (!row) return json(res, 400, { error: 'unknown-bundle' });",
  "  if (row.selected === true) return json(res, 400, { error: 'already-selected' });",
  "  if (row.installed !== true) return json(res, 400, { error: 'not-installed' });",
  "  if (row.selectedUnknown === true) return json(res, 400, { error: 'selected-unknown' });",
  "  if (row.userAllowable !== true) return json(res, 400, { error: 'not-user-allowable', reasons: row.eligibleReasons });",
  "  const out = await allowBundle(home, name, deps.logger, svc);",
  "  if (!out.saved) return json(res, out.code ?? 500, { error: out.error });",
  "  return json(res, 200, { saved: true, name, bundles: out.bundles });",
  "}",
  '',
].join('\n')
lines.splice(i,0,allowRoute)
console.log('3 allow route inserted at',i+1)
fs.writeFileSync(f,lines.join('\n'))
