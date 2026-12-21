// dsh-scope-switch provisional helpers（Patch 11 注入源码；单一真源）
// 本文件是【要注入 app-boot 的源码文本】，不是可执行模块；由 make-patches.mjs 读取后注入。
// ===== dsh-scope-switch provisional helpers (Patch 11) =====
// 坏 allowlist 按 home 路径限频告警一次（避免每次候选都刷 stderr）
const hostScopeWarnedAllowlist = /* @__PURE__ */ new Set();
function hostScopeWarnAllowlist(home) {
  if (hostScopeWarnedAllowlist.has(home)) return;
  hostScopeWarnedAllowlist.add(home);
  process.stderr.write("dsh-scope-switch: scope-safe-bundles.json invalid, treating as empty (" + home + ")\n");
}
function hostScopeDeny() {
  return {
    selfKeys: new Set(["dsh-scope-switch", "@local/dsh-scope-switch"]),
    names: new Set([...PROTECTED_PLUGINS, "@deepseek-ai/dsh-scope-switch"]),
  };
}
function hostScopePlain(o) { return o !== null && typeof o === "object" && !Array.isArray(o); }
function hostScopeValidConfig(cfg) {
  const strs = (a) => Array.isArray(a) && a.every((x) => typeof x === "string");
  const rows = (t) => hostScopePlain(t) && Object.values(t).every((r) => hostScopePlain(r) && strs(r.off) && strs(r.on));
  return hostScopePlain(cfg) && Number.isInteger(cfg.version) && cfg.version >= 1
    && rows(cfg.workspaces) && rows(cfg.sessions)
    && (cfg.hostPlugins === void 0 || (hostScopePlain(cfg.hostPlugins) && rows(cfg.hostPlugins.workspaces) && rows(cfg.hostPlugins.sessions)));
}
function hostScopeBare(spec) {
  const BS = String.fromCharCode(92);
  if (typeof spec !== "string" || spec === "" || spec[0] === "." || spec[0] === "/" || spec[0] === BS || spec[0] === "#" || spec.includes(":") || isBuiltin(spec)) return void 0;
  const first = spec.indexOf("/");
  if (spec[0] !== "@") return first < 0 ? spec : spec.slice(0, first);
  if (first < 0) return;
  const second = spec.indexOf("/", first + 1);
  return second < 0 ? spec : spec.slice(0, second);
}
function hostScopeOnTokens(cfg) {
  if (!hostScopePlain(cfg?.hostPlugins)) return [];
  const onOf = (l) => Array.isArray(l?.on) ? l.on : [];
  return [...new Set([
    ...Object.values(cfg.hostPlugins.workspaces ?? {}).flatMap(onOf),
    ...Object.values(cfg.hostPlugins.sessions ?? {}).flatMap(onOf),
  ])].sort();
}
function hostScopeReadPatchRows(file) {
  let content;
  try { content = readFileSync(file, "utf8"); }
  catch (e) { return e?.code === "ENOENT" ? [] : null; }
  try {
    const raw = load(content, { schema: entryListSchema });
    return raw === void 0 || raw === null ? [] : (Array.isArray(raw) ? raw : null);
  } catch (e) { return null; }
}
// 从 patch list 抽出 {entries:[{fullId,name,group}], idless, opaque}；不做包身份/安全校验
function hostScopeEntriesRaw(rows) {
  const entries = [];
  let idless = false, opaque = false;
  const walk = (list, parent) => {
    for (const row of list) {
      if (row === null || typeof row !== "object" || Array.isArray(row)
          || isJsExpr(row.name) || isJsExpr(row.id) || isJsExpr(row.group)) { opaque = true; continue; }
      if (typeof row.id !== "string" || row.id === "") { idless = true; continue; }
      const fullId = parent === void 0 ? row.id : parent + ":" + row.id;
      entries.push({ fullId, name: row.name, group: row.group === true });
      if (row.group === true && Array.isArray(row.config)) walk(row.config, fullId);
      else if (row.group === true) { opaque = true; }
    }
  };
  for (const patch of rows) {
    if (patch === null || typeof patch !== "object" || Array.isArray(patch)) { opaque = true; continue; }
    if (isJsExpr(patch.id) || isJsExpr(patch.insert) || isJsExpr(patch.name)) { opaque = true; continue; }
    if (Array.isArray(patch.insert)) {
      // 宿主 applyPatches：id 缺失或空字符串 = 根插入（fullId 为裸 child）；非空字面 string = id:child；其它形态 → opaque
      if (patch.id === void 0 || patch.id === "") walk(patch.insert, void 0);
      else if (typeof patch.id === "string") walk(patch.insert, patch.id);
      else opaque = true;
    } else if (typeof patch.id === "string") entries.push({ fullId: patch.id, name: patch.name, group: false });
    else opaque = true;
  }
  return { entries, idless, opaque };
}
// 全层 ledger：selected bundles → profile patch → home patch → overlays
function hostScopeBuildLedger(binName, context) {
  const ledger = { ids: new Set(), idless: false, opaque: false, selectedUnknown: false };
  const add = (rows) => {
    if (rows === null) { ledger.opaque = true; return; }
    const ex = hostScopeEntriesRaw(rows);
    for (const e of ex.entries) ledger.ids.add(e.fullId);
    if (ex.idless) ledger.idless = true;
    if (ex.opaque) ledger.opaque = true;
  };
  let selected = [];
  try {
    const m = readProfileManifest(binName, context.dir);
    selected = m.dsh?.profile?.bundles ?? [];
  } catch (e) { ledger.selectedUnknown = true; }
  for (const key of selected) try {
    const dir = realpathSync(resolveBundleDir(binName, key, context.installAnchor, context.dir));
    const m = readProfileManifest(binName, dir);
    for (const file of bundlePatchPaths(dir, m.dsh?.bundle)) add(hostScopeReadPatchRows(file));
  } catch (e) { ledger.opaque = true; } // selected bundle 无法完整解析 → fail-closed（不能静默跳过导致候选错误放行）
  add(hostScopeReadPatchRows(context.patchPath));
  add(hostScopeReadPatchRows(join(context.home, "cordis.patch.yml")));
  for (const ov of context.overlays ?? []) if (Array.isArray(ov)) add(ov);
  return ledger;
}
function hostScopeBundleCandidate(binName, context, bundleKey, ledger) {
  const reasons = [], deny = hostScopeDeny();
  if (deny.selfKeys.has(bundleKey) || deny.names.has(bundleKey)) return { eligible: false, reasons: ["protected"] };
  if (ledger === void 0) ledger = hostScopeBuildLedger(binName, context);
  if (ledger.selectedUnknown) reasons.push("selected-unknown");
  if (ledger.idless) reasons.push("prior-idless");
  if (ledger.opaque) reasons.push("prior-opaque");
  let dir, linkDir, manifest, pkgName, patchPaths;
  try {
    // 保留未 realpath 的包入口路径：junction 包（如 profile/node_modules/x → D:\...）从真实目录 require 包名会 MODULE_NOT_FOUND，
    // 必须从 profile 里的入口路径解析 name；rel 基准仍用真实目录（见 name-outside-package 检查）。
    linkDir = resolveBundleDir(binName, bundleKey, context.installAnchor, context.dir);
    dir = realpathSync(linkDir);
    manifest = readProfileManifest(binName, dir);
    pkgName = manifest.name;
    if (typeof pkgName !== "string" || deny.selfKeys.has(pkgName) || deny.names.has(pkgName)) return { eligible: false, reasons: ["protected"] };
    patchPaths = bundlePatchPaths(dir, manifest.dsh?.bundle);
    if (patchPaths.length === 0) return { eligible: false, reasons: ["not-bundle"] };
  } catch (e) { return { eligible: false, reasons: ["unresolved"] }; }
  const ownerKeys = [], entryIds = [], ownersByEntryId = {}, seen = new Set();
  const isRow = (o) => o !== null && typeof o === "object" && !Array.isArray(o);
  const localGroups = new Set();
  const checkRows = (rows, parentId) => {
    for (const row of rows) {
      if (!isRow(row) || isJsExpr(row.name) || isJsExpr(row.id) || isJsExpr(row.group)) { reasons.push("bad-patch"); continue; }
      if (typeof row.id !== "string" || row.id === "") { reasons.push("missing-id"); continue; }
      const fullId = parentId === void 0 ? row.id : parentId + ":" + row.id;
      if (seen.has(fullId)) { reasons.push("duplicate-id"); continue; }
      if (ledger.ids.has(fullId)) { reasons.push("foreign-id"); continue; }
      seen.add(fullId);
      if (Object.keys(row).some((k) => !["id", "name", "group", "config"].includes(k))) { reasons.push("disallowed-field"); continue; }
      if (row.group === true) {
        if (!Array.isArray(row.config) || row.config.length === 0 || row.name !== void 0) { reasons.push("bad-group"); continue; }
        entryIds.push(fullId); localGroups.add(fullId);
        checkRows(row.config, fullId);
      } else {
        // config 允许作为插件配置传入（宿主 patch 方言标准字段），但必须是解析后的字面 record，且根级不能是 JS 表达式；
        // 内部嵌套 !!js 是宿主标准配置方言，保留由用户 allowlist 承担信任。
        if (typeof row.name !== "string" || row.group !== void 0
            || (row.config !== void 0 && (!hostScopePlain(row.config) || isJsExpr(row.config)))) { reasons.push("bad-patch"); continue; }
        const bare = hostScopeBare(row.name);
        if (bare === void 0 || bare !== pkgName) { reasons.push("foreign-name"); continue; }
        if (deny.names.has(bare) || deny.selfKeys.has(bare)) { reasons.push("protected"); continue; }
        try {
          const resolved = createRequire(join(linkDir || dir, "package.json")).resolve(row.name);
          const rel = relative(realpathSync(dir), realpathSync(resolved));
          if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) { reasons.push("name-outside-package"); continue; }
        } catch (e) { reasons.push("name-outside-package"); continue; }
        entryIds.push(fullId); ownerKeys.push(bare); ownersByEntryId[fullId] = bare;
      }
    }
  };
  for (const file of patchPaths) {
    let real;
    try { real = realpathSync(file); } catch (e) { reasons.push("unresolved"); continue; }
    const rel = relative(realpathSync(dir), real);
    if (rel.startsWith("..") || isAbsolute(rel)) { reasons.push("patch-outside"); continue; }
    const raw = hostScopeReadPatchRows(file);
    if (raw === null) { reasons.push("bad-patch"); continue; }
    for (const patch of raw) {
      if (!isRow(patch) || isJsExpr(patch.id) || isJsExpr(patch.name) || isJsExpr(patch.insert)) { reasons.push("js-expression"); continue; }
      if (Object.keys(patch).some((k) => !["id", "insert"].includes(k))) { reasons.push("overrides-not-allowed"); continue; }
      if (Array.isArray(patch.insert)) {
        if (patch.id === void 0 || patch.id === "") checkRows(patch.insert, void 0); // 宿主语义：根插入
        else if (typeof patch.id === "string") {
          if (!localGroups.has(patch.id)) { reasons.push("foreign-group"); continue; }
          checkRows(patch.insert, patch.id);
        } else { reasons.push("bad-patch"); continue; } // 非字符串目标 → fail-closed
      } else { reasons.push("bad-patch"); continue; } // insert 必须是数组（含缺失/非数组）
    }
  }
  // 平台兼容门（v10：原设计声称保留但此前缺失，此处补齐；与 selected 路径 app-boot 1810-1812 同语义）
  try { assertBundlePlatform(manifest.dsh?.bundle?.platforms, process.platform); }
  catch (e) { reasons.push("platform"); }
  let exemptions = {};
  try { exemptions = readProfileVersionExemptions(context.dir); } catch (e) {}
  // 兼容门：仅当能获得宿主版本时才判断；拿不到版本是宿主环境问题，不归咎候选（避免探针/冷启动误报 compat-error）
  let runtimeVersion = null;
  try { runtimeVersion = getDshRuntimeVersion(); } catch (e) {}
  if (runtimeVersion !== null) {
    let compat;
    try { compat = evaluatePluginCompatibility(manifest, exemptions, runtimeVersion); }
    catch (e) { reasons.push("compat-error"); }
    if (compat !== void 0 && !compat.exempted) reasons.push("compat");
  }
  // 用户 allowlist 是唯一 opt-in（作者 dsh.scopeSafe 声明不再参与门禁）
  let ack = false;
  try {
    const allow = JSON.parse(readFileSync(join(context.home, "plugin-scope", "scope-safe-bundles.json"), "utf8"));
    if (!Array.isArray(allow?.bundles) || !allow.bundles.every((x) => typeof x === "string")) { hostScopeWarnAllowlist(context.home); }
    else ack = allow.bundles.includes(bundleKey);
  } catch (e) { if (e && e.code !== "ENOENT") hostScopeWarnAllowlist(context.home); }
  if (!ack) reasons.push("no-user-ack");
  return {
    eligible: reasons.length === 0, reasons, bundleKey, packageName: pkgName,
    dir, patchPaths, entryIds, ownerKeys: [...new Set(ownerKeys)], ownersByEntryId,
  };
}
function hostScopeProvisionalPatches(binName, context) {
  let cfg = null;
  try { cfg = JSON.parse(readFileSync(join(context.home, "plugin-scope", "config.json"), "utf8")); }
  catch (e) { return []; }
  if (!hostScopeValidConfig(cfg)) return [];
  let selected;
  try { selected = readProfileManifest(binName, context.dir).dsh?.profile?.bundles ?? []; }
  catch (e) {
    process.stderr.write("dsh-scope-switch: selected-unknown: cannot read profile manifest; no provisional bundles loaded\n");
    return [];
  }
  const ledger = hostScopeBuildLedger(binName, context);
  if (ledger.selectedUnknown) {
    process.stderr.write("dsh-scope-switch: selected-unknown: cannot read selected bundles; no provisional bundles loaded\n");
    return [];
  }
  const out = [];
  for (const name of hostScopeOnTokens(cfg)) {
    if (selected.includes(name)) continue;
    try {
      const cand = hostScopeBundleCandidate(binName, context, name, ledger);
      if (!cand.eligible) continue;
      for (const e of cand.entryIds) ledger.ids.add(e);
      for (const file of cand.patchPaths) out.push(...loadOverlayPatches(binName, file));
    } catch (e) { /* skip bad bundle */ }
  }
  return out;
}
// ===== end dsh-scope-switch provisional helpers =====
