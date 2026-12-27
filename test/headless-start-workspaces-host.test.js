'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { hostRoots, launchHeadless } = require('./helpers/host-launch');

test('a real node with CLODEX_WORKSPACES empty starts the shells of every workspace', async (t) => {
  const { root, folders } = hostRoots('start-ws-host-');
  const F = folders();
  fs.writeFileSync(path.join(F.data, 'workspaces.json'), JSON.stringify([{ id: 'default', name: 'Workspace' }, { id: 'b', name: 'B' }]));
  fs.writeFileSync(path.join(F.data, 'sessions.json'), JSON.stringify([
    { name: 'a1', type: 'bash', cwd: root, workspaceId: 'default' },
    { name: 'b1', type: 'bash', cwd: root, workspaceId: 'b' },
    { name: 'b2', type: 'bash', cwd: root, workspaceId: 'b', archivedAt: 1 },
  ]));
  const host = launchHeadless(t, root, { ...F, waitMs: 4000, extra: { CLODEX_WORKSPACES: '' } });
  await host.waitFor(/startup complete/);
  assert.match(host.out.stdout, /workspaces to restore: default \(1 session\), b \(1 session\)\n/);
  assert.match(host.out.stdout, /restored workspace default: 1 entry\n[\s\S]*restored workspace b: 2 entries\n[\s\S]*startup complete — no listeners asked for, 2 sessions restored\n/);
  host.proc.kill('SIGTERM');
  assert.strictEqual((await host.exited).code, 0, host.dump());
});
