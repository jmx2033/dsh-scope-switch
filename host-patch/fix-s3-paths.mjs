import fs from 'node:fs'
const f='lib/index.js'
let t=fs.readFileSync(f,'utf8')
if(!t.includes("node:path")) t=t.replace("import fs from 'node:fs'","import fs from 'node:fs'\nimport { join as pathJoin, dirname as pathDirname } from 'node:path'")
t=t.split('require0_join').join('pathJoin').split('require0_dirname').join('pathDirname')
fs.writeFileSync(f,t)
console.log('path imports + placeholders fixed; has node:path:', t.includes('node:path'))
