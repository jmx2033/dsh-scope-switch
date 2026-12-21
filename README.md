# dsh-scope-switch

在 **DeepSeek Harness (DSH)** 里按**工作区**或单条**会话**开关插件能力：

1. **插件（已安装的 host 插件 / bundle）**：关掉后，在该工作区/会话里它的 **工具、命令、系统提示与上下文注入、技能** 都不生效；其它工作区/会话照常。
2. **会话预设行**（preset 组合内部行）：原有的按作用域开关 preset 行的能力，保留为面板第二节。

入口：**工作区**和**会话**的「⋯」三点菜单 →「插件开关…」（带自绘 SVG 图标）。

---

## 目录

- [界面怎么用](#界面怎么用)
- [三态按钮是什么意思](#三态按钮是什么意思)
- [生效范围与边界](#生效范围与边界)
- [配置与存储](#配置与存储)
- [HTTP 接口与服务](#http-接口与服务)
- [安装 / 部署](#安装--部署)
- [更新](#更新)
- [开发与测试](#开发与测试)
- [排错](#排错)
- [仓库说明](#仓库说明)

---

## 界面怎么用

点「⋯」→「插件开关…」打开面板（工作区面板 / 本会话面板）。面板两节，**各自有「保存」按钮**：

| 分节 | 列什么 | 关掉后的效果 |
|---|---|---|
| **插件（已安装）** | 设置→插件里「已安装」的 bundle（`pluginManager.listBundles()`；如 `@local/dsh-blog-material`、`dsh-whale-widget`、`@local/dsh-chthink`…） | 该工作区/会话内此插件的工具 / 命令 / 提示与上下文注入 / 技能不生效 |
| **会话预设行** | 当前（默认）preset 的 `compositionInventory` 行（如 `tool-bash`、`compaction` 等） | 该工作区/会话里这行（由它组成的能力）按原有 preset-variant 机制不生效 |

- 每行一个三态按钮，点击循环 `继承 → 覆盖·开 → 覆盖·关 → 继承`；**只有点「保存」才写入**，只保存所属那一节，不影响另一节。
- 每行右侧灰字是 id（host 插件行即 package 名）。
- 行不可改的情况：
  - host 插件行：该 bundle 在全局未启用但结构安全 → 显示 **允许**（点它写入用户 allowlist，之后按工作区/会话开启即可反向启用）；有结构/平台/兼容硬伤或 selected 未知 → 显示 **不可用**（原因见 tooltip）。
  - preset 行：属于「基础禁用」（`baseDisabled`）→ 显示 **基础禁用**（只能改非基础行）。
- 打开面板时读 `GET /state`；保存调 `POST /apply`（带 `section`）。

## 三态按钮是什么意思

三态表示「**本范围有没有自己对这一条设规则**」：

| 按钮 | 含义（以本会话面板为例） |
|---|---|
| **继承·开** | 本会话没有自己设规则，跟随上级；上级结果是开 → 当前生效 |
| **继承·关** | 本会话没有自己设规则，但上级（如工作区）关了它 → 当前被屏蔽 |
| **覆盖·关** | 本会话**明确关掉**它（不管工作区开不开） |
| **覆盖·开** | 本会话**明确开启**它（即使工作区关了，也在本会话恢复） |

优先级：**会话 > 工作区 > 默认**。

- host 插件节：默认全开；工作区可「关掉」；某个会话可再「覆盖·开」撤销（会话例外），或自己「覆盖·关」。
- preset 行节：还有一层 `baseDisabled`（基础禁用，不可覆盖）——合并规则见 `lib/policy.js resolveOffRows`。
- 例：工作区面板把 `@local/dsh-blog-material` 置 `覆盖·关` → 该工作区会话继承到 `继承·关`；在某会话面板把它置 `覆盖·开` → 只该会话恢复。

## 生效范围与边界

**会屏蔽的（模型可见四类）**
- 工具：`dsh-tools`（`view/definitions/executable/toolSet`；含同层/祖先层的同名回溯、restriction 校验不因 off 变 unknown）
- 命令：`dsh-commands`（`list/find/execute` → `view`）
- 系统提示 / 上下文注入：`dsh-system-prompt`（section / context / variable / tool providers / `suppressRuntimeContext`；`system-prompt/assemble` waterfall listener；`refreshContext` 旧 accepted 条目）
- 技能：`dsh-skill`（provider `list/get` 调用前过滤、runtime skill、缓存 key 含 off 哈希）

**不会屏蔽的（已明确不做）**
- 会话事件监听类插件（如 `time-feeling` 这种每轮触发/注入的全局事件 listener）；
- 客户端 UI 入口（侧栏卡片、会话视图格子、面板按钮等）；
- 不卸载插件、不改写会话历史内容。

**生效时机**：保存后下一次 `tools.resolve`（下个 step）/ `assemble` / `list|find` / skill `collect` 生效；**已进入执行的调用、已接受的 assembly/toolSet、已写入历史**不追溯。
**owner 识别**：注册来源插件 = `barePackageName(ctx.fiber.entry.options.name)`（沿 `fiber.parent.fiber` 上溯、seen 防环）；非包名 entry（相对路径/file URL）→ 不归属任何 package（不会被关，不猜）；bundle 插入了非本包名 entry 的漏控见 `prototype/` 探针说明。

## 配置与存储

`<DSH_HOME>/plugin-scope/config.json`（DSH_HOME 默认 `~/.dsh`）：

```json
{
  "workspaces": { "<workspaceId>": { "off": ["<rowId>"], "on": [] } },
  "sessions":   { "<sessionId>":   { "off": [], "on": ["<rowId>"] } },
  "hostPlugins": {
    "workspaces": { "<workspaceId>": { "off": ["@local/dsh-blog-material"], "on": [] } },
    "sessions":   { "<sessionId>":   { "off": [], "on": [] } }
  },
  "version": 11,
  "updatedAt": "..."
}
```

- `workspaces/sessions` = **preset 行**层；`hostPlugins.workspaces/sessions` = **host 插件**层（package 名）。`off` 关、`on` 开（`on` 撤销 `off`；同一行同时出现时以 `on` 为准，写入时规范化）。
- 旧文件缺 `hostPlugins` 视作空（向后兼容）。
- 其它文件：`config.lastgood.json`（三块快照，回滚用；旧快照缺 host 按空）、`config.lock`、`version.hwm`。写入原子（tmp→fsync→rename）+ 锁内读改写；保存失败/回滚按 `step` 返回错误码。
- 回滚（`rollback`）恢复**整份三块**并按两节实际差异发事件（rows 变 → `agent-preset/effective-saved`；host 变 → `host-plugins/effective-saved`；都变 → 两个；都不变不发）。

## HTTP 接口与服务

- 服务：`ctx.provide('scopeSwitch', svc)`，含 `hostOffForSession(sessionId) → string[]`、`listHostPlugins()`、`listRows()`、`resolve(...)`、`save/update/writeLastGood/rollback`、`workspaceIdOfSession(sessionId)`。
- `GET /plugins/dsh-scope-switch/state?kind=workspace&workspaceId=<id>` 或 `?kind=session&sessionId=<id>[&workspaceId=<id>]` → 200：

```json
{
  "version": 11,
  "rows": [ { "id": "…", "label": "…", "enabled": true } ],
  "baseDisabled": ["tool-bash", "…"],
  "layer": { "off": [], "on": [] },
  "inherited": { "off": [] },
  "effectiveOff": [],
  "host": {
    "rows": [ { "id": "@local/dsh-blog-material", "label": "@local/dsh-blog-material", "enabled": true, "installed": true } ],
    "layer": { "off": [], "on": [] },
    "inheritedOff": [],
    "effectiveOff": []
  },
  "warnings": []
}
```

- `POST /plugins/dsh-scope-switch/apply` body：
  `{ "kind": "workspace" | "session", "id": "<id>", "section": "rows" | "hostPlugins", "off": [...], "on": [...] }`
  - `section` 缺省 `rows`；`hostPlugins` 只改 host 层（不动 rows 层），`rows` 只改 rows 层（保留 host 层）；非法 section → 400。
  - 成功 `{ "saved": true, "version": N }`；失败按 `step` 映射（`lock/corrupt/… → 409/400` 等）。
- 事件：preset 行保存 → `agent-preset/effective-saved`（驱动 registry 刷新）；host 保存 → `host-plugins/effective-saved`（**不触发** preset recompose）。

## 安装 / 部署

### 快速安装（推荐，需先关闭 DSH）

```powershell
cd D:\dsh-plugins\dsh-scope-switch
npm run dsh:doctor     # 只读预检：看 state 与版本是否锁定
npm run dsh:install    # = doctor 预检 → deploy.mjs --apply（唯一写入点，内部调 apply）
# 重启 DSH 生效
```

**doctor 四态与 exit code**（`npm run dsh:doctor`）：

| state | 含义 | exit | 下一步 |
|---|---|---|---|
| CLEAN | 未装补丁（全部原件） | 0 | 可 install |
| PATCHED | 已装补丁且哈希合法 | 0 | 无需重装；幂等 |
| UPGRADABLE | 宿主版本变+哈希陌生 | 2 | **先 rebase**：`npm run dsh:rebase`（dry-run 看分类）→ 确认后 `node host-patch/rebase.mjs --apply`（关 DSH）→ 人工核对 → `node host-patch/make-patches.mjs` → install。UPGRADABLE 时 install 恒拒绝，`--force-known-foreign` 无效 |
| UNKNOWN | 版本未变但哈希陌生 | 2 | 先排查文件被谁改过并找回原件/重签；`--force-known-foreign` 只跳过本诊断层，apply 仍以陌生哈希 STALE-REFUSED，不是真正的恢复办法 |

**定位**：这是**需要宿主补丁的高级插件**，非普通插件市场一键安装品。宿主升级后必须 rebase（补丁锚点精确匹配源码，格式变动会在 make-patches 阶段硬失败，不会静默产出坏补丁）。

依赖 **宿主补丁**（修改 DSH 安装目录下 `resources/app/dsh/node_modules/@deepseek-ai/*/lib/index.js`，共 11 个文件，其中 dsh-agent-loop 仅登记无补丁、实际写 10 个）+ 本插件（profile 依赖 + `@local/dsh-scope-switch` link）。

**首次部署**（需要先**关闭 DSH**）：

1. 把安装目录 `resources/app.asar` 改名为 `app.asar.bak-scope-<日期>`（让 Electron 改加载解包 `resources/app`）；或用 `host-patch/deploy.mjs --apply`（会改 profile deps/link、跑 `apply.mjs`、改名 asar）。
2. 生成补丁：`node host-patch/stage.mjs`（从安装目录抓原件到 `original/` + `manifest.json`；一次性初始化，重跑只校验，不一致 REFUSED）→ `node host-patch/make-patches.mjs`（生成 `patched/`）。
3. 写入宿主：`node host-patch/apply.mjs` 先 dry-run 核对 → `node host-patch/apply.mjs --apply`（**两阶段**：先把非 original 的当前目标全部备份到 `host-patch/backups/pre-apply-<ts>/`，全部成功后才写目标；备份失败 exit 3 且一个目标都没写，写失败 exit 4）。
   - 也可双击 `apply-patch.cmd`（等价 `--apply` + pause）。
4. 重启 DSH。

- 预检：当前文件哈希必须 ∈ { `manifest.json` 原件, `patched/` 现补丁, `deployed-previous.json` 里上一轮旧补丁 }；否则 `STALE-REFUSED` **exit 2、零写入**（升级后旧补丁被换 → 用 `rebase.mjs`，见下）。
- 回滚：`node host-patch/apply.mjs --restore --apply`（同样两阶段备份；当前哈希未知 → STALE-REFUSED）；或 `host-patch/rollback.mjs`（`rollback.cmd`）恢复部署（profile/链接/asar 名）。
- `original/` 是回滚/校验的基线，不要手改；被换过用 `host-patch/archive/<ts>/` 或 `app.asar.bak-*` 找回（见 `recover-originals.mjs`）。

## 更新

| 场景 | 要做什么 |
|---|---|
| 只更新本插件（`lib/` 改动） | **不用**重打宿主补丁；改 `lib/` 后重启 DSH（client 部分刷新窗口）；profile 已 link 到本目录 |
| 市场安装/更新其它插件 | **不用**；新 bundle 自动出现在「插件（已安装）」 |
| **DSH 本体升级 / 重装**（`resources/app` 被覆盖、`app.asar` 可能回来） | 关 DSH → `after-dsh-upgrade.cmd` 或手动：`rebase.mjs`（dry-run 分类 `same` / `patched-kept` / `NEW-SOURCE`；无 NEW-SOURCE 不重基）→ `rebase.mjs --apply`（归档旧快照到 `archive/<ts>/`、按新原件重写 `original/`+manifest、重跑 `make-patches`；源码改了锚点会 `make-patches FAILED: pattern not found: …` 停下，需修 `make-patches.mjs`）→ `apply.mjs`（dry-run）→ `apply.mjs --apply` → 重启 DSH |

## 开发与测试

```powershell
cd D:\dsh-plugins\dsh-scope-switch
# 插件单测（79 项：10 个 test 文件；无需 DSH 运行；只在临时目录写，不动真实配置）
node --test test/*.test.mjs

# 宿主补丁探针（真实 cordis/Loader + 临时 @probe/plugin-a|b + mock scopeSwitch；隔离）
node prototype/host-mask-premise-probe.mjs     # 8: owner 经 ctx.fiber.entry 可取（派生的 this.ctx）
node prototype/host-mask-services-probe.mjs    # 8: 四个真实服务可在隔离 root 装载
node prototype/host-mask-commands-probe.mjs    # 5: commands owner/off 过滤
node prototype/host-mask-tools-probe.mjs       # 16: tools 过滤/restriction/多 key/祖先回落/toolOrder
node prototype/host-mask-prompt-probe.mjs      # 15: section/context/variable/tools/suppressor/waterfall/refreshContext
node prototype/host-mask-skill-probe.mjs       # 8: provider/runtime 过滤/同名回落/cache key
node prototype/provisional-A-probe.mjs        # 42: Patch11 helper 身份/安全门/ledger
node prototype/junction-probe.mjs             # 4: junction 包 name-outside-package 修复
node prototype/g0-path-portability.mjs        # 6: 路径可移植性假目录验收

node host-patch/verify-tools.mjs   # 静态断言（其它 verify-*.mjs 为早期阶段验证）
node host-patch/apply.mjs          # dry-run（不写文件）
```

**目录**

- `lib/`：`index.js`（服务+HTTP）、`client.js`（面板/菜单/SVG）、`config.js`（存储/锁/回滚）、`policy.js`（合并规则）
- `test/`：policy / config / service / host
- `prototype/`：探针源码与输出（`*-output.txt`）
- `host-patch/`：`stage.mjs`、`make-patches.mjs`（Patch 1–12）、`apply.mjs`、`rebase.mjs`、`deploy.mjs`、`rollback.mjs`、`recover-originals.mjs`、`verify-*.mjs`、`manifest.json`、`deployed-previous.json`、`apply-patch.cmd`、`after-dsh-upgrade.cmd`、`deploy.cmd`、`rollback.cmd`、`evidence-standard.patch.yml`、`original-extra/`（参考用副本，不 patch）
- `docs/`：设计/原型/审查文档（如 `宿主插件-作用域屏蔽-设计.md`、`宿主补丁-Registry-实施设计.md`）

**宿主补丁清单**（`make-patches.mjs` 生成；`patched/` 与 `original/` 不入库，本地生成）

| 包 | 补丁内容 |
|---|---|
| `dsh-scope` | `scopeChainOf/scopeTarget` 支持数组 key（多 key view） |
| `dsh-agent-preset-registry` | effective variant generation / `applied` / epoch / lease；`acquireEffectiveScope` 的 `viewKey` 带 `sessionId`（冷目录 skills.list 可屏蔽）；`agent-preset/effective-saved` 刷新 |
| `dsh-api-session-controller` | mount 传 session 上下文、`recordSelection`、冷读 `acquireEffectiveScope` |
| `dsh-subagent` | 子代理组合传 ctxInfo、`recordSelection` |
| `dsh-tools` | owner 记录；`view` 逐层先过滤 owner∈off 再合并；`admits(name,off)` 跳过被关 owner 的 restriction；`restrict` 校验用未过滤 `restrictableNames`；knownNames 未过滤 |
| `dsh-system-prompt` | 5 个注册口记 owner；`assemble` merge 前过滤（sections/contexts/variables/toolProviders/suppressor）；`system-prompt/assemble` waterfall listener 按 owner 跳过；`refreshContext` 保留有效 fallback、仅无 fallback 时丢弃被关 accepted |
| `dsh-skill` | `registerProvider/register` 记 owner；`collectCacheKey` 含 off 哈希；`listLayerCandidates` 调 provider `list/get` 前过滤（含 runtime） |
| `dsh-commands` | `register` 记 owner；`view` 在 `layers.merge` 每层 pick 里先过滤 owner∈off |

共享 helper（各补丁内嵌）：`hostPkgName`（= `barePackageName` 规则：`@s/p/x→@s/p`、`p/x→p`；`.`/`/`/`\`/`#`/含 `:`/内建 → undefined）、`hostOwnerOfCtx`（沿 `fiber.parent.fiber` 上溯 + `seen` 防环；无 package 名 → owner=undefined 不归属）、`sessionIdOfScope`（`scope.session.id`、`scope.sessionId`、数组递归）、`hostOffOf`（`ctx.get('scopeSwitch')?.hostOffForSession(sid)` → Set；无服务/无 sid → 不过滤）。

> 诊断说明：`ownerEntryId` 字段与「无 owner 可诊断记录」**本轮未实现**（设计 §10 已标为降级项）；需要诊断时用 loader entries / `pluginInventory.list()` 离线对照。

## 排错

| 现象 | 处理 |
|---|---|
| `npm run dsh:doctor` → `UPGRADABLE` | 宿主版本变了：先 `npm run dsh:rebase`（dry-run 看分类）→ 确认后 `node host-patch/rebase.mjs --apply`（关 DSH）→ 人工核对 → make-patches → install；**不要**用 force 绕过 |
| `npm run dsh:doctor` → `UNKNOWN` | 版本未变但文件哈希陌生：先查谁改了文件并找回原件/走 rebase；`--force-known-foreign` 只跳过诊断层，apply 仍会因陌生哈希 STALE-REFUSED |
| DSH 升级后 doctor 仍 CLEAN/0 | 版本变但目标文件仍是原件（方案双条件）：**升级后先 rebase**，不要直接 install 把旧补丁写入新版本 |
| `apply.mjs` → `STALE-REFUSED … current=… neither original nor patched` | 安装目录文件既不是 manifest 原件也不是现 patched（可能是 DSH 升级换了源 / 被别的补丁改过 / 旧补丁 hash 未登记）。**不要跳过校验**：DSH 升级 → 用 `rebase.mjs`；上一轮我方旧补丁 → 把该 hash 加进 `deployed-previous.json`（apply 会先备份再写） |
| `apply.mjs --apply` → `exit 3` | 备份阶段失败：**还没有写任何目标**；修好（磁盘/权限）后重跑 |
| `apply.mjs --apply` → `exit 4` | 阶段 2 写目标时失败：**可能已部分写入**（所有备份已在阶段 1 完成，在 `backups/pre-apply-<ts>/`）；先看输出与备份，不要当整体回滚；修好后重跑 apply（会识别已 patched 的文件不重写） |
| `rebase.mjs --apply` → `make-patches FAILED: pattern not found: …` | DSH 升级改了被补丁的源码，锚点失效：按报错修 `host-patch/make-patches.mjs` 对应 `must()` 锚点，再 `node host-patch/make-patches.mjs`（此时未 apply） |
| 面板「加载失败」/ 两节都失败 | `/state` 请求失败（看 DSH 的 webServer 是否注册了路由）；两节按钮已禁用，不会误保存 |
| 面板没有新样式 | 客户端 JS 已改：刷新窗口；host 侧 lib 改动需重启 DSH |
| 保存后不生效 | 生效在**下一次** resolve/assemble/collect（下个 step 或下轮）；同轮已 accepted 的不会追溯 |
| 部署/还原 | 停止 DSH → `host-patch/rollback.cmd`（或 `rollback.mjs --apply`）；备份在 `host-patch/backups/…`、旧快照在 `host-patch/archive/…`、`app.asar.bak-scope-*` |

## 仓库说明

- 本仓库**不包含** `host-patch/original/`、`host-patch/original-extra/`、`host-patch/patched/`、`host-patch/backups*/`、`node_modules/`（本机安装版 DSH 快照/依赖，`.gitignore` 排除）；本地用 `stage.mjs` + `make-patches.mjs` 从已安装 DSH 生成。
- 本次发布版本 **1.0.0**（tag `v1.0.0`）。在 0.1.1 基础上完成**发布就绪**：路径可移植化（paths.mjs + 6 脚本去硬编码 / G0）、宿主版本锁与 doctor 四态诊断（G1）、npm 一键脚本与发布指南（G2）、`/state` 的 `host.provisional` 嵌套视图与 off 集合防事故回归（G3）、发布自检清单（G4）；新增面板「允许」按钮（全局未启用 bundle 可按会话启用）、宿主改配置热更新（不再需要重启）。
- 历史版本 `0.1.1` / `0.1.0`：0.1.1 修复两个高严重度 BUG；0.1.0 早于上述修复，重装/回退时不要使用。两个 BUG 详情：
  - BUG「模型请求硬失败 `unknown prompt variable "{{model}}"` / `registered variables: (none)`」：宿主补丁按 owner 过滤变量时豁免运行时变量 `provider`/`model`；`host-patch/patched/dsh-system-prompt` 与 `host-patch/make-patches.mjs` 同步。
  - BUG「工具/技能被整体屏蔽（移除 140 个工具）」：`selectedUnknown` 期间不施加宿主屏蔽（`baseOff = []`）；`loadedOwners` 只从真实未选中的 bundle 计算，不再把 `@deepseek-ai/dsh-tools` 等内部实现包当 off；对应回归测试含内部实现包与预热迟到场景。
  - 本机部署记录：`host-patch/apply.mjs` 已写入当前 `patched` 并重启宿主验证（`host.inheritedOff=[]`、`host.effectiveOff=[]`、真实请求 `request/header.tools=140`）；复现与防复发规则见 `D:/dsh-plugins/postmortems/2026-12-18-*.md` 与 `D:/dsh-plugins/AGENTS.md`。
- 设计/审查记录在 `docs/`；实现与验证证据在 `prototype/*-output.txt`、`host-patch/verify-*-output.txt`。

## E 阶段验证记录（2026-12-19）

反向启用端到端实测通过（真实 DSH，dsh-stack 会话）：
- 候选 `dsh-mobile-use`（全局未启用）通过面板「允许」写入用户 allowlist 后 `scopable=true`（作者声明要求已取消）；
- 对当前会话 `on` 启用并重启 DSH：工具数 155→185，30 个 `adb_*` 工具出现在本会话（`restricted=[]`、可正常 tool-call），设置页仍显示未启用；
- 其它会话（无 on）：`host.effectiveOff=[dsh-mobile-use]`，看不到 adb 工具 —— 证明 baseOff 默认屏蔽、只有 on 的会话放开；
- 保存/清 on 在无 hmr 时返回 `needsRestart:'no-hmr'`，需重启生效（设计允许的降级路径）；
- E2E 后已清理临时配置（删 allowlist、清 on），功能代码保留。
- 2026-12-20 增量：面板「允许」按钮一键写 allowlist（POST /allow-bundle），不再要求插件作者声明 `dsh.scopeSafe`；allowlist 即用户对非模型副作用的显式同意。安全门仍保留结构/平台/兼容校验。
验证脚本：`E2E-verify.ps1`（纯 ASCII 输出，避免 Windows PowerShell 5.1 的 -File ANSI 编码问题）。
