# 增量设计 v2：面板一键允许 bundle + 放宽作者声明（按复审 6d1fe4bb 修订；待审）

> 基线：设计 v1（docs/增量设计-面板允许bundle.md）已送审，复审 6d1fe4bb 判「先改」。v2 逐条收敛 6 组必改。
> 用户决定不变：面板一键写 allowlist，allowlist 即用户 opt-in（自行承担非模型副作用），**不再要求 `dsh.scopeSafe:true`**。
> 其它已通过契约（身份映射/ledger/fail-closed/锁序/事件）不变。

## 1. 平台兼容门（复审② — 真实缺口）

- 事实：`host-patch/patch11-helpers.js` 的 `hostScopeBundleCandidate` **没有** `assertBundlePlatform` / `evaluatePluginCompatibility`；app-boot `loadProfileDirectory`（1811-1812）只对 **selected** bundles 做这两项，provisional bundle 不在 selected → 绕过。
- 修复：在 `hostScopeBundleCandidate` 里、解析 manifest 成功后加：
  ```
  try { assertBundlePlatform(manifest.dsh?.bundle?.platforms, process.platform) } catch(e) { reasons.push('platform'); }
  const compat = evaluatePluginCompatibility(manifest, readProfileVersionExemptions(context.dir));
  if (compat !== void 0 && !compat.exempted) reasons.push('compat');
  ```
  - `assertBundlePlatform`/`evaluatePluginCompatibility`/`readProfileVersionExemptions` 都是 app-boot 同模块已有符号（make-patches 注入在同一作用域）。
  - 重生成后探针回归：平台不符 / 兼容冲突 + allowlist → 仍拒；文档措辞改为「安全门含平台+兼容」。
- 结论：v1 文档声称「平台兼容全部保留」与代码不符，v2 以**真实补齐**为准。

## 2. `/allow-bundle` 服务端边界（复审③）

- 请求 `POST /plugins/dsh-scope-switch/allow-bundle`，body `{name}`（string，非空）。
- **每次请求重新取权威状态**（不信客户端 /state 缓存）：
  1. `const rows = await svc.hostRows()`（内部重新调 `pluginManager.scopeCandidates()`，参考 listHostPlugins）；若 scopeCandidates 不可用 → 400 `scope-candidates-unavailable`；
  2. `const row = rows.find(r => r.id === name)`；无 → 400 `unknown-bundle`；
  3. 行必须 `selected === false` 且 `installed !== false`；拒绝 `selected` 行（无意义）与 `unresolved/not-bundle/selected-unknown/prior-idless/prior-opaque/bad-group` 等结构/状态原因（用 reasons 精确判定，见 §4）；
  4. userAllowable 判定通过（§4）。
- **HOME 单一规则**：以运行时 `ctx.get('profileContext')?.home` 为权威；**按请求懒解析**（apply 时可能未就绪），拿不到 → 400 `profile-context-unavailable`（不用 defaultDir 回退写错目录）；app-boot `hostScopeProvisionalPatches` 与 plugin-manager `scopeProfileContext` 都读同一个 `context.home`，三方同源。
- **写入**：`<home>/plugin-scope/scope-safe-bundles.json`；读现有：
  - ENOENT → `{bundles:[]}`；JSON 坏/结构坏 → 视作空 + `ctx.logger.warn('[dsh-scope-switch] scope-safe-bundles.json invalid, treating as empty')`；
  - 追加 name（去重），原子写（tmp→fsync→rename，失败清理 tmp、返回失败不产生半文件）；
  - 响应 `{saved:true, name, bundles:[...]}`。
- **allowWriteQueue**：插件级 Promise 链串行，finally 释放（失败后仍可继续）；并发读改写去重不丢更新。
- **写后失效**：成功写后调 `ctx.get('pluginManager')?.invalidateScopeCache?.()`（显式，不依赖 mtime 采样）；app-boot 每次读 allowlist 无缓存。
- 路由注册：apply(ctx) 的 webServer.register 清单加 `/allow-bundle`。
- `/state` 增 `host.allowlist: string[]`（从同一权威文件读，同源）。

## 3. client「允许」按钮（复审⑤ — 严格判定）

- 服务端在 `/state` 的 host 行输出 **`userAllowable: boolean`**（推荐）或 client 用严格规则：
  - **严格规则**：`row.selected === false && Array.isArray(row.eligibleReasons) && row.eligibleReasons.length === 1 && row.eligibleReasons[0] === 'no-user-ack'`。
  - 未知/未列出的原因一律不可用（防漏：helper 原因全集含 `bad-group/not-bundle/prior-idless/prior-opaque/selected-unknown/unresolved/...`）。
  - 服务端 `userAllowable` 计算用同一严格规则（单一真源），client 优先用它；两个都对。
- 按钮：不可用行且 userAllowable → 显示「允许」（可点），点击 `POST /allow-bundle {name}`，点击中禁用，成功后重拉 `/state` 并重画两节；tooltip 明示「允许后它的连接/UI/事件会在全局生效，且需按工作区/会话开启才对模型可见」。
- 其它不可用行 → 仍「不可用」+ reasons tooltip；「允许」与三态按钮互斥。

## 4. 缓存失效（复审④）

- 成功写 allowlist 后显式 `pluginManager.invalidateScopeCache()`（§2），并加测试：
  - 同长度快速替换 allowlist（mtime/size 可能不变）→ 写后调用 invalidate → candidate 变化；
  - 验证 stamp 含 allowlist mtime 的既有 C1b 用例 + 新增显式失效用例；
  - 文档写明 mtime/size 的局限与显式失效为兜底。

## 5. 验证计划（复审⑥）

1. helper：无 `no-author-decl` 后，结构干净 + allowlist → eligible；**结构坏（foreign-id/bad-patch/...）+ allowlist → 仍拒**；平台不符/兼容冲突 + allowlist → 拒（新增）；坏 allowlist → 告警 + no-user-ack。
2. HTTP：fresh scopeCandidates 二次校验（伪造 rows 无效）、非法/过时/结构坏 name → 400、profileContext.home 懒解析（缺失 → 400、HOME 不一致 → 拒绝写错目录）、原子写失败（注入）→ 无半文件、队列并发去重、坏格式 allowlist 恢复为空、写后 invalidateScopeCache 被调用。
3. client：严格 `userAllowable` 判定（仅 no-user-ack → 允许；多原因/未知原因 → 不可用），按钮互斥/点击中禁用/成功后重画；tooltip 文案。
4. 缓存：allowlist drift（同长度替换）显式失效用例。
5. E2E：不设 `dsh.scopeSafe`，面板点「允许」→ 变三态 → on → 工具仅本会话可见；设置页仍显示未启用；清理。
6. 回归：全套单测、A/B/C1/C2 探针、`apply.mjs` dry-run。
7. 文档同步：`E2E-verify.ps1`、`README.md`、`docs/反向启用-全局禁用bundle按作用域启用-设计.md` 里旧的「手工 allowlist + dsh.scopeSafe=true」指引改为「面板允许」。

## 6. 实施顺序（复审⑧）

- 第一步：helper（§1）+ HTTP（§2）+ 服务端/缓存测试（§4）；
- 第二步：client（§3）+ client 测试 + E2E（§5.5）+ 文档同步（§5.7）；
- 第一步完成时服务端已严格拒绝结构硬伤，安全责任不放在 UI。

## 7. 部署

patch11-helpers.js 是 make-patches 单一真源；stage/rebase FILES 已含 app-boot/plugin-manager（11 项）。实施后 make-patches → 检查生成物 → dry-run → 关 DSH → apply --apply → 重启；lib 随 profile link 生效。不手改 generated patched 文件。
