// 判定与签名（纯函数；对应 2/5 设计 §3 / 4/5 §1）
import { createHash } from 'node:crypto'

export function normalizePath(p) {
  return String(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

/** 关闭行集合：baseDisabled 最后强制并入；会话 > 工作区 > 基础 */
export function resolveOffRows({ baseDisabled = [], workspace, session }) {
  const base = new Set(baseDisabled)
  const off = new Set(base)
  if (workspace) {
    for (const x of workspace.off ?? []) off.add(x)
    for (const x of workspace.on ?? []) if (!base.has(x)) off.delete(x)
  }
  if (session) {
    for (const x of session.off ?? []) off.add(x)
    for (const x of session.on ?? []) if (!base.has(x)) off.delete(x)
  }
  for (const x of base) off.add(x)
  return [...off].sort()
}

/**
 * host 插件 off 集合（ownerKey 语义；v8 反向启用）：
 *   off = (baseOff ∪ T(ws.off) ∪ T(sess.off)) − T(ws.on) − T(sess.on)
 * baseOff = provisional 默认掩码（ownerKey 集合）。
 * translate(token) = scopeOwners(token).ownerKeys（bundleKey → ownerKey）；缺省时 token 即 ownerKey（旧行为）。
 * ignoreScope：selectedUnknown 时忽略整层 scope（off 与 on 都不应用）。
 */
export function resolveHostOff({ baseOff = [], workspace, session, translate, ignoreScope = false } = {}) {
  const off = new Set(baseOff)
  const T = (tokens) => {
    const out = []
    for (const x of tokens ?? []) {
      if (typeof x !== 'string') continue
      if (typeof translate === 'function') out.push(...translate(x))
      else out.push(x)
    }
    return out
  }
  if (!ignoreScope && workspace) {
    for (const x of T(workspace.off)) off.add(x)
    for (const x of T(workspace.on)) off.delete(x)
  }
  if (!ignoreScope && session) {
    for (const x of T(session.off)) off.add(x)
    for (const x of T(session.on)) off.delete(x)
  }
  return [...off].sort()
}

/** 变体 id：gate:<base>:<sha1(baseId + base 规范化 dump 哈希 + 排序关闭行)[:8]> */
export function variantSignature(baseId, baseDumpHash, offRows) {
  const sig = createHash('sha1')
    .update(`${baseId}\n${baseDumpHash}\n${[...offRows].sort().join(',')}`)
    .digest('hex')
    .slice(0, 8)
  return { id: `gate:${baseId}:${sig}`, signature: sig }
}

/** cwd → workspaceId：精确 canonical path 相等（不是最长前缀） */
export function workspaceIdForCwd(cwd, workspacePaths) {
  const c = normalizePath(cwd)
  for (const [id, path] of Object.entries(workspacePaths ?? {})) {
    if (typeof path === 'string' && normalizePath(path) === c) return id
  }
  return undefined
}

/** 一次解析：{ baseId, baseDumpHash, baseDisabled, config(workspaces/sessions), sessionId?, cwd?, workspaceId?, workspacePaths? } */
export function effectiveFor(args) {
  const { baseId, baseDumpHash = '', baseDisabled = [], config, sessionId, cwd, workspaceId, workspacePaths } = args
  const unknownSession = sessionId !== undefined && !(config.sessions && Object.prototype.hasOwnProperty.call(config.sessions, sessionId))
  const unknownWorkspace = workspaceId !== undefined && !(config.workspaces && Object.prototype.hasOwnProperty.call(config.workspaces, workspaceId))
  let wsId = workspaceId
  if (wsId === undefined && cwd !== undefined) wsId = workspaceIdForCwd(cwd, workspacePaths)
  const ws = wsId !== undefined && config.workspaces ? config.workspaces[wsId] : undefined
  const sess = sessionId !== undefined && config.sessions ? config.sessions[sessionId] : undefined
  const off = resolveOffRows({ baseDisabled, workspace: ws, session: sess })
  const warnings = []
  if (unknownSession) warnings.push('unknown sessionId ' + sessionId)
  if (unknownWorkspace) warnings.push('unknown workspaceId ' + workspaceId)
  const v = variantSignature(baseId, baseDumpHash, off)
  return { off, workspaceId: wsId, variantId: v.id, signature: v.signature, warnings }
}

export function isGateId(id) {
  return typeof id === 'string' && id.startsWith('gate:')
}
