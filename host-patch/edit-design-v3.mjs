// 更新设计文档到 v3（按 70deb867 复审）并加强探针 1 断言
import fs from 'node:fs'
const f = 'D:/dsh-plugins/dsh-scope-switch/docs/宿主插件-作用域屏蔽-设计.md'
let lines = fs.readFileSync(f, 'utf8').split('\n')
const set = (match, text) => { const i = lines.findIndex((l) => l.includes(match)); if (i < 0) { console.log('MISS', match); process.exitCode = 1; return } lines[i] = text; console.log('OK', match.slice(0, 20)) }
const insertAfter = (match, texts) => { const i = lines.findIndex((l) => l.includes(match)); if (i < 0) { console.log('MISS-INS', match); process.exitCode = 1; return } lines.splice(i + 1, 0, ...texts); console.log('OK-INS', match.slice(0, 20)) }

set('设计 v2（按审查 70b72f4b', '# 宿主插件按工作区/会话屏蔽（新方向）设计 v3（按审查 70b72f4b / 70deb867 修订；待审）')
set('v2 只改审查 70b72f4b', '> v3：70b72f4b 的 6 点 + 70deb867 必改（身份来源改自算 barePackageName；真实 API 名 tools(provider)；UI 行源=listBundles；映射边界/无映射语义；版本标识统一）。')
set('- 来源：`pluginPackages` 服务', '- 来源：**`pluginManager.listBundles()`**（`dsh-plugin-manager`，读 profile manifest `dependencies`/installation/selected/catalog 的 bundle 行）——与「设置→插件 / 已安装 41」同源。行取 `name`（= package 名）+ installed/selected/enabled 只作显示状态，**`enabled` 不作行是否存在条件**；`listPlugins()`/`pluginInventory.list()` 是另一份数据（Loader entries+patchId），只用于映射参考。')
set('entryPkg(entry) = pluginPackages.metaOf', '`entryPkg(entry) = barePackageName(entry.options.name)`（自算：`@scope/pkg/sub→@scope/pkg`、`pkg/sub→pkg`；以 `.`/`/`/`\\\\`/`#` 开头、含 `:`（file URL 等）、内建模块 → `undefined` 即「unmapped/不归属任何 package」，不猜）。**不再依赖 `metaOf` 取包名**——已核实 `metaOf→readPluginMeta` 只返回 `{title, description, icon?, error?}`（显示元数据，无 package 名）。')
insertAfter('entryPkg(entry) = barePackageName', [
  '  - 映射边界（保守）：① bundle 有 UI 行但无 Loader entry → 行保留、映射为空（off 无运行时效果，但配置可存）；② entry 无包名（相对路径/file URL/非包名）→ 标 `unmapped`，不归属任何 bundle；③ bundle 的 entry 用了**非本包名**（barePackageName ≠ 该 bundle）→ 不把它错归到 bundle，探针 2 显式暴露列出；④ `packageId → entries` 只表达「名称可归一化且同名」的已证子集（漏控项需后续 manifest 级关联才能补齐）。'
])
set('关键前提（**先探针核实**）', '- 关键前提（探针 1 已证 **6/6**）：`this.ctx` 是调用方的**派生 ctx**（`this.ctx !== callerCtx` 对象不相同），但 `this.ctx.fiber.entry.options.id/name` 与调用方 entry 一致 → owner 可经 `this.ctx.fiber.entry` 取（`barePackageName(options.name)` 得 packageId，无包名则回退 `options.name`；再不行不记 owner）；`loader.entries()` 的 id = `entry.id`（`pluginInventory` entryId 口径）。仍需探针 2 核：41 个已安装 bundles 与实际 Loader entries 的映射、非本包名 entry 情况。')
set('注册表**（`section()/context()/variable()/toolProvider()`）', '1. **注册表**（实际 API 名：`section()` / `context()` / `variable()` / **`tools(provider)`**（toolProvider 注册口，源码 `systemPrompt.tools(provider)` `:302`）/ `suppressRuntimeContext()`）：走 `ScopedLayers`，注册时记 owner；`assemble()` 里**合并同名项之前**按 owner 过滤（先过滤 provider 层/层内条目，再 `merge`/覆盖）——被关插件的高优先级同名 section 不会遮住仍启用的低层同名项。')
set('1. 「已安装 packages」清单的服务/接口', '1. 「已安装」清单：已确认同源为 `pluginManager.listBundles()`（bundle 行 name/installed/enabled…）；`metaOf` 只给显示元数据（不提供 package 名）。探针 2 核 `listBundles()` 行集合与接口可调用性（在隔离 root 里需要 `pluginManager` 依赖较重的服务时，改用直接读 profile manifest `dependencies` 做对照即可）。')

fs.writeFileSync(f, lines.join('\n'))
console.log('doc updated')
