// 统一路径解析（G0 路径可移植化）：所有 host-patch 脚本共用，消除作者机绝对路径硬编码。
// APP_DSH 变量指 .../app/dsh/node_modules/@deepseek-ai 层；成功判据 = <APP_DSH>/dsh-app-boot/lib/index.js 可读。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')            // 插件根
const MANIFEST = path.join(HERE, 'manifest.json')

const ok = (appDsh) => {
  if (typeof appDsh !== 'string' || appDsh === '') return false
  try { return fs.statSync(path.join(appDsh, 'dsh-app-boot', 'lib', 'index.js')).isFile() } catch { return false }
}
const warn = (m) => { try { process.stderr.write('[dsh-scope-switch/paths] ' + m + '\n') } catch {} }

// 自动探测候选（口径一致：候选本身即 @deepseek-ai 层，不再拼 @deepseek-ai）
function candidates() {
  const out = []
  const add = (p) => { if (typeof p === 'string' && p !== '' && !out.includes(p)) out.push(p) }
  // ① 常见安装点（LOCALAPPDATA / USERPROFILE / HOME）
  for (const base of [process.env.LOCALAPPDATA, process.env.USERPROFILE, os.homedir()]) {
    if (!base) continue
    add(path.join(base, 'Programs', 'DeepSeek Harness', 'resources', 'app', 'dsh', 'node_modules', '@deepseek-ai'))
    add(path.join(base, 'AppData', 'Local', 'Programs', 'DeepSeek Harness', 'resources', 'app', 'dsh', 'node_modules', '@deepseek-ai'))
    add(path.join(base, '.dsh', 'node_modules', '@deepseek-ai'))
  }
  // ② 当前工作目录相邻
  add(path.join(process.cwd(), 'resources', 'app', 'dsh', 'node_modules', '@deepseek-ai'))
  // ③ 相对 ROOT 上两级（字面：ROOT/../../resources/app/dsh/node_modules/@deepseek-ai）
  add(path.resolve(ROOT, '..', '..', 'resources', 'app', 'dsh', 'node_modules', '@deepseek-ai'))
  add(path.resolve(ROOT, '..', 'resources', 'app', 'dsh', 'node_modules', '@deepseek-ai'))
  // ④ manifest.appDsh 作为线索候选（rebase 场景即使跳过"信任"，路径本身仍可能是有效线索）
  try { add(JSON.parse(fs.readFileSync(MANIFEST, 'utf8')).appDsh) } catch {}
  // ⑤ 常见非系统盘安装点（D/E 盘 DeepSeek Harness）
  for (const drv of ['D:', 'E:', 'C:']) {
    add(path.join(drv + path.sep, 'DeepSeek Harness', 'resources', 'app', 'dsh', 'node_modules', '@deepseek-ai'))
  }
  return out
}

let cached = null
function resolveAppDsh() {
  if (cached !== null) return cached
  // 1) env（显式指定，最高优先；不满足判据则告警并继续，不硬失败）
  const env = process.env.DSH_APP_DSH
  if (env && ok(env)) return (cached = env)
  if (env) warn('DSH_APP_DSH 指向的目录不满足 <APP_DSH>/dsh-app-boot/lib/index.js 可读，尝试其它来源: ' + env)
  // 2) manifest.appDsh
  let mf = {}
  try { mf = JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) } catch {}
  if (mf.appDsh && ok(mf.appDsh)) return (cached = mf.appDsh)
  if (mf.appDsh) warn('manifest.appDsh 指向的目录本机不可读，回退自动探测: ' + mf.appDsh)
  // 3) 自动探测：取第一个满足判据，多命中告警列出
  const hits = candidates().filter(ok)
  if (hits.length > 1) warn('自动探测命中多个候选，取第一个: ' + hits.join(' | '))
  if (hits.length === 0) throw new Error('无法定位 DSH 宿主 @deepseek-ai 目录：请设置 DSH_APP_DSH 指向 .../app/dsh/node_modules/@deepseek-ai')
  return (cached = hits[0])
}

// rebase 专用：跳过 manifest（升级后 manifest 可能指向旧版本），走 env > 自动探测
export function resolveAppDshNoManifest() {
  const env = process.env.DSH_APP_DSH
  if (env && ok(env)) return env
  if (env) warn('DSH_APP_DSH 不满足判据，尝试自动探测: ' + env)
  const hits = candidates().filter(ok)
  if (hits.length > 1) warn('自动探测命中多个候选，取第一个: ' + hits.join(' | '))
  if (hits.length === 0) throw new Error('无法定位 DSH 宿主 @deepseek-ai 目录：请设置 DSH_APP_DSH')
  return hits[0]
}

function resolveResources() {
  const appDsh = resolveAppDsh()
  // appDsh = .../resources/app/dsh/node_modules/@deepseek-ai → 上 4 级 = resources
  const RES = path.resolve(appDsh, '..', '..', '..', '..')
  const ASAR = path.join(RES, 'app.asar')
  const baks = []
  try {
    for (const name of fs.readdirSync(RES)) {
      if (!/^app\.asar\.bak/.test(name)) continue
      const full = path.join(RES, name)
      try {
        const fd = fs.openSync(full, 'r'); const h = Buffer.alloc(16); fs.readSync(fd, h, 0, 16, 0); fs.closeSync(fd)
        if (h.readUInt32LE(4) > 0) baks.push({ full, mtime: fs.statSync(full).mtimeMs })
      } catch {}
    }
  } catch {}
  if (baks.length === 0) throw new Error('resources 下未找到可读的 app.asar.bak-* 备份')
  baks.sort((a, b) => b.mtime - a.mtime) // mtime 最新优先
  return { RES, ASAR, BAK: baks[0].full, baks: baks.map((b) => b.full) }
}

export const APP_DSH = resolveAppDsh
export const getRoots = () => ({ HERE, ROOT, MANIFEST, DEP_SPEC: 'link:' + ROOT.replace(/\\/g, '/') })
export const getResources = resolveResources
export const pathOk = ok
