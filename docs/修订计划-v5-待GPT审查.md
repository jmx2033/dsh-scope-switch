# dsh-scope-switch 修订计划 v5（给 GPT 审查；未改任何宿主/代码）

> 这份是**计划**，不是终稿：本轮没有改宿主文件、没写 `lib/`。请按 §8 的问题逐条判「成立 / 不成立 / 需再证」。
> 上一轮审查结论（P0×4、P1×8、引用/前端各 3 条）全部接受；v3 的「运行时 `register` 变体 + `agent/created` 换绑」
> 路径作废，改为 **E1 在首次 `mount` 前解析出有效预设**（根除 P0-1/P0-4），E2 解决已开会话切换，E3 解决诊断时机。
> 用户已同意「允许改 DSH 宿主」。

## 1. 机制（替代 v3 的 §5，其余沿用 v3）

```
会话创建 / 恢复 / 领取：
  composeAgent(presetId, {cwd, sessionId?, workspaceId?})
    → ctx.waterfall('agent-preset/resolve', {presetId, ...scope}, fallback = presets.resolve(presetId).id)
        闸门插件监听：按「会话 > 工作区 > 基础」算出关闭行集合 → 变体 id（见 §3）
                     未注册则 register；resolve(变体).broken → 回退基础 id
    → 返回 { agentPreset: 基础/请求 id,  effectivePreset: 变体 id,  setup: mount(effectivePreset) }
```

要点：
- **记录用 `agentPreset`（基础/请求），挂载用 `effectivePreset`（变体）**。会话头、`agent-preset/selected`、
  `created()` 返回值都只出现基础 id → P0-4 的「变体 id 落持久层」从根上消失。
- 原预设**从未 mount** → 它的 `agent/created` 创建期监听器不会执行 → P0-1 的「创建期注册的工具/提示段残留」不存在
  （不是「事后撤销」，是根本没发生）。
- 没有监听者时 waterfall 返回 fallback，行为与现状一致（向后兼容）。

## 2. 四处宿主扩展（+2 个待定小改）

| # | 包/文件（lib/index.js 内行号为 asar 提取版） | 改动 | 解决 |
|---|---|---|---|
| E1 | `dsh-api-session-controller`：`composeAgent`（~258）；调用点 `createSession`（~231）、`resume`（~302）、`claim`（~342/350/363）、`commands` 里对应调用 | `composeAgent(presetId, scope)` 加 waterfall；返回 `agentPreset`/`effectivePreset` 分离；`setup` 挂 `effectivePreset`；调用点补 `cwd/sessionId/workspaceId`（`request.workspaceId`、`claim` 的 sessionId、`observation.header.cwd`） | P0-1、P0-4、P1-3 |
| E2 | `dsh-agent-preset-registry`：新增 `rebind(agent, agentPreset)`；若选 E2b，另在 `dsh-agent-loop` 的「回合开始前」加挂起换绑应用点 | **E2a**：`await agent.whenIdle()` → `agent.runMaintenance(() => recompose(agent.ctx, id))`，同步抛错则重试；**E2b（推荐）**：loop 在 `turn/end` 之后、下一 `turn/start` 之前恒等位置检查 `pendingPreset` 并 `recompose`，天然独占（无 race）；两者都**不写** `agent-preset/selected`、不动 `select` 原锁 | P0-3、F11 |
| E3 | 闸门插件侧（读 `dsh-agent-preset-registry` 的 `register/resolve`） | 懒注册：E1 监听器里按签名注册变体（`readDocument(base)` 的 YAML → `entryListSchema` 解析 → 关闭行 `disabled:true` → `register`），再 `resolve(变体)` 查 `broken`，有错回退基础 id 并记面板错误；会话创建时不在 Host 激活期，`diagnostic` 安全 | P0-2 |
| E4 | `dsh-subagent`：`childSessionMeta` | 现读 `composedPreset(parent.ctx)`（= 变体 id）写子会话 meta → 改读父会话的**基础/请求 id**（`presetForSession(parent.session)`，或 E1 暴露的 requested 映射） | P0-4 收尾 |
| 待定 A | `dsh-agent-preset-registry` 的 `register` | 若实测变体 `baseUrl` 与原声明上下文不同（相对模块/included 子树），`register` 增可选 `baseUrl`/`context` 参数（第 5 处） | baseUrl |
| 待定 B | `dsh-agent-preset-registry` 的 `composedPreset` | 若 grep 到其它持久/展示路径读它（不只 subagent），把「变体 → 基础」映射做在 `composedPreset` 返回处 | 兜底 |

落地方案（不动 asar 二进制）：
1. 备份并改名 `resources\app.asar` → `app.asar.bak-scope-<日期>`；Electron 无 asar 时加载同在 `resources\` 的 `app\` 目录（已核对后者两份 `lib/index.js` 与 asar 内**SHA-256 相同**）。
2. 直接编辑 `resources\app\dsh\node_modules\@deepseek-ai\…\lib\index.js`（可 diff、可回滚；文件为可读编译产物）。
3. 失败即把 `app.asar` 改回原名还原；DSH 更新会覆盖这些改动，需记 README。

## 3. 判定/数据模型的修订（P1 全部）

- 判定顺序：`session.off/on` > `workspace.off/on` > 默认；**`baseDisabled` 最后强制并入**（关闭行 `disabled:true`
  的基础行永不被 `on` 打开）。配置键 = **稳定行键**：行声明有 `id` 用 `id`，否则 `name + 在基础列表的路径`（不裸用
  可能随机生成的 `entryId`）。
- 工作区归属：用工作区实体的**精确 `path === cwd` 规范化相等**（`dsh-workspace/src/entity.ts:110-149`）与
  `sessionIds` 成员；`最长前缀` 删除。新会话 cwd 来自 `workspace.path`（`commands.ts:133`）或 `request.cwd`，
  由 E1 的 scope 直接带 `workspaceId`（P1-3）。
- 签名：`gate:<base>:<sha1(base 规范化 dump hash + 排序关闭行)[:8]>`（基础 dump 实测双 dump 字节稳定、幂等）。
- 保存两段提交：先算关闭集合 → 建/验变体（`resolve` 无 `broken`）→ 才写 config.json（原子写 + `.bak`）；
  失败保留旧有效配置与旧绑定（P1-6）。
- 变体生命周期：**不主动 unregister**（不用 `users` 读数，P1-4）；数量 = 见过的组合数，插件卸载时统一
  `unregister`（下次会话创建由 E1 重注册）。面板提示「变体只在本进程内，重启后由 E1 重算」。
- A7 测试用**合成缺依赖/激活异常的测试行**触发挂载失败（不用 `persona`，P1-7）。
- 验收口径（P1-8 / A 档）：**「预设行挂载的插件」的能力全停**（工具、提示段、后台服务、创建期监听器）；
  全局注册/不经预设行的第三方副作用不在范围内，面板与 README 明说。

## 4. 前端修订（上一轮指出的）

- `MenuActionView` **没有 `hint` 字段**：关闭计数合入 `label`（如「插件开关…（关闭 2 项）」）；
  自绘 SVG 走 `contextMenu.icon` 的 keyed slot（`dsh-client-ui-context-menu/src/client/View.tsx:20-28`）。
- 空白会话行没有「⋯」（`Rows.tsx:750-760` 的 `!row.blank`）；工作区缺 `workspaceId/cwd` 时菜单按钮不渲染
  → 不改「打不开」的情形，面板只服务有入口的行。
- B 档 `ctx.scopeSwitch.enabled(entryId)` 必须响应式（给 `ObservableSnapshot` 或随会话切换重算），不是初始化判一次。
- 措辞收紧：不是「没有过滤钩子」，是「未发现公开、通用、可按可信插件归属 + 会话过滤的第三方接口」
  （slot 有 chain `select` 与 list `opts.only`，但不够）。
- 引用修正：`@Remote` 还有 `select`（`index.ts:364`）；F5 补 `cordis-plugin-loader/src/config/entry.ts:139-142`；
  F12 补「已退役且 users=0 的旧树换绑时会被拆」。

## 5. 验证计划（重启后按序执行）

1. 改名 `app.asar` → 重启 DSH → GUI 正常（证明回退加载 `app` 目录）；失败立刻还原。
2. 装探针插件：两处 `ctx.contextMenus.register` → 两处菜单项出现（A1，运行时验证 F1）。
3. **P0-1 反例复测**：合成插件在 `agent/created` 用 `agent.ctx` 注册工具+提示段，配成关闭 → 新会话里
   该工具/提示**不存在**（原预设从未挂载）。
4. 判定/签名/行键单测（`node --test test/policy.test.mjs` 转绿 + 新增 variants 往返测试）。
5. E2：已开会话保存 → 下一轮工具/提示按新链；**连续排队输入**场景（turn 之间不断输入）下 E2b 是否
   在下一 `turn/start` 前完成换绑；E2a 若窗口抢不到则换 E2b。
6. 持久恢复：重开会话、重启 DSH、子代理会话——会话头/meta 只有基础 id；E1 重算变体；无 `not-found`。
7. 回滚演练：还原两个 `lib/index.js` + 把 `app.asar` 改回 → 重启 → 行为如初。

## 6. 可能仍需用户拍的（如审查认为不能接受）

- 改宿主 = DSH 升级会覆盖；需每次更新后重打补丁（README 说明）。
- 若 E2a/E2b 都拿不到可靠窗口（审查判 A3 不成立）→ 回到用户，不降级交付。

## 7. 已作废的 v3 内容（避免审查误读）

- v3 §5 的「`agent/created` 换绑」、`select`/`recompose` 直调、`recompose` 换绑已开会话、「`users===0` LRU」、
  「不写事件就无变体 id 持久化」（子代理 meta 那条漏了，现已由 E1+E4 覆盖）。

## 8. 请审查者重点核的问题

1. E1 的 `agentPreset`（基础）/`effectivePreset`（变体）分离是否足以让**所有**持久/展示路径不出现变体 id？
   需要 grep 的清单：`composedPreset`、`agentPreset/selected`、`childSessionMeta`、`presetForSession`、
   `composition.agentPreset` 的所有读者（`agent.ts:404-414, 447`、`commands.ts:158`、session 投影等）。
2. E1 在 `composeAgent` 处做 waterfall 并对 `createSession(无 sessionId)`/`claim`/`resume` 传 scope，是否覆盖
   所有 Agent 创建入口（含子代理 `composeFrom`？子代理继承父 generation 路径是否需要同样过 E1）。
3. E2b（loop 在 `turn/end` 后、下一 `turn/start` 前应用挂起换绑）是否可行、是否真能消除 P0-3 的 race；
   若可行，与 `runMaintenance` 相比是否更小。
4. 改 `resources\app`（app.asar 改名）这种落地方式的可行性：Electron 是否必然回退、更新器/完整性检查
   是否会因此报错（`electron-updater`、`app-update.yml`、asar header 的 `integrity` 字段）。
5. 3+1 处扩展是否最小；有没有只改 1–2 处就能同时解决 P0-1/P0-3/P0-4 的路径。
