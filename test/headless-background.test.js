'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { turns } = require('./lib/poll');
const {
  NONCE_ENV, OUTPUT_FILE, parseHostArgs, takeLaunchNonce, launchBackground, joinLaunch, capOutput,
} = require('../headless-background');
const { ALLOW_ENV, installInspectorGuard } = require('../inspector-guard');

const NONCE = 'ab'.repeat(32);
const REPORT = {
  engine: true, signals: true, complete: true,
  listeners: [{ name: 'web', port: 8080, listening: true }],
  restore: [{ workspace: 'default', restored: 2, failed: 0 }],
};
const INCOMPLETE = { ...REPORT, complete: false, listeners: [{ name: 'web', port: 8080, listening: false, reason: 'port already in use' }] };

function fakeTimers() {
  const armed = new Map();
  let id = 0;
  return {
    setTimer: (fn, ms) => { armed.set(++id, { fn, ms }); return id; },
    clearTimer: (h) => { armed.delete(h); },
    waits: () => [...armed.values()].map((t) => t.ms),
    fire(ms) {
      const hit = [...armed].find(([, t]) => t.ms === ms);
      assert.ok(hit, `ENTER: a ${ms} ms timer is armed, have ${[...armed.values()].map((t) => t.ms)}`);
      armed.delete(hit[0]);
      hit[1].fn();
    },
  };
}

function launcher({ spawn, env = { KEEP: '1' }, execArgv = ['--x'], userDataPath = '/data' } = {}) {
  const home = mkTmpRoot('background-launch-');
  const timers = fakeTimers();
  const out = [];
  const err = [];
  const calls = [];
  const child = Object.assign(new EventEmitter(), {
    pid: 4242, connected: true, sent: [], signals: [], unreffed: false,
    send(m) { this.sent.push(m); },
    disconnect() { this.connected = false; calls.push('disconnect'); },
    kill(sig) { this.signals.push(sig); calls.push(sig); },
    unref() { this.unreffed = true; },
  });
  let spawned = null;
  const code = launchBackground({
    script: '/app/headless-main.js', home, userDataPath, env, execPath: '/bin/node', execArgv,
    spawn: spawn || ((...args) => { spawned = args; return child; }),
    nonce: NONCE, say: (l) => out.push(l), complain: (l) => err.push(l),
    launchWaitMs: 60000, stopWaitMs: 10000, drainWaitMs: 1000, setTimer: timers.setTimer, clearTimer: timers.clearTimer,
  });
  return {
    child, timers, out, err, code, calls, home, spawned: () => spawned,
    hear: (m) => child.emit('message', { nonce: NONCE, ...m }),
    exit: (c, s = null) => { child.connected = false; child.emit('exit', c, s); },
  };
}

test('launcher: the child is detached with an IPC channel, its environment is the launcher\'s minus CLODEX_SUPERVISED plus the nonce', async () => {
  const env = { KEEP: '1', CLODEX_SUPERVISED: '1' };
  const l = launcher({ env });
  const [command, args, opts] = l.spawned();
  const [, fd] = opts.stdio;
  assert.deepStrictEqual({ command, args, opts }, {
    command: '/bin/node', args: ['--x', '/app/headless-main.js'],
    opts: { env: { KEEP: '1', [NONCE_ENV]: NONCE }, detached: true, stdio: ['ignore', fd, fd, 'ipc'] },
  });
  assert.ok(Number.isInteger(fd));
  assert.deepStrictEqual(env, { KEEP: '1', CLODEX_SUPERVISED: '1' });
});

test('launcher: inspect flags reach the node only together with the allow variable the guard consumed', () => {
  const start = (env) => {
    installInspectorGuard({
      proc: { env, execArgv: [], argv: ['/bin/node'], versions: {}, on() {}, exit() {}, stderr: { write() {} } },
      inspector: { url: () => undefined, open() {} },
    });
    const [, args, opts] = launcher({ env, execArgv: ['--x', '--inspect=0', '--inspect-brk'] }).spawned();
    return { args, env: opts.env };
  };
  assert.deepStrictEqual(start({ [ALLOW_ENV]: '1' }), {
    args: ['--x', '--inspect=0', '--inspect-brk', '/app/headless-main.js'], env: { [NONCE_ENV]: NONCE, [ALLOW_ENV]: '1' },
  });
  assert.deepStrictEqual(start({ [ALLOW_ENV]: '0' }), { args: ['--x', '/app/headless-main.js'], env: { [NONCE_ENV]: NONCE } });
});

test('launcher: ready is acknowledged, success is printed only when the child confirmed, and nothing is signalled', async () => {
  const l = launcher();
  l.hear({ type: 'ready', report: REPORT });
  assert.deepStrictEqual(l.child.sent, [{ type: 'ack', nonce: NONCE }]);
  assert.deepStrictEqual(l.out, [], 'not before the confirmation');
  l.hear({ type: 'running' });
  assert.strictEqual(await l.code, 0);
  assert.deepStrictEqual(l.out, [
    'Clodex node started in the background, pid 4242', 'data folder: /data', 'listening: web on 8080', '2 sessions restored', 'to stop it: node headless-main.js --stop',
  ]);
  assert.deepStrictEqual({ err: l.err, signals: l.child.signals, connected: l.child.connected, unreffed: l.child.unreffed, waits: l.timers.waits() },
    { err: [], signals: [], connected: false, unreffed: true, waits: [] });
});

test('launcher: a restore still running is said and is a success', async () => {
  const l = launcher();
  l.hear({ type: 'ready', report: { ...REPORT, restore: null } });
  l.hear({ type: 'running' });
  assert.strictEqual(await l.code, 0);
  assert.strictEqual(l.out[3], 'restore still running');
});

test('launcher: an incomplete report gets no ack, the child is given its own stop, then the startup line is printed', async () => {
  const l = launcher();
  l.hear({ type: 'ready', report: INCOMPLETE });
  assert.deepStrictEqual({ sent: l.child.sent, calls: l.calls, err: l.err }, { sent: [], calls: ['disconnect'], err: [] });
  l.exit(0);
  assert.strictEqual(await l.code, 1);
  assert.deepStrictEqual(l.err, [
    'background start failed: startup incomplete — web not listening on 8080 (port already in use), 2 sessions restored', 'no node was left running',
  ]);
  assert.deepStrictEqual({ out: l.out, signals: l.child.signals }, { out: [], signals: [] });
});

test('launcher: an answer with another nonce is not an answer', async () => {
  const l = launcher();
  l.child.emit('message', { type: 'ready', nonce: 'cd'.repeat(32), report: REPORT });
  assert.deepStrictEqual({ sent: l.child.sent, calls: l.calls }, { sent: [], calls: ['disconnect'] });
  l.exit(0);
  assert.strictEqual(await l.code, 1);
  assert.strictEqual(l.err[0], 'background start failed: the answer did not carry the nonce of this launch');
});

test('launcher timeout: disconnect, SIGTERM to its own child, and the pid of a child that stays', async () => {
  const l = launcher();
  l.timers.fire(60000);
  assert.deepStrictEqual(l.calls, ['disconnect', 'SIGTERM']);
  l.timers.fire(10000);
  assert.strictEqual(await l.code, 1);
  assert.deepStrictEqual(l.err, [
    'background start failed: the node was not ready within 60 s',
    'the node is still running, pid 4242: it did not stop within 10 s of SIGTERM',
  ]);
  assert.deepStrictEqual(l.child.signals, ['SIGTERM'], 'no second signal');
  assert.strictEqual(l.child.unreffed, true);
});

test('launcher: a child that ignores the closed channel after an incomplete report gets SIGTERM after the wait', async () => {
  const l = launcher();
  l.hear({ type: 'ready', report: INCOMPLETE });
  assert.deepStrictEqual(l.child.signals, []);
  l.timers.fire(10000);
  assert.deepStrictEqual(l.child.signals, ['SIGTERM']);
  l.exit(null, 'SIGTERM');
  assert.strictEqual(await l.code, 1);
  assert.strictEqual(l.err.at(-1), 'no node was left running');
});

test('launcher: the child exits before ready: its notes that are still in the channel and the output of this run only are printed', async () => {
  const l = launcher();
  fs.appendFileSync(path.join(l.home, OUTPUT_FILE), 'boom token=abc123\n');
  l.child.emit('exit', 1, null);
  assert.deepStrictEqual(l.err, [], 'waits for the channel to drain');
  l.hear({ type: 'note', text: 'refusing to start: /data is in use' });
  l.child.connected = false;
  l.child.emit('disconnect');
  assert.strictEqual(await l.code, 1);
  assert.deepStrictEqual(l.err, [
    'background start failed: the node ended with exit code 1 before it was up',
    'refusing to start: /data is in use',
    `output written to ${path.join(l.home, OUTPUT_FILE)} during this launch:`,
    'boom token=[redacted]',
    'no node was left running',
  ]);
});

test('launcher: the channel closes before the confirmation: a stop, not a success', async () => {
  const l = launcher();
  l.hear({ type: 'ready', report: REPORT });
  l.child.connected = false;
  l.child.emit('disconnect');
  l.timers.fire(1000);
  l.timers.fire(10000);
  assert.deepStrictEqual(l.child.signals, ['SIGTERM']);
  l.exit(0);
  assert.strictEqual(await l.code, 1);
  assert.deepStrictEqual({ out: l.out, err: l.err[0] }, { out: [], err: 'background start failed: the node closed the launch channel before it was up' });
});

test('launcher: a child that cannot be started is a failure with the reason', async () => {
  const thrown = launcher({ spawn: () => { throw new Error('spawn E2BIG'); } });
  assert.strictEqual(await thrown.code, 1);
  assert.deepStrictEqual(thrown.err, ['background start failed: spawn E2BIG']);
  const l = launcher();
  l.child.pid = undefined;
  l.child.emit('error', Object.assign(new Error('x'), { code: 'ENOENT' }));
  assert.strictEqual(await l.code, 1);
  assert.deepStrictEqual(l.err, ['background start failed: could not start /bin/node: ENOENT', 'no node was left running']);
});

function joined({ connected = true, opened = Promise.resolve(), publish = () => {}, restore = Promise.resolve(REPORT.restore), listeners = Promise.resolve(REPORT.listeners), defer = (fn) => fn() } = {}) {
  const timers = fakeTimers();
  const stream = () => ({ writes: [], write(s) { this.writes.push(s); return true; } });
  const proc = Object.assign(new EventEmitter(), {
    connected, sent: [], stdout: stream(), stderr: stream(),
    send(m, done) { this.sent.push(m); done(null); },
    disconnect() { this.connected = false; this.emit('disconnect'); },
  });
  const stops = [];
  const half = joinLaunch(NONCE, { proc, setTimer: timers.setTimer, clearTimer: timers.clearTimer, defer });
  const announce = () => half.announce({
    listeners, restore, opened, publish, stop: (why) => stops.push(why), restoreWaitMs: 15000, ackWaitMs: 10000,
    report: (rows, restored) => ({ ...REPORT, listeners: rows, restore: restored }),
  });
  return { proc, timers, stops, half, announce };
}

test('child: ready carries the nonce and the report; the ack makes it confirm, drop the channel and run on', async () => {
  const c = joined();
  await c.announce();
  assert.deepStrictEqual(c.proc.sent, [{ type: 'ready', nonce: NONCE, report: REPORT }]);
  c.proc.emit('message', { type: 'ack', nonce: NONCE });
  assert.deepStrictEqual(c.proc.sent.slice(1), [{ type: 'running', nonce: NONCE }]);
  assert.deepStrictEqual({ connected: c.proc.connected, stops: c.stops, waits: c.timers.waits() }, { connected: false, stops: [], waits: [] });
});

test('child: the confirmation waits two turns after the record, so a signal taken meanwhile stops the node first', async () => {
  const queued = [];
  const c = joined({ defer: (fn) => queued.push(fn) });
  await c.announce();
  c.proc.emit('message', { type: 'ack', nonce: NONCE });
  const seen = () => ({ sent: c.proc.sent.map((m) => m.type), queued: queued.length, connected: c.proc.connected });
  assert.deepStrictEqual(seen(), { sent: ['ready'], queued: 1, connected: true });
  queued.shift()();
  assert.deepStrictEqual(seen(), { sent: ['ready'], queued: 1, connected: true });
  queued.shift()();
  assert.deepStrictEqual(seen(), { sent: ['ready', 'running'], queued: 0, connected: false });
});

test('child: an ack with another nonce is no ack, and no ack in time stops the node once', async () => {
  const c = joined();
  await c.announce();
  c.proc.emit('message', { type: 'ack', nonce: 'cd'.repeat(32) });
  assert.deepStrictEqual(c.proc.sent.length, 1);
  c.timers.fire(10000);
  c.proc.disconnect();
  assert.deepStrictEqual(c.stops, ['background launch not acknowledged (no answer within 10 s)']);
});

test('child: a channel closed before ready, before the ack, or already closed at the start stops the node', async () => {
  const why = ['background launch not acknowledged (the launcher closed the channel)'];
  const early = joined({ listeners: new Promise(() => {}) });
  early.announce();
  early.proc.disconnect();
  assert.deepStrictEqual(early.stops, why);
  const late = joined();
  await late.announce();
  assert.strictEqual(late.proc.sent.length, 1, 'ENTER: ready was sent');
  late.proc.disconnect();
  assert.deepStrictEqual(late.stops, why);
  const dead = joined({ connected: false });
  await dead.announce();
  assert.deepStrictEqual({ stops: dead.stops, sent: dead.proc.sent }, { stops: why, sent: [] });
});

test('child: a restore still running is not waited for past its bound', async () => {
  const c = joined({ restore: new Promise(() => {}) });
  const done = c.announce();
  await turns(3);
  assert.deepStrictEqual(c.proc.sent, []);
  c.timers.fire(15000);
  await done;
  assert.deepStrictEqual(c.proc.sent, [{ type: 'ready', nonce: NONCE, report: { ...REPORT, restore: null } }]);
});

test('child: no log line reaches the console, a startup error before ready goes to the launcher with credentials masked', async () => {
  const c = joined();
  const logged = [];
  const log = { error: (tag, message) => logged.push([tag, message]) };
  c.half.adoptConsole(log);
  assert.deepStrictEqual([c.proc.stdout.consoleClosed, c.proc.stderr.consoleClosed], [true, true]);
  log.error('app', 'other');
  log.error('startup', 'refusing token=abc123');
  assert.deepStrictEqual(c.proc.sent, [{ type: 'note', nonce: NONCE, text: 'refusing token=[redacted]' }]);
  await c.announce();
  log.error('startup', 'late');
  assert.deepStrictEqual(c.proc.sent.map((m) => m.type), ['note', 'ready']);
  assert.deepStrictEqual(logged.map(([, m]) => m), ['other', 'refusing token=abc123', 'late']);
});

test('the nonce is read once and gone; without a nonce or a channel the start is a foreground start', () => {
  const env = { A: '1', [NONCE_ENV]: NONCE };
  assert.strictEqual(takeLaunchNonce(env), NONCE);
  assert.deepStrictEqual(env, { A: '1' });
  assert.strictEqual(takeLaunchNonce(env), null);
  const junk = { [NONCE_ENV]: 'x' };
  assert.strictEqual(takeLaunchNonce(junk), null);
  assert.deepStrictEqual(junk, {});
  assert.strictEqual(joinLaunch(null, { proc: { send() {} } }), null);
  assert.strictEqual(joinLaunch(NONCE, { proc: {} }), null);
});

test('child: the record is written after the ack and before the confirmation; a record that cannot be written ends the launch', async () => {
  const order = [];
  const c = joined({ publish: () => { order.push(c.proc.sent.map((m) => m.type)); } });
  await c.announce();
  assert.deepStrictEqual(order, [], 'not before the ack');
  c.proc.emit('message', { type: 'ack', nonce: NONCE });
  assert.deepStrictEqual(order, [['ready']]);
  assert.deepStrictEqual(c.proc.sent.map((m) => m.type), ['ready', 'running']);
  const f = joined({ publish: () => { throw new Error('EROFS'); } });
  await f.announce();
  f.proc.emit('message', { type: 'ack', nonce: NONCE });
  f.proc.disconnect();
  assert.deepStrictEqual(f.proc.sent.slice(1), [{ type: 'note', nonce: NONCE, text: 'the record of the node could not be written: EROFS' }]);
  assert.deepStrictEqual({ stops: f.stops, waits: f.timers.waits() }, { stops: ['background launch failed (the record of the node could not be written: EROFS)'], waits: [] });
});

test('child: ready waits for the control socket; a socket that cannot be opened ends the launch with the reason', async () => {
  let open;
  const c = joined({ opened: new Promise((resolve) => { open = resolve; }) });
  const done = c.announce();
  await turns(3);
  assert.deepStrictEqual(c.proc.sent, []);
  open();
  await done;
  assert.deepStrictEqual(c.proc.sent.map((m) => m.type), ['ready']);
  const f = joined({ opened: Promise.reject(new Error('listen ENOTSUP')) });
  await f.announce();
  assert.deepStrictEqual(f.proc.sent, [{ type: 'note', nonce: NONCE, text: 'the control socket could not be opened: listen ENOTSUP' }]);
  assert.deepStrictEqual(f.stops, ['background launch failed (the control socket could not be opened: listen ENOTSUP)']);
});

test('launcher: a control socket path over the limit is refused before anything is started or written', async () => {
  const spawned = [];
  const userDataPath = `/${'d'.repeat(120)}`;
  const l = launcher({ spawn: (...a) => { spawned.push(a); }, userDataPath });
  assert.strictEqual(await l.code, 1);
  assert.strictEqual(l.err.length, 1);
  assert.match(l.err[0], /^background start refused: the path of the control socket is 132 bytes long and the limit is 10[37]: /);
  assert.deepStrictEqual({ spawned, home: fs.readdirSync(l.home), waits: l.timers.waits() }, { spawned: [], home: [], waits: [] });
});

test('headless-main takes the nonce before any module of the engine is loaded', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'headless-main.js'), 'utf8');
  assert.ok(src.startsWith(`'use strict';
require('./inspector-guard').installInspectorGuard();
const { BACKGROUND_FLAG, STARTABLE_FLAG, parseHostArgs, takeLaunchNonce, launchBackground, joinLaunch } = require('./headless-background');
const launchNonce = takeLaunchNonce(process.env);
`));
  assert.ok(src.indexOf('  launchBackground({') < src.indexOf("require('./engine')"), 'the launcher never loads the engine');
});

test('arguments: one of four options, an unknown one is named without its value, two of them exclude each other', () => {
  const rows = [
    [[], { command: null, refusal: null }],
    [['--background'], { command: '--background', refusal: null }],
    [['--status'], { command: '--status', refusal: null }],
    [['--stop'], { command: '--stop', refusal: null }],
    [['--startable'], { command: '--startable', refusal: null }],
    [['--stop', '--stop'], { command: '--stop', refusal: null }],
    [['word'], { command: null, refusal: null }],
    [['--background', '--token=abc'], { command: '--background', refusal: 'unknown option --token' }],
    [['--background=1'], { command: null, refusal: 'unknown option --background' }],
    [['--stop', '--background'], { command: '--background', refusal: '--background and --stop cannot be used together' }],
    [['--status', '--background'], { command: '--background', refusal: '--background and --status cannot be used together' }],
    [['--startable', '--stop'], { command: '--stop', refusal: '--stop and --startable cannot be used together' }],
    [['--stop', '--status'], { command: '--status', refusal: '--status and --stop cannot be used together' }],
  ];
  for (const [args, want] of rows) assert.deepStrictEqual(parseHostArgs(args), want, JSON.stringify(args));
});

test('the output cap counts both streams, writes one marker and still calls back', async () => {
  const stream = () => ({ writes: [], write(s, enc, cb) { this.writes.push(String(s)); const done = typeof enc === 'function' ? enc : cb; if (done) done(); return true; } });
  const a = stream();
  const b = stream();
  capOutput([a, b], 10);
  let calls = 0;
  a.write('12345', () => { calls += 1; });
  b.write(Buffer.from('67890'), 'utf8', () => { calls += 1; });
  a.write('x', () => { calls += 1; });
  b.write('y', 'utf8', () => { calls += 1; });
  await turns(1);
  assert.strictEqual(calls, 4);
  assert.deepStrictEqual(a.writes, ['12345', '\n[clodex] 10 bytes written in this run: further output is dropped\n']);
  assert.deepStrictEqual(b.writes, ['67890']);
});
