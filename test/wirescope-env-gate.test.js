'use strict';
// wirescope-env-gate.test.js — the node-level wirescope kill-switch (T49).
// Two gates, one mechanism: CLODEX_WIRESCOPE set falsy/off (explicit opt-out,
// written by `deploy --no-wirescope` into the systemd drop-in / pod env /
// docker -e), and a tee-blind backend in the NODE env (Bedrock/Vertex traffic
// ignores ANTHROPIC_BASE_URL — wirescope would see no bytes). The gate WINS
// over proxyEnabled=true, autoStartWanted() reads process.env at call time,
// status() surfaces the reason additively (envGate), and a manual start()
// while gated refuses with the reason (never a silent no-op).
//
// wirescopeEnvGate is pure (env injected); the instance-level tests build a
// real WirescopeSupervisor through the factory with fake deps — no uvicorn,
// no electron, ProxyClient.probe is a stub.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { createWirescopeSupervisor, wirescopeEnvGate } = require('../wirescope-supervisor');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { skipWithoutPs } = require('./lib/seat-sandbox');
const { usableIdentity: realUsableIdentity } = require('../headless-lock');

// ── pure: wirescopeEnvGate matrix ────────────────────────────────────────────

test('wirescopeEnvGate: CLODEX_WIRESCOPE off/0/false/"" gate; unset/truthy do not', () => {
  for (const v of ['off', 'OFF', '0', 'false', 'False', '', '  ']) {
    assert.match(String(wirescopeEnvGate({ CLODEX_WIRESCOPE: v })), /disabled by CLODEX_WIRESCOPE/,
      `value ${JSON.stringify(v)} must gate`);
  }
  assert.strictEqual(wirescopeEnvGate({}), null, 'unset → no gate');
  for (const v of ['1', 'on', 'true', 'yes']) {
    assert.strictEqual(wirescopeEnvGate({ CLODEX_WIRESCOPE: v }), null, `value ${JSON.stringify(v)} must not gate`);
  }
});

test('wirescopeEnvGate: node-level Bedrock/Vertex env auto-implies off, with the backend named', () => {
  assert.match(String(wirescopeEnvGate({ CLAUDE_CODE_USE_BEDROCK: '1' })),
    /tee-blind backend \(bedrock\)/);
  assert.match(String(wirescopeEnvGate({ CLAUDE_CODE_USE_VERTEX: 'true' })),
    /tee-blind backend \(vertex\)/);
  // isEnvTruthy semantics ride through teeBlindBackend: a falsy value is OFF.
  assert.strictEqual(wirescopeEnvGate({ CLAUDE_CODE_USE_BEDROCK: '0' }), null);
  assert.strictEqual(wirescopeEnvGate({ CLAUDE_CODE_USE_VERTEX: 'false' }), null);
});

test('wirescopeEnvGate: explicit CLODEX_WIRESCOPE gate is reported over the bedrock reason', () => {
  assert.match(String(wirescopeEnvGate({ CLODEX_WIRESCOPE: 'off', CLAUDE_CODE_USE_BEDROCK: '1' })),
    /disabled by CLODEX_WIRESCOPE/);
});

// ── instance-level: autoStartWanted / status / start through the factory ─────

const GATE_KEYS = ['CLODEX_WIRESCOPE', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX'];

// Run fn with process.env patched (gate keys scrubbed first), restore after.
async function withEnv(patch, fn) {
  const saved = {};
  for (const k of GATE_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  for (const [k, v] of Object.entries(patch)) process.env[k] = v;
  try { return await fn(); } finally {
    for (const k of GATE_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

const ROUTED = { proxyEnabled: true, proxyUrl: 'http://127.0.0.1:7800', wirescopePort: 7800, wirescopeDir: '' };

function makeSup(settings, { probe, exec, userData, processIdentity = (pid) => `boot:${pid}`, processCmdline = () => null, usableIdentity = (id) => realUsableIdentity(id, 'linux'), platform = 'darwin', readProcEnviron = () => { throw new Error('unexpected /proc read'); } } = {}) {
  const probes = [];
  const logs = [];
  const tmp = userData || mkTmpRoot('ws-gate-');
  const log = (m) => logs.push(m);
  const ProxyClient = { probe: async (base) => { probes.push(base); if (probe) return probe(base); throw new Error('down'); }, setEndpointToken: () => {} };
  const getUiSettings = () => ({ get: () => settings });
  const getUserDataPath = () => tmp;
  const isPackaged = () => false;
  const deps = {
    // A BARE fn, not a tagged logger. engine.js passes the tagged shape, so every
    // log.warn('wirescope', …) in the module works there and only ever fails here
    // — and both of its call sites sit inside a `catch {}` that swallows the
    // TypeError along with whatever followed the warn. Keeping this harness bare
    // is what makes that difference reachable.
    log,
    ProxyClient,
    getUiSettings,
    getUserDataPath,
    isPackaged,
    exec,
    processIdentity,
    processCmdline,
    usableIdentity,
    platform,
    readProcEnviron,
  };
  assert.deepStrictEqual(deps, { log, ProxyClient, getUiSettings, getUserDataPath, isPackaged, exec, processIdentity, processCmdline, usableIdentity, platform, readProcEnviron });
  const { WirescopeSupervisor } = createWirescopeSupervisor(deps);
  return { sup: new WirescopeSupervisor(), probes, logs };
}

test('autoStartWanted: gate matrix — env off / bedrock / vertex kill it; unset keeps it; gate beats proxyEnabled', async () => {
  const { sup } = makeSup(ROUTED);
  // unset → current behavior (proxy enabled + managed-local url → wanted).
  await withEnv({}, () => assert.strictEqual(sup.autoStartWanted(), true));
  // explicit env off WINS over proxyEnabled=true.
  await withEnv({ CLODEX_WIRESCOPE: 'off' }, () => assert.strictEqual(sup.autoStartWanted(), false));
  await withEnv({ CLODEX_WIRESCOPE: '0' }, () => assert.strictEqual(sup.autoStartWanted(), false));
  // node-level Bedrock/Vertex auto-implies off.
  await withEnv({ CLAUDE_CODE_USE_BEDROCK: '1' }, () => assert.strictEqual(sup.autoStartWanted(), false));
  await withEnv({ CLAUDE_CODE_USE_VERTEX: '1' }, () => assert.strictEqual(sup.autoStartWanted(), false));
  // truthy CLODEX_WIRESCOPE is not a gate.
  await withEnv({ CLODEX_WIRESCOPE: '1' }, () => assert.strictEqual(sup.autoStartWanted(), true));
  // proxyEnabled=false still wins when no gate applies (unchanged behavior).
  const { sup: off } = makeSup({ ...ROUTED, proxyEnabled: false });
  await withEnv({}, () => assert.strictEqual(off.autoStartWanted(), false));
});

test('status: envGate carries WHY autostart is gated (additive field, null when ungated)', async () => {
  const { sup } = makeSup(ROUTED);
  await withEnv({ CLODEX_WIRESCOPE: 'off' }, async () => {
    const st = await sup.status();
    assert.strictEqual(st.state, 'stopped');
    assert.match(st.envGate, /disabled by CLODEX_WIRESCOPE/);
  });
  await withEnv({ CLAUDE_CODE_USE_BEDROCK: 'true' }, async () => {
    const st = await sup.status();
    assert.match(st.envGate, /tee-blind backend \(bedrock\) — proxy would see no traffic/);
  });
  await withEnv({}, async () => {
    const st = await sup.status();
    assert.strictEqual(st.envGate, null);
  });
});

test('start: refused with the reason while gated — no probe, no spawn, error surfaced', async () => {
  const { sup, probes } = makeSup(ROUTED);
  await withEnv({ CLODEX_WIRESCOPE: 'off' }, async () => {
    const res = await sup.start();
    assert.strictEqual(res.ok, false);
    assert.match(res.error, /disabled by CLODEX_WIRESCOPE/);
    assert.strictEqual(probes.length, 0, 'gated start must not even probe');
    // the refusal reason rides status().error like other start failures.
    const st = await sup.status();
    assert.match(st.error, /disabled by CLODEX_WIRESCOPE/);
  });
});

test('restart: also refused while gated — degenerates to the gated start(), never spawns', async () => {
  // Guards a future edit spawning directly from restart(): with nothing of
  // ours running, restart() probes then falls through to start(), which must
  // carry the gate refusal — not a fresh spawn.
  const { sup } = makeSup(ROUTED);
  await withEnv({ CLODEX_WIRESCOPE: 'off' }, async () => {
    const res = await sup.restart();
    assert.strictEqual(res.ok, false);
    assert.match(res.error, /disabled by CLODEX_WIRESCOPE/);
  });
  const { sup: bed } = makeSup(ROUTED);
  await withEnv({ CLAUDE_CODE_USE_BEDROCK: '1' }, async () => {
    const res = await bed.restart();
    assert.strictEqual(res.ok, false);
    assert.match(res.error, /tee-blind backend \(bedrock\)/);
  });
});

// ── the pidfile: whose record is it, and who may delete it ──────────────────

// A restart's OUTGOING child must never delete its SUCCESSOR's pidfile. `exit`
// is emitted asynchronously, so it lands after restart() has already unlinked
// the old record and start() has written a new one — an unconditional unlink
// there orphans the live proxy.
//
// The consequence is not cosmetic. Clodex identifies its own detached survivor
// ONLY by that file: _survivorPid() returns null without it, so status() reports
// `external` (prefs reads "not running" and hides Restart) and start()'s `ours`
// gate never runs the version comparison — pinning the running proxy at whatever
// it launched with while a newer vendored copy sits unused. Observed live: a
// v0.6.46 survivor ignored a v0.6.47 vendor bump across GUI restarts, and the
// only recovery was killing the process by hand.
test('pidfile: a dying child does not delete its successor\'s record', () => {
  const { sup } = makeSup(ROUTED);
  const pidFile = sup._pidFile();
  fs.mkdirSync(path.dirname(pidFile), { recursive: true });

  // restart(): old child 111 is signalled, its record dropped, successor 222 writes.
  fs.writeFileSync(pidFile, JSON.stringify({ pid: 111, port: 7800 }));
  sup._releasePidFile(111);
  assert.ok(!fs.existsSync(pidFile), 'the outgoing child releases its own record');
  fs.writeFileSync(pidFile, JSON.stringify({ pid: 222, port: 7800 }));

  // ...and NOW the old child's exit event finally fires.
  sup._releasePidFile(111);
  assert.ok(fs.existsSync(pidFile), 'the successor\'s record must survive the old child\'s exit');
  assert.strictEqual(JSON.parse(fs.readFileSync(pidFile, 'utf8')).pid, 222,
    'and must still name the successor');
});

test('pidfile: a lone child exiting still cleans up after itself', () => {
  // The guard must not become a leak: a stale record naming a dead pid makes
  // _survivorPid() throw on process.kill and read as "no survivor" anyway, but it
  // would also let a recycled pid be adopted as the proxy.
  const { sup } = makeSup(ROUTED);
  const pidFile = sup._pidFile();
  fs.mkdirSync(path.dirname(pidFile), { recursive: true });
  fs.writeFileSync(pidFile, JSON.stringify({ pid: 333, port: 7800 }));
  sup._releasePidFile(333);
  assert.ok(!fs.existsSync(pidFile), 'the record names this child, so it goes');
});

test('pidfile: an unreadable or absent record is cleared, not preserved', () => {
  const { sup } = makeSup(ROUTED);
  const pidFile = sup._pidFile();
  fs.mkdirSync(path.dirname(pidFile), { recursive: true });
  fs.writeFileSync(pidFile, 'not json{');
  sup._releasePidFile(444);
  assert.ok(!fs.existsSync(pidFile),
    'a corrupt record must not be treated as a successor claim and left forever');
  assert.doesNotThrow(() => sup._releasePidFile(444), 'and a missing file is not an error');
});

test('pidfile: a non-positive pid is discarded, and the discard survives a bare-fn host', () => {
  // The self-heal, driven end to end. A pidfile carrying -1 would have stop()
  // signalling every process the user owns, and the liveness probe is no backstop
  // (kill(-1, 0) does not throw). _survivorPid must refuse it AND delete it: the
  // refusal alone returns null to stop(), which then can never clean the file up.
  //
  // The bare-fn `log` above is the load-bearing part. This path warns before it
  // releases, so a direct log.warn() here throws into _survivorPid's outer
  // `catch { return null; }` — the null still keeps the safety property, which is
  // why the loss is silent, but the release never runs and the corrupt file stays
  // forever while status() re-enters this branch every 10s.
  for (const bad of [-1, 0]) {
    const { sup, logs } = makeSup(ROUTED);
    const pidFile = sup._pidFile();
    fs.mkdirSync(path.dirname(pidFile), { recursive: true });
    fs.writeFileSync(pidFile, JSON.stringify({ pid: bad, port: 7800 }));

    assert.strictEqual(sup._survivorPid(), null, `pid ${bad} must not be reported as a survivor`);
    assert.ok(!fs.existsSync(pidFile),
      `pid ${bad} was refused but its record was left behind — stop() gets null from _survivorPid, so `
      + 'nothing else ever deletes it and this branch re-fires on every status() watchdog tick');
    assert.deepStrictEqual(logs, [`discarding pidfile: pid is ${bad}, which would broadcast rather than target`],
      'the discard must reach a bare-fn log too; a tagged-shape call throws into the outer catch and takes '
      + 'the release with it');
  }
});

test('pidfile: an ABSENT pid is neither warned about nor discarded', () => {
  // The ordinary "no survivor" case. `{}` is not corruption — it must stay quiet,
  // which is the whole reason the discard is gated on `rec.pid !== undefined`
  // rather than on the refusal above it.
  const { sup, logs } = makeSup(ROUTED);
  const pidFile = sup._pidFile();
  fs.mkdirSync(path.dirname(pidFile), { recursive: true });
  fs.writeFileSync(pidFile, JSON.stringify({ port: 7800 }));

  assert.strictEqual(sup._survivorPid(), null);
  assert.deepStrictEqual(logs, [], 'an absent pid is the ordinary case and must not log');
  // Guards the release being HOISTED out of the gate — a plausible refactor, since
  // _releasePidFile re-reads and looks safe to call unconditionally. It is not:
  // `rec.pid !== pid` is `undefined !== undefined` = false, so it falls through to
  // the unlink and drops an uncorrupted record on every watchdog tick. The `logs`
  // check above cannot see that; it only catches a gate that WIDENED.
  assert.ok(fs.existsSync(pidFile),
    'an absent pid is not corruption — the record must be left alone');
});

const PROXY_ARGS = '/venv/bin/python -m uvicorn logproxy:app --host 127.0.0.1 --port 7800 --no-access-log';

function identitySup(t, rec, { identity, cmdline, usable }) {
  const { sup, logs } = makeSup(ROUTED, { processIdentity: identity, processCmdline: cmdline, usableIdentity: usable });
  const pidFile = sup._pidFile();
  fs.mkdirSync(path.dirname(pidFile), { recursive: true });
  fs.writeFileSync(pidFile, JSON.stringify(rec));
  const realKill = process.kill.bind(process);
  const kills = [];
  t.mock.method(process, 'kill', (pid, sig) => {
    kills.push([pid, sig]);
    if (sig === 0) return realKill(pid, 0);
    return true;
  });
  sup.start = async () => ({ ok: true, state: 'start-stub' });
  return { sup, logs, pidFile, kills };
}

const NOT_A_SURVIVOR_ROWS = [
  { what: 'a live pid whose identity differs from the recorded one',
    rec: { pid: process.pid, port: 7800, identity: 'boot:old-start' },
    identity: () => 'boot:new-start', cmdline: () => PROXY_ARGS },
  { what: 'on macOS, a live pid whose utc: identity differs from the recorded utc: one',
    rec: { pid: process.pid, port: 7800, identity: 'utc:Thu Dec  3 06:00:00 2026' },
    identity: () => 'utc:Thu Dec  3 07:40:01 2026', cmdline: () => PROXY_ARGS,
    usable: (id) => realUsableIdentity(id, 'darwin') },
  { what: 'on macOS, an unprefixed local-time record naming a live pid that is not the proxy',
    rec: { pid: process.pid, port: 7800, identity: 'Thu Dec  3 08:40:01 2026' },
    identity: () => 'utc:Thu Dec  3 08:40:01 2026', cmdline: () => 'node --test test/wirescope-env-gate.test.js',
    usable: (id) => realUsableIdentity(id, 'darwin') },
  { what: 'a legacy record naming a live pid that is not the proxy',
    rec: { pid: process.pid, port: 7800 },
    identity: () => 'boot:any', cmdline: () => 'node --test test/wirescope-env-gate.test.js' },
  { what: 'an unreadable identity and an unreadable command line',
    rec: { pid: process.pid, port: 7800, identity: 'boot:old-start' },
    identity: () => null, cmdline: () => null },
];

for (const row of NOT_A_SURVIVOR_ROWS) {
  test(`pidfile identity: ${row.what} is never signalled`, async (t) => {
    for (const verb of ['stop', 'restart', 'status']) {
      const { sup, pidFile, kills } = identitySup(t, row.rec, row);
      const res = await withEnv({}, () => sup[verb]());
      assert.ok(kills.some(([pid, sig]) => pid === process.pid && sig === 0),
        `ENTER: ${verb} probed the live pid with signal 0`);
      assert.strictEqual(kills.filter(([, sig]) => sig !== 0).length, 0, `${verb} sent a real signal`);
      assert.ok(!fs.existsSync(pidFile), `${verb}: the stale record must be discarded`);
      if (verb === 'status') {
        assert.strictEqual(res.managed, false, 'status must not count the pid as alive');
        assert.strictEqual(res.state, 'stopped');
      }
      if (verb === 'restart') assert.deepStrictEqual(res, { ok: true, state: 'start-stub' });
      t.mock.restoreAll();
    }
  });
}

const SURVIVOR_IDENTITY_ROWS = [
  { what: 'a legacy record whose command line is the proxy',
    rec: { pid: process.pid, port: 7800 },
    identity: () => 'boot:any', cmdline: () => `${PROXY_ARGS}\n` },
  { what: 'a record whose identity matches',
    rec: { pid: process.pid, port: 7800, identity: 'boot:same-start' },
    identity: () => 'boot:same-start', cmdline: () => null },
  { what: 'on macOS, an unprefixed local-time record whose identity differs but whose command line is the proxy',
    rec: { pid: process.pid, port: 7800, identity: 'Thu Dec  3 08:40:01 2026' },
    identity: () => 'utc:Thu Dec  3 07:40:01 2026', cmdline: () => PROXY_ARGS,
    usable: (id) => realUsableIdentity(id, 'darwin') },
  { what: 'on macOS, a utc: record whose identity matches',
    rec: { pid: process.pid, port: 7800, identity: 'utc:Thu Dec  3 07:40:01 2026' },
    identity: () => 'utc:Thu Dec  3 07:40:01 2026', cmdline: () => null,
    usable: (id) => realUsableIdentity(id, 'darwin') },
];

for (const row of SURVIVOR_IDENTITY_ROWS) {
  test(`pidfile identity: ${row.what} is the survivor and is stopped`, async (t) => {
    const { sup, pidFile, kills } = identitySup(t, row.rec, row);
    assert.strictEqual(sup._survivorPid(), process.pid);
    assert.ok(kills.some(([pid, sig]) => pid === process.pid && sig === 0), 'ENTER: the recorded pid answered signal 0');
    const st = await withEnv({}, () => sup.status());
    assert.strictEqual(st.managed, true);
    assert.ok(fs.existsSync(pidFile), 'a proven survivor keeps its record');
    sup.stop();
    assert.deepStrictEqual(kills.filter(([, sig]) => sig !== 0), [[process.pid, 'SIGTERM']]);
    assert.ok(!fs.existsSync(pidFile));
  });
}

test('pidfile identity: the watchdog reads the survivor\'s identity once across three status() calls on an unchanged record', async (t) => {
  let reads = 0;
  const identity = () => { reads += 1; return 'boot:same-start'; };
  const rec = { pid: process.pid, port: 7800, identity: 'boot:same-start' };
  const { sup, kills } = identitySup(t, rec, { identity, cmdline: () => null });
  const states = [];
  for (let i = 0; i < 3; i++) states.push((await withEnv({}, () => sup.status())).managed);
  assert.deepStrictEqual(states, [true, true, true]);
  assert.strictEqual(kills.filter(([pid, sig]) => pid === process.pid && sig === 0).length, 3, 'ENTER: each status() probed the pid with signal 0');
  assert.strictEqual(reads, 1);
});

test('pidfile identity: a changed record is proven again', async (t) => {
  let reads = 0;
  const identity = () => { reads += 1; return 'boot:same-start'; };
  const { sup, pidFile } = identitySup(t, { pid: process.pid, port: 7800, identity: 'boot:same-start' }, { identity, cmdline: () => null });
  assert.strictEqual(sup._survivorPid({ reuseProof: true }), process.pid);
  fs.writeFileSync(pidFile, JSON.stringify({ pid: process.pid, port: 7800, identity: 'boot:other-start' }));
  assert.strictEqual(sup._survivorPid({ reuseProof: true }), null);
  assert.strictEqual(reads, 2);
});

for (const verb of ['stop', 'restart']) {
  test(`pidfile identity: ${verb}() proves the survivor again instead of trusting the watchdog's proof`, async (t) => {
    let reads = 0;
    let current = 'boot:same-start';
    const identity = () => { reads += 1; return current; };
    const { sup, pidFile, kills } = identitySup(t, { pid: process.pid, port: 7800, identity: 'boot:same-start' }, { identity, cmdline: () => null });
    assert.strictEqual((await withEnv({}, () => sup.status())).managed, true, 'ENTER: status() proved the survivor');
    current = 'boot:reused-pid';
    await withEnv({}, () => sup[verb]());
    assert.ok(kills.some(([pid, sig]) => pid === process.pid && sig === 0), `ENTER: ${verb} probed the live pid with signal 0`);
    assert.deepStrictEqual(kills.filter(([, sig]) => sig !== 0), []);
    assert.strictEqual(reads, 2);
    assert.ok(!fs.existsSync(pidFile), 'the record of the reused pid is discarded');
  });
}

test('pidfile identity: _spawn records the identity, and the base reader still parses pid and port', async () => {
  const { sup } = makeSup(ROUTED, { processIdentity: (pid) => `boot:${pid}:start` });
  const dir = mkTmpRoot('ws-spawn-');
  fs.mkdirSync(path.dirname(sup._pidFile()), { recursive: true });
  sup._spawn(process.execPath, dir, 7800);
  const child = sup.child;
  try {
    const rec = JSON.parse(fs.readFileSync(sup._pidFile(), 'utf8'));
    assert.ok(child.pid > 0);
    assert.strictEqual(rec.pid, child.pid);
    assert.strictEqual(rec.port, 7800);
    assert.deepStrictEqual(rec, { pid: child.pid, port: 7800, identity: `boot:${child.pid}:start` });
  } finally {
    try { child.kill('SIGKILL'); } catch {}
  }
});

test('pidfile identity: an unreadable identity is stored as absent', () => {
  const { sup } = makeSup(ROUTED, { processIdentity: () => null });
  fs.mkdirSync(path.dirname(sup._pidFile()), { recursive: true });
  fs.writeFileSync(sup._pidFile(), sup._pidRecord(4242, 7800));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(sup._pidFile(), 'utf8')), { pid: 4242, port: 7800 });
});

// ── re-adopting a survivor whose record was lost ────────────────────────────

function cannedExec({ lsof, ps }, userData) {
  const calls = [];
  const exec = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    if (cmd === 'lsof') return lsof;
    if (cmd === 'ps') {
      const line = ps[args[args.length - 1]];
      if (line === undefined) throw Object.assign(new Error(`ps: no such pid ${args[args.length - 1]}`), { status: 1 });
      return line.split('$UD').join(userData);
    }
    throw new Error(`unexpected exec ${cmd}`);
  };
  return { exec, calls };
}

function reclaimSup(canned, { port = 7800, probe } = {}) {
  const src = mkTmpRoot('ws-src-');
  fs.writeFileSync(path.join(src, 'logproxy.py'), '# stub\n');
  const userData = mkTmpRoot('ws-gate-');
  const { exec, calls } = canned ? cannedExec(canned, userData) : {};
  const { sup } = makeSup({ ...ROUTED, wirescopePort: port, wirescopeDir: src }, { probe, exec, userData });
  fs.mkdirSync(path.dirname(sup._pidFile()), { recursive: true });
  return { sup, src, calls, userData };
}

const ME = String(process.pid);

// The pidfile is Clodex's ONLY handle on a detached survivor, so losing it (a
// pre-fix orphan, a wiped userData) stranded a proxy Clodex had itself started:
// permanently `external`, no Restart, no version upgrade.
//
// WHAT COUNTS AS EVIDENCE is the whole design. cwd and argv are NOT: `uvicorn
// logproxy:app` only resolves when cwd IS the source dir, so both are entailed
// by ANY working wirescope on the port — including one the user hand-started
// from their own wirescopeDir, which adoption would then let stop() kill. Only
// WARMTH_DB discriminates: proxylab/store.py defaults it into the source dir,
// while _spawn always overrides it into this app's userData.
test('reclaim: a survivor carrying _spawn\'s WARMTH_DB is re-adopted', () => {
  const { sup, calls } = reclaimSup({
    lsof: `${ME}\n`,
    ps: { [ME]: 'python3 -m uvicorn logproxy:app WARMTH_DB=$UD/wirescope/warmth.sqlite LOG_DIR=$UD/wirescope/logs\n' },
  });
  assert.strictEqual(sup._survivorPid(), null, 'precondition: no record to start from');
  const pid = sup._reclaimPidFile(7800);
  assert.strictEqual(pid, process.pid, 'the listener carries our own warmth db and must be adopted');
  assert.strictEqual(JSON.parse(fs.readFileSync(sup._pidFile(), 'utf8')).pid, pid);
  assert.strictEqual(sup._survivorPid(), pid, 'and status/upgrade now see their own survivor');
  assert.deepStrictEqual(calls, [
    { cmd: 'lsof', args: ['-w', '-nP', '-iTCP@127.0.0.1:7800', '-sTCP:LISTEN', '-t'], opts: { encoding: 'utf8', timeout: 2000 } },
    { cmd: 'ps', args: ['-Eww', '-o', 'command=', '-p', ME], opts: { encoding: 'utf8', timeout: 2000 } },
  ]);
});

// The security property, and the one the first version of this check got wrong:
// a hand-started proxy satisfies cwd and argv perfectly. Adopting it would make
// stop()/restart() SIGTERM a process the user owns.
test('reclaim: a user-started proxy in the SAME dir is NOT adopted', () => {
  // No WARMTH_DB: exactly what start_proxy.sh leaves, defaulted into the source dir.
  const { sup } = reclaimSup({
    lsof: `${ME}\n`,
    ps: { [ME]: 'python3 -m uvicorn logproxy:app LOG_DIR=$UD/wirescope/logs\n' },
  });
  assert.strictEqual(sup._reclaimPidFile(7800), null,
    'cwd and argv are entailed by any working proxy — adopting on them kills the user\'s own process');
  assert.ok(!fs.existsSync(sup._pidFile()), 'and must leave no record behind');
});

test('reclaim: another Clodex install\'s survivor is NOT adopted', () => {
  // Same shape, different userData (dev vs packaged on one machine).
  const { sup } = reclaimSup({
    lsof: `${ME}\n`,
    ps: { [ME]: 'python3 -m uvicorn logproxy:app WARMTH_DB=/somewhere/else/wirescope/warmth.sqlite\n' },
  });
  assert.strictEqual(sup._reclaimPidFile(7800), null);
  assert.ok(!fs.existsSync(sup._pidFile()));
});

// A foreign co-listener must not be able to block recovery forever by being
// picked as "the" holder.
test('reclaim: the real proxy is found even behind another listener on the port', () => {
  const { sup } = reclaimSup({
    lsof: `424242\n${ME}\n`,
    ps: {
      424242: 'node server.js WARMTH_DB=/not/ours/warmth.sqlite\n',
      [ME]: 'python3 -m uvicorn logproxy:app WARMTH_DB=$UD/wirescope/warmth.sqlite\n',
    },
  });
  assert.strictEqual(sup._reclaimPidFile(7800), process.pid, 'the stranger is skipped, never adopted, and never ends the scan');
  assert.strictEqual(JSON.parse(fs.readFileSync(sup._pidFile(), 'utf8')).pid, process.pid);
});

test('reclaim: a valid existing record is never overwritten', () => {
  const { sup, calls } = reclaimSup({
    lsof: '424242\n',
    ps: { 424242: 'python3 -m uvicorn logproxy:app WARMTH_DB=$UD/wirescope/warmth.sqlite\n' },
  });
  fs.writeFileSync(sup._pidFile(), JSON.stringify({ pid: process.pid, port: 7800, identity: `boot:${process.pid}` }));
  assert.strictEqual(sup._reclaimPidFile(7800), null);
  assert.strictEqual(JSON.parse(fs.readFileSync(sup._pidFile(), 'utf8')).pid, process.pid);
  assert.deepStrictEqual(calls, [], 'a valid record short-circuits before any lsof/ps');
});

test('reclaim: nothing on the port, or no source, is a silent null', async () => {
  const net = require('node:net');
  const probe = net.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const { sup } = reclaimSup(null, { port });
  assert.strictEqual(sup._reclaimPidFile(port), null);
});

// The one row on the real lsof/ps path. The listener binds port 0 and reports
// the port it got, so no port is ever chosen by this file.
function fakeListener(env) {
  const child = spawn(process.execPath,
    ['-e', "const s=require('net').createServer().listen(0,'127.0.0.1',()=>console.log(s.address().port));setTimeout(()=>{},6e4)"],
    { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...env } });
  return new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
      const nl = out.indexOf('\n');
      if (nl >= 0) resolve({ child, port: parseInt(out.slice(0, nl), 10) });
    });
    child.on('exit', (code) => reject(new Error(`listener exited ${code} before binding`)));
  });
}

test('reclaim smoke: a real listener carrying our WARMTH_DB is adopted through the real lsof/ps', async (t) => {
  if (skipWithoutPs(t)) return;
  const userData = mkTmpRoot('ws-gate-');
  const { child, port } = await fakeListener({ WARMTH_DB: path.join(userData, 'wirescope', 'warmth.sqlite') });
  try {
    const src = mkTmpRoot('ws-src-');
    fs.writeFileSync(path.join(src, 'logproxy.py'), '# stub\n');
    const { sup } = makeSup({ ...ROUTED, wirescopePort: port, wirescopeDir: src }, { userData, platform: process.platform, readProcEnviron: (pid) => fs.readFileSync(`/proc/${pid}/environ`) });
    fs.mkdirSync(path.dirname(sup._pidFile()), { recursive: true });
    assert.strictEqual(sup._reclaimPidFile(port), child.pid);
    assert.strictEqual(sup._survivorPid(), child.pid);
  } finally {
    child.kill('SIGKILL');
  }
});

// Behavioral, not a source grep: a source-text assertion passes for dead code.
test('reclaim: start() adopts an orphan and reports `managed`, not `external`', async () => {
  const { sup } = reclaimSup({
    lsof: `${ME}\n`,
    ps: { [ME]: 'python3 -m uvicorn logproxy:app WARMTH_DB=$UD/wirescope/warmth.sqlite\n' },
  }, {
    // Reports the claude_design strip so the ADOPTION path is what this
    // measures: a survivor that does not strip is restarted instead of returned
    // (pinned below), and start() would then answer with the restart's result.
    probe: async () => ({
      product: 'wirescope', version: 'v9.9.9',
      capabilities: { strip_mcp: { available: true, servers: ['claude_design'] } },
    }),
  });
  sup._tokenedPids.add(process.pid);
  const res = await withEnv({}, () => sup.start());
  assert.strictEqual(res.state, 'managed', 'an orphan Clodex started must come back as ITS OWN');
  assert.strictEqual(res.adopted, false, 'and not be reported as someone else\'s');
  assert.strictEqual(JSON.parse(fs.readFileSync(sup._pidFile(), 'utf8')).pid, process.pid);
});

// Every unlink of the pidfile must go through the guard. A new call site added
// with a bare fs.unlinkSync re-opens the race, and nothing else would catch it.
test('pidfile: no raw unlink survives outside the guard', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'wirescope-supervisor.js'), 'utf8');
  const raw = (src.match(/unlinkSync\(this\._pidFile\(\)\)/g) || []).length;
  assert.strictEqual(raw, 1,
    `expected exactly 1 raw pidfile unlink (the one inside _releasePidFile) and found ${raw} — `
    + 'a bare unlink at a new call site lets an outgoing child delete its successor\'s record');
  const guard = src.slice(src.indexOf('_releasePidFile(pid)'));
  assert.match(guard.slice(0, 400), /rec\.pid !== pid/,
    'the guard must compare the recorded pid against the caller\'s');
});

// ── t443: localReach — what this box tells a PEER it can forward to ──────────

test('localReach: the advertised port rides the SAME gate as autostart, never the raw setting', async () => {
  // `wirescopePort` is a settings value that survives CLODEX_WIRESCOPE=off and a
  // proxy pointed elsewhere. Advertising it unconditionally would tell a peer to
  // forward at a port nothing on this box is listening on — the guess this
  // ticket exists to remove, one layer earlier than the consumer.
  const { sup } = makeSup(ROUTED);
  await withEnv({}, () => assert.deepStrictEqual(sup.localReach(), { port: 7800 }, 'ungated + routed → advertised'));
  for (const patch of [{ CLODEX_WIRESCOPE: 'off' }, { CLODEX_WIRESCOPE: '0' },
                       { CLAUDE_CODE_USE_BEDROCK: '1' }, { CLAUDE_CODE_USE_VERTEX: '1' }]) {
    await withEnv(patch, () => assert.strictEqual(sup.localReach(), null,
      `${JSON.stringify(patch)} → nothing advertised`));
  }
  // A box with the proxy switched off in Preferences has no wirescope to reach
  // either, gate or no gate.
  const { sup: off } = makeSup({ ...ROUTED, proxyEnabled: false });
  await withEnv({}, () => assert.strictEqual(off.localReach(), null));
  // And one routed at somebody ELSE'S wirescope advertises nothing: the port it
  // would name is not a service this box owns.
  const { sup: remote } = makeSup({ ...ROUTED, proxyUrl: 'http://wire.example:7800' });
  await withEnv({}, () => assert.strictEqual(remote.localReach(), null));
});

test('localReach: a non-default port is reported as configured, and a nonsense one is refused', async () => {
  // The port is what a peer forwards to, so it is reported rather than assumed —
  // but never reported as a value that cannot be a port.
  const { sup } = makeSup({ ...ROUTED, proxyUrl: 'http://127.0.0.1:7999', wirescopePort: 7999 });
  await withEnv({}, () => assert.deepStrictEqual(sup.localReach(), { port: 7999 }));
  for (const bad of [-1, 65536, 7800.5, '7800']) {
    const { sup: s } = makeSup({ ...ROUTED, wirescopePort: bad });
    // autoStartWanted's own URL match rejects most of these first; the guard is
    // belt-and-braces for the ones it would not.
    await withEnv({}, () => assert.strictEqual(s.localReach(), null, `${JSON.stringify(bad)} → null`));
  }
});

test('localReach is SYNCHRONOUS and probes nothing — the hello answers on the request thread', async () => {
  // Its only caller is the peering hello, which must not wait on a python
  // process. status() is the probing one and is async for exactly that reason;
  // if these ever merge, the hello acquires a network round trip per request.
  const { sup, probes } = makeSup(ROUTED);
  await withEnv({}, () => {
    const out = sup.localReach();
    assert.deepStrictEqual(out, { port: 7800 }, 'a plain value, not a promise');
    assert.ok(!(out && typeof out.then === 'function'), 'never thenable');
    assert.deepEqual(probes, [], 'and nothing was probed to answer it');
  });
});

// ── the spawn env the managed proxy inherits ────────────────────────────────
//
// _spawn's env block is the only place the vendored proxy's feature defaults are
// chosen, and every one of them is OFF in the vendor's own code — start_proxy.sh
// is what turns them on for the lab, and Clodex does not run that script. So a
// default that is absent here is a feature silently disabled in the packaged app,
// which is exactly what STRIP_MCP_SERVERS was: the wire answered `servers: []`,
// every Claude spawn fell back to --strict-mcp-config and dropped the user's own
// MCP servers along with claude_design.
//
// Driven for real rather than read from the source: `python` is a stub that dumps
// its environment, so this asserts what a child process actually receives.
function envFromSpawn(patch, key = 'STRIP_MCP_SERVERS') {
  const dir = mkTmpRoot('ws-spawnenv-');
  const out = path.join(dir, 'env.txt');
  const stub = path.join(dir, 'fake-python');
  // Spool-then-rename: `>` creates the file before `export -p` has written a
  // byte, so waiting on existence alone reads an EMPTY env and every assertion
  // below reports the variable as absent — which reads exactly like the bug this
  // pins.
  fs.writeFileSync(stub, `#!/bin/sh\nexport -p > ${JSON.stringify(out + '.tmp')}\nmv -f ${JSON.stringify(out + '.tmp')} ${JSON.stringify(out)}\n`);
  fs.chmodSync(stub, 0o755);

  const saved = process.env[key];
  if (patch === undefined) delete process.env[key];
  else process.env[key] = patch;
  try {
    const { sup } = makeSup(ROUTED);
    sup._spawn(stub, dir, 47999);
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(out)) {
      if (Date.now() > deadline) throw new Error('the stub python never ran');
      execFileSync('sleep', ['0.05'], { timeout: 30000, killSignal: 'SIGKILL' });
    }
    sup.child = null;
  } finally {
    if (saved === undefined) delete process.env[key];
    else process.env[key] = saved;
  }

  // `export -p` quotes values, so an empty export and an absent one are
  // distinguishable — which is the whole point of the kill-switch case.
  const env = new Map();
  for (const line of fs.readFileSync(out, 'utf8').split('\n')) {
    const m = /^(?:export|declare -x)\s+([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2];
    if (/^'.*'$/.test(v)) v = v.slice(1, -1);
    else v = v.replace(/^"(.*)"$/, '$1').replace(/\\(.)/g, '$1');
    env.set(m[1], v);
  }
  return env;
}

test('spawn env: STRIP_MCP_SERVERS defaults to claude_design, and an exported empty string sticks', () => {
  // The default. Hardcoded, never derived from the module — an expectation read
  // out of wirescope-supervisor.js would assert only that the file agrees with
  // itself, and this value has to match the server name the vendored proxy
  // advertises at /_identity for strictMcpReason() to return null.
  assert.strictEqual(envFromSpawn(undefined).get('STRIP_MCP_SERVERS'), 'claude_design');

  // The kill switch. `??` passes '' through; `||` would silently re-enable the
  // default and there would be no way to turn the strip off for the managed
  // instance at all.
  const off = envFromSpawn('');
  assert.ok(off.has('STRIP_MCP_SERVERS'), 'the variable must still be exported, so the vendor default cannot apply');
  assert.strictEqual(off.get('STRIP_MCP_SERVERS'), '');

  // An explicit non-default value is not overridden either.
  assert.strictEqual(envFromSpawn('other_server').get('STRIP_MCP_SERVERS'), 'other_server');

  // Its neighbours in the same block, so a rewrite that drops one is caught here
  // rather than as a silently disabled feature in the packaged app.
  const dflt = envFromSpawn(undefined);
  assert.strictEqual(dflt.get('STRIP_TOOLS_GLOBAL'), 'EndConversation');
  assert.strictEqual(dflt.get('WS_OMIT_DEFAULT'), 'useremail');

  const key = 'WIRESCOPE_MACHINE_INPUT_RE';
  assert.strictEqual(envFromSpawn(undefined, key).get(key), '\\[agent:(?!from (?:user|operator-assistant)\\b)');
  const none = envFromSpawn('', key);
  assert.ok(none.has(key), 'an exported empty value is still passed');
  assert.strictEqual(none.get(key), '');
  assert.strictEqual(envFromSpawn('\\[other\\b', key).get(key), '\\[other\\b');
});

// ── the survivor an upgrade inherits ────────────────────────────────────────
//
// The env block above only reaches a proxy THIS build's _spawn launched, and the
// managed instance deliberately outlives the GUI. So every user upgrading into
// the STRIP_MCP_SERVERS default keeps their pre-upgrade survivor, whose
// /_identity answers `servers: []` — the surgical strip never engages, every
// Claude spawn falls back to --strict-mcp-config, and the row it prints tells
// them to set a variable on a wirescope they do not operate. The version arm
// next door does not cover it: the survivor's version is already current.
//
// The restart runs on the SAME _upgradeTried latch as the version arm, which is
// what bounds it — a proxy that comes back still not stripping (a user source
// too old to read the variable) must not be restarted forever.
function stripSup(servers, ps, { version } = {}) {
  // wirescopeDir set ⇒ origin 'user' ⇒ _sourceVersion is null ⇒ the VERSION arm
  // cannot fire. Without that the two arms are indistinguishable here and this
  // would pass on the version check alone.
  const { sup } = reclaimSup({ lsof: `${ME}\n`, ps: { [ME]: ps } }, {
    probe: async () => ({
      product: 'wirescope',
      version: version || 'v9.9.9',
      capabilities: servers === undefined ? {} : { strip_mcp: { available: true, servers } },
    }),
  });
  const restarts = [];
  // restart() itself is pinned next door; stubbing it keeps this about WHETHER
  // the arm fires and keeps a real SIGTERM + venv spawn out of the suite.
  sup.restart = async () => { restarts.push(1); return { ok: true, state: 'restarted' }; };
  sup._tokenedPids.add(process.pid);
  return { sup, restarts };
}

async function withStripEnv(value, fn) {
  const saved = process.env.STRIP_MCP_SERVERS;
  if (value === undefined) delete process.env.STRIP_MCP_SERVERS;
  else process.env.STRIP_MCP_SERVERS = value;
  try { return await fn(); } finally {
    if (saved === undefined) delete process.env.STRIP_MCP_SERVERS;
    else process.env.STRIP_MCP_SERVERS = saved;
  }
}

// Each row carries its own literal expectation; the restart decision is never
// recomputed here from the rule start() uses.
const SURVIVOR_ROWS = [
  { what: 'a pre-upgrade survivor reporting servers: []', servers: [], env: undefined, restarts: 1,
    ps: 'python3 -m uvicorn logproxy:app WARMTH_DB=$UD/wirescope/warmth.sqlite\n' },
  { what: 'a survivor with no strip_mcp capability at all', servers: undefined, env: undefined, restarts: 1,
    ps: 'python3 -m uvicorn logproxy:app WARMTH_DB=$UD/wirescope/warmth.sqlite\n' },
  { what: 'a survivor already stripping claude_design', servers: ['claude_design'], env: undefined, restarts: 0,
    ps: 'python3 -m uvicorn logproxy:app WARMTH_DB=$UD/wirescope/warmth.sqlite\n' },
  { what: 'a survivor stripping claude_design among others', servers: ['other', 'claude_design'], env: undefined, restarts: 0,
    ps: 'python3 -m uvicorn logproxy:app WARMTH_DB=$UD/wirescope/warmth.sqlite\n' },
  { what: 'servers: [] but the kill switch is exported', servers: [], env: '', restarts: 0,
    ps: 'python3 -m uvicorn logproxy:app WARMTH_DB=$UD/wirescope/warmth.sqlite\n' },
  { what: 'servers: [] but the operator exported their own set', servers: [], env: 'other_server', restarts: 0,
    ps: 'python3 -m uvicorn logproxy:app WARMTH_DB=$UD/wirescope/warmth.sqlite\n' },
];

test('start: a managed survivor that does not strip claude_design is restarted once', async () => {
  for (const row of SURVIVOR_ROWS) {
    const { sup, restarts } = stripSup(row.servers, row.ps);
    await withStripEnv(row.env, () => withEnv({}, () => sup.start()));
    assert.strictEqual(sup._survivorPid(), process.pid, `${row.what}: the survivor must have been adopted as ours`);
    assert.strictEqual(restarts.length, row.restarts, `${row.what}: expected ${row.restarts} restart(s)`);
  }
});

test('start: the strip restart rides the _upgradeTried latch — never twice in one launch', async () => {
  // A user source too old to read STRIP_MCP_SERVERS comes back still reporting
  // `servers: []`, so an unlatched arm would restart it on every start() call
  // for the life of the app.
  const { sup, restarts } = stripSup([], 'python3 -m uvicorn logproxy:app WARMTH_DB=$UD/wirescope/warmth.sqlite\n');
  await withStripEnv(undefined, () => withEnv({}, async () => {
    await sup.start();
    assert.strictEqual(restarts.length, 1, 'the first start must restart the non-stripping survivor');
    await sup.start();
    await sup.start();
    assert.strictEqual(restarts.length, 1, 'the latch did not hold — this restart-loops');
    assert.strictEqual(sup._upgradeTried, true);
  }));
});

test('start: an ADOPTED external proxy is never restarted for the strip', async () => {
  // Someone else's process on the port: not ours to kill, exactly as the version
  // arm treats it. `ours` is false with no pidfile and no reclaimable listener,
  // which is what a foreign WARMTH_DB produces.
  const { sup, restarts } = stripSup([], 'python3 -m uvicorn logproxy:app WARMTH_DB=/not/ours/warmth.sqlite\n');
  const res = await withStripEnv(undefined, () => withEnv({}, () => sup.start()));
  assert.strictEqual(res.state, 'external');
  assert.strictEqual(res.adopted, true);
  assert.deepStrictEqual(restarts, [], 'an external proxy was restarted');
});

function exitingStub(code) {
  const dir = mkTmpRoot('ws-logstub-');
  const stub = path.join(dir, 'fake-python');
  fs.writeFileSync(stub, `#!/bin/sh\nexit ${code}\n`);
  fs.chmodSync(stub, 0o755);
  return { dir, stub };
}

test('log tail: a log past the string limit still yields its last three lines in the exit error', async () => {
  const { sup } = makeSup(ROUTED);
  const { dir, stub } = exitingStub(3);
  sup._spawn(stub, dir, 47998);
  const child = sup.child;
  const logFile = sup._logFile();
  try {
    fs.truncateSync(logFile, 600000000);
    fs.appendFileSync(logFile, '\nalpha line\nbeta line\ngamma line\n');
    await new Promise((resolve) => child.on('exit', resolve));
    assert.strictEqual(sup.lastError, 'wirescope exited (code 3): alpha line beta line gamma line');
  } finally {
    try { fs.unlinkSync(logFile); } catch {}
  }
});

test('log rotate: a log over the cap is renamed to .1 at spawn, replacing the old .1, and a fresh log opened', async (t) => {
  const { sup } = makeSup(ROUTED);
  const logFile = sup._logFile();
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.writeFileSync(`${logFile}.1`, 'old rotation\n');
  fs.writeFileSync(logFile, ''); fs.truncateSync(logFile, 16777217);
  const rename = t.mock.method(fs, 'renameSync');
  const { dir, stub } = exitingStub(0);
  sup._spawn(stub, dir, 47997);
  const child = sup.child;
  await new Promise((resolve) => child.on('exit', resolve));
  try {
    assert.deepStrictEqual(rename.mock.calls.map((c) => c.arguments), [[logFile, `${logFile}.1`]]);
    assert.strictEqual(fs.statSync(`${logFile}.1`).size, 16777217);
    assert.strictEqual(fs.statSync(logFile).size, 0);
  } finally {
    try { fs.unlinkSync(`${logFile}.1`); } catch {}
  }
});

test('log rotate: a log under the cap is appended to, not rotated', async (t) => {
  const { sup } = makeSup(ROUTED);
  const logFile = sup._logFile();
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.writeFileSync(logFile, 'kept line\n');
  const rename = t.mock.method(fs, 'renameSync');
  const { dir, stub } = exitingStub(0);
  sup._spawn(stub, dir, 47996);
  await new Promise((resolve) => sup.child.on('exit', resolve));
  assert.strictEqual(rename.mock.calls.length, 0);
  assert.strictEqual(fs.readFileSync(logFile, 'utf8'), 'kept line\n');
  assert.ok(!fs.existsSync(`${logFile}.1`));
});

test('log rotate: a log of exactly the cap is not rotated', async (t) => {
  const { sup } = makeSup(ROUTED);
  const logFile = sup._logFile();
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.writeFileSync(logFile, ''); fs.truncateSync(logFile, 16777216);
  const rename = t.mock.method(fs, 'renameSync');
  const { dir, stub } = exitingStub(0);
  sup._spawn(stub, dir, 47994);
  await new Promise((resolve) => sup.child.on('exit', resolve));
  try {
    assert.strictEqual(rename.mock.calls.length, 0);
    assert.strictEqual(fs.statSync(logFile).size, 16777216);
    assert.ok(!fs.existsSync(`${logFile}.1`));
  } finally {
    fs.unlinkSync(logFile);
  }
});

test('log rotate: a failed rename is logged once and the proxy still spawns on the old log', async (t) => {
  const { sup, logs } = makeSup(ROUTED);
  const logFile = sup._logFile();
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.writeFileSync(logFile, ''); fs.truncateSync(logFile, 16777217);
  t.mock.method(fs, 'renameSync', () => { throw new Error('EBUSY: refused'); });
  const { dir, stub } = exitingStub(0);
  sup._spawn(stub, dir, 47995);
  const child = sup.child;
  assert.ok(child && child.pid > 0, 'the proxy was not spawned');
  await new Promise((resolve) => child.on('exit', resolve));
  assert.deepStrictEqual(logs, [`could not rotate ${logFile}: EBUSY: refused`]);
  assert.strictEqual(fs.statSync(logFile).size, 16777217);
  fs.unlinkSync(logFile);
});
