// 宿主补丁暂存：把待改的安装版 lib 文件复制到 host-patch/original（只读源），记录 sha256/大小，
// 供后续打补丁与回滚。只读 app 目录，不触碰 app.asar；不改运行中的文件。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const APP_DSH = 'D:\\DeepSeek Harness\\resources\\app\\dsh\\node_modules\\@deepseek-ai'
const OUT = path.resolve('host-patch')
const FILES = [
  'dsh-agent-preset-registry/lib/index.js',
  'dsh-scope/lib/index.js',
  'dsh-tools/lib/index.js',
  'dsh-system-prompt/lib/index.js',
  'dsh-skill/lib/index.js',
  'dsh-agent-loop/lib/index.js',
  'dsh-subagent/lib/index.js',
  'dsh-api-session-controller/lib/index.js',
  'dsh-commands/lib/index.js',
]
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')
const manifest = { createdAt: new Date().toISOString(), appDsh: APP_DSH, files: [] }
fs.mkdirSync(path.join(OUT, 'original'), { recursive: true })
for (const rel of FILES) {
  const src = path.join(APP_DSH, ...rel.split('/'))
  if (!fs.existsSync(src)) { console.log('MISSING', rel); manifest.files.push({ rel, missing: true }); continue }
  const buf = fs.readFileSync(src)
  const dst = path.join(OUT, 'original', ...rel.split('/'))
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  fs.writeFileSync(dst, buf)
  manifest.files.push({ rel, bytes: buf.length, sha256: sha(buf) })
  console.log('staged', rel, buf.length, sha(buf).slice(0, 12) + '…')
}
fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2))
console.log('manifest written:', manifest.files.filter((f) => !f.missing).length, '/', FILES.length)


