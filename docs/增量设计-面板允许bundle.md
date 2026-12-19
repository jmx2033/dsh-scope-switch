# 增量设计 v10：面板一键允许 bundle + 放宽作者声明（按复审 7970dc9e 收敛；待审）

> 基线：v7 已送审，复审判「先改」（唯一 R1）。v8 收敛 R1：§3 直接引用 §1 最终 HOME 解析（首源 null 但回退有效不算不可用），禁止另按首源 null 拒绝；补回退边界用例。措辞 nit：HTTP 错误码统一为「9 个（8+selected-unknown）」。其余 v7 契约不变。
> 用户决定不变：面板一键写 allowlist = 用户 opt-in（非模型副作用自负），不再要求 `dsh.scopeSafe:true`。其它已通过契约不变。
> 已核实事实：`dsh/lib/profile-boot-QhDEDXsF.js:301-315` 构造 `profileContext`（含 `home:resolveDshHome()`）并 `provide('profileContext', …)`；`profileContext.home` 确定可取。

## 1. 候选归一层（统一真源 — 复审①）

- **新增 service provider/注入**：`createScopeSwitchService(opts)` 收 `opts.candidateRows`（async，返回归一行数组）；`apply(ctx)` 注入：
  ```
  candidateRows = async () => {
    // 1) HOME 先检查（不依赖候选数组是否为空）：缺 HOME 直接归一为不可用，不产生任何 userAllowable=true
    let home = null
    try { home = ctx.get('pluginManager')?.scopeProfileContext?.()?.home ?? ctx.get('profileContext')?.home ?? null } catch {}
    if (typeof home !== 'string' || home === '') throw new Error('scope-candidates-unavailable')
    // 2) ctx.get / scopeCandidates 的异常与 null 结果统一归一为 scope-candidates-unavailable
    let pm, raw
    try {
      pm = ctx.get('pluginManager')
      if (!pm || typeof pm.scopeCandidates !== 'function') throw new Error('no-api')
      raw = await pm.scopeCandidates()
    } catch { throw new Error('scope-candidates-unavailable') }
    if (raw === null || raw === void 0 || !Array.isArray(raw)) throw new Error('scope-candidates-unavailable')
    return raw.map(r => ({
      id: r.bundleKey,
      label: r.bundleKey,
      selected: r.selected === true,
      installed: r.installed === true,
      provisionalEligible: r.eligible === true,
      eligibleReasons: Array.isArray(r.reasons) ? r.reasons : [],
      selectedUnknown: r.selectedUnknown === true,
      // userAllowable 唯一计算：selected 未知态一律不可允许（可与 no-user-ack 共存时以本项为准）
      userAllowable: r.selectedUnknown !== true && r.selected !== true && r.installed === true
        && Array.isArray(r.reasons) && r.reasons.length === 1 && r.reasons[0] === 'no-user-ack',
    }))
  }
  ```
- **svc.candidateRows()** 是 `/state` 与 `/allow-bundle` 的**唯一消费入口**：
  - `/state` 的 `host.rows` = `await svc.candidateRows()`（失败 → 降级行，见 §3）；
  - `/allow-bundle` 步骤② `const rows = await svc.candidateRows()`（失败 → 400 `scope-candidates-unavailable`），按 `r.id === name` 匹配，`r.userAllowable` 判定。
- `listHostPlugins` 改为 `return svc.candidateRows()`（不再自己调 `pm.listBundles()` 拼字段）；保留 `opts.candidateRows` 缺省时返回 `[]` 的测试兼容（降级场景由 §3 处理）。
- 测试：`/state` 与 `/allow-bundle` 消费同一 mock 归一行（字段一致）；Patch 12 `scopeCandidates` 输出 `bundleKey/installed/eligible/reasons` 已带 installed（v5 §1 生成源改动保持）。

## 2. installed 门禁优先级（复审② — 消除 B/C 与 D 冲突）

**固定判定顺序（服务端归一计算 + client 渲染共用）**：
```
if (row.selected === true)                      → A 三态（不参与 userAllowable）
else if (row.installed !== true)                → D 不可用（userAllowable=false，无论 reasons）
else if (row.selectedUnknown === true)          → D 不可用
else if (row.userAllowable === true)            → B 允许按钮
else if (row.provisionalEligible === true)      → C 三态（已允许）
else                                            → D 不可用（结构/平台/兼容/compat-error/prior-* 等）
```
- `userAllowable` 计算式（§1）**已含 `selectedUnknown!==true && installed===true` 条件**：`selectedUnknown===true` 或 `installed===false` 永远 false，不会再出现 B。
- HTTP 步骤④顺序固定 `selected → installed → selectedUnknown → userAllowable`：`installed=false` → 400 `not-installed`；`selectedUnknown=true` → 400 `selected-unknown`（第 9 个稳定错误码，先于 `not-user-allowable`），与真值表一致。
- 冲突输入测试：① `selected=false, installed=false, reasons=['no-user-ack']` → userAllowable=false、面板 D、HTTP 400 `not-installed`；② `selected=false, selectedUnknown=true, installed=true, reasons=['no-user-ack']` → userAllowable=false、面板 D、HTTP 400 `selected-unknown`（禁止 selectedUnknown 与 no-user-ack 共存时误放行）。

## 3. HOME 异常信号与 D 降级行（复审③）

- `scopeProfileContext()`（Patch 12 生成源）**捕获 `this.ownerContext.get` 异常**：
  ```
  scopeProfileContext() {
    let pc = null; try { pc = this.ownerContext.get('profileContext') } catch {}
    if (!pc || typeof pc.home !== 'string' || pc.home === '') return null;  // 确定信号
    return { dir: this.profile.dir, home: pc.home, installAnchor: this.profile.installAnchor ?? pc.installAnchor, patchPath: join(this.profile.dir, 'cordis.patch.yml'), overlays: pc.overlays ?? [] };
  }
  ```
  - `scopeOwners/allBundleKeys/applicableBundles/scopeCandidates/loadedProvisionalEntryIds/removeBundle` 的 null guard 同 v5 §3（不抛、返回确定空/失败结果）——**不再有 throw/marker 两种约定**。
- **区分「正常空清单」与「HOME 不可用」**（以 §1 `candidateRows()` 的最终解析为唯一判定，禁止另按首源 null 值拒绝）：
  - HOME 可用性**只用 §1 第 14 行解析出的最终 home**（`pm.scopeProfileContext?.()?.home` 缺失时回退到 `ctx.get('profileContext')?.home`）；首源 null 但回退 HOME 有效 → 视为 HOME 可用，正常继续，**不得**因首源 null 判不可用；
  - 仅当 §1 最终 home 缺失/非 string → `candidateRows()` 抛 `scope-candidates-unavailable`；`ctx.get`/`scopeCandidates` 抛错或返回 null/非数组 → 同样抛；正常返回空数组 → 就是空清单（不抛）；
  - `/state` 的 `host.rows` 用 `await svc.candidateRows().catch(() => null)`：`null`（抛错）→ 生成**降级行** `[{ id:'__scope-candidates-unavailable__', label:'插件状态不可用', selected:false, installed:false, provisionalEligible:false, userAllowable:false, eligibleReasons:['scope-candidates-unavailable'] }]`，client 走 D（保留行身份、不显示空清单）；`[]`（正常空清单）→ 如实展示空；
  - `/allow-bundle` 的 `candidateRows()` 抛错 → 400 `scope-candidates-unavailable`（§2）。
- 测试：① 首源 `scopeProfileContext()` 返回 null、但回退 HOME 有效 → 空候选正常 `[]`、非空候选正常归一（不判不可用）；② 最终 HOME 缺失（首源与回退都无效）→ 抛 → /state D 降级行、/allow-bundle 400；③ ctx.get 抛错 → 不可用；④ 候选取 null/非数组 → 不可用。

## 4. 两节重绘与保存回写（复审④）

- **host 节**：`hostRowState` 可变引用 + `paintHost(host)`；**首次加载、允许成功后重拉、事件刷新后重拉、host 保存成功后重拉** 都走 paintHost，更新同一 off/on；`saveSection('hostPlugins')` 提交 `hostRowState.off/on`。
- **preset 节**：同样 `rowsStateRef` 可变引用 + `paintRows(rows)`；`renderRows` 每次创建的新集合都写回 `rowsStateRef`；**任何重拉（允许成功、host 保存、事件刷新、rows 保存成功后重拉）都重绘两节并写回两个 ref**——避免「重画后点击新 DOM 但保存仍用首次集合」。
- 验收序列（全部阻塞）：
  1. 允许→刷新→C 三态→切 on→保存 body.on 含 bundle→重读仍 on；
  2. 允许→预设行切换→保存→body 含新 rows 选择→重读一致；
  3. host 保存→再次切换预设行→再次保存→两次 body 各自一致（不被旧闭包覆盖）；
  4. 事件刷新（connectStream 回调）也走 paintHost+paintRows，保存仍用最新 ref。
- client 实现：把 `saveSection` 的 `st` 参数改为从 ref 读（或直接传 section，函数内部读 `section==='rows' ? rowsStateRef : hostRowState`），不再捕获首个 `renderRows` 返回值。

## 5. 其余 v5 契约（保持不变，仍为验收项）

- helper：删 `no-author-decl`（line 162）、`assertBundlePlatform` + `evaluatePluginCompatibility` + `compat-error`（每候选 try/catch 不中断枚举）、坏 allowlist 按 home 限频一次（ENOENT 不告警）、结构校验全保留。
- HTTP：9 个稳定错误码（8+selected-unknown）+ 固定顺序（§2 顺序 + §3 HOME/candidates）、`allowWriteQueue` 并发 read-modify-write 不丢、原子写失败无半文件、5 条路由注册。
- 部署前复核 stage/rebase/manifest 11 项；patch11-helpers.js 与 make-patches Patch 12 为单一真源；不手改 generated patched 文件；文档同步 E2E-verify.ps1 / README / v8 旧指引。

## 6. 验证（阻塞清单）

1. helper：无 scopeSafe+allowlist→eligible；结构/平台/兼容/`compat-error`+allowlist→拒且枚举不中断；坏 allowlist 限频；ENOENT 不告警。
2. HTTP：§1 归一字段一致（/state 与 /allow-bundle 同 mock）；§2 九个错误码（8+selected-unknown）与顺序；§3 HOME 异常/D 降级行；并发 allow 不丢；原子失败无半文件；invalidate 调用。**v9 新增强制用例**：`scopeCandidates` 抛错/返回 null（无候选数组可供归类）→ 归一层抛 `scope-candidates-unavailable` → /state D 降级行、/allow-bundle 400；**最终解析 HOME 缺失**（首源与回退都无效）→ 归一层在调用 `scopeCandidates()` **之前**短路并抛 `scope-candidates-unavailable`（验证短路确实发生、未调用 scopeCandidates，且 /state D 降级行、/allow-bundle 400 结果一致）；**首源 `scopeProfileContext()` 为 null 但回退 `profileContext.home` 有效** → HOME 可用、正常调用 `scopeCandidates()`：空候选正常 `[]`、非空候选正常归一（断言不判不可用）；**正常空数组**（HOME 有效且 scopeCandidates 返回 `[]`）→ 归一层返回 `[]`（不抛、不降级）；`ctx.get` 抛错 → 归一为不可用；selectedUnknown 与 no-user-ack 共存 → userAllowable=false、面板 D、HTTP 400 `selected-unknown`。
3. installed 冲突：§2 三处一致断言。
4. client：§1 真值表四分支 + §4 四个精确序列（含事件刷新）。
5. 缓存：allowlist 同长度替换 + 显式失效。
6. E2E：不设 dsh.scopeSafe，面板允许→三态→on→工具仅本会话可见；设置页仍显示未启用；清理。
7. 回归：全套单测（55→新增）、A/B/C1/C2 探针、apply dry-run。
8. 部署：复核 stage/rebase/manifest 11 项 → make-patches → 核对生成物 → dry-run → 关 DSH → apply --apply → 重启。

## 7. 实施顺序

- 第一步：helper + Patch 12 scopeProfileContext（改 make-patches 生成源）+ 归一层 `svc.candidateRows`（§1）+ HTTP（§2/§3）+ 服务端/缓存测试；
- 第二步：client（§4）+ client 测试 + E2E + 文档（§5）。安全责任始终在服务端（§1 归一 + §2 拒绝）。
