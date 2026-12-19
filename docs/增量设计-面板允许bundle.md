# 增量设计 v3：面板一键允许 bundle + 放宽作者声明（按复审 4a4759c4 修订；待审）

> 基线：v1/v2 已送审；v2 被判「先改」。v3 逐条收敛 4a4759c4 的 5 组必改。
> 用户决定不变：面板一键写 allowlist = 用户 opt-in（承担非模型副作用），**不再要求 `dsh.scopeSafe:true`**。其它已通过契约不变。

## 1. 删除 no-author-decl 硬门（复审 §1 — 明确实施动作）

- **确切代码**：`host-patch/patch11-helpers.js` 的 `hostScopeBundleCandidate` 中删除这一行：
  ```
  if (manifest.dsh?.scopeSafe !== true) reasons.push("no-author-decl");
  ```
  （当前基线 line 162 附近，仍存在；v2 只在文档写「删除」，未落到代码。）
- 删除后：作者声明字段 `dsh.scopeSafe` 完全不参与门禁；结构干净 + allowlist 命中 → eligible。
- 重生成 + 测试：`host-mask-prompt-probe` / A 探针回归；新增断言（见 §5）：无 `dsh.scopeSafe` 的 bundle + allowlist → eligible（原会 `no-author-decl`）。

## 2. 平台/兼容门（复审 §1 已确认方向）

- 在 helper 解析 manifest 后补：
  ```
  try { assertBundlePlatform(manifest.dsh?.bundle?.platforms, process.platform) } catch { reasons.push('platform') }
  let exemptions = {}
  try { exemptions = readProfileVersionExemptions(context.dir) } catch {}
  let compat
  try { compat = evaluatePluginCompatibility(manifest, exemptions) } catch { reasons.push('compat-error') }
  if (compat !== void 0 && !compat.exempted) reasons.push('compat')
  ```
- `evaluatePluginCompatibility` 抛错（malformed engines/peer）→ `compat-error` 拒，**不中断整批候选枚举**（每候选 try/catch）；这是复审 §5 的补充要求。
- 与 selected 路径（app-boot 1810-1812）重复计算无冲突（同一门禁）。

## 3. HOME 单一来源（复审 §2）

- **唯一来源 = 运行时 `ctx.get('profileContext')?.home`**：
  - app-boot `hostScopeProvisionalPatches`：`context.home` 已经来自 profileContext（启动路径传入）；
  - plugin-manager `scopeProfileContext()`：改为**只**用 `this.ownerContext.get('profileContext')?.home`，**删除** `this.profile.home ?? process.env.DSH_HOME` 回退；home 缺失 → 抛/返回标记 → `scopeCandidates` 不可用；
  - `/allow-bundle`：**按请求懒解析** `ctx.get('profileContext')?.home`，缺失 → 400 `profile-context-unavailable`，**不 fallback 到 defaultDir**；
  - 三方同源，避免 `/state` 显示可允许但 POST 400。
- `scopeCandidates` 不可用 vs `listHostPlugins` fallback：
  - `listHostPlugins` 在 `scopeCandidates` 失败时仍可用 `listBundles` 降级展示行，但降级行 `userAllowable=false` 且 `eligibleReasons=['scope-candidates-unavailable']`（明确不可用，禁止点「允许」）——区分「候选检查失败」与「真不可用」；
  - `/allow-bundle` **不做 fallback**：scopeCandidates 不可用直接 400。

## 4. `/allow-bundle` 与 userAllowable（复审 §3）

- 路由 `POST /allow-bundle {name}`：
  1. 每次请求重新 `pluginManager.scopeCandidates()`（不可用时 400）；
  2. `name` 精确匹配行 id、未选中、installed、且 `userAllowable === true`（服务端按严格规则算，不信客户端）→ 否则 400；
  3. HOME 懒解析（§3）→ 读/写 allowlist（原子、去重、坏格式视空+告警、allowWriteQueue 串行 finally 释放）→ 写后 `invalidateScopeCache()`；
  4. 响应 `{saved, name, bundles}`。
- **`/state` host row 必含 `userAllowable: boolean`**（不再是「推荐或客户端规则」——单一真源）：服务端按 `selected===false && reasons 严格等于 ['no-user-ack']` 计算；client 直接读它。
- **客户端状态机（复审 §3）**：host 行渲染三分支：
  1. `userAllowable === true`（未允许）→ 显示「允许」按钮（可点）；
  2. `userAllowable === false && provisionalEligible === true && selected === false`（已允许）→ 进入**三态**（继承/覆盖开/覆盖关），不再被 `enabled=false` 禁用；
  3. 其它（结构硬伤/selected/unknown）→ 「不可用」+ reasons tooltip。
  - 关键修正：当前 client 只按 `row.enabled === false` 禁用未选中行（line 148/170），v3 改为**按上面三分支**，允许后重拉 state 自动迁移到三态（不再依赖刷新）。
  - 「允许」按钮与三态互斥、点击中禁用、tooltip 明示全局副作用。

## 5. 坏 allowlist 告警（复审 §5）

- helper 读 `<home>/plugin-scope/scope-safe-bundles.json`：
  - ENOENT → 空 allowlist（无告警，正常）；
  - JSON 坏/结构坏 → `process.stderr.write('dsh-scope-switch: scope-safe-bundles.json invalid, treating as empty\n')`（**限频一次**）→ `no-user-ack`；
  - `/allow-bundle` 写路径同样：坏格式视空 + `ctx.logger.warn`，然后原子写新文件。
- 测试：坏 allowlist 内容 → helper 输出 `no-user-ack` 且捕获到 stderr warn；写路径注入坏格式 → 恢复为空并告警。

## 6. 验证计划（复审 §5 全部覆盖）

1. helper：无 `dsh.scopeSafe` + allowlist → eligible（原 no-author-decl 路径）；结构坏 + allowlist → 拒；平台不符/兼容冲突/`compat-error`（malformed engines 抛错）→ 拒且不中断枚举；坏 allowlist → 告警 + no-user-ack。
2. HTTP：fresh scopeCandidates 复核（伪造 rows 无效）、name 非法/过时/结构坏 → 400、HOME 懒解析（缺失→400、HOME 不一致→拒绝写）、scopeCandidates 不可用→400（无 fallback）、原子写失败→无半文件、队列并发去重、坏格式恢复、写后 invalidateScopeCache 调用。
3. client：三分支状态机（userAllowable→允许按钮；已允许→三态；硬伤→不可用）、严格 userAllowable、未知原因拒绝、按钮互斥/禁用/重画、tooltip。
4. 缓存：allowlist drift（同长度替换）+ 显式失效。
5. E2E：不设 dsh.scopeSafe，面板「允许」→三态→on→工具仅本会话可见；设置页仍显示未启用；清理。
6. 回归：全套单测（55→新增）、A/B/C1/C2 探针、apply dry-run。
7. 文档同步：E2E-verify.ps1 / README / v8 设计旧「手工 allowlist + dsh.scopeSafe」指引全改。

## 7. 实施顺序 / 部署

- 第一步：helper（§1/§2/§5）+ HTTP（§3/§4）+ 服务端/缓存测试（§6.1/2/4）；
- 第二步：client 三态机（§4）+ client 测试（§6.3）+ E2E（§6.5）+ 文档（§6.7）；
- 部署：patch11-helpers.js 单一真源 → make-patches → 检查生成物 → dry-run → 关 DSH → apply --apply → 重启；lib 随 profile link。不手改 generated patched 文件。
