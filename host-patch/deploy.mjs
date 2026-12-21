// 部署脚本（默认 dry-run；--apply 才写）：desktop profile 声明+链接 → 宿主补丁 apply → app.asar 可逆改名。
// 必须在关闭 DSH 后执行 --apply（app.asar 被占用时改名会失败并报错）。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { getRoots, getResources } from './paths.mjs'
const { HERE, ROOT, DEP_SPEC } = getRoots()
const APPLY = process.argv.includes('--apply')
const PROFILE_DIR = path.join(os.homedir(), '.dsh', 'profiles', 'desktop')
const PKG = path.join(PROFILE_DIR, 'package.json')
const NM_LOCAL = path.join(PROFILE_DIR, 'node_modules', '@local')
const NM_LINK = path.join(NM_LOCAL, 'dsh-scope-switch')
const PLUGIN_SRC = ROOT
let RES = '', ASAR = '', BAK = null
try { const r = getResources(); RES = r.RES; ASAR = r.ASAR; BAK = r.BAK } catch (e) { console.warn('[deploy] resources 定位失败（ dry-run 可继续）: ' + e.message) }
const BACKUP_DIR = path.join(HERE, 'backup')
const PKG_BACKUP = path.join(BACKUP_DIR, 'profile-package.json')
const DEP_NAME = '@local/dsh-scope-switch'

const pkgText = fs.readFileSync(PKG, 'utf8')
const pkg = JSON.parse(pkgText)
const depAdded = !(pkg.dependencies && Object.prototype.hasOwnProperty.call(pkg.dependencies, DEP_NAME))
pkg.dependencies = { ...(pkg.dependencies ?? {}), [DEP_NAME]: DEP_SPEC }
const bundles = pkg.dsh?.profile?.bundles
const bundleAdded = Array.isArray(bundles) && !bundles.includes(DEP_NAME)
if (bundleAdded) bundles.push(DEP_NAME)
else if (!Array.isArray(bundles)) console.log('WARN: dsh.profile.bundles not an array; skip bundles edit')

const linkOk = fs.existsSync(NM_LINK)
let linkTargetOk = false
try { linkTargetOk = linkOk && fs.realpathSync(NM_LINK).toLowerCase() === fs.realpathSync(PLUGIN_SRC).toLowerCase() } catch { linkTargetOk = false }
const linkConflict = linkOk && !linkTargetOk
const backupExists = fs.existsSync(PKG_BACKUP)
let backupOk = true
if (backupExists) { try { const b = JSON.parse(fs.readFileSync(PKG_BACKUP, 'utf8')); backupOk = !!(b && typeof b === 'object' && b.dependencies && typeof b.dependencies === 'object') } catch { backupOk = false } }
const asarExists = fs.existsSync(ASAR)
const bakExists = fs.existsSync(BAK)
console.log(`mode=${APPLY ? 'apply' : 'dry-run'}`)
console.log(`profile: ${PKG}`)
console.log(`  ${DEP_NAME} dependency added=${depAdded} bundle added=${bundleAdded} link exists=${linkOk} linkTargetOk=${linkTargetOk} conflict=${linkConflict} backupExists=${backupExists} backupOk=${backupOk}`)
console.log(`  node_modules link: ${NM_LINK} -> ${PLUGIN_SRC}`)
console.log(`app.asar exists=${asarExists} bak exists=${bakExists} (${BAK})`)
console.log(`  apply: node host-patch/apply.mjs --apply`)

if (!APPLY) { console.log('dry-run: no changes.'); process.exit(linkConflict || !backupOk ? 2 : 0) }
if (linkConflict) { console.error('REFUSED: node_modules link exists but points elsewhere: ' + NM_LINK); process.exit(2) }
if (!backupOk) { console.error('REFUSED: existing profile backup is not valid JSON/object: ' + PKG_BACKUP); process.exit(2) }

// 1. 备份 profile package.json（只备份一次）
fs.mkdirSync(BACKUP_DIR, { recursive: true })
if (!fs.existsSync(PKG_BACKUP)) fs.writeFileSync(PKG_BACKUP, pkgText)
else console.log('backup exists, kept:', PKG_BACKUP)

// 2. 写 profile package.json + 建链接
fs.writeFileSync(PKG, JSON.stringify(pkg, null, 2) + '\n')
fs.mkdirSync(NM_LOCAL, { recursive: true })
if (!linkOk) fs.symlinkSync(PLUGIN_SRC, NM_LINK, 'junction')
console.log('profile updated; link:', linkOk ? 'exists' : 'created')

// 3. 宿主补丁（apply.mjs 校验哈希后写入 manifest 11 个 patched 文件中的实际 10 个；dsh-agent-loop 仅登记无补丁；stale 时 exit 2 → 抛错 → 不改名 app.asar）
try { execFileSync(process.execPath, [path.join(HERE, 'apply.mjs'), '--apply'], { cwd: ROOT, stdio: 'inherit' }) }
catch (e) { console.error('apply.mjs FAILED — aborting; profile link written but app.asar NOT renamed. rollback: node host-patch/rollback.mjs --apply'); process.exit(1) }

// 4. app.asar 改名（可逆）——需 DSH 已关闭
if (asarExists && !bakExists) {
  try { fs.renameSync(ASAR, BAK); console.log('app.asar renamed ->', BAK) }
  catch (e) { console.error('RENAME FAILED (close DSH first):', String(e && e.message || e)); process.exitCode = 1 }
} else if (bakExists) console.log('bak exists: app.asar rename skipped')
else console.log('app.asar absent: skip rename')

console.log('DONE. Restart DSH to verify. rollback: node host-patch/rollback.mjs --apply')
