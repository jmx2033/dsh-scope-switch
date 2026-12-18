// 本插件持久化：ScopeConfig（desired）+ config.lastgood.json + version.hwm + config.lock
// 对应 4/5 设计：schema 校验先于版本分配；hwm 先写；tmp→fsync→rename 提交；锁内读改写；损坏不静默覆盖。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

export const isPlain = (o) => o !== null && typeof o === 'object' && !Array.isArray(o)
const isStrArr = (a) => Array.isArray(a) && a.every((x) => typeof x === 'string')
const validRows = (t) => isPlain(t) && Object.values(t).every((r) => isPlain(r) && isStrArr(r.off) && isStrArr(r.on))
const validHost = (h) => isPlain(h) && validRows(h.workspaces) && validRows(h.sessions)
const canonVal = (v) => Array.isArray(v) ? v.map(canonVal) : isPlain(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonVal(v[k])])) : v
const normHost = (h) => ({ workspaces: h?.workspaces ?? {}, sessions: h?.sessions ?? {} })

export function isValidConfig(x) {
  return isPlain(x) && Number.isInteger(x.version) && x.version >= 1 && validRows(x.workspaces) && validRows(x.sessions) && (x.hostPlugins === undefined || validHost(x.hostPlugins))
}
export function isValidBody(x) {
  return isPlain(x) && validRows(x.workspaces) && validRows(x.sessions) && (x.hostPlugins === undefined || validHost(x.hostPlugins))
}
export function defaultDir(home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')) {
  return path.join(home, 'plugin-scope')
}

const pidAlive = (pid) => { try { if (Number.isInteger(pid)) { process.kill(pid, 0); return true } } catch {} return false }

export class ScopeConfigStore {
  constructor(dir, opts = {}) {
    this.dir = dir
    this.lockWaitMs = opts.lockWaitMs ?? 2000
    this.emit = opts.emit ?? (() => {})
    // seq：进程内单调写序号，与 version 同序（同 #commitLocked 锁内分配），不持久化，重启归 0
    this.#seq = opts.seqStart ?? 0
  }
  get seq() { return this.#seq }
  #seq;
  p(n) { return path.join(this.dir, n) }

  // 'missing' | 'read_error' | 'parse_bad' | 'schema_bad' | 'good'
  classify(name) {
    let txt
    try { txt = fs.readFileSync(this.p(name), 'utf8') } catch (e) { return e && e.code === 'ENOENT' ? 'missing' : 'read_error' }
    let x
    try { x = JSON.parse(txt) } catch { return 'parse_bad' }
    return isValidConfig(x) ? 'good' : 'schema_bad'
  }
  readJson(name) {
    try { return JSON.parse(fs.readFileSync(this.p(name), 'utf8')) } catch { return null }
  }
  readConfig() { const x = this.readJson('config.json'); return isValidConfig(x) ? x : null }
  readLastGood() { const x = this.readJson('config.lastgood.json'); return isValidConfig(x) ? x : null }
  readHwm() { const x = this.readJson('version.hwm'); return x && Number.isInteger(x.hwm) && x.hwm >= 0 ? x.hwm : 0 }
  /** 可解析的有效版本字段（即使 schema 坏，也能取出 version 用于高水位，避免复用版本号） */
  partialVersion(name) {
    const x = this.readJson(name)
    return x && Number.isInteger(x.version) && x.version >= 0 ? x.version : 0
  }
  readState() {
    const desired = this.classify('config.json')
    const lastGood = this.classify('config.lastgood.json')
    const cfg = desired === 'good' ? this.readConfig() : null
    const last = lastGood === 'good' ? this.readLastGood() : null
    const hwm = this.readHwm()
    return {
      desired, lastGood, config: cfg, last, hwm,
      configVersion: cfg?.version ?? 0,
      nextVersion: Math.max(this.partialVersion('config.json'), this.partialVersion('config.lastgood.json'), hwm) + 1,
    }
  }

  #atomic(name, text, failAt) {
    const tmp = this.p(name + '.tmp-' + process.pid + '-' + Math.random().toString(16).slice(2))
    let fd = null
    try {
      if (failAt === 'write') throw new Error('injected write failure')
      fd = fs.openSync(tmp, 'w')
      fs.writeSync(fd, text)
      if (failAt === 'fsync') throw new Error('injected fsync failure')
      fs.fsyncSync(fd)
      fs.closeSync(fd)
      fd = null
      if (failAt === 'rename') throw new Error('injected rename failure')
      fs.renameSync(tmp, this.p(name))
    } catch (e) {
      try { if (fd !== null) fs.closeSync(fd) } catch {}
      try { fs.unlinkSync(tmp) } catch {}
      throw e
    }
  }

  #lock() {
    const p = this.p('config.lock')
    const deadline = Date.now() + this.lockWaitMs
    for (;;) {
      if (Date.now() >= deadline) return { ok: false, error: 'busy: lock timeout', step: 'lock' }
      // 原子发布：先把完整 owner 写进私有临时文件并 fsync，再用 linkSync 原子创建锁文件（EEXIST）。
      // 锁文件一经出现内容就是完整的，不存在「已创建但未初始化」窗口。
      const token = process.pid + '-' + Date.now() + '-' + Math.random().toString(16).slice(2)
      const tmp = this.p('config.lock.publish.' + token)
      try {
        const fd = fs.openSync(tmp, 'w')
        try { fs.writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: Date.now(), token })); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
        try { fs.linkSync(tmp, p) }
        catch (e) {
          try { fs.unlinkSync(tmp) } catch {}
          if (!e || e.code !== 'EEXIST') return { ok: false, error: 'lock publish failed: ' + String(e && e.message || e), step: 'lock' }
          // 锁已存在：只读判定、绝不自动删除别人的锁。
          // 读锁时若是 ENOENT（锁刚被释放）→ 在原 deadline 内重新竞争，不视为损坏。
          if (typeof this.hooks?.onBeforeLockRead === 'function') this.hooks.onBeforeLockRead()
          let txt
          try { txt = fs.readFileSync(p, 'utf8') }
          catch (re) {
            if (re && re.code === 'ENOENT') continue
            return { ok: false, error: 'lock read failed: ' + String(re && re.message || re), step: 'lock_corrupt' }
          }
          let info = null
          try { info = JSON.parse(txt) } catch {}
          const parseOk = isPlain(info) && Number.isInteger(info.pid) && typeof info.token === 'string'
          if (!parseOk) return { ok: false, error: 'lock file unreadable/incomplete — requires explicit forceUnlock()', step: 'lock_corrupt' }
          if (pidAlive(info.pid)) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); continue }
          return { ok: false, error: 'lock held by dead pid ' + info.pid + ' — requires explicit forceUnlock()', step: 'lock_stale' }
        }
        try { fs.unlinkSync(tmp) } catch {}
        return { ok: true, token, release: () => {
          // 只删自己 token 的锁；若已被替换，绝不碰它
          try { const cur = JSON.parse(fs.readFileSync(p, 'utf8')); if (cur && cur.token === token) fs.unlinkSync(p) } catch {}
        } }
      } catch (e) {
        try { fs.unlinkSync(tmp) } catch {}
        return { ok: false, error: 'lock acquire failed: ' + String(e && e.message || e), step: 'lock' }
      }
    }
  }
  /** 仅供测试/诊断：取得锁句柄（含 release）；常规写入请用 save/update/rollback */
  tryLock() { return this.#lock() }
  /** 显式解锁：仅由上层在确认无并发（如 Service.init 启动）时调用；不参与常规取锁路径 */
  forceUnlock() {
    try { fs.unlinkSync(this.p('config.lock')) } catch {}
    try { fs.unlinkSync(this.p('config.lock.reclaim')) } catch {} // 兼容旧版本遗留
    return true
  }

  /** 锁内提交：损坏检查 → body 校验 → 高水位 → hwm → config rename（提交点）。调用方必须持锁。 */
  #commitLocked(body, opts = {}) {
    const desired = this.classify('config.json')
    if (desired === 'read_error') return { saved: false, error: 'desired read error', step: 'read' }
    if ((desired === 'parse_bad' || desired === 'schema_bad') && opts.repair !== true) {
      return { saved: false, error: 'desired corrupt (' + desired + '); explicit repair or rollback required', step: 'corrupt' }
    }
    if (!isValidBody(body)) return { saved: false, error: 'schema invalid', step: 'schema' }
    const hwm = this.readHwm()
    const curVer = this.partialVersion('config.json')
    const lastVer = this.partialVersion('config.lastgood.json')
    const nextVersion = Math.max(curVer, lastVer, hwm) + 1
    if (opts.repair === true && (desired === 'parse_bad' || desired === 'schema_bad')) {
      try { fs.copyFileSync(this.p('config.json'), this.p('config.corrupt-' + Date.now() + '.json')) }
      catch (e) { return { saved: false, error: 'backup corrupt failed: ' + String(e && e.message || e), step: 'backup' } }
    }
    try { this.#atomic('version.hwm', JSON.stringify({ hwm: nextVersion }), opts.failAt === 'hwm' ? 'write' : undefined) }
    catch (e) { return { saved: false, error: 'hwm: ' + String(e && e.message || e), step: 'hwm' } }
    const newCfg = { ...body, version: nextVersion, updatedAt: new Date().toISOString() }
    try { this.#atomic('config.json', JSON.stringify(newCfg), opts.failAt) }
    catch (e) { return { saved: false, error: String(e && e.message || e), step: 'config' } }
    const seq = ++this.#seq
    return { saved: true, version: nextVersion, seq, config: newCfg }
  }

  #emitSaved(version, opts = {}) {
    const ev = {
      type: 'effective-saved',
      target: opts.target ?? null,
      version,
      seq: opts.seq ?? version,
      configVersion: version,
      requestedBaseId: opts.requestedBaseId ?? null,
      requestedSignature: opts.requestedSignature ?? null,
      ...opts.epoch === undefined ? {} : { epoch: opts.epoch },
    }
    try { this.emit(ev) } catch {}
  }

  /** 整份保存（4/5 §1）：锁内校验提交，释放锁后 emit saved */
  save(body, opts = {}) {
    fs.mkdirSync(this.dir, { recursive: true })
    const lock = this.#lock()
    if (!lock.ok) return { saved: false, error: lock.error, step: lock.step ?? 'lock' }
    let out
    try { out = this.#commitLocked(body, opts) } finally { lock.release() }
    if (out.saved && opts.deferEmit !== true) this.#emitSaved(out.version, { ...opts, seq: out.seq })
    return out
  }

  /** 锁内读-改-写：mutator(cur) 返回新 body（避免跨进程丢更新） */
  update(mutator, opts = {}) {
    fs.mkdirSync(this.dir, { recursive: true })
    const lock = this.#lock()
    if (!lock.ok) return { saved: false, error: lock.error, step: lock.step ?? 'lock' }
    let out
    try {
      const desired = this.classify('config.json')
      if (desired !== 'missing' && desired !== 'good') {
        return (out = { saved: false, error: 'desired corrupt (' + desired + '); explicit repair or rollback required', step: 'corrupt' })
      }
      const cur = desired === 'good' ? this.readConfig() : { workspaces: {}, sessions: {} }
      let body
      try { body = mutator({ workspaces: { ...(cur.workspaces ?? {}) }, sessions: { ...(cur.sessions ?? {}) }, hostPlugins: { workspaces: { ...(cur.hostPlugins?.workspaces ?? {}) }, sessions: { ...(cur.hostPlugins?.sessions ?? {}) } } }) }
      catch (e) { return (out = { saved: false, error: String(e && e.message || e), step: 'input' }) }
      out = this.#commitLocked(body, opts)
    } finally { lock.release() }
    if (out.saved && opts.deferEmit !== true) this.#emitSaved(out.version, { ...opts, seq: out.seq })
    return out
  }

  /** lastGood：同一把锁内校验「desired 合法且 version === 当前 desired.version 且不倒退」后提交快照 */
  writeLastGood(cfg) {
    if (!isValidConfig(cfg)) return { ok: false, error: 'invalid lastGood' }
    fs.mkdirSync(this.dir, { recursive: true })
    const lock = this.#lock()
    if (!lock.ok) return { ok: false, error: lock.error, step: lock.step ?? 'lock' }
    try {
      const desired = this.classify('config.json')
      if (desired !== 'good') return { ok: false, error: 'desired not usable (' + desired + ')' }
      const cur = this.readConfig()
      if (cfg.version !== cur.version) return { ok: false, error: 'stale lastGood: version ' + cfg.version + ' != desired ' + cur.version }
      const existing = this.readLastGood()
      if (existing !== null && cfg.version < existing.version) return { ok: false, error: 'stale lastGood: older than existing ' + existing.version }
      try { this.#atomic('config.lastgood.json', JSON.stringify(cfg)); return { ok: true } }
      catch (e) { return { ok: false, error: 'snapshot: ' + String(e && e.message || e) } }
    } finally { lock.release() }
  }

  /** 回滚 = 锁内读 lastGood 并作为新版本提交（desired 损坏时 repair + 备份原件）；返回区分 saved/applied */
  async rollback(applyFn, opts = {}) {
    fs.mkdirSync(this.dir, { recursive: true })
    const lock = this.#lock()
    if (!lock.ok) return { ok: false, saved: false, applied: false, error: lock.error, step: lock.step ?? 'lock' }
    let out
    let last = null
    let prev = null
    try {
      last = this.readLastGood()
      if (!last) return { ok: false, saved: false, applied: false, error: 'no-lastgood' }
      prev = this.readConfig()
      out = this.#commitLocked({ workspaces: last.workspaces, sessions: last.sessions, ...last.hostPlugins === undefined ? {} : { hostPlugins: last.hostPlugins } }, { failAt: opts.failAt, repair: true, target: { kind: 'rollback' }, deferEmit: true })
    } finally { lock.release() }
    if (!out.saved) return { ok: false, saved: false, applied: false, error: out.error }
    let sections = []
    {
      if (prev === null) sections.push('rows', 'hostPlugins')
      else {
        const rowsSame = JSON.stringify(canonVal({ workspaces: prev.workspaces ?? {}, sessions: prev.sessions ?? {} })) === JSON.stringify(canonVal({ workspaces: last.workspaces ?? {}, sessions: last.sessions ?? {} }))
        const hostSame = JSON.stringify(canonVal(normHost(prev.hostPlugins))) === JSON.stringify(canonVal(normHost(last.hostPlugins)))
        if (!rowsSame) sections.push('rows')
        if (!hostSame) sections.push('hostPlugins')
      }
      if (opts.deferEmit !== true) for (const section of sections) this.#emitSaved(out.version, { target: { kind: 'rollback', section }, seq: out.seq, ...opts.epoch === undefined ? {} : { epoch: opts.epoch } })
    }
    let applied = true, applyError
    try {
      const r = applyFn ? await applyFn(out.version) : true
      applied = r === undefined ? true : !!r
      if (!applied) applyError = 'apply returned false'
    } catch (e) { applied = false; applyError = String(e && e.message || e) }
    return { ok: applied, saved: true, applied, version: out.version, seq: out.seq, sections, ...(applyError !== undefined ? { applyError } : {}) }
  }
}



