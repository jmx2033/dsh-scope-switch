# 缺陷报告（续）：预热竞态把「全部宿主」当成 off —— 一轮里移除 140 个工具、系统提示 11.5KB → 2.2KB

- 日期：2026-12-18 20:10
- 现象（用户截图，会话 `session-f09dd647-…` 第 118 轮）：
  - 界面提示「工具已更新 · 移除 140 个」（`ask_user_question`、`ayu_*` … 到 `working_directory`、`write`、`x_search`，**全部工具**）；
  - 模型回复里出现原始文本 `<tool_calls:6124c78e><tool_call:6124c78e>read<arg_key:…>file_path</arg_key:…>…`（`tool_calls: null`，没有结构化工具调用）；
  - 同轮 `system/message` 从 11,577 字符缩到 2,248 字符（只剩 `dsh-stack` 模式说明，persona/工具说明等全没了）。
- 结论：这是上一个 `{{model}}` 变量报错（见 `BUG-REPORT-2026-12-18-host-mask-variables.md`）的**同一个更深层根因**：
  `scopeStatusCache.ready` 在本次启动后**永远没变成 true** → `selectedUnknown` 永远为 true →
  `hostOffForSession` 返回 `baseOff = allOwnedOwners`（几乎所有宿主 owner）→ dsh-system-prompt / dsh-tools /
  dsh-skill / dsh-commands 等补丁把**全部宿主内容**（提示段、工具、技能、命令）屏蔽。
  工具全没了，模型只能按训练里的原生文本工具格式写 `<tool_calls:…>`，宿主不解析 → 显示成聊天气泡源码。

## 证据（会话记录 `sessions/--D-dsh-plugins--/session-f09dd647-…/session.v4.jsonl.zstd`）

| 轮次 | 事实 |
|---|---|
| 117 及以前 | `assistant/message` 的 content 是 `text` + `tool-call`（正常结构化） |
| 118 步 1 | `developer/message`（`source.kind = tool-registry`）含 **140 条 `{"type":"tool-removal"}`**，无 add |
| 118 | `system/message` 11,577 → **2,248 字符**（tool 词频 8 → 1） |
| 118/119 | `assistant/message` content 为 `reasoning` + `text`，`text` 内含 `<tool_calls:6124c78e>`；`tool_calls` 字段为 null |

重启时间点：应用 19:16:26 启动；19:29:28 第 118 轮开始。**重启前** 117 轮正常，重启后第一次请求就撞上未就绪状态。

## 根因（`lib/index.js`，修改前）

```js
// apply(ctx) 里只预热一次；inject = []
try {
  const pm = ctx.get?.('pluginManager')
  if (pm && typeof pm.listBundles === 'function') pm.listBundles().then(rows => { …; scopeStatusCache.ready = true }).catch(() => {})
} catch {}
```

1. `scope-switch` 的 `inject = []`，`apply` 可能在 `pluginManager` 服务尚未注册时就执行；此时 `pm === undefined`，
   **预热直接被跳过，之后没有任何重试** → `ready` 永远 false。
2. `scopeStatus()` 里 `selectedUnknown = !ready || pm 缺失` 永远 true。
3. `hostOffForSession` / `hostState` 的 fail-closed：`baseOff = selectedUnknown ? allOwnedOwners : …` —— 把所有宿主 owner 当 off。
   于是所有宿主 owner 注册的 sections / tools / skills / commands 全被过滤。这是「一次竞态 = 整轮对话被掏空」。

## 修复（`lib/index.js`，已改）

1. 预热改为**可重试**：
   - 新增 `kickScopePreheat()`：`ready` 或已有 in-flight 则跳过；`pluginManager` 不在则返回、失败不置永久失败态（`finally` 释放 in-flight，下次再试；首次失败打一条 warn）。
   - `apply` 里立刻 `kickScopePreheat()`，并 `ctx.inject?.(['pluginManager'], () => kickScopePreheat())`：服务一出现就补触发。
   - `scopeStatus()` 开头也调用 `kickScopePreheat()`：任意状态查询都会兜底重试。
2. `selectedUnknown` 期间**不再把全部 owner 当成 off**：
   ```js
   // hostOffForSession / hostState 两处
   const baseOff = selectedUnknown ? [] : [...loadedOwners, ...desiredOwners]
   ```
   `ignoreScope = selectedUnknown || configUnavailable` 保留；未知期间等于不施加 host 屏蔽（恢复默认行为），
   预热就绪后按真实 `selectedKeys` 计算。语义说明：unknown 是「还不知道」，不是「全部关闭」。
3. 同步改测试：
   - `test/provisional-b.test.mjs`：`selectedUnknown: true` 断言从 `['x','y']` 改为 `[]`；
   - `test/host-plugins.test.mjs`：新增「pluginManager 迟到 → unknown 不屏蔽 → 服务出现后懒预热生效（`off=['@probe/b']`）」。

## 验证

- `node --test test/*.test.mjs`：**40/40 pass**（含新用例）。
- 应用层端到端**未完成**：我这边重启 DSH 时宿主卡在启动阶段（页面 `Loading plugins…`，宿主进程 CPU ~100%、
  WS 涨到 2.7GB，约 6 分钟被主进程自动重启；**还原到改动前 `lib/index.js` 也复现**，与本修复无关）。
  用 Node inspector 采样宿主热点：`session-persistence-jsonl` 的 `listArtifacts/listGenerations/readFirstZstdLine`
  在扫描 `C:\Users\MQ223\.dsh\sessions` 下 **1751 个会话目录（1.4GB）**，伴随 GC/tar 活动。
  需要你重启后发一条消息验证：应看到工具列表恢复（不再有「移除 140 个」）、模型恢复结构化 `tool-call`。

## 两次 bug 的关系

- `{{model}}` 报错：all-off 时 `variables` 被按 owner 过滤清空，persona 段引用 `{{model}}` → assemble 硬失败。
  host-patch 的豁免（`provider`/`model`）让**变量**不再炸，但 all-off 本身仍在。
- 本次 140 工具移除：all-off 把 sections/tools/skills/commands 一起屏蔽；变量豁免后不再报错，反而暴露出「无工具 → 模型吐原生标记」。
- 真正根因修复是这里（预热可靠 + unknown 不屏蔽）；host-patch 的变量豁免仍应保留（作为引用契约的正确性修复）。
