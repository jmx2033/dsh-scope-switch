// DSH 升级后的宿主补丁「重基」脚本。
// 使用场景：DeepSeek Harness 升级/重装后 resources/app/dsh 下的 lib 是新版本原件，旧补丁快照失效。
// 行为（默认 dry-run；--apply 才动文件）：
//   1) 逐文件分类：same（与旧 original 相同）/ patched-kept（当前==旧 patched，仍保留旧补丁 → 用归档的旧 original 作基底）/
//      NEW-SOURCE（新版本源码，与旧 original、旧 patched 都不同）/ MISSING
//   2) 没有 NEW-SOURCE → 没检测到 DSH 升级，不重基（退出 0）。有 → 没带 --apply 只报告并退出 0。
//   3) --apply：把旧 original/patched/manifest/deployed-previous 归档到 host-patch/archive/<时间戳>/；
//      用新原件（NEW-SOURCE 取当前安装文件、same 取当前安装文件、patched-kept 取旧 original）重写 original/ 与 manifest.json；
//      inplace 的旧 patched hash 写入 deployed-previous.json（apply 时先备份再迁移）；清空旧 patched/；
//      然后尝试运行 make-patches（若新版本源码改了锚点会如实报错，不静默）。
//   4) 完成后按提示手动：node host-patch/apply.mjs（dry-run）→ 关 DSH → --apply → 重启。
// 测试可用环境变量 DSH_APP_DSH 指向假的安装目录。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { pathToFileURL } from 'node:url'

const APP_DSH = process.env.DSH_APP_DSH || 'D:\\DeepSeek Harness\\resources\\app\\dsh\\node_modules\\@deepseek-ai'
const ROOT = path.resolve('host-patch')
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
const applyMode = process.argv.includes('--apply')
const pOf = (base, rel) => path.join(base, ...rel.split('/'))
const oldManifestPath = path.join(ROOT, 'manifest.json')
let oldManifest = null
if (fs.existsSync(oldManifestPath)) {
  try { oldManifest = JSON.parse(fs.readFileSync(oldManifestPath, 'utf8')) } catch (e) { console.error('REFUSED: manifest.json invalid: ' + String(e && e.message || e)); process.exit(2) }
}

const plan = []
let newSources = 0, inplace = 0, same = 0
for (const rel of FILES) {
  const curPath = pOf(APP_DSH, rel)
  const oldOrigPath = pOf(path.join(ROOT, 'original'), rel)
  const oldPatchedPath = pOf(path.join(ROOT, 'patched'), rel)
  const oh = fs.existsSync(oldOrigPath) ? sha(fs.readFileSync(oldOrigPath)) : null
  const ph = fs.existsSync(oldPatchedPath) ? sha(fs.readFileSync(oldPatchedPath)) : null
  if (!fs.existsSync(curPath)) { plan.push({ rel, kind: 'missing', line: `MISSING      ${rel}` }); continue }
  const cur = fs.readFileSync(curPath)
  const ch = sha(cur)
  if (oh !== null && ch === oh) { same++; plan.push({ rel, kind: 'same', line: `same         ${rel} (installed == old original)` }) }
  else if (ph !== null && ch === ph) { inplace++; plan.push({ rel, kind: 'inplace', ph, line: `patched-kept ${rel} (installed == old patched; new base = archived old original)` }) }
  else { newSources++; plan.push({ rel, kind: 'new', line: `NEW-SOURCE   ${rel} oldOriginal=${oh ? oh.slice(0, 10) : '?'} oldPatched=${ph ? ph.slice(0, 10) : '?'} installed=${ch.slice(0, 10)}` }) }
}
console.log(`[rebase ${applyMode ? '--apply' : 'dry-run'}] appDsh=${APP_DSH}`)
for (const p of plan) console.log(p.line)
console.log(`summary: NEW-SOURCE=${newSources} patched-kept=${inplace} same=${same} missing=${plan.filter((p) => p.kind === 'missing').length}`)

if (newSources === 0) {
  console.log('no NEW-SOURCE detected → no DSH upgrade / nothing to rebase. (Use host-patch/apply.mjs to apply patches normally.)')
  process.exit(0)
}
if (!applyMode) {
  console.log('dry-run: will (with --apply) archive old original/patched/manifest → host-patch/archive/<ts>/, restage originals from above, rerun make-patches, reset deployed-previous.')
  process.exit(0)
}

// 先把需要的旧 original 内容读进内存（归档/覆盖前）
const newOrig = new Map()
for (const p of plan) {
  if (p.kind === 'missing') continue
  if (p.kind === 'inplace') newOrig.set(p.rel, fs.readFileSync(pOf(path.join(ROOT, 'original'), p.rel)))
  else newOrig.set(p.rel, fs.readFileSync(pOf(APP_DSH, p.rel)))
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const archiveDir = path.join(ROOT, 'archive', stamp)
fs.mkdirSync(archiveDir, { recursive: true })
for (const sub of ['original', 'patched']) {
  const src = path.join(ROOT, sub)
  if (fs.existsSync(src)) fs.cpSync(src, path.join(archiveDir, sub), { recursive: true })
}
for (const f of ['manifest.json', 'deployed-previous.json']) {
  const src = path.join(ROOT, f)
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(archiveDir, f))
}
console.log('archived old snapshot →', archiveDir)

fs.rmSync(path.join(ROOT, 'patched'), { recursive: true, force: true })
fs.mkdirSync(path.join(ROOT, 'original'), { recursive: true })
const files = []
for (const p of plan) {
  if (p.kind === 'missing') { files.push({ rel: p.rel, missing: true }); continue }
  const buf = newOrig.get(p.rel)
  const dst = pOf(path.join(ROOT, 'original'), p.rel)
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  fs.writeFileSync(dst, buf)
  files.push({ rel: p.rel, bytes: buf.length, sha256: sha(buf) })
  console.log('restaged', p.rel, buf.length, sha(buf).slice(0, 12) + '…', '(' + p.kind + ')')
}
fs.writeFileSync(oldManifestPath, JSON.stringify({ createdAt: new Date().toISOString(), appDsh: APP_DSH, files }, null, 2))
console.log('manifest rebased:', files.filter((f) => !f.missing).length, '/', FILES.length)

// previous 白名单重置：只保留 patched-kept 文件（当前安装的旧补丁）→ 允许 apply 迁移并先备份
const prevFiles = {}
for (const p of plan) if (p.kind === 'inplace') prevFiles[p.rel] = [p.ph]
fs.writeFileSync(path.join(ROOT, 'deployed-previous.json'), JSON.stringify({
  note: 'rebase 时写入：patched-kept 文件（安装目录仍为旧补丁）的旧 patched hash；apply 时先备份再迁移。',
  files: prevFiles,
}, null, 2))

let mkOk = true, mkErr = ''
try {
  await import(pathToFileURL(path.resolve('host-patch/make-patches.mjs')).href + '?t=' + Date.now())
} catch (e) { mkOk = false; mkErr = String(e && e.message || e) }
if (!mkOk) {
  console.log('make-patches FAILED: ' + mkErr)
  console.log('→ new DSH sources changed the patch anchors; fix host-patch/make-patches.mjs (see error) then rerun make-patches. No apply done.')
  process.exitCode = 1
} else {
  console.log('make-patches OK → next: node host-patch/apply.mjs (dry-run), then close DSH → node host-patch/apply.mjs --apply → restart DSH.')
}
