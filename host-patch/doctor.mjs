// 宿主补丁兼容性诊断（只读）：四态 CLEAN/PATCHED/UPGRADABLE/UNKNOWN + exit code。
// 供 apply.mjs 接线调用（diagnose()），也可 CLI 独立运行：node host-patch/doctor.mjs
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { APP_DSH, getRoots } from './paths.mjs'

const { HERE: ROOT } = getRoots()
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')

function readJson(p, fallback) { try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return fallback } }

/**
 * 诊断宿主补丁状态。返回 {state, version, versionOk, files:[{rel,status}], unknownRel, exitCode, reasons}
 * 四态互斥优先级：
 *  - UPGRADABLE：宿主版本 ≠ compatibility.appDshVersion 且存在哈希陌生的文件（NEW-SOURCE）
 *  - UNKNOWN：版本一致但存在哈希陌生的文件
 *  - PATCHED：无陌生文件且至少一个文件当前是 patched/previous（已装）
 *  - CLEAN：所有文件当前 == manifest 原件（未装）
 */
export function diagnose() {
  const manifest = readJson(path.join(ROOT, 'manifest.json'), { files: [] })
  const compat = readJson(path.join(ROOT, 'compatibility.json'), {})
  const prevMap = readJson(path.join(ROOT, 'deployed-previous.json'), { files: {} }).files ?? {}
  const appDsh = APP_DSH()
  // 版本来源：APP_DSH 上 2 级 = .../app/dsh/package.json
  const appPkg = path.resolve(appDsh, '..', '..', 'package.json')
  const version = readJson(appPkg, {}).version ?? null
  const versionOk = version === compat.appDshVersion

  const files = []
  let patchedCount = 0
  for (const f of manifest.files ?? []) {
    if (f.missing) continue
    const orig = f.sha256
    const patchedPath = path.join(ROOT, 'patched', ...f.rel.split('/'))
    const patched = fs.existsSync(patchedPath) ? sha(fs.readFileSync(patchedPath)) : null
    const target = path.join(appDsh, ...f.rel.split('/'))
    const cur = fs.existsSync(target) ? sha(fs.readFileSync(target)) : 'missing'
    const prevs = Array.isArray(prevMap[f.rel]) ? prevMap[f.rel] : []
    const known = cur === orig || cur === patched || prevs.includes(cur) || cur === 'missing'
    let status = 'unknown'
    if (cur === orig) status = 'original'
    else if (cur === patched && patched !== null) { status = 'patched'; patchedCount++ }
    else if (prevs.includes(cur)) { status = 'previous'; patchedCount++ }
    else if (cur === 'missing') status = 'missing'
    files.push({ rel: f.rel, status, cur: cur.slice(0, 12) })
  }
  const unknownRel = files.filter((f) => f.status === 'unknown').map((f) => f.rel)
  let state, exitCode, reasons = []
  if (!versionOk && unknownRel.length > 0) {
    state = 'UPGRADABLE'; exitCode = 2
    reasons.push('宿主版本 ' + version + ' ≠ 锁定版本 ' + compat.appDshVersion + '，且有 ' + unknownRel.length + ' 个陌生哈希文件（需先 rebase）')
  } else if (versionOk && unknownRel.length > 0) {
    state = 'UNKNOWN'; exitCode = 2
    reasons.push('宿主版本一致但有 ' + unknownRel.length + ' 个陌生哈希文件（受控迁移可用 --force-known-foreign）')
  } else if (patchedCount > 0) {
    state = 'PATCHED'; exitCode = 0
    reasons.push('已装补丁（patched/previous ' + patchedCount + ' 文件）')
  } else {
    state = 'CLEAN'; exitCode = 0
    reasons.push('未装补丁（全部为原件）')
  }
  return { state, version, versionOk, files, unknownRel, exitCode, reasons, recoveryHint: compat.recoveryHint ?? '' }
}

// CLI 模式：仅当作为主模块运行时打印并 exit（被 import 时不退出）
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'))) {
  try {
    const d = diagnose()
    console.log('[doctor] state=' + d.state + ' version=' + d.version + ' (locked=' + d.versionOk + ')')
    for (const r of d.reasons) console.log('  ' + r)
    for (const f of d.files) console.log('  ' + f.status.padEnd(8) + ' ' + f.rel + ' cur=' + f.cur)
    if (d.unknownRel.length) console.log('  unknown files: ' + d.unknownRel.join(', '))
    process.exit(d.exitCode)
  } catch (e) { console.error('[doctor] ERR: ' + String(e && e.message || e)); process.exit(1) }
}
