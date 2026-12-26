// checklists.js — the six render/collect checklist pairs shared across the
// new-session dialog, the per-session edit popovers, the args-edit dialog, and
// the preferences pane (append-prompts, subagents, built-in agents, injected
// skills, tools, skills), plus the bulk check/uncheck helpers.
//
// SANCTIONED SEAM (R2): five caches these render functions read
// (promptLibCache, agentLibCache, skillLibCache, claudeToolsCache,
// defaultToolDenyCache) were module-level `let`s in renderer.js, reassigned
// from ~14 sites — impossible to extract byte-identical while sharing the live
// binding. They now live here as PRIVATE module state fronted by explicit
// setters; renderer.js reassignment sites call the setters. Three are also READ
// outside the checklist path (promptLibCache in fillSystemPromptSelect,
// skillLibCache in the skills popover, defaultToolDenyCache in the new-session
// tool refresh), so those get getters. The render/collect FUNCTION BODIES are
// byte-identical moves; only the cache access is seamed.
//
// DOM-bound (document.createElement + esc route through the global document),
// so the MOVED bodies are guaranteed by move-only fidelity. What is not a move
// is tested: the skill rows' read-only decision, where an out-of-scope row that
// still collects writes an off-list entry that disables nothing, and the bundle
// rows, where one that still collects writes a name no flat library holds.

const { esc } = require('./format');
const { seatHasPlugin } = require('../../plugin-api');
// NOTE — this file no longer requires intent-catalog. The gateable-intent rows
// were a static require while the catalog was a compile-time constant; that
// became wrong twice over (plugin plan MUST-FIX 2): a plugin can register a verb
// at runtime, and the web bundle's copy of the catalog is FROZEN AT BUILD TIME,
// so a served renderer would show a stale row set forever. Rows now arrive over
// IPC (`intents:catalog`) into a cache with a setter — the same sanctioned seam
// `setExecLibCache` uses. Checked-state is still computed here (the three-line
// privileged/absent-list semantics), but the ALLOWLIST ITSELF is computed
// engine-side, where the registry is authoritative.

// ---- Owned cache state (the sanctioned seam) ----
// Prompt library: `system` prompts fill a <select> (one replaces the CLI
// default); `append` prompts fill a checklist (0+ compose, filename order).
let promptLibCache = { system: [], append: [] };
let agentLibCache = [];
// Custom-skill injection library (opt-in checklist; checked names scaffold into
// a --plugin-dir at spawn).
let skillLibCache = [];
// Exec-command registry (opt-in grant checklist; checked names become the
// session's `execCommands` allowlist — which commands its seat may run).
let execLibCache = [];
let mcpLibCache = [];
// Gateable-intent catalog, served by the engine (`intents:catalog`). Rows are
// `{ type, label, privileged }` — core rows in catalog order, then any plugin
// verbs. Empty until the first fetch, which is fine: every render path awaits a
// refresh before painting, exactly like the exec registry above.
let intentCatalogCache = [];
let pluginCatalogCache = [];
let claudeToolsCache = [];
// The global default deny sets (the "*" agent-default); a Clodex-optimized
// session starts with these tools, skills and built-in agents unchecked.
let defaultToolDenyCache = [];
let defaultSkillDenyCache = [];
let defaultBuiltinDenyCache = [];

function libraryPromptCache(rows) {
  const library = (rows || []).filter((p) => p && !p.team);
  return {
    system: library.filter((p) => p.kind === 'system'),
    append: library.filter((p) => p.kind === 'append'),
  };
}

// Setters — every renderer.js reassignment routes through these.
function setPromptLibCache(v) { promptLibCache = v; }
function setAgentLibCache(v) { agentLibCache = v; }
function setSkillLibCache(v) { skillLibCache = v; }
function setExecLibCache(v) { execLibCache = v; }
function setMcpLibCache(v) { mcpLibCache = Array.isArray(v) ? v : []; }
function setIntentCatalogCache(v) { intentCatalogCache = Array.isArray(v) ? v : []; }
function setPluginCatalogCache(v) { pluginCatalogCache = Array.isArray(v) ? v : []; }
function getPluginCatalogCache() { return pluginCatalogCache; }
function setClaudeToolsCache(v) { claudeToolsCache = v; }
function toolListFor(settings, type) {
  const list = settings && settings.toolsByType ? settings.toolsByType[type] : null;
  return Array.isArray(list) ? list : ((settings && settings.claudeTools) || []);
}
function setDefaultToolDenyCache(v) { defaultToolDenyCache = v; }
function setDefaultSkillDenyCache(v) { defaultSkillDenyCache = v; }
function setDefaultBuiltinDenyCache(v) { defaultBuiltinDenyCache = v; }

// Getters — for the caches also read outside the checklist render path.
function getPromptLibCache() { return promptLibCache; }
function getSkillLibCache() { return skillLibCache; }
function getDefaultToolDenyCache() { return defaultToolDenyCache; }
function getDefaultSkillDenyCache() { return defaultSkillDenyCache; }
function getDefaultBuiltinDenyCache() { return defaultBuiltinDenyCache; }

const BUNDLE_EMPTY_HINT = {
  'prompts/append': '<span class="hint-text">No append prompts in library — add some via the Prompts drawer.</span>',
  agents: '<span class="hint-text">No agents in library — add some via the 🤖 Agents drawer.</span>',
  skills: '<span class="hint-text">No skills in library — add some via the 🧩 Skills Library (Skills menu).</span>',
};

function renderAppendChecklist(container, enabledSet, seat = null, teamRows = []) {
  container.innerHTML = '';
  const rows = Array.isArray(teamRows) ? teamRows.filter((r) => r && r.name) : [];
  const shadowed = new Set(rows.map((r) => r.name));
  const libraryRows = promptLibCache.append.filter((p) => !shadowed.has(p.name));
  if (!libraryRows.length && !rows.length && !hasBundleRows('prompts/append', seat)) {
    container.innerHTML = BUNDLE_EMPTY_HINT['prompts/append'];
    return;
  }
  const drawRow = (name, body) => {
    const row = document.createElement('label');
    row.className = 'agent-check';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = name;
    cb.checked = enabledSet.has(name);
    const preview = ((body || '').split('\n')[0] || '').slice(0, 60);
    const txt = document.createElement('span');
    txt.innerHTML = `<strong>${esc(name)}</strong>${preview ? ' — ' + esc(preview) : ''}`;
    row.appendChild(cb);
    row.appendChild(txt);
    container.appendChild(row);
  };
  for (const p of libraryRows) drawRow(p.name, p.body);
  if (rows.length) {
    const head = document.createElement('div');
    head.className = 'check-group';
    head.textContent = `team ${(rows.find((r) => r.team) || {}).team || ''}`.trim();
    container.appendChild(head);
    for (const r of rows) drawRow(r.name, r.body);
  }
  appendBundleSections(container, 'prompts/append', seat, enabledSet);
}

function mergeUnrendered(previous, renderedNames, checked) {
  const rendered = new Set(renderedNames || []);
  const out = Array.isArray(checked) ? [...checked] : [];
  const seen = new Set(out);
  for (const name of previous || []) {
    if (rendered.has(name) || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}
function collectAppendChecklist(container) {
  return Array.from(container.querySelectorAll('input[type="checkbox"]:checked')).map(cb => cb.value);
}
function appendRepaintTicks(container, opened) {
  return new Set([...(Array.isArray(opened) ? opened : []), ...collectAppendChecklist(container)]);
}

const BUNDLE_KINDS = {
  skills: { field: 'skills', promptKind: null },
  agents: { field: 'agents', promptKind: null },
  templates: { field: 'templates', promptKind: null },
  'prompts/system': { field: 'prompts', promptKind: 'system' },
  'prompts/append': { field: 'prompts', promptKind: 'append' },
};

function bundleSectionsOf(kind) {
  const spec = BUNDLE_KINDS[kind] || { field: kind, promptKind: null };
  const out = [];
  for (const p of pluginCatalogCache) {
    const raw = Array.isArray(p[spec.field]) ? p[spec.field] : [];
    const entries = raw
      .filter((e) => !spec.promptKind || (e && e.kind === spec.promptKind))
      .map((e) => (e && typeof e === 'object' ? e : { name: e }))
      .filter((e) => typeof e.name === 'string' && e.name);
    if (!entries.length) continue;
    out.push({
      id: String(p.id), name: p.name || String(p.id),
      names: entries.map((e) => e.name), entries,
      shipped: p.shipped, editable: p.editable === true, dir: p.dir || null,
    });
  }
  return out;
}

function seatBundleSections(kind, seat) {
  if (!seat) return [];
  return bundleSectionsOf(kind).map((sec) => ({
    ...sec,
    has: seatHasPlugin(sec.id, seat.plugins, sec.shipped),
  }));
}

function hasBundleRows(kind, seat) {
  return seatBundleSections(kind, seat).length > 0;
}

function appendBundleSections(container, kind, seat, checkedSet = null) {
  for (const sec of seatBundleSections(kind, seat)) {
    const head = document.createElement('div');
    head.className = 'check-group bundle-group';
    head.textContent = sec.name;
    container.appendChild(head);
    for (const n of sec.names) {
      const value = `${sec.id}:${n}`;
      const row = document.createElement('label');
      row.className = 'agent-check bundle-row' + (sec.has ? '' : ' skill-readonly');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = value;
      cb.checked = sec.has && (checkedSet ? checkedSet.has(value) : true);
      cb.disabled = true;
      const txt = document.createElement('span');
      const note = sec.has
        ? ` <span class="skill-src">· via ${esc(sec.name)}</span>`
        : ` <span class="skill-src">enable the ${esc(sec.name)} plugin for this session</span>`;
      txt.innerHTML = `<strong>${esc(n)}</strong>${note}`;
      row.appendChild(cb);
      row.appendChild(txt);
      container.appendChild(row);
    }
  }
}

function repaintBundleSections(container, kind, seat, checkedSet = null) {
  container.querySelectorAll('.bundle-group, .bundle-row').forEach((n) => n.remove());
  container.querySelectorAll('.hint-text').forEach((n) => n.remove());
  appendBundleSections(container, kind, seat, checkedSet);
  if (!container.children.length && BUNDLE_EMPTY_HINT[kind]) {
    container.innerHTML = BUNDLE_EMPTY_HINT[kind];
  }
}

// `autoSet` (optional) = names auto-INCLUDED for this session by `sessions:`
// scope. Such a row renders CHECKED + disabled + a dim `· auto` suffix so the
// forced injection is visible instead of a checkbox that lies (the spawn union
// re-adds it regardless of the persisted state). collect + the save reconcile
// exclude auto names so they're never written to the persisted record.
function renderAgentChecklist(container, enabledSet, autoSet = null, seat = null) {
  container.innerHTML = '';
  if (!agentLibCache.length && !hasBundleRows('agents', seat)) {
    container.innerHTML = BUNDLE_EMPTY_HINT.agents;
    return;
  }
  for (const a of agentLibCache) {
    const auto = !!(autoSet && autoSet.has(a.name));
    const row = document.createElement('label');
    row.className = 'agent-check';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = a.name;
    cb.checked = auto || enabledSet.has(a.name);
    if (auto) cb.disabled = true;
    const txt = document.createElement('span');
    txt.innerHTML = `<strong>${esc(a.name)}</strong>${a.description ? ' — ' + esc(a.description) : ''}${auto ? ' <span class="auto-flag">· auto</span>' : ''}`;
    row.appendChild(cb);
    row.appendChild(txt);
    container.appendChild(row);
  }
  appendBundleSections(container, 'agents', seat);
}
function collectAgentChecklist(container) {
  return Array.from(container.querySelectorAll('input[type="checkbox"]:checked:not(:disabled)')).map(cb => cb.value);
}

const BYPASS_GRANT_FLAG = '--dangerously-skip-permissions';
function mayGrantToggle(value, checked, cls = 'may-grant', text = 'may grant') {
  const wrap = document.createElement('span');
  wrap.className = 'may-grant-toggle';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.className = cls;
  cb.value = value;
  cb.checked = checked;
  const label = document.createElement('span');
  label.textContent = text;
  wrap.appendChild(cb);
  wrap.appendChild(label);
  wrap.addEventListener('click', (e) => {
    if (e.target === cb) return;
    e.preventDefault();
    cb.checked = !cb.checked;
  });
  return wrap;
}
function renderMayGrantFlags(container, flags) {
  const row = document.createElement('div');
  row.className = 'agent-check may-grant-flags-row';
  row.appendChild(mayGrantToggle(BYPASS_GRANT_FLAG, Array.isArray(flags) && flags.includes(BYPASS_GRANT_FLAG), 'may-grant-flags', 'may grant the Claude bypass flag (--dangerously-skip-permissions)'));
  container.appendChild(row);
}
function collectMayGrant(container, cls = 'may-grant') {
  return Array.from(container.querySelectorAll(`input.${cls}[type="checkbox"]:checked`)).map(cb => cb.value);
}
// Checked = this seat MAY run that registered command.
function renderExecChecklist(container, enabledSet, mayGrantSet = null) {
  container.innerHTML = '';
  if (!execLibCache.length) {
    container.innerHTML = '<span class="hint-text">No exec commands in library — register some via Library ▸ Exec Commands.</span>';
    return [];
  }
  for (const c of execLibCache) {
    const row = document.createElement('label');
    row.className = 'agent-check';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = c.name;
    cb.checked = enabledSet.has(c.name);
    const argv = (c.argv || []).join(' ');
    const txt = document.createElement('span');
    const detail = c.description || argv || (c.inProcess ? `in-process: ${c.inProcess}` : '');
    const owner = c.team ? ` <em>(team ${esc(c.team)})</em>` : '';
    txt.innerHTML = `<strong>${esc(c.name)}</strong>${owner}${detail ? ' — ' + esc(detail) : ''}`;
    row.appendChild(cb);
    row.appendChild(txt);
    if (mayGrantSet) row.appendChild(mayGrantToggle(c.name, mayGrantSet.has(c.name)));
    container.appendChild(row);
  }
  return execLibCache.map((c) => c.name);
}
function collectExecChecklist(container) {
  return Array.from(container.querySelectorAll('input[type="checkbox"]:checked:not(.may-grant):not(.may-grant-flags)')).map(cb => cb.value);
}

function mcpBadges(row, cli, ready) {
  const out = [];
  const platforms = row.entry && Array.isArray(row.entry.platforms) ? row.entry.platforms : null;
  if (cli && platforms && !platforms.includes(cli)) out.push(`not on ${cli}`);
  if (ready && Array.isArray(ready.missing) && ready.missing.length) out.push(`needs ${ready.missing.join(', ')}`);
  return out;
}
function renderMcpChecklist(container, enabledSet, { cli = null, readiness = {} } = {}) {
  container.innerHTML = '';
  const rows = mcpLibCache.filter((m) => m && m.name !== 'clodex');
  if (!rows.length) {
    container.innerHTML = '<span class="hint-text">No MCP servers in library — add or import some via Library ▸ MCP Servers….</span>';
    return [];
  }
  for (const m of rows) {
    const row = document.createElement('label');
    row.className = 'agent-check';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = m.name;
    cb.checked = enabledSet.has(m.name);
    const txt = document.createElement('span');
    const badges = mcpBadges(m, cli, readiness[m.name]);
    txt.innerHTML = `<strong>${esc(m.name)}</strong>${m.description ? ' — ' + esc(m.description) : ''}`
      + badges.map((b) => ` <span class="auto-flag mcp-badge">${esc(b)}</span>`).join('');
    row.appendChild(cb);
    row.appendChild(txt);
    container.appendChild(row);
  }
  return rows.map((m) => m.name);
}
function collectMcpChecklist(container) {
  return Array.from(container.querySelectorAll('input[type="checkbox"]:checked')).map(cb => cb.value);
}

// Polarity is INVERTED from exec's opt-in: checked = enabled, default ALL
// checked, because `intents` is opt-OUT (absent = everything on). `intentsList`
// is the raw persisted value, NOT a Set. Rendered off intentCatalogCache;
// refresh it (setIntentCatalogCache) before painting, like the exec registry.
//
// The semantics are INLINE rather than a call to intent-catalog's intentEnabled:
// that leaf would re-introduce the static require this seam exists to remove,
// and it answers TRUE for a plugin verb it has never heard of.
const LEGACY_INTENT_KEYS = { 'notify-user': 'shout' };
function intentRowChecked(row, intentsList) {
  if (!Array.isArray(intentsList)) return !row.privileged;
  if (intentsList.includes('*') && !row.privileged) return true;
  return intentsList.some((t) => (LEGACY_INTENT_KEYS[t] || t) === row.type);
}
function renderPluginChecklist(container, pluginsList) {
  container.innerHTML = '';
  if (!pluginCatalogCache.length) {
    container.innerHTML = '<span class="hint-text">No plugins loaded — enable some via Preferences ▸ Plugins.</span>';
    return;
  }
  const has = Array.isArray(pluginsList) ? new Set(pluginsList.map(String)) : null;
  for (const p of pluginCatalogCache) {
    const row = document.createElement('label');
    row.className = 'agent-check';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = p.id;
    cb.checked = has ? has.has(String(p.id)) : !!p.shipped;
    if (p.announce) row.dataset.tip = p.announce;
    const txt = document.createElement('span');
    txt.innerHTML = `<strong>${esc(p.name || p.id)}</strong>${p.announce ? ' — ' + esc(p.announce) : ''}`;
    row.appendChild(cb);
    row.appendChild(txt);
    container.appendChild(row);
  }
}
function collectPluginChecklist(container) {
  return Array.from(container.querySelectorAll('input[type="checkbox"]:checked')).map(cb => cb.value);
}

// The SHIPPED loaded plugins, which is the same set a seat with no list reaches
// (seatHasPlugin's absent case) — a new seat and a pre-upgrade one must start
// from the same place or the dialog hands out reach the gate then withholds.
// Not each manifest's `enabledByDefault`, which is agent-writable and would
// pre-tick a plugin the operator never enabled anywhere.
function defaultPluginTicks() {
  return pluginCatalogCache.filter((p) => p.shipped).map((p) => String(p.id));
}

// Core rows first and unchanged, then ONE `popover-subhead` per contributing
// plugin — an unticked plugin has no header and no rows at all. A SET, not the
// previous row: non-contiguous rows would draw a second header for one plugin.
function renderIntentChecklist(container, intentsList, mayGrantSet = null) {
  container.innerHTML = '';
  const nameOf = new Map(pluginCatalogCache.map((p) => [String(p.id), p.name || p.id]));
  const headed = new Set();
  for (const it of intentCatalogCache) {
    if (it.source && it.source !== 'core' && !headed.has(it.source)) {
      headed.add(it.source);
      const head = document.createElement('div');
      head.className = 'popover-subhead';
      head.textContent = nameOf.get(String(it.source)) || it.source;
      container.appendChild(head);
    }
    const row = document.createElement('label');
    row.className = 'agent-check';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = it.type;
    cb.checked = intentRowChecked(it, intentsList);
    const txt = document.createElement('span');
    txt.innerHTML = `<strong>${esc(it.label)}</strong>`;
    row.appendChild(cb);
    row.appendChild(txt);
    if (mayGrantSet && it.source && it.source !== 'core') row.appendChild(mayGrantToggle(it.type, mayGrantSet.has(it.type)));
    container.appendChild(row);
  }
}
// Thin DOM gatherer, and ONLY that: it returns the raw CHECKED SET, and the engine
// decides what that set means (`allowlistFromChecked`, called in session-args.js /
// the setIntents handler). The collapse used to happen here; it moved because only
// the engine knows the live row set — a renderer collapsing "all boxes checked" to
// null against a stale or plugin-less copy of the catalog would either drop a real
// grant or manufacture one (plugin plan MUST-FIX 3). `[]` (nothing checked) stays a
// real "everything gated" value on the wire.
function collectIntentChecklist(container) {
  return Array.from(container.querySelectorAll('input[type="checkbox"]:checked:not(.may-grant):not(.may-grant-flags)')).map(cb => cb.value);
}

// The built-in subagents the CLI injects into the roster — single-sourced in
// agents-util (the main process computes the same roster for the injected-skill
// subagent-ref check, so the list must not fork). See the definition there for
// the full rationale (per-turn description cost, deny = real roster trim).
const { BUILTIN_AGENTS } = require('../../agents-util');

// Checklist polarity matches tools/skills: checked = available, unchecked =
// denied. `deniedSet` is the persisted denyBuiltins list; collect returns the
// unchecked (denied) names.
function renderBuiltinChecklist(container, deniedSet) {
  container.innerHTML = '';
  for (const name of BUILTIN_AGENTS) {
    const row = document.createElement('label');
    row.className = 'agent-check';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = name;
    cb.checked = !deniedSet.has(name);
    const txt = document.createElement('span');
    txt.innerHTML = `<strong>${esc(name)}</strong>`;
    row.appendChild(cb);
    row.appendChild(txt);
    container.appendChild(row);
  }
  return [...BUILTIN_AGENTS];
}
function collectBuiltinChecklist(container) {
  return Array.from(container.querySelectorAll('input[type="checkbox"]:not(:checked)')).map(cb => cb.value);
}

// Bulk check/uncheck for a popover checklist. Skips :disabled rows (e.g. skills
// locked by a lower settings layer) so "Check all" never tries to re-enable
// something clodex can't actually toggle. `wireBulkToggles` hooks the
// data-bulk="all"/"none" buttons sitting above `listEl` to it.
function setChecklistAll(listEl, checked) {
  listEl.querySelectorAll('input[type="checkbox"]:not(:disabled):not(.may-grant):not(.may-grant-flags)').forEach(cb => { cb.checked = checked; });
}
function wireBulkToggles(popoverEl, listEl) {
  popoverEl.querySelectorAll('.popover-bulk [data-bulk]').forEach(btn => {
    btn.addEventListener('click', () => setChecklistAll(listEl, btn.dataset.bulk === 'all'));
  });
}

// `autoSet` (optional): same `sessions:`-scope auto-include semantics as
// renderAgentChecklist — a matched skill renders CHECKED + disabled + `· auto`.
function renderInjectChecklist(container, enabledSet, autoSet = null, seat = null) {
  container.innerHTML = '';
  if (!skillLibCache.length && !hasBundleRows('skills', seat)) {
    container.innerHTML = BUNDLE_EMPTY_HINT.skills;
    return;
  }
  for (const s of skillLibCache) {
    const auto = !!(autoSet && autoSet.has(s.name));
    const row = document.createElement('label');
    row.className = 'agent-check';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = s.name;
    cb.checked = auto || enabledSet.has(s.name);
    if (auto) cb.disabled = true;
    const txt = document.createElement('span');
    txt.innerHTML = `<strong>${esc(s.name)}</strong>${s.description ? ' — ' + esc(s.description) : ''}${auto ? ' <span class="auto-flag">· auto</span>' : ''}`;
    row.appendChild(cb);
    row.appendChild(txt);
    container.appendChild(row);
  }
  appendBundleSections(container, 'skills', seat);
}
function collectInjectChecklist(container) {
  return Array.from(container.querySelectorAll('input[type="checkbox"]:checked:not(:disabled)')).map(cb => cb.value);
}

// Mirror of renderSkillChecklist for tools. `disabledSet` is clodex's own
// layer-4 off list; `effective` (tool -> {value:'off', source, locked}) is the
// lower-layer permissions.deny state. A tool denied in a layer clodex doesn't
// own renders unchecked + read-only + labeled with provenance, unless the entry
// is `advisory` — the cwd's deny is then information about one directory the
// row is not bound to, so the row stays toggleable and the note is only a label.
function renderToolChecklist(container, disabledSet, effective) {
  effective = effective || {};
  container.innerHTML = '';
  const names = [...claudeToolsCache];
  if (!names.length) {
    container.innerHTML = '<span class="hint-text">No tool catalog available.</span>';
    return [];
  }
  for (const name of names) {
    const eff = effective[name];
    const lowerOff = !!(eff && eff.value === 'off');
    const clodexOff = disabledSet.has(name);
    const readonly = lowerOff && !(eff && eff.advisory);
    const row = document.createElement('label');
    row.className = 'agent-check' + (readonly ? ' skill-readonly' : '');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = name;
    cb.checked = !clodexOff && !readonly;
    if (readonly) cb.disabled = true;
    const txt = document.createElement('span');
    let note = '';
    if (lowerOff) note = eff.locked
      ? ' <span class="skill-src">denied by policy</span>'
      : ` <span class="skill-src">off via ${esc(eff.source)} settings</span>`;
    txt.innerHTML = `<strong>${esc(name)}</strong>${note}`;
    row.appendChild(cb);
    row.appendChild(txt);
    container.appendChild(row);
  }
  return names;
}
// Returns the UNCHECKED, toggleable tools (clodex's off list). A read-only row
// is owned by a lower settings layer / policy, not clodex, so it's excluded.
function collectToolChecklist(container) {
  return Array.from(container.querySelectorAll('input[type="checkbox"]:not(:checked):not(:disabled)')).map(cb => cb.value);
}

function renderToolAllowChecklist(container, allowedSet) {
  container.innerHTML = '';
  const names = [...claudeToolsCache];
  if (!names.length) {
    container.innerHTML = '<span class="hint-text">No tool catalog available.</span>';
    return;
  }
  for (const name of names) {
    const row = document.createElement('label');
    row.className = 'agent-check';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = name;
    cb.checked = !!(allowedSet && allowedSet.has(name));
    const txt = document.createElement('span');
    txt.innerHTML = `<strong>${esc(name)}</strong>`;
    row.appendChild(cb);
    row.appendChild(txt);
    container.appendChild(row);
  }
}

function collectToolAllowChecklist(container) {
  return Array.from(container.querySelectorAll('input[type="checkbox"]:checked')).map(cb => cb.value);
}

// A skill that's off in a lower layer (global/project/local
// settings) or locked by managed policy is rendered unchecked + disabled +
// labeled with provenance: clodex can't change it from its layer-4 file (a
// lower-layer off can only be re-enabled if SKILL_REENABLE_CONFIRMED, a managed
// lock never), so we show it honestly rather than as a silently-inert toggle.
// An `advisory` entry labels without disabling: it describes one cwd only.
function renderSkillChecklist(container, names, disabledSet, effective, opts) {
  effective = effective || {};
  opts = opts || {};
  const canReenable = !!opts.canReenable;
  const skillsLocked = !!opts.skillsLocked;
  // name -> source dir. These load only while the seat works under that dir, so
  // clodex's off list can't reach them: read-only, like a lower-layer off.
  const oos = new Map((opts.outOfScope || []).map((s) => [s.name, s.dir || null]));
  container.innerHTML = '';
  if (!names || !names.length) {
    container.innerHTML = '<span class="hint-text">No skills detected yet — they appear once the session has run a turn.</span>';
    return;
  }
  for (const name of names) {
    const eff = effective[name];
    const lowerOff = !!(eff && eff.value === 'off');
    const clodexOff = disabledSet.has(name);
    const outOfScope = oos.has(name);
    // Read-only when clodex's layer-4 write can't actually change it: a lower-
    // layer off we can't re-enable yet, a managed-policy lock, or a skill that
    // isn't loaded here at all.
    const advisory = !!(eff && eff.advisory);
    const readonly = skillsLocked || outOfScope || (lowerOff && !canReenable && !advisory);
    const row = document.createElement('label');
    row.className = 'agent-check' + (readonly ? ' skill-readonly' : '');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = name;
    cb.checked = !clodexOff && !(lowerOff && !advisory) && !outOfScope;
    if (readonly) cb.disabled = true;
    const txt = document.createElement('span');
    let note = '';
    if (skillsLocked) note = ' <span class="skill-src">locked by policy</span>';
    else if (lowerOff) note = ` <span class="skill-src">off via ${esc(eff.source)} settings</span>`;
    else if (outOfScope) {
      const dir = oos.get(name);
      note = dir
        ? ` <span class="skill-src">only under ${esc(dir)}</span>`
        : ' <span class="skill-src">not loaded here</span>';
    }
    txt.innerHTML = `<strong>${esc(name)}</strong>${note}`;
    row.appendChild(cb);
    row.appendChild(txt);
    container.appendChild(row);
  }
}
// Only collect toggleable rows: a disabled (read-only) checkbox is owned by a
// lower layer / policy, not by clodex, so it never enters clodex's off list.
function collectSkillChecklist(container) {
  return Array.from(container.querySelectorAll('input[type="checkbox"]:not(:checked):not(:disabled)')).map(cb => cb.value);
}

module.exports = {
  renderAppendChecklist, collectAppendChecklist, appendRepaintTicks, mergeUnrendered,
  renderAgentChecklist, collectAgentChecklist,
  bundleSectionsOf, repaintBundleSections,
  renderExecChecklist, collectExecChecklist, renderMayGrantFlags, collectMayGrant,
  renderMcpChecklist, collectMcpChecklist,
  renderIntentChecklist, collectIntentChecklist, intentRowChecked,
  renderPluginChecklist, collectPluginChecklist, defaultPluginTicks,
  renderBuiltinChecklist, collectBuiltinChecklist,
  renderInjectChecklist, collectInjectChecklist,
  renderToolChecklist, collectToolChecklist,
  renderToolAllowChecklist, collectToolAllowChecklist,
  renderSkillChecklist, collectSkillChecklist,
  setChecklistAll, wireBulkToggles,
  libraryPromptCache,
  setPromptLibCache, setAgentLibCache, setSkillLibCache, setExecLibCache, setMcpLibCache,
  setIntentCatalogCache,
  setPluginCatalogCache,
  getPluginCatalogCache,
  setClaudeToolsCache, toolListFor, setDefaultToolDenyCache,
  setDefaultSkillDenyCache, setDefaultBuiltinDenyCache,
  getPromptLibCache, getSkillLibCache, getDefaultToolDenyCache,
  getDefaultSkillDenyCache, getDefaultBuiltinDenyCache,
};
