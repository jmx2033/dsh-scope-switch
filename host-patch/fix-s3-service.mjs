import fs from 'node:fs'
const f='lib/index.js'
let lines=fs.readFileSync(f,'utf8').split('\n')
const i=lines.findIndex(l=>l.includes('listHostPlugins: opts.listHostPlugins'))
if(i<0){console.log('not found');process.exit(1)}
lines.splice(i,0,
  '    /** 候选归一层（apply 注入）：/state 与 /allow-bundle 的唯一消费入口，返回统一行（含 userAllowable） */',
  '    candidateRows: opts.candidateRows ?? (async () => []),'
)
fs.writeFileSync(f,lines.join('\n'))
console.log('candidateRows service field inserted at',i+1)
