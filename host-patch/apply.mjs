// 应用/回滚宿主补丁（两阶段：先全量校验，全部通过才写；任一 stale/mismatch → exit 2、零写入）。
// 操作方向（默认 apply，--restore 回滚）与写入开关（--apply 才写）互相独立：
//   无参数            → apply 方向 dry-run
//   --restore         → restore 方向 dry-run（只记录）
//   --apply           → apply 方向写入
//   --restore --apply → restore 方向写入
// apply 校验：当前目标文件哈希 == manifest 原始哈希（写）或 == patched（已写）或 == deployed-previous.json 记录的
//             上一轮已部署旧补丁哈希（受控迁移；写前把当前文件备份到 backups/pre-apply-<ts>/）；否则 STALE-REFUSED。
// restore 校验：original 哈希 == manifest。不改 app.asar 本身。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const ROOT = path.resolve('host-patch')
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'))
let prevMap = {}
try {
  const pj = path.join(ROOT, 'deployed-previous.json')
  if (fs.existsSync(pj)) prevMap = JSON.parse(fs.readFileSync(pj, 'utf8')).files ?? {}
} catch (e) { console.error('deployed-previous.json invalid: ' + String(e && e.message || e)); process.exit(2) }
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')
const args = process.argv.slice(2)
const restore = args.includes('--restore')
const write = args.includes('--apply')
const direction = restore ? 'restore' : 'apply'

const plans = []
let refused = 0
for (const f of manifest.files) {
  if (f.missing) continue
  const target = path.join(manifest.appDsh, ...f.rel.split('/'))
  const orig = fs.readFileSync(path.join(ROOT, 'original', ...f.rel.split('/')))
  const cur = fs.existsSync(target) ? fs.readFileSync(target) : null
  const curSha = cur ? sha(cur) : 'missing'
  if (restore) {
    const origOk = sha(orig) === f.sha256
    if (!origOk) { refused++; plans.push({ line: `restore REFUSED ${f.rel}: original hash mismatch` }); continue }
    plans.push({ rel: f.rel, origSha: f.sha256, target, content: orig, willWrite: write && curSha !== f.sha256, line: `restore${write ? ':write' : ':dry'} ${f.rel} origOk=true cur=${curSha.slice(0, 10)}` })
    continue
  }
  const patchedPath = path.join(ROOT, 'patched', ...f.rel.split('/'))
  if (!fs.existsSync(patchedPath)) { plans.push({ line: `${direction}${write ? ':write' : ':dry'} ${f.rel} skip (no patched file)` }); continue }
  const patched = fs.readFileSync(patchedPath)
  const patchedSha = sha(patched)
  const prevs = Array.isArray(prevMap[f.rel]) ? prevMap[f.rel] : []
  const isPrev = prevs.includes(curSha)
  if (curSha !== f.sha256 && curSha !== patchedSha && !isPrev) {
    refused++
    plans.push({ stale: true, line: `${direction} STALE-REFUSED ${f.rel}: current=${curSha.slice(0, 10)} neither original nor patched` })
    continue
  }
  plans.push({ rel: f.rel, origSha: f.sha256, target, content: patched, willWrite: write && curSha !== patchedSha, prevMatch: isPrev, line: `${direction}${write ? ':write' : ':dry'} ${f.rel} origMatch=${curSha === f.sha256} alreadyPatched=${curSha === patchedSha} prevMatch=${isPrev} patchedBytes=${patched.length}` })
}

console.log(`[direction=${direction} write=${write}]`)
for (const p of plans) console.log(p.line)
if (refused > 0) {
  console.log(`REFUSED: ${refused} file(s) stale/mismatched — nothing written.`)
  process.exit(2)
}
if (write) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  for (const p of plans) {
    if (p.willWrite && p.target !== undefined) {
      // 写前备份：当前文件不是 manifest 原件（已打过补丁/旧补丁）→ 存到 backups/pre-<direction>-<ts>/
      try {
        if (fs.existsSync(p.target)) {
          const curBuf = fs.readFileSync(p.target)
          if (sha(curBuf) !== p.origSha) {
            const bk = path.join(ROOT, 'backups', 'pre-' + direction + '-' + stamp, ...p.rel.split('/'))
            fs.mkdirSync(path.dirname(bk), { recursive: true })
            fs.writeFileSync(bk, curBuf)
            console.log('  backup', bk)
          }
        }
      } catch (e) { console.log('  backup failed — abort before writing:', String(e && e.message || e)); process.exit(3) }
      fs.mkdirSync(path.dirname(p.target), { recursive: true })
      fs.writeFileSync(p.target, p.content)
      console.log('  wrote', p.target)
    }
  }
} else console.log('dry-run: no changes.')
