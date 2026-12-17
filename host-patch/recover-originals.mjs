// 恢复 host-patch/original：从 app.asar.bak-scope-20261217 提取 5 个被 stage 覆盖的原件；
// 并确保 manifest 中它们的 sha256 = 原件（核对预期旧 hash）；commands 原件（当前 app 仍为原始）也收入。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const BAK = 'D:\\DeepSeek Harness\\resources\\app.asar.bak-scope-20261217'
const ROOT = 'D:\\dsh-plugins\\dsh-scope-switch\\host-patch'
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')
const fd = fs.openSync(BAK, 'r')
const h16 = Buffer.alloc(16); fs.readSync(fd, h16, 0, 16, 0)
const headerSize = h16.readUInt32LE(4)
const hb = Buffer.alloc(headerSize); fs.readSync(fd, hb, 0, headerSize, 8)
const strLen = hb.readUInt32LE(4)
const header = JSON.parse(hb.subarray(8, 8 + strLen).toString('utf8'))
const readFromAsar = (parts) => {
  let n = header
  for (const p of parts) { if (!n || !n.files || !n.files[p]) throw new Error('asar path missing: ' + parts.join('/')); n = n.files[p] }
  const buf = Buffer.alloc(n.size); fs.readSync(fd, buf, 0, n.size, 8 + headerSize + Number(n.offset)); return buf
}
const EXPECT = {
  'dsh-agent-preset-registry/lib/index.js': '7365e9c7ce84',
  'dsh-scope/lib/index.js': '2829df71d76e',
  'dsh-tools/lib/index.js': 'bf71a6ce1e95',
  'dsh-subagent/lib/index.js': '47837c0cd3cd',
  'dsh-api-session-controller/lib/index.js': 'c6ce8f8014d9',
}
const manifestPath = path.join(ROOT, 'manifest.json')
let manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
const pkgs = ['dsh-agent-preset-registry', 'dsh-scope', 'dsh-tools', 'dsh-subagent', 'dsh-api-session-controller']
for (const pkg of pkgs) {
  const rel = pkg + '/lib/index.js'
  const buf = readFromAsar(['dsh', 'node_modules', '@deepseek-ai', pkg, 'lib', 'index.js'])
  const h = sha(buf)
  if (!h.startsWith(EXPECT[rel])) { console.log('HASH MISMATCH', rel, h.slice(0, 16), 'expected', EXPECT[rel]); process.exitCode = 1; continue }
  const dst = path.join(ROOT, 'original', ...rel.split('/'))
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  fs.writeFileSync(dst, buf)
  const e = manifest.files.find((f) => f.rel === rel)
  if (e) { e.sha256 = h; e.bytes = buf.length; e.missing = false }
  else manifest.files.push({ rel, sha256: h, bytes: buf.length })
  console.log('restored', rel, buf.length, h.slice(0, 12) + '… OK')
}
// commands：当前 app 目录的文件仍为原始（未 patch 过），核 manifest 若有/补
const cmdApp = 'D:\\DeepSeek Harness\\resources\\app\\dsh\\cmd-none'
// 用 original/ 下的 commands（stage 刚从 app 抓的即为原件），只确保 manifest 一致
const cmdRel = 'dsh-commands/lib/index.js'
const cmdOrig = fs.readFileSync(path.join(ROOT, 'original', ...cmdRel.split('/')))
const cmdHash = sha(cmdOrig)
const ce = manifest.files.find((f) => f.rel === cmdRel)
if (ce) { ce.sha256 = cmdHash; ce.bytes = cmdOrig.length; ce.missing = false } else manifest.files.push({ rel: cmdRel, sha256: cmdHash, bytes: cmdOrig.length })
console.log('commands original', cmdOrig.length, cmdHash.slice(0, 12) + '…')
fs.closeSync(fd)
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
console.log('manifest files:', manifest.files.map((f) => f.rel + ':' + String(f.sha256).slice(0, 8)).join(' '))
