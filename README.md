# dsh-scope-switch

按**工作区** / 单条**会话**开关：

1. **host 插件（设置→插件「已安装」的 bundle）** —— 关闭后该工作区/会话里它的**工具、命令、系统提示/上下文注入、技能**不生效，其它工作区/会话照常；
2. **会话预设行**（preset 组合内部行，原有能力，保留为面板第二分节）。

入口：工作区/会话三点菜单各一项「插件开关…」（`contextMenu.icon` 自绘 SVG 图标）。

## 结构

- `lib/client.js`：两节面板（`插件（已安装）` + `会话预设行`），各自三态（继承 / 覆盖开 / 覆盖关）与独立保存；自绘 SVG
- `lib/index.js`：服务名 `scopeSwitch`；`GET /plugins/dsh-scope-switch/state`（返回 `rows…` 与 `host:{rows,layer,inheritedOff,effectiveOff}`）、`POST …/apply`（`{kind,id,off,on,section:'rows'|'hostPlugins'}`）
  - `hostOffForSession(sessionId)`：host 层 off 集合（session > workspace）
  - `listHostPlugins()`：`pluginManager.listBundles()` 的已安装 bundle 行
  - host 保存只发 `host-plugins/effective-saved`；rows 保存发 `agent-preset/effective-saved`
- `lib/config.js`：`<DSH_HOME>/plugin-scope/config.json`（三块 `workspaces/sessions/hostPlugins`、`version.hwm`、`config.lastgood.json`、`config.lock` 原子写；回滚恢复三块并按差异发事件）
- `lib/policy.js`：`resolveOffRows`（会话>工作区>基础）、`resolveHostOff`（会话>工作区）、`variantSignature`、`workspaceIdForCwd`
- 测试：`node --test --test-isolation=none test/policy.test.mjs test/scope-config.test.mjs test/scope-switch-service.test.mjs test/host-plugins.test.mjs`（33 项）

## 宿主补丁（`host-patch/`，需写入安装版 `resources/app/dsh/.../@deepseek-ai/*/lib/index.js`）

`dsh-scope`（多 key view）、`dsh-agent-preset-registry`（variant generation/applied/epoch/lease）、`dsh-api-session-controller`、`dsh-subagent`、`dsh-tools`、`dsh-system-prompt`、`dsh-skill`、`dsh-commands`：

- owner（注册来源插件 package）记录：`barePackageName(this.ctx.fiber.entry.options.name)`（可沿 `fiber.parent.fiber` 上溯、带 seen 防环）；`sessionIdOfScope` 支持 agent/session、冷 lease `{sessionId}`、数组 key
- 过滤：tools（`view` 逐层先过滤 winner 再合并；restriction 记 owner，校验用未过滤全集；`admits(name,off)`）、commands（`view` 过滤）、system-prompt（section/context/variable/tools/suppressor + merge 前过滤 + `assemble` waterfall listener 跳过 + `refreshContext` 旧 accepted 处置）、skill（`listLayerCandidates` 调 provider 前过滤 + cache key 含 off 哈希）
- 流程：`host-patch/stage.mjs`（一次性初始化 original/manifest；重跑只校验，不一致 REFUSED exit 2）→ `host-patch/make-patches.mjs`（生成 `patched/`）→ `host-patch/apply.mjs`（默认 dry-run；`--apply` 两阶段：先全部备份非原件目标 → 再写；失败 exit 3/4）→ 关闭 DSH 后执行 → 重启
- 迁移白名单：`host-patch/deployed-previous.json`（上一轮已部署旧补丁 hash；命中则先备份当前文件到 `backups/`）
- 隔离探针：`prototype/host-mask-{premise,services,commands,tools,prompt,skill}-probe.mjs`（真实 cordis + Loader + mock scopeSwitch；输出 `*-output.txt`）

> 本仓库 **不包含** `host-patch/original/`、`original-extra/`、`patched/`、`node_modules/`（均为本机安装版 DSH 快照或依赖，`.gitignore` 排除）；本地需用 `stage.mjs`/`make-patches.mjs` 从已安装 DSH 重新生成。

## DSH 本体升级后（重基）

- 只更新插件（不改 DSH 安装）→ **不用**重基/重打补丁，重启 DSH（client 刷新）即可。
- **DSH 升级/重装**会覆盖 `resources/app/dsh`（新原件，补丁丢失；可能重新出现 `app.asar`）→ 关 DSH 后跑 `after-dsh-upgrade.cmd`（或手动）：
  1. `node host-patch/rebase.mjs`（dry-run）：逐文件分类 `same`（未变）/ `patched-kept`（安装目录仍是旧补丁 → 用归档的旧 original 作基底）/ `NEW-SOURCE`（新版本源码）；无 NEW-SOURCE 则不重基。
  2. `node host-patch/rebase.mjs --apply`：归档旧 `original/patched/manifest/deployed-previous` 到 `host-patch/archive/<时间戳>/` → 用新原件重写 `original/` 与 `manifest.json` → 清空 `patched/` → 自动跑 `make-patches`（新源码改了锚点会 `make-patches FAILED: pattern not found: …` 停下，先修 `make-patches.mjs`）→ 重置 `deployed-previous.json`（`patched-kept` 的旧 patched hash 作为迁移白名单）。
  3. `node host-patch/apply.mjs`（dry-run）→ `node host-patch/apply.mjs --apply` → 重启 DSH。
- 升级若重新出现 `app.asar`：按 `host-patch/deploy.mjs` / 首次部署流程把 `app.asar` 改名解包（详见 `host-patch/deploy.mjs`）。

## 已知边界

- 只覆盖模型可见四类（工具/命令/提示与上下文注入/技能）；**不做**会话事件监听类插件、客户端 UI 入口（侧栏卡片等）的作用域屏蔽；不卸载插件、不改写历史
- 生效范围：保存后下一次 `tools.resolve` / `assemble` / `list/find` / skill `collect`；已执行调用、已接受 assembly/toolSet、历史内容不追溯
- 身份映射：`owner` 键 = package 名（`barePackageName(entry.options.name)`）；非包名 entry（相对路径/file URL）→ unmapped 不归属、不猜；bundle 插入非本包名 entry 的漏控在探针中暴露
- 部署：需先关闭 DSH（运行中的进程锁文件）；解包目录加载（`app.asar` 已改名为 `app.asar.bak-scope-*`）；`rollback.mjs` 回滚部署
