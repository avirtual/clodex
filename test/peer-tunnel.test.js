'use strict';

// Tunnel supervisor: ssh arg construction, up/down state machine, restart
// with backoff, reconcile-on-change. spawn is faked — no real ssh runs.

const { test } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');

const { TunnelManager, Tunnel } = require('../peer-tunnel');

function fakeChild() {
  const child = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  child.kill = () => { child.killed = true; child.emit('exit', 0); };
  return child;
}

function makeSpawnRecorder() {
  const calls = [];
  const children = [];
  const spawnFn = (cmd, args, opts) => {
    const child = fakeChild();
    calls.push({ cmd, args, opts });
    children.push(child);
    return child;
  };
  return { calls, children, spawnFn };
}

function waitFor(pred, what, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => {
      const hit = pred();
      if (hit) return resolve(hit);
      if (Date.now() - t0 > timeoutMs) return reject(new Error(`timeout waiting for ${what}`));
      setTimeout(tick, 10);
    };
    tick();
  });
}

// Wait until `pred` holds OR the deadline lapses, and NEVER reject — the caller
// asserts afterwards. Use this instead of waitFor whenever the thing being
// waited for IS the thing under test: waitFor's rejection is a timeout, which
// reads like a hung suite and says nothing about what was expected, while an
// assert that follows a bounded settle names both sides. (waitFor stays right
// for merely reaching a precondition, where a timeout genuinely is the story.)
async function settleOr(pred, deadlineMs = 1000) {
  const t0 = Date.now();
  while (!pred() && Date.now() - t0 < deadlineMs) {
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('tunnel spawns ssh with batch/forward-failure/keepalive flags and correct -L', async (t) => {
  const { calls, spawnFn } = makeSpawnRecorder();
  const tun = new Tunnel({ id: 'p1', sshHost: 'user@laptop2', remotePort: 7900, spawnFn, onState: () => {} });
  t.after(() => tun.stop());
  tun.start();
  await waitFor(() => calls.length === 1, 'spawn');
  const { cmd, args } = calls[0];
  assert.equal(cmd, 'ssh');
  assert.ok(args.includes('-N'));
  assert.ok(args.includes('BatchMode=yes'));
  assert.ok(args.includes('ExitOnForwardFailure=yes'));
  assert.ok(args.includes('StrictHostKeyChecking=accept-new'));
  assert.equal(args[args.length - 1], 'user@laptop2');
  const lIdx = args.indexOf('-L');
  assert.match(args[lIdx + 1], /^127\.0\.0\.1:\d+:127\.0\.0\.1:7900$/);
  assert.equal(tun.state, 'up');
  assert.match(tun.url(), /^http:\/\/127\.0\.0\.1:\d+$/);
});

test('ssh exit -> down with stderr tail as error, then restart on a fresh port', async (t) => {
  const { calls, children, spawnFn } = makeSpawnRecorder();
  const states = [];
  const tun = new Tunnel({ id: 'p1', sshHost: 'laptop2', remotePort: 7900, spawnFn, onState: (_id, st) => states.push(st.state) });
  t.after(() => tun.stop());
  tun.start();
  await waitFor(() => calls.length === 1, 'first spawn');
  const firstPort = tun.localPort;
  children[0].stderr.emit('data', 'ssh: connect to host laptop2 port 22: Connection refused\n');
  children[0].emit('exit', 255);
  assert.equal(tun.state, 'down');
  assert.equal(tun.url(), null);
  assert.match(tun.lastError, /Connection refused/);
  // backoff restart (min 1s)
  await waitFor(() => calls.length === 2, 'restart spawn', 3000);
  assert.equal(tun.state, 'up');
  assert.notEqual(tun.localPort, null);
  // fresh pick each round — usually different, but the guarantee is only
  // that a port was re-picked and the args carry it
  const lIdx = calls[1].args.indexOf('-L');
  assert.ok(calls[1].args[lIdx + 1].startsWith(`127.0.0.1:${tun.localPort}:`));
  assert.ok(states.includes('down') && states.includes('up'));
  assert.ok(firstPort); // sanity
});

test('stop kills the child and stays down (no restart)', async () => {
  const { calls, children, spawnFn } = makeSpawnRecorder();
  const tun = new Tunnel({ id: 'p1', sshHost: 'laptop2', spawnFn, onState: () => {} });
  tun.start();
  await waitFor(() => calls.length === 1, 'spawn');
  tun.stop();
  assert.ok(children[0].killed);
  assert.equal(tun.state, 'down');
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(calls.length, 1);
});

test('manager reconciles: only sshHost peers, restart on host change, drop on removal', async (t) => {
  const { calls, spawnFn } = makeSpawnRecorder();
  const mgr = new TunnelManager({ spawnFn, onState: () => {} });
  t.after(() => mgr.stopAll());
  mgr.sync([
    { id: 'a', label: 'a', sshHost: 'laptop2', remotePort: 7900 },
    { id: 'b', label: 'b', url: 'http://127.0.0.1:7901' },   // url-only: no tunnel
  ]);
  await waitFor(() => calls.length === 1, 'tunnel for a');
  assert.equal(mgr.statuses().length, 1);
  assert.equal(mgr.urlFor('b'), null);
  await waitFor(() => mgr.urlFor('a'), 'a up');

  mgr.sync([{ id: 'a', label: 'a', sshHost: 'laptop3', remotePort: 7900 }]);
  await waitFor(() => calls.length === 2, 'respawn after host change');
  assert.equal(calls[1].args[calls[1].args.length - 1], 'laptop3');

  mgr.sync([]);
  assert.equal(mgr.statuses().length, 0);
});

// --- typed cloud transports (t32 step 1: ssm.target) -------------------------
//
// The argv is NOT built here — it comes from cli/src/transport.js's ssmArgv, so
// the GUI and the CLI dial the same box the same way. These tests pin the
// wiring (the right builder, the port substituted, the right process handling),
// not the argv's contents, which cli/test owns.

test('tunnel dials an ssm peer with the CLI`s aws argv, {port} substituted', async (t) => {
  const { calls, spawnFn } = makeSpawnRecorder();
  const tun = new Tunnel({ id: 'p1', ssm: { target: 'i-0abc123', region: 'eu-west-1' }, remotePort: 7900, spawnFn, onState: () => {} });
  t.after(() => tun.stop());
  tun.start();
  await waitFor(() => calls.length === 1, 'spawn');
  const { cmd, args, opts } = calls[0];
  assert.equal(cmd, 'aws', 'the command word comes from the argv, not a hardcoded ssh');
  assert.ok(args.includes('start-session'), 'aws ssm start-session');
  assert.deepStrictEqual(args.slice(args.indexOf('--target'), args.indexOf('--target') + 2),
    ['--target', 'i-0abc123']);
  assert.ok(args.includes('--region') && args[args.indexOf('--region') + 1] === 'eu-west-1');
  assert.ok(!args.includes('--profile'), 'an unset profile emits no flag');
  // The whole point of substitutePort: a surviving literal would be handed to
  // aws as a port named "{port}" and fail at dial time, not here.
  assert.ok(!args.some((a) => String(a).includes('{port}')), 'no literal {port} survives');
  const params = JSON.parse(args[args.indexOf('--parameters') + 1]);
  assert.deepStrictEqual(params.localPortNumber, [String(tun.localPort)], 'the local end is the picked free port');
  assert.deepStrictEqual(params.portNumber, ['7900'], 'the remote end is the peer`s wire port');
  // aws forks a session-manager-plugin helper that a plain child-kill orphans.
  assert.equal(opts.detached, true, 'an ssm child leads its own process group');
});

test('tunnel leaves the ssh path exactly as it was (no detach, ssh argv)', async (t) => {
  const { calls, spawnFn } = makeSpawnRecorder();
  const tun = new Tunnel({ id: 'p1', sshHost: 'user@laptop2', remotePort: 7900, spawnFn, onState: () => {} });
  t.after(() => tun.stop());
  tun.start();
  await waitFor(() => calls.length === 1, 'spawn');
  const { cmd, args, opts } = calls[0];
  assert.equal(cmd, 'ssh');
  assert.equal(args[args.length - 1], 'user@laptop2');
  assert.ok(!('detached' in opts), 'ssh keeps its original non-detached spawn — group-kill is ssm-only');
});

test('stopping an ssm tunnel kills the process GROUP, not just the child', async () => {
  const { children, spawnFn } = makeSpawnRecorder();
  // A fake child with a pid, so the group-kill branch is reachable; the real
  // process.kill is swapped for a recorder (a negative pid here would signal a
  // real process group).
  const killed = [];
  const realKill = process.kill;
  process.kill = (pid, sig) => { killed.push([pid, sig]); };
  try {
    const tun = new Tunnel({ id: 'p1', ssm: { target: 'i-0abc' }, spawnFn, onState: () => {} });
    tun.start();
    await waitFor(() => children.length === 1, 'spawn');
    children[0].pid = 4242;
    tun.stop();
    assert.deepStrictEqual(killed, [[-4242, 'SIGTERM']], 'negative pid = the whole group');
  } finally { process.kill = realKill; }
});

test('manager: an ssm peer gets a tunnel, and a region change restarts it', async (t) => {
  const { calls, spawnFn } = makeSpawnRecorder();
  const mgr = new TunnelManager({ spawnFn, onState: () => {} });
  t.after(() => mgr.stopAll());
  mgr.sync([{ id: 'a', label: 'a', ssm: { target: 'i-0abc', region: 'eu-west-1' }, remotePort: 7900 }]);
  await waitFor(() => calls.length === 1, 'tunnel for the ssm peer');
  await waitFor(() => mgr.urlFor('a'), 'a up');
  // Same target, DIFFERENT region — a different box entirely. An identity
  // comparison of two freshly-built objects would restart on every sync; a
  // target-only comparison would never restart here. Both are wrong.
  mgr.sync([{ id: 'a', label: 'a', ssm: { target: 'i-0abc', region: 'us-east-1' }, remotePort: 7900 }]);
  // settleOr, not waitFor: this is the assertion that catches a sameSsm which
  // ignores region, and a waitFor would surface that as a TIMEOUT — honest, but
  // indistinguishable from a genuinely hung test and silent about what it
  // expected. settleOr returns as soon as the spawn lands (no fixed sleep, no
  // flake) and otherwise lets the assert below name the number it wanted.
  await settleOr(() => calls.length === 2);
  assert.equal(calls.length, 2, 'a region change must restart the tunnel — sameSsm has to compare region');
  assert.equal(calls[1].args[calls[1].args.indexOf('--region') + 1], 'us-east-1');
  // An unchanged destination must NOT restart — a sync runs on every settings
  // write, so a spurious restart would drop the wire on an unrelated edit.
  mgr.sync([{ id: 'a', label: 'a', ssm: { target: 'i-0abc', region: 'us-east-1' }, remotePort: 7900 }]);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(calls.length, 2, 'an identical sync is a no-op');
});

test('manager: a peer with neither sshHost nor a usable ssm target gets no tunnel', async (t) => {
  const { calls, spawnFn } = makeSpawnRecorder();
  const mgr = new TunnelManager({ spawnFn, onState: () => {} });
  t.after(() => mgr.stopAll());
  mgr.sync([
    { id: 'url', url: 'http://127.0.0.1:7901' },
    { id: 'empty', ssm: {} },
    { id: 'ecs', ssm: { ecs: 'cluster/family' } },   // step 3: not dialable yet
  ]);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(calls.length, 0);
  assert.equal(mgr.statuses().length, 0);
});

// --- the other typed cloud kinds (t32 step 2) --------------------------------

test('tunnel dials kubectl and gcloud through the CLI`s own builders', async () => {
  for (const [opts, cmd, check] of [
    [{ kubectl: { target: 'svc/clodex', namespace: 'prod', context: 'eks-1' } }, 'kubectl',
      (a) => {
        assert.ok(a.includes('port-forward'));
        assert.equal(a[a.indexOf('-n') + 1], 'prod');
        assert.equal(a[a.indexOf('--context') + 1], 'eks-1');
        assert.ok(a.includes('svc/clodex'), 'kubectl`s own target spelling, slash intact');
      }],
    [{ gcloud: { instance: 'clodex-box', zone: 'us-central1-a', project: 'proj-1' } }, 'gcloud',
      (a) => {
        assert.ok(a.includes('start-iap-tunnel'));
        assert.ok(a.includes('clodex-box'));
        assert.equal(a[a.indexOf('--zone') + 1], 'us-central1-a');
        assert.equal(a[a.indexOf('--project') + 1], 'proj-1');
      }],
    // az is reachable only by import — no destination syntax — so this is the
    // only place its argv is exercised. The row exists so step 4's import needs
    // no second pass through the store or the supervisor.
    [{ az: { bastion: 'bast-1', resourceGroup: 'rg', target: '/subs/x/vm1' } }, 'az',
      (a) => {
        assert.ok(a.includes('bastion') && a.includes('tunnel'));
        assert.equal(a[a.indexOf('--name') + 1], 'bast-1');
        assert.equal(a[a.indexOf('--resource-group') + 1], 'rg');
        assert.equal(a[a.indexOf('--target-resource-id') + 1], '/subs/x/vm1');
      }],
  ]) {
    const { calls, spawnFn } = makeSpawnRecorder();
    const tun = new Tunnel({ id: 'p1', ...opts, remotePort: 7900, spawnFn, onState: () => {} });
    tun.start();
    await waitFor(() => calls.length === 1, `spawn for ${cmd}`);
    assert.equal(calls[0].cmd, cmd, 'the command word comes from the CLI`s builder');
    check(calls[0].args);
    // A surviving literal would be handed to the vendor CLI as a port named
    // "{port}" and fail at dial time, not here.
    assert.ok(!calls[0].args.some((a) => String(a).includes('{port}')),
      `no literal {port} survives for ${cmd}`);
    assert.ok(calls[0].args.some((a) => String(a).includes(String(tun.localPort))),
      `the picked local port reaches ${cmd}`);
    assert.equal(calls[0].opts.detached, true, `${cmd} forks helpers — it must lead its own group`);
    tun.stop();
  }
});

test('manager: a namespace or zone change restarts the tunnel, an identical sync does not', async () => {
  for (const [a, b, flag, want] of [
    [{ kubectl: { target: 'svc/x', namespace: 'prod' } }, { kubectl: { target: 'svc/x', namespace: 'staging' } }, '-n', 'staging'],
    [{ gcloud: { instance: 'vm', zone: 'us-central1-a' } }, { gcloud: { instance: 'vm', zone: 'europe-west1-b' } }, '--zone', 'europe-west1-b'],
  ]) {
    const { calls, spawnFn } = makeSpawnRecorder();
    const mgr = new TunnelManager({ spawnFn, onState: () => {} });
    mgr.sync([{ id: 'a', ...a, remotePort: 7900 }]);
    await waitFor(() => calls.length === 1, 'first tunnel');
    await waitFor(() => mgr.urlFor('a'), 'a up');
    mgr.sync([{ id: 'a', ...b, remotePort: 7900 }]);
    // settleOr + a direct assert: a waitFor here would surface a sameCloud that
    // ignores the selector as a TIMEOUT, which reads like a hung suite and says
    // nothing about what was expected.
    await settleOr(() => calls.length === 2);
    assert.equal(calls.length, 2, `a ${flag} change must restart — sameCloud has to compare every field`);
    assert.equal(calls[1].args[calls[1].args.indexOf(flag) + 1], want);
    mgr.sync([{ id: 'a', ...b, remotePort: 7900 }]);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(calls.length, 2, 'an identical sync is a no-op — sync runs on every settings write');
    mgr.stopAll();
  }
});

test('manager: retyping a destination as a DIFFERENT kind restarts the tunnel', async (t) => {
  const { calls, spawnFn } = makeSpawnRecorder();
  const mgr = new TunnelManager({ spawnFn, onState: () => {} });
  t.after(() => mgr.stopAll());
  // The SAME identifying value under two different kinds — deliberately, so
  // this test isolates the kind check. With different values it would pass even
  // with the kind comparison removed, on the field difference alone, and would
  // silently stop testing the thing it is named for.
  mgr.sync([{ id: 'a', ssm: { target: 'same-value' }, remotePort: 7900 }]);
  await waitFor(() => calls.length === 1, 'ssm tunnel');
  await waitFor(() => mgr.urlFor('a'), 'a up');
  mgr.sync([{ id: 'a', kubectl: { target: 'same-value' }, remotePort: 7900 }]);
  await settleOr(() => calls.length === 2);
  assert.equal(calls.length, 2, 'a kind change must restart — sameCloud compares kind first');
  assert.equal(calls[1].cmd, 'kubectl');
});

test('hasCloudTransport: every kind, and only with its required fields', () => {
  const { hasCloudTransport } = require('../peer-tunnel');
  assert.equal(hasCloudTransport({ ssm: { target: 'i-0a' } }), true);
  assert.equal(hasCloudTransport({ kubectl: { target: 'svc/x' } }), true);
  assert.equal(hasCloudTransport({ gcloud: { instance: 'vm' } }), true);
  assert.equal(hasCloudTransport({ az: { bastion: 'b', resourceGroup: 'rg', target: '/s/x' } }), true);
  // az needs all three: a partial block has nothing dialable, and answering
  // true here would give the peer a tunnel that never opens — an eternally "offline" peer with no explanation.
  assert.equal(hasCloudTransport({ az: { bastion: 'b' } }), false,
    'a partial az block has nothing dialable — answering true gives the peer a tunnel that never opens');
  assert.equal(hasCloudTransport({ gcloud: { zone: 'z' } }), false, 'a selector alone is not a destination');
  assert.equal(hasCloudTransport({ url: 'http://x' }), false);
  assert.equal(hasCloudTransport({ sshHost: 'box' }), false, 'ssh is not a CLOUD transport');
  assert.equal(hasCloudTransport(null), false);
});

test('sync: a saved peer with a hyphen-leading host spawns nothing, its neighbour does', async (t) => {
  const { calls, spawnFn } = makeSpawnRecorder();
  const mgr = new TunnelManager({ spawnFn });
  t.after(() => mgr.sync([]));
  mgr.sync([{ id: 'bad', sshHost: '-x' }, { id: 'good', sshHost: 'user@box' }]);
  const bad = () => mgr.statuses().find((s) => s.id === 'bad');
  await waitFor(() => calls.length >= 2 || (calls.length === 1 && bad().error), 'both attempts');
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].args[calls[0].args.length - 1], 'user@box');
  assert.strictEqual(bad().error, 'the ssh destination begins with a hyphen and would be read as an option');
});

test('manager: a refused destination hands the manager`s onState one down status with the reason', async (t) => {
  const handed = [];
  const mgr = new TunnelManager({
    spawnFn: () => assert.fail('a refused destination spawns nothing'),
    onState: (...a) => handed.push(a),
  });
  t.after(() => mgr.stopAll());
  mgr.sync([{ id: 'bad', sshHost: '-x' }]);
  await waitFor(() => mgr.statuses()[0].error, 'the refused attempt');
  assert.strictEqual(handed.length, 1);
  assert.deepStrictEqual(handed[0], ['bad', {
    id: 'bad', sshHost: '-x', remotePort: 7900, state: 'down', localPort: null,
    error: 'the ssh destination begins with a hyphen and would be read as an option', url: null,
  }]);
});
