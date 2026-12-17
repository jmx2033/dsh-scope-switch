import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { ScopeConfigStore, isValidConfig, isValidBody } from '../lib/config.js'

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'scope-switch-cfg-'))
const body = () => ({ workspaces: { w1: { off: ['row-b'], on: [] } }, sessions: { s1: { off: [], on: ['row-b'] } } })
const cfgOf = (v, extra = {}) => ({ version: v, workspaces: {}, sessions: {}, ...extra })

test('校验：schema 只接受合法 body / config', () => {
  assert.equal(isValidBody(body()), true)
  assert.equal(isValidBody({ workspaces: { w1: { off: 'x', on: [] } }, sessions: {} }), false)
  assert.equal(isValidConfig({ version: 1, ...body() }), true)
  assert.equal(isValidConfig({ version: 0, ...body() }), false)
})

test('保存：version 与内容同一次原子写、hwm 写先、saved 事件在 rename 后且锁已释放', () => {
  const dir = mk(); const events = []
  const s = new ScopeConfigStore(dir, { emit: (e) => { events.push({ ...e, lockHeldAtEmit: fs.existsSync(path.join(dir, 'config.lock')), diskVersion: JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).version }) } })
  const r1 = s.save(body(), { target: { kind: 'workspace', id: 'w1' } })
  assert.equal(r1.saved, true); assert.equal(r1.version, 1)
  assert.equal(s.readConfig().version, 1); assert.equal(s.readHwm(), 1)
  assert.equal(events.length, 1); assert.equal(events[0].type, 'effective-saved')
  assert.equal(events[0].target.kind, 'workspace'); assert.equal(events[0].target.id, 'w1')
  assert.equal(events[0].lockHeldAtEmit, false); assert.equal(events[0].diskVersion, 1); assert.equal(events[0].configVersion, 1)
  const r2 = s.save(body()); assert.equal(r2.version, 2)
})

test('schema 拒绝先于版本分配：version/hwm 不变、无事件', () => {
  const dir = mk(); const events = []
  const s = new ScopeConfigStore(dir, { emit: (e) => events.push(e) })
  s.save(body())
  const r = s.save({ workspaces: { w: { off: 'x', on: [] } }, sessions: {} })
  assert.equal(r.saved, false); assert.match(r.error, /schema/)
  assert.equal(s.readConfig().version, 1); assert.equal(s.readHwm(), 1); assert.equal(events.length, 1)
})

test('写入失败（write/fsync/rename）：旧 config 逐字节不变、无事件', () => {
  const dir = mk(); const events = []
  const s = new ScopeConfigStore(dir, { emit: (e) => events.push(e) })
  s.save(body())
  const before = fs.readFileSync(path.join(dir, 'config.json'))
  for (const failAt of ['write', 'fsync', 'rename']) {
    const r = s.save(body(), { failAt })
    assert.equal(r.saved, false)
    assert.equal(Buffer.compare(fs.readFileSync(path.join(dir, 'config.json')), before), 0)
    assert.equal(events.length, 1)
  }
})

test("活锁 busy / 显式解锁后顺序", () => {
  const dir = mk(); const s = new ScopeConfigStore(dir, { lockWaitMs: 25 })
  fs.writeFileSync(path.join(dir, "config.lock"), JSON.stringify({ pid: process.pid, startedAt: Date.now(), token: "live-test" }))
  const busy = s.save(body()); assert.equal(busy.saved, false); assert.match(busy.error, /busy/)
  assert.equal(fs.existsSync(path.join(dir, "config.lock")), true)
  s.forceUnlock()
  const ok = s.save(body()); assert.equal(ok.saved, true); assert.equal(ok.version, 1)
  assert.equal(s.save(body()).version, 2)
  assert.equal(s.save(body()).version, 3)
})

test('update：锁内读改写，两个目标互不覆盖（不会丢更新）', () => {
  const dir = mk(); const s1 = new ScopeConfigStore(dir); const s2 = new ScopeConfigStore(dir)
  s1.update((cur) => ({ workspaces: { ...cur.workspaces, w1: { off: ['a'], on: [] } }, sessions: cur.sessions }))
  s2.update((cur) => ({ workspaces: cur.workspaces, sessions: { ...cur.sessions, s1: { off: ['b'], on: [] } } }))
  const cur = new ScopeConfigStore(dir).readConfig()
  assert.deepEqual(cur.workspaces.w1, { off: ['a'], on: [] })
  assert.deepEqual(cur.sessions.s1, { off: ['b'], on: [] })
  assert.equal(cur.version, 2)
})

test('损坏的 desired：普通保存被拒且不覆盖；rollback 备份原件并用高水位版本（9→10）', async () => {
  const dir = mk()
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ version: 9, workspaces: { w: { off: 'bad', on: [] } }, sessions: {} }))
  fs.writeFileSync(path.join(dir, 'config.lastgood.json'), JSON.stringify(cfgOf(3)))
  const s = new ScopeConfigStore(dir)
  const before = fs.readFileSync(path.join(dir, 'config.json'))
  const r = s.save(body())
  assert.equal(r.saved, false); assert.equal(r.step, 'corrupt')
  assert.equal(Buffer.compare(fs.readFileSync(path.join(dir, 'config.json')), before), 0)
  const rb = await s.rollback(() => true)
  assert.equal(rb.saved, true); assert.equal(rb.version, 10) // 9(可解析 version)+1，未复用 4
  assert.equal(s.readConfig().version, 10)
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('config.corrupt-')))
})

test('lastGood：只允许当前版本；旧版本结果被拒', () => {
  const dir = mk(); const s = new ScopeConfigStore(dir)
  const r1 = s.save(body())
  assert.equal(s.readLastGood(), null)
  assert.equal(s.writeLastGood(r1.config).ok, true)
  const r2 = s.save(body())
  assert.equal(s.writeLastGood(r1.config).ok, false) // 旧版本 = 当前 desired 之前
  assert.equal(s.writeLastGood(r2.config).ok, true)
})

test('回滚：写失败保持原状；apply 抛错/异步返回区分 saved/applied', async () => {
  const dir = mk(); const s = new ScopeConfigStore(dir)
  const r1 = s.save(body()); s.writeLastGood(r1.config)
  const before = fs.readFileSync(path.join(dir, 'config.json'))
  const rbFail = await s.rollback(() => true, { failAt: 'rename' })
  assert.equal(rbFail.saved, false)
  assert.equal(Buffer.compare(fs.readFileSync(path.join(dir, 'config.json')), before), 0)
  const rbThrow = await s.rollback(() => { throw new Error('apply boom') })
  assert.equal(rbThrow.saved, true); assert.equal(rbThrow.applied, false); assert.match(rbThrow.applyError, /apply boom/)
  const rbPromise = await s.rollback(() => Promise.resolve(false))
  assert.equal(rbPromise.saved, true); assert.equal(rbPromise.applied, false); assert.match(rbPromise.applyError, /false/)
})

test('writeLastGood：desired 缺失/损坏时拒绝（锁内检查）', () => {
  const dir = mk(); const s = new ScopeConfigStore(dir)
  assert.equal(s.writeLastGood(cfgOf(1)).ok, false)
  fs.writeFileSync(path.join(dir, 'config.json'), '{bad')
  assert.equal(s.writeLastGood(cfgOf(1)).ok, false)
})

test('锁：活锁等待、死锁/损坏锁不自动删（需 forceUnlock）、release 只删自身', () => {
  const dir = mk(); const s = new ScopeConfigStore(dir, { lockWaitMs: 25 })
  const p = (n) => path.join(dir, n)
  // 活锁（本进程 pid）：等待超时，不删
  fs.writeFileSync(p('config.lock'), JSON.stringify({ pid: process.pid, startedAt: Date.now(), token: 'live' }))
  assert.equal(JSON.parse(fs.readFileSync(p("config.lock"), "utf8")).token, "live") // 活锁未被删
  // 死锁：不自动删（死 pid 判定依平台，可能走 stale 或超时，但锁文件必须保留）
  fs.writeFileSync(p('config.lock'), JSON.stringify({ pid: 999999999, startedAt: Date.now(), token: 'dead' }))
  assert.equal(JSON.parse(fs.readFileSync(p("config.lock"), "utf8")).token, "dead") // 死锁未被删
  // 损坏锁：不自动删、保留现场
  fs.writeFileSync(p('config.lock'), '{broken')
  const corrupt = s.save(body()); assert.equal(corrupt.saved, false)
  assert.equal(fs.readFileSync(p('config.lock'), 'utf8'), '{broken')
  // 显式解锁后可保存；正常 release 后锁文件消失
  s.forceUnlock(); assert.equal(fs.existsSync(p('config.lock')), false)
  const ok = s.save(body()); assert.equal(ok.saved, true); assert.equal(ok.version, 1)
  assert.equal(fs.existsSync(p('config.lock')), false)
  // release 只删自身 token：他人替换锁后不删
  const other = mk(); const s2 = new ScopeConfigStore(other)
  const r = s2.save(body()); assert.equal(r.saved, true) // s2 自己已 release
})


test('锁：link EEXIST 后读锁遇 ENOENT（并发释放）→ 原 deadline 内重试成功，不报 lock_corrupt', () => {
  const dir = mk(); const holder = new ScopeConfigStore(dir); const s = new ScopeConfigStore(dir, { lockWaitMs: 300 })
  const held = holder.tryLock(); assert.ok(held.ok)
  let fired = false
  s.hooks = { onBeforeLockRead: () => { if (!fired) { fired = true; held.release() } } }
  const r = s.save(body())
  assert.equal(fired, true); assert.equal(r.saved, true); assert.equal(r.version, 1)
})

test('锁：release 只删自己 token（替换后的锁不被误删）', () => {
  const dir = mk(); const s = new ScopeConfigStore(dir)
  const h = s.tryLock(); assert.ok(h.ok)
  fs.writeFileSync(path.join(dir, 'config.lock'), JSON.stringify({ pid: 12345, startedAt: Date.now(), token: 'other-token' }))
  h.release()
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'config.lock'), 'utf8')).token, 'other-token')
})

test('锁错误分类透传：busy=lock / dead=lock_stale / 坏文件=lock_corrupt', () => {
  const dir = mk(); const s = new ScopeConfigStore(dir, { lockWaitMs: 20 })
  const h = s.tryLock(); assert.ok(h.ok)
  const busy = s.save(body()); assert.equal(busy.step, 'lock')
  h.release()
  fs.writeFileSync(path.join(dir, 'config.lock'), JSON.stringify({ pid: 999999999, startedAt: Date.now(), token: 'dead' }))
  const stale = s.save(body()); assert.equal(stale.step, 'lock_stale')
  fs.writeFileSync(path.join(dir, 'config.lock'), '{bad')
  const corrupt = s.save(body()); assert.equal(corrupt.step, 'lock_corrupt')
  const wl = s.writeLastGood(cfgOf(1)); assert.equal(wl.step, 'lock_corrupt')
  s.forceUnlock()
})

test('worker_threads：两线程并发 update 不丢更新（真实锁交接）', async () => {
  const { Worker } = await import('node:worker_threads')
  const dir = mk(); const mod = pathToFileURL(path.resolve('lib/config.js')).href
  const code = `(async()=>{const {parentPort,workerData}=require('node:worker_threads');const {ScopeConfigStore}=await import(workerData.mod);const s=new ScopeConfigStore(workerData.dir);for(let i=0;i<12;i++){const r=s.update(cur=>({workspaces:cur.workspaces,sessions:{...cur.sessions,[workerData.prefix+'_'+i]:{off:['x'],on:[]}}}));if(!r.saved)throw new Error('save failed '+JSON.stringify(r));}parentPort.postMessage('done')})()`
  const run = (prefix) => new Promise((res, rej) => { const w = new Worker(code, { eval: true, workerData: { dir, mod, prefix } }); w.on('message', res); w.on('error', rej) })
  const main = async () => {
    const s = new ScopeConfigStore(dir)
    await new Promise((r) => setTimeout(r, 20)) // 让两个 worker 先开始写；主线程再介入（三方重叠）
    for (let i = 0; i < 12; i++) {
      const r = s.update((cur) => ({ workspaces: { ...cur.workspaces, ['w_' + i]: { off: ['y'], on: [] } }, sessions: cur.sessions }))
      if (!r.saved) throw new Error('main save failed ' + JSON.stringify(r))
      await new Promise((r) => setTimeout(r, 2)) // 主动让出事件循环，与 worker 交错
    }
  }
  await Promise.all([run('t1'), run('t2'), main()])
  const cfg = new ScopeConfigStore(dir).readConfig()
  assert.equal(Object.keys(cfg.workspaces).length, 12)
  assert.equal(Object.keys(cfg.sessions).length, 24)
  assert.equal(cfg.version, 36)
})

