'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { registerIpcHandlers } = require('../ipc-handlers');

const rendererSrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');

function extract(re, what) {
  const m = re.exec(rendererSrc);
  assert.ok(m, `ENTER: ${what} was not found in renderer.js`);
  return m[1];
}

const fnSrc = (name) => extract(new RegExp(`\\n((?:async )?function ${name}\\([\\s\\S]*?\\n\\})\\n`), name);

function run(env, body) {
  const names = Object.keys(env);
  return new Function(...names, body)(...names.map((n) => env[n]));
}

test('templates:exportFromSession names the env keys it left out, never a value', () => {
  const handlers = {};
  let saved = null;
  const env = { CLODEX_SPAWNER_HINT: 'off', NOT_ALLOWED_KEY: 'secret-value', CLODENT_HOME: 7 };
  const deps = new Proxy({
    handle: (ch, fn) => { handlers[ch] = fn; }, on: () => {},
    persistence: { get: () => ({ name: 's', type: 'claude', env }) },
    templates: { saveByName: (t) => { saved = t; }, list: () => [] },
  }, { get(t, k) { return k in t ? t[k] : () => () => {}; } });
  registerIpcHandlers(deps);
  const res = handlers['templates:exportFromSession']({}, 's', 'tpl');
  assert.deepStrictEqual(Object.keys(saved.env), ['CLODEX_SPAWNER_HINT'], 'ENTER: the export filtered the env');
  assert.deepStrictEqual([res.ok, res.leftOut], [true, ['NOT_ALLOWED_KEY', 'CLODENT_HOME']]);
  assert.strictEqual(JSON.stringify(res).includes('secret-value'), false);
});

async function exportCase(reply) {
  const arm = extract(/\n    case 'exportTemplate': (\{\n[\s\S]*?\n      break;\n    \})\n/, 'the exportTemplate arm');
  const toasts = [];
  const alerts = [];
  run({
    name: 's',
    promptText: async () => 'tpl',
    alert: (m) => alerts.push(m),
    showToast: (m) => toasts.push(m),
    window: { api: { exportTemplate: async () => reply } },
  }, `switch (0) { case 0: ${arm} }`);
  await new Promise((r) => setImmediate(r));
  return { toasts, alerts };
}

test('Export as Template confirms the save and lists the keys left out', async () => {
  assert.deepStrictEqual(await exportCase({ ok: true, leftOut: [] }), { toasts: ['Template "tpl" saved.'], alerts: [] });
  assert.deepStrictEqual(await exportCase({ ok: true, leftOut: ['A', 'B'] }),
    { toasts: ['Template "tpl" saved. Env keys left out (not allowed in a template): A, B.'], alerts: [] });
  assert.deepStrictEqual(await exportCase({ ok: false, error: 'nope' }),
    { toasts: [], alerts: ['Export as template failed: nope'] });
});

test('the empty pane names sleeping or archived rows, and only then', () => {
  let dormant = false;
  const title = {};
  const hint = {};
  const paint = run({
    sessionList: { querySelector: (sel) => { assert.strictEqual(sel, '.session-item.archived, .session-item.exited, .session-item.failed'); return dormant ? {} : null; } },
    emptyState: { querySelectorAll: () => [title, hint] },
  }, `${fnSrc('paintEmptyState')}\nreturn paintEmptyState;`);
  paint();
  assert.deepStrictEqual([title.textContent, hint.innerHTML], ['No sessions yet', 'Click <strong>+</strong> to create one']);
  dormant = true;
  paint();
  assert.deepStrictEqual([title.textContent, hint.innerHTML],
    ['No session is open', 'Click a row in the sidebar to wake or resume it, or <strong>+</strong> to create one']);
  assert.match(fnSrc('refreshSidebarView'), /\n  paintEmptyState\(\);\n/);
});

test('a repaint while the sidebar is held repaints the empty pane first', () => {
  const calls = [];
  const paint = run({
    paintEmptyState: () => calls.push('empty'),
    sessionList: { querySelectorAll: () => { calls.push('rows'); return []; } },
    rowsToReveal: () => [],
    rowPasses: () => true,
  }, `${fnSrc('paintSidebarRows')}\nreturn paintSidebarRows;`);
  paint();
  assert.deepStrictEqual(calls, ['empty', 'rows']);
});

test('a picked template says so in the Mode hint; a hand edit does not', async () => {
  const hints = extract(/\n(const MODE_HINTS = \{[\s\S]*?\n\};)\n/, 'MODE_HINTS');
  const picker = extract(/\n(inputTemplate\.addEventListener\('change'[\s\S]*?setModeSelect\('custom'\);\n(?:  if \(modeHint\)[^\n]*\n)?)/, 'the template picker head');
  const modeHint = { textContent: '' };
  let pick = null;
  const setModeSelect = run({
    inputMode: { value: '', querySelector: () => null },
    modeHint,
    advancedSection: null,
    inputTemplate: { value: 'id1', addEventListener: (_e, fn) => { pick = fn; } },
    window: { api: { listTemplates: async () => [{ id: 'id1' }] } },
    cwdFromTemplate: async () => ({}),
    showToast() {},
    formPersistedOf: () => ({}),
  }, `let formPersisted, formRendered;\n${hints}\n${fnSrc('setModeSelect')}\n${picker}});\nreturn setModeSelect;`);
  setModeSelect('custom');
  assert.strictEqual(modeHint.textContent, 'These fields were set by hand. Open Advanced to see them.');
  await pick();
  assert.strictEqual(modeHint.textContent, 'These fields come from the template you picked. Open Advanced to see them.');
});

test('a popover restart does nothing for a seat that is asleep', async () => {
  const calls = [];
  const toasts = [];
  const row = { dataset: { asleep: '1' } };
  const archivingSessions = new Map();
  const restartOrFailRow = run({
    archivingSessions,
    showToast: (msg, opts) => toasts.push([msg, opts]),
    sessionList: { querySelector: () => row },
    CSS: { escape: (s) => s },
    window: { api: { restartSession: async (n) => { calls.push(n); return { ok: true }; } } },
    rowSnapshot: () => ({}),
  }, `${fnSrc('restartOrFailRow')}\nreturn restartOrFailRow;`);
  assert.deepStrictEqual(await restartOrFailRow('s'), { ok: true, restarted: false, asleep: true });
  assert.deepStrictEqual(calls, []);
  const said = ['s is asleep, so it was not restarted. Wake it first.', { duration: 10000, name: 's' }];
  assert.deepStrictEqual(toasts, [said]);
  delete row.dataset.asleep;
  archivingSessions.set('s', { asleepAt: 1 });
  assert.deepStrictEqual(await restartOrFailRow('s'), { ok: true, restarted: false, asleep: true });
  assert.deepStrictEqual([calls, toasts], [[], [said, said]]);
  archivingSessions.set('s', {});
  await restartOrFailRow('s');
  assert.deepStrictEqual(calls, ['s']);
  assert.match(fnSrc('addArchivedSessionToSidebar'), /\n  if \(entry\.asleepAt && !entry\.movedTo\) item\.dataset\.asleep = '1';\n/);
});

test('app start with only archived seats paints the pane before the sidebar meta is read', async () => {
  const restore = extract(/\n\((async function restoreSessions\(\) \{[\s\S]*?\n\})\)\(\);\n/, 'restoreSessions');
  const rows = [];
  const title = {};
  const atInit = [];
  const restoreSessions = run({
    terminalWebglReady: null,
    window: { api: { restoreSessions: async () => [{ name: 'a', archived: true }], getSidebarView: async () => ({ ok: false }) } },
    markSeatIo() {},
    addArchivedSessionToSidebar: (e) => rows.push(e),
    sessionList: { querySelector: () => rows[0] || null },
    emptyState: { querySelectorAll: () => [title, {}] },
    sessions: new Map(),
    initSidebarView: () => atInit.push(title.textContent),
    document: { body: { classList: { add() {} } } },
  }, `${fnSrc('paintEmptyState')}\nreturn ${restore};`);
  await restoreSessions();
  assert.strictEqual(rows.length, 1, 'ENTER: the archived row was added');
  assert.deepStrictEqual(atInit, ['No session is open']);
});

test('forgetting a failed row repaints the sidebar and the empty pane', () => {
  assert.match(fnSrc('addFailedSessionToSidebar'), /\n      item\.remove\(\);\n      refreshSidebarView\(\);\n/);
});

test('an args save on an asleep seat says when the change applies', () => {
  const tail = extract(/\n  (if \(res\.restarted\) \{\n    if \(source\) [\s\S]*?\n  \})\n\}\);\n/, 'the args-save restart tail');
  const toasts = [];
  run({
    res: { ok: true, asleep: true }, restart: true, source: null, name: 's', snap: {},
    showToast: (msg, opts) => toasts.push([msg, opts]),
  }, tail);
  assert.deepStrictEqual(toasts, [['Saved. This seat is asleep; the change applies when it next wakes.', { duration: 10000, name: 's' }]]);
});
