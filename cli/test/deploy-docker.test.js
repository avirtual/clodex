'use strict';
// deploy-docker.test.js — the `deploy node <name> --docker` flavor: pure argv/host
// helpers, and the full flow through main.run against a FAKE docker child (the
// spawnFn seam) that records argv + env, prints a container id, and exits 0/1.
// Verify (hello poll) is injected via io.pollHello so no real wire is touched.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const D = require('../src/deploy');
const { startsWithPin } = require('../src/ssh-pin');
const { run } = require('../src/main');
const { mkTmpRoot } = require('../../test/lib/tmp-roots');

// ── pure helpers ─────────────────────────────────────────────────────────────

test('normalizeDockerHost: bare user@box → ssh://; scheme passed through', () => {
  assert.strictEqual(D.normalizeDockerHost('user@box'), 'ssh://user@box');
  assert.strictEqual(D.normalizeDockerHost('box'), 'ssh://box');
  assert.strictEqual(D.normalizeDockerHost('ssh://user@box'), 'ssh://user@box');
  assert.strictEqual(D.normalizeDockerHost('tcp://1.2.3.4:2375'), 'tcp://1.2.3.4:2375');
  assert.strictEqual(D.normalizeDockerHost(''), '');
});

test('dockerHostToSshDest: only ssh:// hosts, :port stripped, non-ssh → empty', () => {
  assert.strictEqual(D.dockerHostToSshDest('ssh://user@box'), 'user@box');
  assert.strictEqual(D.dockerHostToSshDest('ssh://user@box:2222'), 'user@box');
  assert.strictEqual(D.dockerHostToSshDest('ssh://box/path'), 'box');
  assert.strictEqual(D.dockerHostToSshDest('tcp://1.2.3.4:2375'), '');
  assert.strictEqual(D.dockerHostToSshDest(''), '');
});

test('dockerRunArgs: exact argv — name/hostname/loopback publish/state volumes', () => {
  const a = D.dockerRunArgs({ name: 'mybox', port: 7900, image: 'ghcr.io/avirtual/clodex:latest' });
  assert.deepStrictEqual(a, [
    'run', '-d', '--init',
    '--name', 'clodexctl-mybox',
    '--hostname', 'mybox',
    '--restart', 'unless-stopped',
    '-p', '127.0.0.1:7900:7900',
    '-v', 'clodexctl-mybox-data:/data',
    '-v', 'clodexctl-mybox-dot-clodex:/home/clodex/.clodex',
    '-v', 'clodexctl-mybox-dot-claude:/home/clodex/.claude',
    '-v', 'clodexctl-mybox-work:/home/clodex/work',
    '-v', 'clodexctl-mybox-dot-codex:/home/clodex/.codex',
    '-v', 'clodexctl-mybox-dot-config:/home/clodex/.config',
    '-v', 'clodexctl-mybox-local-share:/home/clodex/.local/share',
    'ghcr.io/avirtual/clodex:latest',
  ]);
});

test('dockerRunArgs: --no-wirescope adds -e CLODEX_WIRESCOPE=off (T49); absent by default', () => {
  const a = D.dockerRunArgs({ name: 'n', port: 7900, image: 'img:1', noWirescope: true });
  const i = a.indexOf('-e');
  assert.ok(i >= 0 && a[i + 1] === 'CLODEX_WIRESCOPE=off', '-e CLODEX_WIRESCOPE=off present');
  assert.strictEqual(a[a.length - 1], 'img:1');   // still image-last
  const b = D.dockerRunArgs({ name: 'n', port: 7900, image: 'img:1' });
  assert.ok(!b.includes('-e') && !b.join(' ').includes('CLODEX_WIRESCOPE'), 'no flag → no env');
});

test('dockerRunArgs: env-file + repeated volumes ride in order, image last', () => {
  const a = D.dockerRunArgs({ name: 'n', port: 8100, image: 'img:1', envFile: '/secrets/x.env', volumes: ['/host:/c:ro', 'vol:/d'] });
  assert.strictEqual(a[a.length - 1], 'img:1');
  assert.strictEqual(a.filter((x) => x === '--init').length, 1);
  assert.ok(a.includes('--env-file') && a.includes('/secrets/x.env'));
  assert.match(a.join(' '), /-p 127\.0\.0\.1:8100:7900/);
  // both -v passthroughs present after the data volume
  assert.match(a.join(' '), /-v clodexctl-n-data:\/data .*-v \/host:\/c:ro -v vol:\/d img:1/);
});

// ── flow: fake docker ────────────────────────────────────────────────────────

// A fake docker child (spawnFn shape): records cmd/argv/env, streams optional
// stderr, prints a container id on stdout, exits with `exitCode`.
function fakeDocker(rec, { id = 'deadbeefcafe0000', exitCode = 0, stderr = '', noContainer = false } = {}) {
  return (cmd, args, opts) => {
    rec.cmd = cmd; rec.args = args; rec.env = (opts && opts.env) || null;
    const child = new EventEmitter();
    child.pid = 4321;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => {
      if (stderr) child.stderr.emit('data', Buffer.from(stderr));
      if (exitCode === 0 && id) child.stdout.emit('data', Buffer.from(id + '\n'));
      const code = noContainer && args[0] === 'inspect' ? 1 : exitCode;
      child.emit('exit', code, null);
      child.emit('close', code, null);
    });
    child.kill = () => { rec.killed = true; };
    return child;
  };
}

const noSsh = async () => { throw new Error('no ssh in this test'); };

async function cli(argv, io = {}) {
  let stdout = '', stderr = '';
  const code = await run(argv, {
    stdout: (s) => (stdout += s),
    stderr: (s) => (stderr += s),
    env: {},
    sshRunFn: noSsh, sshReadFile: noSsh,
    contextsFile: io.contextsFile || path.join(os.tmpdir(), 'nonexistent-clodexctl', 'contexts.json'),
    ...io,
  });
  return { code, stdout, stderr };
}

function tmpCtxFile() {
  const dir = mkTmpRoot('clodexctl-docker-');
  return path.join(dir, 'contexts.json');
}

test('deploy docker saves into the contexts file as it is at save time, not the copy read before the deploy', async () => {
  const contextsFile = tmpCtxFile();
  fs.writeFileSync(contextsFile, JSON.stringify({ current: 'x', contexts: { x: { url: 'http://x' } } }));
  const { code, stderr } = await cli(['deploy', 'node', 'mybox', '--docker'], {
    spawnFn: fakeDocker({}),
    pollHello: async () => {
      fs.writeFileSync(contextsFile, JSON.stringify({ current: 'b', contexts: { x: { url: 'http://x' }, b: { url: 'http://b', token: 'tb' } } }));
      return { ok: true, hello: { app: 'clodex' } };
    },
    contextsFile,
  });
  assert.strictEqual(code, 0, stderr);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(Object.keys(saved.contexts).sort(), ['b', 'mybox', 'x']);
  assert.strictEqual(saved.contexts.b.token, 'tb');
  assert.strictEqual(saved.current, 'b');
});

test('deploy docker happy path: argv composed, verified, local url ctx saved', async () => {
  const rec = {};
  const pollCalls = [];
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 'mybox', '--docker'], {
    spawnFn: fakeDocker(rec),
    pollHello: async (ctx) => { pollCalls.push(ctx); return { ok: true, hello: { app: 'clodex', host: 'mybox', version: '9.9.9', caps: [] } }; },
    contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.strictEqual(rec.cmd, 'docker');
  assert.strictEqual(rec.args[0], 'run');
  assert.ok(rec.args.includes('clodexctl-mybox'));
  assert.strictEqual(rec.args[rec.args.length - 1], 'ghcr.io/avirtual/clodex:latest');
  assert.strictEqual(rec.env, null);   // local → no DOCKER_HOST override
  assert.match(stdout, /started container clodexctl-mybox \(deadbeefcafe\)/);
  assert.match(stdout, /verified — clodex host=mybox version=9\.9\.9/);
  assert.match(stdout, /context "mybox" saved/);
  assert.deepStrictEqual(pollCalls, [{ url: 'http://127.0.0.1:7900' }]);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  // deploy (t54): flavor + the container name. The ctx is "mybox"; the
  // container is clodexctl-mybox, and that prefix is the identifying name an
  // upgrade needs. No dockerHost — this is a LOCAL daemon.
  assert.deepStrictEqual(saved.contexts.mybox, {
    url: 'http://127.0.0.1:7900',
    deploy: { flavor: 'docker', container: 'clodexctl-mybox' },
  });
  assert.strictEqual(saved.current, 'mybox');
  // T55 audit: dockerRunArgs publishes ONLY the wire port (-p …:7900) — the web
  // GUI (8080) is mapped to NO host port, so a webPort pin would point `web` at
  // a port nothing publishes. Deliberately NO webPort here (unlike fargate,
  // whose SSM tunnel reaches any in-task port). See spec T55 journal.
  assert.strictEqual(saved.contexts.mybox.webPort, undefined, 'docker publishes no web port → no webPort stamp');
});

test('deploy docker --no-wirescope: -e CLODEX_WIRESCOPE=off rides the run argv', async () => {
  const rec = {};
  const { code } = await cli(['deploy', 'node', 'n', '--docker', '--no-wirescope', '--no-ctx'], {
    spawnFn: fakeDocker(rec),
    pollHello: async () => ({ ok: true, hello: { app: 'clodex' } }),
  });
  assert.strictEqual(code, 0);
  assert.match(rec.args.join(' '), /-e CLODEX_WIRESCOPE=off/);
});

test('deploy docker --wirescope: refused with exit 2 before any docker process starts', async () => {
  const spawns = [];
  const io = {
    spawnFn: (cmd, args, opts) => { spawns.push(cmd); return fakeDocker({})(cmd, args, opts); },
    pollHello: async () => ({ ok: true, hello: { app: 'clodex' } }),
  };
  const { code, stdout, stderr } = await cli(['deploy', 'node', 'n', '--docker', '--wirescope', '--no-ctx'], io);
  assert.deepStrictEqual([code, stdout, spawns], [2, '', []]);
  assert.ok(stderr.includes('--wirescope does not apply to --docker: every docker deploy starts a new container and keeps no wirescope choice from an earlier one, and without --no-wirescope this CLI adds no wirescope variable; to deploy without this CLI\'s off switch, leave out --no-wirescope'), stderr);
  assert.doesNotMatch(stderr, /\bon\b/i);
  const plain = await cli(['deploy', 'node', 'n', '--docker', '--no-ctx'], io);
  assert.strictEqual(plain.code, 0, plain.stderr);
  assert.ok(spawns.includes('docker'), 'control: the recorder sees the run without the flag');
});

test('deploy docker --tag/--image/--port/--volume: argv + non-default url', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const { code } = await cli(['deploy', 'node', 'n', '--docker', '--port', '8100', '--tag', 'v1.2.3', '--volume', '/h:/c:ro'], {
    spawnFn: fakeDocker(rec),
    pollHello: async () => ({ ok: true, hello: { app: 'clodex' } }),
    contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.strictEqual(rec.args[rec.args.length - 1], 'ghcr.io/avirtual/clodex:v1.2.3');
  assert.match(rec.args.join(' '), /-p 127\.0\.0\.1:8100:7900/);
  assert.match(rec.args.join(' '), /-v \/h:\/c:ro/);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(saved.contexts.n, {
    url: 'http://127.0.0.1:8100',
    deploy: { flavor: 'docker', container: 'clodexctl-n' },
  });
});

test('deploy docker --image overrides repo+tag entirely', async () => {
  const rec = {};
  const { code } = await cli(['deploy', 'node', 'n', '--docker', '--image', 'my.reg/clodex:pinned', '--tag', 'ignored'], {
    spawnFn: fakeDocker(rec),
    pollHello: async () => ({ ok: true, hello: {} }),
  });
  assert.strictEqual(code, 0);
  assert.strictEqual(rec.args[rec.args.length - 1], 'my.reg/clodex:pinned');
});

test('deploy docker refuses an --image that begins with a hyphen before docker runs or a context is saved', async () => {
  const contextsFile = tmpCtxFile();
  const reached = [];
  const rec = {};
  const inner = fakeDocker(rec);
  const io = {
    spawnFn: (...a) => { const child = inner(...a); reached.push(rec.args[rec.args.length - 1]); return child; },
    pollHello: async () => ({ ok: true, hello: {} }),
    contextsFile,
  };
  const refused = await cli(['deploy', 'node', 'n', '--docker', '--image', '-x'], io);
  assert.strictEqual(refused.code, 2);
  assert.strictEqual(refused.stderr, 'clodexctl: docker refuses --image — the image reference begins with a hyphen and would be read as an option\n');
  assert.deepStrictEqual(reached, []);
  assert.strictEqual(fs.existsSync(contextsFile), false);
  for (const image of ['x-', 'repo/-x:1']) {
    const { code, stderr } = await cli(['deploy', 'node', 'n', '--docker', '--image', image, '--no-ctx'], io);
    assert.strictEqual(code, 0, stderr);
  }
  assert.deepStrictEqual(reached, ['x-', 'repo/-x:1']);
});

test('deploy docker --host: DOCKER_HOST in child env, remote ssh ctx saved', async () => {
  const rec = {};
  const pollCalls = [];
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 'edge', '--docker', '--host', 'user@box', '--port', '8100'], {
    spawnFn: fakeDocker(rec),
    pollHello: async (ctx) => { pollCalls.push(ctx); return { ok: true, hello: { app: 'clodex', host: 'edge' } }; },
    contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.strictEqual(rec.env.DOCKER_HOST, 'ssh://user@box');
  assert.deepStrictEqual(pollCalls, [{ ssh: 'user@box', remotePort: 8100 }]);
  assert.match(stdout, /context "edge" saved/);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  // deploy (t54): the REMOTE docker entry's transport is byte-identical to what
  // the ssh flavor saves ({ssh: user@host}) — see the ambiguity test in
  // deploy.test.js. dockerHost is the normalized DOCKER_HOST, not the ssh dest:
  // a tcp:// daemon has no ssh dest at all.
  assert.deepStrictEqual(saved.contexts.edge, {
    ssh: 'user@box', remotePort: 8100,
    deploy: { flavor: 'docker', container: 'clodexctl-edge', dockerHost: 'ssh://user@box' },
  });
});

test('deploy docker --env-file: an unreadable file is left for docker to report', async () => {
  const rec = {};
  const { code } = await cli(['deploy', 'node', 'n', '--docker', '--env-file', '/nope/does/not/exist.env'], {
    spawnFn: fakeDocker(rec),
    pollHello: async () => ({ ok: true, hello: {} }),
  });
  assert.strictEqual(code, 0);   // we never stat/read it — docker would
  assert.ok(rec.args.includes('--env-file') && rec.args.includes('/nope/does/not/exist.env'));
});

test('deploy docker --env-file: a blank wire token is refused before any docker command, unless a _FILE line is there', async (t) => {
  const dir = mkTmpRoot('dockerblank-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const rows = [
    ['CLODEX_REMOTE_TOKEN=\n', {}, true],
    ['CLODEX_REMOTE_TOKEN=   \r\n', {}, true],
    ['CLODEX_REMOTE_TOKEN\n', { CLODEX_REMOTE_TOKEN: ' ' }, true],
    ['CLODEX_REMOTE_TOKEN=\nCLODEX_REMOTE_TOKEN_FILE=/run/t\n', {}, false],
    ['CLODEX_REMOTE_TOKEN=tok-made-up-1\n', {}, false],
    ['CLODEX_REMOTE_TOKEN\n', {}, false],
  ];
  for (const [i, [text, env, refused]] of rows.entries()) {
    const file = path.join(dir, `${i}.env`);
    fs.writeFileSync(file, text, { mode: 0o600 });
    const calls = [];
    const ok = fakeDocker({});
    const absent = fakeDocker({}, { exitCode: 1 });
    const { code, stderr } = await cli(['deploy', 'node', 'n', '--docker', '--no-ctx', '--env-file', file], {
      env,
      spawnFn: (cmd, args, opts) => { calls.push(args); return (args[0] === 'inspect' ? absent : ok)(cmd, args, opts); },
      pollHello: async () => ({ ok: true, hello: {} }),
    });
    if (refused) {
      assert.strictEqual(code, 2, `row ${i}`);
      assert.match(stderr, /sets CLODEX_REMOTE_TOKEN to an empty value, and a node started with it does not serve its peer wire — give it a value or remove the line/);
      assert.deepStrictEqual(calls, [], `row ${i}`);
    } else {
      assert.strictEqual(calls.filter((a) => a[0] === 'run' && a.includes('-d')).length, 1, `row ${i}: ENTER: the node was run`);
    }
  }
});

test('deploy docker: 401 during verify → success-with-note, ctx still saved', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 'gated', '--docker'], {
    spawnFn: fakeDocker(rec),
    pollHello: async () => ({ ok: true, tokenGated: true }),
    contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.match(stdout, /token-gated \(401\)/);
  assert.match(stdout, /context "gated" saved.*token-gated/);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(saved.contexts.gated, {
    url: 'http://127.0.0.1:7900',
    deploy: { flavor: 'docker', container: 'clodexctl-gated' },
  });
  assert.strictEqual(saved.contexts.gated.token, undefined);
});

test('deploy docker --dry-run: composes but spawns nothing, saves nothing', async () => {
  let spawned = false;
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--docker', '--host', 'user@box', '--dry-run'], {
    spawnFn: () => { spawned = true; throw new Error('should not spawn'); },
    pollHello: async () => { throw new Error('should not poll'); },
    contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.strictEqual(spawned, false);
  assert.match(stdout, /dry-run — would run docker to birth "n"/);
  assert.match(stdout, /DOCKER_HOST=ssh:\/\/user@box/);
  assert.match(stdout, /docker run -d --init --name clodexctl-n/);
  assert.strictEqual(fs.existsSync(contextsFile), false);
});

test('deploy docker --no-ctx: verifies but saves nothing', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--docker', '--no-ctx'], {
    spawnFn: fakeDocker(rec),
    pollHello: async () => ({ ok: true, hello: { app: 'clodex' } }),
    contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.match(stdout, /verified/);
  assert.doesNotMatch(stdout, /context .* saved/);
  assert.strictEqual(fs.existsSync(contextsFile), false);
});

test('deploy docker: ctx collision kept unless --force', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  fs.mkdirSync(path.dirname(contextsFile), { recursive: true });
  fs.writeFileSync(contextsFile, JSON.stringify({ current: null, contexts: { n: { url: 'http://old' } } }));
  const skip = await cli(['deploy', 'node', 'n', '--docker'], { spawnFn: fakeDocker(rec), pollHello: async () => ({ ok: true, hello: {} }), contextsFile });
  assert.strictEqual(skip.code, 0);
  assert.match(skip.stdout, /already exists — kept it/);
  assert.strictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.n.url, 'http://old');
  const force = await cli(['deploy', 'node', 'n', '--docker', '--force'], { spawnFn: fakeDocker({}), pollHello: async () => ({ ok: true, hello: {} }), contextsFile });
  assert.strictEqual(force.code, 0);
  assert.match(force.stdout, /context "n" updated/);
  assert.strictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.n.url, 'http://127.0.0.1:7900');
});

test('deploy docker: nonzero docker exit relays stderr → EXIT.SERVER, no verify/ctx', async () => {
  const rec = {};
  let polled = false;
  const contextsFile = tmpCtxFile();
  const { code, stderr } = await cli(['deploy', 'node', 'n', '--docker'], {
    spawnFn: fakeDocker(rec, { exitCode: 1, stderr: 'docker: Error response from daemon: conflict.\n' }),
    pollHello: async () => { polled = true; return { ok: true }; },
    contextsFile,
  });
  assert.strictEqual(code, 1);
  assert.match(stderr, /Error response from daemon/);   // docker's own stderr streamed through
  assert.strictEqual(polled, false);
  assert.strictEqual(fs.existsSync(contextsFile), false);
});

test('deploy docker: missing docker binary (ENOENT) → EXIT.SERVER + install hint', async () => {
  const { code, stderr } = await cli(['deploy', 'node', 'n', '--docker'], {
    spawnFn: () => { const e = new Error('spawn docker ENOENT'); e.code = 'ENOENT'; throw e; },
    pollHello: async () => ({ ok: true }),
  });
  assert.strictEqual(code, 1);
  assert.match(stderr, /is docker installed and on PATH\?/);
});

test('deploy docker: bad node name is a usage error, no spawn', async () => {
  let spawned = false;
  const { code, stderr } = await cli(['deploy', 'node', 'bad name!', '--docker'], {
    spawnFn: () => { spawned = true; throw new Error('x'); },
    pollHello: async () => ({ ok: true }),
  });
  assert.strictEqual(code, 2);
  assert.match(stderr, /bad node name/);
  assert.strictEqual(spawned, false);
});

test('deploy node --docker: no name → usage error', async () => {
  const { code, stderr } = await cli(['deploy', 'node', '--docker'], { spawnFn: () => { throw new Error('x'); }, pollHello: async () => ({ ok: true }) });
  assert.strictEqual(code, 2);
  assert.match(stderr, /deploy node needs a name/);
});

test('deploy docker --json: run + verify + context objects, no secrets', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--docker', '-o', 'json'], {
    spawnFn: fakeDocker(rec),
    pollHello: async () => ({ ok: true, hello: { app: 'clodex', host: 'n', version: '1.0', caps: [] } }),
    contextsFile,
  });
  assert.strictEqual(code, 0);
  const objs = stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(objs[0], { type: 'verify', ok: true, host: 'n', version: '1.0', caps: [] });
  assert.deepStrictEqual(objs[1], { type: 'context', action: 'added', name: 'n', tokenGated: false });
});

test('deploy docker --json: a failed docker run carries its stderr tail in the error object, not "above"', async () => {
  const contextsFile = tmpCtxFile();
  const { code, stdout, stderr } = await cli(['deploy', 'node', 'n', '--docker', '-o', 'json'], {
    spawnFn: fakeDocker({}, { exitCode: 125, stderr: 'docker: Error response from daemon: conflict.\n' }),
    pollHello: async () => { throw new Error('should not verify'); },
    contextsFile,
  });
  assert.strictEqual(code, 1);
  const err = stdout.trim().split('\n').map((l) => JSON.parse(l)).find((o) => o.type === 'error');
  assert.strictEqual(err.reason, 'docker-run-failed');
  assert.strictEqual(err.code, 125);
  assert.match(err.stderr, /Error response from daemon: conflict/);
  assert.doesNotMatch(stderr, /above/);
  assert.match(stderr, /stderr is in the JSON error object/);
});

test('deploy docker --json: the stderr tail is the last 20 real lines when docker\'s stderr ends in a newline', async () => {
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`);
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--docker', '-o', 'json'], {
    spawnFn: fakeDocker({}, { exitCode: 125, stderr: lines.join('\n') + '\n' }),
    pollHello: async () => { throw new Error('should not verify'); },
    contextsFile: tmpCtxFile(),
  });
  assert.strictEqual(code, 1);
  const err = stdout.trim().split('\n').map((l) => JSON.parse(l)).find((o) => o.type === 'error');
  assert.deepStrictEqual(err.stderr.split('\n'), lines.slice(-20));
});

test('deploy docker --json 401: verify tokenGated + context tokenGated', async () => {
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--docker', '-o', 'json'], {
    spawnFn: fakeDocker({}),
    pollHello: async () => ({ ok: true, tokenGated: true }),
    contextsFile,
  });
  assert.strictEqual(code, 0);
  const objs = stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(objs[0], { type: 'verify', ok: true, tokenGated: true });
  assert.deepStrictEqual(objs[1], { type: 'context', action: 'added', name: 'n', tokenGated: true });
});

test('deploy docker: verify timeout throws EXIT.SERVER, no ctx', async () => {
  const contextsFile = tmpCtxFile();
  const { code, stdout, stderr } = await cli(['deploy', 'node', 'n', '--docker'], {
    spawnFn: fakeDocker({}),
    pollHello: async () => { throw new (require('../src/errors').CliError)(1, 'container is up but its wire did not answer within 60s'); },
    contextsFile,
  });
  assert.strictEqual(code, 1);
  assert.ok(stdout.split('\n').includes('container started, but the wire did not answer: container is up but its wire did not answer within 60s'), stdout);
  assert.strictEqual(fs.existsSync(contextsFile), false);
});

// ── dispatch: --ssh routes to the ssh flavor ─────────────────────────────────

test('deploy node <name> --ssh routes to the ssh flavor', async () => {
  // A bad ssh dest reaches the ssh verb's validator (proves routing), not docker.
  const { code, stderr } = await cli(['deploy', 'node', 'n', '--ssh', 'host:7900', '--no-ctx'], { spawnFn: () => { throw new Error('x'); } });
  assert.strictEqual(code, 2);
  assert.match(stderr, /bad ssh destination/);
});

// ── unit: pollHello against a real local wire (url transport, no spawn) ───────

const http = require('node:http');

function tinyWire(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port, close: () => new Promise((r) => srv.close(r)) }));
  });
}

test('pollHello: 200 hello resolves { ok, hello } (real url transport)', async () => {
  const wire = await tinyWire((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ app: 'clodex', host: 'n', version: '1.0' }));
  });
  try {
    const r = await D.pollHello({ url: `http://127.0.0.1:${wire.port}` }, { timeoutMs: 3000, pollMs: 50 });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.hello.host, 'n');
  } finally { await wire.close(); }
});

test('pollHello: 401 short-circuits to tokenGated (no retry)', async () => {
  let hits = 0;
  const wire = await tinyWire((req, res) => { hits++; res.writeHead(401); res.end(JSON.stringify({ error: 'token required' })); });
  try {
    const r = await D.pollHello({ url: `http://127.0.0.1:${wire.port}` }, { timeoutMs: 3000, pollMs: 50 });
    assert.deepStrictEqual(r, { ok: true, tokenGated: true });
    assert.strictEqual(hits, 1);   // stopped on the first auth response
  } finally { await wire.close(); }
});

test('pollHello: 503 with the no-token marker stops after one request with the reason', async () => {
  const { EXIT } = require('../src/errors');
  let hits = 0;
  const wire = await tinyWire((req, res) => { hits++; res.writeHead(503, { 'Content-Type': 'text/plain' }); res.end('Refusing to serve: bound to a non-loopback address with no CLODEX_REMOTE_TOKEN set.'); });
  try {
    await assert.rejects(
      () => D.pollHello({ url: `http://127.0.0.1:${wire.port}` }, { timeoutMs: 3000, pollMs: 50 }),
      (e) => e.exitCode === EXIT.SERVER && e.reason === 'no-wire-token',
    );
    assert.strictEqual(hits, 1);
  } finally { await wire.close(); }
});

test('pollHello: 503 with another text is retried until the deadline', async () => {
  let hits = 0;
  const wire = await tinyWire((req, res) => { hits++; res.writeHead(503, { 'Content-Type': 'text/plain' }); res.end('starting up'); });
  try {
    await assert.rejects(
      () => D.pollHello({ url: `http://127.0.0.1:${wire.port}` }, { timeoutMs: 300, pollMs: 20 }),
      (e) => e.reason === undefined && /did not answer within/.test(e.message),
    );
    assert.ok(hits > 1, `hits ${hits}`);
  } finally { await wire.close(); }
});

const noTokenPoll = async () => {
  const { CliError } = require('../src/errors');
  throw Object.assign(new CliError(1, 'deploy docker (verify) failed: no CLODEX_REMOTE_TOKEN set'), { reason: 'no-wire-token' });
};

test('deploy docker: no wire token prints the two commands that fix it, saves no ctx', async () => {
  const contextsFile = tmpCtxFile();
  const local = await cli(['deploy', 'node', 'mybox', '--docker'], { spawnFn: fakeDocker({}), pollHello: noTokenPoll, contextsFile });
  assert.strictEqual(local.code, 1);
  assert.ok(local.stdout.endsWith([
    'container started, but the node refuses to serve its wire: it has no wire token.',
    'A node in a container needs CLODEX_REMOTE_TOKEN. Remove the container and deploy again with an env-file that sets it:',
    '  clodexctl undeploy node mybox --docker --keep-data',
    '  clodexctl deploy node mybox --docker --env-file <file>',
    '',
  ].join('\n')), local.stdout);
  assert.doesNotMatch(local.stdout, /did not answer/);
  const remote = await cli(['deploy', 'node', 'mybox', '--docker', '--host', 'user@box'], { spawnFn: fakeDocker({}), pollHello: noTokenPoll, contextsFile });
  assert.ok(remote.stdout.endsWith([
    'container started, but the node refuses to serve its wire: it has no wire token.',
    'A node in a container needs CLODEX_REMOTE_TOKEN. Remove the container and deploy again with an env-file that sets it:',
    '  clodexctl undeploy node mybox --docker --host user@box --keep-data',
    '  clodexctl deploy node mybox --docker --host user@box --env-file <file>',
    '',
  ].join('\n')), remote.stdout);
  assert.strictEqual(fs.existsSync(contextsFile), false);
});

test('deploy docker --json: no wire token emits its own error object, saves no ctx', async () => {
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--docker', '-o', 'json'], { spawnFn: fakeDocker({}), pollHello: noTokenPoll, contextsFile });
  assert.strictEqual(code, 1);
  const objs = stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(objs, [{ type: 'error', reason: 'no-wire-token', message: 'deploy docker (verify) failed: no CLODEX_REMOTE_TOKEN set' }]);
  assert.strictEqual(fs.existsSync(contextsFile), false);
});

test('pollHello: unreachable url retries then times out → EXIT.SERVER', async () => {
  const { EXIT } = require('../src/errors');
  // A port nobody listens on: every attempt is a connect failure until deadline.
  await assert.rejects(
    () => D.pollHello({ url: 'http://127.0.0.1:1' }, { timeoutMs: 300, pollMs: 50 }),
    (e) => e.exitCode === EXIT.SERVER && /did not answer within/.test(e.message),
  );
});

// ── t54: the ambiguity this pins ─────────────────────────────────────────────

// A fake ssh child for the SSH flavor (deploy.test.js's fakeSsh, minimal): the
// installer script rides stdin, a marker transcript plays back, exit 0.
function fakeSsh(rec) {
  return (cmd, args) => {
    rec.cmd = cmd; rec.args = args; rec.stdin = '';
    const child = new EventEmitter();
    child.pid = null;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = { on: () => {}, write: (s) => { rec.stdin += s; }, end: () => {
      setImmediate(() => {
        for (const l of ['::step clone', '::ok clone', '::done']) child.stdout.emit('data', Buffer.from(l + '\n'));
        child.emit('exit', 0, null);
        child.emit('close', 0, null);
      });
    } };
    child.kill = () => {};
    return child;
  };
}

test('t54: an ssh-flavor and a docker-flavor deploy of the SAME host are distinguishable in the store', async () => {
  // Both flavors really do write `{ssh: user@box}` — this test runs BOTH real
  // verbs into ONE contexts file and reads back what an `upgrade <ctx>` would
  // see. The premise is asserted, not assumed: if the transports ever stopped
  // colliding the field would be less load-bearing and this test should say so.
  const contextsFile = tmpCtxFile();
  fs.writeFileSync(contextsFile, JSON.stringify({ current: null, contexts: { viassh: { ssh: 'user@box' } } }));
  const sshRec = {};
  const { code: sshCode } = await cli(['deploy', 'node', 'viassh', '--ssh', 'user@box', '--force'], {
    spawnFn: fakeSsh(sshRec),
    probeHello: async () => ({ app: 'clodex', host: 'box', version: '9.9.9' }),
    contextsFile,
  });
  assert.strictEqual(sshCode, 0);

  const dockRec = {};
  const { code: dockCode } = await cli(['deploy', 'node', 'viadocker', '--docker', '--host', 'user@box'], {
    spawnFn: fakeDocker(dockRec),
    pollHello: async () => ({ ok: true, hello: { app: 'clodex' } }),
    contextsFile,
  });
  assert.strictEqual(dockCode, 0);

  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  const a = saved.contexts.viassh, b = saved.contexts.viadocker;
  // The premise: identical transports, written by two different flavors.
  assert.strictEqual(a.ssh, 'user@box');
  assert.strictEqual(b.ssh, 'user@box');
  assert.strictEqual(a.ssh, b.ssh, 'premise: the transport really is ambiguous between these two flavors');
  // The field is what tells them apart — and it is the ONLY thing that does.
  assert.strictEqual(a.deploy.flavor, 'ssh',
    'the ssh flavor must stamp flavor "ssh"; anything else and an upgrade routes this node down the wrong path');
  assert.strictEqual(b.deploy.flavor, 'docker',
    'the docker flavor must stamp flavor "docker" — these two entries have IDENTICAL transports, so a wrong or missing flavor here means an upgrade would re-run the ssh installer against a container node');
  // …with the names each flavor's upgrade would actually need: a host to
  // re-run the installer over, versus a container to re-pull and recreate.
  assert.strictEqual(a.deploy.host, 'user@box');
  assert.strictEqual(b.deploy.container, 'clodexctl-viadocker');
  assert.strictEqual(b.deploy.dockerHost, 'ssh://user@box');
  // Both survive a real validating load — no migration, no special-casing.
  const loaded = require('../src/contexts').load(contextsFile, { warn: () => {} });
  assert.doesNotThrow(() => require('../src/contexts').validateEntry(loaded.contexts.viassh));
  assert.doesNotThrow(() => require('../src/contexts').validateEntry(loaded.contexts.viadocker));
});

test('deploy docker --host rejects an ssh destination that is not a plain user@host', async () => {
  const { EXIT } = require('../src/errors');
  const rec = {};
  const contextsFile = tmpCtxFile();
  const { code, stderr } = await cli(['deploy', 'node', 'edge', '--docker', '--host=-oProxyCommand=id'], {
    spawnFn: fakeDocker(rec),
    pollHello: async () => ({ ok: true, hello: { app: 'clodex' } }),
    contextsFile,
  });
  assert.strictEqual(code, EXIT.USAGE, stderr);
  assert.match(stderr, /bad --host ssh destination/);
  assert.strictEqual(rec.cmd, undefined, 'docker never ran');
  assert.ok(!fs.existsSync(contextsFile), 'no ctx saved');
});

test('deploy docker --host rejects a destination that starts with a dash even without an =', async () => {
  const { EXIT } = require('../src/errors');
  for (const bad of ['-Jjump', '-Fconf']) {
    const rec = {};
    const { code } = await cli(['deploy', 'node', 'edge', '--docker', `--host=${bad}`], {
      spawnFn: fakeDocker(rec), pollHello: async () => ({ ok: true, hello: {} }), contextsFile: tmpCtxFile(),
    });
    assert.strictEqual(code, EXIT.USAGE, bad);
    assert.strictEqual(rec.cmd, undefined, bad);
  }
});

const mountsOf = (argv) => argv.flatMap((a, i) => (a === '-v' ? [argv[i + 1]] : []));

test('dockerRunArgs: a --volume on or above a state path replaces that default and no other', () => {
  const ALL = [
    'clodexctl-n-data:/data',
    'clodexctl-n-dot-clodex:/home/clodex/.clodex',
    'clodexctl-n-dot-claude:/home/clodex/.claude',
    'clodexctl-n-work:/home/clodex/work',
    'clodexctl-n-dot-codex:/home/clodex/.codex',
    'clodexctl-n-dot-config:/home/clodex/.config',
    'clodexctl-n-local-share:/home/clodex/.local/share',
  ];
  const rows = [
    ['mine:/home/clodex/work', ['clodexctl-n-work:/home/clodex/work']],
    ['/srv/state:/home/clodex/.clodex/:ro', ['clodexctl-n-dot-clodex:/home/clodex/.clodex']],
    ['/data', ['clodexctl-n-data:/data']],
    ['C:/state:/home/clodex/.codex', ['clodexctl-n-dot-codex:/home/clodex/.codex']],
    ['mine:/home/clodex/.local', ['clodexctl-n-local-share:/home/clodex/.local/share']],
    ['mine:/home/clodex/work/repo', []],
    ['mine:/home/clodex/workshop', []],
    ['/data:/elsewhere', []],
  ];
  for (const [volume, dropped] of rows) {
    const got = mountsOf(D.dockerRunArgs({ name: 'n', image: 'img:1', volumes: [volume] }));
    assert.deepStrictEqual(got, [...ALL.filter((m) => !dropped.includes(m)), volume], volume);
  }
});

const STATE_PATHS = [
  ['data', '/data'],
  ['dot-clodex', '/home/clodex/.clodex'],
  ['dot-claude', '/home/clodex/.claude'],
  ['work', '/home/clodex/work'],
  ['dot-codex', '/home/clodex/.codex'],
  ['dot-config', '/home/clodex/.config'],
  ['local-share', '/home/clodex/.local/share'],
];

test('STATE_VOLUMES are the state mounts of the Helm chart', () => {
  const yaml = fs.readFileSync(path.join(__dirname, '..', 'deploy', 'helm', 'clodex', 'templates', 'statefulset.yaml'), 'utf8');
  const chart = [...yaml.matchAll(/^\s*- \{ name: state, mountPath: ([^,\s]+),\s*subPath: (\S+) \}$/gm)].map((m) => [m[2], m[1]]);
  assert.strictEqual(yaml.match(/name: state, /g).length, chart.length, 'ENTER: every state mount of the chart is read');
  assert.deepStrictEqual(chart, STATE_PATHS);
  assert.deepStrictEqual(D.STATE_VOLUMES.map((pair) => [...pair]), STATE_PATHS);
});

test('the image makes every state path and gives it to the node\'s user', () => {
  const dockerfile = fs.readFileSync(path.join(__dirname, '..', '..', 'docker', 'web', 'Dockerfile'), 'utf8');
  const run = dockerfile.replace(/\\\n/g, ' ').split('\n').find((l) => /^RUN mkdir -p \/data /.test(l));
  assert.ok(run, 'ENTER: the RUN line that makes /data');
  const [mkdir, ...rest] = run.split('&&').map((s) => s.trim());
  assert.ok(rest.includes('chown -R clodex:clodex /data /home/clodex'), run);
  const made = mkdir.split(/\s+/);
  for (const [, statePath] of STATE_PATHS) assert.ok(made.includes(statePath), statePath);
  for (const [, statePath] of D.STATE_VOLUMES) assert.ok(made.includes(statePath), statePath);
});

const PIN = {
  keyType: 'ssh-ed25519', blob: 'AAAAC3NzaC1lZDI1NTE5AAAAIF0LhpqnG69Zlfw7WtuFEqPePLLceXsN10Lf+wFoAz4U',
  host: 'box.example', user: 'user', port: 22,
};
const EDGE_DEP = { flavor: 'docker', container: 'clodexctl-edge', dockerHost: 'ssh://user@box' };
const EDGE = { ssh: 'user@box', deploy: EDGE_DEP };
const EDGE_PORT = { ssh: 'user@box', remotePort: 8100, deploy: EDGE_DEP };
const EDGE_PINNED = { ssh: 'user@box', sshPin: PIN, deploy: EDGE_DEP };
const EDGE_PORT_PINNED = { ssh: 'user@box', remotePort: 8100, sshPin: PIN, deploy: EDGE_DEP };
const EDGE_LOCAL = { url: 'http://127.0.0.1:7900', deploy: { flavor: 'docker', container: 'clodexctl-edge' } };
const PORT_8100 = ['--port', '8100'];

for (const [name, argv, saved, ctx, pinned, rewrite, want] of [
  ['the same destination and port', ['--host', 'user@box'], EDGE_PINNED,
    { ssh: 'user@box', remotePort: 7900, sshPin: PIN }, true, null, EDGE_PINNED],
  ['the same destination as a url, on another port than the default', ['--host', 'ssh://user@box', ...PORT_8100], EDGE_PORT_PINNED,
    { ssh: 'user@box', remotePort: 8100, sshPin: PIN }, true, null, EDGE_PORT_PINNED],
  ['the pin gone from the file at save time', ['--host', 'user@box'], EDGE_PINNED,
    { ssh: 'user@box', remotePort: 7900, sshPin: PIN }, true, EDGE, EDGE],
  ['another destination', ['--host', 'user@box'], { ...EDGE_PINNED, ssh: 'user@other' },
    { ssh: 'user@box', remotePort: 7900 }, false, null, EDGE],
  ['another port', ['--host', 'user@box', ...PORT_8100], EDGE_PINNED,
    { ssh: 'user@box', remotePort: 8100 }, false, null, EDGE_PORT],
  ['no --host', [], EDGE_PINNED,
    { url: 'http://127.0.0.1:7900' }, false, null, EDGE_LOCAL],
  ['a saved entry with no pin', ['--host', 'user@box'], { ...EDGE, token: 'tok-made-up-1' },
    { ssh: 'user@box', remotePort: 7900 }, false, null, { ssh: 'user@box', token: 'tok-made-up-1', deploy: EDGE_DEP }],
]) {
  test(`deploy docker over a saved context, ${name}: the check ${pinned ? 'gets the pin' : 'gets no pin'}`, async () => {
    const contextsFile = tmpCtxFile();
    const write = (edge) => fs.writeFileSync(contextsFile, JSON.stringify({ current: 'edge', contexts: { edge } }));
    write(saved);
    const spawnFn = fakeDocker({});
    const sshRunFn = async () => { throw new Error('not run behind a stub poll'); };
    const polls = [];
    const { code, stderr } = await cli(['deploy', 'node', 'edge', '--docker', '--force', ...argv], {
      spawnFn, sshRunFn, contextsFile,
      pollHello: async (...args) => { polls.push(args); if (rewrite) write(rewrite); return { ok: true, hello: { app: 'clodex' } }; },
    });
    assert.strictEqual(code, 0, stderr);
    const pinDir = path.join(path.dirname(contextsFile), 'pins');
    assert.deepStrictEqual(polls, [[ctx, pinned ? { spawnFn, sshRunFn, pinDir } : { spawnFn }]]);
    assert.strictEqual(fs.readFileSync(contextsFile, 'utf8'), `${JSON.stringify({ current: 'edge', contexts: { edge: want } }, null, 2)}\n`);
  });
}

test('deploy docker reads the pin before docker runs: a file rewritten during the run does not take the pin from the check', async () => {
  const contextsFile = tmpCtxFile();
  const write = (edge) => fs.writeFileSync(contextsFile, JSON.stringify({ current: 'edge', contexts: { edge } }));
  write(EDGE_PINNED);
  const docker = fakeDocker({});
  let rewrites = 0;
  const spawnFn = (cmd, args, opts) => {
    if (args[0] === 'run') { rewrites++; write(EDGE); }
    return docker(cmd, args, opts);
  };
  const sshRunFn = async () => { throw new Error('not run behind a stub poll'); };
  const polls = [];
  const { code, stderr } = await cli(['deploy', 'node', 'edge', '--docker', '--force', '--host', 'user@box'], {
    spawnFn, sshRunFn, contextsFile,
    pollHello: async (...args) => { polls.push(args); return { ok: true, hello: { app: 'clodex' } }; },
  });
  assert.strictEqual(code, 0, stderr);
  assert.strictEqual(rewrites, 1, 'ENTER: the file was rewritten by the docker run step');
  const pinDir = path.join(path.dirname(contextsFile), 'pins');
  assert.deepStrictEqual(polls, [[{ ssh: 'user@box', remotePort: 7900, sshPin: PIN }, { spawnFn, sshRunFn, pinDir }]]);
  assert.strictEqual(fs.readFileSync(contextsFile, 'utf8'), `${JSON.stringify({ current: 'edge', contexts: { edge: EDGE } }, null, 2)}\n`);
});

test('pollHello: a pin refusal ends the wait after one attempt and is thrown as it is', async () => {
  const pinDir = path.join(mkTmpRoot('clodexctl-dockerpin-'), 'pins');
  const runs = [];
  const sshRunFn = async (args) => { runs.push(args); return { code: 255, stdout: '', stderr: '' }; };
  const spawnFn = () => { throw new Error('nothing is spawned after a refusal'); };
  const pollMs = 1500;
  const started = Date.now();
  await assert.rejects(D.pollHello({ ssh: 'user@box', remotePort: 7900, sshPin: PIN }, { spawnFn, sshRunFn, pinDir, timeoutMs: 3000, pollMs }), (e) => {
    assert.deepStrictEqual([e.exitCode, e.message, e.pinReason], [3, 'the ssh host key pin of this context could not be used (settings-unreadable), nothing was sent', 'settings-unreadable']);
    return true;
  });
  assert.ok(Date.now() - started < pollMs, 'no sleep');
  assert.strictEqual(runs.length, 1);
});

const PIN_REFUSED = 'the ssh host key pin of this context could not be used (settings-unreadable), nothing was sent';

async function pinRefusedDeploy(extra) {
  const contextsFile = tmpCtxFile();
  const before = JSON.stringify({ current: 'edge', contexts: { edge: EDGE_PINNED } });
  fs.writeFileSync(contextsFile, before);
  const runs = [];
  const sshRunFn = async (args) => { runs.push(args); return { code: 255, stdout: '', stderr: '' }; };
  const out = await cli(['deploy', 'node', 'edge', '--docker', '--force', '--host', 'user@box', ...extra], { spawnFn: fakeDocker({}), sshRunFn, contextsFile });
  assert.strictEqual(runs.length, 1, 'ENTER: the pin was checked once');
  assert.strictEqual(fs.readFileSync(contextsFile, 'utf8'), before);
  return out;
}

test('deploy docker: a pin refusal says the wire was not checked and exits 3', async () => {
  const { code, stdout, stderr } = await pinRefusedDeploy([]);
  assert.strictEqual(code, 3, stderr);
  assert.ok(stdout.split('\n').includes(`container started, but the wire was not checked: ${PIN_REFUSED}`), stdout);
  assert.doesNotMatch(stdout + stderr, /did not answer/);
});

test('deploy docker -o json: a pin refusal keeps the verify-failed error object', async () => {
  const { code, stdout, stderr } = await pinRefusedDeploy(['-o', 'json']);
  assert.strictEqual(code, 3, stderr);
  const objs = stdout.trim().split('\n').map((l) => JSON.parse(l)).filter((o) => o.type === 'error');
  assert.deepStrictEqual(objs, [{ type: 'error', reason: 'verify-failed', message: PIN_REFUSED }]);
});

const UNREADABLE_WARNING = 'the contexts file could not be used (not-json), so this run cannot tell whether a saved context holds an ssh host key pin for this destination; the check of the node after the start goes over an ssh call that is not pinned';

async function warningDeploy(contextsText, argv, spawnFn = fakeDocker({})) {
  const contextsFile = tmpCtxFile();
  if (contextsText !== null) fs.writeFileSync(contextsFile, contextsText);
  const polls = [];
  const out = await cli(['deploy', 'node', 'edge', '--docker', '--no-ctx', ...argv], {
    spawnFn, contextsFile,
    pollHello: async (...args) => { polls.push(args); return { ok: true, hello: { app: 'clodex' } }; },
  });
  return { ...out, polls, spawnFn };
}

test('deploy docker --host over a contexts file that cannot be parsed warns once and checks without a pin', async () => {
  const { code, stdout, stderr, polls, spawnFn } = await warningDeploy('{ not json', ['--host', 'user@box'], fakeDocker({}, { stderr: 'pulling\n' }));
  assert.strictEqual(code, 0, stderr);
  assert.strictEqual(stderr, `warning: ${UNREADABLE_WARNING}\npulling\n`);
  assert.match(stdout, /^verified — /m);
  assert.deepStrictEqual(polls, [[{ ssh: 'user@box', remotePort: 7900 }, { spawnFn }]]);
});

test('deploy docker -o json --host over a contexts file that cannot be parsed emits one warning object', async () => {
  const { code, stdout, stderr } = await warningDeploy('{ not json', ['--host', 'user@box', '-o', 'json']);
  assert.strictEqual(code, 0, stderr);
  const objs = stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(objs.filter((o) => o.type === 'warning'), [{ type: 'warning', text: UNREADABLE_WARNING }]);
  assert.strictEqual(stderr, '');
});

for (const [name, contextsText, argv] of [
  ['no --host over a contexts file that cannot be parsed', '{ not json', []],
  ['--host tcp over a contexts file that cannot be parsed', '{ not json', ['--host', 'tcp://box.example:2375']],
  ['--host with no contexts file', null, ['--host', 'user@box']],
  ['--host over a readable contexts file', JSON.stringify({ current: null, contexts: {} }), ['--host', 'user@box']],
]) {
  test(`deploy docker ${name} prints no warning`, async () => {
    const { code, stdout, stderr, polls } = await warningDeploy(contextsText, argv);
    assert.strictEqual(code, 0, stderr);
    assert.strictEqual(polls.length, 1, 'ENTER: the run reached the check');
    assert.match(stdout, /^started container [^\n]*\nverified — /);
    assert.doesNotMatch(stdout + stderr, /warning/);
  });
}

test('pollHello with a pin checks the call through the given ssh runner and spawns that call', async () => {
  const pinDir = path.join(mkTmpRoot('clodexctl-dockerpin-'), 'pins');
  const pinPath = path.join(pinDir, '622986cb107e864d873a9e5d782f1967.pin');
  const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'ssh-pin', name), 'utf8');
  const runs = [];
  const spawned = [];
  const sshRunFn = async (args) => {
    runs.push(args);
    return { code: 0, stderr: '', stdout: runs.length === 1
      ? fixture('G-default.txt').replace(/^(userknownhostsfile|globalknownhostsfile) .*$/gm, `$1 ${path.join(pinDir, 'absent')}`)
      : fixture('GP-pinned.txt').replace(/^userknownhostsfile .*$/m, `userknownhostsfile ${pinPath}`) };
  };
  const spawnFn = (cmd, args) => {
    spawned.push(args);
    const child = new EventEmitter();
    child.pid = null;
    child.stderr = new EventEmitter();
    setImmediate(() => child.emit('exit', 255, null));
    return child;
  };
  await assert.rejects(D.pollHello({ ssh: 'user@box', remotePort: 7900, sshPin: PIN }, { spawnFn, sshRunFn, pinDir, timeoutMs: 0, pollMs: 0 }),
    { exitCode: 1, message: /^container is up but its wire did not answer within 0s: tunnel command exited before the (?:port|socket) opened$/ });
  assert.strictEqual(spawned.length, 1, 'ENTER: one call was spawned');
  assert.strictEqual(startsWithPin(spawned[0], pinPath), true);
  assert.deepStrictEqual(runs, [['-G', 'user@box'], ['-G', ...spawned[0]]]);
});

function within(pending) {
  let guard;
  const late = new Promise((r) => { guard = setTimeout(() => r('still pending'), 1000); });
  return Promise.race([pending, late]).finally(() => clearTimeout(guard));
}

function handDocker(opts = {}) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = new EventEmitter();
  return { child, pending: D.runDocker({ args: ['ps'], spawnFn: () => child, ...opts }) };
}

test('runDocker: output read after exit is in stdout once close comes', async () => {
  const { child, pending } = handDocker();
  child.emit('exit', 0, null);
  await new Promise((r) => setImmediate(r));
  child.stdout.emit('data', Buffer.from('late-chunk\n'));
  child.emit('close', 0, null);
  assert.deepStrictEqual(await pending, { code: 0, stdout: 'late-chunk' });
});

test('runDocker: exit with no close resolves after the grace', async () => {
  const { child, pending } = handDocker({ closeGraceMs: 20 });
  child.stdout.emit('data', Buffer.from('early\n'));
  child.emit('exit', 3, null);
  assert.deepStrictEqual(await within(pending), { code: 3, stdout: 'early' });
});

test('runDocker: stderr that arrives after the grace resolved does not reach onStderr', async () => {
  const errs = [];
  const { child, pending } = handDocker({ closeGraceMs: 20, onStderr: (s) => errs.push(s) });
  child.stderr.emit('data', Buffer.from('early err'));
  child.emit('exit', 0, null);
  await pending;
  child.stderr.emit('data', Buffer.from('late err'));
  assert.deepStrictEqual(errs, ['early err']);
});

test('runDocker: stderr that arrives after an error rejected does not reach onStderr', async () => {
  const errs = [];
  const { child, pending } = handDocker({ onStderr: (s) => errs.push(s) });
  child.emit('error', new Error('made-up failure'));
  await assert.rejects(pending, /made-up failure/);
  child.stderr.emit('data', Buffer.from('late err'));
  assert.deepStrictEqual(errs, []);
});

test('runDocker: the code is the one exit reported, not the one close reports', async () => {
  const { child, pending } = handDocker();
  child.emit('exit', 0, null);
  child.emit('close', 9, null);
  assert.deepStrictEqual(await pending, { code: 0, stdout: '' });
});

test('runDocker: an error before exit rejects, and a later exit starts no grace timer', async (t) => {
  const timers = t.mock.method(global, 'setTimeout');
  const delays = () => timers.mock.calls.map((c) => c.arguments[1]);
  const failed = handDocker({ closeGraceMs: 20 });
  failed.child.emit('error', new Error('made-up failure'));
  failed.child.emit('exit', 0, null);
  failed.child.emit('close', 0, null);
  await assert.rejects(failed.pending, /made-up failure/);
  assert.strictEqual(delays().filter((d) => d === 20).length, 0);
  const exited = handDocker({ closeGraceMs: 20 });
  exited.child.emit('exit', 0, null);
  assert.strictEqual(delays().filter((d) => d === 20).length, 1);
  exited.child.emit('close', 0, null);
  await exited.pending;
});

const HELD = 'tok-made-up-1';
const BOX = ['--host', 'user@box'];
const LOCAL_DEP = { flavor: 'docker', container: 'clodexctl-edge' };
const HELD_EDGE = { ssh: 'user@box', token: HELD, deploy: EDGE_DEP };
const HELD_LOCAL = { url: 'http://127.0.0.1:7900', token: HELD, deploy: LOCAL_DEP };
const OTHER_CONTAINER = { ssh: 'user@box', token: HELD, deploy: { flavor: 'docker', container: 'clodexctl-other', dockerHost: 'ssh://user@box' } };

async function forcedDeploy(saved, argv, { during = null, probe = { ok: true, hello: { app: 'clodex' } } } = {}) {
  const contextsFile = tmpCtxFile();
  const write = (edge) => fs.writeFileSync(contextsFile, JSON.stringify({ current: 'edge', contexts: { edge } }));
  write(saved);
  const out = await cli(['deploy', 'node', 'edge', '--docker', '--force', ...argv], {
    spawnFn: fakeDocker({}), contextsFile,
    pollHello: async () => { if (during) write(during); return probe; },
  });
  assert.strictEqual(out.code, 0, out.stderr);
  assert.ok(!(out.stdout + out.stderr).includes(HELD), 'the held token is not printed');
  return { ...out, file: fs.readFileSync(contextsFile, 'utf8') };
}

const wholeFile = (edge) => `${JSON.stringify({ current: 'edge', contexts: { edge } }, null, 2)}\n`;

for (const [name, argv, saved, during, want] of [
  ['K1 an entry with a pin', BOX, { ssh: 'user@box', token: HELD, sshPin: PIN, deploy: EDGE_DEP }, null,
    { ssh: 'user@box', token: 'tok-made-up-1', sshPin: PIN, deploy: EDGE_DEP }],
  ['K2 another port than the default', [...BOX, ...PORT_8100], { ssh: 'user@box', remotePort: 8100, token: HELD, deploy: EDGE_DEP }, null,
    { ssh: 'user@box', remotePort: 8100, token: 'tok-made-up-1', deploy: EDGE_DEP }],
  ['K3 a local run', [], HELD_LOCAL, null,
    { url: 'http://127.0.0.1:7900', token: 'tok-made-up-1', deploy: LOCAL_DEP }],
  ['K4 a token written during the wait', BOX, EDGE, HELD_EDGE,
    { ssh: 'user@box', token: 'tok-made-up-1', deploy: EDGE_DEP }],
]) {
  test(`deploy docker --force keeps a held token: ${name}`, async () => {
    const { file } = await forcedDeploy(saved, argv, { during });
    assert.strictEqual(file, wholeFile(want));
  });
}

for (const [name, argv, saved, during, want] of [
  ['N1 another destination', BOX, { ssh: 'user@other', token: HELD, deploy: EDGE_DEP }, null, EDGE],
  ['N2 another port', [...BOX, ...PORT_8100], HELD_EDGE, null, EDGE_PORT],
  ['N3 another container', BOX, OTHER_CONTAINER, null, EDGE],
  ['N4 another deploy flavor', BOX, { ssh: 'user@box', token: HELD, deploy: { ...EDGE_DEP, flavor: 'ssh' } }, null, EDGE],
  ['N4 no deploy block', BOX, { ssh: 'user@box', token: HELD }, null, EDGE],
  ['N5 another docker host', BOX, { ssh: 'user@box', token: HELD, deploy: { ...EDGE_DEP, dockerHost: 'ssh://user@other' } }, null, EDGE],
  ['N6 a remote entry that also names a url', BOX, { ssh: 'user@box', url: 'http://127.0.0.1:7900', token: HELD, deploy: EDGE_DEP }, null, EDGE],
  ['N6 a local entry that also names ssh', [], { url: 'http://127.0.0.1:7900', ssh: 'user@other', token: HELD, deploy: LOCAL_DEP }, null, EDGE_LOCAL],
  ['N7 a token removed during the wait', BOX, HELD_EDGE, EDGE, EDGE],
  ['N8 an empty token', BOX, { ssh: 'user@box', token: '', deploy: EDGE_DEP }, null, EDGE],
  ['N8 a token that is a number', BOX, { ssh: 'user@box', token: 7, deploy: EDGE_DEP }, null, EDGE],
  ['N9 a local url on another port', [], { url: 'http://127.0.0.1:8100', token: HELD, deploy: LOCAL_DEP }, null, EDGE_LOCAL],
  ['N9 a local url by host name', [], { url: 'http://localhost:7900', token: HELD, deploy: LOCAL_DEP }, null, EDGE_LOCAL],
]) {
  test(`deploy docker --force does not keep a held token: ${name}`, async () => {
    const { file } = await forcedDeploy(saved, argv, { during });
    assert.strictEqual(file, wholeFile(want));
  });
}

for (const [name, envText, env, want] of [
  ['D1 another token in the env-file', 'CLODEX_REMOTE_TOKEN=tok-made-up-2\n', {}, { ssh: 'user@box', deploy: EDGE_DEP }],
  ['D2 the same token in the env-file', 'CLODEX_REMOTE_TOKEN=tok-made-up-1\n', {}, { ssh: 'user@box', token: 'tok-made-up-1', deploy: EDGE_DEP }],
  ['D3 another token in the environment, named by a bare env-file line', 'CLODEX_REMOTE_TOKEN\n', { CLODEX_REMOTE_TOKEN: 'tok-made-up-2' }, { ssh: 'user@box', deploy: EDGE_DEP }],
  ['D4 no token line in the env-file', 'FOO=bar\n', {}, { ssh: 'user@box', token: 'tok-made-up-1', deploy: EDGE_DEP }],
]) {
  test(`deploy docker --force --env-file over a held token: ${name}`, async () => {
    const contextsFile = tmpCtxFile();
    fs.writeFileSync(contextsFile, JSON.stringify({ current: 'edge', contexts: { edge: { ssh: 'user@box', token: 'tok-made-up-1', deploy: EDGE_DEP } } }));
    const envFile = path.join(path.dirname(contextsFile), 'node.env');
    fs.writeFileSync(envFile, envText, { mode: 0o600 });
    const { code, stdout, stderr } = await cli(['deploy', 'node', 'edge', '--docker', '--force', '--host', 'user@box', '--env-file', envFile], {
      env, contextsFile, spawnFn: fakeDocker({}, { noContainer: true }), pollHello: async () => ({ ok: true, hello: { app: 'clodex' } }),
    });
    assert.strictEqual(code, 0, stderr);
    assert.strictEqual(fs.readFileSync(contextsFile, 'utf8'), wholeFile(want));
    for (const token of ['tok-made-up-1', 'tok-made-up-2']) assert.ok(!(stdout + stderr).includes(token));
  });
}

const TCP = ['--host', 'tcp://box.example:2375'];
const TCP_DEP = { flavor: 'docker', container: 'clodexctl-edge', dockerHost: 'tcp://box.example:2375' };

for (const [name, saved, want] of [
  ['T1 the same tcp docker host keeps a held token', { url: 'http://127.0.0.1:7900', token: 'tok-made-up-1', deploy: TCP_DEP },
    { url: 'http://127.0.0.1:7900', token: 'tok-made-up-1', deploy: TCP_DEP }],
  ['T2 a held token of the local daemon is not kept for a tcp docker host', { url: 'http://127.0.0.1:7900', token: 'tok-made-up-1', deploy: LOCAL_DEP },
    { url: 'http://127.0.0.1:7900', deploy: TCP_DEP }],
]) {
  test(`deploy docker --force over tcp: ${name}`, async () => {
    const { file } = await forcedDeploy(saved, TCP, {});
    assert.strictEqual(file, wholeFile(want));
  });
}

const GATED = { ok: true, tokenGated: true };
const GATED_CONTEXT = { type: 'context', action: 'overwritten', name: 'edge', tokenGated: true };
const contextEvent = (stdout) => stdout.trim().split('\n').map((l) => JSON.parse(l)).find((o) => o.type === 'context');

test('deploy docker over a held token: the last line says it was kept and asks for none', async () => {
  const { stdout } = await forcedDeploy(HELD_EDGE, BOX, { probe: GATED });
  const last = stdout.trimEnd().split('\n').pop();
  assert.ok(last.includes('(the context kept the token it held)'), last);
  assert.ok(!last.includes('add your token'), last);
});

test('deploy docker -o json over a held token: the context event says tokenKept', async () => {
  const { stdout } = await forcedDeploy(HELD_EDGE, [...BOX, '-o', 'json'], { probe: GATED });
  assert.deepStrictEqual(contextEvent(stdout), { ...GATED_CONTEXT, tokenKept: true });
});

test('deploy docker -o json over an entry whose token is not kept: no tokenKept key', async () => {
  const { stdout } = await forcedDeploy(OTHER_CONTAINER, [...BOX, '-o', 'json'], { probe: GATED });
  assert.deepStrictEqual(contextEvent(stdout), GATED_CONTEXT);
});
