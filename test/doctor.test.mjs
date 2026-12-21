// G1 诊断测试：四态互斥 + exit code + UPGRADABLE 不受 force / UNKNOWN 受 force（后者在 apply 接线层测）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const ROOT = path.resolve('host-patch')
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'))
const compat = JSON.parse(fs.readFileSync(path.join(ROOT, 'compatibility.json'), 'utf8'))

// 构造假宿主目录：每个文件放指定哈希对应的内容（用内容原文不可行，改用写一个标记文件 + 让 diagnose 读到）
// 简化：复制真实 patched/original 内容到假目录的对应 rel，从而控制 curSha。
function makeFake(opts = {}) {
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-'))
  // 模拟真实层级：APP_DSH=.../app/dsh/node_modules/@deepseek-ai，上 2 级 = .../app/dsh（版本文件在此）
  const appDsh = path.join(T, 'app', 'dsh', 'node_modules', '@deepseek-ai')
  const write = (p, buf) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, buf) }
  write(path.join(T, 'app', 'dsh', 'package.json'), JSON.stringify({ version: opts.version ?? compat.appDshVersion }))
  for (const f of manifest.files) {
    if (f.missing) continue
    const target = path.join(appDsh, ...f.rel.split('/'))
    if (opts.mode === 'clean') {
      const o = path.join(ROOT, 'original', ...f.rel.split('/'))
      if (fs.existsSync(o)) write(target, fs.readFileSync(o))
    } else if (opts.mode === 'patched') {
      const p = path.join(ROOT, 'patched', ...f.rel.split('/'))
      const o = path.join(ROOT, 'original', ...f.rel.split('/'))
      // 无 patched 文件的项（如 dsh-agent-loop）保持原件，与真机 patched 状态一致
      if (fs.existsSync(p)) write(target, fs.readFileSync(p))
      else if (fs.existsSync(o)) write(target, fs.readFileSync(o))
    } else {
      write(target, 'FOREIGN-CONTENT-' + f.rel) // 陌生哈希
    }
  }
  return { T, appDsh }
}

function runDoctor(appDsh) {
  let out = '', code = 0
  try { out = execFileSync(process.execPath, ['host-patch/doctor.mjs'], { cwd: process.cwd(), env: { ...process.env, DSH_APP_DSH: appDsh }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
  catch (e) { out = (e.stdout || '') + (e.stderr || ''); code = e.status ?? 1 }
  return { out, code }
}

test('G1-1: CLEAN（全原件）→ state=CLEAN exit=0', () => {
  const { T, appDsh } = makeFake({ mode: 'clean' })
  try { const r = runDoctor(appDsh); assert.match(r.out, /state=CLEAN/); assert.equal(r.code, 0) } finally { fs.rmSync(T, { recursive: true, force: true }) }
})
test('G1-2: PATCHED（全 patched）→ state=PATCHED exit=0', () => {
  const { T, appDsh } = makeFake({ mode: 'patched' })
  try { const r = runDoctor(appDsh); assert.match(r.out, /state=PATCHED/); assert.equal(r.code, 0) } finally { fs.rmSync(T, { recursive: true, force: true }) }
})
test('G1-3: UNKNOWN（版本一致+陌生哈希）→ state=UNKNOWN exit=2', () => {
  const { T, appDsh } = makeFake({ mode: 'foreign' })
  try { const r = runDoctor(appDsh); assert.match(r.out, /state=UNKNOWN/); assert.equal(r.code, 2) } finally { fs.rmSync(T, { recursive: true, force: true }) }
})
test('G1-4: UPGRADABLE（版本变+陌生哈希）→ state=UPGRADABLE exit=2', () => {
  const { T, appDsh } = makeFake({ mode: 'foreign', version: '9.9.9-new' })
  try { const r = runDoctor(appDsh); assert.match(r.out, /state=UPGRADABLE/); assert.equal(r.code, 2) } finally { fs.rmSync(T, { recursive: true, force: true }) }
})

// apply 接线：UPGRADABLE 恒拒绝（force 无效）、UNKNOWN 默认拒绝但 force 放行
function runApply(appDsh, extra = []) {
  let out = '', code = 0
  try { out = execFileSync(process.execPath, ['host-patch/apply.mjs', '--apply', ...extra], { cwd: process.cwd(), env: { ...process.env, DSH_APP_DSH: appDsh }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
  catch (e) { out = (e.stdout || '') + (e.stderr || ''); code = e.status ?? 1 }
  return { out, code }
}

test('G1-5: apply --apply 在 UPGRADABLE 下拒绝（--force-known-foreign 无效）', () => {
  const { T, appDsh } = makeFake({ mode: 'foreign', version: '9.9.9-new' })
  try {
    let r = runApply(appDsh)
    assert.equal(r.code, 2); assert.match(r.out, /UPGRADABLE/)
    r = runApply(appDsh, ['--force-known-foreign'])
    assert.equal(r.code, 2); assert.match(r.out, /UPGRADABLE/)
  } finally { fs.rmSync(T, { recursive: true, force: true }) }
})

test('G1-6: apply --apply 在 UNKNOWN 下默认拒绝，force 放行', () => {
  const { T, appDsh } = makeFake({ mode: 'foreign' })
  const bkRoot = path.join(ROOT, 'backups')
  const before = new Set(fs.existsSync(bkRoot) ? fs.readdirSync(bkRoot) : [])
  try {
    let r = runApply(appDsh)
    assert.equal(r.code, 2); assert.match(r.out, /UNKNOWN/)
    r = runApply(appDsh, ['--force-known-foreign'])
    // force 放行后进入 apply 原有哈希校验（陌生哈希仍会 STALE=2，但不再是 doctor 的 UNKNOWN 拒绝）
    assert.doesNotMatch(r.out, /REFUSED: 存在陌生哈希/)
    assert.match(r.out, /STALE-REFUSED|write/)
  } finally {
    fs.rmSync(T, { recursive: true, force: true })
    // 清理本次 force 测试在 repo backups/ 下产生的目录（只删新增的）
    if (fs.existsSync(bkRoot)) for (const n of fs.readdirSync(bkRoot)) if (!before.has(n)) fs.rmSync(path.join(bkRoot, n), { recursive: true, force: true })
  }
})

test('G1-7: doctor CLI 在含空格路径下正常输出（fileURLToPath 修复）', () => {
  // 复制 doctor 运行所需文件到含空格的临时目录
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor space '))
  const dst = path.join(T, 'host patch')
  fs.mkdirSync(dst, { recursive: true })
  for (const p of ['doctor.mjs', 'paths.mjs', 'manifest.json', 'compatibility.json', 'deployed-previous.json']) {
    fs.copyFileSync(path.join(ROOT, p), path.join(dst, p))
  }
  for (const sub of ['original', 'patched']) {
    const src = path.join(ROOT, sub)
    if (!fs.existsSync(src)) continue
    const dstdir = path.join(dst, sub)
    fs.mkdirSync(dstdir, { recursive: true })
    const copyDir = (s, d) => { for (const e of fs.readdirSync(s, { withFileTypes: true })) { const sp = path.join(s, e.name), dp = path.join(d, e.name); if (e.isDirectory()) { fs.mkdirSync(dp, { recursive: true }); copyDir(sp, dp) } else fs.copyFileSync(sp, dp) } }
    copyDir(src, dstdir)
  }
  try {
    let out = '', code = 0
    try { out = execFileSync(process.execPath, ['doctor.mjs'], { cwd: dst, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
    catch (e) { out = (e.stdout || '') + (e.stderr || ''); code = e.status ?? 1 }
    assert.match(out, /\[doctor\] state=/, '含空格路径下应打印 state，不能静默 exit 0')
    assert.ok([0, 2].includes(code), 'exit 应为有效诊断码 0（PATCHED/CLEAN）或 2（UPGRADABLE/UNKNOWN），部署前后均可；复制的 patched 与 installed 可能因未部署而不一致')
  } finally { fs.rmSync(T, { recursive: true, force: true }) }
})

test('G1-8: 宿主目标文件缺失 → 不判 CLEAN/0（missing 计入 unknownRel）', () => {
  const { T, appDsh } = makeFake({ mode: 'clean' })
  // 删掉一个目标文件制造 missing
  const one = path.join(appDsh, ...manifest.files[0].rel.split('/'))
  try { fs.unlinkSync(one) } catch {}
  try {
    const r = runDoctor(appDsh)
    assert.ok(!/state=CLEAN/.test(r.out))
    assert.equal(r.code, 2)
    assert.match(r.out, /state=UNKNOWN|state=UPGRADABLE/)
    assert.match(r.out, /missing/)
  } finally { fs.rmSync(T, { recursive: true, force: true }) }
})
