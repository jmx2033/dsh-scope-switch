# 增量设计 v4：面板一键允许 bundle + 放宽作者声明（按复审 6a76610b 修订；待审）

> 基线：v3 已送审，复审判「先改」。v4 逐条收敛 6a76610b 的 5 组必改。
> 用户决定不变：面板一键写 allowlist = 用户 opt-in（承担非模型副作用），不再要求 `dsh.scopeSafe:true`。其它已通过契约不变。
> v4 聚焦：① §4 状态机保留 selected 行三态；② 允许后集合回写；③ HTTP 接线/注册；④ 明确 HOME 缺失与 scopeCandidates 失败的判定顺序；⑤ 生成源为 make-patches；⑥ 告警限频断言。

## 1. §4 状态机修正（复审① — 不能禁用 selected 行）

- 当前 client 的 `isDisabled = (row) => row.enabled === false`：host 行 `enabled` 来自 `selected`（listHostPlugins 里 `enabled: r.selected === true`），所以**所有未选中行都被禁用**——包括「已允许、可三态」的行。v4 改为：
  ```
  host 行渲染三分支（按服务端字段）：
    A) row.selected === true                     → 三态（原有行为，完全保留，不受 allow/eligible 影响）
    B) row.selected === false && row.userAllowable === true  → "允许"按钮（可点）
    C) row.selected === false && row.provisionalEligible === true && row.userAllowable === false
                                                 → 三态（已允许，可开关；不再被 enabled=false 禁用）
    D) 其它（selected=false 且结构硬伤/未知）      → "不可用" + reasons tooltip（不可点）
  ```
- 判定顺序固定：A → B → C → D；**不用 `row.enabled` 决定是否禁用**（`enabled` 仅作展示），全部按上面四分支。
- 服务端 `/state` host row 保证带 `selected` / `userAllowable` / `provisionalEligible` / `eligibleReasons` 四个字段（listHostPlugins 已透出前三个，`userAllowable` v4 必加）。

## 2. 允许后集合回写（复审②）

- 当前 `openPanel` 的 `saveSection` 闭包持有 `hostState`（`renderRows` 返回的 `{off,on}` 集合）。重拉 state 后若只重绘、不更新闭包 → 用户点「允许」后切三态再保存，仍提交旧集合。
- 修复：把 host 行状态放在**可变引用**：
  ```
  const hostRowState = { off: new Set(), on: new Set() }
  const paintHost = (host) => { const s = renderRows(...); hostRowState.off = s.off; hostRowState.on = s.on; return s }
  ```
  - 首次加载、允许成功后重拉、事件刷新后重拉 → 都走 `paintHost`，更新同一 `hostRowState`；
  - `saveSection('hostPlugins')` 提交 `hostRowState.off/on`，不用旧闭包变量。
- 测试（复审②要求）：client VM 冒烟「允许→刷新→三态→切 on→保存」后断言保存 body 的 `on` 含该 bundle；再重读 state 仍 on。

## 3. HTTP 接线与注册（复审③）

- `createHttpHandler(svc, deps)` 增加 `deps`（`{ getHome, logger }`）或等价：
  - `getHome()`：按请求从 `ctx.get('profileContext')?.home` 懒解析（apply(ctx) 注入闭包），**不 fallback**；缺失返回 `null`；
  - `logger`：apply(ctx) 注入 `ctx.logger`（用于坏格式告警）。
  - svc 上不再持有 home（避免 apply 时未就绪）。
- `apply(ctx)` 的 webServer.register 路径清单加 `ROUTE_BASE + '/allow-bundle'`（现有 `/state /apply /events /dropBundleEverywhere`）。
- `/allow-bundle` 处理：
  1. `const home = deps.getHome()`，缺失 → 400 `{error:'profile-context-unavailable'}`；
  2. `const candidates = await svc.scopeCandidates()`（svc 暴露，内部用 `pluginManager.scopeCandidates()`），失败/不可用 → 400 `{error:'scope-candidates-unavailable'}`，**不走 listBundles fallback**；
  3. `name` 精确匹配 `candidates` 行 id、未选中、installed、`userAllowable` → 否则 400（类型化错误码）；
  4. 原子写 allowlist（§5）、写后 `invalidateScopeCache()`；
  5. 响应 `{saved:true, name, bundles}`。
- **判定顺序固定**：HOME 缺失 → scopeCandidates 不可用 → name/userAllowable → 写入；每个错误稳定返回固定 code（测试断言）。
- 测试：注册路径清单断言（4→5 条）、HOME 缺失 400、scopeCandidates 失败 400 无 fallback。

## 4. HOME 单一来源与 scopeProfileContext（复审④）

- `ctx.get('profileContext')?.home` 是**唯一**来源：
  - app-boot `hostScopeProvisionalPatches`：`context.home`（启动路径注入，同源）；
  - **Patch 12 的 `scopeProfileContext()`**（在 `host-patch/make-patches.mjs` 的 Patch 12 HELPERS 里生成，不是直接改 patched 文件）：改为 `return this.ownerContext.get('profileContext')?.home ? { dir, home, installAnchor, patchPath, overlays: [] } : null`（**确定信号 = null**；删除 `profile.home ?? process.env.DSH_HOME` 回退）；
  - `/allow-bundle`：`deps.getHome()` 同样规则，缺失 → null → 400。
- 三方「缺 HOME」统一返回 null/400，**不混用 throw 与 marker 两种约定**。
- 生成源：改 `make-patches.mjs` 的 Patch 12 HELPERS 字符串 → 重跑 make-patches → 核对 `patched/dsh-plugin-manager/lib/index.js` 的 `scopeProfileContext` 文本；C1 测试（直接 import patched prototype 方法）回归。
- **注意**：当前运行时 `profileContext` 服务是否暴露 `home` 字段需实现时核对（plugin-manager 用 `this.profile` 与其 inject 的 profileContext）；若该服务确有 home，直接用；若没有，则**唯一来源改为从 `ctx.get('profileContext')` 的公开属性或 profile 目录派生**（不允许 env fallback），并在实现时记录确切字段名。

## 5. 坏 allowlist 告警与限频（复审⑤）

- helper：`hostScopeBundleCandidate` 读 allowlist 时在模块级用一个 `Set` 记录已告警的目录，坏格式只 `process.stderr.write` 一次（限频），视作空 → `no-user-ack`；
- `/allow-bundle` 写路径：`deps.logger.warn('[dsh-scope-switch] scope-safe-bundles.json invalid, treating as empty')` 一次，然后原子写新文件；
- 测试：同一坏 allowlist 目录连续调 candidate 两次 → stderr warn 恰 1 次；写路径注入坏格式 → 捕获 logger.warn 且文件内容恢复为合法 `{bundles:[...]}`；`evaluatePluginCompatibility` 抛错（malformed engines）→ `compat-error` 拒且不中断后续候选枚举。

## 6. 验证计划（复审⑤ + 全部）

1. helper：无 scopeSafe + allowlist → eligible；结构坏/平台/兼容/`compat-error` + allowlist → 拒；坏 allowlist → 限频 1 次 stderr + no-user-ack；候选枚举不中断。
2. HTTP：注册路径 5 条、HOME 缺失 400、scopeCandidates 失败 400 无 fallback、name 非法/结构坏 400、原子写失败无半文件、队列并发去重、写后 invalidateScopeCache、坏格式恢复+warn。
3. client：四分支状态机（A selected 三态保留 / B 可允许 / C 已允许三态 / D 硬伤不可用）、允许后 off/on 集合回写（VM 测保存到 body 的 on）、按钮互斥/禁用/重画、tooltip。
4. 缓存：allowlist 同长度替换 + 显式失效。
5. E2E：不设 dsh.scopeSafe，面板「允许」→三态→on→工具仅本会话可见；设置页仍显示未启用；清理。
6. 回归：全套单测（55→新增）、A/B/C1/C2 探针、apply dry-run。
7. 文档同步：E2E-verify.ps1 / README / v8 设计旧指引全改。

## 7. 实施 / 部署

- 第一步：helper（§1/§4/§5）+ HTTP（§3）+ 服务端/缓存测试；
- 第二步：client（§1/§2）+ client 测试 + E2E + 文档；
- 部署：patch11-helpers.js + make-patches Patch 12 为单一真源 → make-patches → 核对生成物 → dry-run → 关 DSH → apply --apply → 重启；lib 随 profile link。不手改 generated patched 文件。
