'use strict';
// Run: node --test test/headless-reboot.test.js
// t910 — [agent:reboot] on the headless host killed the box and never brought it
// back. Two faults, one mechanism (the agent restart path off Electron):
// headless supplied no `restartHostWhenIdle`, so engine.js's `|| restartHost`
// fallback exited mid-turn inside the requesting seat's own intent scan; and
// exit 64 is a contract a SUPERVISOR holds, which nothing told the agent about.
// Rationale for the declared (never detected) capability:
// docs/notes/headless-restart.md.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createEngine } = require('./lib/engine-isolation');
const { mkTmpRoot } = require('./lib/tmp-roots');
const {
  SUPERVISED_ENV, UNSUPERVISED_REASON, supervisorDeclared, createHeadlessRestart, restartNowLine, signalCutLine,
} = require('../headless-restart');

const ROOT = path.join(__dirname, '..');

// The fake clock + timer wheel restart-waiter.test.js drives the waiter with.
function fakeClock(startMs) {
  let cur = startMs;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => cur,
    setTimer: (fn, delay) => { const h = ++seq; timers.set(h, { at: cur + delay, fn }); return h; },
    clearTimer: (h) => { timers.delete(h); },
    advance(ms) {
      const target = cur + ms;
      for (;;) {
        let next = null;
        for (const [h, t] of timers) {
          if (t.at <= target && (next === null || t.at < next.t.at)) next = { h, t };
        }
        if (!next) break;
        timers.delete(next.h);
        cur = next.t.at;
        next.t.fn();
      }
      cur = target;
    },
  };
}

const quietLog = { info() {}, warn() {}, error() {} };

// A headless-shaped host: the real createHeadlessRestart on a real engine
// through the same three seams headless-main.js supplies, with `restart`
// standing in for the process.exit(64) at the end of that chain.
function mkHeadlessHost({ env = {}, startMs = 1_000_000 } = {}) {
  const clock = fakeClock(startMs);
  const exits = [];
  const sessions = [];
  const tmp = mkTmpRoot('clx-t910-');
  const keyboard = { at: 0 };
  const headlessRestart = createHeadlessRestart({
    env,
    log: quietLog,
    getSessions: () => sessions,
    restart: () => exits.push(64),
    lastInputAt: () => keyboard.at,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  const eng = createEngine({
    userDataPath: tmp,
    log: quietLog,
    seams: {
      noSeed: true,
      registryDir: path.join(tmp, 'clodex-home'),
      restartHost: () => exits.push(64),
      restartHostWhenIdle: headlessRestart.restartHostWhenIdle,
      restartUnavailable: headlessRestart.restartUnavailable,
    },
  });
  const injects = [];
  eng.manager._injectText = (session, text) => { injects.push({ to: session && session.name, text }); };
  const passives = [];
  eng.manager._injectTextPassive = (session, text) => { passives.push({ to: session && session.name, text }); };
  const addSeat = (name, activityState) => {
    const s = {
      name, createdAt: startMs, type: 'claude', agentType: 'claude',
      activityState, cwd: '/tmp', workspaceId: 'default', pty: { pid: -1, write() {} },
    };
    sessions.push(s);
    eng.manager.sessions.set(name, s);
    return s;
  };
  return { eng, clock, exits, injects, passives, addSeat, headlessRestart, sessions, keyboard };
}

test('supervised headless: [agent:reboot] does NOT exit synchronously — it arms the wait', () => {
  const host = mkHeadlessHost({ env: { [SUPERVISED_ENV]: '1' } });
  const asker = host.addSeat('worker', 'thinking');

  host.eng.manager._handleRebootIntent(asker, 'ship it');

  // ENTER: the request must have been ACCEPTED, or "did not exit" is true for the
  // refusal's reason and this test says nothing about the wait at all.
  assert.match([...host.injects, ...host.passives].map((i) => i.text).join('\n'), /reboot queued/,
    'ENTER: the request was accepted and queued, not refused');
  assert.deepStrictEqual(host.exits, [],
    'the host did not exit inside the intent scan of the seat that asked — that is the mid-turn kill');
  assert.ok(host.headlessRestart.isArmed(), 'a wait is armed instead');
});

test('supervised headless: the exit comes only after a SUSTAINED all-idle window', () => {
  const host = mkHeadlessHost({ env: { [SUPERVISED_ENV]: 'yes' } });
  const asker = host.addSeat('worker', 'thinking');
  host.eng.manager._handleRebootIntent(asker, 'ship it');
  assert.ok(host.headlessRestart.isArmed(), 'ENTER: the wait is armed');

  // The requester is still mid-turn: polling must not fire the restart.
  host.clock.advance(60_000);
  assert.deepStrictEqual(host.exits, [],
    'a busy requester holds the restart off — the whole point of deferring it');

  asker.activityState = 'idle';
  host.clock.advance(2_000);
  assert.deepStrictEqual(host.exits, [],
    'one idle sample is not rest — a single quiet tick must not be enough');

  host.clock.advance(12_000);
  assert.deepStrictEqual(host.exits, [64],
    'once every seat has been idle for the sustained window, the host exits 64 for the supervisor');
});

test('supervised headless: a typing operator holds the exit until the keyboard is quiet', () => {
  const host = mkHeadlessHost({ env: { [SUPERVISED_ENV]: 'yes' } });
  const asker = host.addSeat('worker', 'idle');
  host.eng.manager._handleRebootIntent(asker, 'ship it');
  assert.ok(host.headlessRestart.isArmed(), 'ENTER: the wait is armed');
  for (let t = 1_002_000; t <= 1_030_000; t += 2000) {
    host.keyboard.at = t - 3000;
    host.clock.advance(2000);
  }
  assert.deepStrictEqual(host.exits, [], 'a keystroke 3s ago holds the exit with every seat idle');
  host.clock.advance(22_000);
  assert.deepStrictEqual(host.exits, [64], 'the exit comes once the keyboard has been quiet');
});

test('supervised headless: a wait that gives up tells the requesting seat', () => {
  // onAbandon is the ONLY way a seat learns its relaunch is never coming. A
  // headless host has no operator reading a notification, so if this callback is
  // dropped the seat waits forever with nobody to tell it.
  const host = mkHeadlessHost({ env: { [SUPERVISED_ENV]: '1' } });
  const asker = host.addSeat('worker', 'thinking');
  host.eng.manager._handleRebootIntent(asker, 'ship it');
  assert.ok(host.headlessRestart.isArmed(), 'ENTER: the wait is armed');
  host.injects.length = 0;

  host.clock.advance(31 * 60_000); // past the 30-minute cap, never quiet

  assert.deepStrictEqual(host.exits, [], 'the cap never forces a restart');
  assert.strictEqual(host.injects.length, 1, 'the requester is told, exactly once');
  assert.strictEqual(host.injects[0].to, 'worker');
  assert.match(host.injects[0].text, /reboot DROPPED/,
    'and told it was dropped, not left blocked on a relaunch that is not coming');
});

test('unsupervised headless: [agent:reboot] is refused — no exit, and the reply names what is missing', () => {
  const host = mkHeadlessHost({ env: {} });
  const asker = host.addSeat('worker', 'thinking');

  host.eng.manager._handleRebootIntent(asker, 'ship it');

  assert.deepStrictEqual(host.exits, [],
    'a host nothing will relaunch must not honour the intent by exiting — that is a kill with extra steps');
  assert.strictEqual(host.headlessRestart.isArmed(), false, 'and no wait was armed either');
  assert.strictEqual(host.injects.length, 1, 'the seat gets exactly one reply');
  assert.match(host.injects[0].text, /refused/i, 'which refuses');
  assert.match(host.injects[0].text, new RegExp(SUPERVISED_ENV),
    `and NAMES the missing capability by the env var that grants it — "refused" alone leaves the operator nothing to do`);
});

test('unsupervised headless: the refusal does not burn the rate limit', () => {
  // lastRebootAt is stamped at QUEUE time, before the restart seam is reached, so
  // a capability check placed after it would leave a 5-minute cooldown behind a
  // request that did nothing. Asserting only on the reply text passes even when
  // the stamp landed anyway, which is why the settings read is the assertion.
  const host = mkHeadlessHost({ env: { [SUPERVISED_ENV]: 'false' } });
  const asker = host.addSeat('worker', 'thinking');
  const before = host.eng.stores.uiSettings.get();
  assert.ok(!before.lastRebootAt, 'ENTER: no stamp before the request');

  host.eng.manager._handleRebootIntent(asker, 'ship it');

  const settings = host.eng.stores.uiSettings.get();
  assert.ok(!settings.lastRebootAt,
    'no lastRebootAt: a refused request must leave no 5-minute cooldown behind it');
  assert.ok(!settings.pendingRebootNotice,
    'and no pending notice, or the next launch announces a restart that never happened');
});

test('unsupervised headless: the refusal is repeatable, not once every five minutes', () => {
  // The observable consequence of the stamp above. Without the ordering, the
  // SECOND identical request comes back rate-limited — telling the operator to
  // wait for a cooldown on a host that was never going to restart.
  const host = mkHeadlessHost({ env: {} });
  const asker = host.addSeat('worker', 'thinking');

  host.eng.manager._handleRebootIntent(asker, 'first');
  host.eng.manager._handleRebootIntent(asker, 'second');

  assert.strictEqual(host.injects.length, 2, 'ENTER: both requests replied');
  for (const i of host.injects) {
    assert.doesNotMatch(i.text, /rate-limited/,
      'a refusal never leaves a cooldown, so the next attempt hears the real reason again');
    assert.match(i.text, new RegExp(SUPERVISED_ENV), 'and hears it in full both times');
  }
});

test('the capability gate does not reach the human restart control', () => {
  // restartHost is the phone restart button: a person pressing a control,
  // already looking at the box, and it has always exited immediately. Routing it
  // through the refusal would make an operator's tap silently do nothing on every
  // unsupervised box — so headless wires it STRAIGHT to the exit, ungated.
  const src = seamNames('headless-main.js');
  assert.match(src, /restartHost:\s*restartNow\b/,
    'the human control still exits immediately — unconditionally, with no capability check between');
  assert.doesNotMatch(src, /restartHost:\s*[^,\n]*[Uu]navailable/,
    'and the gate is not folded into it');
});

test('supervisorDeclared: only an explicit, non-negative value declares a supervisor', () => {
  assert.strictEqual(supervisorDeclared({}), false, 'absent = unsupervised, the safe default');
  assert.strictEqual(supervisorDeclared({ [SUPERVISED_ENV]: '' }), false, 'empty is absent');
  assert.strictEqual(supervisorDeclared({ [SUPERVISED_ENV]: '   ' }), false, 'blank is absent');
  assert.strictEqual(supervisorDeclared(undefined), false, 'and a missing env does not throw');
  for (const off of ['0', 'false', 'no', 'off', 'FALSE', ' Off ']) {
    assert.strictEqual(supervisorDeclared({ [SUPERVISED_ENV]: off }), false,
      `${JSON.stringify(off)} reads as a decline — a drop-in that switches it off must not switch it ON`);
  }
  for (const on of ['1', 'true', 'yes', 'systemd']) {
    assert.strictEqual(supervisorDeclared({ [SUPERVISED_ENV]: on }), true,
      `${JSON.stringify(on)} declares one`);
  }
});

test('the refusal reason names the variable and says what to do with it', () => {
  assert.match(UNSUPERVISED_REASON, new RegExp(SUPERVISED_ENV),
    'the seat cannot relay a fix it is never told the name of');
  assert.match(UNSUPERVISED_REASON, /supervisor/i, 'and says what has to exist');
});

// Host parity on the seam, the shape test/host-log-parity.test.js uses: a seam
// present on one host and absent on the other is this exact bug class one file
// over, and engine.js's `|| restartHost` makes the absence SILENT.
function seamNames(file) {
  return fs.readFileSync(path.join(ROOT, file), 'utf8');
}

for (const file of ['main.js', 'headless-main.js']) {
  test(`${file} supplies a deferred restart seam for the agent path`, () => {
    const src = seamNames(file);
    assert.match(src, /restartHostWhenIdle\s*:/,
      `${file} must declare restartHostWhenIdle — omitting it silently falls back to the immediate `
      + 'exit/quit, which is the mid-turn kill this ticket fixed');
    assert.match(src, /createIdleWaiter|headlessRestart\./,
      `${file}'s deferred seam must reach the shared sustained-idle waiter, not a private timer`);
    assert.match(src, /lastInputAt:\s*\(\)\s*=>\s*(engine\.)?manager\.lastOperatorInputAt\(\)/,
      `${file} must hand the waiter the operator's last keystroke, or a reboot drops the windows mid-sentence`);
    assert.match(src, /inFlightRuns:\s*\(\)\s*=>\s*(engine\.)?manager\.inFlightRestartHolds\(\)/,
      `${file} must hand the waiter the merge-aware hold list; restart-waiter turns a missing method into [] silently`);
  });
}

test('the manager still defines the inFlightRestartHolds both hosts call', () => {
  assert.match(seamNames('team-tickets.js'), /^\s{4}inFlightRestartHolds\(\)\s*\{/m);
});

test('both hosts defer the agent restart; only headless gates it on a declared supervisor', () => {
  const desktop = seamNames('main.js');
  const headless = seamNames('headless-main.js');

  // The desktop is the reference implementation and is unchanged: it arms the
  // waiter it has always armed, and declares no capability gate — an Electron app
  // relaunches itself, so there is nothing to be missing.
  assert.match(desktop, /restartHostWhenIdle:\s*\(opts\)\s*=>\s*\{/, 'the desktop seam keeps its shape');
  assert.match(desktop, /idleWaiter\.arm\(/, 'and still arms the same waiter');
  assert.doesNotMatch(desktop, /restartUnavailable/,
    'and takes NO capability gate — Electron relaunches itself, so a gate there could only refuse a restart that works');

  assert.match(headless, /restartUnavailable:/,
    'headless declares the gate, because exit-64 is a contract only a supervisor holds');
});

test('supervised headless: an in-flight exec run holds the exit until it ends', () => {
  const clock = fakeClock(1_000_000);
  const exits = [];
  let runs = ['a run #1 (digest)'];
  const hr = createHeadlessRestart({
    env: { CLODEX_SUPERVISED: '1' },
    log: quietLog,
    getSessions: () => [],
    restart: () => exits.push(64),
    lastInputAt: () => 0,
    inFlightRuns: () => runs,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  hr.restartHostWhenIdle({});
  clock.advance(60_000);
  assert.deepStrictEqual(exits, []);
  runs = [];
  clock.advance(12_000);
  assert.deepStrictEqual(exits, [64]);
});

function suiteHeld() {
  const clock = fakeClock(1_000_000);
  const st = { jobs: [{ id: 'j1', team: 'alpha' }], fence: [], exits: [], warns: [] };
  const hr = createHeadlessRestart({
    env: { CLODEX_SUPERVISED: '1' },
    log: { info() {}, error() {}, warn: (_t, m) => st.warns.push(m) },
    getSessions: () => [],
    restart: () => st.exits.push(64),
    lastInputAt: () => 0,
    inFlightRuns: () => [],
    suiteJobs: () => st.jobs,
    fence: (on) => st.fence.push(on),
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  return { clock, st, hr };
}

test('t2401: supervised headless: a live runner job holds the exit, which comes after it ends; the wait fences admission', () => {
  const { clock, st, hr } = suiteHeld();
  hr.restartHostWhenIdle({});
  assert.deepStrictEqual(st.fence, [true]);
  clock.advance(5 * 60_000);
  assert.deepStrictEqual(st.exits, []);
  st.jobs = [];
  clock.advance(12_000);
  assert.deepStrictEqual({ exits: st.exits, fence: st.fence }, { exits: [64], fence: [true] });
});

test('t2401: supervised headless: disarm and the give-up both lift the fence', () => {
  const a = suiteHeld();
  a.hr.restartHostWhenIdle({});
  a.hr.disarm();
  assert.deepStrictEqual(a.st.fence, [true, false]);

  const b = suiteHeld();
  b.hr.restartHostWhenIdle({});
  b.clock.advance(30 * 60_000);
  assert.deepStrictEqual({ exits: b.st.exits, fence: b.st.fence, warns: b.st.warns }, {
    exits: [],
    fence: [true, false],
    warns: ['1 suite job this machine is running did not finish — the pending restart was dropped after 30m. Still busy: test job j1 (29m). Try again when work settles.'],
  });
});

test('the headless give-up raises the desktop notice through notifyOS and keeps the log line', () => {
  const clock = fakeClock(1_000_000);
  const notes = [];
  const warns = [];
  const exits = [];
  const hr = createHeadlessRestart({
    env: { CLODEX_SUPERVISED: '1' },
    log: { info() {}, error() {}, warn: (_t, m) => warns.push(m) },
    getSessions: () => [],
    restart: () => exits.push(64),
    lastInputAt: () => 0,
    inFlightRuns: () => [],
    suiteJobs: () => [{ id: 'j1', team: 'alpha' }],
    notifyOS: (o) => notes.push(o),
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  hr.restartHostWhenIdle({});
  clock.advance(30 * 60_000);
  const body = '1 suite job this machine is running did not finish — the pending restart was dropped after 30m. Still busy: test job j1 (29m). Try again when work settles.';
  assert.deepStrictEqual(notes, [{ title: 'Restart dropped', body, silent: false, page: 'restart-gave-up' }]);
  assert.deepStrictEqual(warns, [body]);
  assert.deepStrictEqual(exits, []);
});

test('t2401: the forced headless restart names the suite jobs it cuts', () => {
  assert.strictEqual(restartNowLine(0), 'restart requested — shutting down, exit 64 for supervisor relaunch');
  assert.strictEqual(restartNowLine(1), 'restart requested — shutting down, exit 64 for supervisor relaunch; cutting 1 suite job this machine is running');
  assert.strictEqual(restartNowLine(2), 'restart requested — shutting down, exit 64 for supervisor relaunch; cutting 2 suite jobs this machine is running');
});

test('t2478: the forced headless restart names local and outbound jobs apart', () => {
  const away = { id: 'x', team: 'avh', ticket: 't2108', kind: 'verify', runner: 'work' };
  assert.strictEqual(restartNowLine([{ id: 'j1', team: 'alpha' }]), 'restart requested — shutting down, exit 64 for supervisor relaunch; cutting 1 suite job this machine is running');
  assert.strictEqual(restartNowLine([away]), 'restart requested — shutting down, exit 64 for supervisor relaunch; cutting 1 run on work (avh t2108 verify)');
  assert.strictEqual(restartNowLine([{ id: 'j1', team: 'alpha' }, away]),
    'restart requested — shutting down, exit 64 for supervisor relaunch; cutting 1 suite job this machine is running and 1 run on work (avh t2108 verify)');
  assert.strictEqual(restartNowLine([]), 'restart requested — shutting down, exit 64 for supervisor relaunch');
});

test('t2401: headless-main.js feeds the waiter the runner jobs and fence, sets the reboot-reply seam, and logs the cut on restartNow', () => {
  const src = seamNames('headless-main.js');
  assert.match(src, /suiteJobs:\s*\(\)\s*=>\s*engine\.suiteRestartJobs\(\),/);
  assert.match(src, /fence:\s*\(on\)\s*=>\s*engine\.fenceSuiteRunner\(on\),/);
  assert.match(src, /restartWaitsForSuite:\s*true,/);
  assert.match(src, /function restartNow\(\) \{\s*let cut = \[\];\s*try \{ cut = engine\.suiteRestartJobs\(\); \} catch \{\}\s*log\.info\('app', restartNowLine\(cut\)\);/);
});

test('t2401: main.js routes before-quit through the quit guard first, and restarts pass it', () => {
  const src = seamNames('main.js');
  assert.match(src, /app\.on\('before-quit', \(event\) => \{\s*if \(!quitGuard\.beforeQuit\(event\)\) return;\s*appQuitting = true;\s*idleWaiter\.disarm\(\);/);
  assert.match(src, /function restartClodex\(\) \{\s*quitGuard\.passThrough\(\);/);
  assert.match(src, /fence:\s*\(on\)\s*=>\s*quitGuard\.restartFence\(on\),/);
  assert.match(src, /ask:\s*\(model\)\s*=>\s*dialog\.showMessageBox\(model\),/);
  assert.match(src, /notify: \(jobs\) => \{[\s\S]*?body:\s*quitGiveUpBody\(jobs\)/);
});

test('t2407: a SIGTERM/SIGINT names the suite jobs it cuts, and says nothing when there are none', () => {
  assert.strictEqual(signalCutLine('SIGTERM', 0), '');
  assert.strictEqual(signalCutLine('SIGTERM', 1), 'SIGTERM — cutting 1 suite job this machine is running');
  assert.strictEqual(signalCutLine('SIGINT', 3), 'SIGINT — cutting 3 suite jobs this machine is running');
  const src = seamNames('headless-main.js');
  assert.match(src, /function terminate\(sig\) \{[\s\S]*?let cut = \[\];\s*try \{ cut = engine\.suiteRestartJobs\(\); \} catch \{\}\s*const cutLine = signalCutLine\(sig, cut\);\s*if \(cutLine\) log\.info\('app', cutLine\);[\s\S]*?engine\.shutdown\(\);/);
});

test('t2480: a SIGTERM names a local job and an outbound run apart', () => {
  const away = { id: 'x', team: 'avh', ticket: 't2108', kind: 'verify', runner: 'work' };
  assert.strictEqual(signalCutLine('SIGTERM', [{ id: 'j1', team: 'alpha' }, away]),
    'SIGTERM — cutting 1 suite job this machine is running and 1 run on work (avh t2108 verify)');
  assert.strictEqual(signalCutLine('SIGINT', [away]), 'SIGINT — cutting 1 run on work (avh t2108 verify)');
  assert.strictEqual(signalCutLine('SIGTERM', []), '');
});

test('t2407: window-all-closed on non-darwin only asks to quit, so the quit guard decides before engine.shutdown runs', () => {
  const src = seamNames('main.js');
  const m = src.match(/app\.on\('window-all-closed', \(\) => \{([\s\S]*?)\n\}\);/);
  assert.ok(m, 'ENTER: the window-all-closed handler is found');
  assert.strictEqual(m[1].trim(), "if (process.platform !== 'darwin') app.quit();");
  assert.match(src, /app\.on\('before-quit', \(event\) => \{\s*if \(!quitGuard\.beforeQuit\(event\)\) return;[\s\S]*?if \(engine\) engine\.shutdown\(\);\s*\}\);/);
});

test('t2407: a second launch with no window open reopens one the way activate does; with a window it only focuses', () => {
  const src = seamNames('main.js');
  const m = src.match(/app\.on\('second-instance', \(\) => \{([\s\S]*?)\n {2}\}\);/);
  assert.ok(m, 'ENTER: the second-instance handler is found');
  assert.match(m[1], /if \(wins\.length > 0\) \{\s*const w = wins\[0\];\s*if \(w\.isMinimized\(\)\) w\.restore\(\);\s*w\.show\(\);\s*w\.focus\(\);\s*\} else \{\s*openWindowIfNone\(\);\s*\}/);
  assert.doesNotMatch(m[1], /createWindow/);
  assert.match(src, /function openWindowIfNone\(\) \{\s*if \(BrowserWindow\.getAllWindows\(\)\.length === 0\) \{\s*createWindow\(DEFAULT_WORKSPACE_ID\);\s*\}\s*\}/);
  assert.match(src, /app\.on\('activate', openWindowIfNone\);/);
});

test('t2492: headless: the wait is logged with its blockers, the drop names them, and the state clears', () => {
  const clock = fakeClock(1_000_000);
  const lines = [];
  const evs = [];
  const log = { info: (_t, m) => lines.push(`info ${m}`), warn: (_t, m) => lines.push(`warn ${m}`), error() {} };
  const sessions = [
    { name: 'avh-ride-hand-265', team: 'avh-ride', agentType: 'claude', activityState: 'thinking' },
    { name: 'clodex-hand-12', team: 'clodex', agentType: 'claude', activityState: 'thinking' },
  ];
  const hr = createHeadlessRestart({
    env: { [SUPERVISED_ENV]: '1' }, log, getSessions: () => sessions, restart: () => {}, lastInputAt: () => 0,
    teamOf: (s) => s.team, onEvent: (ev) => evs.push(ev.phase),
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
  });
  hr.restartHostWhenIdle({ requester: 'avh-ride-lead' });
  assert.strictEqual(hr.restartWaitState().requesters[0], 'avh-ride-lead');
  clock.advance(31 * 60_000);
  assert.deepStrictEqual(lines, [
    'info restart waiting since 00:16Z, asked by avh-ride-lead',
    'info restart waiting since 00:16Z, asked by avh-ride-lead; waiting on: avh-ride-hand-265 (team avh-ride, busy 28s), clodex-hand-12 (team clodex, busy 28s)',
    'warn Sessions stayed busy — the pending restart was dropped after 30m. Still busy: avh-ride-hand-265 (team avh-ride, busy 29m), clodex-hand-12 (team clodex, busy 29m). Try again when work settles. Requested by: avh-ride-lead.',
    'info restart wait ended: dropped',
  ]);
  assert.deepStrictEqual(evs, ['armed', 'waiting', 'dropped']);
  assert.strictEqual(hr.restartWaitState(), null);
});

function heldWait(held) {
  const clock = fakeClock(1_000_000);
  const evs = [];
  const hr = createHeadlessRestart({
    env: { [SUPERVISED_ENV]: '1' }, log: quietLog, restart: () => {}, lastInputAt: () => 0,
    getSessions: () => [{ name: 'busy-hand', agentType: 'claude', activityState: 'thinking' }],
    onEvent: (ev) => evs.push(ev.phase), held,
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
  });
  hr.restartHostWhenIdle({ requester: 'avh-ride-lead' });
  return { clock, evs, hr };
}

test('t2499: headless: a held wait gives up at 45 minutes, an unheld one at 30', () => {
  const h = heldWait(() => true);
  h.clock.advance(44 * 60_000);
  assert.strictEqual(h.hr.restartWaitState().requesters[0], 'avh-ride-lead', 'still armed at 44m');
  h.clock.advance(60_000);
  assert.strictEqual(h.hr.restartWaitState(), null);
  assert.strictEqual(h.evs[h.evs.length - 1], 'dropped');

  const u = heldWait(() => false);
  u.clock.advance(29 * 60_000);
  assert.strictEqual(u.hr.restartWaitState().requesters[0], 'avh-ride-lead', 'still armed at 29m');
  u.clock.advance(60_000);
  assert.strictEqual(u.hr.restartWaitState(), null);
  assert.strictEqual(u.evs[u.evs.length - 1], 'dropped');
});
