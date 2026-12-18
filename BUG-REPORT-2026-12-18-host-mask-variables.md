# 缺陷报告：宿主屏蔽把提示词变量按 owner 删除，导致 presets 请求硬失败

- 日期：2026-12-18
- 触发报错（用户侧原文）：
  `unknown prompt variable "{{model}}" in section "deployment:persona-prefix"; registered variables: (none)`
- 结论：`host-patch` 在 `dsh-system-prompt` 的 `assemble()` 里把 **variables 也按 host owner 过滤**。
  `provider` / `model` 两个变量由 `@deepseek-ai/dsh-agent-loop` 注册（`lib/index.js:1358-1359`），
  而 `deployment:persona-prefix` 段由 preset persona 提供并**无条件引用 `{{model}}`**
  （`dsh-stack/preset/agent.cordis.yml:39`、`dsh-ops/presets/ops-ptc.patch.yml:23`）。
  一旦 `hostOffForSession(sessionId)` 的 off 集合包含 agent-loop 的 owner，变量表被清成 `{}`，
  `interpolate()` 在渲染 section 时直接抛错 → 整个请求不发出就失败。
- 已修复：**保留补丁**，只豁免 `provider`/`model` 两个运行时事实变量（见下）。

---

## 1. 根因（代码级）

`host-patch/patched/dsh-system-prompt/lib/index.js`（修改前，原 462–463 行；`make-patches.mjs:169` 同源）：

```js
const variables = {};
for (const [name, provider] of this.layers.global.variables.entries()) if (!masked(provider)) variables[name] = provider(context);
for (const layer of scopeLayers) for (const [name, provider] of layer.variables.entries()) if (!masked(provider)) variables[name] = provider(context);
```

- `masked(v)` = `v.hostOwner` 在 `off` 集合里；`variable()` 注册时（补丁给 provider 包了 `wrapped.hostOwner = hostOwner`），
  因此 `off` 命中 `@deepseek-ai/dsh-agent-loop` 时，`provider`/`model` 两个变量被过滤掉。
- `provider`/`model` 是全应用**仅有的两个** prompt variable（在已安装的 `@deepseek-ai/*` 与本地插件里全量 grep 确认）。
  它们是纯上下文读取器：`(context) => context.modelSelection?.model ?? context.agent?.options.model`。
- `dsh-persona` 的 `deployment:persona-prefix` 段（来自预设）含 `{{model}}`；只要它自己 owner 未被关，
  段仍会渲染，而变量表为空 → `interpolate` 抛 `unknown prompt variable "{{model}}" ... registered variables: (none)`。
- 注意：`(none)` 说明当时变量表**空**，而不仅仅缺 `model`。这提示 off 集合可能不止 agent-loop，
  需复核 `lib/index.js:104` 的 fail-closed：`selectedUnknown ? allOwnedOwners : [...loadedOwners, ...desiredOwners]`
  （预热未完成或 pluginManager 缺失时全部 owner 当 off）。本修复只保护运行时变量，其它通道（sections/contexts/tools/
  suppressor/waterfall）在那种窗口里仍会被整体屏蔽，**请补丁作者复核该窗口是否可能命中请求**。

**为什么这是设计缺陷，不只是配置问题**

host-off 的语义是「被关插件的注入内容不生效」——对 sections / contexts / tools / skills / commands 成立；
但 **prompt variable 是模板的引用命名空间**：模板里的 `{{name}}` 是静态写死的引用。
按 owner 删除变量不等于"内容不下发"，而是把一次用户开关变成 `assemble/render` 的**硬失败**。
关闭任何宿主插件都不应让整个对话请求报错。

## 2. 修复（最小改动，保留补丁全部功能）

修改后（`patched/dsh-system-prompt/lib/index.js:461-467`，530 行）：

```js
const variables = {};
// provider/model 是宿主运行时事实（由 dsh-agent-loop 注册），preset persona 等模板会无条件引用；
// 变量名是模板引用契约：按 owner 屏蔽变量会让 interpolate 抛 unknown prompt variable → 整个请求硬失败。
// 因此 provider/model 永不随宿主插件开关被屏蔽（其它变量仍按 off 过滤）。
const runtimeFactVars = /* @__PURE__ */ new Set(["provider", "model"]);
for (const [name, provider] of this.layers.global.variables.entries()) if (runtimeFactVars.has(name) || !masked(provider)) variables[name] = provider(context);
for (const layer of scopeLayers) for (const [name, provider] of layer.variables.entries()) if (runtimeFactVars.has(name) || !masked(provider)) variables[name] = provider(context);
```

- 全局层与 scopeLayers 两个循环都改了（`dsh-agent-loop` 在 scope 层、未来若在全局层都不会漏）。
- `make-patches.mjs` 的 `sp assemble header` 新串同步改了（**源头**；只改 `patched/` 会被下次重基/重生成覆盖）。
- 已重跑 `make-patches.mjs`（临时目录）验证生成物与本仓库 `patched/` 一致（仅 `dsh-tools/lib` 下两个非生成器产物
  `pipeline.js` / `shared-*.js` 为仓库内额外文件，未动）。
- 其它 host-mask 过滤逻辑（sections / contexts / tools / suppressor / waterfall / refreshContext）**未改**，
  现有变量屏蔽语义（非运行时普通变量仍按 off 过滤）保持不变。

### 部署三件套（已同步）

| 项 | 位置 / 值 |
|---|---|
| 补丁源 | `D:\dsh-plugins\dsh-scope-switch\host-patch\make-patches.mjs` |
| 生成物 | `host-patch/patched/dsh-system-prompt/lib/index.js`（sha256 `0bc6eb41…d619`） |
| 已安装 | `D:\DeepSeek Harness\resources\app\dsh\node_modules\@deepseek-ai\dsh-system-prompt\lib\index.js`（sha256 `0bc6eb41…d619`，与 patched 逐字节相同） |
| 旧补丁哈希 | `1af8dccf17ef3c8926abb148d9968c2c689c2d32cc6ba9bf382dc3734b5dd00b` |
| `deployed-previous.json` | 已为 `dsh-system-prompt/lib/index.js` 追加旧 + 新两个哈希 |
| 备份 | `host-patch/backups/pre-fix-spvars-20261218-190736/`（patched / installed / make-patches.mjs / deployed-previous.json） |

回滚：把备份目录的 `patched/index.js`、`make-patches.mjs`、`deployed-previous.json` 与 `installed/index.js` 覆盖回原位；
或直接 `node host-patch/apply.mjs --restore --apply`（当前文件已属 patched 哈希，允许）。

## 3. 已验证

1. **回归探针**（`prototype/host-mask-prompt-probe.mjs` 增加了 2 条断言，导入的是 patched 文件，真实 cordis/Loader 环境）：
   - A 场景：a（scope 层）注册 `model`、b 段的 text 为 `SEC-B {{model}}`；off = plugin-a 时 `renderPrompt(asmA)` 必须成功并输出 `SEC-B probe-model`；
   - C 场景：b（global 层）注册 `provider`、a 段的 text 为 `SEC-A {{provider}}`；off = plugin-b 时 `renderPrompt(asmC)` 必须成功并输出 `SEC-A probe-provider`。
   - 结果：**修后 15/15 PASS**；用修改前备份文件跑同一探针：**13/15，2 条 FAIL**，失败原文正是
     `unknown prompt variable "{{model}}" in section "sec-b"; registered variables: var_b, provider`。
     → 探针能稳定复现用户报错并验证修复。
   - 输出已写回 `prototype/host-mask-prompt-output.txt`。
2. `node --test test/*.test.mjs`：**33/33 pass**。
3. `node host-patch/verify-tools.mjs`：**13/13 pass**；`apply.mjs` dry-run：`dsh-system-prompt … alreadyPatched=true prevMatch=true`。
4. `node --check` 安装文件通过。
5. **未能做的验证（诚实标注）**：应用层端到端发消息验证没做成——
   本次排查时（2026-12-18 19:02，**先于任何补丁改动**）启动 DSH 后页面一直停在「Loading plugins…」，
   宿主进程 CPU ~100%（~2 核）、内存 1.2GB+ 持续增长且无新 `logs\crash-*.log`；
   我的修改在关掉应用之后（19:07 起）才写入磁盘。恢复应用后请发一条用 `dsh-stack` 预设的消息确认不再报错。

## 4. 给补丁作者的规则（避免下次再犯）

1. **判断每条被屏蔽通道的失败模式**：删除 sections/contexts/tools 是"内容消失"（软降级）；
   删除 variables 是"下游 `interpolate` 硬抛错"。引用契约类资源不得按 owner 直接删除；
   要么豁免（本次），要么给可解析的降级值，并补断言。
2. **只改 `patched/` 等于没修**：源是 `make-patches.mjs`；改补丁必须同步改生成脚本，并在临时目录重跑
   `make-patches.mjs` 对比产物，否则下次 `rebase`/`make-patches` 会把修复冲掉。
3. **每加一条屏蔽逻辑，必须加"最坏 off 不炸"的探针**：至少覆盖
   `off = 注册运行时变量的 owner` → `assemble()` 不抛、`renderPrompt()` 不抛；
   并覆盖 scope 层与 global 层两个变量循环（本次两处都有同样 bug）。
4. **部署三件套一次对齐**：`patched`、安装目录、`deployed-previous.json`（旧哈希一定要登记，
   否则下次 `apply.mjs` 会 `STALE-REFUSED`）；跑 `apply.mjs` dry-run 确认 `alreadyPatched=true`。
5. **改宿主文件前必须确认 DSH 已完全退出**（`Get-Process 'DeepSeek Harness'` 为 0）；改完再启。
6. **复核 `selectedUnknown` fail-closed**（`lib/index.js:104`：`baseOff = allOwnedOwners`）：
   预热未完成时这一段会把所有宿主 owner 判 off，配合本补丁的 sections/tools/contexts 过滤，
   窗口内进入的 assemble 可能得到残缺甚至空的提示词/工具表。建议：加单测模拟 `ready=false` 时 assemble 的行为；
   考虑在 unknown 时不屏蔽"核心运行时" owner，或在 ready 前延迟/重试，而不是把所有 owner 当 off。
   本次只豁免了 `provider`/`model`，没有改该逻辑（超出最小修复范围，交给你判断）。
7. **`deployment:persona-prefix` 这类 preset 模板的引用面**要在补丁评审时列出来（`{{model}}`/`{{provider}}`
   是静态引用），不能假设"关掉注册者 = 模板不用这个变量"。

## 5. 复现 / 验证命令

```powershell
cd D:\dsh-plugins\dsh-scope-switch
node prototype\host-mask-prompt-probe.mjs          # 期望 SUMMARY pass=15 fail=0
node --test test\policy.test.mjs test\scope-config.test.mjs test\scope-switch-service.test.mjs test\host-plugins.test.mjs   # 期望 33 pass
node host-patch\apply.mjs                          # dry-run：dsh-system-prompt alreadyPatched=true
```
