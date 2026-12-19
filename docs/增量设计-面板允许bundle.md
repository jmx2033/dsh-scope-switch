# 增量设计 v5：面板一键允许 bundle + 放宽作者声明（按复审 4e7308f7 收敛；待审）

> 基线：v4 已送审，复审判「先改」。v5 把复审要求的所有运行时契约写死为可核对事实，不再留「实现时核对」分支。
> 用户决定不变：面板一键写 allowlist = 用户 opt-in（承担非模型副作用），不再要求 `dsh.scopeSafe:true`。
> 已核实事实（复审实测）：`dsh/lib/profile-boot-QhDEDXsF.js:301-315` 构造 `profileContext={dir,patchPath,installAnchor,startedBundles,cwd,home:resolveDshHome(),overlays,telemetryDisabledEnv}`，`:315` `hostCtx.provide('profileContext', profileContext)`。**`profileContext.home` 确定可取**。

## 1. userAllowable 真值表（唯一规则，服务端单一真源）

| 行状态 | 条件 | userAllowable | 面板分支 |
|---|---|---|---|
| selected | `selected===true` | false（不参与） | A 三态（原行为） |
| 可允许（未选中、结构干净、只缺用户确认） | `selected===false && eligibleReasons 严格等于 ['no-user-ack']` | **true** | B「允许」按钮 |
| 已允许（未选中、结构干净、已确认） | `selected===false && provisionalEligible===true && userAllowable===false` | false | C 三态 |
| 硬伤/未知 | 其它（含 installed=false、结构/平台/兼容/compat-error/prior-*/selected-unknown/unresolved/scope-candidates-unavailable 等） | false | D 不可用 |

- `userAllowable` 计算实现在**服务端**（`listHostPlugins` 与 `/state` 同源）：`row.userAllowable = row.selected===false && Array.isArray(reasons) && reasons.length===1 && reasons[0]==='no-user-ack'`。
- **`scopeCandidates`/`/state`/`/allow-bundle` 行身份统一用 `bundleKey`**（不是 `id`）；`listHostPlugins` 输出 `{id: r.bundleKey, label: r.bundleKey, selected, installed, provisionalEligible, userAllowable, eligibleReasons, selectedUnknown}`。
- **保留 installed 元数据**：Patch 12 的 `allBundleKeys()` 从 `listBundles()` 取 name 时同时记录 `installed = (b.installed===true || b.availability==='installation')`，`applicableBundles()/scopeCandidates()` 输出带 `installed`；`listHostPlugins` 不再硬编码 `installed:true`，用 `r.installed===true`。
- `scopeCandidates` 不可用时 `/state` 降级行补齐四字段：`{selected:false, installed:false, provisionalEligible:false, userAllowable:false, eligibleReasons:['scope-candidates-unavailable']}` → D 分支（不允许点「允许」）。

## 2. HTTP 稳定错误码与流程（复审③）

`createHttpHandler(svc, deps)`，`deps={getHome, logger}`（`getHome()` 从 `ctx.get('profileContext')?.home` 懒解析，捕获 ctx.get 异常 → null；**不 fallback**）。

`POST /plugins/dsh-scope-switch/allow-bundle` body `{name}`：
1. `home = deps.getHome()`；`home==null` → **400 `{error:'profile-context-unavailable'}`**；
2. `candidates = await svc.scopeCandidates()`（内部 `pluginManager.scopeCandidates()`，不可用抛/返回 null）→ **400 `{error:'scope-candidates-unavailable'}`**（无 listBundles fallback）；
3. `name` 缺失/非 string/空 → **400 `{error:'invalid-name'}`**；`candidates.find(r=>r.bundleKey===name)` 无 → **400 `{error:'unknown-bundle'}`**；
4. `row.selected===true` → **400 `{error:'already-selected'}`**；`row.installed!==true` → **400 `{error:'not-installed'}`**；`row.userAllowable!==true` → **400 `{error:'not-user-allowable', reasons:row.eligibleReasons}`**；
5. **read-modify-write 在专用互斥 `allowWriteQueue`（Promise 链，finally 释放）内**：读 `<home>/plugin-scope/scope-safe-bundles.json`（ENOENT→空；坏 JSON→视空+`deps.logger.warn` 一次）→ 追加 name 去重 → 原子写（tmp→fsync→rename，失败清理 tmp、返回 500 `{error:'write-failed'}` 无半文件）→ 写后 `pluginManager.invalidateScopeCache()`（成功时）→ **200 `{saved:true,name,bundles:[...]}`**。
- 判定顺序固定：①HOME ②candidates ③name ④selected/installed/userAllowable ⑤写入。每步错误码固定、响应形状固定（测试断言）。
- apply(ctx) 的 webServer 注册清单加 `/allow-bundle`（共 5 条）；`createHttpHandler(svc, {getHome, logger})`。
- 并发：两个同时 allow 不同 bundle 的请求在 allowWriteQueue 内串行读改写，均不丢（测试：并发允许 A、B → bundles 含两者）。

## 3. HOME 单一来源与 null guard（复审④）

- 唯一来源 = `ctx.get('profileContext')?.home`（已核实可取，不再有备选分支）。
- **Patch 12 的 `scopeProfileContext()`**（在 `host-patch/make-patches.mjs` 的 Patch 12 HELPERS 生成源里改，重生成 patched）：
  ```
  scopeProfileContext() {
    const pc = this.ownerContext.get('profileContext');
    if (!pc || typeof pc.home !== 'string' || pc.home === '') return null;
    return { dir: this.profile.dir, home: pc.home, installAnchor: this.profile.installAnchor ?? pc.installAnchor, patchPath: join(this.profile.dir, 'cordis.patch.yml'), overlays: pc.overlays ?? [] };
  }
  ```
  - 删除 `this.profile.home ?? process.env.DSH_HOME` 回退（确定信号 = null）。
- **所有调用点 null guard 与确定结果**：
  - `scopeOwners(k)`：`ctx===null` → 返回 `{bundleKey:k, ownerKeys:[], entryIds:[], eligible:false, reasons:['profile-context-unavailable']}`（不抛、不 500）；
  - `allBundleKeys()` / `applicableBundles()` / `scopeCandidates()`：`ctx===null` → 返回 `[]`（`/state` 降级行走 D 分支；`/allow-bundle` 在 §2 步骤①已 400）；
  - `loadedProvisionalEntryIds()`：`ctx===null` → 空 Set；
  - `removeBundle` 相关：provisional 判定处 `ctx===null` → 不做 provisional drop（原流程继续，env 不再参与）。
- 测试：mock profileContext 缺失 → 上述各方法返回确定空/失败结果，无 500/抛错；C1 测试（直接 import patched prototype）回归。

## 4. helper 算法（复审⑤ — 代码级）

`host-patch/patch11-helpers.js` 的 `hostScopeBundleCandidate`：
1. **删除** `if (manifest.dsh?.scopeSafe !== true) reasons.push("no-author-decl")`（当前 line 162）——作者声明不再参与门禁；
2. 平台：`try { assertBundlePlatform(manifest.dsh?.bundle?.platforms, process.platform) } catch { reasons.push('platform') }`；
3. 兼容：`let exemptions={}; try { exemptions = readProfileVersionExemptions(context.dir) } catch {}; let compat; try { compat = evaluatePluginCompatibility(manifest, exemptions) } catch { reasons.push('compat-error') }; if (compat!==void 0 && !compat.exempted) reasons.push('compat')`；
4. allowlist：`readFileSync(join(context.home,'plugin-scope','scope-safe-bundles.json'))`：ENOENT→空（不告警）；JSON/结构坏→空 + `warnAllowlistOnce(homeage)`（模块级 `Set<home>`，**每个 home 路径只 stderr 一次**）；`ack = allow.bundles.includes(bundleKey)`，否则 `no-user-ack`；
5. 结构校验（raw 方言/id/group/foreign-id/包身份 realpath/patch-outside/deny PROTECTED/self/JS 表达式/字段白名单）**全部保留**；
6. **每候选独立 try/catch**：`names.map` 中单个 candidate 的 `compat-error`/任何异常 → 该候选 `eligible:false,reasons:['compat-error']`（或相应 reason），**继续枚举后续候选**，不整体 reject。

## 5. client 四分支与集合回写（复审②）

- `renderRows` 分四分支（§1 真值表），A/C 三态、B 允许按钮、D 不可用；不用 `row.enabled` 禁用。
- `hostRowState` 可变引用 + `paintHost(host)`：首次加载、允许成功后重拉、**事件刷新后重拉（connectStream 回调）** 都走 paintHost，更新同一 off/on；`saveSection('hostPlugins')` 提交 `hostRowState.off/on`。
- 允许按钮：点击中禁用、调 `/allow-bundle`、成功重拉 state + paintHost + 重画两节；tooltip 明示「允许后连接/UI/事件全局生效，且需按工作区/会话开启才对模型可见」。
- 验收序列：允许→刷新→C 三态→切 on→保存 body.on 含 bundle→重读 state 仍 on；事件刷新也走 paintHost（无旧闭包）。

## 6. 验证（阻塞验收）

1. helper：无 scopeSafe+allowlist→eligible；结构坏/平台/兼容/`compat-error`+allowlist→拒且枚举不中断；坏 allowlist 同 home 重复读 stderr 恰 1 次；ENOENT 不告警。
2. HTTP：5 条路由注册；§2 全部稳定错误码与顺序；并发 allow 不同 bundle 不丢；原子写失败无半文件；写后 invalidateScopeCache 调用；getHome 异常→400。
3. client：§1 真值表四分支（含 selected 保留三态、降级行 D）、允许后 off/on 回写（精确序列）、事件刷新 paintHost、按钮互斥/禁用/tooltip。
4. 缓存：allowlist 同长度替换 + 显式失效。
5. E2E：不设 dsh.scopeSafe，面板允许→三态→on→工具仅本会话可见；设置页仍显示未启用；清理。
6. 回归：全套单测（55→新增）、A/B/C1/C2 探针、apply dry-run；**部署前复核 stage/rebase/manifest 11 项**。
7. 文档同步：E2E-verify.ps1 / README / v8 设计旧指引全改。

## 7. 实施 / 部署

- 第一步：helper（§4）+ HTTP（§2）+ Patch 12 scopeProfileContext（§3，改 make-patches 生成源）+ 服务端/缓存测试；
- 第二步：client（§5）+ client 测试 + E2E + 文档；
- 部署：patch11-helpers.js 与 make-patches Patch 12 为单一真源 → make-patches → 核对生成物（patched 与源一致）→ 复核 stage/rebase/manifest 11 项 → dry-run → 关 DSH → apply --apply → 重启；lib 随 profile link。不手改 generated patched 文件。
