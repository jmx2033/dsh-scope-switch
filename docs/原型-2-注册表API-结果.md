# 原型 2/5：注册表 API 映射探针结果

- 入口：`node prototype/registry-api-probe.mjs`（隔离 Node 进程；只读 import 安装版 lib，不改宿主）
- 断言：**46 条，46 pass / 0 fail**；退出码 **0**（输出文件末尾有 `EXIT=0` 行）；`unhandledRejection = 0`
- 原始输出存档：`prototype/registry-api-output.txt`
- 本轮新增/改动：`prototype/registry-api-probe.mjs`、`prototype/registry-api-output.txt`、本文件。未改 `lib/`、宿主、`app.asar`、`standard.patch.yml`（仍 0 字节）。

## 运行命令与完整原始输出

```
> cd D:\dsh-plugins\dsh-scope-switch
> node prototype\registry-api-probe.mjs
setup: loader + registry constructed
PASS [P1] 固定 fixture：standard 已注册 + generation 存在 + fixture A/B 已 apply — {"def":true,"gen":true,"applied":true}
PASS [P1] 旧 API：composedPreset(agentScope.ctx) === undefined（长期 key 无 generation parent，需新映射） — undefined
PASS [P1] 旧 API：composedPreset(epochScope.ctx) === "standard"（旧路径只在 epoch/generation 层可用） — standard
PASS [P2] 包装前：list() 含内部 gate id（泄漏）
PASS [P2] 包装前：compositionInventory() 含内部 gate id（泄漏）
PASS [P2] 包装前：resolve(gate) 成功（泄漏）
PASS [P2] 包装前：acquireScope(gate) 成功（泄漏）
PASS [P2] 包装后：list() 不含 gate
PASS [P2] 包装后：compositionInventory() 不含 gate
PASS [P2] 包装后：resolve(gate) → agent-preset/not-found
PASS [P2] 包装后：acquireScope(gate) 拒绝
PASS [P2] 包装后：mount(gate) 拒绝且未产生 bind（users 不变） — users=1 base=1
PASS [P2] 包装后：select(gate) 拒绝且未触碰 agent（append 未被调用）
PASS [P3] requestedPresetOf(agent.ctx) === "standard"（base，不含变体）
PASS [P3] effectivePresetOf 返回句柄：epochScopeKey=eA / generationKey=genStd
PASS [P3] 第二次提交后：旧 handle 仍指旧 epoch eA（捕获不变），新 handle 指 eB
PASS [P3] 提交/失败前后 requestedPresetOf 始终 base "standard"
PASS [P3] 提交失败不改 applied/映射（handle 与 applied 保持提交前）
PASS [P3] epochGenerationFor(agent.ctx) 直达映射 → genStd
PASS [P3] epochGenerationFor(任意深度子 scope) 沿 scopeParentOf 找到 generation — true
PASS [P4] workspace 覆盖（cwd 精确匹配 w1）：off = row-b + row.baseOff — ["row-b","row.baseOff"]
PASS [P4] session 覆盖 workspace（s1.on 消掉 row-b）：off 只剩 row.baseOff — ["row.baseOff"]
PASS [P4] baseDisabled 强制：s2.on 不能打开 row.baseOff
PASS [P4] 缺 session/cwd/workspace：只 baseDisabled，且静默无 warning
PASS [P4] 未知 sessionId：按无覆盖并记 warning
PASS [P4] 未知 workspaceId：按无覆盖并记 warning
PASS [P4] 取 lease 后真实 users 增加 1 — users=2 u0=1
PASS [P4] 原子版本固定：旧 lease 仍 v1（版本/签名不变），新 lease 为 v2 且签名不同
PASS [P4] 两个 lease 同时持有时 users 再 +1
PASS [P4] 释放一个 lease 后 users -1
PASS [P4] 全部释放后 users 回到基线
PASS [P4] coldbase：取 lease 后真实 users = 1
PASS [P4] unregister 后（retired）但 lease 仍在：users=1 且 cleanup 计数未变（未清理） — cleanups=0 before=0
PASS [P4] unregister 后新 acquireEffectiveScope 被拒（not-found）
PASS [P4] 释放最后 lease：users→0 且 fixture cleanup 发生一次
PASS [P5] 保存失败：不产生 effective-saved（事件数不变）
PASS [P5] 保存成功发 effective-saved（带 target / configVersion / requestedSignature）
PASS [P5] 前端规则：saved 后只标 pending，活跃视图仍旧 sig0
PASS [P5] 提交成功：applied(ok:true, appliedVersion=2, appliedSignature=sig1) 在指针提交后发
PASS [P5] 前端规则：applied ok 后活跃视图更新为 sig1、pending 清空
PASS [P5] 构建/提交失败：applied(ok:false) 携带旧 applied 版本/签名 + 请求签名 + reason
PASS [P5] 前端规则：失败保留旧活跃 sig1 并显示错误
PASS [P5] 提交后清理失败：applied(ok:true) 已发 + 另发 cleanup-failed；不误报 ok:false
PASS [P5] 前端规则：cleanup-failed 只记错误，活跃视图保持新值 sig3
RECORD [P6] real gen.users: standard=1 / appliedPlugins=["A","B","A","A"] / cleanups=["A"]
RECORD [P6] wrapped functions (prototype instance-level): registry.list, compositionInventory, resolve, acquireScope, mount, select; new helpers: requestedPresetOf, effectivePresetOf, epochGenerationFor, acquireEffectiveScope
PASS [P6] 记录项：genStd.users 为数字（真实读取）
PASS [P6] 记录项：包装函数清单已打印（见 RECORD 行）

SUMMARY total=46 pass=46 fail=0 unhandledRejection=0
EXIT=0
```

## 场景与断言说明（对应设计 §6 的 6 组）

- **P1 固定 fixture（防恒真）**：真实 `registry.register('standard', [fixture A,B])` → 断言 def 在 `definitions`、generation 存在、fixture apply 过；然后才测 `composedPreset(agentScope.ctx) === undefined`（长期 key 无 generation parent），并对照 `composedPreset(epochScope.ctx) === 'standard'`（旧路径只在 epoch/generation 层可用）。
- **P2 泄漏面 + 包装**：真实 `register('gate:standard:leak01', [A, B disabled])` 后，包装前 `list()`/`compositionInventory()`/`resolve(gate)`/`acquireScope(gate)` 都成功（泄漏证据）；在 **registry 实例上**（原型，不是改源码）包装 6 个方法后：`list()`/`compositionInventory()` 不含 gate；`resolve(gate)` → `agent-preset/not-found`；`acquireScope(gate)` 拒绝；`mount(validCtx, gate)` 拒绝且 `gen.users` 不变（基线：已合法 mount 一个 `standard` 绑定）；`select(fakeAgent, gate)` 拒绝且 fakeAgent 的 `session.append` 未被调用。
- **P3 映射**：原型 `effectiveByAgent` Map + `requestedPresetOf`/`effectivePresetOf`/`epochGenerationFor`。两次提交（epoch eA→eB）后旧 handle 仍指 eA；`requestedPresetOf` 始终 `standard`；提交失败不改 applied/映射；`epochGenerationFor(agent.ctx)` 直达映射；任意深度子 scope（`deep → eB → generation`）沿 `scopeParentOf` 找到 generation。
- **P4 冷读**：原型 `ScopeConfig` 快照 + `acquireEffectiveScope`（真实 `registry.acquireScope(baseId)` 做 generation users 记账，`viewScopeKey` 绑定到 generation key）。覆盖优先级（session>workspace>base）、`baseDisabled` 最后强制、缺 session/cwd 静默、未知 session/workspace 记 warning 且按无覆盖；**原子版本固定**（v1 lease 期间 v2 保存，v1 lease 的 configVersion/signature 不变）；真实 `users` 增减；coldbase：lease 后 `unregister`（retired，users=1 不清理）→ 新 acquire 被拒 → 释放 lease → users 0 + cleanup 一次。
- **P5 事件**：原型事件与前端 reducer。保存失败不发 `saved`；保存成功发 `saved {target, configVersion, requestedBaseId, requestedSignature}`（前端只标 pending，活跃视图仍旧）；提交成功 `applied(ok:true, appliedVersion=新, appliedSignature)` 在指针提交后发（前端更新活跃）；构建/提交失败 `applied(ok:false)` 带旧 applied 版本/签名 + 请求签名 + reason（前端保留旧视图 + 错误）；提交后清理失败 `applied(ok:true)` + 单独 `cleanup-failed`（不误报 `ok:false`），前端活跃保持新值只记错误。
- **P6 记录项**：真实 `gen.users` 读数、被包装函数清单（非行为断言）。

## 真实安装包 vs 原型 harness

**真实**：`@deepseek-ai/cordis`（Context/plugin/effect）、`@deepseek-ai/cordis-plugin-loader`（Loader）、`@deepseek-ai/dsh-scope`（createScope/bindScopeParent/scopeOf/scopeParentOf）、`@deepseek-ai/dsh-agent-preset-registry` 的 `register/list/compositionInventory/resolve/acquireScope/mount/select/composedPreset` 与真实 `generation.users`/`unregister`/`collect`；fixture A/B 真实被 mount。

**原型 harness（不是宿主已有 API）**：
- **包装是 registry 实例上的 monkeypatch**（`registry.list = …` 等），**不是**改 `dsh-agent-preset-registry` 源码；真实源码改动仍待 2/5 实现。
- `effectiveByAgent` Map、`requestedPresetOf` / `effectivePresetOf` / `epochGenerationFor` / `acquireEffectiveScope` / `ScopeConfig` + 快照 + signature（`sigOf` 为简化字符串，不是真实 hash）/ warning 收集。
- `acquireEffectiveScope` 用**真实 `registry.acquireScope(baseId)`** 做 users/lease 记账（2/5 真实实现应为内部变体 generation 的 acquire，不改 base 的可见租约）。
- 事件用普通数组 + 前端 reducer 模拟（**不是** cordis 事件/真实 Web 前端订阅者）。
- `select(gate)` 只测「拒绝且不触碰 agent」，未测成功选择路径（要真实 Agent 对象）；`composedPreset` 未包装成返回 base（只以 `requestedPresetOf` 演示）。

## 未验证项（明确）

- 真实修改 `dsh-agent-preset-registry`（`generationFor`/`composedPreset`/`serviceFor`/`composeFrom`/`mount`/`select`）与 `dsh-scope` 多 key view、`dsh-tools`/`dsh-system-prompt`/`dsh-skill` 读取改 view、`ResolvedToolSet.view` 身份、`dsh-agent-loop` turn/start、`dsh-subagent`、`cua`、`tool-schedule`、`settings-store`、真实 Web 前端订阅者。
- 多 key 派发/合并（`scopeTarget`/`chainLayers` 接受 view）真实行为——上一轮原型 1 只验证过 NamedEntries 合并。
- 真实 `select` 成功路径、真实 `toolSet.view` 恒等判断替换、真实 GUI 刷新。
- 4/5（degraded/lastGood 持久化/保存失败回滚）；5/5 部署（先修 `standard.patch.yml` 0 字节、`app.asar` 改名实验）。
- 真实 `scope.viewKey` 的访存链是否要 bind 到 generation 之外的长期层（本原型 `viewScopeKey` 只绑 generation）。

## go / no-go

- **2/5 原型：go（harness / 实例包装层）**：46/46 断言通过，EXIT=0；真实 registry 的泄漏面被实证，包装后 6 个入口按设计过滤/拒绝且 users 不变；映射/冷读/事件/前端规则按 v2 设计可运行、具备可测断言。
- 下一步：若复审通过 → 写 4/5（degraded / lastGood 持久化）设计或按用户要求推进正式宿主改动计划；宿主改动仍需用户确认落地方式（app.asar 改名回退 app 目录 + 修 `standard.patch.yml`）与重启窗口。

## 复审 v2 修复（collab-d422a97a）

- P4 `cleanBefore` 提前到 **`unregister()` 之前**记录（cl1 取得之后）；`unregister` 后断言 `genCold.retired===true && users===1 && cleanups 计数===cleanBefore`（cleanup 计数未变，`cleanups=0 before=0` 为当场读数），再拒绝新 acquire，释放 cl1 后断言 cleanup 计数 +1。
- 运行输出末尾追加显式 `EXIT=0` 行（归档 `prototype/registry-api-output.txt`），并重跑探针：46/46 PASS。
