'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const lib = require('../renderer/lib/team-roles');

const {
  rowFormValues, syncRowDirty, snapshotRowForm, confirmDiscardRoleEdits, DISCARD_ROLE_EDITS_PROMPT,
  buildSavePatch, DISPATCH_VALUES,
} = lib;

const POPOVER = fs.readFileSync(
  path.join(__dirname, '..', 'renderer/popovers/team-roles-popover.js'), 'utf-8');

function fakeClassList(initial) {
  const set = new Set(initial);
  return {
    add: (c) => set.add(c),
    remove: (c) => set.delete(c),
    contains: (c) => set.has(c),
    toggle: (c, on) => { if (on) set.add(c); else set.delete(c); return !!on; },
  };
}

function fakeRow({ fields = {}, dispatch = 'standing', readOnly = false } = {}) {
  const row = { classList: fakeClassList(readOnly ? ['team-role-row', 'read-only'] : ['team-role-row']) };
  const mk = (f, value) => ({
    value, dataset: { f },
    closest: (sel) => (sel === '[data-f]' ? mk.byName[f] : sel === '.team-role-row' ? row : null),
  });
  mk.byName = {};
  for (const [f, v] of Object.entries(fields)) mk.byName[f] = mk(f, v);
  const radios = DISPATCH_VALUES.map((v) => ({ value: v, checked: v === dispatch, dataset: { f: 'dispatch' } }));
  const save = { disabled: false, dataset: { act: 'save' } };
  row.querySelector = (sel) => {
    if (sel === 'button[data-act="save"]') return save;
    if (sel === 'input[data-f="dispatch"]:checked') return radios.find((r) => r.checked) || null;
    const m = /^\[data-f="([^"]+)"\]$/.exec(sel);
    if (m) return m[1] === 'dispatch' ? radios[0] : (mk.byName[m[1]] || null);
    throw new Error(`fake row: unhandled selector ${sel}`);
  };
  return { row, field: mk.byName, radios, save };
}

const HAND = { brief: 'implements', prompt: 'clodex-hand', account: '', template: 'clodex-hand-seat', cwd: '' };

function sliceBetween(src, start, end) {
  const a = src.indexOf(start);
  assert.ok(a >= 0, `ENTER: found ${JSON.stringify(start)}`);
  const b = src.indexOf(end, a + start.length);
  assert.ok(b >= 0, `ENTER: found ${JSON.stringify(end)} after it`);
  return src.slice(a, b + end.length);
}

function rowEditBlock() {
  const end = "  listEl.addEventListener('keydown'";
  return sliceBetween(POPOVER, '  const ROW_SAVE_EXEMPT_FIELDS', end).slice(0, -end.length);
}

function compileAfterMutation(env) {
  const body = sliceBetween(POPOVER, '  async function afterMutation(res, okMsg, name) {', '\n  }\n');
  const names = Object.keys(env);
  return new Function(...names, `${body}\nreturn afterMutation;`)(...names.map((n) => env[n]));
}

test('roles popover: a row\'s Save is disabled and unstyled until a field changes', () => {
  const { row, field, save } = fakeRow({ fields: HAND });
  snapshotRowForm(row);
  assert.strictEqual(save.disabled, true, 'a freshly rendered row has nothing to save');
  assert.strictEqual(row.classList.contains('dirty'), false);

  const handlers = {};
  const listEl = { addEventListener: (type, fn) => { handlers[type] = fn; } };
  const block = rowEditBlock();
  new Function('listEl', 'syncRowDirty', block)(listEl, syncRowDirty);
  assert.strictEqual(typeof handlers.change, 'function', 'the list listens for `change` (a <select> fires no `input` in every engine)');
  assert.strictEqual(typeof handlers.input, 'function', 'the list listens for `input` (typing in brief/cwd)');

  field.account.value = 'opsguru';
  handlers.change({ target: field.account });
  assert.strictEqual(row.classList.contains('dirty'), true, 'an account change marks the row dirty');
  assert.strictEqual(save.disabled, false, 'and enables its Save');

  field.account.value = '';
  handlers.change({ target: field.account });
  assert.strictEqual(row.classList.contains('dirty'), false, 'changing it back is clean again');
  assert.strictEqual(save.disabled, true);
});

test('roles popover: a lead-seat or trunk edit does not touch the row\'s Save', () => {
  const { row, save } = fakeRow({ fields: HAND });
  snapshotRowForm(row);
  row._saved = '{}';
  const handlers = {};
  const block = rowEditBlock();
  new Function('listEl', 'syncRowDirty', block)({ addEventListener: (t, fn) => { handlers[t] = fn; } }, syncRowDirty);
  for (const f of ['lead-seat', 'lead-pick', 'trunk', 'runner-peer', 'runner-hands', 'runner-gate']) {
    const inp = { dataset: { f }, value: 'x' };
    inp.closest = (sel) => (sel === '[data-f]' ? inp : row);
    handlers.input({ target: inp });
    handlers.change({ target: inp });
  }
  assert.strictEqual(save.disabled, true, 'the exempt fields pair with Set lead / Set trunk, not Save');
});

test('roles popover: a saved row is clean again; a refused save stays dirty', async () => {
  let current = fakeRow({ fields: HAND });
  snapshotRowForm(current.row);
  const replies = [{ ok: true }, { ok: false, error: 'x' }];
  const window = { api: { teamSetRole: async () => replies.shift() } };
  let status = null;
  const afterMutation = compileAfterMutation({
    setStatus: (m, warn) => { status = { m, warn: !!warn }; },
    formatBlockedBy: lib.formatBlockedBy,
    teamName: () => 'clodex',
    refresh: async () => {
      current = fakeRow({ fields: { ...HAND, account: 'opsguru' } });
      snapshotRowForm(current.row);
      return true;
    },
  });

  current.field.account.value = 'opsguru';
  syncRowDirty(current.row);
  assert.strictEqual(current.row.classList.contains('dirty'), true, 'ENTER: the edit made the row dirty');
  await afterMutation(await window.api.teamSetRole('clodex', 'hand', buildSavePatch(rowFormValues(current.row))), 'saved', 'clodex');
  assert.strictEqual(current.row.classList.contains('dirty'), false, 'a successful save rebuilds the row clean');
  assert.strictEqual(current.save.disabled, true, 'and its Save goes quiet');

  current.field.account.value = '';
  syncRowDirty(current.row);
  const before = current;
  await afterMutation(await window.api.teamSetRole('clodex', 'hand', buildSavePatch(rowFormValues(current.row))), 'saved', 'clodex');
  assert.strictEqual(current, before, 'a refused save does not rebuild the rows');
  assert.strictEqual(current.row.classList.contains('dirty'), true, 'a refused save leaves the row dirty');
  assert.strictEqual(current.save.disabled, false, 'with Save still enabled for a retry');
  assert.deepStrictEqual(status, { m: 'x', warn: true });

  assert.match(sliceBetween(POPOVER, '  function renderRows(manifest) {', '\n  }\n'), /snapshotRowForm\(el\);\n\s*listEl\.appendChild\(el\);/,
    'renderRows retakes each row\'s snapshot, which is what makes the post-save rebuild clean');
});

test('roles popover: the dirty check reads the same fields the save patch sends', () => {
  const branch = sliceBetween(POPOVER, "if (act === 'save') {", '} else if');
  assert.match(branch, /rowFormValues\(rowEl\)/, 'the save branch reads the form through rowFormValues');
  assert.ok(!branch.includes('[data-f='), 'no other [data-f=…] read remains in the save branch');

  const { row, radios } = fakeRow({ fields: { ...HAND, cwd: 'api' }, dispatch: 'worktree' });
  assert.ok(radios[0].value !== 'worktree', 'ENTER: the first segment is not the chosen one');
  assert.deepStrictEqual(rowFormValues(row), { ...HAND, cwd: 'api', dispatch: 'worktree', idleClear: '' },
    'dispatch is the CHECKED segment, not the first one a plain [data-f] lookup returns');
  const { row: bare } = fakeRow({ fields: { account: 'a' }, readOnly: true });
  assert.deepStrictEqual(rowFormValues(bare), { brief: '', prompt: '', template: '', dispatch: 'standing', cwd: '', account: 'a', idleClear: '' },
    'an absent field reads blank');
});

test('roles popover: closing with a dirty row asks before discarding', () => {
  const body = sliceBetween(POPOVER, '  function closeTeamRolesPopover() {', '\n  }\n');
  const make = (dirty, answer) => {
    const asked = [];
    const popover = { classList: fakeClassList([]), dataset: { name: 'clodex' } };
    const listEl = { querySelector: (sel) => (sel === '.team-role-row.dirty' && dirty ? {} : null) };
    const window = { confirm: (m) => { asked.push(m); return answer; } };
    const close = new Function('popover', 'listEl', 'window', 'confirmDiscardRoleEdits', `${body}\nreturn closeTeamRolesPopover;`)(
      popover, listEl, window, confirmDiscardRoleEdits);
    return { close, popover, asked };
  };

  const kept = make(true, false);
  assert.strictEqual(kept.close(), false);
  assert.strictEqual(kept.popover.classList.contains('hidden'), false, 'cancelling the confirm keeps the popover open');
  assert.deepStrictEqual(kept.asked, [DISCARD_ROLE_EDITS_PROMPT]);

  const discarded = make(true, true);
  assert.strictEqual(discarded.close(), true);
  assert.strictEqual(discarded.popover.classList.contains('hidden'), true);

  const clean = make(false, false);
  assert.strictEqual(clean.close(), true);
  assert.strictEqual(clean.popover.classList.contains('hidden'), true, 'a clean popover closes without asking');
  assert.deepStrictEqual(clean.asked, []);

  for (const re of [
    /getElementById\('team-roles-popover-close'\)\.addEventListener\('click', closeTeamRolesPopover\)/,
    /getElementById\('team-roles-popover-done'\)\.addEventListener\('click', closeTeamRolesPopover\)/,
    /if \(popover\.contains\(e\.target\)\) return;\n\s*closeTeamRolesPopover\(\);/,
    /e\.key === 'Escape' && !popover\.classList\.contains\('hidden'\)\) closeTeamRolesPopover\(\)/,
  ]) assert.match(POPOVER, re, '✕, Done, outside-mousedown and Escape all route through the guarded close');
  assert.match(sliceBetween(POPOVER, '  async function openTeamRolesPopover(name, anchorEl) {', '\n  }\n'),
    /^  async function openTeamRolesPopover\(name, anchorEl\) \{\n\s*if \(!popover\.classList\.contains\('hidden'\) && !confirmDiscardRoleEdits\(listEl, \(m\) => window\.confirm\(m\)\)\) return;\n/,
    're-opening over a dirty popover (right-click a team header, the Teams menu) asks before renderRows rebuilds the list');
  assert.ok(!/^\s*closeTeamRolesPopover\(\);/m.test(POPOVER.replace(/if \(popover\.contains\(e\.target\)\) return;\n\s*closeTeamRolesPopover\(\);/, '')),
    'a close that leads somewhere else (template editor, new-session dialog) must stop when the operator keeps their edits');
});

test('confirmDiscardRoleEdits: no dirty row, no question', () => {
  let asked = 0;
  assert.strictEqual(confirmDiscardRoleEdits({ querySelector: () => null }, () => { asked++; return false; }), true);
  assert.strictEqual(asked, 0);
  assert.strictEqual(confirmDiscardRoleEdits({ querySelector: () => ({}) }, () => true), true);
  assert.strictEqual(confirmDiscardRoleEdits({ querySelector: () => ({}) }, () => false), false);
});

test('syncRowDirty: a row never snapshotted is not dirty', () => {
  const { row, save } = fakeRow({ fields: HAND });
  assert.strictEqual(syncRowDirty(row), false);
  assert.strictEqual(save.disabled, true);
});

function fakeEl(tag) {
  const e = {
    tagName: tag, children: [], dataset: {}, listeners: {},
    appendChild(c) { this.children.push(c); return c; },
    append(...cs) { this.children.push(...cs); },
    addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); },
  };
  return e;
}

function descendants(el, tag) {
  const out = [];
  for (const c of el.children || []) {
    if (c.tagName === tag) out.push(c);
    out.push(...descendants(c, tag));
  }
  return out;
}

function renderReservedTemplate(rowKey, stored, templateRows) {
  const document = { createElement: fakeEl };
  const shared = {
    document, templateRows, teamName: () => 'box',
    templateOptionGroups: lib.templateOptionGroups, templateRowFor: lib.templateRowFor,
    reviewerTemplateOptionGroups: lib.reviewerTemplateOptionGroups, reservedRoleTemplate: lib.reservedRoleTemplate,
    platformBadge: () => fakeEl('span'), paintPlatformBadge: () => {},
    closeTeamRolesPopover: () => true, openTemplate: () => {},
  };
  const btcSrc = sliceBetween(POPOVER, '  function buildTemplateControl(', '\n    return { select, open, platform };\n  }\n');
  const btcNames = Object.keys(shared);
  shared.buildTemplateControl = new Function(...btcNames, `${btcSrc}\nreturn buildTemplateControl;`)(
    ...btcNames.map((n) => shared[n]));
  const start = "        {\n          const holder = body.querySelector('.team-role-ro-field[data-field=\"template\"]');";
  const armSrc = sliceBetween(POPOVER, start, '\n        // The lead ROLE stays locked').replace(/\n        \/\/ The lead ROLE stays locked$/, '');
  const holder = fakeEl('div');
  const body = { querySelector: (sel) => (sel === '.team-role-ro-field[data-field="template"]' ? holder : null) };
  const names = Object.keys(shared);
  new Function('row', 'body', ...names, armSrc)({ key: rowKey, template: stored }, body, ...names.map((n) => shared[n]));
  return holder;
}

const PICK_ROWS = [
  { name: 'clodex-team-reviewer', systemPromptFile: 'clodex-team-reviewer' },
  { name: 'clodex-team-hand', systemPromptFile: 'clodex-team-hand' },
  { name: 'codex-reviewer', systemPromptFile: 'clodex-team-reviewer-codex' },
  { name: 'box-reviewer', systemPromptFile: 'clodex-team-reviewer', team: 'box' },
  { name: 'box-hand', systemPromptFile: 'clodex-team-hand', team: 'box' },
  { name: 'far-reviewer', systemPromptFile: 'clodex-team-reviewer', team: 'far' },
  { name: 'plug-reviewer', systemPromptFile: 'clodex-team-reviewer', plugin: 'p' },
  { name: 'clodex-team-lead', systemPromptFile: 'clodex-team-lead' },
];

test('t1377: the reviewer row renders a template picker over reviewer templates only, team first; lead renders none', () => {
  const holder = renderReservedTemplate('reviewer', 'codex-reviewer', PICK_ROWS);
  const selects = descendants(holder, 'select');
  assert.strictEqual(selects.length, 1, 'the reviewer row carries one select');
  const select = selects[0];
  assert.strictEqual(select.dataset.f, 'template', 'it is the row\'s template field, so rowFormValues reads it');
  assert.deepStrictEqual(descendants(select, 'option').map((o) => o.value),
    ['box-reviewer', 'clodex-team-reviewer', 'codex-reviewer'],
    'exactly the reviewer-purpose rows: this team\'s first, then the library; no (none), no plugin, no other team');
  assert.strictEqual(select.value, 'codex-reviewer', 'the stored template is selected');

  const lead = renderReservedTemplate('lead', '', PICK_ROWS);
  assert.strictEqual(descendants(lead, 'select').length, 0, 'the lead row keeps its read-only template text');

  const { row, field, save } = fakeRow({ fields: { account: '' }, readOnly: true });
  field.template = select;
  select.closest = (sel) => (sel === '[data-f]' ? select : sel === '.team-role-row' ? row : null);
  const q = row.querySelector;
  row.querySelector = (sel) => (sel === '[data-f="template"]' ? select : q(sel));
  snapshotRowForm(row);
  assert.strictEqual(save.disabled, true, 'ENTER: a freshly rendered reviewer row has nothing to save');
  const handlers = {};
  new Function('listEl', 'syncRowDirty', rowEditBlock())({ addEventListener: (t, fn) => { handlers[t] = fn; } }, syncRowDirty);
  select.value = 'box-reviewer';
  handlers.change({ target: select });
  assert.strictEqual(save.disabled, false, 'picking another reviewer template lights Save');
});

function compileSaveArm() {
  const arm = sliceBetween(POPOVER, "    if (act === 'save') {", "    } else if (act === 'rename') {")
    .replace(/    \} else if \(act === 'rename'\) \{$/, '    }');
  return new Function('rowEl', 'role', 'name', 'act', 'window', 'afterMutation', 'rowFormValues', 'buildSavePatch',
    `return (async () => {\n${arm}\n})();`);
}

async function saveReviewer({ account, template }, shown) {
  const { row, field } = fakeRow({ fields: { account: shown.account, template: shown.template }, readOnly: true });
  snapshotRowForm(row);
  field.account.value = account;
  field.template.value = template;
  const sent = [];
  const window = { api: { teamSetRole: async (...a) => { sent.push(a); return { ok: true }; } } };
  await compileSaveArm()(row, 'reviewer', 'box', 'save', window, async () => {}, rowFormValues, buildSavePatch);
  assert.strictEqual(sent.length, 1, 'ENTER: the save arm called teamSetRole once');
  return sent[0][2];
}

test('t1377 r1: a reviewer save sends `template` only when the operator changed the pick', async () => {
  const shown = { account: '', template: 'clodex-team-reviewer' };
  assert.deepStrictEqual(await saveReviewer({ account: 'work', template: 'clodex-team-reviewer' }, shown), { account: 'work' },
    'an account-only save is {account} alone — the displayed default must not be written as an explicit template');
  assert.deepStrictEqual(await saveReviewer({ account: 'work', template: 'box-reviewer' }, shown),
    { account: 'work', template: 'box-reviewer' }, 'a changed pick is sent');
  assert.deepStrictEqual(await saveReviewer({ account: 'work', template: 'reviewer' }, { account: '', template: 'reviewer' }),
    { account: 'work' }, 'an unchanged non-reviewer stored template never rides an account save into the purpose refusal');
});

function compileListClick({ dirty, answer, teamName, teamGet }) {
  const body = sliceBetween(POPOVER, "  listEl.addEventListener('click', async (e) => {", '\n  });\n');
  const asked = [];
  const rendered = [];
  let handler = null;
  const listEl = {
    addEventListener: (type, fn) => { if (type === 'click') handler = fn; },
    querySelector: (sel) => (sel === '.team-role-row.dirty' && dirty ? {} : null),
  };
  const window = { confirm: (m) => { asked.push(m); return answer; }, api: { teamGet } };
  new Function('listEl', 'window', 'teamName', 'renderRows', 'confirmDiscardRoleEdits', `let expandedRole = 'hand';\n${body}`)(
    listEl, window, teamName, (t) => rendered.push(t), confirmDiscardRoleEdits);
  const fire = (act) => handler({
    target: { closest: () => ({ dataset: { act }, closest: () => ({ dataset: { role: 'hand' } }) }) },
  });
  return { fire, asked, rendered };
}

test('roles popover: collapsing or switching a dirty row asks before re-rendering the list', async () => {
  const kept = compileListClick({ dirty: true, answer: false, teamName: () => 'clodex', teamGet: async () => ({ ok: true, team: {} }) });
  await kept.fire('disclose');
  assert.deepStrictEqual(kept.asked, [DISCARD_ROLE_EDITS_PROMPT]);
  assert.strictEqual(kept.rendered.length, 0, 'keeping the edits leaves the list alone');

  const clean = compileListClick({ dirty: false, answer: false, teamName: () => 'clodex', teamGet: async () => ({ ok: true, team: {} }) });
  await clean.fire('disclose');
  assert.deepStrictEqual(clean.asked, []);
  assert.strictEqual(clean.rendered.length, 1, 'ENTER: a clean list re-renders without asking');

  for (const act of ['set-lead', 'set-trunk', 'set-runner-peer', 'set-runner-hands', 'set-runner-gate', 'rename', 'remove', 'readd']) {
    const rig = compileListClick({ dirty: true, answer: false, teamName: () => 'clodex', teamGet: async () => ({ ok: true, team: {} }) });
    await rig.fire(act);
    assert.deepStrictEqual(rig.asked, [DISCARD_ROLE_EDITS_PROMPT], `${act} asks first`);
  }
  const guard = 'if (!confirmDiscardRoleEdits(listEl, (m) => window.confirm(m))) return;';
  for (const head of [
    "  addBtn.addEventListener('click', async () => {",
    "  watchdogSet.addEventListener('click', async () => {",
    "  watchdogClear.addEventListener('click', async () => {",
    "      confirm.addEventListener('click', async () => {",
  ]) {
    const at = POPOVER.indexOf(head);
    assert.ok(at >= 0, `ENTER: found ${head.trim()}`);
    assert.ok(POPOVER.slice(at, at + 200).includes(guard), `${head.trim()} asks before its re-render`);
  }
});

function compileLeadExecChange({ dirty, answer }) {
  const body = sliceBetween(POPOVER, "  leadExecInput.addEventListener('change', async () => {", '\n  });\n');
  const asked = [];
  const sent = [];
  const mutated = [];
  let handler = null;
  const leadExecInput = { checked: true, addEventListener: (type, fn) => { if (type === 'change') handler = fn; } };
  const listEl = { querySelector: (sel) => (sel === '.team-role-row.dirty' && dirty ? {} : null) };
  const window = {
    confirm: (m) => { asked.push(m); return answer; },
    api: { teamSetLeadExecGrants: async (...a) => { sent.push(a); return { ok: true }; } },
  };
  new Function('leadExecInput', 'listEl', 'window', 'teamName', 'afterMutation', 'confirmDiscardRoleEdits', body)(
    leadExecInput, listEl, window, () => 'clodex', async (...a) => { mutated.push(a); }, confirmDiscardRoleEdits);
  return { fire: () => handler(), leadExecInput, asked, sent, mutated };
}

test('roles popover: ticking the lead-exec box over a dirty row asks first; declining reverts the box and sends nothing', async () => {
  const kept = compileLeadExecChange({ dirty: true, answer: false });
  await kept.fire();
  assert.deepStrictEqual(kept.asked, [DISCARD_ROLE_EDITS_PROMPT]);
  assert.deepStrictEqual(kept.sent, []);
  assert.deepStrictEqual(kept.mutated, []);
  assert.strictEqual(kept.leadExecInput.checked, false, 'the box is reverted');

  const discard = compileLeadExecChange({ dirty: true, answer: true });
  await discard.fire();
  assert.deepStrictEqual(discard.sent, [['clodex', true]], 'ENTER: discarding the edits sends the setting');
  assert.strictEqual(discard.mutated.length, 1);

  const clean = compileLeadExecChange({ dirty: false, answer: false });
  await clean.fire();
  assert.deepStrictEqual(clean.asked, []);
  assert.deepStrictEqual(clean.sent, [['clodex', true]], 'ENTER: a clean list sends without asking');
});

test('roles popover: a disclose whose teamGet resolves after the popover re-bound to another team does not render', async () => {
  let bound = 'team-a';
  let resolve;
  const rig = compileListClick({ dirty: false, answer: true, teamName: () => bound, teamGet: () => new Promise((r) => { resolve = r; }) });
  const done = rig.fire('disclose');
  bound = 'team-b';
  resolve({ ok: true, team: { name: 'team-a' } });
  await done;
  assert.strictEqual(rig.rendered.length, 0);
});

test('roles popover: a mutation that lands after the popover closed does not refresh a null team', async () => {
  const refreshed = [];
  const afterMutation = compileAfterMutation({
    setStatus: () => {}, formatBlockedBy: lib.formatBlockedBy, teamName: () => null,
    refresh: async (n) => { refreshed.push(n); return true; },
  });
  await afterMutation({ ok: true }, 'ok', 'clodex');
  assert.deepStrictEqual(refreshed, []);
});

test('roles popover: a mutation that lands after the popover re-bound to another team neither reports nor refreshes there', async () => {
  const refreshed = [];
  const status = [];
  const afterMutation = compileAfterMutation({
    setStatus: (m) => status.push(m), formatBlockedBy: lib.formatBlockedBy, teamName: () => 'team-b',
    refresh: async (n) => { refreshed.push(n); return true; },
  });
  await afterMutation({ ok: true }, 'role "x" added', 'team-a');
  assert.deepStrictEqual(status, []);
  assert.deepStrictEqual(refreshed, []);
  await afterMutation({ ok: true }, 'role "x" added', 'team-b');
  assert.deepStrictEqual(refreshed, ['team-b'], 'ENTER: a mutation on the bound team still refreshes it');
});

function compileOpen(overrides = {}, { realRefresh = false } = {}) {
  const openBody = sliceBetween(POPOVER, '  async function openTeamRolesPopover(name, anchorEl) {', '\n  }\n');
  const refreshBody = realRefresh ? sliceBetween(POPOVER, '  async function refresh(teamName, isCurrent = () => popover.dataset.name === teamName) {', '\n  }\n') : '';
  const noop = () => {};
  const statusEl = { textContent: '' };
  const env = {
    popover: { classList: fakeClassList(['hidden']), dataset: { name: '' }, style: {}, offsetWidth: 300, offsetHeight: 200 },
    listEl: { querySelector: () => null, replaceChildren: noop },
    window: { confirm: () => true, innerWidth: 1200, innerHeight: 900, api: {} }, confirmDiscardRoleEdits,
    statusEl, setStatus: (m) => { statusEl.textContent = m || ''; }, nameEl: { textContent: '' },
    helpPanel: { classList: fakeClassList([]) }, resetDrag: noop,
    populatePromptOptions: async () => noop, populateTemplateOptions: async () => noop, populateAccountOptions: async () => noop,
    paintAccountSelect: noop, addAccount: {}, addPrompt: {}, console: { error: noop }, setAddPanel: noop, closeGatherPanel: noop,
    watchdogSection: { classList: fakeClassList([]) }, settingsBtn: { setAttribute: noop },
    refresh: async () => true, anchorRect: () => ({ left: 40, bottom: 100 }),
    currentRoot: '', renderRows: noop, watchdogInput: {}, leadExecInput: {}, leadExecRow: { classList: fakeClassList([]) }, formatDuration: String,
    loadPreflight: async () => noop, loadStockRoles: async () => noop, loadActivity: async () => noop,
    loadUses: async () => noop, loadLeadSeats: async () => noop, loadTrunk: async () => noop, loadRunner: async () => noop,
    ...overrides,
  };
  if (realRefresh) delete env.refresh;
  const names = Object.keys(env);
  const open = new Function(...names, `let expandedRole = null;\nlet openSeq = 0;\n${refreshBody}\n${openBody}\nreturn openTeamRolesPopover;`)(...names.map((n) => env[n]));
  return { open, env };
}

test('roles popover: a re-open whose refresh fails hides the popover instead of leaving the previous team on screen', async () => {
  for (const refresh of [async () => false, async () => { throw new Error('ipc timeout'); }]) {
    const { open, env } = compileOpen({ refresh });
    env.popover.classList.remove('hidden');
    env.popover.dataset.name = 'team-a';
    await open('no-such-team', null);
    assert.strictEqual(env.popover.dataset.name, '');
    assert.strictEqual(env.popover.classList.contains('hidden'), true);
  }
});

test('roles popover: an open shows and places the popover before any load answers, from the anchor read at click time', () => {
  const order = [];
  const { open, env } = compileOpen({
    anchorRect: () => { order.push('anchorRect'); return { left: 40, bottom: 100 }; },
    populatePromptOptions: () => { order.push('first load'); return new Promise(() => {}); },
    refresh: () => new Promise(() => {}),
  });
  open('clodex', {});
  assert.deepStrictEqual(order, ['anchorRect', 'first load']);
  assert.strictEqual(env.popover.classList.contains('hidden'), false, 'visible while the loads are still out');
  assert.strictEqual(env.popover.style.left, '40px');
  assert.strictEqual(env.popover.style.top, '106px');
  assert.strictEqual(env.statusEl.textContent, 'loading…');
  assert.strictEqual(env.popover.dataset.name, 'clodex');
});

test('roles popover: an open overtaken by a newer one renders and applies nothing when its loads land last', async () => {
  for (const lateA of [{ ok: true, team: { name: 'team-a', roles: {} } }, { ok: false, error: 'gone' }]) {
    const gets = {};
    const rendered = [];
    const applied = [];
    const optionsApplied = [];
    const { open, env } = compileOpen({
      renderRows: (team) => rendered.push(team.name),
      loadPreflight: async (n) => () => applied.push(n),
      populatePromptOptions: async (n) => () => optionsApplied.push(n),
    }, { realRefresh: true });
    env.window.api.teamGet = (n) => new Promise((resolve) => { gets[n] = resolve; });
    const a = open('team-a', {});
    await new Promise(setImmediate);
    assert.ok(gets['team-a'], 'ENTER: the first open is waiting on its team read');
    const b = open('team-b', {});
    await new Promise(setImmediate);
    gets['team-b']({ ok: true, team: { name: 'team-b', roles: {} } });
    await b;
    gets['team-a'](lateA);
    await a;
    assert.strictEqual(env.popover.dataset.name, 'team-b');
    assert.strictEqual(env.nameEl.textContent, 'team-b');
    assert.deepStrictEqual(rendered, ['team-b']);
    assert.deepStrictEqual(applied, ['team-b']);
    assert.deepStrictEqual(optionsApplied, ['team-a', 'team-b'], 'each open stores its pickers while it is still the latest');
    assert.strictEqual(env.popover.classList.contains('hidden'), false, 'the stale open leaves the newer one on screen');
    assert.strictEqual(env.statusEl.textContent, '');
  }
});

test('roles popover: an open overtaken while its pickers load never stores them nor reads its team', async () => {
  const gets = {};
  const optionsApplied = [];
  let releaseA;
  const { open, env } = compileOpen({
    populatePromptOptions: (n) => (n === 'team-a'
      ? new Promise((resolve) => { releaseA = () => resolve(() => optionsApplied.push(n)); })
      : Promise.resolve(() => optionsApplied.push(n))),
  }, { realRefresh: true });
  env.window.api.teamGet = (n) => new Promise((resolve) => {
    gets[n] = resolve;
    resolve({ ok: true, team: { name: n, roles: {} } });
  });
  const a = open('team-a', {});
  const b = open('team-b', {});
  await b;
  releaseA();
  await a;
  assert.deepStrictEqual(optionsApplied, ['team-b']);
  assert.strictEqual(gets['team-a'], undefined, 'the stale open stops before refresh');
  assert.ok(gets['team-b'], 'ENTER: the newer open read its team');
  assert.strictEqual(env.popover.dataset.name, 'team-b');
});
