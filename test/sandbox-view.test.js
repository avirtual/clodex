'use strict';
// Unit tests for renderer/lib/sandbox-view.js — the Sandbox dialog's pure copy
// selection (sandbox-plan.md [internal design doc, not in this repo] M2). The install-vs-daemon-down distinction is
// the branch that matters (different remedy), so it's pinned here.

const test = require('node:test');
const assert = require('node:assert');
const { limitsLineText, figuresHint, sandboxRebuiltLine, sandboxDeleteConfirmText, sandboxDeleteToast, detectNotice, sandboxActionGate, sandboxGateTreatment, boxRowStartGated, statusNotice, foreignNotice, refLineText, openUrl, portsLineText, validatePorts } = require('../renderer/lib/sandbox-view');

test('detectNotice: docker not installed → error + install remedy', () => {
  const n = detectNotice({ present: false, running: false });
  assert.strictEqual(n.kind, 'error');
  assert.match(n.text, /install/i);
});

test('detectNotice: installed but daemon down → warn + start remedy (distinct copy)', () => {
  const n = detectNotice({ present: true, running: false });
  assert.strictEqual(n.kind, 'warn');
  assert.match(n.text, /running/i);
  assert.match(n.text, /start/i);
});

test('detectNotice: a probe that timed out reads as a wedged daemon, not a stopped one', () => {
  assert.deepStrictEqual(detectNotice({ present: true, running: false, timedOut: true }),
    { kind: 'warn', text: 'Docker didn’t answer in time — the daemon may be wedged; restart Docker Desktop.' });
  assert.deepStrictEqual(detectNotice({ present: true, running: false }),
    { kind: 'warn', text: 'Docker daemon isn’t running — start Docker Desktop.' });
});

test('detectNotice: running → ok', () => {
  const n = detectNotice({ present: true, running: true });
  assert.strictEqual(n.kind, 'ok');
});

test('detectNotice: an empty probe object reads as not installed', () => {
  assert.strictEqual(detectNotice({}).kind, 'error');
  assert.match(detectNotice({}).text, /isn’t installed/);
});

test('detectNotice + sandboxActionGate: a detect that yielded nothing reads as a failed check, not as Docker not installed', () => {
  for (const detect of [null, undefined]) {
    const n = detectNotice(detect);
    assert.strictEqual(n.kind, 'error', `${detect}`);
    assert.doesNotMatch(n.text, /install/i, `${detect}`);
    assert.match(n.text, /check Docker/i, `${detect}`);
    assert.match(sandboxActionGate(detect).reason, /check Docker/i, `${detect}`);
  }
});

test('detectNotice: {ok:false} detection failure is NOT reported as "not installed"', () => {
  // Regression: deleting the last sandbox routed detect through a box that no
  // longer existed → {ok:false,'no such sandbox'} → the old code lied "Docker
  // isn't installed" and gated create-box. A detection FAILURE must read as a
  // failed check, never as an absence verdict.
  const n = detectNotice({ ok: false, error: 'no such sandbox: ' });
  assert.strictEqual(n.kind, 'error');
  assert.doesNotMatch(n.text, /install/i);
  assert.match(n.text, /check Docker/i);
});

// ── sandboxActionGate: the docker action gate (Task 8) ──────────────────────
// Stop must NEVER be gated (cleanup stays reachable), so 'stop' is absent from
// the disabled set in every state; Start/Rebuild/box-row-Start/box-create are
// gated whenever docker is not running.
const GATED = ['start', 'rebuild', 'boxStart', 'boxCreate'];

test('sandboxActionGate: docker not installed → all start/build actions disabled, Stop free', () => {
  const g = sandboxActionGate({ present: false, running: false });
  assert.strictEqual(g.running, false);
  assert.deepStrictEqual(g.disabled, GATED);
  assert.strictEqual(g.disabled.includes('stop'), false, 'Stop is never gated');
  assert.match(g.reason, /installed/i);           // the not-installed remedy
  assert.strictEqual(g.notice.kind, 'error');
});

test('sandboxActionGate: daemon down → same disabled set, daemon-down reason', () => {
  const g = sandboxActionGate({ present: true, running: false });
  assert.strictEqual(g.running, false);
  assert.deepStrictEqual(g.disabled, GATED);
  assert.match(g.reason, /running/i);             // start-the-daemon remedy
  assert.strictEqual(g.notice.kind, 'warn');
});

test('sandboxActionGate: docker running → nothing disabled, no reason', () => {
  const g = sandboxActionGate({ present: true, running: true });
  assert.strictEqual(g.running, true);
  assert.deepStrictEqual(g.disabled, []);
  assert.strictEqual(g.reason, null);
});

test('detectNotice: running but Compose plugin missing → error + apt remedy', () => {
  const n = detectNotice({ present: true, running: true, compose: false });
  assert.strictEqual(n.kind, 'error');
  assert.strictEqual(n.text, 'Docker Compose plugin isn’t installed — on Debian/Ubuntu run `sudo apt-get install docker-compose-v2`; elsewhere install Docker Desktop.');
  assert.strictEqual(detectNotice({ present: true, running: true, compose: true }).kind, 'ok');
});

test('sandboxActionGate: Compose plugin missing → same disabled set, compose reason', () => {
  const g = sandboxActionGate({ present: true, running: true, compose: false });
  assert.strictEqual(g.running, false);
  assert.deepStrictEqual(g.disabled, GATED);
  assert.match(g.reason, /docker-compose-v2/);
});

test('sandboxActionGate: missing/undefined detect is fully gated', () => {
  assert.deepStrictEqual(sandboxActionGate(undefined).disabled, GATED);
  assert.deepStrictEqual(sandboxActionGate(null).disabled, GATED);
  assert.strictEqual(sandboxActionGate({}).running, false);
});

// ── sandboxGateTreatment: element-treatment map (Task 13) ───────────────────
// Docker-down must be OBVIOUS: gated controls disabled AND dimmed, the notice at
// banner weight, Stop always live + undimmed. Start is gated ONLY when the toggle
// would START — a running box's Stop is never gated.

test('sandboxGateTreatment: docker down + box stopped → Start/Rebuild/create all disabled+dimmed, banner up, Stop not live', () => {
  const t = sandboxGateTreatment(sandboxActionGate({ present: true, running: false }), false);
  assert.strictEqual(t.running, false);
  assert.strictEqual(t.gated, true);
  assert.strictEqual(t.startDisabled, true);
  assert.strictEqual(t.dimStart, true);
  assert.strictEqual(t.rebuildDisabled, true);
  assert.strictEqual(t.dimRebuild, true);
  assert.strictEqual(t.boxCreateDisabled, true);
  assert.strictEqual(t.dimBoxCreate, true);
  assert.strictEqual(t.banner, true);
  assert.strictEqual(t.stopLive, false);          // nothing running → no Stop to keep live
  assert.match(t.reason, /running/i);             // daemon-down remedy carried through
});

test('sandboxGateTreatment: docker down + box RUNNING → Stop stays live (not gated/dimmed), Rebuild/create still gated', () => {
  const t = sandboxGateTreatment(sandboxActionGate({ present: false, running: false }), true);
  assert.strictEqual(t.startDisabled, false, 'the toggle is Stop here — never gated');
  assert.strictEqual(t.dimStart, false, 'a live Stop is never dimmed');
  assert.strictEqual(t.stopLive, true);
  assert.strictEqual(t.rebuildDisabled, true, 'Rebuild would recreate — still gated');
  assert.strictEqual(t.dimRebuild, true);
  assert.strictEqual(t.boxCreateDisabled, true);
  assert.strictEqual(t.banner, true);
  assert.match(t.reason, /installed/i);           // not-installed remedy carried through
});

test('sandboxGateTreatment: docker running → nothing gated/dimmed, no banner, reason null', () => {
  for (const running of [false, true]) {
    const t = sandboxGateTreatment(sandboxActionGate({ present: true, running: true }), running);
    assert.strictEqual(t.gated, false);
    assert.strictEqual(t.startDisabled, false);
    assert.strictEqual(t.rebuildDisabled, false);
    assert.strictEqual(t.boxCreateDisabled, false);
    assert.strictEqual(t.dimStart, false);
    assert.strictEqual(t.dimRebuild, false);
    assert.strictEqual(t.dimBoxCreate, false);
    assert.strictEqual(t.banner, false);
    assert.strictEqual(t.reason, null);
  }
});

test('sandboxGateTreatment: missing/undefined gate reads as gated (pessimistic), notice defined', () => {
  const t = sandboxGateTreatment(undefined, false);
  assert.strictEqual(t.gated, true);
  assert.strictEqual(t.boxCreateDisabled, true);
  assert.ok(t.notice && typeof t.notice.text === 'string', 'a notice is always present for the banner');
});

// ── boxRowStartGated: per-row Start gating (each row carries its own running) ──
test('boxRowStartGated: docker down gates a STOPPED row Start, never a running row Stop', () => {
  assert.strictEqual(boxRowStartGated(false, false), true, 'docker down + row stopped → Start gated');
  assert.strictEqual(boxRowStartGated(false, true), false, 'docker down + row running → Stop stays live');
  assert.strictEqual(boxRowStartGated(true, false), false, 'docker up → Start free');
  assert.strictEqual(boxRowStartGated(true, true), false, 'docker up + running → Stop free');
});

test('statusNotice: running → ok + running true', () => {
  const n = statusNotice('running');
  assert.strictEqual(n.kind, 'ok');
  assert.strictEqual(n.running, true);
});

test('statusNotice: exited → stopped, running false', () => {
  const n = statusNotice('exited');
  assert.strictEqual(n.running, false);
  assert.match(n.text, /stopped/i);
});

test('statusNotice: absent/unknown → not-created copy, running false', () => {
  const n = statusNotice('absent');
  assert.strictEqual(n.running, false);
  assert.match(n.text, /not been created/i);
  // Any unexpected state falls back to the same safe "not created / stopped".
  assert.strictEqual(statusNotice(undefined).running, false);
});

test('refLineText: a tracked ref with a resolved sha reads `master @ <sha8>`', () => {
  assert.strictEqual(refLineText({ state: 'running', ref: 'master', sha: '3b920409abcdef0123456789' }), 'master @ 3b920409');
});

test('refLineText: a ref whose src is not built yet is the bare ref, not a broken `@`', () => {
  assert.strictEqual(refLineText({ state: 'absent', ref: 'feature/x', sha: null }), 'feature/x');
});

test('refLineText: no tracked ref says nothing at all', () => {
  // '' is the caller's signal to leave the status line exactly as statusNotice
  // wrote it — a box on the app's own version has no second thing to report.
  assert.strictEqual(refLineText({ state: 'running', ref: null, sha: null }), '');
  assert.strictEqual(refLineText(null), '');
  assert.strictEqual(refLineText({ state: 'running', ref: '   ' }), '');
});

test('openUrl: localhost + the web port', () => {
  assert.strictEqual(openUrl(7810), 'http://localhost:7810');
});

test('portsLineText: stopped (no effective ports) → empty (caller hides the line)', () => {
  assert.strictEqual(portsLineText(null), '');
  assert.strictEqual(portsLineText(undefined), '');
});

test('portsLineText: running → the effective ports, middot-joined (states what IS)', () => {
  assert.strictEqual(
    portsLineText({ web: 7812, wirescope: 7813, wire: 7821 }),
    'Web 7812 · Wirescope 7813 · Peer wire 7821',
  );
});

test('portsLineText: a role missing from a partial parse is skipped', () => {
  assert.strictEqual(portsLineText({ web: 7812 }), 'Web 7812');
  assert.strictEqual(portsLineText({ web: 7812, wire: 7821 }), 'Web 7812 · Peer wire 7821');
});

test('portsLineText: a non-numeric port value is skipped', () => {
  assert.strictEqual(portsLineText({ web: NaN, wirescope: 7813 }), 'Wirescope 7813');
  assert.strictEqual(portsLineText({}), '');
});

test('portsLineText: asked ports identical to the effective ones → the unchanged line', () => {
  assert.strictEqual(
    portsLineText({ web: 7810, wirescope: 7811, wire: 7820 }, { web: 7810, wirescope: 7811, wire: 7820 }),
    'Web 7810 · Wirescope 7811 · Peer wire 7820',
  );
});

test('portsLineText: a bumped port names the one asked for', () => {
  assert.strictEqual(
    portsLineText({ web: 7812, wirescope: 7811, wire: 7820 }, { web: 7810, wirescope: 7811, wire: 7820 }),
    'Web 7812 (asked 7810) · Wirescope 7811 · Peer wire 7820',
  );
  assert.strictEqual(
    portsLineText({ web: 7810, wirescope: 7813, wire: 7821 }, { web: 7810, wirescope: 7811, wire: 7820 }),
    'Web 7810 · Wirescope 7813 (asked 7811) · Peer wire 7821 (asked 7820)',
  );
});

test('validatePorts: distinct integers in 1024–65535 → null', () => {
  assert.strictEqual(validatePorts({ web: 7810, wirescope: 7811, wire: 7820 }), null);
  assert.strictEqual(validatePorts({ web: 1024, wirescope: 65535, wire: 8000 }), null);
});

test('validatePorts: non-integer, out of range, duplicate or missing → the toast message', () => {
  const msg = 'Ports must be distinct integers between 1024 and 65535.';
  assert.strictEqual(validatePorts({ web: 7810.5, wirescope: 7811, wire: 7820 }), msg);
  assert.strictEqual(validatePorts({ web: NaN, wirescope: 7811, wire: 7820 }), msg);
  assert.strictEqual(validatePorts({ web: '7810', wirescope: 7811, wire: 7820 }), msg);
  assert.strictEqual(validatePorts({ web: 1023, wirescope: 7811, wire: 7820 }), msg);
  assert.strictEqual(validatePorts({ web: 7810, wirescope: 65536, wire: 7820 }), msg);
  assert.strictEqual(validatePorts({ web: 7810, wirescope: 7810, wire: 7820 }), msg);
  assert.strictEqual(validatePorts({ web: 7810, wirescope: 7811, wire: 7811 }), msg);
  assert.strictEqual(validatePorts({ web: 7810, wirescope: 7811 }), msg);
});

test('foreignNotice: status.foreign → a warn notice naming the owner, read-only; absent otherwise', () => {
  const owner = '/Users/me/Library/Application Support/clodex-ios/sandbox-team-x/compose.yaml';
  assert.deepStrictEqual(foreignNotice({ state: 'running', foreign: owner }),
    { kind: 'warn', text: `Owned by another Clodex instance (${owner}) — read-only here`, running: false });
  assert.strictEqual(foreignNotice({ state: 'running' }), null);
  assert.strictEqual(foreignNotice({ state: 'absent', foreign: '' }), null);
  assert.strictEqual(foreignNotice(null), null);
});

test('the row toggle acts on the box\'s current state, not the state at render', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const { fakeDocument } = require('./lib/fake-dom');
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');
  const sliceFn = (name) => {
    const start = src.indexOf(`async function ${name}(`);
    assert.ok(start > 0, `ENTER: ${name} was located`);
    return src.slice(start, src.indexOf('\n}\n', start) + 2);
  };
  const doc = fakeDocument();
  const withClassList = (el) => Object.assign(el, {
    classList: { toggle() {}, add() {}, remove() {} },
    append(...kids) { for (const k of kids) el.appendChild(k); },
  });
  const document = { ...doc, createElement: (tag) => withClassList(doc.createElement(tag)) };
  const sbBoxList = document.createElement('div');
  Object.defineProperty(sbBoxList, 'innerHTML', { set() { sbBoxList.replaceChildren(); } });
  let state = 'stopped';
  const calls = [];
  const ctx = {
    document, sbBoxList,
    sbBoxes: [{ id: 'b', label: 'B' }], sbCurrentBox: 'b', sbBusy: false, sbGate: null,
    sandboxStatusNotice: statusNotice, sandboxForeignNotice: foreignNotice, sandboxActionGate, boxRowStartGated,
    applyActionGate() {}, selectBox() {}, refreshSandboxStatus: async () => {}, showToast() {},
    window: { api: {
      sandboxDetect: async () => ({ present: true, running: true }),
      sandboxStatus: async () => ({ state }),
      sandboxUp: async (id) => { calls.push('up'); return { ok: true, id }; },
      sandboxDown: async (id) => { calls.push('down'); return { ok: true, id }; },
    } },
  };
  vm.createContext(ctx);
  vm.runInContext(`${sliceFn('renderBoxList')}\n${sliceFn('toggleBox')}`, ctx);
  await ctx.renderBoxList();
  state = 'running';
  const tog = sbBoxList.childNodes[0].childNodes[2];
  assert.strictEqual(tog.className, 'secondary sandbox-box-toggle', 'ENTER: the row toggle was found');
  tog.listeners.click({ stopPropagation() {} });
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(calls, ['down']);
});

function sandboxConfigHarness({ disabled, typed, response }) {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');
  const slice = (head) => {
    const start = src.indexOf(`\n${head}`);
    assert.ok(start > 0, `ENTER: ${head} was located`);
    return src.slice(start + 1, src.indexOf('\n}\n', start) + 2);
  };
  const input = (value) => ({ value, disabled });
  const sent = [];
  const asked = { web: 1, wirescope: 2, wire: 3 };
  const ctx = {
    sbWorkdir: { value: '' }, sbRef: { value: '' }, sbAutoStart: { checked: false },
    sbWebPort: input(typed[0]), sbWirescopePort: input(typed[1]), sbWirePort: input(typed[2]),
    sbCurrentBox: 'b', sbAskedPorts: asked,
    sandboxValidatePorts: validatePorts, showToast() {},
    window: { api: { sandboxSetConfig: async (cfg, id) => { sent.push([{ ...cfg }, id]); return response; } } },
  };
  vm.createContext(ctx);
  vm.runInContext(['function applyAskedPorts(', 'function portInputValue(', 'function collectSandboxConfig(', 'async function saveSandboxConfig(']
    .map(slice).join('\n'), ctx);
  return { ctx, sent, asked };
}

test('saveSandboxConfig: a save without port keys (Stop, inputs disabled) leaves typed port text and sbAskedPorts alone', async () => {
  const { ctx, sent, asked } = sandboxConfigHarness({
    disabled: true, typed: ['9001', '90', ''], response: { ok: true, webPort: 7811, wirescopePort: 7812, wirePort: 7821 },
  });
  assert.strictEqual(await ctx.saveSandboxConfig(), true);
  assert.deepStrictEqual(sent, [[{ workDir: null, ref: null, autoStart: false }, 'b']], 'ENTER: setConfig was called without ports');
  assert.deepStrictEqual([ctx.sbWebPort.value, ctx.sbWirescopePort.value, ctx.sbWirePort.value], ['9001', '90', '']);
  assert.strictEqual(ctx.sbAskedPorts, asked);
});

test('saveSandboxConfig: a save that sends ports applies the stored ports from the response', async () => {
  const { ctx, sent } = sandboxConfigHarness({
    disabled: false, typed: ['9001', '9002', '9003'], response: { ok: true, webPort: 9001, wirescopePort: 9002, wirePort: 9004 },
  });
  assert.strictEqual(await ctx.saveSandboxConfig(), true);
  assert.deepStrictEqual(sent, [[{ workDir: null, ref: null, autoStart: false, webPort: 9001, wirescopePort: 9002, wirePort: 9003 }, 'b']]);
  assert.deepStrictEqual({ ...ctx.sbAskedPorts }, { web: 9001, wirescope: 9002, wire: 9004 });
  assert.strictEqual(ctx.sbWirePort.value, '9004');
});

test('loadBoxDetail: switching boxes drops both the effective and the asked ports before the fetch', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');
  const start = src.indexOf('\nasync function loadBoxDetail(');
  assert.ok(start > 0, 'ENTER: loadBoxDetail was located');
  const body = src.slice(start, src.indexOf('\n}\n', start));
  assert.match(body, /\n {2}sbEffectivePorts = null;\n {2}sbAskedPorts = null;\n {2}const cfg = await window\.api\.sandboxGetConfig\(/);
});

test('sandboxRebuiltLine: names the ref+sha, dev checkout, pinned image, or falls back for an older engine', () => {
  const rows = [
    [{ kind: 'build', ref: 'master', sha: '3b920409abcdef0123456789' }, 'Rebuilt box on master @ 3b920409'],
    [{ kind: 'build', ref: 'master', sha: null }, 'Rebuilt box on master'],
    [{ kind: 'build', ref: '8653e748', sha: '8653e748aaaabbbbccccdddd' }, 'Rebuilt box on 8653e748 — pinned; set ref to a branch to track it'],
    [{ kind: 'build', ref: null, sha: null }, 'Rebuilt box on the dev checkout'],
    [{ kind: 'image', image: 'ghcr.io/x/clodex:9.9.9' }, 'Rebuilt box from image ghcr.io/x/clodex:9.9.9'],
    [undefined, 'Rebuilt box on the current code.'],
  ];
  for (const [image, want] of rows) assert.strictEqual(sandboxRebuiltLine('box', image), want);
});

test('sandboxRebuiltLine: an uppercase SHA ref is recognised as pinned and not repeated', () => {
  assert.strictEqual(sandboxRebuiltLine('box', { kind: 'build', ref: 'ABCDEF1', sha: 'abcdef1234567890' }),
    'Rebuilt box on ABCDEF1 — pinned; set ref to a branch to track it');
});

test('sandboxRebuiltLine callers hand it the rebuild reply\'s image field', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  for (const [file, re] of [
    ['peers-ui.js', /sandboxRebuiltLine\(label, res\.image\)/],
    ['renderer.js', /sandboxRebuiltLine\('Sandbox', r\.image\)/],
  ]) {
    assert.match(fs.readFileSync(path.join(__dirname, '..', 'renderer', file), 'utf8'), re, file);
  }
});

const GIB = 1024 * 1024 * 1024;
const LIMITS_LINE_ROWS = [
  ['running with limits and usage', { state: 'running', limits: { applied: { cpus: 2, memory: 4 * GIB, pids: 512, shmSize: 64 * 1024 * 1024 } }, usage: { cpuPercent: 12.34, memBytes: Math.round(1.2 * GIB) } },
    'applied: 2 cpu / 4g / 512 pids · using 12% cpu, 1.2 GiB'],
  ['running, memory in MiB, no usage', { state: 'running', limits: { applied: { cpus: 0.5, memory: 768 * 1024 * 1024, pids: null, shmSize: null } }, usage: null },
    'applied: 0.5 cpu / 768m'],
  ['running, no ceiling, small usage', { state: 'running', limits: { applied: { cpus: null, memory: null, pids: null, shmSize: null } }, usage: { cpuPercent: 0.4, memBytes: 300 * 1024 * 1024 } },
    'applied: no limits · using 0% cpu, 300 MiB'],
  ['stopped', { state: 'exited', limits: { applied: null }, usage: null }, 'applies on the next Start'],
  ['running but inspect failed', { state: 'running', limits: { applied: null } }, 'applies on the next Start'],
  ['no status', null, 'applies on the next Start'],
];
for (const [name, status, want] of LIMITS_LINE_ROWS) {
  test(`limitsLineText: ${name}`, () => { assert.strictEqual(limitsLineText(status), want); });
}

test('figuresHint: names the Docker VM figures, unknown when null', () => {
  assert.deepStrictEqual(figuresHint({ ncpu: 12, memTotal: 16 * GIB }), { cpus: 'of 12 cores', memory: 'of 16 GiB VM' });
  assert.deepStrictEqual(figuresHint({ ncpu: 8, memTotal: 16766767104 }), { cpus: 'of 8 cores', memory: 'of 15.6 GiB VM' });
  assert.deepStrictEqual(figuresHint({ ncpu: null, memTotal: null }), { cpus: 'of unknown cores', memory: 'of unknown VM memory' });
  assert.deepStrictEqual(figuresHint(null), { cpus: 'of unknown cores', memory: 'of unknown VM memory' });
});

test('bootstrapLineText: each state reads as its literal line', () => {
  const { bootstrapLineText } = require('../renderer/lib/sandbox-view');
  const cfg = { packages: 1, setup: true, start: true };
  const ok = { sha: 'abcdef0123456789', exit: 0, at: '2026-10-20T01:00:00Z', timedOut: false };
  const rows = [
    ['no status', null, 'not configured'],
    ['nothing configured', { bootstrap: { configured: { packages: 0, setup: false, start: false }, setup: ok, start: null, degraded: false } }, 'not configured'],
    ['ok with a running start hook', { bootstrap: { configured: cfg, setup: ok, start: { pid: 42, at: 'x', exit: null }, degraded: false } }, 'setup ok (script sha abcdef01) at 2026-10-20T01:00:00Z · start hook running pid 42'],
    ['ok, no start record', { bootstrap: { configured: cfg, setup: ok, start: null, degraded: false } }, 'setup ok (script sha abcdef01) at 2026-10-20T01:00:00Z'],
    ['failed', { bootstrap: { configured: cfg, setup: { sha: 'abcdef0123456789', exit: 124, at: '2026-10-20T02:00:00Z', timedOut: true }, start: null, degraded: true } }, 'SETUP FAILED exit 124 at 2026-10-20T02:00:00Z — box is degraded'],
    ['configured, never run', { bootstrap: { configured: cfg, setup: null, start: null, degraded: false } }, 'applies on the next Rebuild'],
    ['started without hooks', { bootstrap: { configured: cfg, setup: null, start: null, degraded: false, noHooks: true } }, 'running WITHOUT hooks'],
  ];
  for (const [name, status, want] of rows) assert.strictEqual(bootstrapLineText(status), want, name);
});

test('bootstrapHistoryRows: newest first, a null seat reads as a dash', () => {
  const { bootstrapHistoryRows } = require('../renderer/lib/sandbox-view');
  assert.deepStrictEqual(bootstrapHistoryRows({ bootstrapHistory: [
    { at: '2026-10-20T01:00:00.000Z', writer: 'intent', seat: 'lead@team-x', field: 'setup', sha: '56a79f3b1154' },
    { at: '2026-10-20T02:00:00.000Z', writer: 'panel', seat: null, field: 'packages', sha: '5f7ca3fb0000' },
  ] }), [
    '2026-10-20T02:00:00.000Z panel/- packages 5f7ca3fb0000',
    '2026-10-20T01:00:00.000Z intent/lead@team-x setup 56a79f3b1154',
  ]);
  assert.deepStrictEqual(bootstrapHistoryRows({}), []);
});

test('advancedDirty: compares each group field-wise after the patch builders\' normalisation', () => {
  const { advancedDirty } = require('../renderer/lib/sandbox-view');
  const limits = { cpus: 4, memory: '4g', pids: null, shmSize: null };
  const bootstrap = { packages: ['a', 'b'], setup: 'apt update', start: 'run.sh' };
  const rows = [
    [{ limits, bootstrap }, { limits: { ...limits }, bootstrap: { ...bootstrap } }, { limits: false, bootstrap: false }],
    [{ limits, bootstrap }, { limits, bootstrap: { ...bootstrap, packages: 'a  b' } }, { limits: false, bootstrap: false }],
    [{ limits, bootstrap }, { limits: { cpus: '4', memory: '4g', pids: null, shmSize: null }, bootstrap }, { limits: false, bootstrap: false }],
    [{ limits, bootstrap }, { limits, bootstrap: { ...bootstrap, start: 'run.sh2' } }, { limits: false, bootstrap: true }],
    [{ limits, bootstrap }, { limits: { ...limits, pids: '64' }, bootstrap }, { limits: true, bootstrap: false }],
    [{ limits: null, bootstrap: null }, { limits: { cpus: null, memory: null, pids: null, shmSize: null }, bootstrap: { packages: [], setup: '', start: '' } }, { limits: false, bootstrap: false }],
  ];
  for (const [applied, editors, want] of rows) assert.deepStrictEqual(advancedDirty(applied, editors), want);
});

test('saveLabel: a dirty editor marks its Save button with a dot', () => {
  const { saveLabel } = require('../renderer/lib/sandbox-view');
  assert.strictEqual(saveLabel('Save Bootstrap', true), 'Save Bootstrap •');
  assert.strictEqual(saveLabel('Save Bootstrap', false), 'Save Bootstrap');
  assert.strictEqual(saveLabel('Save Limits', true), 'Save Limits •');
});

function sandboxActionHarness({ bootStart, advancedResponse, action }) {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const { advancedDirty, saveLabel } = require('../renderer/lib/sandbox-view');
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');
  const slice = (head) => {
    const start = src.indexOf(`\n${head}`);
    assert.ok(start > 0, `ENTER: ${head} was located`);
    return src.slice(start + 1, src.indexOf('\n}\n', start) + 2);
  };
  const calls = [];
  const toasts = [];
  const el = (value) => ({ value, disabled: false, textContent: '' });
  const ctx = {
    sbWorkdir: el(''), sbRef: el(''), sbAutoStart: { checked: false },
    sbWebPort: { value: '', disabled: true }, sbWirescopePort: { value: '', disabled: true }, sbWirePort: { value: '', disabled: true },
    sbLimitCpus: el(''), sbLimitMemory: el(''), sbLimitPids: el(''), sbLimitShm: el(''),
    sbBootPackages: el('git'), sbBootSetup: el(''), sbBootStart: el(bootStart),
    sbLimitsSave: el(''), sbBootSave: el(''), sbToggleBtn: el(''), sbRebuildBtn: el(''),
    sbCurrentBox: 'b', sbBusy: false, sbRunning: false, sbMountsDirty: false, sbAskedPorts: null,
    sbAdvancedApplied: { limits: {}, platform: null, bootstrap: { packages: ['git'], setup: '', start: 'old' }, relay: false },
    sandboxAdvancedDirty: advancedDirty, sandboxSaveLabel: saveLabel, sandboxValidatePorts: validatePorts,
    sandboxRebuiltLine: () => 'rebuilt',
    showToast: (text) => toasts.push(text),
    applyActionGate() {}, refreshSandboxStatus: async () => {}, applyLimitsConfig() {}, applyBootstrapConfig() {},
    window: { api: {
      sandboxSetConfig: async (patch, id) => {
        calls.push(['set', Object.keys(patch).join(','), id]);
        return 'bootstrap' in patch || 'limits' in patch ? advancedResponse : { ok: true };
      },
      sandboxRebuild: async (id) => { calls.push(['rebuild', id]); return { ok: true }; },
      sandboxUp: async (id) => { calls.push(['up', id]); return { ok: true }; },
    } },
  };
  vm.createContext(ctx);
  vm.runInContext(['function applyAskedPorts(', 'function portInputValue(', 'function collectSandboxConfig(', 'async function saveSandboxConfig(',
    'function limitsPatch(', 'function bootstrapPatch(', 'function advancedDirtyNow(', 'async function saveSandboxAdvanced(',
    'async function saveDirtyAdvanced(', `async function ${action}(`].map(slice).join('\n'), ctx);
  return { ctx, calls, toasts };
}

for (const [action, verb] of [['rebuildSandbox', 'rebuild'], ['startSandbox', 'up']]) {
  test(`${action}: a refused unsaved bootstrap stops the ${verb} and the toast carries the host's sentence`, async () => {
    const { ctx, calls, toasts } = sandboxActionHarness({ bootStart: 'new', advancedResponse: { ok: false, error: 'nope' }, action });
    await ctx[action]();
    assert.deepStrictEqual(calls, [['set', 'workDir,ref,autoStart', 'b'], ['set', 'bootstrap', 'b']]);
    assert.deepStrictEqual(toasts, ['nope']);
  });

  test(`${action}: an unsaved bootstrap is saved before the ${verb}`, async () => {
    const { ctx, calls } = sandboxActionHarness({ bootStart: 'new', advancedResponse: { ok: true }, action });
    await ctx[action]();
    assert.deepStrictEqual(calls, [['set', 'workDir,ref,autoStart', 'b'], ['set', 'bootstrap', 'b'], [verb, 'b']]);
  });

  test(`${action}: with nothing unsaved only the base config is saved before the ${verb}`, async () => {
    const { ctx, calls } = sandboxActionHarness({ bootStart: 'old', advancedResponse: { ok: true }, action });
    await ctx[action]();
    assert.deepStrictEqual(calls, [['set', 'workDir,ref,autoStart', 'b'], [verb, 'b']]);
  });
}

test('the delete confirmation and result toasts read the same for the dialog and the row', () => {
  assert.strictEqual(sandboxDeleteConfirmText('scratch'), 'Delete sandbox "scratch"? Its container is stopped and removed, it\'s dropped from the peer list, and its state folder (~/.clodex/boxes/<id>: seats, tickets, login) is deleted. The project folder is not touched.');
  assert.deepStrictEqual(sandboxDeleteToast('scratch', { ok: true }), { failed: false, text: 'Sandbox "scratch" deleted (volumes left behind).', opts: { kind: 'peer-ui' } });
  assert.deepStrictEqual(sandboxDeleteToast('scratch', { ok: true, downError: 'boom' }), { failed: false, text: 'Sandbox "scratch" deleted, but stop reported: boom', opts: { kind: 'warn', duration: 9000 } });
  assert.deepStrictEqual(sandboxDeleteToast('scratch', { ok: false, error: 'Docker is not running' }), { failed: true, text: 'Delete sandbox failed: Docker is not running', opts: { kind: 'error', duration: 9000 } });
  assert.strictEqual(sandboxDeleteToast('scratch', null).text, 'Delete sandbox failed: unknown error');
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');
  assert.ok(source.includes('confirm(sandboxDeleteConfirmText(label))'), 'the dialog asks with the shared text');
  assert.ok(source.includes('sandboxDeleteToast(label, r)'), 'the dialog toasts with the shared lines');
});
