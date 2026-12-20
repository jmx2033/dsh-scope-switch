# 增量设计：修复 junction/symlink 包的 name-outside-package 误判 — 待审

> 背景：`dsh-unity-mcp` / `dsh-godot-mcp` 的 patch 修掉 `config:{}` 笔误后，仍显示「不可用」，原因 `name-outside-package`。排查确认是安全门对 junction 包的误判，非插件问题。

## 1. 根因（实测）
- `hostScopeBundleCandidate` 里 `dir = realpathSync(resolveBundleDir(...))`（patch11-helpers.js:113）。
- 对 junction 包（profile/node_modules/dsh-unity-mcp 是 junction → D:\Unity\dsh-unity-mcp）：`dir` 变成真实仓库路径 `D:\Unity\dsh-unity-mcp`。
- name 校验（:142-144）：`createRequire(join(dir,"package.json")).resolve(row.name)` —— 从真实仓库路径 require 包名 `dsh-unity-mcp`，node_modules 里没有该名字的链接（链接只在 profile 目录）→ `MODULE_NOT_FOUND` → `name-outside-package`。
- 实测：从 profile 原始 junction 路径 require → `D:\Unity\dsh-unity-mcp\lib\index.js`；从 realpath dir require → MODULE_NOT_FOUND。
- 非 junction 包（普通目录）行为不变。

## 2. 修复（最小改动，单一真源 patch11-helpers.js）
- 在 :113 保留**原始包路径**（未 realpath）：`let linkDir = ""; try { linkDir = resolveBundleDir(...); } catch {}; dir = realpathSync(linkDir)`。
- `checkRows` 的 name 解析改用 `linkDir`：`createRequire(join(linkDir, "package.json")).resolve(row.name)`（:142）。
- `rel` 基准仍用 `realpathSync(dir)`（真实仓库）：`relative(realpathSync(dir), realpathSync(resolved))`（:143 不变）。
- 其它校验（patch-outside :153 等）不变。
- 效果：resolved 从 junction 路径解析成功 → realpath 到真实仓库文件 → rel 落在真实仓库内 → 合法。非 junction 包 linkDir===dir，行为完全一致。

## 3. 安全性论证
- 防伪造目标不变：仍要求 patch 的 name 能解析到**该 bundle 目录内**的文件（realpath 后比较）。
- junction 是可信场景：resolveBundleDir 由 profile 的 bundleKey 解析，指向 profile 声明的包；junction 只是文件系统布局，不改变"name 必须落在该包目录内"的约束。
- 不引入新的绕过：linkDir 与 dir 指向同一包（一个是 junction 入口、一个是 realpath 目标），require 结果仍要 realpath 后落在真实包目录内；指向包外的 name 仍被拒。

## 4. 验证计划
1. helper 探针新增：junction 包（临时目录建 junction/symlink 指向真实包）→ `name-outside-package` 不再出现、eligible（配合 allowlist）；非 junction 包行为不变；指向包外的 name 仍拒。
2. 回归：allow-helper-probe 4/4、A 探针 42/42、全套 71/71、语法、apply dry-run。
3. 真机：unity/godot 的原因码从 `name-outside-package` 消失 → 若只剩 no-user-ack 则变「可允许」（用户点允许即可反向启用）。

## 5. 部署
patch11-helpers.js 单一真源 → make-patches 重生成 app-boot → 核对生成物 → 更新 deployed-previous 哈希 → dry-run → 关 DSH → apply → 重启。仅改 helper（宿主补丁），不动 lib。

## 6. 结论待审
① 根因与修复是否正确；② 安全性是否无损；③ 是否可实施。
