import fs from 'node:fs'
const f='lib/index.js'
let t=fs.readFileSync(f,'utf8')
const old=[
  'let hostRows;',
  'try {',
  '  const cr = await Promise.resolve(svc.candidateRows?.());',
  '  hostRows = Array.isArray(cr) ? cr : [];',
  '} catch {',
  "  hostRows = [{ id: '__scope-candidates-unavailable__', label: '插件状态不可用', selected: false, installed: false, provisionalEligible: false, userAllowable: false, eligibleReasons: ['scope-candidates-unavailable'] }];",
  '}',
].join('\n')
const neu=[
  'let hostRows;',
  'try {',
  '  const cr = await Promise.resolve(svc.candidateRows?.());',
  '  // 归一层缺省（未注入）时为 []：回退到 listHostPlugins（兼容旧宿主/测试）；非空的归一行直接用',
  '  hostRows = Array.isArray(cr) && cr.length > 0 ? cr : ((await Promise.resolve(svc.listHostPlugins?.() ?? [])) ?? []);',
  '} catch {',
  "  hostRows = [{ id: '__scope-candidates-unavailable__', label: '插件状态不可用', selected: false, installed: false, provisionalEligible: false, userAllowable: false, eligibleReasons: ['scope-candidates-unavailable'] }];",
  '}',
].join('\n')
if(!t.includes(old)){console.log('hostRows block not found');process.exit(1)}
t=t.replace(old,neu)
fs.writeFileSync(f,t)
console.log('hostRows fallback added')
