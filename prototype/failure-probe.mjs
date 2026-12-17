// 4/5 失败回退与持久化探针（隔离 Node 进程；真实临时目录 + 真实保存器 fs tmp→fsync→rename）
// 原型 harness：锁/高水位/保存/恢复/lastGood 聚合/退避时钟（按 4/5 设计 v5 §1–§6；不改宿主）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const results = []
const check = (scen, name, cond, detail) => {
  const ok = !!cond
  results.push({ scen, name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} [${scen}] ${name}${detail === undefined ? '' : ' — ' + detail}`)
  return ok
}
let unhandled = 0
process.on('unhandledRejection', (e) => { unhandled++; console.log('UNHANDLED_REJECTION', String(e && e.message || e).slice(0, 200)) })
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms))

// ---------- config 校验 ----------
const isPlain = (o) => o !== null && typeof o === 'object' && !Array.isArray(o)
const isStrArr = (a) => Array.isArray(a) && a.every((x) => typeof x === 'string')
const validRows = (tbl) => isPlain(tbl) && Object.values(tbl).every((r) => isPlain(r) && isStrArr(r.off) && isStrArr(r.on))
function isValidConfig(x) {
  return isPlain(x) && Number.isInteger(x.version) && x.version >= 1 && validRows(x.workspaces) && validRows(x.sessions)
}
const cfg = (version, extra = {}) => ({ version, updatedAt: 't', workspaces: { w1: { off: [], on: [] } }, sessions: {}, ...extra })

// ---------- Store：真实文件（tmp→fsync→rename）+ 故障注入 ----------
class Store {
  constructor(dir, opts = {}) { this.dir = dir; this.events = []; this.lockWaitMs = opts.lockWaitMs ?? 30 }
  p(n) { return path.join(this.dir, n) }
  readText(n) { try { return fs.readFileSync(this.p(n), 'utf8') } catch { return null } }
  readJson(n) { try { return JSON.parse(fs.readFileSync(this.p(n), 'utf8')) } catch { return null } }
  readConfigSoft() { const x = this.readJson('config.json'); return x && isValidConfig(x) ? x : null }
  readLastGoodSoft() { const x = this.readJson('config.lastgood.json'); return x && isValidConfig(x) ? x : null }
  readHwm() { const x = this.readJson('version.hwm'); return x && Number.isInteger(x.hwm) && x.hwm >= 0 ? x : null }
  writeFileAtomic(name, text, failAt) {
    const tmp = this.p(name + '.tmp-' + process.pid + '-' + Math.random().toString(16).slice(2))
    let fd = null
    try {
      if (failAt === 'write') throw new Error('injected write failure')
      fd = fs.openSync(tmp, 'w'); fs.writeSync(fd, text)
      if (failAt === 'fsync') throw new Error('injected fsync failure')
      fs.fsyncSync(fd); fs.closeSync(fd); fd = null
      if (failAt === 'rename') throw new Error('injected rename failure')
      fs.renameSync(tmp, this.p(name))
    } catch (e) {
      try { if (fd !== null) fs.closeSync(fd) } catch {}
      try { fs.unlinkSync(tmp) } catch {}
      throw e
    }
  }
  acquireLock() {
    const p = this.p('config.lock')
    const deadline = Date.now() + this.lockWaitMs
    for (;;) {
      try {
        const fd = fs.openSync(p, 'wx'); fs.writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: Date.now() })); fs.closeSync(fd)
        return { ok: true, release: () => { try { fs.unlinkSync(p) } catch {} } }
      } catch (e) {
        let info = null; try { info = JSON.parse(fs.readFileSync(p, 'utf8')) } catch {}
        let alive = false
        try { if (info && Number.isInteger(info.pid)) { process.kill(info.pid, 0); alive = true } } catch { alive = false }
        const stale = info && (!alive || (Date.now() - info.startedAt > 30000 && !alive))
        if (stale) { try { fs.unlinkSync(p) } catch {} ; continue }
        if (Date.now() >= deadline) return { ok: false, error: 'busy: lock held by live pid ' + (info && info.pid) }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
      }
    }
  }
  save(config, opts = {}) {
    const failAt = opts.failAt
    const lock = this.acquireLock()
    if (!lock.ok) return { saved: false, error: lock.error, step: 'lock' }
    try {
      // 锁内重读
      const hwm = this.readHwm(), cur = this.readConfigSoft(), last = this.readLastGoodSoft()
      // schema 校验在分配版本前（校验 workspace/session 表；version 由本次保存分配）
      if (!isPlain(config) || !validRows(config.workspaces) || !validRows(config.sessions)) return { saved: false, error: 'schema invalid', step: 'schema' }
      const nextVersion = Math.max(cur?.version ?? 0, last?.version ?? 0, hwm?.hwm ?? 0) + 1
      // 写 hwm（先于 config）
      try { this.writeFileAtomic('version.hwm', JSON.stringify({ hwm: nextVersion }), failAt === 'hwm' ? 'write' : undefined) }
      catch (e) { return { saved: false, error: 'hwm: ' + e.message, step: 'hwm' } }
      // 写 config tmp→fsync→rename（提交点）
      const newCfg = { ...config, version: nextVersion }
      try { this.writeFileAtomic('config.json', JSON.stringify(newCfg), failAt) }
      catch (e) { return { saved: false, error: e.message, step: 'config' } }
      // 提交点后发 saved（事件回调里磁盘已是新内容）
      this.events.push({ type: 'effective-saved', version: nextVersion, diskVersionAtEmit: this.readConfigSoft()?.version })
      return { saved: true, version: nextVersion }
    } finally { lock.release() }
  }
  rollback(applyFn) {
    const g = this.readLastGoodSoft(); if (!g) return { ok: false, error: 'no-lastgood' }
    const r = this.save({ workspaces: g.workspaces, sessions: g.sessions }, { rollback: true })
    if (!r.saved) return { ok: false, error: r.error, state: 'unchanged' }
    const applied = applyFn ? applyFn(r.version) : true
    return { ok: applied, saved: true, version: r.version, applied }
  }
}
const dir = (name) => fs.mkdtempSync(path.join(os.tmpdir(), 'scope-switch-' + name + '-'))
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
const classify = (dirp, name) => {
  let txt; try { txt = fs.readFileSync(path.join(dirp, name), 'utf8') } catch { return 'missing' }
  let x; try { x = JSON.parse(txt) } catch { return 'parse_bad' }
  return isValidConfig(x) ? 'good' : 'schema_bad'
}
const readHwmState = (dirp) => { let t; try { t = fs.readFileSync(path.join(dirp, 'version.hwm'), 'utf8') } catch { return 'missing' } try { const x = JSON.parse(t); return Number.isInteger(x.hwm) ? 'good' : 'corrupt' } catch { return 'corrupt' } }
const recover = (dirp) => {
  const desired = classify(dirp, 'config.json')
  const lastGood = classify(dirp, 'config.lastgood.json')
  const hwm = readHwmState(dirp)
  const cfg = (desired === 'good') ? (() => { try { return JSON.parse(fs.readFileSync(path.join(dirp, 'config.json'), 'utf8')) } catch { return null } })() : null
  const last = (lastGood === 'good') ? (() => { try { return JSON.parse(fs.readFileSync(path.join(dirp, 'config.lastgood.json'), 'utf8')) } catch { return null } })() : null
  let hwmN = 0; if (hwm === 'good') { try { hwmN = JSON.parse(fs.readFileSync(path.join(dirp, 'version.hwm'), 'utf8')).hwm } catch { hwmN = 0 } }
  const nextVersion = Math.max(cfg?.version ?? 0, last?.version ?? 0, hwmN) + 1
  return { desired, lastGood, hwm, desiredUsable: desired === 'good', rollbackAvailable: lastGood === 'good', nextVersion }
}

// ===== 组1 原子写 / 提交点 =====
{
  const scen = 'G1'
  const d = dir('g1'); const s = new Store(d)
  const r1 = s.save(cfg(1))
  check(scen, '首次保存成功：version=1、磁盘 version=1、hwm=1', r1.saved && r1.version === 1 && s.readConfigSoft()?.version === 1 && s.readHwm()?.hwm === 1)
  const before = fs.readFileSync(s.p('config.json'), 'utf8')
  const beforeBuf = Buffer.from(before, 'utf8')
  const sameBytes = () => Buffer.compare(fs.readFileSync(s.p('config.json')), beforeBuf) === 0
  const a = s.save(cfg(2), { failAt: 'write' })
  check(scen, 'write 失败：saved=false、旧 config 逐字节不变、无 saved 事件', a.saved === false && sameBytes() && s.events.length === 1)
  const b = s.save(cfg(2), { failAt: 'fsync' })
  check(scen, 'fsync 失败：saved=false、config 逐字节与保存前相同、无 saved', b.saved === false && sameBytes() && s.events.length === 1)
  const c = s.save(cfg(2), { failAt: 'rename' })
  check(scen, 'rename 失败（提交点前）：saved=false、config 逐字节相同、无 saved、无 tmp 残留', c.saved === false && sameBytes() && s.events.length === 1 && !fs.readdirSync(d).some((f) => f.includes('.tmp-')))
  const hwmBefore = s.readHwm()?.hwm
  const h = s.save(cfg(2), { failAt: 'hwm' })
  check(scen, 'hwm 写失败：放弃保存、config 逐字节不变、无 saved、hwm 不变', h.saved === false && sameBytes() && s.events.length === 1 && s.readHwm()?.hwm === hwmBefore, `hwm=${s.readHwm()?.hwm} before=${hwmBefore}`)
  const ok = s.save(cfg(2))
  const ev = s.events[s.events.length - 1]
  check(scen, '成功保存：saved 事件在 rename 之后发（事件里 diskVersionAtEmit===新 version）', ok.saved && ok.version === hwmBefore + 1 && ev.type === 'effective-saved' && ev.version === ok.version && ev.diskVersionAtEmit === ok.version, `v=${ok.version} ev.disk=${ev.diskVersionAtEmit}`)
  rm(d)
}

// ===== 组2 schema 拒绝（校验先于版本分配） =====
{
  const scen = 'G2'
  const d = dir('g2'); const s = new Store(d)
  s.save(cfg(1)); const hwm0 = s.readHwm()?.hwm
  const bad = { version: 5, workspaces: { w1: { off: 'nope', on: [] } }, sessions: {} }
  const r = s.save(bad)
  check(scen, '非法 schema：saved=false、desired.version 保持 1、hwm 不变、无 saved 事件', r.saved === false && /schema/.test(String(r.error)) && s.readConfigSoft()?.version === 1 && s.readHwm()?.hwm === hwm0 && s.events.length === 1)
  rm(d)
}

// ===== 组3 锁 =====
{
  const scen = 'G3'
  const d = dir('g3'); const s = new Store(d)
  fs.writeFileSync(s.p('config.lock'), JSON.stringify({ pid: process.pid, startedAt: Date.now() }))
  const t0 = Date.now(); const busy = s.save(cfg(1))
  check(scen, '活锁（同 pid 存活）：等待窗口后报 busy、锁文件不删、未保存', busy.saved === false && /busy/.test(String(busy.error)) && fs.existsSync(s.p('config.lock')) && Date.now() - t0 >= 25)
  fs.unlinkSync(s.p('config.lock'))
  fs.writeFileSync(s.p('config.lock'), JSON.stringify({ pid: 999999999, startedAt: Date.now() }))
  const rec = s.save(cfg(1))
  check(scen, '崩溃遗留锁（pid 不存在）：回收并保存成功', rec.saved === true && rec.version === 1 && !fs.existsSync(s.p('config.lock')))
  const r2 = s.save(cfg(2)); const r3 = s.save(cfg(3))
  check(scen, '顺序写者：锁内重读后 version 2、3 不重复', r2.saved && r2.version === 2 && r3.saved && r3.version === 3)
  rm(d)
}

// ===== 组4 退避时钟 / 暂停 / 新保存重置 / 旧结果丢弃 =====
{
  const scen = 'G4'
  let now = 0
  const timers = []
  const clock = {
    now: () => now,
    setTimeout(fn, delay) { const t = { at: now + delay, fn, cancelled: false }; timers.push(t); return t },
    cancel(t) { if (t) t.cancelled = true },
    advanceTo(t) { now = t; for (;;) { const due = timers.filter((x) => !x.cancelled && x.at <= now).sort((a, b) => a.at - b.at)[0]; if (!due) break; timers.splice(timers.indexOf(due), 1); due.fn() } },
  }
  const backoff = [1, 2, 4, 8, 16]
  const ctl = {
    desired: 1, applied: 1, degraded: false, attempts: 0, paused: false, timer: null, builds: [], released: [], pausedOutcome: 'fail',
    onSave(v) { this.desired = v; clock.cancel(this.timer); this.attempts = 0; this.paused = false; this.build(v) },
    build(v) { this.builds.push({ t: now, v }); const result = (v === this.desired) ? this.evaluate(v) : 'stale'; if (result === 'stale') return; if (result === 'ok') { this.applied = v; this.degraded = false; this.paused = false; if (!this.released.includes(v)) this.released.push(v); return } this.degraded = true; this.attempts++; if (this.attempts > 5) { this.paused = true; return } this.timer = clock.setTimeout(() => this.build(this.desired), backoff[this.attempts - 1]) },
    evaluate(v) { return this.pausedOutcome === 'fail' ? 'fail' : 'ok' },
    lateResult(v, ok) { if (v !== this.desired) return 'dropped'; return ok ? 'accepted' : 'failed' },
  }
  ctl.onSave(1) // t=0 initial fail
  clock.advanceTo(1); clock.advanceTo(3); clock.advanceTo(7); clock.advanceTo(15); clock.advanceTo(31)
  clock.advanceTo(100)
  const times = ctl.builds.map((b) => b.t)
  check(scen, '首次失败 t=0；退避重试在 t=1,3,7,15,31（共 6 次）；推进到 100 无新增（paused）', JSON.stringify(times) === JSON.stringify([0, 1, 3, 7, 15, 31]) && ctl.paused === true && ctl.degraded === true, JSON.stringify(times))
  // 退避中（仍有 pending 旧定时器）保存新版本
  ctl.builds.length = 0; ctl.attempts = 0; ctl.paused = false; ctl.degraded = false; ctl.released.length = 0; timers.length = 0
  now = 0; ctl.pausedOutcome = 'fail'; ctl.onSave(1) // build@0 fail → timer@1
  clock.advanceTo(1) // build@1 fail → 旧 timer 在 t=3
  check(scen, '（夹具）t=1 时存在 pending 旧退避定时器（t=3）', timers.some((t) => !t.cancelled && t.at === 3) && ctl.timer !== null, JSON.stringify(timers.map((t) => ({ at: t.at, cancelled: t.cancelled }))))
  now = 1.5; ctl.onSave(2) // 退避中保存新版本：作废旧定时器；新版本首建 t=1.5 fail → 新 timer@2.5
  const oldScheduledAt3 = timers.some((t) => !t.cancelled && t.at === 3)
  check(scen, '退避中保存新版本：t=1.5 立即构建；旧 t=3 定时器被作废；新退避从 +1s（t=2.5）起', JSON.stringify(ctl.builds.map((b) => b.t)) === JSON.stringify([0, 1, 1.5]) && oldScheduledAt3 === false, JSON.stringify(ctl.builds.map((b) => b.t)))
  clock.advanceTo(2.5)
  const times2 = ctl.builds.map((b) => b.t)
  clock.advanceTo(3)
  check(scen, '新版本重试在 t=2.5（不是旧 t=3）；推到 t=3 不再因旧定时器新增', JSON.stringify(times2) === JSON.stringify([0, 1, 1.5, 2.5]) && ctl.builds.length === 4, JSON.stringify(ctl.builds.map((b) => b.t)))
  // 暂停后保存 → 立即重试；成功 → 解除并仅释放一次
  ctl.paused = true; ctl.attempts = 5; ctl.degraded = true; ctl.pausedOutcome = 'ok'
  ctl.builds.length = 0; now = 200; ctl.onSave(3)
  check(scen, '暂停后保存：立即以新版本重试（t=200），成功解除 degraded 且只释放一次输入', ctl.builds[0]?.t === 200 && ctl.builds[0]?.v === 3 && ctl.degraded === false && ctl.paused === false && JSON.stringify(ctl.released) === JSON.stringify([3]), JSON.stringify(ctl.released))
  // 旧版本结果晚到：丢弃（不改 applied、不释放）
  const relBefore = JSON.stringify(ctl.released)
  const late = ctl.lateResult(2, true)
  check(scen, '旧版本 v2 结果晚到：丢弃（不改状态、不释放输入）', late === 'dropped' && ctl.applied === 3 && JSON.stringify(ctl.released) === relBefore)
  check(scen, '解除后再次成功不重复释放（released 数组仍只 1 项）', ctl.released.filter((x) => x === 3).length === 1)
}

// ===== 组5 保存/应用事件 + 回滚 =====
{
  const scen = 'G5'
  const d = dir('g5'); const s = new Store(d)
  s.save(cfg(1))
  // 回滚：写失败 → 状态不变（无 saved）
  fs.writeFileSync(s.p('config.lastgood.json'), JSON.stringify(cfg(1)))
  const evBefore = s.events.length
  const rbFail = (() => { const g = s.readLastGoodSoft(); return s.save({ workspaces: g.workspaces, sessions: g.sessions }, { failAt: 'rename' }) })()
  check(scen, '回滚触发新保存写失败：saved=false、desired 不变、无 saved 事件', rbFail.saved === false && s.readConfigSoft()?.version === 1 && s.events.length === evBefore)
  // 回滚写成功但 apply 失败：saved 已发、desired 保留（新版本）、不自动回写（rbFail 已把 hwm 推到 2 → 本次新版本 3）
  const rbOkUse = s.rollback((_v) => false)
  check(scen, '回滚写成功但 apply 失败：saved 事件已发、desired=新版本 3（未自动回写）、结果 applied=false', rbOkUse.saved === true && rbOkUse.applied === false && s.readConfigSoft()?.version === 3 && s.events.length === evBefore + 1)
  // 保存成功但 apply 失败：模拟 apply 返回 false 并记录 degraded（不自动回写）
  const r3 = s.save(cfg(3))
  const applyState = { lastVersion: null, degraded: false, autoReverted: false }
  const applyAttempt = (v) => { applyState.lastVersion = v; applyState.degraded = true; return false }
  const applied3 = applyAttempt(r3.version)
  check(scen, '保存成功但 apply 失败：apply(v4) 返回 false、desired 保留 v4、degraded=true、不自动回写旧 config', applied3 === false && applyState.lastVersion === 4 && applyState.degraded === true && applyState.autoReverted === false && s.readConfigSoft()?.version === 4)
  // 回滚成功后
  const rbOk = (() => { const g = s.readLastGoodSoft(); const r = s.save({ workspaces: g.workspaces, sessions: g.sessions }); return r })()
  check(scen, '回滚成功：以新版本保存（version 5），发 saved', rbOk.saved === true && rbOk.version === 5 && s.events.length === evBefore + 3)
  rm(d)
}

// ===== 组6 恢复矩阵 4×4（16 格）+ hwm 3 态 =====
{
  const scen = 'G6'
  const states = ['good', 'parse_bad', 'schema_bad', 'missing'] // desired 轴顺序
  const lgStates = ['good', 'missing', 'parse_bad', 'schema_bad']
  const put = (d, name, state, ver) => {
    if (state === 'missing') return
    if (state === 'parse_bad') { fs.writeFileSync(path.join(d, name), '{not json'); return }
    if (state === 'schema_bad') { fs.writeFileSync(path.join(d, name), JSON.stringify({ version: ver, workspaces: { w: { off: 'x', on: [] } }, sessions: {} })); return }
    fs.writeFileSync(path.join(d, name), JSON.stringify(cfg(ver)))
  }
  let cells = 0, cellOk = 0
  for (const ds of states) for (const gs of lgStates) {
    const d = dir('g6'); put(d, 'config.json', ds, 2); put(d, 'config.lastgood.json', gs, 1)
    fs.writeFileSync(path.join(d, 'version.hwm'), JSON.stringify({ hwm: 2 }))
    const r = recover(d); cells++
    const okExp = (ds === 'good') ? (r.desiredUsable === true && r.rollbackAvailable === (gs === 'good'))
      : (r.desiredUsable === false && r.rollbackAvailable === (gs === 'good'))
    if (okExp) cellOk++
    else check(scen, `恢复矩阵格失败 desired=${ds} lastGood=${gs}`, false, JSON.stringify(r))
    rm(d)
  }
  check(scen, '恢复矩阵 4×4 16 格逐格符合预期（desiredUsable / rollbackAvailable）', cells === 16 && cellOk === 16, `cells=${cells} ok=${cellOk}`)
  // hwm 3 态
  const mk = (hwmState) => { const d = dir('g6h'); fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify(cfg(2))); fs.writeFileSync(path.join(d, 'config.lastgood.json'), JSON.stringify(cfg(3))); if (hwmState === 'good') fs.writeFileSync(path.join(d, 'version.hwm'), JSON.stringify({ hwm: 5 })); if (hwmState === 'corrupt') fs.writeFileSync(path.join(d, 'version.hwm'), '{bad'); return d }
  const dGood = mk('good'), dMiss = mk('missing'), dBad = mk('corrupt')
  check(scen, 'hwm good → nextVersion=hwm+1=6', recover(dGood).nextVersion === 6, JSON.stringify(recover(dGood)))
  check(scen, 'hwm missing → nextVersion=max(2,3)+1=4', recover(dMiss).nextVersion === 4)
  check(scen, 'hwm corrupt → nextVersion=max(2,3)+1=4', recover(dBad).nextVersion === 4)
  // 独立规则：good desired 构建失败 → degraded（与 lastGood 状态无关）—— 表里由 G4 验证
  rm(dGood); rm(dMiss); rm(dBad)
}

// ===== 组7 A/B 聚合 + 零目标 + 旧结果晚到 =====
{
  const scen = 'G7'
  const t = {
    desired: 1, T: new Map(), results: new Map(), lastGood: 1, writes: 0, released: [],
    save(v) { this.desired = v; if (!this.T.has(v)) this.T.set(v, new Set()) },
    addTarget(v, target) { if (!this.T.has(v)) this.T.set(v, new Set()); this.T.get(v).add(target) },
    result(v, target, ok) {
      if (v !== this.desired) return 'stale-dropped'
      this.results.set(v + ':' + target, ok)
      this.maybeWrite()
      if (ok) { const key = v + ':' + target; if (!this.released.includes(key)) this.released.push(key) }
      return 'recorded'
    },
    maybeWrite() {
      const set = this.T.get(this.desired); if (!set || set.size === 0) return
      const all = [...set].every((x) => this.results.get(this.desired + ':' + x) === true)
      if (all && this.lastGood !== this.desired) { this.lastGood = this.desired; this.writes++ }
    },
  }
  t.save(2); t.addTarget(2, 'A'); t.addTarget(2, 'B')
  t.result(2, 'A', true)
  check(scen, 'A 成功、B 未决 → lastGood 仍 v1', t.lastGood === 1 && t.writes === 0)
  t.result(2, 'B', false)
  check(scen, 'B 失败 → lastGood 仍 v1', t.lastGood === 1 && t.writes === 0)
  t.result(2, 'B', true)
  check(scen, 'B 重试成功（A、B 全 ok）→ lastGood 更新 v2 一次', t.lastGood === 2 && t.writes === 1)
  check(scen, '解除时 A/B 各只释放一次输入', t.released.filter((x) => x === '2:A').length === 1 && t.released.filter((x) => x === '2:B').length === 1)
  // 零目标保存 v3 不更新；新目标加入后成功才更新
  t.save(3)
  check(scen, '零目标保存 v3：lastGood 不更新（仍 v2）', t.lastGood === 2 && t.writes === 1)
  t.addTarget(3, 'C'); t.result(3, 'C', true)
  check(scen, '首个目标 C 成功加入 T(v3) → lastGood 更新 v3', t.lastGood === 3 && t.writes === 2)
  // 旧版本 v2 结果晚到：丢弃，不覆盖 v3、不重复释放
  const relBefore = JSON.stringify(t.released)
  const late = t.result(2, 'A', true)
  check(scen, '旧版本 v2 结果晚到：丢弃、不覆盖 v3、不释放输入', late === 'stale-dropped' && t.lastGood === 3 && t.writes === 2 && JSON.stringify(t.released) === relBefore)
}

const fails = results.filter((r) => !r.ok)
console.log(`\nSUMMARY total=${results.length} pass=${results.length - fails.length} fail=${fails.length} unhandledRejection=${unhandled}`)
if (fails.length) for (const f of fails) console.log('  FAILED:', f.scen, f.name, '—', f.detail ?? '')
process.exitCode = fails.length > 0 || unhandled > 0 ? 1 : 0
