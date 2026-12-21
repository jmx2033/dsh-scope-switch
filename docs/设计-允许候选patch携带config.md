# 设计：允许候选 patch 普通行携带 config 字段（让 dsh-ayu 可反向启用）v8 — 待审

> 目标：`@local/dsh-ayu`（全局启用的核心人格插件）改为全局未启用后，能按工作区/会话反向启用。
> 前置已完成（实测）：移除 profile 幽灵 bundle `dsh-doubao-director` 后 ledger 干净；`ayu-dialog-binding` 已成功反向启用（allow→on→工具在本会话可见、其它会话屏蔽、热更新无需重启）。

## 1. 根因（实测确凿）
- 把 `@local/dsh-ayu` 从 selected 移除后，它的候选检查结果是 `reasons=["bad-patch","no-user-ack"]`（`foreign-id` 是幽灵 bundle 未移除时的假象，移除后消失）。
- `bad-patch` 来自 `hostScopeBundleCandidate` 的 `checkRows`：`if (typeof row.name !== "string" || row.group !== void 0 || row.config !== void 0) { reasons.push("bad-patch"); continue; }` —— 普通行带 `config` 被拒。
- dsh-ayu 的 patch 只有 1 个 entry：`{id: ayu, name: '@local/dsh-ayu', config: {enabled, scope, variant, ...}}`，config 是它传参的**必要且合法**方式。
- **对照**：宿主核心 patch `dsh-base/cordis.patch.yml` 有 **35 处 `config:`**，说明 config 是宿主 patch 方言的标准合法字段。我们安全门拒绝 config 属于过严，与宿主实际方言不符。

## 2. 修复（最小、证据扎实）
- 在 `hostScopeBundleCandidate` 的 `checkRows` 普通行分支，允许 `config` 字段存在，但校验其形态为 plain object（非数组、非 null、非 JS 表达式），与宿主 patch 方言一致：
  ```
  if (typeof row.name !== "string" || row.group !== void 0
      || (row.config !== void 0 && (!hostScopePlain(row.config) || isJsExpr(row.config)))) { reasons.push("bad-patch"); continue; }
  ```
  - `hostScopePlain` 是 helper 已有的判定：`o !== null && typeof o === "object" && !Array.isArray(o)`（即"解析后的字面 record"，非 null、非数组；不强制原型为 Object.prototype）。候选来自 YAML/JSON 解析，config 必为字面 record，故足够；嵌套 `!!js` 值是宿主标准 config 方言（如 dsh-base 的 disabled 表达式），`isJsExpr(row.config)` 只检查 config 本身是否为根级 JS 表达式，不拒绝嵌套值。
- 保留：id/name/group 的 JS 表达式拒绝、字段白名单（id/name/group/config）、foreign-id/foreign-name、包身份 realpath、平台/兼容、allowlist——安全边界不降。
- 仅放宽"普通行可带合法 config object"，与宿主原生 patch 对齐。

## 3. 安全性论证
- **表达式边界（明确）**：
  - 结构字段（row 的 `id`/`name`/`group`）的 JS 表达式仍拒（`isJsExpr(row.name/id/group)` → bad-patch/js-expression）；
  - `config` **根级**是 JS 表达式（`config: !!js "..."`）仍拒（`isJsExpr(row.config)` → bad-patch）；
  - `config` **内部嵌套**的 `!!js` 值（如 `enabled: !!js "..."`、`disabled: !!js ...`）**保留**——这是宿主标准 config 方言（dsh-base 35 处 config 中的 disabled 等），由**用户 allowlist opt-in 承担信任**：只有用户显式「允许」该 bundle 后它才被装载，嵌套表达式才生效。安全门只保证结构合法与来源真实，不审查用户已信任插件的 config 内容。
- 不放宽：任意字段（白名单仍只允许 id/name/group/config）、结构字段与 config 根级 JS 表达式、包身份 realpath、id 冲突、allowlist。
- config 只作为插件自身配置传入，不参与 loader 装配结构（entry id/name/group 才是结构），允许 config object 不改变"候选必须解析到该包目录内"的核心约束。
- 与宿主方言一致：宿主自己大量用 config 与嵌套表达式，我们允许它只是"看得懂宿主能看懂的东西"，信任边界由用户 allowlist 把守。

## 4. 验证计划
1. 助手探针（allow-helper-probe 扩充，**经宿主 YAML `load` 路径构造 patch 行**，而非手写 JS 对象）：正例——普通行带合法 config object（含嵌套 `!!js` 值，用 `!!js` 字面量经 load 解析）→ 配合 allowlist eligible，**并断言该嵌套 `!!js` 节点原样保留在 `hostScopeProvisionalPatches()` 返回的 patch 中**（证明不只是"候选通过"，而是配置真的进入装载）；负例——config 为 null/标量/数组/根级 `!!js` 表达式 → bad-patch；交叉负例——带合法 config 但 disallowed-field / foreign-id / foreign-name / name-outside-package 仍分别拒绝；保留原有字段白名单负例。通过真实解析证明"根级 `!!js` 拒、嵌套 `!!js` 保留"的不同处理。
2. 实测：dsh-ayu 从 selected 移除后，候选 reasons 从 `bad-patch` 变为只剩 `no-user-ack`；allow→on→人格注入/工具按会话生效。
3. 真机：dsh-ayu 全局未启用，当前会话 on 生效、其它会话不注入；设置页仍显示未启用。
4. 回归：精确命令 `node --test test/*.test.mjs`（实跑数为准，当前 82：10 文件）；探针**全量执行**（当前 16 个 `prototype/*-probe.mjs`）。PowerShell 命令（默认 shell，可聚合任一失败）：
   ```powershell
   $fail = 0
   Get-ChildItem prototype/*-probe.mjs | ForEach-Object { node $_.FullName | Select-Object -Last 1; if ($LASTEXITCODE -ne 0) { $fail++ } }
   if ($fail -gt 0) { throw "$fail probe(s) failed" }
   ```
   `node host-patch/apply.mjs` dry-run。注意：测试须隔离 DSH_HOME（G3-1/G3-2 已改为临时 home），否则真实 allowlist 会污染"无禁用配置 off=[]"断言。

## 5. 部署（精确步骤，全部命令可执行）
> 信任模型：`host-patch/patch11-helpers.js` 与 `host-patch/make-patches.mjs` 是 **git tracked、已审查**的源码；`patched/` 被 .gitignore 忽略、无 git 历史，不能作为信任锚。信任锚 = **当前已审查源码能复现出 installed 哈希**。

在 PowerShell 中执行以下步骤（工作目录 = 插件根）：

1. **改源码前先验证信任锚**：make-patches 的基底是 gitignore 的 `original/`，信任链起点是它必须与 tracked `manifest.json` 对应 sha256 一致（fail-closed）。先校验，再用当前（未改的）tracked 源码重新生成一次并比对 installed：
   ```powershell
   # 校验 original 基底（Node 读 manifest 原件哈希 + 算 original 实际哈希，不一致即 throw）
   node --input-type=module -e "import { readFileSync } from 'node:fs'; import { createHash } from 'node:crypto'; const m=JSON.parse(readFileSync('host-patch/manifest.json','utf8')); const f=m.files.find(x=>x.rel==='dsh-app-boot/lib/index.js'); const h=createHash('sha256').update(readFileSync('host-patch/original/dsh-app-boot/lib/index.js')).digest('hex'); if(f.sha256!==h) throw new Error('original/manifest sha mismatch: '+h+' != '+f.sha256); console.log('original/manifest OK')"
   if ($LASTEXITCODE -ne 0) { throw "original 基底校验失败" }
   node host-patch/make-patches.mjs
   if ($LASTEXITCODE -ne 0) { throw "make-patches 失败（信任锚生成）" }
   $appboot = (Get-FileHash 'host-patch/patched/dsh-app-boot/lib/index.js' -Algorithm SHA256).Hash.ToLower()
   ```
   由 Node 取 installed 路径（避免 PowerShell 拼接错误；APP_DSH() 来自 paths.mjs，与 make-patches/apply 同一解析目标）：
   ```powershell
   $inst = node --input-type=module -e "import { APP_DSH } from './host-patch/paths.mjs'; import { join } from 'node:path'; console.log(join(APP_DSH(), 'dsh-app-boot', 'lib', 'index.js'))"
   $instHash = (Get-FileHash $inst -Algorithm SHA256).Hash.ToLower()
   if ($instHash -ne $appboot) { throw "installed hash 与当前已审查源码生成物不一致（$instHash != $appboot）— 停止，先排查来源" }
   ```
   通过即证明：installed 来自当前已审查源码（可复现），可信。**保存两个快照文件路径变量**供后续比对：
   ```powershell
   $snapBefore = Join-Path $env:TEMP 'scope-switch-patched-before.txt'
   $base = (Resolve-Path host-patch/patched).Path
   Get-ChildItem host-patch/patched -Recurse -File | ForEach-Object {
     $rel = $_.FullName.Substring($base.Length + 1)
     "$rel " + (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower()
   } | Sort-Object | Set-Content $snapBefore
   ```

2. 改单一真源 `host-patch/patch11-helpers.js`（checkRows 条件）。

3. 重新生成并比对整树：
   ```powershell
   node host-patch/make-patches.mjs
   if ($LASTEXITCODE -ne 0) { throw "make-patches 失败（变更后生成），不得用残留旧 patched 比对" }
   $snapAfter = Join-Path $env:TEMP 'scope-switch-patched-after.txt'
   $base = (Resolve-Path host-patch/patched).Path
   Get-ChildItem host-patch/patched -Recurse -File | ForEach-Object {
     $rel = $_.FullName.Substring($base.Length + 1)
     "$rel " + (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower()
   } | Sort-Object | Set-Content $snapAfter
   $diff = Compare-Object (Get-Content $snapBefore) (Get-Content $snapAfter)
   ```
   验收（单文件内容变化会产生两条 Compare-Object 记录：旧、新各一条）：`$diff` 的记录必须**恰好两条**，且两条的**路径部分**（每行 hash 前的相对路径）都等于 `dsh-app-boot/lib/index.js`——即正反各一条、无其它路径差异；路径集合一致、其它文件哈希逐一相同。对 app-boot 再做文本 diff，确认只有 checkRows 条件那一处改动（apply 遍历 manifest.files 写全部，必须确保其它产物无意外变化）。

4. `node --check host-patch/patched/dsh-app-boot/lib/index.js`（语法）。

5. 把 installed 哈希（即步骤 1 的 `$instHash`，已验证来自可信源码）加入 `host-patch/deployed-previous.json` 的 `dsh-app-boot/lib/index.js` 白名单，作为可迁移旧补丁。

6. `node host-patch/apply.mjs` dry-run，确认 app-boot `alreadyPatched=true` / `prevMatch=true`、无 STALE-REFUSED。

7. **关闭 DSH**（所有进程归 0）。

8. `node host-patch/apply.mjs --apply`（唯一写入命令；不用过时的 `apply-patch.cmd`），确认 wrote app-boot。

9. 重启 DSH，真机验证（§4.3）。

## 6. 结论待审
① 根因是否成立（dsh-ayu config→bad-patch、宿主原生 patch 普遍用 config）；② 放宽是否安全（config 仅 object、其它边界不变）；③ 验证计划是否充分；④ 结论：可实施 / 先改。
