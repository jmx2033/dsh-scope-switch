# 设计：允许候选 patch 普通行携带 config 字段（让 dsh-ayu 可反向启用）v6 — 待审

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

## 5. 部署（精确步骤）
1. 改单一真源 `host-patch/patch11-helpers.js`（checkRows 条件）；
2. **生成前先保存可信基线快照**：`patched/` 被 .gitignore 忽略、普通 git diff 无法判定整树差异，故运行 make-patches 前先对 `host-patch/patched/` 逐文件记录「相对路径 + SHA256」快照。可执行的 PowerShell（相对路径用 `FullName.Substring` 派生，两份快照用同一规范）：
   ```powershell
   $base = (Resolve-Path host-patch/patched).Path
   Get-ChildItem host-patch/patched -Recurse -File | ForEach-Object {
     $rel = $_.FullName.Substring($base.Length + 1)
     "$rel " + (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower()
   } | Sort-Object | Set-Content <快照文件>
   ```
   另单独记下旧 `dsh-app-boot/lib/index.js` 的 SHA256（记为 OLD_APPBOOT_SHA）。此快照即生成前基线。
3. `node host-patch/make-patches.mjs` 重新生成；生成后按同一方式再取一份逐文件+SHA256 快照，与步骤 2 基线比较：**完整路径集合必须一致**，且**只有 `dsh-app-boot/lib/index.js` 的哈希改变**，其余文件哈希逐一相同；对 app-boot 再做文本 diff，确认只有 checkRows 条件那一处改动（apply 遍历 manifest.files 写全部文件，必须确保其它 patched 产物无意外变化）。
4. `node --check host-patch/patched/dsh-app-boot/lib/index.js`（语法）。
5. 取当前 installed app-boot 的 SHA-256，路径必须来自 `host-patch/paths.mjs` 的 `APP_DSH()`（与 make-patches/apply 实际解析目标一致，避免多安装候选时校验错路径）：`Join-Path (APP_DSH()) 'dsh-app-boot/lib/index.js'`。**独立信任锚**：installed hash 必须先等于**当前 git 提交中已审查的 `host-patch/patched/dsh-app-boot/lib/index.js` 哈希**（即生成前 OLD_APPBOOT_SHA，且该值应能在 git 历史/先前审查记录中核验为已交付版本，而非仅靠本次快照自证）——确认 installed 是我们此前部署的可信版本。只有验证通过才把该哈希加入 `host-patch/deployed-previous.json` 的 `dsh-app-boot/lib/index.js` 白名单（作为可迁移旧补丁）。否则 `prevMatch=true` 只是字节相同的自我确认，不能证明来源可信；
6. `node host-patch/apply.mjs` dry-run，确认 app-boot `prevMatch=true`、无 STALE-REFUSED；
7. **关闭 DSH**（所有进程归 0）；
8. `node host-patch/apply.mjs --apply`（唯一写入命令；不用过时的 `apply-patch.cmd`），确认 wrote app-boot；
9. 重启 DSH，真机验证（§4.3）。

## 6. 结论待审
① 根因是否成立（dsh-ayu config→bad-patch、宿主原生 patch 普遍用 config）；② 放宽是否安全（config 仅 object、其它边界不变）；③ 验证计划是否充分；④ 结论：可实施 / 先改。
