import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizePath, resolveOffRows, variantSignature, workspaceIdForCwd, effectiveFor, isGateId } from '../lib/policy.js'

const cfg = () => ({ workspaces: { w1: { off: ['row-b'], on: [] } }, sessions: { s1: { off: [], on: ['row-b'] }, s2: { off: [], on: ['row.baseOff'] } } })

test('resolveOffRows：无设置时为空；工作区 off 生效；on 可消掉工作区 off', () => {
  assert.deepEqual(resolveOffRows({ baseDisabled: [] }), [])
  assert.deepEqual(resolveOffRows({ baseDisabled: [], workspace: { off: ['a', 'b'], on: ['a'] } }), ['b'])
  assert.deepEqual(resolveOffRows({ baseDisabled: [], session: { off: ['c'], on: [] } }), ['c'])
})

test('resolveOffRows：会话覆盖工作区；baseDisabled 最后强制（on 不能打开）', () => {
  assert.deepEqual(resolveOffRows({ baseDisabled: [], workspace: { off: ['a'] }, session: { off: [], on: ['a'] } }), [])
  assert.deepEqual(resolveOffRows({ baseDisabled: ['baseOff'], workspace: { off: [], on: ['baseOff'] }, session: { off: [], on: ['baseOff'] } }), ['baseOff'])
})

test('variantSignature：稳定、顺序无关、随基础哈希/关闭行变化；gate: 前缀', () => {
  const a = variantSignature('standard', 'h1', ['x', 'y'])
  const b = variantSignature('standard', 'h1', ['y', 'x'])
  assert.equal(a.id, b.id); assert.match(a.id, /^gate:standard:[0-9a-f]{8}$/)
  assert.notEqual(variantSignature('standard', 'h1', ['x']).id, variantSignature('standard', 'h2', ['x']).id)
  assert.notEqual(variantSignature('standard', 'h1', ['x']).id, variantSignature('standard', 'h1', ['x', 'y']).id)
  assert.equal(isGateId(a.id), true); assert.equal(isGateId('standard'), false)
})

test('workspaceIdForCwd：精确 canonical 匹配，不做最长前缀', () => {
  const paths = { w1: 'D:/work', w2: 'D:/work/proj' }
  assert.equal(workspaceIdForCwd('D:\\work', paths), 'w1')
  assert.equal(workspaceIdForCwd('D:/work/proj', paths), 'w2')
  assert.equal(workspaceIdForCwd('D:/work/proj/src', paths), undefined)
  assert.equal(workspaceIdForCwd('D:/work-app', paths), undefined)
  assert.equal(normalizePath('D:\\Work\\'), 'd:/work')
})

test('effectiveFor：覆盖优先级 session > workspace > base；baseDisabled 强制；未知 session/workspace 记 warning 按无覆盖', () => {
  const r1 = effectiveFor({ baseId: 'standard', baseDumpHash: 'h', baseDisabled: [], config: cfg(), cwd: 'D:/work', workspacePaths: { w1: 'D:/work' }, sessionId: 's1' })
  assert.deepEqual(r1.off, []) // s1.on 打开 row-b
  const r2 = effectiveFor({ baseId: 'standard', baseDumpHash: 'h', baseDisabled: [], config: cfg(), cwd: 'D:/work', workspacePaths: { w1: 'D:/work' } })
  assert.deepEqual(r2.off, ['row-b'])
  const r3 = effectiveFor({ baseId: 'standard', baseDumpHash: 'h', baseDisabled: ['row.baseOff'], config: cfg(), sessionId: 's2' })
  assert.deepEqual(r3.off, ['row.baseOff'])
  const r4 = effectiveFor({ baseId: 'standard', baseDumpHash: 'h', baseDisabled: [], config: cfg(), sessionId: 'nope' })
  assert.deepEqual(r4.off, [])
  assert.match(r4.warnings.join(','), /unknown sessionId/)
  const r5 = effectiveFor({ baseId: 'standard', baseDumpHash: 'h', baseDisabled: [], config: cfg(), workspaceId: 'nope' })
  assert.match(r5.warnings.join(','), /unknown workspaceId/)
  const r6 = effectiveFor({ baseId: 'standard', baseDumpHash: 'h', baseDisabled: [], config: cfg() })
  assert.deepEqual(r6.off, []); assert.equal(r6.warnings.length, 0)
})
