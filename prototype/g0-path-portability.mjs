// G0 假目录验收：构造假 DSH 目录，验证 paths.mjs 在 env 指向下正确定位；apply/make-patches 不因路径错而失败。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'g0-fake-'))
const appDsh = path.join(T, 'resources', 'app', 'dsh', 'node_modules', '@deepseek-ai')
const write = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s) }
write(path.join(appDsh, 'dsh-app-boot', 'lib', 'index.js'), '// fake boot\nmodule.exports={}\n')
write(path.join(appDsh, 'dsh-app-boot', 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-app-boot', dependencies: { '@deepseek-ai/dsh-official-bundles': '1.0.0' } }))
write(path.join(appDsh, 'dsh-official-bundles', 'lib', 'index.js'), 'export const PROTECTED_PLUGINS = new Set(); export { PROTECTED_PLUGINS };\n')
// 最小 asar header：offset 4 处写 headerSize=16（paths.mjs 用 readUInt32LE(4)>0 判据）
const fakeAsar = Buffer.alloc(32); fakeAsar.writeUInt32LE(16, 4)
write(path.join(T, 'resources', 'app.asar.bak-fake'), fakeAsar)

let pass = 0, fail = 0
const check = (n, c, e) => { const ok = !!c; pass += ok ? 1 : 0; fail += ok ? 0 : 1; console.log((ok ? 'PASS' : 'FAIL') + ' ' + n + (e ? ' — ' + e : '')) }

// 1) paths.mjs env 指向假目录
{
  const code = `import { APP_DSH, getResources, pathOk } from ${JSON.stringify('file:///' + path.resolve('host-patch/paths.mjs').replace(/\\/g, '/'))}; const a=APP_DSH(); console.log(JSON.stringify({a,ok:pathOk(a),res:getResources().RES}));`
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd: process.cwd(), env: { ...process.env, DSH_APP_DSH: appDsh }, encoding: 'utf8' })
  const j = JSON.parse(out.trim())
  check('paths.mjs env 指向假 APP_DSH', path.resolve(j.a) === path.resolve(appDsh) && j.ok === true, out.trim())
  check('paths.mjs RES 派生正确（上 4 级）', path.resolve(j.res) === path.resolve(path.join(T, 'resources')), j.res)
}

// 2) apply.mjs dry-run 在假目录不因路径错而失败（预期 STALE-REFUSED，因为假目录文件哈希陌生，但不应报 ENOENT/路径错）
{
  let out = ''
  try {
    out = execFileSync(process.execPath, ['host-patch/apply.mjs'], { cwd: process.cwd(), env: { ...process.env, DSH_APP_DSH: appDsh }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) { out = (e.stdout || '') + (e.stderr || '') }
  const noPathErr = !/ENOENT|cannot resolve|无法定位|MODULE_NOT_FOUND/.test(out)
  const hasStale = /STALE-REFUSED|unknown/.test(out)
  check('apply.mjs 假目录 dry-run 无路径错误（期望 STALE 而非 ENOENT）', noPathErr && hasStale, out.slice(0, 200))
}

// 3) make-patches.mjs 在假目录（Patch11 前置读假 package.json/official-bundles）能生成
{
  let out = ''
  try {
    out = execFileSync(process.execPath, ['host-patch/make-patches.mjs'], { cwd: process.cwd(), env: { ...process.env, DSH_APP_DSH: appDsh }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) { out = (e.stdout || '') + (e.stderr || '') }
  check('make-patches.mjs 假目录生成补丁通（Patch11 前置读假文件）', /patched dsh-app-boot/.test(out) && !/ENOENT|无法定位/.test(out), out.slice(-300))
}

// 4) rebase 真机 dry-run：当前已打补丁状态应判 patched-kept/same，不得 NEW-SOURCE×11（防数据破坏）
{
  let out = ''
  try {
    out = execFileSync(process.execPath, ['host-patch/rebase.mjs'], { cwd: process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) { out = (e.stdout || '') + (e.stderr || '') }
  const newSrc = /NEW-SOURCE=(\d+)/.exec(out)
  check('rebase dry-run 无误判 NEW-SOURCE（当前已打补丁应 0）', newSrc && newSrc[1] === '0', out.slice(-200))
  check('rebase dry-run 识别 patched-kept（ROOT 指向 host-patch 目录）', /patched-kept dsh-app-boot/.test(out), out.slice(0, 200))
}

fs.rmSync(T, { recursive: true, force: true })
console.log(`SUMMARY pass=${pass} fail=${fail}`)
process.exitCode = fail ? 1 : 0
