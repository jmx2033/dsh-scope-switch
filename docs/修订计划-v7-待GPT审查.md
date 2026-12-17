# 修订计划 v7：可执行的生命周期契约（给 GPT 审查）

> 回应 v6 审查（仍暂不通过；保留：内部派生变体、按最终会话身份解析、先校验安装副本）。
> v7 只补阻断：**资源归属 / 初始化上下文 / 提交与版本 / 活跃与冷读取一致 / 回收 / 部署验收**。
> 本轮未改宿主、`lib/`、安装副本（`standard.patch.yml` 仍 0 字节）。

## 0. v6 审查意见 → v7 处理

| 意见 | v7 处理 |
| --- | --- |
| 旧 composition scope 边界未定义；重发 `agent/created` 不足以恢复（file-reference 缓存反例） | §1 两个所有者 + `CompositionEpoch` + 新的 composition 初始化事件；按 Agent 缓存的插件改按 epoch 缓存并随 epoch 清理 |
| 先释放 vs 先建后拆未定；候选隔离缺失；`appliedVersion = effectiveVersion` 伪代码 bug | §1.3 状态机（先建后拆、指针提交）+ 候选独立 scope + 不可变 target 快照 |
| `composedPreset` 改语义非「零副作用」；冷会话读取走 `acquireScope(baseId)` | §1.4 `effectivePresetOf` 迁移清单 + 新增 `acquireEffectiveScope({sessionId, cwd, workspaceId?, requestedBaseId})`，`skill-catalog` 改走它；前端失效事件 |
| AgentLoop 统一方向对，但顺序约束（原 setup 已挂基础预设、`reuseLive` 已有 Agent、子代理附加 persona/delegation） | §1.5 统一创建/更新链；每入口结论表（§4） |
| 局部 scope 释放 ≠ 共享 generation 实例停止（租约测试） | §1.6 回收条件：Agent 局部随 epoch 清理；共享实例在 retired 且所有持有人（绑定 + 读租约 + 候选构建）释放后清理 |
| 部署验收不全（加载路径、备份原件、版本指纹） | §5 |
| 更小实现：两个核心机制（注册表 + AgentLoop） | §3；`dsh-scope` 是否改由 epoch key 设计决定（§6-1） |

## 1. 生命周期契约

### 1.1 两个资源所有者

| 所有者 | 装什么 | 何时释放 |
| --- | --- | --- |
| **Agent 生命周期**（长期，今天就在 `agent.ctx` 的 scope 上） | Session（日志/投影/待处理收件箱）、Agent 身份、模型选择（`installModelSelection`）、长期投影 handle、宿主服务缓存（agents/sessionQuery/settings）、`agent.ctx` 本身 | Agent 销毁（原流程不变） |
| **Composition 生命周期**（每个 `CompositionEpoch`） | 预设行挂载插件产生的一切：tools 注册、systemPrompt sections/contexts/variables、guards/restrict、tool providers、事件监听器、isolate realm 内的服务、定时器/订阅/副作用 | 该 epoch 被替换或构建失败时：dispose epoch scope |

- 新增 `CompositionEpoch = { id, scopeKey(新对象), ctx, generation, signal }`；`epoch.ctx = createScope(agentScope.ctx, scopeKey)` 的子 scope。
  **每次新建 key**，不用同 key 重绑（避开 `dsh-scope:72-81,137-145` 的「already bound to a parent」）。
- **读取走「有效 composition scope」** `agent.compositionScope`（运行时指针，指向当前 applied epoch 的 scopeKey）；`agent.ctx` 仍是长期 scope。
  需要统一改的读口：各 registry 的 `view(scope)`/`assemble(context.scope)`/`serviceFor(agent, name)` 取 `effectiveScopeOf(agent)`（工具 `dsh-tools:199-227`、提示 `dsh-system-prompt:621-690`、服务 `serviceFor:340-343`）。
- **迁移要求（按 Agent 缓存的插件）**：
  - `file-reference-local`：`dsh-file-reference-local/src/index.ts:67-98` 按 Agent 缓存 fiber、清理挂 `agent/disposed` → 改为按 `(agent, epoch)` 缓存，清理挂 `epoch.ctx` 的 effect（epoch dispose 即清）。审查实测的 `context:file-reference` 丢失反例由此消失。
  - `cua`：`dsh-cua/src/index.ts:384-407` 的 per-agent scope/状态 → 用 `epoch.ctx`。
  - 其余创建期监听者逐个归堆（长期 / composition）：`permission-presets:231-235`（pin：长期）、`api-session-controller` 的 notify（长期）、`goal`、`agent-team`、`subagent`、`file-reference-local`、`cua` → §6-2 要审查给遗漏清单。

### 1.2 初始化上下文（候选 epoch）

- 新接口/事件：`ctx.on('agent/composition-init', ({ agent, epoch, signal }) => …)`，**只投递给候选 composition scope** 的插件（按 `epoch.scopeKey` 过滤）。
  监听者必须用 `epoch.ctx` 注册任何东西（不得注册到 `agent.ctx`）。
- **禁止在 composition 初始化里写持久层**（会话日志、settings、定时任务表）：这类写留在长期 setup；
  若某个现有监听者会写，迁移时拆成「长期部分」与「composition 部分」。
- 候选初始化失败 → `epoch.ctx` dispose（撤销部分注册）、丢弃候选、`applied` 不变、上报错误。
- 初始化显式接收 `signal`，候选被取消（新保存到来）时可中止。

### 1.3 提交协议与版本快照

状态机（每 Agent 一个串行队列）：

```
applied{v, epoch}  ──保存 v+1──▶  building{target v, candidate epoch}
building ──成功──▶  指针切换：agent.compositionScope = candidate.scopeKey; applied = {target v, candidate}
                  └─ 旧 epoch dispose（失败只报告，不回滚指针；稍后重试）
building ──失败/取消──▶  dispose candidate；applied 不变；记录错误/取消
提交后若 applied.v !== effectiveVersion → 再开一轮 building
```

- **先建后拆**（候选在独立 epoch scope 构建，`applied` 指针不动 → 其他消费者、活跃读取在提交前看不到候选）。
- **版本快照**：`target = effectiveVersion`（值捕获，不可变）；成功只写 `applied = target`；
  之后再比 `applied.v !== effectiveVersion`。修正 v6 的 `appliedVersion = effectiveVersion` 反例（构建 v1 中保存 v2 → 装 v1 → applied=1 → 再一轮 v2）。
- **触发点**：AgentLoop 在每回合 `turn/start` 之前（`dsh-agent-loop/src/agent.ts:333-342` 同位置，含空闲唤醒第一轮）检查并跑状态机；全部在同一 driver 的串行段里，无并发提交。
- **持久化写入**：初始化阶段不写；`agent-preset/selected` 只写基础 id（§2）。

### 1.4 活跃与冷读取一致

- 活跃：`effectivePresetOf(agent.ctx)` = 当前 epoch 的签名（新增）；`composedPreset(ctx)` 保持返回**基础/请求 id**；
  `list()/compositionInventory()/resolve()/select()` 永不返回变体（内部 epoch 不进 `definitions`）。
- 消费方迁移（逐项，读 effective 还是 base 明示）：
  - `cua`（`:384-407`，判断工具注册条件）→ 读 `effectivePresetOf`（它要的是「当前能力是否存在」）；
  - `tool-schedule`（`:329-340` → 任务表 `agentPreset`）→ 读基础 id（`composedPreset`）；
  - `childSessionMeta`（`:135-145`）→ 基础 id；恢复时经 §1.5 重新解析；
  - `host-plugin-inventory`（`:104-120`）/ 前端默认设置（`settings-store:30-36`）→ 只列/只存基础。
- **冷读取**：新增 `agentPresets.acquireEffectiveScope({ requestedBaseId, sessionId?, cwd, workspaceId? })`
  → 返回「该(会话)作用域有效 generation」的租约与对应服务；`skill-catalog`（`dsh-api-session-controller/src/skill-catalog.ts:63-78,94-103`）从 `acquireScope(baseId)` 改走它。
  语义：冷读按**已保存配置（effectiveVersion）**解析，不依赖 Agent 是否存在；与下一轮 rebuild 后的活跃状态一致。
  `acquireScope(baseId)` 保留（无覆盖信息的旧调用）。
- **前端失效**：新增事件 `agent-preset/effective-changed { sessionId, requestedBaseId, signature }`；
  保存配置后广播，前端刷新会话工具/技能/预设 UI（不只靠基础预设的 selected 事件）。

### 1.5 统一创建/更新链（AgentLoop 唯一生效点）

现顺序（`dsh-agent-loop/src/index.ts:622-638`）：进入并公告 Session → 执行调用方 setup → 提交 setup → 登记 Agent → 派发 `agent/created`。

新链：
1. 进入 Session、建长期 `agentScope`；
2. 调用方 setup 只做长期初始化（模型选择等）；**不再在 setup 里 `presets.mount`**；
3. AgentLoop 调 `agentPresets.effectiveFor({sessionId, cwd, workspaceId})` → 建候选 epoch → composition 初始化（§1.2）→ 提交指针 → 登记 Agent → 派发 `agent/created`（**长期监听者**）；
4. `reuseLive` 已存在 Agent 不走创建链：按同一「保存版本 → 回合准入」状态机在下一 `turn/start` 前 rebuild；
5. 子代理附加贡献（persona、delegation）归类为 **composition**（每次重建重新应用，声明式）；
6. 继承语义（写进验收用例）：子代理继承父的**基础选择**，有效组成按子代理自己的 scope（cwd/工作区 + 自身覆盖）重算 → 父会话单独关闭的插件在子代理中默认**重新开启**。

### 1.6 回收（Agent 局部 vs 共享 generation）

- **Agent 局部贡献**：epoch scope 里的注册随 epoch 替换/失败 dispose 立即消失（`old epoch` 在提交后 dispose，或候选失败时 dispose）。
- **共享插件实例**（同签名 generation 被多 Agent / 读租约共享）：**不**随某个 Agent 的局部清理停止；
  只有 `retired && 绑定数=0 && 读租约=0 && 进行中候选构建=0` 时才 dispose（审查实测：两个 Agent + 租约 →
  释放一个 Agent 仍 0 次清理、全部 Agent 释放且定义注销但租约在仍 0 次、最后租约释放才 1 次清理）。
- 变体缓存：同条件满足且不在当前配置时才 unregister；否则保留（资源上限告警，不在切换时扔仍在用的实例）。

## 2. 判定与配置（沿用 v5/v6，保留）

- `baseDisabled` 最后强制并入；工作区用 `resolveByPath` 精确 `path === cwd` + `sessionIds`；
- 行键 = `id ?? name+路径`；两段提交（先验证 epoch 构建成功再写 config）；
- 保存写 `effectiveVersion`（自增），不改活跃绑定。

## 3. 两处核心机制（收敛）

| 机制 | 责任 |
| --- | --- |
| `dsh-agent-preset-registry` | 有效解析（`effectiveFor`）、内部 epoch/generation 与签名缓存、租约（绑定 / 读租约 / 候选构建）、`acquireEffectiveScope`、基础 id 对外语义 |
| `dsh-agent-loop` | `CompositionEpoch` 生命周期（创建/候选初始化/提交指针/清理）、回合准入时的状态机、长期 vs composition 资源划分、创建与更新链 |

调用方与监听者围绕这两处适配（`session-controller`、`subagent`、`cua`、`file-reference-local`、`skill-catalog`、`tool-schedule` 等）。
`dsh-scope` 是否需要改：若 epoch 用**新 key 子 scope** 即可满足父链/读取/事件路由，则不改 `dsh-scope`（§6-1 请审查确认）。

## 4. 入口清单（每入口：最终身份来源 / setup / 持久化 / 生效链）

| 入口 | 最终身份 | 生效链 |
| --- | --- | --- |
| Web 新建 | 新 sessionId + cwd + workspaceId | 创建链（§1.5）→ 首个 epoch |
| Web 恢复 | 已有 sessionId + header.cwd | 创建链；按保存的基础 id + scope 重算 |
| Web fork | 新 childId + 真实工作区（`commands.ts:275-291`） | 创建链 |
| 空白会话复用（`reuseLive`） | 已有 Agent | 更新链（状态机在下一 turn/start） |
| 复用失败另建 | **新分配**的 sessionId | 创建链按新身份解析（不用旧 scope 的半成品） |
| 子代理显式预设 / 继承 / 恢复 | 子 sessionId + 继承的基础选择 | 创建链 + §1.5-6 语义 |
| 定时任务创建 | 任务保存的基础 id（`composedPreset`→base） | 复用 Web 创建链，按到期的 cwd/session 算 |
| ACP / SDK / Headless / 无预设注册表部署 | 不参与（写明文；无注册表即无变体） | — |
| AgentLoop 配置驱动（`index.ts:328-369`） | AgentLoop 建 | 创建链 |

## 5. 部署验收（保留 v6 §4 并补三项）

1. 从 `app.asar` 提取 `standard.patch.yml`（7286 B，归档清单哈希）覆盖 0 字节副本 → 全量校验（基线从归档 header 清单生成，不写死 21,722）→ `loadOverlayPatches()` 解析通过。
2. 改名 `app.asar` 重启后：核对**实际加载的模块路径**（进程/解析结果指向 `resources\app\…` 而非 asar）与是否真运行了目标副本。
3. 回滚清单：每个被改文件 **备份原件内容**（SHA 只用于核对）；「还原两个 lib」改为「按修改清单全部还原 + `app.asar` 原名」。
4. 更新后：先比对 DSH 安装版本与本清单文件的原 SHA；不匹配即停止并提示，不混用旧版本补丁。

## 6. 请审查者重点核的问题

1. §1.1「读取走 `agent.compositionScope` 指针」是否可行：会不会打破依赖 `scopeOf(agent.ctx)` 的一批读取/事件路由？
   用「新 key 子 scope 每次新建」是否真的不用改 `dsh-scope`（父链只增不解绑，新 key 不冲突；读取/`scopeTarget` 用新 key 是否覆盖所有 `chainLayers` / `scopeTarget` 调用）？
2. §1.1/§1.2 的创建期监听者分堆是否完整（请给遗漏清单）：`file-reference-local`、`cua`、`permission-presets`、`goal`、`agent-team`、`subagent`、会话控制器 notify、其它包；哪些按 Agent 缓存、哪些不能迁出 `agent.ctx`。
3. §1.4 冷读取 API 的形状与 `skill-catalog` 迁移；冷读按 effective（已保存）而不是 applied 是否与你的「冷会话租约」要求一致；`acquireScope` 是否可废弃或共存。
4. §1.3 状态机在「会话销毁/取消/崩溃重启」下是否闭环；候选 epoch 构建期间的持久化禁止清单是否合理。
5. §1.6 共享 generation 的回收条件（绑定 + 读租约 + 候选构建 + retired）与 `acquireEffectiveScope` 的租约交互是否正确。
6. §5 的部署验收是否足够；`dsh-scope` 是否真不用改。
