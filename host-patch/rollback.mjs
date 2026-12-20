// 回滚脚本（默认 dry-run；--apply 才写）：还原 profile package.json + 删插件链接 → 宿主补丁 restore → app.asar.bak 改回。
// 必须在关闭 DSH 后执行 --apply。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { getRoots, getResources } from './paths.mjs'
const { HERE, ROOT } = getRoots()
const APPLY = process.argv.includes('--apply')
const PROFILE_DIR = path.join(os.homedir(), '.dsh', 'profiles', 'desktop')
const PKG = path.join(PROFILE_DIR, 'package.json')
const NM_LINK = path.join(PROFILE_DIR, 'node_modules', '@local', 'dsh-scope-switch')
let RES = '', ASAR = '', BAK = null
try { const r = getResources(); RES = r.RES; ASAR = r.ASAR; BAK = r.BAK } catch (e) { console.warn('[rollback] resources 定位失败（dry-run 可继续）: ' + e.message) }
const PKG_BACKUP = path.join(HERE, 'backup', 'profile-package.json')

console.log(`mode=${APPLY ? 'apply' : 'dry-run'}`)
console.log(`profile backup exists=${fs.existsSync(PKG_BACKUP)} ; link exists=${fs.existsSync(NM_LINK)} ; bak exists=${fs.existsSync(BAK)} ; asar exists=${fs.existsSync(ASAR)}`)
if (!APPLY) {
  console.log('rollback plan: restore profile pkg <- backup; remove link; node host-patch/apply.mjs --restore --apply; rename bak -> app.asar')
  process.exit(0)
}
if (fs.existsSync(PKG_BACKUP)) { fs.writeFileSync(PKG, fs.readFileSync(PKG_BACKUP, 'utf8')); console.log('profile package.json restored') }
else console.log('no profile backup; skip restore')
if (fs.existsSync(NM_LINK)) {
  try { fs.rmdirSync(NM_LINK) } catch { try { fs.unlinkSync(NM_LINK) } catch {} }
  console.log('link removed')
}
execFileSync(process.execPath, [path.join(HERE, 'apply.mjs'), '--restore', '--apply'], { cwd: ROOT, stdio: 'inherit' })
if (fs.existsSync(BAK)) {
  let moved = null
  try {
    if (fs.existsSync(ASAR)) { moved = ASAR + '.replaced-' + Date.now(); fs.renameSync(ASAR, moved) }
    fs.renameSync(BAK, ASAR)
    console.log('app.asar restored from bak'); if (moved !== null) console.log('previous app.asar kept at', moved)
  } catch (e) {
    if (moved !== null) { try { fs.renameSync(moved, ASAR) } catch {} }
    console.error('RESTORE RENAME FAILED (close DSH first):', String(e && e.message || e)); process.exitCode = 1
  }
} else console.log('no app.asar.bak; skip restore')
console.log('ROLLBACK DONE. Restart DSH.')
