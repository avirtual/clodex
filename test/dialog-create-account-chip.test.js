'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');

function fn(name) {
  const m = new RegExp(`^(async )?function ${name}\\(`, 'm').exec(src);
  assert.ok(m, `ENTER: ${name} was not found`);
  const end = src.indexOf('\n}\n', m.index);
  assert.ok(end > m.index, `ENTER: the end of ${name} was not found`);
  return src.slice(m.index, end + 2);
}

function harness(listedAccount) {
  const rows = new Map();
  const timers = [];
  const anything = new Proxy(function () {}, {
    get: (t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => '' : anything),
    apply: () => anything,
  });
  const chip = { textContent: '', dataset: {} };
  const known = {
    inputName: { value: 'seat-a' },
    collectFormConfig: () => ({ type: 'claude', cwd: '/proj', extraArgs: [] }),
    collectDialogEnv: () => null,
    capsFor: () => ({}),
    isAgentType: () => true,
    refreshNameValidity: () => ({ ok: true }),
    createInFlight: false,
    usesTeamRoot: () => false,
    currentPlacement: () => 'host',
    inputResume: { value: '' },
    inputFork: { checked: false },
    inputWorktree: null,
    teamToggle: null,
    applyCreateResult: () => true,
    toastableWarnings: () => [],
    ACCOUNT_DEFAULT: 'default',
    metaRefreshInFlight: false,
    metaRefreshQueued: null,
    sidebarMeta: new Map(),
    CSS: { escape: (s) => s },
    addSessionToSidebar: (name) => rows.set(name, { dataset: {}, querySelector: () => chip }),
    sessionList: { querySelector: (sel) => rows.get(/data-name="([^"]*)"/.exec(sel)[1]) || null },
    window: {
      api: new Proxy({
        createSession: async () => ({ ok: true, session: {} }),
        sidebarMeta: async () => ({ ok: true, meta: {} }),
        listSessions: async () => [{ name: 'seat-a', account: listedAccount }],
      }, { get: (t, k) => t[k] || (async () => ({})) }),
    },
    setInterval: (f) => timers.push(f),
    setTimeout: (f) => timers.push(f),
    console,
    String,
    Object,
    Array,
    Map,
    Promise,
  };
  const scope = new Proxy(known, {
    has: (t, k) => k !== '__body',
    get: (t, k) => (k === Symbol.unscopables ? undefined : k in t ? t[k] : anything),
  });
  const body = ['doCreate', 'refreshSidebarMeta', 'applyAccountChip'].map(fn).join('\n');
  const doCreate = new Function('__scope', `with (__scope) { return (() => { ${body}; return doCreate; })(); }`)(scope);
  return { doCreate, rows, chip, timers };
}

const settle = () => new Promise((r) => setImmediate(r));

for (const [listed, account, text] of [['work', 'work', 'work'], ['.claude-hand', '.claude-hand', '.claude-hand'], ['default', undefined, '']]) {
  test(`a dialog-created seat listed on ${listed} carries its account before any timer`, async () => {
    const h = harness(listed);
    await h.doCreate();
    await settle();
    assert.ok(h.rows.has('seat-a'), 'ENTER: the dialog create path added the row');
    assert.strictEqual(h.rows.get('seat-a').dataset.account, account);
    assert.strictEqual(h.chip.textContent, text);
  });
}
