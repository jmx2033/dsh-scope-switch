# 修订计划 v8：多作用域读取/派发规则 + 状态机闭环（给 GPT 审查）

> 回应 v7 审查：仍暂不通过。保留：版本快照、候选/长期初始化分离、共享 generation 引用计数、部署验收四步。
> v8 只补四块：**① 作用域拓扑与读取/派发规则表 ② 监听者归类（补 4 模块 + 2 通知）③ 冷读版本语义与通知
> ④ 状态机转换与回收保护**。本轮未改宿主、`lib/`、安装副本（`standard.patch.yml` 仍 0 字节）。

## 1. 作用域拓扑：一个 Agent 读两个层，不能只靠新 key（阻断）

已实测的现状（审查隔离探针）：`createScope(agent.ctx, newKey)` 的 epoch 链是 `epoch → generation → …`，
**不含长期 agent key**（Cordis 子 fiber ≠ scope 父链）；显式把 agent 设为 epoch parent 会与 `presets.mount`
的 `bindScopeParent(epochKey, generationKey)` 冲突（already bound）；现有派发 `scopeTarget(agent, agent)` 用
**Agent 对象当 key**（`dsh-agent/src/dispatch.ts:94-107`、`:175`；`dsh-tools/src/pipeline.ts:199`；
`dsh-user-approval:308`；`dsh-user-questions:348`；`dsh-tool-skill:190`）。→ 方案不是改父链，而是**多 key 组合读取/派发**。

### 1.1 规则表（新增原语：`AgentScopeView = key 数组`）

```
agent.scopeView = [ epochKey,          // 有效 composition：epoch → generation → …
                    agentKey ]          // 长期 Agent 层（agent.ctx 所在 scope）
```

| 机制 | 现在 | 改为 | 优先级/去重规则 |
| --- | --- | --- | --- |
| 层查找（`chainLayers`） | 单 key 沿 parent 走 | `chainLayersOf(keys[])`：逐个 key 走 parent 链，按 keys 顺序拼接并按 key 对象去重 | 顺序即优先级：**epoch 链（最近）> 长期链**；同名注册近者胜（保持现有「近者遮蔽」语义） |
| 工具读取（`view`/`schemas`/`definitions`） | `view(scope)` | `view(scopeView)`；own 层 = 所有 key 的**非继承**层？定义为：`own = keys 中第一层的 own`（epoch 层），其余作为 inherited 参与 `restrict` 判定 | `restrict`：读数 scope 的 restrict 集合同样沿 view 链收集；**新规则：被限制的名字来自「global ∪ 所有 ancestor 层」，own（epoch 自己注册的）仍豁免**（与现状语义一致，只是链变多） |
| guards（`checkGuards`） | `[global, ...chainLayers(exec.agent)]` | `[global, ...chainLayersOf(view(agent))]` | 长期 guard（如 liveshare 限制）与 composition guard **都保留**，全部求值（并集拒绝） |
| 提示段 / contexts / variables（`assemble(context.scope)`） | 单 key | 传 `scopeView` | 同名段近者胜；长期段保留 |
| 事件派发（`scopeTarget(base, agent)`） | 只放行「标签 ∈ agent 的祖先」或无标签 | `scopeTarget(base, scopeView)`：**标签 ∈ 任一 key 的祖先集** 或 无标签 | 单次遍历判断 → 同一监听者不会因多 key 被调用两次（无需去重表）；无 `global` 标记的监听者按标签匹配方式不变 |
| `serviceFor(agent, name)` | `generationFor(agent.ctx)` | 按 view 的 epoch key 解析其 generation（service 仍来自 generation 的 isolate realm） | 长期服务仍是 `agent.ctx.get(…)` |
| `scopeOf(ctx)` | 读 ctx 的标签 | 不变（长期 `agent.ctx` 标签仍是 agent）；新增 `scopeViewOf(agent)` 专供读取/派发 | — |

- 原语落在 `dsh-scope`（向后兼容：单 key → 长度 1 的 view）；若审查认为只改调用方 helper 更好，可等价替换（§7-1）。
- 需要改的调用方即上列 6 处 + `dsh-tools/src/index.ts:113-117`（provider 注册的 scope 读取）+
  `dsh-system-prompt` 的 `AssembleContext.scope` 接受 `scopeView`；以及 `scopeOf` 消费者中把「读取用」的
  那一批改传 view（审计清单 §7-2）。
- 不变量：**同名工具/段不允许长期层与 epoch 层同时存在**由优先级决定（epoch 胜）；`register` 的「同层重复抛错」
  不变（两层不同 key，不抛）。

### 1.2 候选初始化不靠事件广播（显式登记）

- 现有 `scopeTarget` 默认接纳无标签全局监听者 → 不能保证「只投候选插件」。
- 改为 **显式登记 provider**：`ctx.agentComposition.register(fn)`（宿主插件在各自包里登记），
  `AgentLoop` 构建候选时**按登记表逐个调用** `fn({ agent, epoch: { ctx, scopeKey, generation }, signal })`；
  不在登记表里的监听者永远不收到。
- 参与者：`file-reference-local`、`cua`、其余 composition 类（§2）。
- 每个 provider 必须用 `epoch.ctx` 注册；禁止写持久层（§4.4）。

## 2. 创建期监听者归类（补 4 模块 + 2 通知）

| 模块/位置 | 归属 |
| --- | --- |
| `dsh-tool-subagent/src/model-selection-settings.ts:57-74`（追加 subagent 模型策略） | **长期**（会话长期初始化，不得每 epoch 重写） |
| `dsh-goal-round-driver/src/index.ts:267-273`（attempt/checkpoint/排队竞争） | **拆**：运行状态与 checkpoint = 长期；驱动订阅 = composition（可撤销） |
| `dsh-creation-recommendations/src/index.ts:159-179`（恢复安装状态、卡片持久状态） | 恢复/持久 = **长期**；guards / 任务所有权 = composition |
| `dsh-experimental-liveshare/src/host/share-host.ts:437-462`（共享会话执行限制） | **长期 guard**（跟 Agent 走；重建不得使它消失或被新读取路径绕开，§1.1 guards 并集保证） |
| `dsh-api-session-controller/src/index.ts:235`（可用性通知） | 长期 |
| `dsh-api-session-controller/src/state/listener.ts:46`（状态通知） | 长期（与上一条分别登记） |
| `dsh-permission-presets:231-235`（prepend pin） | 长期，且**前置到候选构建之前**（见下） |
| `dsh-file-reference-local:67-98`、`dsh-cua:384-407` | composition provider（按 `(agent, epoch)` 缓存、随 epoch 清理；验收目标，未实现） |
| `dsh-subagent`、`dsh-agent-team` 其余 created 监听 | 逐个归类（§7-3 要审查给最终名单） |

**创建链次序（解决「长期前置」）**：
```
建长期 agentScope → 公告 session → 调用方 setup（模型选择等，长期）
  → 长期前置阶段：permission pin 等（AgentLoop 按登记表调用；保证候选初始化读得到权限投影）
  → effectiveFor(...) → 候选 epoch 构建（composition providers，§1.2，epoch.ctx）
  → 提交指针 → 登记 Agent → 派发 agent/created（长期监听者；不再做 composition 初始化）
```
- 长期 created 监听者的次序：`agent/created` 在提交后派发；需要「早于 composition」的长期动作走「长期前置阶段」的显式登记。

## 3. 冷读版本语义、通知、CUA 迁移

- `acquireEffectiveScope({ requestedBaseId, sessionId?, cwd, workspaceId? })` 返回**一次固定**的快照：
  `{ configVersion, signature, epochScopeKey, services }`，读取期间配置变化不会拼接版本。
  无 `sessionId` → 只按工作区 + 基础解析（写明）。
- 语义声明：**冷读 = 已保存配置版本的组成视图**；**活跃运行时查询 = applied 版本**（`effectivePresetOf(agent)` 返回 epoch 签名/句柄，供需要「当前实际能力」的消费者）。`acquireScope(baseId)` 共存，用于明确不带覆盖的基础预设检查。
- **两个通知**（取代 v7 单一 effective-changed）：
  - `agent-preset/effective-saved { sessionId?, requestedBaseId, signature, configVersion }`：保存成功即发（前端知道「已保存、未应用」）；
  - `agent-preset/effective-applied { sessionId, signature, appliedVersion, ok, reason? }`：提交成功、提交失败、构建失败都发（失败带旧 applied 版本号，前端保持旧视图）。
  - 活跃路径（`serviceFor(live,'skills')` 等）只在 `applied` 成功后刷新；saved 阶段只更新冷视图/「待生效」标记。
- **CUA 迁移（类型语义修正）**：`effectivePresetOf()` 返回签名，**不能**替换 CUA 现在比较的预设 ID
  （`cua/src/index.ts:384-407` 比较 `config.agentPreset`）。改法：CUA 注册为 composition provider，
  在候选 epoch 里按「该 epoch 的 composition 是否包含该插件行」决定是否注册工具（能力谓词），
  不再比较 preset id；需要基础选择时读 `composedPreset`（基础 id）。

## 4. 状态机补齐（转换表）

| 场景 | 规则 |
| --- | --- |
| 首次构建失败（无旧 applied） | **创建失败**（抛给创建方），保留 Session 与排队输入，**不留无组成 Agent** |
| 提交前复核 | 检查 Agent 仍存活、`candidate.signal.aborted`、target 仍可解析 → 任一不满足 → dispose candidate，applied 不变 |
| 新保存取消候选 | 用**专用 candidate AbortController**（不碰回合取消控制器）；只取消 building，**绝不撤销已 committed epoch** |
| 更新构建失败（有旧 applied） | 规则：记 `degraded`，**保留旧 epoch 但拒绝下一轮准入**（turn 不开）+ 面板错误；按退避重试构建，成功即恢复；不静默跑旧配置（否则「开关生效」不成立） |
| 崩溃重启 | 只从持久配置重建：`config.json` 内**版本号与内容同一次原子写**（无独立计数器）；启动后按配置建 epoch；重启时构建失败 → 按「首次构建失败」处理该会话的恢复（失败并保留输入） |
| 旧 epoch 清理失败 | 断读取指针后入重试队列（退避、最多 N 次）；清理粒度 = 整个 epoch scope；最终进程退出兜底释放；面板/日志记 |
| 预提交阶段禁写 | **整个预提交阶段**禁止持久层写：插件构造、`Service.init`、composition provider 初始化；长期恢复/授权固定只在长期阶段 |
| 取消/销毁 | Agent 销毁 → 取消 building（signal）+ 丢弃候选；已 committed epoch 走正常释放 |

## 5. 退休与租约（generation 与 epoch 两层租约）

- **退休转换独立**：`active → retired` 当「签名不在当前配置解析集合 且 不再有构建/绑定请求会选中它」；
  退休后**新绑定被拒**，已有绑定/租约继续有效；`retired && 绑定=0 && 读租约=0 && 候选构建=0 → dispose`。
  不依赖 `unregister` 置 retired（避免循环）。
- 区分 **generation 租约**（共享实例/服务）与 **epoch 租约**（局部贡献/读取）。
- **跨提交点读取保护**：活跃操作（工具执行、提示组装、`serviceFor` 调用）开始即捕获 epoch 句柄并持租约到结束
  （读取入口通过 `withEffectiveScope(agent, fn)` 包装）；提交后旧 epoch 置 `retiring`，**等其 epoch 租约归零才 dispose**
  → 不依赖「模型 driver 串行」。
- retire 后旧 epoch 的局部工具/段/服务随 dispose 消失（generation 保留不影响）。

## 6. 部署与入口

- 入口判定改为：**按部署是否提供 `agentPresets` 注册表、是否经过该 AgentLoop factory** 决定是否参与
  （不再按入口名把 ACP/SDK/Headless 与「无注册表部署」合并成一句）。
- `standard.patch.yml` 修复 + 全量基线（归档 header）+ 实际加载路径核对 + 原件备份 + 版本指纹比对（§5 v7 保留）。
  本轮仍未修（0 字节）。

## 7. 请审查者重点核的问题

1. §1.1 把 `chainLayers`/`scopeTarget` 扩成接受 `keys[]`（改 `dsh-scope` 原语）与「只加调用方 helper 不改 dsh-scope」哪种更好？
   我的规则表（epoch 链在前、长期链在后；同名近者胜；restrict 只遮非 own；guard 并集；派发单次判断）有没有与现有
   语义冲突的边界（尤其 `tools.view` 的 own/inherited 判定与 `chainLayers(exec.agent)` 的 guard 遍历）？
2. `scopeOf` 的读取消费者清单里还有哪些必须改用 `scopeViewOf(agent)`（我列了 6 处调用点 + provider 注册 + 提示 assemble）。
3. §2 的 created 监听者清单是否完整（11 处已有的 + 4 新）；「长期前置阶段」是否足以让 permission pin 先于候选构建就绪。
4. §4 degraded 后「拒绝准入」是否可接受（还是应明确继续用旧版本）；崩溃重启的一致性写法（config 内含版本号）。
5. CUA 迁移为「按 epoch composition 是否含该插件行」判断能力是否成立；`effectivePresetOf` 返回句柄（非签名）更合适吗。
6. retire/epoch 租约：`withEffectiveScope` 包装是否覆盖所有读取口（还有哪些直接 `serviceFor`/`assemble` 不经它）。
