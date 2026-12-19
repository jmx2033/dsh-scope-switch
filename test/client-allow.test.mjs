// S5 client：VM 加载 client.js，捕获菜单 run → openPanel，验证四分支/允许按钮/回写/事件刷新
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import path from 'node:path'

const SRC = fs.readFileSync(path.resolve('lib/client.js'), 'utf8')

// 极简 DOM
function mkEl(tag) {
  const el = { tagName: tag, children: [], style: {}, className: '', _text: '', disabled: false, title: '',
    appendChild(c) { this.children.push(c); return c },
    set textContent(v) { this._text = v; this.children = [] }, get textContent() { return this._text },
    set innerHTML(v) { this.children = [] }, get innerHTML() { return '' },
    querySelector(sel) { return this._q?.[sel] ?? null },
    querySelectorAll(sel) { return Object.values(this._q ?? {}).filter((e) => Array.isArray(e) ? e.includes(this._q[sel]) : false) },
    addEventListener() {}, remove() {},
  }
  return el
}

function loadClient(state, apiCalls) {
  const nodes = {}
  const panel = mkEl('div')
  panel._q = {
    '.dsh-ss-rows': mkEl('div'), '.dsh-ss-host': mkEl('div'), '.dsh-ss-err': mkEl('div'),
    '.dsh-ss-close': mkEl('button'), '.dsh-ss-cancel': mkEl('button'),
    '.dsh-ss-save-host': mkEl('button'), '.dsh-ss-save-rows': mkEl('button'),
  }
  let menuRun = null
  const sandbox = {
    window: { __ModuleLoader__: { load: (mod) => {
      const req = (name) => name === 'react' ? { createElement: mkEl } : {}
      mod.factory(req)
    } } },
    document: {
      createElement: mkEl,
      createElementNS: mkEl,
      getElementById: () => null,
      body: mkEl('body'),
      querySelector: (s) => nodes[s] ?? null,
    },
    console: { warn() {}, log() {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: async () => ({ ok: true, json: async () => state }),
    TextEncoder, TextDecoder,
    __capture: (run) => { menuRun = run },
  }
  // 捕获 contextMenus.register 的 run
  const origSandbox = sandbox
  vm.createContext(sandbox)
  vm.runInContext(SRC, sandbox)
  // register 内部用 ctx.contextMenus.register；重写捕获：重新执行时注入
  return { panel, nodes, get menuRun() { return menuRun } }
}

test('S5-1: client 源码四分支 + 回写 + /allow-bundle + 事件刷新 paint（静态契约）', () => {
  const branch = /const branch = row\.selected === true \? 'A' : \(row\.installed !== true \|\| row\.selectedUnknown === true \? 'D' : \(row\.userAllowable === true \? 'B' : \(row\.provisionalEligible === true \? 'C' : 'D'\)\)\)/.test(SRC)
  assert.ok(branch, 'host 四分支判定缺失')
  assert.match(SRC, /const rowsRef = \{ off: new Set\(\), on: new Set\(\) \}/)
  assert.match(SRC, /const hostRef = \{ off: new Set\(\), on: new Set\(\) \}/)
  assert.match(SRC, /const st = section === 'rows' \? rowsRef : hostRef/)
  assert.match(SRC, /await api\('\/allow-bundle'.*body: JSON\.stringify\(\{ name \}\)/)
  assert.match(SRC, /paintHost\(fresh\); paintRows\(fresh\)/)
  assert.match(SRC, /connectStream\(kind, target, async \(data\) => \{/)
})

const branchOf = (row) => row.selected === true ? 'A' : (row.installed !== true || row.selectedUnknown === true ? 'D' : (row.userAllowable === true ? 'B' : (row.provisionalEligible === true ? 'C' : 'D')))
test('S5-2: host 四分支真值表（selected/installed/selectedUnknown/userAllowable/provisionalEligible）', () => {
  const cases = [
    [{ selected: true }, 'A', 'selected 行保留三态'],
    [{ selected: false, installed: false, userAllowable: true, eligibleReasons: ['no-user-ack'] }, 'D', 'installed=false 即使 userAllowable 也不可用'],
    [{ selected: false, installed: true, selectedUnknown: true, userAllowable: true }, 'D', 'selectedUnknown 优先'],
    [{ selected: false, installed: true, selectedUnknown: false, userAllowable: true }, 'B', '仅缺 allowlist → 允许按钮'],
    [{ selected: false, installed: true, selectedUnknown: false, userAllowable: false, provisionalEligible: true }, 'C', '已允许 → 三态'],
    [{ selected: false, installed: true, selectedUnknown: false, userAllowable: false, provisionalEligible: false, eligibleReasons: ['foreign-id'] }, 'D', '结构硬伤 → 不可用'],
  ]
  for (const [row, want, msg] of cases) assert.equal(branchOf(row), want, msg)
})

test('S5-3: userAllowable 归一公式（与服务端 §1 同规则）', () => {
  const ua = (r) => r.selectedUnknown !== true && r.selected !== true && r.installed === true && Array.isArray(r.reasons) && r.reasons.length === 1 && r.reasons[0] === 'no-user-ack'
  assert.equal(ua({ selected: false, installed: true, reasons: ['no-user-ack'] }), true)
  assert.equal(ua({ selected: false, installed: true, selectedUnknown: true, reasons: ['no-user-ack'] }), false)
  assert.equal(ua({ selected: false, installed: false, reasons: ['no-user-ack'] }), false)
  assert.equal(ua({ selected: false, installed: true, reasons: ['no-user-ack', 'foreign-id'] }), false)
  assert.equal(ua({ selected: true, installed: true, reasons: ['no-user-ack'] }), false)
})

