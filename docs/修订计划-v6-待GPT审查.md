# dsh-scope-switch 修订计划 v6（给 GPT 审查；未改任何宿主/代码/安装副本）

> 回应 v5 审查结论（暂不通过，阻断×4 + 重要×2）。本轮**没有**改宿主、`lib/`、`app.asar`，
> 也**没有**动解包目录里的 `standard.patch.yml`（§4 说明）。v5 的 E1 首挂方向保留；v5 的 E2（换绑）作废，
> 改为「安全边界重建 Agent 运行时组成」。

## 0. 六项审查意见 → 本版处理

| # | 审查意见 | 本版处理 |
| --- | --- | --- |
| 阻断 1 | 已开会话双向切换：开→关 `from_created` 残留；关→开 新插件收不到 `agent/created`；`rebind` 包装无解 | **§1 重建架构**（放弃 recompose 换绑） |
| 阻断 2 | 预设身份隔离：定时任务、公开列表/清单、手动 `select`、默认设置、子代理 meta、CUA 读 `composedPreset` | **§2 注册表内 requested / effective 彻底分离** |
| 阻断 3 | 创建入口缺口：`reuseLive`、claim 另建、fork、子代理显式/恢复、ACP/SDK/无注册表部署、AgentLoop 328-369 | **§3 解析集中到登记表 + AgentLoop 唯一生效点**（逐入口表） |
| 阻断 4 | 解包目录 `dsh-web-app/presets/standard.patch.yml` 为 0 字节（asar 内 7286 字节），否则整 Web bundle 被跳过 | **§4 先修副本、全量校验、再改名实验；回滚用哈希清单** |
| 重要 5 | E2b 需版本复核（连续保存、取消、失败）；多 driver 连续 turn | **§5 版本号 + turn/start 前取最新** |
| 重要 6 | 变体注册可靠性：并发 register 重复、`baseUrl` 随注册方变、不回收会持续增长 | **§6** |

前置事实（审查已实测）：`OnlyLoadAppFromAsar`、`EmbeddedAsarIntegrityValidation` 两个 fuse 均关闭 →
「无 `app.asar` 时加载 `app` 目录」有配置条件；但当前解包目录有 1 处损坏，直接切会跳整个 Web bundle。

## 1. 已开会话切换 = 在回合边界重建 Agent 运行时组成（阻断 1）

**不再**用 `recompose()`/`rebind()` 热换父链：它只改 scope 父链，撤不掉已注册在 Agent 自身 scope 的
创建期贡献，也给不了新 composition 插件一次 `agent/created`。

新机制（宿主改：`dsh-agent-loop` 为主，`dsh-agent`、`dsh-agent-preset-registry` 配合）：

```
每个 Agent 记录 effectiveVersion（已提交）与 appliedVersion（当前生效）
AgentLoop 在每一回合的 turn/start 之前（dsh-agent-loop/src/agent.ts:333-342 同一位置，每回合必经，含空闲唤醒第一轮）：
  读 effectiveVersion（含排队期间的并发保存）→ 若 != appliedVersion：
    1) rebuild 当前 Agent 的运行时组成（不动 session 身份、历史、cwd、已排队输入）：
       a. 释放旧「composition scope」（撤销 via scope 的全部注册：工具、提示段、guards、
          services、事件监听器 —— from_created 的残留也在内）与旧 generation 引用
       b. 新 scope + mount(新有效 composition)（新基础预设的插件此时才初始化）
       c. 对新 composition 的插件派发一次「agent 初始化事件」（见下）
       d. appliedVersion = effectiveVersion
    2) 同步进入 turn/start（同一 driver，队列不丢）
```

- **不调用完整 `Agent.dispose()`**（`dsh-agent-loop/src/index.ts:494-545` 会取消活动、处理收件箱、关存储句柄、
  移除 Agent）：在 AgentLoop 新增只替换「composition 绑定 + Agent 局部 scope」的 `rebuildComposition()`；
  `whenIdle`/租约/待处理输入留在原处。
- **初始化事件**：新 composition 的插件要补一次 `agent/created`（内置插件如 `file-reference-local`、
  `cua`、`permission-presets` 都在 `agent/created` 做按 agent 初始化）；旧 composition 已随 scope 释放，
  不会重复收到。需要：给 `agent/created` 加来源区分（或新增 `agent/composition-changed`），并**逐项审计**
  现有 `agent/created` 监听者的幂等性（`api-session-controller` 的 notify、`cua`、`goal`、
  `permission-presets` pin、`file-reference-local` 的 installPrompt、`subagent`、`agent-team` 等）。
  任何不幂等的先列出来，再决定是修监听者还是只对「有 scope 的新 composition」投递。
- 并发保存：保存只写 `effectiveVersion`（+1）；rebuild 用「读到的最新版本」，完成后检查是否又变 → 下一轮前再 rebuild。
- 取消/销毁/失败：取消 → 不做 rebuild、版本保持，待下一轮；rebuild 失败 → 回退旧 composition（旧 scope 尚未丢时先建新后拆旧；或失败即按旧版本重建一次），面板记错误，不丢输入。
- **验证（必须先过，才可宣称 A 档成立）**：
  - 双向表：开→关 / 关→开，工具集合、提示段、服务、监听器与「同配置新建 / 恢复」**逐项一致**（差分）；
  - 待处理输入不丢；进行中租约/外部引用不崩；连续排队输入下每轮前取最新版本；
  - `agent/created` 监听者重复调用审计通过。

## 2. 注册表内 requested / effective 分离（阻断 2）

`dsh-agent-preset-registry` 内部：
- `requestedId`（用户/会话头/设置里的**基础**预设 id）继续走 `definitions`、`list()`、`compositionInventory()`、
  `select()`、`presetForSession()`、`resolve()`、默认预设设置 —— **外部只见基础**；
- 有效组成放内部表（`effectiveFor(scope): Generation`），变体（按签名缓存）**不进 `definitions`**：
  `list()`/`compositionInventory()`/`resolve()`/`select()` 永远不返回、不接受变体 id；
- `select(agent, baseId)`：只接受基础 id，内部按当前 scope 算有效组成并挂载；写 `agent-preset/selected` 只写基础 id
  （锁保持原样，`select` 不成为已开会话切换路径）；
- `composedPreset(ctx)` 语义改为返回**基础 id**（避免定时任务 `dsh-tool-schedule/src/index.ts:329-340 → 持久化任务表`、
  子代理 `childSessionMeta`、`host-plugin-inventory:104-120`、默认设置 `settings-store:30-36` 拿到变体）；
- 新增 `effectivePresetOf(agent.ctx)` 给真正需要运行时的消费者；逐个核对 `composedPreset` 读者
  （`cua/src/index.ts:384-407` 等），确认语义变化不改变其行为或改为读新接口；
- 持久层因此**永不出现变体 id**：定时任务、会话头、子代理 meta、预设选择器、默认设置都只存基础 id；
  重启/恢复/定时任务下次触发时按各自 scope（cwd/workspace/sessionId）重新解析有效组成。

## 3. 创建入口与实际作用域（阻断 3）

- 解析集中到注册表：`effectiveFor(scope)` 由 `{sessionId, cwd, workspaceId?}` 计算（会话覆盖 > 工作区 >
  基础；工作区用 `resolveByPath` 精确 `path === cwd`（`dsh-workspace/src/index.ts:524-529`）与
  `sessionIds` 成员；不再最长前缀）。
- 生效点集中到 AgentLoop：在 `createAgent` 拿到真实 `Agent/Session/scope` 之后、`mount` 之前算有效组成
  （`dsh-agent-loop/src/index.ts:628-638` 之前），**由最终 identity 计算**（`claim` 复用失败另建后按新 id 重算；
  `reuseLive` 以「有效组成」比较而非只比基础 id）。
- 逐入口核对表（每项写清「生效/不生效 + 依据」）：
  Web 新建、Web 恢复、Web fork（`commands.ts:275-291` 用新 childId + 真实工作区）、空白会话复用、
  复用失败另建、子代理显式预设、子代理继承（**统一继承规则**：新子代理继承父的*基础*选择，有效组成按
  子代理自己的 scope（cwd/工作区）与自身覆盖重算，而非直接嵌套父 generation）、定时任务、ACP、SDK、
  Headless（无预设注册表的部署不在范围，写明）、AgentLoop 配置驱动（`dsh-agent-loop/src/index.ts:328-369`）。

## 4. 安装副本修复与回退（阻断 4）

1. 从 `app.asar` 提取 `dsh/node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml`（7286 字节，
   归档清单哈希）覆盖解包目录的 0 字节文件；
2. 全量 21,722 文件重新比对（预期 21,722/21,722 一致）+ 实际调用 `loadOverlayPatches()` 解析 minimal/standard 两份
   通过；
3. 之后才改名 `app.asar` → 重启，验证回退加载 `app` 目录；
4. 回滚清单 = 「这次改过的所有宿主文件 + 改前 SHA-256 + 解包副本修复前哈希 + app.asar 原名」，
   **不是** v5 写的「两个 lib 文件」（把 app 改名摘要有全部修改文件）。

## 5. 版本复核（重要 5）

每 Agent 存 `effectiveVersion`（保存时 +1）与 `appliedVersion`；`turn/start` 前重新读最新已提交版本（含
rebuild 期间的新保存）→ 不等再 rebuild 一次；取消（保存撤销/会话销毁）→ 不切且版本不推进；错误 → 面板报错、
旧 composition 保留（先建后拆或回退重建）。

## 6. 变体注册可靠性（重要 6）

- 并发首次注册：按签名共享 in-flight Promise（实测 duplicate `agent preset` 已复现）；
- `baseUrl`：变体在注册表内部**从基础 record 的 `context` 派生**（保留原声明的解析上下文/`baseUrl`），
  不经过闸门插件上下文的 `register`（审查实测 `observed plugin bases` 随注册方变、`readDocument` 无 baseUrl）；
- 回收：变体缓存按「无 Agent 绑定 + 不在当前配置 → 可在 rebuild/启动时 unregister」；上限告警；
  rebuild 会释放旧 scope → 后台实例/定时器随 scope 释放，数量不随切换累积（与 §1 的释放一致）。
- 匿名行：配置键 `id` 优先，否则 `name + 基础列表路径`；基础预设行变动导致路径漂移时，该键置为「需重新确认」，
  面板提示，不静默误判。

## 7. 规模与代价（要让用户知道）

- 改 DSH 宿主多包：`dsh-agent-loop`（rebuild、turn 前检查）、`dsh-agent`（Agent 局部 scope 生命周期）、
  `dsh-agent-preset-registry`（requested/effective 分离、effectiveFor）、`dsh-scope`（如需 scope 闭包）、
  `dsh-api-session-controller`（去掉分散的传参/复用判定）、`dsh-subagent`（继承规则）、`dsh-web-app` 副本修复；
  外加审计若干 `agent/created` 监听者。
- DSH 升级会覆盖；每次升级重打或改用签名补丁。
- v6 是「改核心」，不是「一个插件」的量；建议在动手前用户确认这个范围（§8 问题 5 会请审查评估是否有更小路径）。

## 8. 请审查者重点核的问题

1. §1「安全边界 rebuild」是否真的能同时消除开→关残留与关→开缺初始化（是否只需重发 `agent/created` 到新 scope，
   还是必须新增 `agent/composition-changed` 并审计监听者）；「先建后拆」与失败回退顺序是否正确。
2. §2 的 `composedPreset` 语义改为基础 id 对现有消费者（`cua`、`tool-schedule`、`subagent`、`host-plugin-inventory`、
   `settings-store`、`skill-catalog` 等）是否是零行为变化；有没有别处必须读 effective。
3. §3 把生效点移到 AgentLoop 是否覆盖审查 §2.5 的全部有注册表入口（尤其 `reuseLive`、claim 另建、fork、
   子代理继承与恢复、定时任务的最终创建调用链）；子代理「按自身 scope 重算」的继承规则是否可接受。
4. §4 修复 `standard.patch.yml` 后全量校验 + 改名回退的步骤是否足够；回滚清单是否覆盖所有风险（解包目录文件、
   更新器/升级）。
5. 是否有比「改 6 个核心包」更小的宿主扩展组合能达到同样效果（审查 §6 建议的两机制收敛能否落地）。
