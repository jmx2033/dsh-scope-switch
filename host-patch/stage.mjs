// 宿主补丁暂存（一次性初始化 + 一致性保护）：
// - original/manifest 已有条目：只校验 sha256 一致、绝不重写；不一致/原件缺失 → 整体 REFUSED exit 2（零修改）
// - 仅对 manifest 无记录且 original 不存在的新文件，才从安装目录复制并追加 manifest 条目
// - 只读 app 目录，不触碰 app.asar；不改运行中的文件
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { APP_DSH as resolveAppDsh, getRoots } from './paths.mjs'

const APP_DSH = resolveAppDsh()
const { HERE: OUT } = getRoots()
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
  'dsh-app-boot/lib/index.js',
  'dsh-plugin-manager/lib/index.js',
]
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')
const mPath = path.join(OUT, 'manifest.json')
let old = null
if (fs.existsSync(mPath)) {
  try { old = JSON.parse(fs.readFileSync(mPath, 'utf8')) }
  catch (e) { console.log('REFUSED: manifest.json invalid: ' + String(e && e.message || e)); process.exit(2) }
}
const oldByRel = new Map((old?.files ?? []).map((f) => [f.rel, f]))
const files = []
let refused = 0, added = 0, kept = 0
for (const rel of FILES) {
  const dst = path.join(OUT, 'original', ...rel.split('/'))
  const src = path.join(APP_DSH, ...rel.split('/'))
  const prev = oldByRel.get(rel)
  if (prev) {
    if (prev.missing) { files.push(prev); kept++; console.log('kept(missing)', rel); continue }
    if (!fs.existsSync(dst)) { refused++; console.log('REFUSED: original missing (manifest has it)', rel); continue }
    const h = sha(fs.readFileSync(dst))
    if (h !== prev.sha256) { refused++; console.log('REFUSED: original differs from manifest', rel, h.slice(0, 10), '!==', String(prev.sha256).slice(0, 10)); continue }
    files.push(prev); kept++; continue
  }
  if (fs.existsSync(dst)) { refused++; console.log('REFUSED: original exists but has no manifest entry', rel); continue }
  if (!fs.existsSync(src)) { files.push({ rel, missing: true }); added++; console.log('MISSING', rel); continue }
  const buf = fs.readFileSync(src)
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  fs.writeFileSync(dst, buf)
  const e = { rel, bytes: buf.length, sha256: sha(buf) }
  files.push(e); added++
  console.log('staged(new)', rel, buf.length, e.sha256.slice(0, 12) + '…')
}
if (refused > 0) {
  console.log(`REFUSED: ${refused} file(s) inconsistent — nothing written; existing original/manifest untouched.`)
  process.exit(2)
}
fs.mkdirSync(OUT, { recursive: true })
if (old === null || added > 0) {
  const m = { createdAt: old?.createdAt ?? new Date().toISOString(), appDsh: old?.appDsh ?? APP_DSH, files }
  fs.writeFileSync(mPath, JSON.stringify(m, null, 2))
  console.log('manifest written:', files.filter((f) => !f.missing).length, '/', FILES.length, '(new=' + added + ' kept=' + kept + ')')
} else {
  console.log('manifest unchanged:', files.filter((f) => !f.missing).length, '/', FILES.length, '(kept=' + kept + ')')
}
