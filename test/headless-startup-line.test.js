'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { until } = require('./lib/poll');
const { hostRoots, launchHeadless } = require('./helpers/host-launch');

async function listener() {
  const srv = net.createServer((sock) => sock.destroy());
  await new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(0, '127.0.0.1', resolve); });
  return { port: srv.address().port, close: () => new Promise((resolve) => { srv.close(resolve); }) };
}

async function ports(t, held) {
  const wire = await listener();
  const web = await listener();
  for (const [name, one] of [['wire', wire], ['web', web]]) {
    if (held === name) t.after(one.close);
    else await one.close();
  }
  return { wire: wire.port, web: web.port };
}

const ROWS = [
  {
    title: 'peer wire and web up', held: null, webHost: '127.0.0.1',
    line: (p) => `INFO  [startup]  startup complete — peer wire on ${p.wire}, web on ${p.web}, 0 sessions restored`,
  },
  {
    title: 'web port held by another program', held: 'web', webHost: '127.0.0.1',
    line: (p) => `WARN  [startup]  startup incomplete — peer wire on ${p.wire}, web not listening on ${p.web} (port already in use), 0 sessions restored`,
  },
  {
    title: 'peer wire port held, web page on every address with no token', held: 'wire', webHost: '',
    line: (p) => `WARN  [startup]  startup incomplete — peer wire not listening on ${p.wire} (port already in use), web on ${p.web} answers 503 (no token on a non-loopback address), 0 sessions restored`,
  },
  {
    title: 'one shell restored, one record that cannot start, one archived', held: null, webHost: '127.0.0.1',
    seats: (cwd) => [
      { name: 'shell', type: 'bash', cwd, workspaceId: 'default' },
      { name: 'gone', type: 'bash', cwd: path.join(cwd, 'gone'), workspaceId: 'default' },
      { name: 'asleep', type: 'claude', cwd, workspaceId: 'default', archivedAt: 1 },
    ],
    line: (p) => `INFO  [startup]  startup complete — peer wire on ${p.wire}, web on ${p.web}, 1 session restored (1 failed)`,
  },
  {
    title: 'setup failed, nothing restored', held: null, webHost: '127.0.0.1', env: { CLODEX_SETUP_FAILED: '1' },
    line: (p) => `INFO  [startup]  startup complete — peer wire on ${p.wire}, web on ${p.web}, 0 sessions restored, 1 workspace not restored (setup failed)`,
  },
];

for (const { title, held, webHost, seats, env, line } of ROWS) {
  test(`a real headless node logs one startup line: ${title}`, async (t) => {
    const { root, folders } = hostRoots('startup-line-');
    const F = folders();
    const p = await ports(t, held);
    if (seats) fs.writeFileSync(path.join(F.data, 'sessions.json'), JSON.stringify(seats(root)));
    const host = launchHeadless(t, root, {
      ...F,
      extra: { CLODEX_WEB_PORT: String(p.web), CLODEX_WEB_HOST: webHost, CLODEX_REMOTE_ENABLE: '1', CLODEX_REMOTE_PORT: String(p.wire), ...env },
    });
    await host.waitFor(/startup (?:in)?complete/);
    assert.strictEqual(host.out.closed, false, 'the node is still running');
    host.proc.kill('SIGTERM');
    await until(() => host.out.closed, 60000);
    assert.deepStrictEqual({ code: host.out.code, signal: host.out.signal }, { code: 0, signal: null }, host.dump());
    const lines = fs.readFileSync(path.join(F.home, 'clodex.log'), 'utf8').split('\n')
      .filter((l) => /startup (?:in)?complete/.test(l));
    assert.deepStrictEqual(lines.map((l) => l.replace(/^\S+ {2}/, '')), [line(p)]);
    t.diagnostic(lines[0]);
  });
}
