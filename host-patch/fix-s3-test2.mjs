import fs from 'node:fs'
const f='test/host-plugins.test.mjs'
let lines=fs.readFileSync(f,'utf8').split('\n')
const i=lines.findIndex(l=>l.includes("listHostPlugins: async () => [{ id: '@local/dsh-xfy-status'"))
if(i<0){console.log('not found');process.exit(1)}
lines.splice(i+1,0,"candidateRows: async () => [{ id: '@local/dsh-xfy-status', label: '@local/dsh-xfy-status', selected: true, installed: true, provisionalEligible: true, userAllowable: false, eligibleReasons: [], enabled: true }],")
fs.writeFileSync(f,lines.join('\n'))
console.log('injected at',i+2)
