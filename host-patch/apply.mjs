// 应用/回滚宿主补丁（两阶段：先全量校验 → 再全部备份 → 最后写；任一阶段失败零/不继续写）。
// 操作方向（默认 apply，--restore 回滚）与写入开关（--apply 才写）互相独立：
//   无参数            → apply 方向 dry-run
//   --restore         → restore 方向 dry-run（只记录）
//   --apply           → apply 方向写入
//   --restore --apply → restore 方向写入
// apply 校验：当前目标哈希 ∈ { manifest 原件, patched, deployed-previous.json 记录的上一轮已部署旧补丁 }；否则 STALE-REFUSED。
// restore 校验：original 哈希 == manifest，且当前目标哈希 ∈ { 原件, patched, previous, missing }；否则 STALE-REFUSED。
// 写入：先对所有 willWrite 且当前非原件的目标完成备份（backups/pre-<dir>-<ts>/），全部成功后才开始写目标；备份失败 exit 3、写失败 exit 4。
// 不改 app.asar 本身。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { APP_DSH, getRoots } from './paths.mjs'
import { diagnose } from './doctor.mjs'

const { HERE: ROOT } = getRoots()
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'))
const appDsh = APP_DSH()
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
const patchedFileOf = (rel) => path.join(ROOT, 'patched', ...rel.split('/'))

const plans = []
let refused = 0
for (const f of manifest.files) {
  if (f.missing) continue
  const target = path.join(appDsh, ...f.rel.split('/'))
  const orig = fs.readFileSync(path.join(ROOT, 'original', ...f.rel.split('/')))
  const cur = fs.existsSync(target) ? fs.readFileSync(target) : null
  const curSha = cur ? sha(cur) : 'missing'
  const patchedPath = patchedFileOf(f.rel)
  const hasPatched = fs.existsSync(patchedPath)
  const patchedSha = hasPatched ? sha(fs.readFileSync(patchedPath)) : null
  const prevs = Array.isArray(prevMap[f.rel]) ? prevMap[f.rel] : []
  const isPrev = prevs.includes(curSha)
  if (restore) {
    const origOk = sha(orig) === f.sha256
    if (!origOk) { refused++; plans.push({ line: `restore REFUSED ${f.rel}: original hash mismatch` }); continue }
    if (curSha !== f.sha256 && curSha !== patchedSha && !isPrev && curSha !== 'missing') {
      refused++
      plans.push({ stale: true, line: `restore STALE-REFUSED ${f.rel}: current=${curSha.slice(0, 10)} unknown (not original/patched/previous)` })
      continue
    }
    plans.push({ rel: f.rel, origSha: f.sha256, target, content: orig, willWrite: write && curSha !== f.sha256, line: `restore${write ? ':write' : ':dry'} ${f.rel} origOk=true cur=${curSha.slice(0, 10)} prevMatch=${isPrev}` })
    continue
  }
  if (!hasPatched) { plans.push({ line: `${direction}${write ? ':write' : ':dry'} ${f.rel} skip (no patched file)` }); continue }
  const patched = fs.readFileSync(patchedPath)
  if (curSha !== f.sha256 && curSha !== patchedSha && !isPrev) {
    refused++
    plans.push({ stale: true, line: `${direction} STALE-REFUSED ${f.rel}: current=${curSha.slice(0, 10)} neither original nor patched` })
    continue
  }
  plans.push({ rel: f.rel, origSha: f.sha256, target, content: patched, willWrite: write && curSha !== patchedSha, prevMatch: isPrev, line: `${direction}${write ? ':write' : ':dry'} ${f.rel} origMatch=${curSha === f.sha256} alreadyPatched=${curSha === patchedSha} prevMatch=${isPrev} patchedBytes=${patched.length}` })
}

console.log(`[direction=${direction} write=${write}]`)
// G1 版本锁：写入前诊断（仅 apply 写入方向；restore 走原有校验，不叠版本锁）
if (write && !restore) {
  let dg
  try { dg = diagnose() } catch (e) { console.log('doctor ERR: ' + String(e && e.message || e) + ' — abort'); process.exit(2) }
  console.log(`[doctor] state=${dg.state} version=${dg.version} locked=${dg.versionOk}`)
  if (dg.state === 'UPGRADABLE') {
    console.log('REFUSED: 宿主版本已变（UPGRADABLE）— 必须先 rebase → 人工核对 → make-patches → install；--force-known-foreign 无效。')
    process.exit(2)
  }
  if (dg.state === 'UNKNOWN' && !args.includes('--force-known-foreign')) {
    console.log('REFUSED: 存在陌生哈希（UNKNOWN）— 受控迁移请显式加 --force-known-foreign。')
    process.exit(2)
  }
}
for (const p of plans) console.log(p.line)
if (refused > 0) {
  console.log(`REFUSED: ${refused} file(s) stale/mismatched — nothing written.`)
  process.exit(2)
}
if (!write) console.log('dry-run: no changes.')
if (write) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const toWrite = plans.filter((p) => p.willWrite && p.target !== undefined)
  // 阶段 1：先把所有「当前非 manifest 原件」的目标备份完（任何失败 → 还没有写任何目标）
  const backups = []
  try {
    for (const p of toWrite) {
      if (!fs.existsSync(p.target)) continue
      const curBuf = fs.readFileSync(p.target)
      if (sha(curBuf) === p.origSha) continue
      backups.push({ rel: p.rel, buf: curBuf })
    }
    for (const b of backups) {
      const bk = path.join(ROOT, 'backups', 'pre-' + direction + '-' + stamp, ...b.rel.split('/'))
      fs.mkdirSync(path.dirname(bk), { recursive: true })
      fs.writeFileSync(bk, b.buf)
      console.log('  backup', bk)
    }
  } catch (e) { console.log('backup failed — abort before writing any target:', String(e && e.message || e)); process.exit(3) }
  // 阶段 2：全部写目标
  try {
    for (const p of toWrite) {
      fs.mkdirSync(path.dirname(p.target), { recursive: true })
      fs.writeFileSync(p.target, p.content)
      console.log('  wrote', p.target)
    }
  } catch (e) { console.log('write failed:', String(e && e.message || e)); process.exit(4) }
}
