# dsh-scope-switch

按**工作区**/单条**会话**开关 DSH 插件行（工作区三点菜单 / 会话三点菜单各一项「插件开关…」）。

- 前端：`lib/client.js`（两处 `contextMenus.register` + 面板三态：继承 / 覆盖开 / 覆盖关；自绘 SVG 图标）
- 后端：`lib/index.js`（`GET /plugins/dsh-scope-switch/state`、`POST /plugins/dsh-scope-switch/apply`；服务名 `scopeSwitch`）
- 配置：`lib/config.js`（`<DSH_HOME>/plugin-scope/config.json` 原子写、`version.hwm`、`config.lastgood.json`、`config.lock`）
- 策略：`lib/policy.js`（会话 > 工作区 > 基础；`baseDisabled` 最后强制；`gate:<base>:<sha1[:8]>` 签名）
- 测试：`node --test test/policy.test.mjs test/scope-config.test.mjs test/scope-switch-service.test.mjs`

## 宿主补丁（`host-patch/`）

本插件依赖对 DSH 宿主核心的补丁（修改安装版 `dsh` 目录下的 `lib/index.js`），见 `docs/宿主补丁-Registry-实施设计.md` 与 `host-patch/`：

- `dsh-scope`（多 key view）、`dsh-agent-preset-registry`（effective variant generation / applied / epoch / 租约 / effective-saved 刷新）、`dsh-api-session-controller`（mount 传 session 上下文、recordSelection、冷读 acquireEffectiveScope）、`dsh-subagent`、`dsh-tools`
- `host-patch/make-patches.mjs` 从 `original/` 生成 `patched/`；`verify-*.mjs` 隔离验证；`apply.mjs`（默认 dry-run，`--apply` 写入并校验哈希，`--restore --apply` 回滚）
- 部署：`host-patch/deploy.mjs`（dry-run 默认，`--apply` 才改 profile/链接/宿主）、`host-patch/rollback.mjs`
- 前置：`resources/app/dsh/.../dsh-web-app/presets/standard.patch.yml` 已从 0 修为 7286 字节（证据 `docs/原型-5-前置-证据.md`）
- 部署流程需先关闭 DSH；`app.asar` 可逆改名为 `app.asar.bak-scope-<日期>` 以回退加载 `app` 目录
