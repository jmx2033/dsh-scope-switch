// dsh-scope-switch — 浏览器半侧：两处三点菜单项 + 面板 + 自绘 SVG
window.__ModuleLoader__.load({
  id: 'dsh-scope-switch',
  factory: (require) => {
    const { createElement: h } = require('react')
    const NS = 'dsh-scope-switch'
    const ROUTE = '/plugins/dsh-scope-switch'
    const CSS_ID = NS + '-css'
    const SVG_WS = '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2.2" y="2.9" width="11.6" height="10.2" rx="2.1"/><rect x="4.6" y="7" width="6.8" height="3.1" rx="1.55"/><circle cx="9.9" cy="8.55" r="0.95" fill="currentColor" stroke="none"/></svg>'
    const SVG_SES = '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3.9 2.9h8.2a1.9 1.9 0 0 1 1.9 1.9v4.4a1.9 1.9 0 0 1-1.9 1.9H6.6L4.2 13.6v-2.5h0a1.9 1.9 0 0 1-1.9-1.9V4.8a1.9 1.9 0 0 1 1.9-1.9z"/><rect x="4.7" y="5.9" width="6.6" height="3" rx="1.5"/><circle cx="9.9" cy="7.4" r="0.9" fill="currentColor" stroke="none"/></svg>'
    const CSS = [
      '.dsh-ss-overlay{position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45)}',
      '.dsh-ss-panel{width:560px;max-width:calc(100vw - 48px);max-height:70vh;display:flex;flex-direction:column;background:var(--dsw-alias-bg-layer-2,#20242c);color:var(--dsw-alias-label-primary,#e6e6e6);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.12));border-radius:14px;box-shadow:0 18px 48px rgba(0,0,0,.45);font-size:13px}',
      '.dsh-ss-head{display:flex;align-items:center;gap:8px;padding:14px 16px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.12));font-weight:600}',
      '.dsh-ss-close{margin-left:auto;background:none;border:0;color:inherit;cursor:pointer;font-size:16px;line-height:1}',
      '.dsh-ss-body{padding:8px 16px;overflow:auto}',
      '.dsh-ss-row{display:flex;align-items:center;gap:10px;padding:7px 0}',
      '.dsh-ss-row .dsh-ss-id{color:var(--dsw-alias-label-tertiary,#8b93a1);font-size:12px;margin-left:auto}',
      '.dsh-ss-row .dsh-ss-sw{min-width:64px;height:22px;border-radius:11px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));cursor:pointer;background:rgba(255,255,255,.08);color:inherit;font-size:12px;flex:none}',
'.dsh-ss-row .dsh-ss-sw.allow{border-color:#4a9eff;color:#4a9eff;cursor:pointer}',
      '.dsh-ss-row .dsh-ss-sw.on{background:var(--dsw-alias-state-business-primary,#3964fe);border-color:transparent;color:#fff}',
      '.dsh-ss-row .dsh-ss-sw.off{background:rgba(255,255,255,.04)}',
      '.dsh-ss-row .dsh-ss-sw:disabled{opacity:.45;cursor:not-allowed}',
      '.dsh-ss-foot{display:flex;justify-content:flex-end;gap:8px;padding:12px 16px;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.12))}',
      '.dsh-ss-btn{border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));background:var(--dsw-alias-bg-layer-3,rgba(255,255,255,.06));color:inherit;border-radius:8px;padding:6px 14px;font:inherit;font-size:13px;cursor:pointer}',
      '.dsh-ss-btn.primary{background:var(--dsw-alias-state-business-primary,#3964fe);border-color:transparent;color:#fff}',
      '.dsh-ss-toast{position:fixed;left:50%;bottom:32px;transform:translateX(-50%);z-index:100000;padding:8px 14px;border-radius:10px;font-size:13px;color:#fff;background:rgba(30,34,42,.96);border:1px solid rgba(255,255,255,.14)}',
      '.dsh-ss-err{color:var(--dsw-alias-state-error-primary,#ff6b6b);font-size:12px;padding:4px 0;white-space:pre-wrap}',
      '.dsh-ss-sec{margin:10px 0}',
      '.dsh-ss-sec-title{display:flex;align-items:center;gap:8px;font-weight:600;padding:4px 0;white-space:nowrap}',
      '.dsh-ss-sec-title .dsh-ss-btn{margin-left:auto;padding:3px 12px;font-size:12px;white-space:nowrap;flex:none}',
      '.dsh-ss-sec-sub{display:block;color:var(--dsw-alias-label-tertiary,#8b93a1);font-size:12px;font-weight:400;padding:0 0 4px}',
    ].join('\n')
    function ensureCss() { if (document.getElementById(CSS_ID)) return; const t = document.createElement('style'); t.id = CSS_ID; t.textContent = CSS; document.head.appendChild(t) }
    function toast(msg) { const n = document.createElement('div'); n.className = 'dsh-ss-toast'; n.textContent = msg; document.body.appendChild(n); setTimeout(() => n.remove(), 2400) }
    // ===== 事件/游标层（v8）=====
    const stream = { epoch: null, hostSaveSeq: 0, provSeq: 0, rowsSeq: 0, lastRuntime: null, source: null, timer: null, controllers: new Set(), ctx: null }
    function resetCursors(epoch) { stream.epoch = epoch; stream.hostSaveSeq = 0; stream.provSeq = 0; stream.rowsSeq = 0; stream.lastRuntime = null }
    function onEvent(ev) {
      if (!ev || typeof ev.seq !== 'number') return
      if (stream.epoch !== ev.epoch) { resetCursors(ev.epoch); fetchState() }
      if (ev.type === 'host-plugins/effective-saved') { if (ev.seq >= stream.hostSaveSeq) stream.hostSaveSeq = ev.seq }
      else if (ev.type === 'provisional-changed') { if (ev.seq >= stream.provSeq) { stream.provSeq = ev.seq; stream.lastRuntime = ev.runtime ?? null } }
      else if (ev.type === 'agent-preset/effective-saved') { if (ev.seq >= stream.rowsSeq) stream.rowsSeq = ev.seq }
      if (typeof onStateChange === 'function') onStateChange()
    }
    let onStateChange = null
    function connectStream(kind, target, refresh) {
      onStateChange = refresh
      stream.ctx = { kind, target }
      const poll = () => fetchState(stream.ctx?.kind, stream.ctx?.target).then((data) => { if (data && !closed) { if (typeof onStateChange === 'function') onStateChange(data) } }).catch(() => {})
      if (typeof EventSource === 'undefined') { stream.timer = setInterval(poll, 3000); return }
      try {
        stream.source = new EventSource(ROUTE + '/events')
        stream.source.onmessage = (e) => { try { onEvent(JSON.parse(e.data)) } catch {} }
        stream.source.onerror = () => { if (stream.source) stream.source.close(); stream.source = null; if (!stream.timer) stream.timer = setInterval(poll, 3000) }
      } catch { stream.timer = setInterval(poll, 3000) }
    }
    function stopStream() {
      if (stream.source) { try { stream.source.close() } catch {} stream.source = null }
      if (stream.timer) { clearInterval(stream.timer); stream.timer = null }
      for (const c of stream.controllers) { try { c.abort() } catch {} }
      stream.controllers.clear(); onStateChange = null; stream.ctx = null
    }
    function trackedFetch(path, opts) {
      const ac = typeof AbortController === 'function' ? new AbortController() : null
      if (ac) { stream.controllers.add(ac); opts = { ...(opts || {}), signal: ac.signal } }
      return fetch(ROUTE + path, opts).finally(() => { if (ac) stream.controllers.delete(ac) })
    }
    async function fetchState(kind, target) {
      if (!kind || !target) return null
      const params = new URLSearchParams({ kind })
      if (kind === 'workspace') params.set('workspaceId', target.workspaceId)
      else { params.set('sessionId', target.sessionId); if (target.workspaceId) params.set('workspaceId', target.workspaceId) }
      const r = await trackedFetch('/state?' + params.toString())
      const data = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(data.error || ('HTTP ' + r.status))
      // 快照防回退：同 epoch 且 seq < 已见游标 → 丢弃并重拉一次
      if (data.epoch !== stream.epoch) { resetCursors(data.epoch); if (typeof onStateChange === 'function') onStateChange(data) }
      else if (typeof data.seq === 'number' && data.seq < Math.max(stream.hostSaveSeq, stream.provSeq, stream.rowsSeq)) { return fetchState(kind, target) }
      if (typeof data.host?.seq === 'number' && data.host.seq >= stream.provSeq) { stream.provSeq = data.host.seq; stream.lastRuntime = data.host.lastRuntime ?? null }
      return data
    }
    async function api(path, opts) {
      const r = await trackedFetch(path, opts)
      const data = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(data.error || ('HTTP ' + r.status))
      return data
    }
    async function openPanel(kind, target) {
      ensureCss()
      const overlay = document.createElement('div'); overlay.className = 'dsh-ss-overlay'
      const panel = document.createElement('div'); panel.className = 'dsh-ss-panel'; overlay.appendChild(panel)
      panel.innerHTML = `<div class="dsh-ss-head">${kind === 'workspace' ? SVG_WS : SVG_SES}<span>插件开关 · ${kind === 'workspace' ? '工作区' : '本会话'}</span><button class="dsh-ss-close">✕</button></div><div class="dsh-ss-body"><div class="dsh-ss-err" style="display:none"></div><div class="dsh-ss-sec"><div class="dsh-ss-sec-title">插件（已安装）<button class="dsh-ss-btn dsh-ss-save-host" title="只保存这一节">保存</button></div><div class="dsh-ss-sec-sub">关闭后它的工具/命令/提示注入/技能在此范围不生效；全局未启用的显示「不可用」</div><div class="dsh-ss-host">加载中…</div></div><div class="dsh-ss-sec"><div class="dsh-ss-sec-title">会话预设行<button class="dsh-ss-btn dsh-ss-save-rows" title="只保存这一节">保存</button></div><div class="dsh-ss-sec-sub">preset 组合内部行</div><div class="dsh-ss-rows">加载中…</div></div></div><div class="dsh-ss-foot"><button class="dsh-ss-btn dsh-ss-cancel">关闭</button></div>`
      document.body.appendChild(overlay)
      let closed = false
      const close = () => { closed = true; stopStream(); overlay.remove() }
      panel.querySelector('.dsh-ss-close').onclick = close
      panel.querySelector('.dsh-ss-cancel').onclick = close
      overlay.onclick = (e) => { if (e.target === overlay) close() }
      const errBox = panel.querySelector('.dsh-ss-err')
      const showErr = (msg) => { errBox.style.display = ''; errBox.textContent = String(msg) }
      let state
      try {
        if (kind === 'workspace' && (!target || !target.workspaceId)) throw new Error('缺少 workspaceId')
        if (kind === 'session' && (!target || !target.sessionId)) throw new Error('缺少 sessionId')
        state = await fetchState(kind, target)
      } catch (e) { panel.querySelector('.dsh-ss-rows').textContent = '加载失败'; const hb = panel.querySelector('.dsh-ss-host'); if (hb) hb.textContent = '加载失败'; for (const b of panel.querySelectorAll('.dsh-ss-save-host,.dsh-ss-save-rows')) b.disabled = true; showErr(e.message); return }
      if (!state) return
      const rowsBox = panel.querySelector('.dsh-ss-rows'); const hostBox = panel.querySelector('.dsh-ss-host')
// renderRows：旧版 signature 保留（preset 行）；host 行用四分支 hostRender
const renderRows = (box, rows, layer, inheritedOff, isDisabled, disabledText, disabledTip) => {
  box.innerHTML = ''
  const off = new Set(layer?.off || []); const on = new Set(layer?.on || [])
  if (!rows.length) { const d = document.createElement('div'); d.textContent = '没有可列出的行'; box.appendChild(d) }
  for (const row of rows) {
    const rid = row.id
    const div = document.createElement('div'); div.className = 'dsh-ss-row'
    const label = document.createElement('span'); label.textContent = row.label || row.id
    const id = document.createElement('span'); id.className = 'dsh-ss-id'; id.textContent = row.id || ''
    const sw = document.createElement('button'); sw.className = 'dsh-ss-sw'
    div.appendChild(label); div.appendChild(id); div.appendChild(sw); box.appendChild(div)
    const stateOf = () => (on.has(rid) ? 'on' : off.has(rid) ? 'off' : 'inherit')
    const render = () => {
      if (isDisabled(row)) { sw.disabled = true; sw.textContent = disabledText; sw.className = 'dsh-ss-sw off'; sw.title = disabledTip || disabledText; return }
      const st = stateOf()
      const eff = st === 'on' ? true : st === 'off' ? false : !inheritedOff.has(rid)
      sw.className = 'dsh-ss-sw ' + (eff ? 'on' : 'off')
      sw.textContent = st === 'inherit' ? '继承·' + (eff ? '开' : '关') : st === 'on' ? '覆盖·开' : '覆盖·关'
      sw.title = '点击切换：继承 → 覆盖开 → 覆盖关 → 继承'
    }
    render()
    if (!isDisabled(row)) sw.onclick = () => {
      const cur = stateOf(); const next = cur === 'inherit' ? 'on' : cur === 'on' ? 'off' : 'inherit'
      if (next === 'on') { on.add(rid); off.delete(rid) } else if (next === 'off') { off.add(rid); on.delete(rid) } else { on.delete(rid); off.delete(rid) }
      render()
    }
  }
  return { off, on }
}
// host 行四分支：A selected 三态 / B 可允许 / C 已允许三态 / D 不可用
const hostRender = (box, rows, layer, inheritedOff, onAllow) => {
  box.innerHTML = ''
  const off = new Set(layer?.off || []); const on = new Set(layer?.on || [])
  if (!rows.length) { const d = document.createElement('div'); d.textContent = '没有可列出的行'; box.appendChild(d) }
  for (const row of rows) {
    const rid = row.id
    const div = document.createElement('div'); div.className = 'dsh-ss-row'
    const label = document.createElement('span'); label.textContent = row.label || row.id
    const id = document.createElement('span'); id.className = 'dsh-ss-id'; id.textContent = row.id || ''
    const sw = document.createElement('button'); sw.className = 'dsh-ss-sw'
    div.appendChild(label); div.appendChild(id); div.appendChild(sw); box.appendChild(div)
    const branch = row.selected === true ? 'A' : (row.installed !== true || row.selectedUnknown === true ? 'D' : (row.userAllowable === true ? 'B' : (row.provisionalEligible === true ? 'C' : 'D')))
    const stateOf = () => (on.has(rid) ? 'on' : off.has(rid) ? 'off' : 'inherit')
    const render = () => {
      if (branch === 'D') { sw.disabled = true; sw.textContent = '不可用'; sw.className = 'dsh-ss-sw off'; sw.title = '原因：' + (row.eligibleReasons || []).join(', '); return }
      if (branch === 'B') { sw.disabled = false; sw.textContent = '允许'; sw.className = 'dsh-ss-sw allow'; sw.title = '点击允许：该插件的连接/UI/事件会在全局生效，且需按工作区/会话开启才对模型可见'; return }
      const st = stateOf()
      const eff = st === 'on' ? true : st === 'off' ? false : !inheritedOff.has(rid)
      sw.className = 'dsh-ss-sw ' + (eff ? 'on' : 'off')
      sw.textContent = st === 'inherit' ? '继承·' + (eff ? '开' : '关') : st === 'on' ? '覆盖·开' : '覆盖·关'
      sw.title = '点击切换：继承 → 覆盖开 → 覆盖关 → 继承'
    }
    render()
    sw.onclick = async () => {
      if (branch === 'B') {
        sw.disabled = true; try { await onAllow(rid) } catch (e) { showErr(String(e && e.message || e)) } finally { sw.disabled = false }
        return
      }
      if (branch === 'D') return
      const cur = stateOf(); const next = cur === 'inherit' ? 'on' : cur === 'on' ? 'off' : 'inherit'
      if (next === 'on') { on.add(rid); off.delete(rid) } else if (next === 'off') { off.add(rid); on.delete(rid) } else { on.delete(rid); off.delete(rid) }
      render()
    }
  }
  return { off, on }
}
const baseDisabled = new Set(state.baseDisabled || [])
// 可变引用：任何重绘都写回同一个 ref，saveSection 读取最新集合（不捕获旧闭包）
const rowsRef = { off: new Set(), on: new Set() }
const hostRef = { off: new Set(), on: new Set() }
const paintRows = (st) => { const s = renderRows(rowsBox, st.rows || [], st.layer, new Set(st.inherited?.off || []), (row) => baseDisabled.has(row.id), '基础禁用', '预设基础禁用'); rowsRef.off = s.off; rowsRef.on = s.on }
const paintHost = (st) => { const h = st.host || {}; const s = hostRender(hostBox, h.rows || [], h.layer, new Set(h.inheritedOff || []), onAllow); hostRef.off = s.off; hostRef.on = s.on }
async function onAllow(name) {
  try { await api('/allow-bundle', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) }) } catch (e) { showErr(String(e && e.message || e)); return }
  const fresh = await fetchState(kind, target); if (!fresh || closed) return
  state = fresh; paintHost(fresh); paintRows(fresh)
  toast('已允许 ' + name + '，现可按工作区/会话开启')
}
paintRows(state); paintHost(state)
let saving = false
const saveSection = async (section) => {
  if (saving) return
  saving = true
  const btns = panel.querySelectorAll('.dsh-ss-save-host,.dsh-ss-save-rows')
  for (const b of btns) b.disabled = true
  try {
    const id = kind === 'workspace' ? target.workspaceId : target.sessionId
    const st = section === 'rows' ? rowsRef : hostRef
    const r = await api('/apply', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind, id, section, off: [...st.off], on: [...st.on] }) })
    toast('已保存（版本 ' + r.version + '）')
    if (Array.isArray(r.droppedStale) && r.droppedStale.length) toast('已忽略无效项：' + r.droppedStale.join(', '))
    if (r.runtime) {
      if (r.runtime.needsRestart) toast('需重启 DSH 生效：' + (r.runtime.restartReason || 'pending'))
      else if (r.runtime.error) toast('生效失败：' + r.runtime.error)
    }
    if (!closed) {
      try {
        const fresh = await fetchState(kind, target)
        if (fresh && !closed) { state = fresh; paintHost(fresh); paintRows(fresh) }
      } catch (e) { showErr('刷新失败：' + e.message) }
    }
  } catch (e) {
    const msg = String(e.message || '')
    showErr(msg)
    if (msg.includes('removing')) toast('该插件正在移除中，稍后再试')
    else if (msg.includes('invalid')) toast('存在无效项，请检查后重试')
  } finally { saving = false; for (const b of btns) b.disabled = false }
}
panel.querySelector('.dsh-ss-save-host').onclick = () => saveSection('hostPlugins')
panel.querySelector('.dsh-ss-save-rows').onclick = () => saveSection('rows')

      // 事件流：SSE/轮询到达时刷新快照（保存中由 saveSection 自己重拉，避免并发撕裂）
      connectStream(kind, target, async (data) => {
        if (closed || saving) return
        try { const fresh = data || await fetchState(kind, target); if (!fresh || closed) return; state = fresh; paintHost(fresh); paintRows(fresh) } catch {}
      })
    }
    return {
      name: NS,
      inject: ['contextMenus', 'slots'],
      apply(ctx) {
        ensureCss()
        const iconKey = (kind) => 'scope-switch.' + kind
        const makeIcon = (kind) => () => h('span', { 'aria-hidden': 'true', style: { display: 'inline-flex', width: '16px', height: '16px' }, dangerouslySetInnerHTML: { __html: kind === 'workspace' ? SVG_WS : SVG_SES } })
        for (const kind of ['workspace', 'session']) {
          try {
            const reg = () => ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({ name: 'contextMenu.icon', key: iconKey(kind) }, makeIcon(kind)))
            if (typeof ctx.effect === 'function') ctx.effect(reg, 'scope-switch: icon ' + kind)
            else reg()
          } catch (e) { console.warn('[dsh-scope-switch] contextMenu.icon register failed', e) }
        }
        const register = (kind) => {
          try {
            ctx.contextMenus.register({
              id: 'scope-switch.' + kind,
              target: kind,
              order: 500,
              resolve: (target) => [{ id: 'scope-switch.' + kind + '.item', label: '插件开关…', icon: { key: iconKey(kind) }, run: () => openPanel(kind, target || {}) }],
            })
          } catch (e) { console.warn('[dsh-scope-switch] contextMenus register failed', e) }
        }
        register('workspace'); register('session')
      },
    }
  },
})
