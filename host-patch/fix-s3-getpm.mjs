import fs from 'node:fs'
const f='lib/index.js'
let lines=fs.readFileSync(f,'utf8').split('\n')
const i=lines.findIndex(l=>l.includes('candidateRows: opts.candidateRows'))
if(i<0){console.log('not found');process.exit(1)}
lines.splice(i,0,'    getPluginManager: opts.getPluginManager ?? (() => undefined),')
fs.writeFileSync(f,lines.join('\n'))
console.log('service getPluginManager field added at',i+1)
