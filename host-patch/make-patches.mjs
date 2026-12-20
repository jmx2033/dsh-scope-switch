// 生成宿主补丁文件（host-patch/patched/...）。只读 host-patch/original，不碰安装目录。
import fs from 'node:fs'
import path from 'node:path'
import { APP_DSH as resolveAppDsh, getRoots } from './paths.mjs'

const { HERE: ROOT } = getRoots()
const readOrig = (rel) => fs.readFileSync(path.join(ROOT, 'original', ...rel.split('/')), 'utf8')
const writePatched = (rel, text) => {
  const p = path.join(ROOT, 'patched', ...rel.split('/'))
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, text)
  console.log('patched', rel, text.length)
}
const must = (s, old1, new1, label) => {
  if (!s.includes(old1)) throw new Error('pattern not found: ' + label)
  return s.replace(old1, new1)
}
const occurrences = (s, sub) => s.split(sub).length - 1
const mustUnique = (s, old1, new1, label) => {
  const n = occurrences(s, old1)
  if (n !== 1) throw new Error('anchor count ' + n + ' (expected 1): ' + label)
  return s.replace(old1, new1)
}

// ---------- Patch 1: dsh-scope 支持 view 数组（多 key 合并；单 key 不变） ----------
{
  let s = readOrig('dsh-scope/lib/index.js')
  s = must(s,
    `function scopeChainOf(key) {\n\tconst chain = [];\n\tfor (let cursor = key; cursor !== void 0; cursor = scopeParents.get(cursor)) chain.push(cursor);\n\treturn chain;\n}`,
    `function scopeChainOf(key) {\n\tif (Array.isArray(key)) {\n\t\tconst seen = /* @__PURE__ */ new Set();\n\t\tconst merged = [];\n\t\tfor (const one of key) for (const c of scopeChainOf(one)) if (!seen.has(c)) {\n\t\t\tseen.add(c);\n\t\t\tmerged.push(c);\n\t\t}\n\t\treturn merged;\n\t}\n\tconst chain = [];\n\tfor (let cursor = key; cursor !== void 0; cursor = scopeParents.get(cursor)) chain.push(cursor);\n\treturn chain;\n}`, 'scopeChainOf')
  s = must(s,
    `function scopeTarget(base, key) {\n\tconst baseFilter = base[Context.filter];\n\tconst carrier = { [Context.filter](ctx) {\n\t\tif (baseFilter !== void 0 && !baseFilter.call(base, ctx)) return false;\n\t\tconst tag = scopeOf(ctx);\n\t\tif (tag === void 0) return true;\n\t\tfor (let cursor = key; cursor !== void 0; cursor = scopeParents.get(cursor)) if (cursor === tag) return true;\n\t\treturn false;\n\t} };`,
    `function scopeTarget(base, key) {\n\tconst baseFilter = base[Context.filter];\n\tconst keys = Array.isArray(key) ? key : [key];\n\tconst carrier = { [Context.filter](ctx) {\n\t\tif (baseFilter !== void 0 && !baseFilter.call(base, ctx)) return false;\n\t\tconst tag = scopeOf(ctx);\n\t\tif (tag === void 0) return true;\n\t\tfor (const one of keys) for (let cursor = one; cursor !== void 0; cursor = scopeParents.get(cursor)) if (cursor === tag) return true;\n\t\treturn false;\n\t} };`, 'scopeTarget')
  writePatched('dsh-scope/lib/index.js', s)
}


// ---------- Patch 2: dsh-agent-preset-registry（有效变体 / applied / epoch / 租约；按 45c87ff3 复审修订） ----------
{
  let s = readOrig('dsh-agent-preset-registry/lib/index.js')
  s = must(s, `import { Context, Service } from "@deepseek-ai/cordis";`, `import { Context, Service } from "@deepseek-ai/cordis";\nimport { createHash } from "node:crypto";`, 'crypto import')
  s = must(s,
    `\t\tgenerations = /* @__PURE__ */ new Map();\n\t\tbindings = /* @__PURE__ */ new WeakMap();`,
    `\t\tgenerations = /* @__PURE__ */ new Map();\n\t\tvariants = /* @__PURE__ */ new Map();\n\t\tbuilding = /* @__PURE__ */ new Map();\n\t\tapplied = /* @__PURE__ */ new Map();\n\t\tagentBindings = /* @__PURE__ */ new Map();\n\t\tbindings = /* @__PURE__ */ new WeakMap();`, 'class fields')
  s = must(s, `\t\tgenerationFor(ctx) {\n\t\t\tconst key = scopeOf(ctx);\n\t\t\tconst parent = key === void 0 ? void 0 : scopeParentOf(key);\n\t\t\treturn parent === void 0 ? void 0 : this.generations.get(parent);\n\t\t}`,
    `\t\tgenerationFor(ctx) {\n\t\t\tconst key = scopeOf(ctx);\n\t\t\tif (key === void 0) return void 0;\n\t\t\tconst applied = this.applied.get(ctx);\n\t\t\tif (applied !== void 0) {\n\t\t\t\tconst gen = this.generations.get(applied.generationKey);\n\t\t\t\tif (gen !== void 0 && !gen.retired) return gen;\n\t\t\t}\n\t\t\tlet cursor = key;\n\t\t\tfor (;;) {\n\t\t\t\tconst parent = scopeParentOf(cursor);\n\t\t\t\tif (parent === void 0) return void 0;\n\t\t\t\tconst gen = this.generations.get(parent);\n\t\t\t\tif (gen !== void 0) return gen;\n\t\t\t\tcursor = parent;\n\t\t\t}\n\t\t}`, 'generationFor')
  s = must(s, `\t\tcomposedPreset(ctx) {\n\t\t\treturn this.generationFor(ctx)?.mount.presetId;\n\t\t}`, `\t\tcomposedPreset(ctx) {\n\t\t\tconst applied = this.applied.get(ctx);\n\t\t\tif (applied !== void 0) return applied.requestedBaseId;\n\t\t\treturn this.generationFor(ctx)?.mount.presetId;\n\t\t}`, 'composedPreset')
  s = must(s, `\t\tasync collect(generation) {\n\t\t\tif (!generation.retired || generation.users !== 0) return;\n\t\t\tthis.generations.delete(generation.key);\n\t\t\tawait generation.scope.dispose();\n\t\t}`,
    `\t\tasync collect(generation) {\n\t\t\tif (!generation.retired || generation.users !== 0) return;\n\t\t\tif (generation.collected === true) return;\n\t\t\tgeneration.collected = true;\n\t\t\tthis.generations.delete(generation.key);\n\t\t\tif (generation.variantKey !== void 0 && this.variants.get(generation.variantKey) === generation) this.variants.delete(generation.variantKey);\n\t\t\ttry {\n\t\t\t\tawait generation.scope.dispose();\n\t\t\t} catch (error) {\n\t\t\t\tthis.owner.logger?.warn?.("agent-preset.collect dispose failed: " + String(error));\n\t\t\t}\n\t\t}`, 'collect')
  // unregister：base 注销时连 variant 一起退休
  s = must(s, `\t\t\t\tthis.definitions.delete(definition.id);\n\t\t\t\tawait record.ready;\n\t\t\t\tif (record.generation !== void 0) {\n\t\t\t\t\trecord.generation.retired = true;\n\t\t\t\t\tawait this.collect(record.generation);\n\t\t\t\t}`,
    `\t\t\t\tthis.definitions.delete(definition.id);\n\t\t\t\tawait record.ready;\n\t\t\t\tfor (const gen of [...this.generations.values()]) {\n\t\t\t\t\tif (gen.variantOf === definition.id) {\n\t\t\t\t\t\tgen.retired = true;\n\t\t\t\t\t\tawait this.collect(gen);\n\t\t\t\t\t}\n\t\t\t\t}\n\t\t\t\tif (record.generation !== void 0) {\n\t\t\t\t\trecord.generation.retired = true;\n\t\t\t\t\tawait this.collect(record.generation);\n\t\t\t\t}`, 'unregister')
  // mount：默认 id + 新事务
  s = must(s, `\t\tasync mount(ctx, id) {\n\t\t\tconst generation = await this.retain(id);\n\t\t\ttry {\n\t\t\t\tawait this.bind(ctx, generation);\n\t\t\t\treturn { id: generation.mount.presetId };\n\t\t\t} finally {\n\t\t\t\tgeneration.users--;\n\t\t\t\tawait this.collect(generation);\n\t\t\t}\n\t\t}`,
    `\t\tasync mount(ctx, id, sessionCtx) {\n\t\t\tconst wanted = id ?? this.defaultId;\n\t\t\tconst base = await this.retain(wanted);\n\t\t\ttry {\n\t\t\t\tconst definition = this.definitions.get(wanted);\n\t\t\t\tconst eff = definition === void 0 ? { off: [], signature: "", configVersion: 0 } : this.resolveEffective(definition, sessionCtx);\n\t\t\t\tconst target = eff.off.length === 0 ? base : await this.ensureVariant(definition, eff.off, eff.signature);\n\t\t\t\tthis.commitApplied(ctx, target, {\n\t\t\t\t\trequestedBaseId: base.mount.presetId,\n\t\t\t\t\tbaseId: base.mount.presetId,\n\t\t\t\t\tsignature: eff.signature,\n\t\t\t\t\tconfigVersion: eff.configVersion\n\t\t\t\t}, sessionCtx, true);\n\t\t\t\treturn { id: base.mount.presetId };\n\t\t\t} finally {\n\t\t\t\tbase.users--;\n\t\t\t\tawait this.collect(base);\n\t\t\t}\n\t\t}`, 'mount')
  const anchor = `\t\t/** Read current registrations for cold transcript presentation.`
  s = must(s, anchor, `\t\tresolveEffective(definition, sessionCtx) {\n\t\t\tconst empty = { off: [], signature: "", configVersion: 0 };\n\t\t\tif (sessionCtx === void 0) return empty;\n\t\t\tconst svc = typeof this.owner.get === "function" ? this.owner.get("scopeSwitch") : void 0;\n\t\t\tif (svc === void 0 || typeof svc.resolve !== "function") return empty;\n\t\t\tconst found = [];\n\t\t\ttry {\n\t\t\t\tflattenRows(definition.config.plugins, false, () => "conditional", found);\n\t\t\t} catch {\n\t\t\t\treturn empty;\n\t\t\t}\n\t\t\tconst baseDisabled = found.filter((r) => r.enabled === false && r.entryId !== null).map((r) => r.entryId);\n\t\t\tconst baseDumpHash = sha256hex(canonicalJson({ id: definition.config.id, plugins: definition.config.plugins }));\n\t\t\ttry {\n\t\t\t\tconst r = svc.resolve({ baseId: definition.config.id, baseDumpHash, baseDisabled, sessionId: sessionCtx.sessionId, cwd: sessionCtx.cwd, workspaceId: sessionCtx.workspaceId });\n\t\t\t\treturn {\n\t\t\t\t\toff: Array.isArray(r.off) ? r.off.filter((x) => typeof x === "string") : [],\n\t\t\t\t\tsignature: typeof r.signature === "string" ? r.signature : "",\n\t\t\t\t\tconfigVersion: Number.isInteger(r.configVersion) ? r.configVersion : 0\n\t\t\t\t};\n\t\t\t} catch (error) {\n\t\t\t\tthis.owner.logger?.warn?.("scope-switch resolve failed: " + String(error));\n\t\t\t\treturn empty;\n\t\t\t}\n\t\t}\n\t\tensureVariant(definition, off, signature) {\n\t\t\tconst baseDumpHash = sha256hex(canonicalJson({ id: definition.config.id, plugins: definition.config.plugins }));\n\t\t\tconst variantKey = sha256hex(definition.config.id + "\\u0000" + baseDumpHash + "\\u0000" + canonicalJson([...off].sort()));\n\t\t\tconst existing = this.variants.get(variantKey);\n\t\t\tif (existing !== void 0 && this.generations.has(existing.key) && !existing.retired) return Promise.resolve(existing);\n\t\t\tconst inflight = this.building.get(variantKey);\n\t\t\tif (inflight !== void 0) return inflight;\n\t\t\tlet p;\n\t\t\tp = (async () => {\n\t\t\t\ttry {\n\t\t\t\t\treturn await this.buildVariant(definition, off, variantKey, signature);\n\t\t\t\t} finally {\n\t\t\t\t\tif (this.building.get(variantKey) === p) this.building.delete(variantKey);\n\t\t\t\t}\n\t\t\t})();\n\t\t\tthis.building.set(variantKey, p);\n\t\t\treturn p;\n\t\t}\n\t\tasync buildVariant(definition, off, variantKey, signature) {\n\t\t\tconst key = {};\n\t\t\tconst scope = createScope(this.owner, key);\n\t\t\ttry {\n\t\t\t\tconst problem = entryListProblem(definition.config.plugins);\n\t\t\t\tif (problem !== void 0) throw new Error(problem);\n\t\t\t\tconst context = scope.ctx.extend({ baseUrl: definition.context.baseUrl });\n\t\t\t\tconst mount = await mountPreset(context, definition.config.id, filterPlugins(definition.config.plugins, new Set(off)));\n\t\t\t\tconst generation = { scope, key, mount, users: 0, retired: false, variantKey, variantOf: definition.config.id, signature };\n\t\t\t\tcontext.effect(() => {\n\t\t\t\t\tthis.generations.set(key, generation);\n\t\t\t\t\treturn () => {\n\t\t\t\t\t\tthis.generations.delete(key);\n\t\t\t\t\t};\n\t\t\t\t}, "agent-preset.variant");\n\t\t\t\tthis.variants.set(variantKey, generation);\n\t\t\t\treturn generation;\n\t\t\t} catch (error) {\n\t\t\t\ttry { await scope.dispose(); } catch {}\n\t\t\t\tthrow error;\n\t\t\t}\n\t\t}\n\t\tcommitApplied(ctx, target, meta, sessionCtx, emit) {\n\t\t\tconst prev = this.applied.get(ctx);\n\t\t\tconst prevGen = prev !== void 0 ? this.generations.get(prev.generationKey) : void 0;\n\t\t\tconst epochKey = {};\n\t\t\tconst epochScope = createScope(this.owner, epochKey);\n\t\t\ttry {\n\t\t\t\tbindScopeParent(epochKey, target.key);\n\t\t\t\tconst applied = { requestedBaseId: meta.requestedBaseId, baseId: meta.baseId, signature: meta.signature, configVersion: meta.configVersion, generationKey: target.key, epochKey, epochScopeKey: epochKey, viewScopeKey: null, epochScopeRef: epochScope, sessionCtx: sessionCtx ?? null };\n\t\t\t\ttarget.users++;\n\t\t\t\ttry {\n\t\t\t\t\tthis.applied.set(ctx, applied);\n\t\t\t\t\tctx.effect(() => () => {\n\t\t\t\t\t\tif (this.applied.get(ctx) === applied) {\n\t\t\t\t\t\t\tthis.applied.delete(ctx);\n\t\t\t\t\t\t\tthis.agentBindings.delete(ctx);\n\t\t\t\t\t\t\tif (target.users > 0) target.users--;\n\t\t\t\t\t\t\tvoid this.collect(target);\n\t\t\t\t\t\t\tvoid epochScope.dispose().catch(() => {});\n\t\t\t\t\t\t}\n\t\t\t\t\t}, "agent-preset.applied");\n\t\t\t\t} catch (error) {\n\t\t\t\t\tif (prev === void 0) this.applied.delete(ctx);\n\t\t\t\t\telse this.applied.set(ctx, prev);\n\t\t\t\t\tif (target.users > 0) target.users--;\n\t\t\t\t\tthrow error;\n\t\t\t\t}\n\t\t\t\tconst agentKey = scopeOf(ctx);\n\t\t\t\tif (agentKey !== void 0) {\n\t\t\t\t\tconst existing = this.agentBindings.get(ctx);\n\t\t\t\t\tif (existing !== void 0) existing.rebind(target.key);\n\t\t\t\t\telse this.agentBindings.set(ctx, bindScopeParent(agentKey, target.key));\n\t\t\t\t}\n\t\t\t\tif (prevGen !== void 0) {\n\t\t\t\t\tif (prevGen.users > 0) prevGen.users--;\n\t\t\t\t\tif (prevGen.variantOf !== void 0) prevGen.retired = true;\n\t\t\t\t\tvoid this.collect(prevGen);\n\t\t\t\t}\n\t\t\t\tif (prev !== void 0 && prev.epochScopeRef !== void 0) void prev.epochScopeRef.dispose().catch(() => {});\n\t\t\t\tif (emit !== false) this.emitApplied({ sessionId: sessionCtx?.sessionId, ok: true, appliedVersion: applied.configVersion, appliedSignature: applied.signature, requestedConfigVersion: meta.configVersion, requestedSignature: meta.signature });\n\t\t\t} catch (error) {\n\t\t\t\tvoid epochScope.dispose().catch(() => {});\n\t\t\t\tthrow error;\n\t\t\t}\n\t\t}\n\t\tscheduleRefresh() {\n\t\t\tthis.refreshPending = true;\n\t\t\tif (this.refreshing === void 0) {\n\t\t\t\tthis.refreshing = (async () => {\n\t\t\t\t\ttry {\n\t\t\t\t\t\twhile (this.refreshPending) {\n\t\t\t\t\t\t\tthis.refreshPending = false;\n\t\t\t\t\t\t\tawait this.refreshApplied();\n\t\t\t\t\t\t}\n\t\t\t\t\t} finally {\n\t\t\t\t\t\tthis.refreshing = void 0;\n\t\t\t\t\t}\n\t\t\t\t})();\n\t\t\t}\n\t\t\treturn this.refreshing;\n\t\t}\n\t\tasync refreshApplied() {\n\t\t\tconst ctxs = [...this.applied.keys()];\n\t\t\tfor (const ctx of ctxs) {\n\t\t\t\tconst rec = this.applied.get(ctx);\n\t\t\t\tif (rec === void 0) continue;\n\t\t\t\tconst sid = rec.sessionCtx?.sessionId;\n\t\t\t\tconst run = (sid !== void 0 ? this.switches.get(sid) ?? Promise.resolve() : Promise.resolve()).then(async () => {\n\t\t\t\t\tconst cur = this.applied.get(ctx);\n\t\t\t\t\tif (cur === void 0) return;\n\t\t\t\t\tawait this.recompose(ctx, cur.requestedBaseId, cur.sessionCtx ?? void 0);\n\t\t\t\t});\n\t\t\t\tif (sid !== void 0) this.switches.set(sid, run.catch(() => void 0));\n\t\t\t\ttry {\n\t\t\t\t\tawait run;\n\t\t\t\t} catch (error) {\n\t\t\t\t\tconst old = this.applied.get(ctx);\n\t\t\t\t\tthis.emitApplied({ sessionId: sid, ok: false, appliedVersion: old !== void 0 ? old.configVersion : 0, appliedSignature: old !== void 0 ? old.signature : "", requestedConfigVersion: 0, requestedSignature: "", reason: String(error && error.message || error) });\n\t\t\t\t}\n\t\t\t}\n\t\t}\n\t\temitApplied(payload) {\n\t\t\ttry {\n\t\t\t\tthis.owner.emit?.("agent-preset/effective-applied", payload);\n\t\t\t} catch (error) {\n\t\t\t\tthis.owner.logger?.warn?.("agent-preset effective-applied observer: " + String(error));\n\t\t\t}\n\t\t}\n\t\trecordSelection(session, baseId) {\n\t\t\tif (this.agentPresetProjectionHandle?.stateOf(session) === baseId) return false;\n\t\t\tsession.append("agent-preset/selected", { agentPreset: baseId });\n\t\t\treturn true;\n\t\t}\n\t\t/** Read current registrations for cold transcript presentation.`, 'methods anchor')
  s = must(s, `\t\tasync [Service.init]() {\n\t\t\tconst ctx = this.owner;\n\t\t\tthis.agentPresetProjectionHandle = await ctx.sessionProjections.register(agentPresetProjectionDefinition);`, `\t\tasync [Service.init]() {\n\t\t\tconst ctx = this.owner;\n\t\t\tctx.on("agent-preset/effective-saved", () => { void this.scheduleRefresh(); });\n\t\t\tthis.agentPresetProjectionHandle = await ctx.sessionProjections.register(agentPresetProjectionDefinition);`, 'init-subscribe')
  s = must(s, `\t\tasync recompose(ctx, id) {\n\t\t\tconst preset = await this.mount(ctx, id);`, `\t\tasync recompose(ctx, id, sessionCtx) {\n\t\t\tconst preset = await this.mount(ctx, id, sessionCtx);`, 'recompose')
  s = must(s, `\t\tasync select(agent, agentPreset) {\n\t\t\tconst turn = (this.switches.get(agent.id) ?? Promise.resolve()).then(async () => {`, `\t\tasync select(agent, agentPreset, sessionCtx) {\n\t\t\tconst turn = (this.switches.get(agent.id) ?? Promise.resolve()).then(async () => {`, 'select signature')
  s = must(s, `\t\t\t\tconst current = this.definitions.get(agentPreset)?.generation;\n\t\t\t\tif (current !== void 0 && this.generationFor(agent.ctx) === current && this.agentPresetProjectionHandle.stateOf(agent.session) === agentPreset) return agentPreset;\n\t\t\t\tconst preset = await this.recompose(agent.ctx, agentPreset);\n\t\t\t\tagent.session.append("agent-preset/selected", { agentPreset: preset.id });\n\t\t\t\treturn preset.id;`,
    `\t\t\t\tconst definition = this.definitions.get(agentPreset);\n\t\t\t\tconst session = sessionCtx ?? { sessionId: agent.id };\n\t\t\t\tconst applied = this.applied.get(agent.ctx);\n\t\t\t\tif (definition !== void 0 && applied !== void 0 && applied.requestedBaseId === agentPreset) {\n\t\t\t\t\tconst want = this.resolveEffective(definition, session);\n\t\t\t\t\tif (want.signature === applied.signature && this.agentPresetProjectionHandle.stateOf(agent.session) === agentPreset) return agentPreset;\n\t\t\t\t}\n\t\t\t\tlet preset;\n\t\t\t\ttry {\n\t\t\t\t\tpreset = await this.recompose(agent.ctx, agentPreset, session);\n\t\t\t\t} catch (error) {\n\t\t\t\t\tconst old = this.applied.get(agent.ctx);\n\t\t\t\t\tthis.emitApplied({ sessionId: agent.id, ok: false, appliedVersion: old !== void 0 ? old.configVersion : 0, appliedSignature: old !== void 0 ? old.signature : "", requestedConfigVersion: 0, requestedSignature: "", reason: String(error && error.message || error) });\n\t\t\t\t\tthrow error;\n\t\t\t\t}\n\t\t\t\tthis.recordSelection(agent.session, preset.id);\n\t\t\t\treturn preset.id;`, 'select body')
  s = must(s, `\t\tcomposeFrom(ctx, parent) {\n\t\t\tconst generation = this.generationFor(parent);\n\t\t\tif (generation === void 0) {\n\t\t\t\tif (parent.get("agentPresets")?.composedPreset(parent) !== void 0) throw new Error("Parent preset revision is unavailable");\n\t\t\t\treturn;\n\t\t\t}\n\t\t\tconst key = scopeOf(ctx);\n\t\t\tif (key === void 0) throw new Error("Child preset binding requires a scope");\n\t\t\tif (this.bindings.has(key)) throw new Error("Child already joined a preset");\n\t\t\tthis.join(ctx, key, generation);\n\t\t\treturn generation.mount.presetId;\n\t\t}`,
    `\t\tcomposeFrom(ctx, parent) {\n\t\t\tconst parentApplied = this.applied.get(parent);\n\t\t\tconst generation = parentApplied !== void 0 ? this.generations.get(parentApplied.generationKey) : this.generationFor(parent);\n\t\t\tif (generation === void 0) {\n\t\t\t\tif (parent.get("agentPresets")?.composedPreset(parent) !== void 0) throw new Error("Parent preset revision is unavailable");\n\t\t\t\treturn;\n\t\t\t}\n\t\t\tif (this.applied.has(ctx)) return generation.mount.presetId;\n\t\t\tconst childKey = scopeOf(ctx);\n\t\t\tconst inherited = parentApplied !== void 0 && parentApplied.sessionCtx !== null && parentApplied.sessionCtx !== void 0 ? { ...parentApplied.sessionCtx, ...childKey !== void 0 && typeof childKey.id === "string" ? { sessionId: childKey.id } : {} } : void 0;\n\t\t\tthis.commitApplied(ctx, generation, {\n\t\t\t\trequestedBaseId: parentApplied !== void 0 ? parentApplied.requestedBaseId : generation.mount.presetId,\n\t\t\t\tbaseId: parentApplied !== void 0 ? parentApplied.baseId : generation.mount.presetId,\n\t\t\t\tsignature: parentApplied !== void 0 ? parentApplied.signature : "",\n\t\t\t\tconfigVersion: parentApplied !== void 0 ? parentApplied.configVersion : 0\n\t\t\t}, inherited, false);\n\t\t\treturn generation.mount.presetId;\n\t\t}`, 'composeFrom')
  s = must(s, `\t\tinspectCompositions(ctx) {\n\t\t\tconst joined = ctx === void 0 ? void 0 : this.generationFor(ctx);\n\t\t\treturn (ctx === void 0 ? [...this.generations.values()] : joined === void 0 ? [] : [joined]).map(({ mount }) => ({\n\t\t\t\tid: mount.presetId,\n\t\t\t\tmodules: activeCompositionModules(mount.tree),\n\t\t\t\tleakedServices: leakedServices(this.owner, mount.fiber)\n\t\t\t}));\n\t\t}`,
    `\t\tinspectCompositions(ctx) {\n\t\t\tconst joined = ctx === void 0 ? void 0 : this.generationFor(ctx);\n\t\t\tconst list = ctx === void 0 ? [...this.generations.values()] : joined === void 0 ? [] : [joined];\n\t\t\tconst seen = /* @__PURE__ */ new Map();\n\t\t\tfor (const gen of list) {\n\t\t\t\tconst id = gen.mount.presetId;\n\t\t\t\tconst prev = seen.get(id);\n\t\t\t\tif (prev === void 0) seen.set(id, { id, modules: activeCompositionModules(gen.mount.tree), leakedServices: leakedServices(this.owner, gen.mount.fiber), ...gen.variantOf !== void 0 ? { variants: [gen.signature] } : {} });\n\t\t\t\telse if (gen.variantOf !== void 0) (prev.variants ??= []).push(gen.signature);\n\t\t\t}\n\t\t\treturn [...seen.values()];\n\t\t}`, 'inspectCompositions')
  s = must(s, `\t\t\t};\n\t\t}\n\t\t/** Read plugin rows without creating an Agent.`, `\t\t\t};\n\t\t}\n\t\tasync acquireEffectiveScope(args) {\n\t\t\tconst requestedBaseId = args?.requestedBaseId ?? this.defaultId;\n\t\t\tconst definition = this.definitions.get(requestedBaseId);\n\t\t\tif (definition === void 0) throw new RemoteError("agent-preset/not-found", \`Unknown agent preset: \${requestedBaseId}\`, { agentPreset: requestedBaseId });\n\t\t\tconst broken = await this.diagnostic(definition);\n\t\t\tif (this.definitions.get(requestedBaseId) !== definition || definition.generation === void 0 || definition.generation.retired) throw new RemoteError("agent-preset/invalid", "Agent preset changed while acquiring", { agentPreset: requestedBaseId });\n\t\t\tconst base = definition.generation;\n\t\t\tif (broken !== void 0) throw new RemoteError("agent-preset/invalid", broken, { agentPreset: requestedBaseId, reason: broken });\n\t\t\tconst eff = this.resolveEffective(definition, args);\n\t\t\tconst target = eff.off.length === 0 ? base : await this.ensureVariant(definition, eff.off, eff.signature);\n\t\t\ttarget.users++;\n\t\t\tconst viewKey = {};\n\t\t\tlet viewScope;\n\t\t\ttry {\n\t\t\t\tviewScope = createScope(this.owner, viewKey);\n\t\t\t\tbindScopeParent(viewKey, target.key);\n\t\t\t} catch (error) {\n\t\t\t\tif (target.users > 0) target.users--;\n\t\t\t\tawait this.collect(target);\n\t\t\t\tthrow error;\n\t\t\t}\n\t\t\tlet disposed = false;\n\t\t\treturn {\n\t\t\t\tconfigVersion: eff.configVersion,\n\t\t\t\tsignature: eff.signature,\n\t\t\t\tbaseId: requestedBaseId,\n\t\t\t\tgenerationKey: target.key,\n\t\t\t\tviewScopeKey: viewKey,\n\t\t\t\t[Symbol.asyncDispose]: async () => {\n\t\t\t\t\tif (disposed) return;\n\t\t\t\t\tdisposed = true;\n\t\t\t\t\ttry { await viewScope.dispose(); } catch {}\n\t\t\t\t\tif (target.users > 0) target.users--;\n\t\t\t\t\tawait this.collect(target);\n\t\t\t\t}\n\t\t\t};\n\t\t}\n\t\t/** Read plugin rows without creating an Agent.`, 'acquireScope anchor')
  s = must(s, `export { AgentPresetRegistry, AgentPresetRegistry as default, agentPresetProjectionDefinition, auditRows, entryListProblem, leakedServices };`,
    `function canonicalJson(value) {\n\tif (value === null || typeof value !== "object") return JSON.stringify(value);\n\tif (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";\n\tconst keys = Object.keys(value).sort();\n\treturn "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";\n}\nfunction sha256hex(text) {\n\treturn createHash("sha256").update(text).digest("hex");\n}\nfunction filterPlugins(rows, off) {\n\tif (!Array.isArray(rows)) return rows;\n\tconst out = [];\n\tfor (const row of rows) {\n\t\tif (row === null || typeof row !== "object") {\n\t\t\tout.push(row);\n\t\t\tcontinue;\n\t\t}\n\t\tif (row.group === true) {\n\t\t\tif (typeof row.id === "string" && off.has(row.id)) continue;\n\t\t\tout.push({ ...row, config: filterPlugins(row.config, off) });\n\t\t\tcontinue;\n\t\t}\n\t\tif (typeof row.id === "string" && off.has(row.id)) continue;\n\t\tout.push(row);\n\t}\n\treturn out;\n}\nexport { AgentPresetRegistry, AgentPresetRegistry as default, agentPresetProjectionDefinition, auditRows, canonicalJson, entryListProblem, filterPlugins, leakedServices };`, 'export')
  writePatched('dsh-agent-preset-registry/lib/index.js', s)
}

// ---------- Patch 3: dsh-api-session-controller（mount 传 session 上下文 / recordSelection / select 上下文 / 冷读 acquireEffectiveScope） ----------
{
  let s = readOrig('dsh-api-session-controller/lib/index.js')
  // composeAgent：加 ctxInfo 参数 + setup 传上下文给 mount + sessionContextFor 辅助
  s = must(s,
    `\tasync composeAgent(presetId) {\n\t\tconst presets = this.ctx.get("agentPresets");\n\t\tif (presets === void 0) return { setup: (agentCtx) => {\n\t\t\tinstallModelSelection(agentCtx);\n\t\t} };\n\t\tconst resolvedId = (await presets.resolve(presetId)).id;\n\t\treturn {\n\t\t\tagentPreset: resolvedId,\n\t\t\tsetup: async (agentCtx) => {\n\t\t\t\tinstallModelSelection(agentCtx);\n\t\t\t\tawait presets.mount(agentCtx, resolvedId);\n\t\t\t}\n\t\t};\n\t}`,
    `\tasync composeAgent(presetId, ctxInfo) {\n\t\tconst presets = this.ctx.get("agentPresets");\n\t\tif (presets === void 0) return { setup: (agentCtx) => {\n\t\t\tinstallModelSelection(agentCtx);\n\t\t} };\n\t\tconst resolvedId = (await presets.resolve(presetId)).id;\n\t\treturn {\n\t\t\tagentPreset: resolvedId,\n\t\t\tsetup: async (agentCtx, agent) => {\n\t\t\t\tinstallModelSelection(agentCtx);\n\t\t\t\tawait presets.mount(agentCtx, resolvedId, this.sessionContextFor(agent, ctxInfo));\n\t\t\t}\n\t\t};\n\t}\n\tsessionContextFor(agent, ctxInfo) {\n\t\tconst sessionId = ctxInfo?.sessionId ?? agent?.id ?? agent?.session?.id;\n\t\tconst cwd = ctxInfo?.cwd ?? agent?.session?.header?.cwd;\n\t\treturn {\n\t\t\t...sessionId === void 0 ? {} : { sessionId },\n\t\t\t...cwd === void 0 ? {} : { cwd },\n\t\t\t...ctxInfo?.workspaceId === void 0 ? {} : { workspaceId: ctxInfo.workspaceId }\n\t\t};\n\t}`, 'composeAgent')
  // 调用点：传 cwd / sessionId
  s = must(s, `await this.composeAgent(request.agentPreset)));`, `await this.composeAgent(request.agentPreset, { cwd: request.cwd })));`, 'createSession call')
  s = must(s, `const composition = await this.composeAgent(this.presetForObservation(observation));`, `const composition = await this.composeAgent(this.presetForObservation(observation), { sessionId, cwd: observation.header.cwd });`, 'resumeObserved call')
  s = s.split(`const composition = await this.composeAgent(request.agentPreset);`).join(`const composition = await this.composeAgent(request.agentPreset, { sessionId, cwd: request.cwd });`)
  // select 传上下文
  s = must(s, `await presets.select(live, target);`, `await presets.select(live, target, this.sessionContextFor(live));`, 'select call')
  // reuseSetup：改为同一 recordSelection helper
  s = must(s, `\t\t\tif (target !== void 0 && this.presetForSession(agent.session) !== target) agent.session.append("agent-preset/selected", { agentPreset: target });`,
    `\t\t\tconst presets = this.ctx.get("agentPresets");\n\t\t\tif (target !== void 0 && presets !== void 0 && typeof presets.recordSelection === "function") presets.recordSelection(agent.session, target);`, 'reuseSetup')
  // scopeFor：冷读改 acquireEffectiveScope
  s = must(s, `\t\tasync scopeFor(agentPreset) {\n\t\t\tconst presets = this.ctx.get("agentPresets");\n\t\t\tif (presets === void 0) return void 0;\n\t\t\ttry {\n\t\t\t\treturn await presets.acquireScope(agentPreset);\n\t\t\t} catch {\n\t\t\t\treturn;\n\t\t\t}\n\t\t}`,
    `\t\tasync scopeFor(agentPreset, ctxInfo) {\n\t\t\tconst presets = this.ctx.get("agentPresets");\n\t\t\tif (presets === void 0) return void 0;\n\t\t\ttry {\n\t\t\t\tif (typeof presets.acquireEffectiveScope === "function") {\n\t\t\t\t\tconst lease = await presets.acquireEffectiveScope({ requestedBaseId: agentPreset, ...ctxInfo });\n\t\t\t\t\treturn { ...lease, key: lease.viewScopeKey };\n\t\t\t\t}\n\t\t\t\treturn await presets.acquireScope(agentPreset);\n\t\t\t} catch {\n\t\t\t\treturn;\n\t\t\t}\n\t\t}`, 'scopeFor')
  s = must(s, `live === void 0 ? await this.scopeFor(agentPreset) : void 0`, `live === void 0 ? await this.scopeFor(agentPreset, { sessionId, cwd }) : void 0`, 'scopeFor call')
  s = must(s, `return this.createAgent(sessionId, request.cwd, await this.composeAgent(request.agentPreset));`, `return this.createAgent(sessionId, request.cwd, await this.composeAgent(request.agentPreset, { sessionId, cwd: request.cwd }));`, 'claim createAgent call')
  s = must(s, `const composition = await this.agents.composeAgent(this.agents.presetForObservation(source));`, `const composition = await this.agents.composeAgent(this.agents.presetForObservation(source), { sessionId: childId, cwd: source.header.cwd, ...workspace?.id === void 0 ? {} : { workspaceId: workspace.id } });`, 'fork composeAgent call')
  writePatched('dsh-api-session-controller/lib/index.js', s)
}



// ---------- Patch 4: dsh-subagent（子 mount 传子上下文；composeFrom 路径保持） ----------
{
  let s = readOrig('dsh-subagent/lib/index.js')
  s = must(s, `function applyChildComposition(childCtx, parent, composition) {`, `function applyChildComposition(childCtx, parent, composition, ctxInfo) {`, 'applyChildComposition sig')
  s = must(s, `\t\treturn presets.mount(childCtx, composition.agentPreset).then(() => {`, `\t\treturn presets.mount(childCtx, composition.agentPreset, ctxInfo).then(() => {`, 'child mount ctx')
  s = s.split(`await applyChildComposition(childCtx, create?.parent, inputs.composition);`).join(`await applyChildComposition(childCtx, create?.parent, inputs.composition, { sessionId: childId, ...create?.cwd === void 0 ? {} : { cwd: create.cwd } });`)
  s = must(s, `\t\t\t\t\tif (inputs.composition.agentPreset !== void 0) child.session.append(\"agent-preset/selected\", { agentPreset: inputs.composition.agentPreset });`, `\t\t\t\t\tif (inputs.composition.agentPreset !== void 0) childCtx.get(\"agentPresets\")?.recordSelection(child.session, inputs.composition.agentPreset);`, 'subagent recordSelection')
  writePatched('dsh-subagent/lib/index.js', s)
}



// ---------- Patch 5: dsh-tools（view 数组时 own 取首 key；chainLayers 传整个 view） ----------
{
  let s = readOrig('dsh-tools/lib/index.js')
  s = must(s, `\t\tconst layers = this.layers.chainLayers(scope);\n\t\tconst own = this.layers.peek(scope);`, `\t\tconst layers = this.layers.chainLayers(scope);\n\t\tconst own = this.layers.peek(Array.isArray(scope) ? scope[0] : scope);`, 'tools view own')
  writePatched('dsh-tools/lib/index.js', s)
}

// ---------- Patch 6: dsh-commands（owner 记录 + 按 session host-off 过滤，merge 前） ----------
{
  let s = readOrig('dsh-commands/lib/index.js')
  s = must(s, `import { randomUUID } from "@deepseek-ai/dsh-util-crypto";`, `import { randomUUID } from "@deepseek-ai/dsh-util-crypto";\nimport { isBuiltin } from "node:module";`, 'commands isBuiltin import')
  s = must(s, `\t\tregister(definition) {\n\t\t\tconst registered = normalizeDefinition(definition);\n\t\t\treturn this.layers.effect(this.ctx, (layer) => layer.commands.insert(registered.definition.name, registered), { label: "commands.register()" });\n\t\t}`,
    `\t\tregister(definition) {\n\t\t\tconst registered = normalizeDefinition(definition);\n\t\t\tconst hostOwner = hostOwnerOfCtx(this.ctx);\n\t\t\tconst entry = hostOwner === void 0 ? registered : { ...registered, hostOwner };\n\t\t\treturn this.layers.effect(this.ctx, (layer) => layer.commands.insert(registered.definition.name, entry), { label: "commands.register()" });\n\t\t}`, 'commands register')
  s = must(s, `\t\t/** Resolve global definitions followed by exact scoped shadows. */\n\t\tview(agent) {\n\t\t\treturn this.layers.merge(agent, (layer) => layer.commands);\n\t\t}`,
    `\t\t/** Resolve global definitions followed by exact scoped shadows（按 session host-off 先过滤各层再 merge）。 */\n\t\tview(agent) {\n\t\t\tconst off = hostOffOf(this.ctx, agent);\n\t\t\tif (off === void 0 || off.size === 0) return this.layers.merge(agent, (layer) => layer.commands);\n\t\t\tconst kept = (layer) => {\n\t\t\t\tconst map = /* @__PURE__ */ new Map();\n\t\t\t\tfor (const [name, cmd] of layer.commands.entries()) if (cmd == null || cmd.hostOwner === void 0 || !off.has(cmd.hostOwner)) map.set(name, cmd);\n\t\t\t\treturn map;\n\t\t\t};\n\t\t\treturn this.layers.merge(agent, kept);\n\t\t}`, 'commands view')
  s = must(s, `export { CommandDefinitionId, CommandId, CommandRuntime, CommandRuntime as default, name, parseCommand };`,
    `function hostPkgName(spec) {\n\tif (typeof spec !== "string" || spec === "" || spec[0] === "." || spec[0] === "/" || spec[0] === "\\\\" || spec[0] === "#" || spec.includes(":") || isBuiltin(spec)) return void 0;\n\tconst first = spec.indexOf("/");\n\tif (spec[0] !== "@") return first < 0 ? spec : spec.slice(0, first);\n\tif (first < 0) return void 0;\n\tconst second = spec.indexOf("/", first + 1);\n\treturn second < 0 ? spec : spec.slice(0, second);\n}\nfunction hostOwnerOfCtx(ctx) {\n\ttry {\n\t\tconst seen = /* @__PURE__ */ new Set();\n\t\tlet fiber = ctx?.fiber;\n\t\twhile (fiber !== void 0 && !seen.has(fiber)) {\n\t\t\tseen.add(fiber);\n\t\t\tconst entry = fiber.entry;\n\t\t\tif (entry !== void 0) {\n\t\t\t\tconst name = entry.options?.name;\n\t\t\t\tif (typeof name === "string") {\n\t\t\t\t\tconst pkg = hostPkgName(name);\n\t\t\t\t\tif (pkg !== void 0) return pkg;\n\t\t\t\t}\n\t\t\t}\n\t\t\tfiber = fiber.parent?.fiber;\n\t\t}\n\t\treturn void 0;\n\t} catch {\n\t\treturn void 0;\n\t}\n}\nfunction hostOffOf(serviceCtx, scope) {\n\ttry {\n\t\tconst svc = typeof serviceCtx.get === "function" ? serviceCtx.get("scopeSwitch") : void 0;\n\t\tif (svc === void 0 || typeof svc.hostOffForSession !== "function") return void 0;\n\t\tconst sid = scope?.session?.id;\n\t\tif (typeof sid !== "string") return void 0;\n\t\tconst arr = svc.hostOffForSession(sid);\n\t\treturn new Set(Array.isArray(arr) ? arr : []);\n\t} catch {\n\t\treturn void 0;\n\t}\n}\nexport { CommandDefinitionId, CommandId, CommandRuntime, CommandRuntime as default, name, parseCommand };`, 'commands helpers')
  writePatched('dsh-commands/lib/index.js', s)
}

// ---------- Patch 7: dsh-tools（owner 记录 + restrict 语义 + view 按 session off 过滤；含 own 首 key） ----------
{
  let s = readOrig('dsh-tools/lib/index.js')
  s = must(s, `import { Service } from "@deepseek-ai/cordis";`, `import { Service } from "@deepseek-ai/cordis";\nimport { isBuiltin } from "node:module";`, 'tools isBuiltin import')
  s = must(s, `//#region lib/types/schema.js`, `function hostPkgName(spec) {\n\tif (typeof spec !== "string" || spec === "" || spec[0] === "." || spec[0] === "/" || spec[0] === "\\\\" || spec[0] === "#" || spec.includes(":") || isBuiltin(spec)) return void 0;\n\tconst first = spec.indexOf("/");\n\tif (spec[0] !== "@") return first < 0 ? spec : spec.slice(0, first);\n\tif (first < 0) return void 0;\n\tconst second = spec.indexOf("/", first + 1);\n\treturn second < 0 ? spec : spec.slice(0, second);\n}\nfunction hostOwnerOfCtx(ctx) {\n\ttry {\n\t\tconst seen = /* @__PURE__ */ new Set();\n\t\tlet fiber = ctx?.fiber;\n\t\twhile (fiber !== void 0 && !seen.has(fiber)) {\n\t\t\tseen.add(fiber);\n\t\t\tconst entry = fiber.entry;\n\t\t\tif (entry !== void 0) {\n\t\t\t\tconst name = entry.options?.name;\n\t\t\t\tif (typeof name === "string") {\n\t\t\t\t\tconst pkg = hostPkgName(name);\n\t\t\t\t\tif (pkg !== void 0) return pkg;\n\t\t\t\t}\n\t\t\t}\n\t\t\tfiber = fiber.parent?.fiber;\n\t\t}\n\t\treturn void 0;\n\t} catch { return void 0; }\n}\nfunction hostOffOf(serviceCtx, scope) {\n\ttry {\n\t\tconst svc = typeof serviceCtx.get === "function" ? serviceCtx.get("scopeSwitch") : void 0;\n\t\tif (svc === void 0 || typeof svc.hostOffForSession !== "function") return void 0;\n\t\tconst sid = scope?.session?.id;\n\t\tif (typeof sid !== "string") return void 0;\n\t\tconst arr = svc.hostOffForSession(sid);\n\t\treturn new Set(Array.isArray(arr) ? arr : []);\n\t} catch { return void 0; }\n}\n//#region lib/types/schema.js`, 'tools helpers')
  s = must(s, `\tadmits(name) {\n\t\tfor (const filter of this.restrictions.values()) if (filter.allow !== void 0 && !filter.allow.has(name) || filter.deny !== void 0 && filter.deny.has(name)) return false;\n\t\treturn true;\n\t}`,
    `\tadmits(name, off) {\n\t\tfor (const filter of this.restrictions.values()) {\n\t\t\tif (off !== void 0 && filter.hostOwner !== void 0 && off.has(filter.hostOwner)) continue;\n\t\t\tif (filter.allow !== void 0 && !filter.allow.has(name) || filter.deny !== void 0 && filter.deny.has(name)) return false;\n\t\t}\n\t\treturn true;\n\t}`, 'tools admits')
  s = must(s, `\t\treturn this.layers.effect(this.ctx, (layer) => layer.tools.insert(name, {\n\t\t\tdefinition,\n\t\t\twhen: options.when\n\t\t}), { label: "tools.register()" });`,
    `\t\tconst hostOwner = hostOwnerOfCtx(this.ctx);\n\t\treturn this.layers.effect(this.ctx, (layer) => layer.tools.insert(name, {\n\t\t\tdefinition,\n\t\t\twhen: options.when,\n\t\t\t...hostOwner === void 0 ? {} : { hostOwner }\n\t\t}), { label: "tools.register()" });`, 'tools register owner')
  s = must(s, `\t\tconst compiled = {\n\t\t\t...allow !== void 0 ? { allow: new Set(allow) } : {},\n\t\t\t...deny !== void 0 ? { deny: new Set(deny) } : {}\n\t\t};`,
    `\t\tconst hostOwner = hostOwnerOfCtx(this.ctx);\n\t\tconst compiled = {\n\t\t\t...allow !== void 0 ? { allow: new Set(allow) } : {},\n\t\t\t...deny !== void 0 ? { deny: new Set(deny) } : {},\n\t\t\t...hostOwner === void 0 ? {} : { hostOwner }\n\t\t};`, 'tools restrict owner')
  s = must(s, `\t\tconst known = this.view(scope).restrictableNames;`, `\t\tconst known = this.view(scope, false).restrictableNames;`, 'tools restrict unfiltered validate')
  const oldView = `\tview(scope) {\n\t\tconst layers = this.layers.chainLayers(scope);\n\t\tconst own = this.layers.peek(scope);\n\t\tconst inherited = new Map(this.layers.global.tools.entries());\n\t\tfor (const layer of layers) {\n\t\t\tif (layer === own) continue;\n\t\t\tfor (const [name, registration] of layer.tools.entries()) inherited.set(name, registration);\n\t\t}\n\t\tconst visible = /* @__PURE__ */ new Map();\n\t\tconst registrations = /* @__PURE__ */ new Map();\n\t\tconst knownNames = /* @__PURE__ */ new Set();\n\t\tconst restrictableNames = /* @__PURE__ */ new Set();\n\t\tfor (const [name, registration] of inherited) {\n\t\t\tknownNames.add(name);\n\t\t\trestrictableNames.add(name);\n\t\t\tif (layers.every((layer) => layer.admits(name))) {\n\t\t\t\tvisible.set(name, registration.definition);\n\t\t\t\tregistrations.set(name, registration);\n\t\t\t}\n\t\t}\n\t\tif (own !== void 0) for (const [name, registration] of own.tools.entries()) {\n\t\t\tknownNames.add(name);\n\t\t\tvisible.set(name, registration.definition);\n\t\t\tregistrations.set(name, registration);\n\t\t}\n\t\treturn {\n\t\t\tvisible,\n\t\t\tregistrations,\n\t\t\tknownNames,\n\t\t\trestrictableNames\n\t\t};\n\t}`
  const newView = `\tview(scope, hostFilter = true) {\n\t\tconst off = hostFilter === false ? void 0 : hostOffOf(this.ctx, scope);\n\t\tconst masked = (registration) => off !== void 0 && off.size > 0 && registration?.hostOwner !== void 0 && off.has(registration.hostOwner);\n\t\tconst layers = this.layers.chainLayers(scope);\n\t\tconst own = this.layers.peek(Array.isArray(scope) ? scope[0] : scope);\n\t\tconst inherited = new Map(this.layers.global.tools.entries());\n\t\tfor (const layer of layers) {\n\t\t\tif (layer === own) continue;\n\t\t\tfor (const [name, registration] of layer.tools.entries()) inherited.set(name, registration);\n\t\t}\n\t\tconst visible = /* @__PURE__ */ new Map();\n\t\tconst registrations = /* @__PURE__ */ new Map();\n\t\tconst knownNames = /* @__PURE__ */ new Set();\n\t\tconst restrictableNames = /* @__PURE__ */ new Set();\n\t\tfor (const [name, registration] of inherited) {\n\t\t\tknownNames.add(name);\n\t\t\trestrictableNames.add(name);\n\t\t\tif (masked(registration)) continue;\n\t\t\tif (layers.every((layer) => layer.admits(name, off))) {\n\t\t\t\tvisible.set(name, registration.definition);\n\t\t\t\tregistrations.set(name, registration);\n\t\t\t}\n\t\t}\n\t\tif (own !== void 0) for (const [name, registration] of own.tools.entries()) {\n\t\t\tknownNames.add(name);\n\t\t\tif (masked(registration)) continue;\n\t\t\tvisible.set(name, registration.definition);\n\t\t\tregistrations.set(name, registration);\n\t\t}\n\t\treturn {\n\t\t\tvisible,\n\t\t\tregistrations,\n\t\t\tknownNames,\n\t\t\trestrictableNames\n\t\t};\n\t}`
  s = must(s, oldView, newView, 'tools view rewrite')
  writePatched('dsh-tools/lib/index.js', s)
}

// ---------- Patch 8: dsh-system-prompt（owner 记录 + 按 session off 过滤注册表/waterfall/suppressor/refreshContext） ----------
{
  let s = readOrig('dsh-system-prompt/lib/index.js')
  s = must(s, `import { AnonymousEntries, NamedEntries, ScopedLayers, scopeTarget } from "@deepseek-ai/dsh-scope";`,
    `import { AnonymousEntries, NamedEntries, ScopedLayers, scopeTarget } from "@deepseek-ai/dsh-scope";\nimport { isBuiltin } from "node:module";\nfunction hostPkgName(spec) {\n\tif (typeof spec !== "string" || spec === "" || spec[0] === "." || spec[0] === "/" || spec[0] === "\\\\" || spec[0] === "#" || spec.includes(":") || isBuiltin(spec)) return void 0;\n\tconst first = spec.indexOf("/");\n\tif (spec[0] !== "@") return first < 0 ? spec : spec.slice(0, first);\n\tif (first < 0) return void 0;\n\tconst second = spec.indexOf("/", first + 1);\n\treturn second < 0 ? spec : spec.slice(0, second);\n}\nfunction hostOwnerOfCtx(ctx) {\n\ttry {\n\t\tconst seen = /* @__PURE__ */ new Set();\n\t\tlet fiber = ctx?.fiber;\n\t\twhile (fiber !== void 0 && !seen.has(fiber)) {\n\t\t\tseen.add(fiber);\n\t\t\tconst entry = fiber.entry;\n\t\t\tif (entry !== void 0) {\n\t\t\t\tconst name = entry.options?.name;\n\t\t\t\tif (typeof name === "string") {\n\t\t\t\t\tconst pkg = hostPkgName(name);\n\t\t\t\t\tif (pkg !== void 0) return pkg;\n\t\t\t\t}\n\t\t\t}\n\t\t\tfiber = fiber.parent?.fiber;\n\t\t}\n\t\treturn void 0;\n\t} catch { return void 0; }\n}\nfunction hostOffOf(serviceCtx, scope) {\n\ttry {\n\t\tconst svc = typeof serviceCtx.get === "function" ? serviceCtx.get("scopeSwitch") : void 0;\n\t\tif (svc === void 0 || typeof svc.hostOffForSession !== "function") return void 0;\n\t\tconst sid = scope?.session?.id;\n\t\tif (typeof sid !== "string") return void 0;\n\t\tconst arr = svc.hostOffForSession(sid);\n\t\treturn new Set(Array.isArray(arr) ? arr : []);\n\t} catch { return void 0; }\n}`, 'sp helpers')
  s = must(s, `\t\treturn this.layers.effect(this.ctx, (layer) => layer.sections.insert(section.name, section), { label: "systemPrompt.section()" });`,
    `\t\tconst hostOwner = hostOwnerOfCtx(this.ctx);\n\t\tconst entry = hostOwner === void 0 ? section : { ...section, hostOwner };\n\t\treturn this.layers.effect(this.ctx, (layer) => layer.sections.insert(section.name, entry), { label: "systemPrompt.section()" });`, 'sp section owner')
  s = must(s, `\t\treturn this.layers.effect(this.ctx, (layer) => layer.contexts.insert(context.name, context), { label: "systemPrompt.context()" });`,
    `\t\tconst hostOwner = hostOwnerOfCtx(this.ctx);\n\t\tconst entry = hostOwner === void 0 ? context : { ...context, hostOwner };\n\t\treturn this.layers.effect(this.ctx, (layer) => layer.contexts.insert(context.name, entry), { label: "systemPrompt.context()" });`, 'sp context owner')
  s = must(s, `\t\treturn this.layers.effect(this.ctx, (layer) => layer.runtimeContextSuppressors.append(true), { label: "systemPrompt.suppressRuntimeContext()" });`,
    `\t\tconst hostOwner = hostOwnerOfCtx(this.ctx);\n\t\treturn this.layers.effect(this.ctx, (layer) => layer.runtimeContextSuppressors.append(hostOwner === void 0 ? true : { hostOwner }), { label: "systemPrompt.suppressRuntimeContext()" });`, 'sp suppressor owner')
  s = must(s, `\t\treturn this.layers.effect(this.ctx, (layer) => layer.toolProviders.append(provider), { label: "systemPrompt.tools()" });`,
    `\t\tconst hostOwner = hostOwnerOfCtx(this.ctx);\n\t\tlet entry = provider;\n\t\tif (hostOwner !== void 0) {\n\t\t\tconst wrapped = (c) => provider(c);\n\t\t\twrapped.hostOwner = hostOwner;\n\t\t\tentry = wrapped;\n\t\t}\n\t\treturn this.layers.effect(this.ctx, (layer) => layer.toolProviders.append(entry), { label: "systemPrompt.tools()" });`, 'sp tools owner')
  s = must(s, `\t\treturn this.layers.effect(this.ctx, (layer) => layer.variables.insert(name, provider), { label: "systemPrompt.variable()" });`,
    `\t\tconst hostOwner = hostOwnerOfCtx(this.ctx);\n\t\tlet entry = provider;\n\t\tif (hostOwner !== void 0) {\n\t\t\tconst wrapped = (c) => provider(c);\n\t\t\twrapped.hostOwner = hostOwner;\n\t\t\tentry = wrapped;\n\t\t}\n\t\treturn this.layers.effect(this.ctx, (layer) => layer.variables.insert(name, entry), { label: "systemPrompt.variable()" });`, 'sp variable owner')
  s = must(s, `\trefreshContext(assembly, context = {}) {\n\t\tconst providers = this.layers.merge(context.scope, (layer) => layer.contexts);\n\t\tconst suppressed = !this.layers.global.runtimeContextSuppressors.isEmpty() || this.layers.chainLayers(context.scope).some((layer) => !layer.runtimeContextSuppressors.isEmpty());`,
    `\trefreshContext(assembly, context = {}) {\n\t\tconst off = hostOffOf(this.ctx, context.scope);\n\t\tconst masked = (v) => off !== void 0 && off.size > 0 && v !== null && (typeof v === "object" || typeof v === "function") && v.hostOwner !== void 0 && off.has(v.hostOwner);\n\t\tconst pickHost = (pick) => (layer) => {\n\t\t\tconst kept = /* @__PURE__ */ new Map();\n\t\t\tfor (const [key, value] of pick(layer).entries()) if (!masked(value)) kept.set(key, value);\n\t\t\treturn kept;\n\t\t};\n\t\tconst suppressedBy = (within) => {\n\t\t\tfor (const entry of within.values()) if (!masked(entry)) return true;\n\t\t\treturn false;\n\t\t};\n\t\tconst allProviders = this.layers.merge(context.scope, (layer) => layer.contexts);\n\t\tconst providers = this.layers.merge(context.scope, pickHost((layer) => layer.contexts));\n\t\tconst suppressed = suppressedBy(this.layers.global.runtimeContextSuppressors) || this.layers.chainLayers(context.scope).some((layer) => suppressedBy(layer.runtimeContextSuppressors));`, 'sp refresh header')
  s = must(s, `\t\tfor (const accepted of assembly.contexts) {\n\t\t\tconst provider = providers.get(accepted.name);`,
    `\t\tfor (const accepted of assembly.contexts) {\n\t\t\tconst raw = allProviders.get(accepted.name);\n\t\t\tif (raw !== void 0 && masked(raw)) {\n\t\t\t\trequired.delete(accepted.name);\n\t\t\t\tcontinue;\n\t\t\t}\n\t\t\tconst provider = providers.get(accepted.name);`, 'sp refresh accepted drop')
  s = must(s, `\tasync assemble(context = {}) {\n\t\tconst scope = context.scope;\n\t\tconst scopeLayers = this.layers.chainLayers(scope);\n\t\tconst runtimeContextSuppressed = !this.layers.global.runtimeContextSuppressors.isEmpty() || scopeLayers.some((layer) => !layer.runtimeContextSuppressors.isEmpty());\n\t\tconst variables = {};\n\t\tfor (const [name, provider] of this.layers.global.variables.entries()) variables[name] = provider(context);\n\t\tfor (const layer of scopeLayers) for (const [name, provider] of layer.variables.entries()) variables[name] = provider(context);\n\t\tconst sectionByName = this.layers.merge(scope, (layer) => layer.sections);\n\t\tconst contextByName = this.layers.merge(scope, (layer) => layer.contexts);\n\t\tconst providers = [...this.layers.global.toolProviders.values(), ...scopeLayers.flatMap((layer) => [...layer.toolProviders.values()])];`,
    `\tasync assemble(context = {}) {\n\t\tconst scope = context.scope;\n\t\tconst off = hostOffOf(this.ctx, scope);\n\t\tconst masked = (v) => off !== void 0 && off.size > 0 && v !== null && (typeof v === "object" || typeof v === "function") && v.hostOwner !== void 0 && off.has(v.hostOwner);\n\t\tconst pickHost = (pick) => (layer) => {\n\t\t\tconst kept = /* @__PURE__ */ new Map();\n\t\t\tfor (const [key, value] of pick(layer).entries()) if (!masked(value)) kept.set(key, value);\n\t\t\treturn kept;\n\t\t};\n\t\tconst suppressedBy = (within) => {\n\t\t\tfor (const entry of within.values()) if (!masked(entry)) return true;\n\t\t\treturn false;\n\t\t};\n\t\tconst scopeLayers = this.layers.chainLayers(scope);\n\t\tconst runtimeContextSuppressed = suppressedBy(this.layers.global.runtimeContextSuppressors) || scopeLayers.some((layer) => suppressedBy(layer.runtimeContextSuppressors));\n\t\tconst variables = {};\n\t\t// provider/model 是宿主运行时事实（由 dsh-agent-loop 注册），preset persona 等模板会无条件引用；\n\t\t// 变量名是模板引用契约：按 owner 屏蔽变量会让 interpolate 抛 unknown prompt variable → 整个请求硬失败。\n\t\t// 因此 provider/model 永不随宿主插件开关被屏蔽（其它变量仍按 off 过滤）。\n\t\tconst runtimeFactVars = /* @__PURE__ */ new Set(["provider", "model"]);\n\t\tfor (const [name, provider] of this.layers.global.variables.entries()) if (runtimeFactVars.has(name) || !masked(provider)) variables[name] = provider(context);\n\t\tfor (const layer of scopeLayers) for (const [name, provider] of layer.variables.entries()) if (runtimeFactVars.has(name) || !masked(provider)) variables[name] = provider(context);\n\t\tconst sectionByName = this.layers.merge(scope, pickHost((layer) => layer.sections));\n\t\tconst contextByName = this.layers.merge(scope, pickHost((layer) => layer.contexts));\n\t\tconst providers = [...this.layers.global.toolProviders.values(), ...scopeLayers.flatMap((layer) => [...layer.toolProviders.values()])];`, 'sp assemble header')
  s = must(s, `\t\tconst collected = [];\n\t\tconst knownNames = /* @__PURE__ */ new Set();\n\t\tfor (const provider of providers) {\n\t\t\tconst result = provider(context);`,
    `\t\tconst collected = [];\n\t\tconst knownNames = /* @__PURE__ */ new Set();\n\t\tfor (const provider of providers) {\n\t\t\tconst isMasked = masked(provider);\n\t\t\tconst result = provider(context);`, 'sp providers isMasked')
  s = must(s, `\t\t\tconst acceptedKnownNames = result.knownNames ?? schemas.map((tool) => tool.name);\n\t\t\tcollected.push(...schemas);\n\t\t\tfor (const name of acceptedKnownNames) knownNames.add(name);`,
    `\t\t\tconst acceptedKnownNames = result.knownNames ?? schemas.map((tool) => tool.name);\n\t\t\t// 被 host-off 屏蔽的 provider 不进 collected（工具不暴露），knownNames 仍计入：\n\t\t\t// 显式 toolOrder 引用被关工具时 orderTools 不能抛 toolOrder lists unregistered tool。\n\t\t\tif (!isMasked) collected.push(...schemas);\n\t\t\tfor (const name of acceptedKnownNames) knownNames.add(name);`, 'sp providers knownNames full')
  s = must(s, `\t\tconst transformed = await this.ctx.waterfall(scopeTarget(this, scope), "system-prompt/assemble", assembly, context, () => Promise.resolve(assembly));`,
    `\t\tconst wfSubject = off === void 0 || off.size === 0 ? scopeTarget(this, scope) : (() => {\n\t\t\tconst base = scopeTarget(this, scope);\n\t\t\tconst sym = Object.getOwnPropertySymbols(base).find((s) => typeof base[s] === "function");\n\t\t\tif (sym === void 0) return base;\n\t\t\tconst orig = base[sym];\n\t\t\treturn { [sym]: (listenerCtx) => {\n\t\t\t\tconst owner = hostOwnerOfCtx(listenerCtx);\n\t\t\t\tif (owner !== void 0 && off.has(owner)) return false;\n\t\t\t\treturn orig.call(base, listenerCtx);\n\t\t\t} };\n\t\t})();\n\t\tconst transformed = await this.ctx.waterfall(wfSubject, "system-prompt/assemble", assembly, context, () => Promise.resolve(assembly));`, 'sp waterfall filter')
  writePatched('dsh-system-prompt/lib/index.js', s)
}


// ---------- Patch 9: dsh-skill（owner 记录 + cache key 含 off + 调 provider.list 前过滤 runtime/provider） ----------
{
  let s = readOrig('dsh-skill/lib/index.js')
  s = must(s, `import { Service } from "@deepseek-ai/cordis";`,
    `import { Service } from "@deepseek-ai/cordis";\nimport { isBuiltin } from "node:module";\nfunction hostPkgName(spec) {\n\tif (typeof spec !== "string" || spec === "" || spec[0] === "." || spec[0] === "/" || spec[0] === "\\\\" || spec[0] === "#" || spec.includes(":") || isBuiltin(spec)) return void 0;\n\tconst first = spec.indexOf("/");\n\tif (spec[0] !== "@") return first < 0 ? spec : spec.slice(0, first);\n\tif (first < 0) return void 0;\n\tconst second = spec.indexOf("/", first + 1);\n\treturn second < 0 ? spec : spec.slice(0, second);\n}\nfunction hostOwnerOfCtx(ctx) {\n\ttry {\n\t\tconst seen = /* @__PURE__ */ new Set();\n\t\tlet fiber = ctx?.fiber;\n\t\twhile (fiber !== void 0 && !seen.has(fiber)) {\n\t\t\tseen.add(fiber);\n\t\t\tconst entry = fiber.entry;\n\t\t\tif (entry !== void 0) {\n\t\t\t\tconst name = entry.options?.name;\n\t\t\t\tif (typeof name === "string") {\n\t\t\t\t\tconst pkg = hostPkgName(name);\n\t\t\t\t\tif (pkg !== void 0) return pkg;\n\t\t\t\t}\n\t\t\t}\n\t\t\tfiber = fiber.parent?.fiber;\n\t\t}\n\t\treturn void 0;\n\t} catch { return void 0; }\n}\nfunction hostOffOf(serviceCtx, scope) {\n\ttry {\n\t\tconst svc = typeof serviceCtx.get === "function" ? serviceCtx.get("scopeSwitch") : void 0;\n\t\tif (svc === void 0 || typeof svc.hostOffForSession !== "function") return void 0;\n\t\tconst sid = scope?.session?.id;\n\t\tif (typeof sid !== "string") return void 0;\n\t\tconst arr = svc.hostOffForSession(sid);\n\t\treturn new Set(Array.isArray(arr) ? arr : []);\n\t} catch { return void 0; }\n}`, 'skill helpers')
  s = must(s, `\t\t\t\tconst undo = layer.providers.insert(name, {\n\t\t\t\t\tprovider,\n\t\t\t\t\torder\n\t\t\t\t});`,
    `\t\t\t\tconst hostOwner = hostOwnerOfCtx(this.ctx);\n\t\t\t\tconst undo = layer.providers.insert(name, {\n\t\t\t\t\tprovider,\n\t\t\t\t\torder,\n\t\t\t\t\t...hostOwner === void 0 ? {} : { hostOwner }\n\t\t\t\t});`, 'skill provider owner')
  s = must(s, `\t\tconst definition = {\n\t\t\t...skill,\n\t\t\tinvocation: skill.invocation ?? {\n\t\t\t\tmodelInvocable: true,\n\t\t\t\tuserInvocable: true\n\t\t\t},\n\t\t\tprovider: skill.provider ?? RUNTIME_PROVIDER\n\t\t};`,
    `\t\tconst hostOwner = hostOwnerOfCtx(this.ctx);\n\t\tconst definition = {\n\t\t\t...skill,\n\t\t\tinvocation: skill.invocation ?? {\n\t\t\t\tmodelInvocable: true,\n\t\t\t\tuserInvocable: true\n\t\t\t},\n\t\t\tprovider: skill.provider ?? RUNTIME_PROVIDER,\n\t\t\t...hostOwner === void 0 ? {} : { hostOwner }\n\t\t};`, 'skill runtime owner')
  s = must(s, `\tasync collect(options) {\n\t\tthrowIfAborted(options.signal);\n\t\tlet attempt = 1;\n\t\twhile (true) {\n\t\t\tconst revision = this.revision;\n\t\t\tconst key = this.collectCacheKey(options.cwd, scopeChainOf(options.scope), revision);`,
    `\tasync collect(options) {\n\t\tthrowIfAborted(options.signal);\n\t\tconst off = hostOffOf(this.ctx, options.scope);\n\t\tlet attempt = 1;\n\t\twhile (true) {\n\t\t\tconst revision = this.revision;\n\t\t\tconst key = this.collectCacheKey(options.cwd, scopeChainOf(options.scope), revision, off);`, 'skill collect header')
  s = must(s, `\t\t\tconst result = await this.collectFresh(options);`, `\t\t\tconst result = await this.collectFresh(options, off);`, 'skill collectFresh call')
  s = must(s, `\tasync collectFresh(options) {\n\t\tconst layers = [this.layers.global, ...this.layers.chainLayers(options.scope)];\n\t\tconst merged = /* @__PURE__ */ new Map();\n\t\tlet cacheable = true;\n\t\tfor (const layer of layers) {\n\t\t\tconst collected = await this.collectLayer(layer, options);`,
    `\tasync collectFresh(options, off) {\n\t\tconst layers = [this.layers.global, ...this.layers.chainLayers(options.scope)];\n\t\tconst merged = /* @__PURE__ */ new Map();\n\t\tlet cacheable = true;\n\t\tfor (const layer of layers) {\n\t\t\tconst collected = await this.collectLayer(layer, options, off);`, 'skill collectFresh off')
  s = must(s, `\tasync collectLayer(layer, options) {\n\t\tconst collected = await this.listLayerCandidates(layer, options);`, `\tasync collectLayer(layer, options, off) {\n\t\tconst collected = await this.listLayerCandidates(layer, options, off);`, 'skill collectLayer off')
  s = must(s, `\tasync listLayerCandidates(layer, options) {\n\t\tthrowIfAborted(options.signal);\n\t\tconst candidates = [];\n\t\tlet cacheable = true;\n\t\tlet runtimeOrder = 0;\n\t\tfor (const skill of [...layer.runtime.values()].sort((a, b) => compareCodePoints(a.name, b.name))) {`,
    `\tasync listLayerCandidates(layer, options, off) {\n\t\tthrowIfAborted(options.signal);\n\t\tconst masked = (v) => off !== void 0 && off.size > 0 && v?.hostOwner !== void 0 && off.has(v.hostOwner);\n\t\tconst candidates = [];\n\t\tlet cacheable = true;\n\t\tlet runtimeOrder = 0;\n\t\tfor (const skill of [...layer.runtime.values()].sort((a, b) => compareCodePoints(a.name, b.name))) {\n\t\t\tif (masked(skill)) continue;`, 'skill runtime filter')
  s = must(s, `\t\tfor (const { provider, order } of [...layer.providers.values()]) {`, `\t\tfor (const { provider, order, hostOwner } of [...layer.providers.values()]) {\n\t\t\tif (off !== void 0 && off.size > 0 && hostOwner !== void 0 && off.has(hostOwner)) continue;`, 'skill provider filter')
  s = must(s, `\tcollectCacheKey(cwd, chain, revision) {\n\t\treturn JSON.stringify({\n\t\t\tcwd,\n\t\t\tscopes: chain.map((key) => this.scopeId(key)),\n\t\t\trevision\n\t\t});\n\t}`,
    `\tcollectCacheKey(cwd, chain, revision, off) {\n\t\treturn JSON.stringify({\n\t\t\tcwd,\n\t\t\tscopes: chain.map((key) => this.scopeId(key)),\n\t\t\trevision,\n\t\t\thostOff: off === void 0 || off.size === 0 ? "" : [...off].sort().join(",")\n\t\t});\n\t}`, 'skill cache key off')
  writePatched('dsh-skill/lib/index.js', s)
}

// ---------- Patch 10: 复审修复 R1/R3/R4（读已生成 patched 再改） ----------
{
  const rd = (rel) => fs.readFileSync(path.join(ROOT, 'patched', ...rel.split('/')), 'utf8')
  const sidHelper = `function sessionIdOfScope(scope) {\n\tif (scope === null || typeof scope !== "object") return void 0;\n\tif (Array.isArray(scope)) {\n\t\tfor (const entry of scope) {\n\t\t\tconst sid = sessionIdOfScope(entry);\n\t\t\tif (sid !== void 0) return sid;\n\t\t}\n\t\treturn void 0;\n\t}\n\tconst session = scope.session;\n\tif (session !== null && typeof session === "object" && typeof session.id === "string") return session.id;\n\tif (typeof scope.sessionId === "string") return scope.sessionId;\n\treturn void 0;\n}\n`
  for (const rel of ['dsh-commands/lib/index.js', 'dsh-tools/lib/index.js', 'dsh-system-prompt/lib/index.js', 'dsh-skill/lib/index.js']) {
    let s = rd(rel)
    s = must(s, `function hostOffOf(serviceCtx, scope) {`, sidHelper + `function hostOffOf(serviceCtx, scope) {`, rel + ' helper insert')
    s = must(s, `\t\tconst sid = scope?.session?.id;\n\t\tif (typeof sid !== "string") return void 0;`, `\t\tconst sid = sessionIdOfScope(scope);\n\t\tif (sid === void 0) return void 0;`, rel + ' sid extract')
    writePatched(rel, s)
  }
  {
    let s = rd('dsh-agent-preset-registry/lib/index.js')
    s = must(s, `\t\t\tconst viewKey = {};`, `\t\t\tconst viewKey = { ...(typeof args.sessionId === "string" ? { sessionId: args.sessionId } : {}), ...(typeof args.workspaceId === "string" ? { workspaceId: args.workspaceId } : {}) };`, 'registry viewKey identity')
    writePatched('dsh-agent-preset-registry/lib/index.js', s)
  }
  {
    let s = rd('dsh-system-prompt/lib/index.js')
    s = must(s, `\t\tfor (const accepted of assembly.contexts) {\n\t\t\tconst raw = allProviders.get(accepted.name);\n\t\t\tif (raw !== void 0 && masked(raw)) {\n\t\t\t\trequired.delete(accepted.name);\n\t\t\t\tcontinue;\n\t\t\t}\n\t\t\tconst provider = providers.get(accepted.name);\n\t\t\trequired.delete(accepted.name);`,
      `\t\tfor (const accepted of assembly.contexts) {\n\t\t\tconst provider = providers.get(accepted.name);\n\t\t\tconst raw = allProviders.get(accepted.name);\n\t\t\tif (provider === void 0 && raw !== void 0 && masked(raw)) {\n\t\t\t\trequired.delete(accepted.name);\n\t\t\t\tcontinue;\n\t\t\t}\n\t\t\trequired.delete(accepted.name);`, 'prompt refresh R3')
    writePatched('dsh-system-prompt/lib/index.js', s)
  }
  {
    let s = rd('dsh-tools/lib/index.js')
    const oldBlock = `\t\tconst inherited = new Map(this.layers.global.tools.entries());\n\t\tfor (const layer of layers) {\n\t\t\tif (layer === own) continue;\n\t\t\tfor (const [name, registration] of layer.tools.entries()) inherited.set(name, registration);\n\t\t}\n\t\tconst visible = /* @__PURE__ */ new Map();\n\t\tconst registrations = /* @__PURE__ */ new Map();\n\t\tconst knownNames = /* @__PURE__ */ new Set();\n\t\tconst restrictableNames = /* @__PURE__ */ new Set();\n\t\tfor (const [name, registration] of inherited) {\n\t\t\tknownNames.add(name);\n\t\t\trestrictableNames.add(name);\n\t\t\tif (masked(registration)) continue;\n\t\t\tif (layers.every((layer) => layer.admits(name, off))) {\n\t\t\t\tvisible.set(name, registration.definition);\n\t\t\t\tregistrations.set(name, registration);\n\t\t\t}\n\t\t}`
    const newBlock = `\t\tconst inheritedAll = new Map(this.layers.global.tools.entries());\n\t\tfor (const layer of layers) {\n\t\t\tif (layer === own) continue;\n\t\t\tfor (const [name, registration] of layer.tools.entries()) inheritedAll.set(name, registration);\n\t\t}\n\t\tconst visible = /* @__PURE__ */ new Map();\n\t\tconst registrations = /* @__PURE__ */ new Map();\n\t\tconst knownNames = /* @__PURE__ */ new Set();\n\t\tconst restrictableNames = /* @__PURE__ */ new Set();\n\t\tfor (const [name] of inheritedAll) {\n\t\t\tknownNames.add(name);\n\t\t\trestrictableNames.add(name);\n\t\t}\n\t\tconst effective = new Map();\n\t\tfor (const [name, registration] of this.layers.global.tools.entries()) if (!masked(registration)) effective.set(name, registration);\n\t\tfor (const layer of layers) {\n\t\t\tif (layer === own) continue;\n\t\t\tfor (const [name, registration] of layer.tools.entries()) if (!masked(registration)) effective.set(name, registration);\n\t\t}\n\t\tfor (const [name, registration] of effective) {\n\t\t\tif (layers.every((layer) => layer.admits(name, off))) {\n\t\t\t\tvisible.set(name, registration.definition);\n\t\t\t\tregistrations.set(name, registration);\n\t\t\t}\n\t\t}`
    s = must(s, oldBlock, newBlock, 'tools view R4')
    writePatched('dsh-tools/lib/index.js', s)
  }
}




// ---------- Patch 11: dsh-app-boot（provisional bundle 预载；单一真源 patch11-helpers.js） ----------
{
  const APP_DSH = resolveAppDsh()
  const pkg = JSON.parse(fs.readFileSync(path.join(APP_DSH, 'dsh-app-boot', 'package.json'), 'utf8'))
  if (pkg?.dependencies?.['@deepseek-ai/dsh-official-bundles'] === void 0) throw new Error('Patch11 precheck: app-boot lacks official-bundles dependency')
  const obPath = path.join(APP_DSH, 'dsh-official-bundles', 'lib', 'index.js')
  const ob = fs.existsSync(obPath) ? fs.readFileSync(obPath, 'utf8') : ''
  const obExport = /export\s*\{[^}]*\bPROTECTED_PLUGINS\b[^}]*\}/.test(ob)
  if (occurrences(ob, 'PROTECTED_PLUGINS') < 2 || !obExport) throw new Error('Patch11 precheck: official-bundles does not define+export PROTECTED_PLUGINS')
  let s = readOrig('dsh-app-boot/lib/index.js')
  s = mustUnique(s,
    'import { dshHomePath, resolveDshHome } from "@deepseek-ai/dsh-home-paths";',
    'import { dshHomePath, resolveDshHome } from "@deepseek-ai/dsh-home-paths";\nimport { PROTECTED_PLUGINS } from "@deepseek-ai/dsh-official-bundles";',
    'Patch11 import')
  const H = fs.readFileSync(path.join(ROOT, 'patch11-helpers.js'), 'utf8').split('\n').slice(1).join('\n')
  s = mustUnique(s,
    'function readProfilePatches(binName, context, initialProfile) {',
    H + '\nfunction readProfilePatches(binName, context, initialProfile) {',
    'Patch11 helpers')
  s = mustUnique(s,
    '\t\t...context.overlays\n\t]);',
    '\t\t...context.overlays,\n\t\t...hostScopeProvisionalPatches(binName, context)\n\t]);',
    'Patch11 append')
  s = mustUnique(s,
    'export { ',
    'export { hostScopeDeny, hostScopeValidConfig, hostScopeOnTokens, hostScopeBare, hostScopeEntriesRaw, hostScopeBuildLedger, hostScopeBundleCandidate, hostScopeProvisionalPatches, ',
    'Patch11 exports')
  writePatched('dsh-app-boot/lib/index.js', s)
}



// ---------- Patch 12: dsh-plugin-manager（scopeCandidates / provisional 过滤 / removeBundle 前置） ----------
{
  let s = readOrig('dsh-plugin-manager/lib/index.js')
  // 1) import app-boot scope helpers（mustUnique）
  s = mustUnique(s,
    'import { pluginEntryId, readPluginInventory } from "@deepseek-ai/dsh-host-plugin-inventory";',
    'import { pluginEntryId, readPluginInventory } from "@deepseek-ai/dsh-host-plugin-inventory";\nimport { hostScopeBundleCandidate, hostScopeBuildLedger, hostScopeDeny } from "@deepseek-ai/dsh-app-boot";',
    'Patch12 import app-boot helpers')
  // 2) 构造里初始化缓存/removing（mustUnique）
  s = mustUnique(s,
    '\t\tthis.ownerEntryId = ctx.fiber.entry?.id;',
    '\t\tthis.ownerEntryId = ctx.fiber.entry?.id;\n\t\t// dsh-scope-switch provisional 状态：缓存 + removing 集合（removeBundle 全事务覆盖）\n\t\tthis.scopeCache = new Map();\n\t\tthis.scopeRemoving = new Set();',
    'Patch12 constructor state')
  // 3) 插入 helper 方法（在 listPlugins 之前）
  const HELPERS = [
    '// ===== dsh-scope-switch provisional helpers (Patch 12) =====',
    'scopeProfileContext() { let pc=null; try { pc=this.ownerContext.get("profileContext") } catch {}; if (!pc || typeof pc.home!=="string" || pc.home==="") return null; return { dir: this.profile.dir, home: pc.home, installAnchor: this.profile.installAnchor ?? pc.installAnchor, patchPath: join(this.profile.dir, "cordis.patch.yml"), overlays: pc.overlays ?? [] }; }',
    'scopeOwners(bundleKey) {',
    '  const ctx = this.scopeProfileContext();',
    '  const key = String(bundleKey);',
    '  if (ctx === null) return { bundleKey: key, ownerKeys: [], entryIds: [], eligible: false, reasons: ["profile-context-unavailable"] };',
    '  const cached = this.scopeCache.get(key);',
    '  const stampPath = (p) => { try { const st = statSync(p); return p + ":" + st.mtimeMs + ":" + st.size; } catch { return p + ":x"; } };',
    '  let dir = ""; try { dir = realpathSync(resolveBundleDir("dsh", key, ctx.installAnchor, ctx.dir)); } catch {}',
    '  const parts = [dir, stampPath(join(ctx.dir, "package.json")), dir ? stampPath(join(dir, "package.json")) : "x", stampPath(join(ctx.dir, "cordis.patch.yml")), stampPath(join(ctx.home, "cordis.patch.yml")), stampPath(join(ctx.home, "plugin-scope", "scope-safe-bundles.json")), stampPath(join(ctx.home, "plugin-scope", "config.json"))];',
    '  if (dir !== "") { try { const m = readProfileManifest("dsh", dir); for (const f of bundlePatchPaths(dir, m.dsh?.bundle)) parts.push(stampPath(f)); } catch {} }',
    '  const sel = this.readSelectedWithUnknown(); for (const s of sel.selected) { try { const sd = realpathSync(resolveBundleDir("dsh", s, ctx.installAnchor, ctx.dir)); const sm = readProfileManifest("dsh", sd); for (const f of bundlePatchPaths(sd, sm.dsh?.bundle)) parts.push(stampPath(f)); } catch {} }',
    '  const stamp = parts.join("|");',
    '  if (cached !== void 0 && cached.stamp === stamp) return cached.out;',
    '  const cand = hostScopeBundleCandidate("dsh", ctx, key);',
    '  const out = { bundleKey: key, packageName: cand.packageName, entryIds: cand.entryIds ?? [], ownerKeys: cand.ownerKeys ?? [], eligible: cand.eligible };',
    '  this.scopeCache.set(key, { stamp, out });',
    '  return out;',
    '}',
    'invalidateScopeCache() { this.scopeCache.clear(); }',
    'scopeRemovingNow(name) { return this.scopeRemoving.has(name); }',
    'readSelectedWithUnknown() {',
    '  try { const m = readProfileManifest("dsh", this.profile.dir); const b = m.dsh?.profile?.bundles ?? []; if (!Array.isArray(b) || !b.every((x) => typeof x === "string")) return { selected: [], unknown: true }; return { selected: b, unknown: false }; }',
    '  catch (e) { return { selected: [], unknown: true }; }',
    '}',
    'async allBundleKeys() {',
    '  const all = await this.listBundles();',
    '  const list = Array.isArray(all) ? all : [];',
    '  const c0 = this.scopeProfileContext(); let cfg = null;',
    '  if (c0 !== null) { try { cfg = JSON.parse(readFileSync(join(c0.home, "plugin-scope", "config.json"), "utf8")); } catch {} }',
    '  const tokens = [];',
    '  if (cfg && typeof cfg === "object") { for (const scope of ["workspaces", "sessions"]) { const rows = cfg.hostPlugins?.[scope] ?? {}; for (const layer of Object.values(rows)) { for (const k of layer?.off ?? []) tokens.push(k); for (const k of layer?.on ?? []) tokens.push(k); } } }',
    '  const { selected } = this.readSelectedWithUnknown();',
    '  const out = [...new Set([...selected, ...list.filter((b) => b && typeof b.name === "string" && (b.installed === true || b.availability === "installation")).map((b) => b.name), ...tokens])]; out.installedSet = new Set(list.filter((b) => b && typeof b.name === "string" && (b.installed === true || b.availability === "installation")).map((b) => b.name)); return out;',
    '}',
    'async applicableBundles() {',
    '  const names = await this.allBundleKeys();',
    '  const { selected, unknown } = this.readSelectedWithUnknown();',
    '  const ctx = this.scopeProfileContext();',
    '  if (ctx === null) return [];',
    '  const installedSet = names.installedSet ?? new Set();',
    '  const ledger = hostScopeBuildLedger("dsh", ctx);',
    '  return names.map((name) => { try { const cand = hostScopeBundleCandidate("dsh", ctx, name, ledger); return { bundleKey: name, selected: selected.includes(name), selectedUnknown: unknown, installed: installedSet.has(name), eligible: cand.eligible, reasons: cand.reasons, ownerKeys: cand.ownerKeys, entryIds: cand.entryIds }; } catch { return { bundleKey: name, selected: false, selectedUnknown: unknown, installed: false, eligible: false, reasons: ["compat-error"], ownerKeys: [], entryIds: [] }; } });',
    '}',
    'async scopeCandidates() { return this.applicableBundles(); }',
    '// 当前实际被预加载的 provisional bundle 的 entryId 集合；不依赖 scopeCache 先填（冷缓存也要正确判定）',
    'loadedProvisionalEntryIds() {',
    '  const out = new Set();',
    '  const { selected, unknown } = this.readSelectedWithUnknown();',
    '  if (unknown) return out; // selected 未知 → 不判定 provisional（fail-closed：不误 drop）',
    '  const live = new Set([...this.ctx.loader.entries()].filter((e) => e.fiber?.state === 2 || e.fiber?.uid != null).map((e) => e.id));',
    '  const ctx = this.scopeProfileContext();',
    '  if (ctx === null) return out;',
    '  for (const key of this.scopeCache.keys()) {',
    '    if (selected.includes(key)) continue;',
    '    const owners = this.scopeCache.get(key)?.out;',
    '    for (const id of owners?.entryIds ?? []) if (live.has(id)) out.add(id);',
    '  }',
    '  return out;',
    '}',
    '// ===== end dsh-scope-switch provisional helpers =====',
  ].join('\n')
  s = mustUnique(s, '\t\tasync listPlugins() {', HELPERS + '\n\t\tasync listPlugins() {', 'Patch12 helpers before listPlugins')
  // 4) listPlugins：过滤 provisional entries（用 loadedProvisionalEntryIds 的完整 entryId）
  s = mustUnique(s,
    '\t\t\treturn (await readPluginInventory(this.ctx)).entries.map((entry) => {',
    '\t\t\tconst provisionalIds = this.loadedProvisionalEntryIds();\n\t\t\treturn (await readPluginInventory(this.ctx)).entries.filter((entry) => !provisionalIds.has(entry.entryId)).map((entry) => {',
    'Patch12 listPlugins filter')
  // 5) removeBundle：入口 removing + withHostOpLock + 强制 drop/reload（在 change 的 configure op 内，不嵌套 runExclusive）
  s = mustUnique(s,
    '\t\tremoveBundle(name) {\n\t\t\treturn this.change(async (result) => {',
    [
      '\t\tremoveBundle(name) {',
      '\t\t\tthis.scopeRemoving.add(name);',
      '\t\t\tconst finish = () => { this.scopeRemoving.delete(name); this.invalidateScopeCache(); };',
      '\t\t\tconst scope = this.ownerContext.get("scopeSwitch");',
      '\t\t\tconst wrapped = async () => {',
      '\t\t\t\tconst result = await this.change(async (result) => {',
    ].join('\n'),
    'Patch12 removeBundle head')
  // 5b) 在 configure op 开头插入 provisional drop + reload
  s = mustUnique(s,
    '\t\t\t\tif (!await this.configure(async () => {\n\t\t\t\t\tconst bundle = (await this.listBundles()).find((item) => item.name === name);',
    [
      '\t\t\t\tif (!await this.configure(async () => {',
      '\t\t\t\t\t// provisional bundle（全局未启用但按 scope 临时加载）：先 drop config 并在同一 exclusive 内 reload 卸载',
      '\t\t\t\t\tif (scope && typeof scope.dropBundleEverywhere === "function") {',
      '\t\t\t\t\t\tconst sel = this.readSelectedWithUnknown();\n\t\t\t\t\t\tconst selected = sel.selected;\n\t\t\t\t\t\tconst ownIds = new Set(this.scopeOwners(name)?.entryIds ?? []);\n\t\t\t\t\t\tconst provisionalIds = this.loadedProvisionalEntryIds();\n\t\t\t\t\t\tconst provisional = !sel.unknown && !selected.includes(name) && [...ownIds].some((id) => provisionalIds.has(id));',
      '\t\t\t\t\t\tif (provisional) {',
      '\t\t\t\t\t\t\tif (this.ownerContext.get("hmr") === void 0) throw new ManagementFailure("provisional-loaded");',
      '\t\t\t\t\t\t\tconst drop = await scope.dropBundleEverywhere(name);',
      '\t\t\t\t\t\t\tif (drop?.saved !== true) throw new Error("scopeSwitch.dropBundleEverywhere failed: " + String(drop?.error));',
      '\t\t\t\t\t\t\tconst rel = await this.reload();',
      '\t\t\t\t\t\t\tconst rr = rel?.restartReason ?? rel?.pending?.[0]?.reason;',
      '\t\t\t\t\t\t\tif (rr !== void 0) throw new Error("scope provisional reload requires restart: " + rr);',
      '\t\t\t\t\t\t\tconst liveNow = new Set([...this.ctx.loader.entries()].filter((e) => e.fiber?.state === 2 || e.fiber?.uid != null).map((e) => e.id));',
      '\t\t\t\t\t\t\tif ([...ownIds].some((id) => liveNow.has(id))) throw new ManagementFailure("provisional-still-loaded");',
      '\t\t\t\t\t\t}',
      '\t\t\t\t\t}',
      '\t\t\t\t\tconst bundle = (await this.listBundles()).find((item) => item.name === name);',
    ].join('\n'),
    'Patch12 removeBundle provisional drop')
  // 5c) 包住 change 结尾（原 `}, {stage...})` 后接包裹收尾）
  s = mustUnique(s,
    '\t\t\t}, {\n\t\t\t\tstage: "remove",\n\t\t\t\ttarget: name\n\t\t\t}, "remove");\n\t\t}',
    [
      '\t\t\t\t}, {',
      '\t\t\t\t\tstage: "remove",',
      '\t\t\t\t\ttarget: name',
      '\t\t\t\t}, "remove");',
      '\t\t\t};',
      '\t\t\tconst run = async () => { try { return await (typeof scope?.withHostOpLock === "function" ? scope.withHostOpLock(wrapped) : wrapped()); } finally { finish(); } };',
      '\t\t\treturn run();',
      '\t\t}',
    ].join('\n'),
    'Patch12 removeBundle tail')
  writePatched('dsh-plugin-manager/lib/index.js', s)
}

