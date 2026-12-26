'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpRoot, mkTmpDirIn } = require('./lib/tmp-roots');
const { recordingCtx } = require('./lib/menubar-ctx');
const { buildMenus, buildPluginsMenu } = require('../renderer/web/menubar');
const { wirescopeEnvGate } = require('../wirescope-supervisor');
const { headlessSpec } = require('../scripts/scratch-host');
const desktop = require('../scripts/renderer-smoke.js').SURFACES;
const { SURFACES, WEB_EXCLUSIONS, ALLOWED_CONSOLE_ERRORS, outsideFolder, nodeExtras, pageFailure, noVerdictLine } = require('../scripts/web-smoke.js');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const DESKTOP = [
  'New Session', 'Sandbox', 'Peers', 'Operator Clients', 'Discovery', 'Plugins', 'Create Team', 'Test Box Activity',
  'Preferences', 'Help', 'Messages', 'Assistant Settings', 'Assistant Settings from Preferences',
];
const WEB = [
  ['New Session', 'request-open-new-dialog', 'File', 'New Session…'],
  ['Sandbox', 'request-open-sandbox-dialog', 'Window', 'Manage Clodex Sandboxes…'],
  ['Peers', 'request-open-peers-dialog', 'Window', 'Manage Peered Clodexes…'],
  ['Discovery', 'request-open-discovery', 'File', 'Discover Sessions…'],
  ['Plugins', 'request-open-plugins-dialog', 'Plugins', 'Manage Plugins…'],
  ['Create Team', 'request-open-team-create', 'Teams', 'Create Team…'],
  ['Test Box Activity', 'request-open-test-activity', 'Window', 'Test Box Activity…'],
  ['Preferences', 'request-open-preferences', 'File', 'Preferences…'],
  ['Help', 'request-open-help', 'Help', 'Clodex Help'],
  ['Messages', 'request-open-messages', 'File', 'Messages…'],
];
const EXCLUDED = ['Operator Clients', 'Assistant Settings', 'Assistant Settings from Preferences'];

test('the desktop list, the web list and the web exclusions are the ones written here', () => {
  assert.deepStrictEqual(desktop.map((s) => s.name), DESKTOP);
  assert.deepStrictEqual(SURFACES.map((s) => [s.name, s.channel, ...s.menu]), WEB);
  assert.deepStrictEqual(Object.keys(WEB_EXCLUSIONS), EXCLUDED);
});

test('every desktop surface is opened on the web page or excluded with a reason, never both', () => {
  const opened = new Set(SURFACES.map((s) => s.name));
  assert.ok(desktop.length === 13 && opened.has('Preferences'), 'ENTER: both lists were read');
  for (const { name } of desktop) {
    const reason = WEB_EXCLUSIONS[name];
    assert.ok(opened.has(name) !== (typeof reason === 'string' && reason.trim().length > 0),
      `${name}: must be in exactly one of SURFACES or WEB_EXCLUSIONS (with a reason)`);
  }
  const known = new Set(desktop.map((s) => s.name));
  for (const name of [...opened, ...Object.keys(WEB_EXCLUSIONS)]) assert.ok(known.has(name), `${name} is no desktop surface`);
});

test('a web surface has the root and the close control of its desktop twin', () => {
  const twins = new Map(desktop.map((s) => [s.name, [s.root, s.close]]));
  assert.strictEqual(SURFACES.length, 10, 'ENTER: the web list was read');
  for (const s of SURFACES) assert.deepStrictEqual([s.root, s.close], twins.get(s.name), s.name);
});

test('each menu entry the smoke picks fires the channel its row names', async () => {
  const { ctx, rec } = recordingCtx();
  ctx.api.suiteRunnerActivity = async () => ({ enabled: true, snapshot: null });
  ctx.pluginStatus = async () => ({ ok: true, plugins: [{ id: 'p', name: 'P', enabled: true }], problems: [] });
  const menus = [...buildMenus(ctx), buildPluginsMenu(await ctx.pluginStatus(), ctx)];
  const fired = [];
  for (const [name, , top, label] of WEB) {
    const row = (await menus.find((m) => m.label === top).items()).find((r) => r.label === label);
    assert.ok(row && row.run, `${top} ▸ ${label} is an entry of the web menu bar`);
    rec.emits.length = 0;
    row.run();
    fired.push([name, ...rec.emits.map((e) => e[0])]);
  }
  assert.deepStrictEqual(fired, WEB.map(([name, channel]) => [name, channel]));
});

test('no web menu entry opens an excluded surface', async () => {
  const { ctx, rec } = recordingCtx();
  ctx.api.suiteRunnerActivity = async () => ({ enabled: true, snapshot: null });
  ctx.api.helpIndex = async () => ({ ok: true, sections: [{ title: 'Guide', pages: [{ title: 'First', name: 'first' }] }] });
  ctx.pluginStatus = async () => ({ ok: true, plugins: [{ id: 'p', name: 'P', enabled: true }], problems: [] });
  ctx.teamNames = async () => ({ names: ['shop'] });
  ctx.teamGet = async () => ({ ok: true });
  ctx.teamDeleteCheck = async (name) => ({ ok: false, error: `checked ${name}` });
  const boxes = [];
  ctx.messageBox = async (opts) => { boxes.push(opts.detail); return 0; };
  const labels = [];
  const walk = async (rows) => {
    for (const r of rows) {
      if (r.label) labels.push(r.label);
      if (r.run) await r.run();
      if (r.submenu) await walk(await r.submenu());
    }
  };
  for (const m of [...buildMenus(ctx), buildPluginsMenu(await ctx.pluginStatus(), ctx)]) await walk(await m.items());
  await new Promise((r) => setImmediate(r));
  const channels = rec.emits.map((e) => e[0]);
  assert.ok(channels.includes('request-open-new-dialog'), 'ENTER: the web rows were run');
  assert.ok(channels.includes('request-open-plugins-dialog'), 'ENTER: the Plugins menu was run');
  assert.ok(channels.includes('request-open-test-activity'), 'ENTER: the Test Box Activity row was run');
  assert.ok(rec.emits.some((e) => e[0] === 'request-open-team-roles' && e[1] === 'shop'), 'ENTER: the team row was run');
  assert.deepStrictEqual(boxes, ['checked shop'], 'ENTER: the Delete Team submenu was run');
  assert.ok(rec.emits.some((e) => e[0] === 'request-open-help' && e[1] === 'first'), 'ENTER: the Help submenu was run');
  assert.ok(!channels.includes('request-open-operator-clients'), 'no row opens Operator Clients');
  assert.ok(labels.includes('Preferences…'), 'ENTER: the web rows were read');
  assert.deepStrictEqual(labels.filter((l) => /operator client|assistant/i.test(l)), []);
  assert.match(read('headless-main.js'), /enableOpAssistant: false/);
});

test('the node gets this run\'s own folders and ports, loopback only, no token and no proxy', () => {
  const root = mkTmpRoot('web-smoke-');
  const extra = nodeExtras({ webPort: 41001, proxyPort: 41002, wirePort: 41003, bin: '/scratch/bin', shell: '/scratch/session-shell', suiteWork: '/scratch/suite-work' });
  const { PATH, ...rest } = extra;
  assert.deepStrictEqual(rest, {
    CLODEX_WEB_PORT: '41001', CLODEX_WEB_HOST: '127.0.0.1',
    CLODEX_REMOTE_ENABLE: '1', CLODEX_REMOTE_PORT: '41003', CLODEX_REMOTE_HOST: '127.0.0.1',
    CLODEX_WIRESCOPE: 'off', CLODEX_WIRESCOPE_PORT: '41002', CLODEX_SUITE_RUNNER: '1',
    CLODEX_SUITE_WORK: '/scratch/suite-work',
    SHELL: '/scratch/session-shell',
  });
  assert.ok(PATH.startsWith(`/scratch/bin${path.delimiter}`), 'the failing docker is found first');
  assert.strictEqual(wirescopeEnvGate(extra), 'disabled by CLODEX_WIRESCOPE');
  const { env } = headlessSpec(root, { data: path.join(root, 'd'), home: path.join(root, 'h'), extra });
  assert.deepStrictEqual(Object.keys(env).sort(), [
    'CLODEX_DATA_DIR', 'CLODEX_HOME', 'CLODEX_HOST_LOCK_WAIT_MS',
    'CLODEX_REMOTE_ENABLE', 'CLODEX_REMOTE_HOST', 'CLODEX_REMOTE_PORT', 'CLODEX_SUITE_RUNNER', 'CLODEX_SUITE_WORK', 'CLODEX_WEB_HOST', 'CLODEX_WEB_PORT',
    'CLODEX_WIRESCOPE', 'CLODEX_WIRESCOPE_PORT', 'ELECTRON_RUN_AS_NODE', 'HOME', 'PATH', 'SHELL', 'TMPDIR',
  ]);
  assert.strictEqual(env.HOME, root);
  assert.strictEqual(env.SHELL, '/scratch/session-shell');
});

test('a folder outside the temp folder of the run is named, a link that leaves it too', () => {
  const root = mkTmpRoot('web-smoke-');
  const base = mkTmpDirIn(root, 'base-');
  const inside = mkTmpDirIn(base, 'in-');
  const outside = mkTmpDirIn(root, 'base-');
  const link = path.join(base, 'link');
  fs.symlinkSync(outside, link);
  assert.deepStrictEqual(outsideFolder(base, { CLODEX_HOME: inside, CLODEX_DATA_DIR: inside }), []);
  assert.deepStrictEqual(outsideFolder(base, { CLODEX_HOME: outside, CLODEX_DATA_DIR: link }), ['CLODEX_HOME', 'CLODEX_DATA_DIR']);
  assert.deepStrictEqual(outsideFolder(base, { CLODEX_HOME: base, CLODEX_DATA_DIR: path.join(base, 'absent') }), ['CLODEX_HOME', 'CLODEX_DATA_DIR']);
});

test('the script takes neither folder from its own environment and checks both before the node starts', () => {
  const src = read('scripts/web-smoke.js');
  assert.deepStrictEqual(src.match(/^.*CLODEX_(?:HOME|DATA_DIR).*$/gm).map((l) => l.trim()), [
    'const outside = outsideFolder(base, { CLODEX_HOME: spec.env.CLODEX_HOME, CLODEX_DATA_DIR: spec.env.CLODEX_DATA_DIR, CLODEX_SUITE_WORK: spec.env.CLODEX_SUITE_WORK });',
  ]);
  assert.doesNotMatch(read('scripts/scratch-host.js'), /process\.env\.CLODEX_/);
  const at = ['if (outside.length) throw new Error(', "startChild(kids, 'node', "].map((s) => src.indexOf(s));
  assert.ok(at[0] > 0 && at[0] < at[1], 'the refusal comes before the start');
  assert.doesNotMatch(src, /homedir\(/);
});

test('page events: errors, rejections, console.error and failed loads are failures, the rest is not', () => {
  const thrown = (text, description) => ({ exceptionDetails: { text, exception: { type: 'object', description }, url: 'http://x/', lineNumber: 4, columnNumber: 1 } });
  const logged = (type, ...args) => ({ type, args, stackTrace: { callFrames: [{ functionName: 'f', url: 'http://x/', lineNumber: 0, columnNumber: 0 }] } });
  const allow = [{ pattern: /^known/, reason: 'a test row' }];
  assert.deepStrictEqual(pageFailure('Runtime.exceptionThrown', thrown('Uncaught', 'Error: a')), { what: 'uncaught exception', detail: '  Error: a\n  at http://x/:5:2' });
  assert.deepStrictEqual(pageFailure('Runtime.exceptionThrown', thrown('Uncaught (in promise)', 'Error: b')).what, 'unhandled rejection');
  assert.deepStrictEqual(pageFailure('Runtime.consoleAPICalled', logged('error', { type: 'string', value: 'bad' }, { type: 'object', description: 'Error: c' })), { what: 'console.error', detail: '  bad Error: c\n  at f (http://x/:1:1)' });
  assert.strictEqual(pageFailure('Runtime.consoleAPICalled', logged('error', { type: 'string', value: 'known thing' }), allow), null);
  assert.strictEqual(pageFailure('Runtime.consoleAPICalled', logged('warning', { type: 'string', value: 'bad' })), null);
  assert.deepStrictEqual(pageFailure('Log.entryAdded', { entry: { level: 'error', source: 'network', text: '404', url: 'http://x/a.png' } }), { what: 'resource failed to load', detail: '  404\n  http://x/a.png' });
  assert.strictEqual(pageFailure('Log.entryAdded', { entry: { level: 'warning', source: 'network', text: 'slow' } }), null);
});

test('a window that ends without a verdict is named, a pass or a failed check is not', () => {
  const rows = [
    [0, null],
    [1, null],
    ['SIGSEGV', 'FAIL the window ended without a verdict (SIGSEGV)'],
    [139, 'FAIL the window ended without a verdict (139)'],
  ];
  for (const [how, want] of rows) assert.strictEqual(noVerdictLine(how), want, String(how));
});

test('every allowed console.error pattern has a reason', () => {
  for (const a of ALLOWED_CONSOLE_ERRORS) {
    assert.ok(a.pattern instanceof RegExp && typeof a.reason === 'string' && a.reason.trim(), String(a.pattern));
  }
});

test('release.sh runs the web page smoke right after the renderer smoke and stops on a failure', () => {
  const steps = read('scripts/release.sh').match(/^run node scripts\/\S+\.js \|\| die "[a-z ]+/gm);
  const at = steps.findIndex((s) => s.startsWith('run node scripts/renderer-smoke.js || die "renderer smoke failed'));
  assert.ok(at >= 0, 'ENTER: the renderer smoke step was found');
  assert.ok(steps[at + 1].startsWith('run node scripts/web-smoke.js || die "web page smoke failed'), steps[at + 1]);
});
