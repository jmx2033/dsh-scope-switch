import fs from 'node:fs'
const f='test/host-plugins.test.mjs'
let t=fs.readFileSync(f,'utf8')
const old="listHostPlugins: async () => [{ id: '@local/dsh-xfy-status', label: '@local/dsh-xfy-status', enabled: true }],\n })"
const neu=[
  "listHostPlugins: async () => [{ id: '@local/dsh-xfy-status', label: '@local/dsh-xfy-status', enabled: true }],",
  "candidateRows: async () => [{ id: '@local/dsh-xfy-status', label: '@local/dsh-xfy-status', selected: true, installed: true, provisionalEligible: true, userAllowable: false, eligibleReasons: [], enabled: true }],",
  '})',
].join('\n')
if(!t.includes(old)){console.log('test block not found');process.exit(1)}
t=t.replace(old,neu)
fs.writeFileSync(f,t)
console.log('test candidateRows injected')
