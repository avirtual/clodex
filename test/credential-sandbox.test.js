'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createCliHooks } = require('../cli-hooks');
const { buildCredentialSandbox, closesDataFolder, seatTmpDir, nodeSecretReadDeny, deniedRead } = require('../credential-sandbox');
const { DM_STORE_FILE } = require('../dm-store');
const { mkTmpRoot } = require('./lib/tmp-roots');

function seededRoot() {
  const root = mkTmpRoot('clx-credsb-');
  for (const d of ['projects', 'teams', 'cli', 'boxes', 'sessions', 'run']) fs.mkdirSync(path.join(root, d), { recursive: true });
  return root;
}

test('buildCredentialSandbox: every seat\'s resolved MCP file is read-denied, both layouts', () => {
  const root = seededRoot();
  const g = buildCredentialSandbox({ registryDir: root, list: [], home: '/h' });
  const runGlob = path.join(root, 'run', '*', 'mcp.json');
  const seatGlob = path.join(root, 'sessions', '*', 'run', 'mcp.json');
  for (const p of [runGlob, seatGlob]) {
    assert.ok(g.sandbox.filesystem.denyRead.includes(p), `denyRead lists ${p}`);
    assert.ok(g.sandbox.credentials.files.some((f) => f.path === p && f.mode === 'deny'), `credentials.files lists ${p}`);
    assert.ok(g.deny.includes(`Read(/${p})`), `permissions deny Read(/${p})`);
    assert.ok(g.deny.includes(`Edit(/${p})`), `permissions deny Edit(/${p})`);
  }
  const inBox = buildCredentialSandbox({ registryDir: root, list: [], home: '/h', inBox: true });
  assert.ok(inBox.deny.includes(`Read(/${runGlob})`), 'the file-tool deny survives inside a box');
});

test('buildCredentialSandbox: the agent-socket credential is read- and edit-denied as a file', () => {
  const root = seededRoot();
  const g = buildCredentialSandbox({ registryDir: root, list: [], home: '/h' });
  const cred = path.join(root, 'run', '.agent-sock.cred');
  assert.deepStrictEqual(g.deny.filter((r) => r.includes('.agent-sock.cred')), [`Read(/${cred})`, `Edit(/${cred})`]);
  assert.ok(g.sandbox.credentials.files.some((f) => f.path === cred && f.mode === 'deny'));
  assert.ok(g.sandbox.filesystem.denyRead.includes(cred));
});

test('buildCredentialSandbox: a monitor watcher\'s cred file is read- and edit-denied in both layouts', () => {
  const root = seededRoot();
  const g = buildCredentialSandbox({ registryDir: root, list: [], home: '/h' });
  for (const cred of [path.join(root, 'monitors', '*', '*.cred'), path.join(root, 'sessions', '*', 'monitors', '*.cred')]) {
    assert.ok(g.deny.includes(`Read(/${cred})`), `permissions deny Read(/${cred})`);
    assert.ok(g.deny.includes(`Edit(/${cred})`), `permissions deny Edit(/${cred})`);
    assert.ok(g.sandbox.credentials.files.some((f) => f.path === cred && f.mode === 'deny'));
    assert.ok(g.sandbox.filesystem.denyRead.includes(cred));
  }
});

test('buildCredentialSandbox: the selection\'s ${NAME}s join the env deny, deduped with the group names', () => {
  const root = seededRoot();
  const g = buildCredentialSandbox({ registryDir: root, list: ['~/.config/gh'], home: '/h', mcpSecretNames: ['JIRA_TOKEN', 'GH_TOKEN', '', 7] });
  assert.deepStrictEqual(g.sandbox.credentials.envVars, [
    { name: 'GITHUB_TOKEN', mode: 'deny' },
    { name: 'GH_TOKEN', mode: 'deny' },
    { name: 'JIRA_TOKEN', mode: 'deny' },
  ]);
  const none = buildCredentialSandbox({ registryDir: root, list: [], home: '/h' });
  assert.strictEqual(Object.prototype.hasOwnProperty.call(none.sandbox.credentials, 'envVars'), false);
});

function expectedFilesystem(R, ud) {
  const denyRead = [
    `${R}/cli/contexts.json`, `${R}/teams/*/sandbox.json`, `${R}/boxes`, '/h/.clodex/cli/contexts.json',
    `${R}/run/*/mcp.json`, `${R}/sessions/*/run/mcp.json`, `${R}/peer-outbox/outbox-key`, `${R}/run/.agent-sock.cred`,
    `${R}/sessions/*/seat.json`, `${R}/sessions/*/.seat.json.tmp.*`, `${R}/sessions/*/client-token`, `${R}/accounts/*/.credentials.json`,
    `${R}/accounts/*/settings.json`, `${R}/accounts/*/settings.json.tmp`, `${R}/monitors/*/*.cred`, `${R}/sessions/*/monitors/*.cred`, `${R}/teams/*/.sandbox.json.tmp.*`, `${R}/assistant/op-tokens.json`, `${R}/assistant/.op-tokens.json.tmp.*`,
    '/h/.claude/.credentials.json', '/h/.claude.json', '/h/.clodent/settings.json',
    '/h/.config/clodex/tokens', '/h/.config/systemd/user/clodex.service.d', '/run/clodex-tokens',
    ...(ud ? ['/ud/remote.env', '/ud/ui-settings.json*', '/ud/env-scopes.json*', '/ud/sessions.json*', '/ud/wire-hold-entries.json', '/ud/env-override.env',
      '/ud/.ui-settings.json*', '/ud/.env-scopes.json*', '/ud/.sessions.json*', '/ud/.wire-hold-entries.json.tmp.*', '/ud/remote.env.tmp', '/ud/.node-record.json', '/ud/..node-record.json.tmp.*',
      '/ud/dm-store.sqlite', '/ud/dm-store.sqlite-wal', '/ud/dm-store.sqlite-shm', '/ud/dm-store.sqlite-journal', '/ud/sandbox*/auth.env', '/ud/sandbox*/auth.env.tmp', '/ud/sandbox*/box.env', '/ud/sandbox*/tokens/*', '/ud/tokens'] : []),
  ];
  const denyWrite = [
    '~/.claude', '~/.claude.json', '~/.zshrc', '~/.zprofile', '~/.zshenv', '~/.zlogin', '~/.zlogout', '~/.bashrc', '~/.bash_profile', '~/.bash_login', '~/.profile',
    '~/.gitconfig', '~/.config/git', '~/.config/fish', '~/.codex', '~/.clodent', '~/Library/LaunchAgents', '~/.ssh',
    `${R}/boxes`, `${R}/cli`, `${R}/run`, `${R}/sessions`, `${R}/teams`, `${R}/plugins`, `${R}/operator-clients.json`, '/Applications/Clodex.app',
    ...(ud ? ['/ud'] : []),
  ];
  return { filesystem: { allowWrite: ['/'], denyRead, denyWrite }, files: denyRead.map((p) => ({ path: p, mode: 'deny' })) };
}

test('buildCredentialSandbox: a userDataPath read-denies its token and secret stores and write-denies the whole dir', () => {
  const R = seededRoot();
  const g = buildCredentialSandbox({ registryDir: R, list: [], home: '/h', userDataPath: '/ud' });
  const want = expectedFilesystem(R, true);
  assert.deepStrictEqual(g.sandbox.filesystem, want.filesystem);
  assert.deepStrictEqual(g.sandbox.credentials, { files: want.files });
  const udRules = g.deny.filter((r) => r.includes('//ud'));
  assert.deepStrictEqual(udRules, [
    'Read(//ud/remote.env)', 'Edit(//ud/remote.env)',
    'Read(//ud/ui-settings.json*)', 'Edit(//ud/ui-settings.json*)',
    'Read(//ud/env-scopes.json*)', 'Edit(//ud/env-scopes.json*)',
    'Read(//ud/sessions.json*)', 'Edit(//ud/sessions.json*)',
    'Read(//ud/wire-hold-entries.json)', 'Edit(//ud/wire-hold-entries.json)',
    'Read(//ud/env-override.env)', 'Edit(//ud/env-override.env)',
    'Read(//ud/.ui-settings.json*)', 'Edit(//ud/.ui-settings.json*)',
    'Read(//ud/.env-scopes.json*)', 'Edit(//ud/.env-scopes.json*)',
    'Read(//ud/.sessions.json*)', 'Edit(//ud/.sessions.json*)',
    'Read(//ud/.wire-hold-entries.json.tmp.*)', 'Edit(//ud/.wire-hold-entries.json.tmp.*)',
    'Read(//ud/remote.env.tmp)', 'Edit(//ud/remote.env.tmp)',
    'Read(//ud/.node-record.json)', 'Edit(//ud/.node-record.json)',
    'Read(//ud/..node-record.json.tmp.*)', 'Edit(//ud/..node-record.json.tmp.*)',
    'Read(//ud/dm-store.sqlite)', 'Edit(//ud/dm-store.sqlite)',
    'Read(//ud/dm-store.sqlite-wal)', 'Edit(//ud/dm-store.sqlite-wal)',
    'Read(//ud/dm-store.sqlite-shm)', 'Edit(//ud/dm-store.sqlite-shm)',
    'Read(//ud/dm-store.sqlite-journal)', 'Edit(//ud/dm-store.sqlite-journal)',
    'Read(//ud/sandbox*/auth.env)', 'Edit(//ud/sandbox*/auth.env)',
    'Read(//ud/sandbox*/auth.env.tmp)', 'Edit(//ud/sandbox*/auth.env.tmp)',
    'Read(//ud/sandbox*/box.env)', 'Edit(//ud/sandbox*/box.env)',
    'Read(//ud/sandbox*/tokens/*)', 'Edit(//ud/sandbox*/tokens/*)',
    'Read(//ud/tokens/**)', 'Edit(//ud/tokens/**)',
    'Edit(//ud/**)',
  ]);
});

test('buildCredentialSandbox: the whole deny list for a source-install data dir holds the node token folders and the service drop-ins', () => {
  const R = seededRoot();
  const g = buildCredentialSandbox({ registryDir: R, list: [], home: '/h', userDataPath: '/h/.config/clodex' });
  assert.deepStrictEqual(g.deny, [
    `Read(/${R}/cli/contexts.json)`,
    `Edit(/${R}/cli/contexts.json)`,
    `Read(/${R}/teams/*/sandbox.json)`,
    `Edit(/${R}/teams/*/sandbox.json)`,
    `Read(/${R}/boxes/**)`,
    `Edit(/${R}/boxes/**)`,
    'Read(//h/.clodex/cli/contexts.json)',
    'Edit(//h/.clodex/cli/contexts.json)',
    `Read(/${R}/run/*/mcp.json)`,
    `Edit(/${R}/run/*/mcp.json)`,
    `Read(/${R}/sessions/*/run/mcp.json)`,
    `Edit(/${R}/sessions/*/run/mcp.json)`,
    `Read(/${R}/peer-outbox/outbox-key)`,
    `Edit(/${R}/peer-outbox/outbox-key)`,
    `Read(/${R}/run/.agent-sock.cred)`,
    `Edit(/${R}/run/.agent-sock.cred)`,
    `Read(/${R}/sessions/*/seat.json)`,
    `Edit(/${R}/sessions/*/seat.json)`,
    `Read(/${R}/sessions/*/.seat.json.tmp.*)`,
    `Edit(/${R}/sessions/*/.seat.json.tmp.*)`,
    `Read(/${R}/sessions/*/client-token)`,
    `Edit(/${R}/sessions/*/client-token)`,
    `Read(/${R}/accounts/*/.credentials.json)`,
    `Edit(/${R}/accounts/*/.credentials.json)`,
    `Read(/${R}/accounts/*/settings.json)`,
    `Edit(/${R}/accounts/*/settings.json)`,
    `Read(/${R}/accounts/*/settings.json.tmp)`,
    `Edit(/${R}/accounts/*/settings.json.tmp)`,
    `Read(/${R}/monitors/*/*.cred)`,
    `Edit(/${R}/monitors/*/*.cred)`,
    `Read(/${R}/sessions/*/monitors/*.cred)`,
    `Edit(/${R}/sessions/*/monitors/*.cred)`,
    `Read(/${R}/teams/*/.sandbox.json.tmp.*)`,
    `Edit(/${R}/teams/*/.sandbox.json.tmp.*)`,
    `Read(/${R}/assistant/op-tokens.json)`,
    `Edit(/${R}/assistant/op-tokens.json)`,
    `Read(/${R}/assistant/.op-tokens.json.tmp.*)`,
    `Edit(/${R}/assistant/.op-tokens.json.tmp.*)`,
    'Read(//h/.claude/.credentials.json)',
    'Edit(//h/.claude/.credentials.json)',
    'Read(//h/.claude.json)',
    'Edit(//h/.claude.json)',
    'Read(//h/.clodent/settings.json)',
    'Edit(//h/.clodent/settings.json)',
    'Read(//h/.config/clodex/tokens/**)',
    'Edit(//h/.config/clodex/tokens/**)',
    'Read(//h/.config/systemd/user/clodex.service.d/**)',
    'Edit(//h/.config/systemd/user/clodex.service.d/**)',
    'Read(//run/clodex-tokens/**)',
    'Edit(//run/clodex-tokens/**)',
    'Read(//h/.config/clodex/remote.env)',
    'Edit(//h/.config/clodex/remote.env)',
    'Read(//h/.config/clodex/ui-settings.json*)',
    'Edit(//h/.config/clodex/ui-settings.json*)',
    'Read(//h/.config/clodex/env-scopes.json*)',
    'Edit(//h/.config/clodex/env-scopes.json*)',
    'Read(//h/.config/clodex/sessions.json*)',
    'Edit(//h/.config/clodex/sessions.json*)',
    'Read(//h/.config/clodex/wire-hold-entries.json)',
    'Edit(//h/.config/clodex/wire-hold-entries.json)',
    'Read(//h/.config/clodex/env-override.env)',
    'Edit(//h/.config/clodex/env-override.env)',
    'Read(//h/.config/clodex/.ui-settings.json*)',
    'Edit(//h/.config/clodex/.ui-settings.json*)',
    'Read(//h/.config/clodex/.env-scopes.json*)',
    'Edit(//h/.config/clodex/.env-scopes.json*)',
    'Read(//h/.config/clodex/.sessions.json*)',
    'Edit(//h/.config/clodex/.sessions.json*)',
    'Read(//h/.config/clodex/.wire-hold-entries.json.tmp.*)',
    'Edit(//h/.config/clodex/.wire-hold-entries.json.tmp.*)',
    'Read(//h/.config/clodex/remote.env.tmp)',
    'Edit(//h/.config/clodex/remote.env.tmp)',
    'Read(//h/.config/clodex/.node-record.json)',
    'Edit(//h/.config/clodex/.node-record.json)',
    'Read(//h/.config/clodex/..node-record.json.tmp.*)',
    'Edit(//h/.config/clodex/..node-record.json.tmp.*)',
    'Read(//h/.config/clodex/dm-store.sqlite)',
    'Edit(//h/.config/clodex/dm-store.sqlite)',
    'Read(//h/.config/clodex/dm-store.sqlite-wal)',
    'Edit(//h/.config/clodex/dm-store.sqlite-wal)',
    'Read(//h/.config/clodex/dm-store.sqlite-shm)',
    'Edit(//h/.config/clodex/dm-store.sqlite-shm)',
    'Read(//h/.config/clodex/dm-store.sqlite-journal)',
    'Edit(//h/.config/clodex/dm-store.sqlite-journal)',
    'Read(//h/.config/clodex/sandbox*/auth.env)',
    'Edit(//h/.config/clodex/sandbox*/auth.env)',
    'Read(//h/.config/clodex/sandbox*/auth.env.tmp)',
    'Edit(//h/.config/clodex/sandbox*/auth.env.tmp)',
    'Read(//h/.config/clodex/sandbox*/box.env)',
    'Edit(//h/.config/clodex/sandbox*/box.env)',
    'Read(//h/.config/clodex/sandbox*/tokens/*)',
    'Edit(//h/.config/clodex/sandbox*/tokens/*)',
    'Edit(~/.claude)',
    'Edit(~/.claude/**)',
    'Edit(~/.claude.json)',
    'Edit(~/.claude.json/**)',
    'Edit(~/.zshrc)',
    'Edit(~/.zshrc/**)',
    'Edit(~/.zprofile)',
    'Edit(~/.zprofile/**)',
    'Edit(~/.zshenv)',
    'Edit(~/.zshenv/**)',
    'Edit(~/.zlogin)',
    'Edit(~/.zlogin/**)',
    'Edit(~/.zlogout)',
    'Edit(~/.zlogout/**)',
    'Edit(~/.bashrc)',
    'Edit(~/.bashrc/**)',
    'Edit(~/.bash_profile)',
    'Edit(~/.bash_profile/**)',
    'Edit(~/.bash_login)',
    'Edit(~/.bash_login/**)',
    'Edit(~/.profile)',
    'Edit(~/.profile/**)',
    'Edit(~/.gitconfig)',
    'Edit(~/.gitconfig/**)',
    'Edit(~/.config/git)',
    'Edit(~/.config/git/**)',
    'Edit(~/.config/fish)',
    'Edit(~/.config/fish/**)',
    'Edit(~/.codex)',
    'Edit(~/.codex/**)',
    'Edit(~/.clodent)',
    'Edit(~/.clodent/**)',
    'Edit(~/Library/LaunchAgents)',
    'Edit(~/Library/LaunchAgents/**)',
    'Edit(~/.ssh)',
    'Edit(~/.ssh/**)',
    `Edit(/${R}/cli/**)`,
    `Edit(/${R}/run/**)`,
    `Edit(/${R}/sessions/**)`,
    `Edit(/${R}/teams/**)`,
    `Edit(/${R}/plugins)`,
    `Edit(/${R}/plugins/**)`,
    `Edit(/${R}/operator-clients.json)`,
    'Edit(//Applications/Clodex.app/**)',
    'Edit(//h/.config/clodex/**)',
  ]);
});

test('buildCredentialSandbox: files under the token folders and the drop-in folder are read-denied, a seat\'s temp folder and worktree are not', () => {
  const R = seededRoot();
  const g = buildCredentialSandbox({ registryDir: R, list: [], home: '/h', userDataPath: '/ud', cwd: '/h/work/wt' });
  const covered = (p) => g.sandbox.filesystem.denyRead.filter((d) => p === d || p.startsWith(`${d}/`));
  for (const [file, by] of [
    ['/ud/tokens/claude-token', '/ud/tokens'],
    ['/h/.config/clodex/tokens/remote-token', '/h/.config/clodex/tokens'],
    ['/h/.config/systemd/user/clodex.service.d/claude-token.conf', '/h/.config/systemd/user/clodex.service.d'],
    ['/run/clodex-tokens/web-token', '/run/clodex-tokens'],
  ]) assert.deepStrictEqual(covered(file), [by], file);
  const tmp = seatTmpDir({ root: R, name: 's', uid: 501 });
  for (const p of [`${tmp}/scratch`, '/h/work/wt/index.js']) assert.deepStrictEqual(covered(p), [], p);
});

test('buildCredentialSandbox: without a userDataPath only the userData entries are left out, the plugin and client-grants denies stay', () => {
  const R = seededRoot();
  const g = buildCredentialSandbox({ registryDir: R, list: [], home: '/h' });
  const want = expectedFilesystem(R, false);
  assert.deepStrictEqual(g.sandbox.filesystem, want.filesystem);
  assert.deepStrictEqual(g.sandbox.credentials, { files: want.files });
  assert.strictEqual(g.deny.length, 94);
});

test('buildCredentialSandbox: a userData dir holding the registry keeps its file denies but drops the whole-dir write deny', () => {
  const R = seededRoot();
  const ud = path.dirname(R);
  const g = buildCredentialSandbox({ registryDir: R, list: [], home: '/h', userDataPath: ud });
  assert.strictEqual(g.sandbox.filesystem.denyWrite.includes(ud), false);
  assert.strictEqual(g.deny.includes(`Edit(/${ud}/**)`), false);
  assert.ok(g.sandbox.filesystem.denyRead.includes(path.join(ud, 'remote.env')));
  assert.ok(g.sandbox.filesystem.denyWrite.includes(path.join(ud, 'env-override.env')));
  assert.ok(g.sandbox.filesystem.denyWrite.includes(path.join(ud, 'remote.env')));
  for (const f of ['env-scopes.json*', '.env-scopes.json*', 'sessions.json*', '.sessions.json*', 'ui-settings.json*', '.ui-settings.json*',
    'dm-store.sqlite', 'dm-store.sqlite-wal', 'dm-store.sqlite-shm', 'dm-store.sqlite-journal']) {
    assert.ok(g.sandbox.filesystem.denyWrite.includes(path.join(ud, f)), f);
  }
  const same = buildCredentialSandbox({ registryDir: R, list: [], home: '/h', userDataPath: R });
  assert.strictEqual(same.sandbox.filesystem.denyWrite.includes(R), false);
});

test('setupClaudeHook hands the userData dir to the sandbox', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'cli-hooks.js'), 'utf8');
  assert.ok(/buildCredentialSandbox\(\{[^}]*userDataPath: getUserDataPath \? getUserDataPath\(\) : null,/.test(src));
  const engine = fs.readFileSync(path.join(__dirname, '..', 'engine.js'), 'utf8');
  const call = engine.slice(engine.indexOf('createCliHooks({'), engine.indexOf('\n});', engine.indexOf('createCliHooks({')));
  assert.ok(call.includes('getUserDataPath: () => userDataPath,'));
});

test('setupClaudeHook hands mcpSecretNames to the sandbox only for a protected seat', () => {
  const root = seededRoot();
  const h = createCliHooks({
    REGISTRY_DIR: root,
    memoryStore: { list: () => [] },
    getUiSettings: () => ({ get: () => ({ statusline: { claude: [], claudeCommand: '' } }) }),
    nodeInterp: process.execPath,
  });
  const prior = process.env.CLODEX_IN_SANDBOX;
  delete process.env.CLODEX_IN_SANDBOX;
  try {
    const at = (name, protect) => JSON.parse(fs.readFileSync(
      h.setupClaudeHook(name, null, null, [], [], [], null, null, [], false, null, protect, ['JIRA_TOKEN']), 'utf-8'));
    assert.deepStrictEqual(at('p1', []).sandbox.credentials.envVars, [{ name: 'JIRA_TOKEN', mode: 'deny' }]);
    assert.strictEqual(at('p2', null).sandbox, undefined);
  } finally {
    if (prior !== undefined) process.env.CLODEX_IN_SANDBOX = prior;
  }
});

test('session-manager derives mcpSecretNames from the applied selection and passes it to setupClaudeHook', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'session-manager.js'), 'utf8');
  assert.ok(src.includes('mcpLib.filter((r) => mcpSel.applied.names.includes(r.name)).flatMap((r) => secretRefs(r.entry))'));
  assert.ok(/setupClaudeHook\([^;]*Array\.isArray\(protectCredentials\) \? protectCredentials : null, mcpSecretNames, mcpSel \? mcpSel\.applied\.denyRules : \[\], cwd \|\| null, mergedEnv\.CLODENT_HOME \|\| null, /.test(src));
  assert.ok(src.indexOf('const mcpSecretNames') < src.indexOf('setupClaudeHook(name,'));
});

test('buildCredentialSandbox: a cwd without a .git adds exactly the .git pointer and its config, config.worktree, commondir, hooks, info/attributes and clodex, plus the cwd\'s .codex and .claude, to the write deny', () => {
  const root = seededRoot();
  const without = buildCredentialSandbox({ registryDir: root, list: [], home: '/h' });
  const withCwd = buildCredentialSandbox({ registryDir: root, list: [], home: '/h', cwd: '/w' });
  assert.deepStrictEqual(
    withCwd.sandbox.filesystem.denyWrite.filter((p) => !without.sandbox.filesystem.denyWrite.includes(p)),
    ['/w/.git', '/w/.git/config', '/w/.git/config.worktree', '/w/.git/commondir', '/w/.git/hooks', '/w/.git/info/attributes', '/w/.git/clodex', '/w/.codex', '/w/.claude']);
  assert.deepStrictEqual(withCwd.deny.filter((r) => !without.deny.includes(r)),
    ['Edit(//w/.git)', 'Edit(//w/.git/config)', 'Edit(//w/.git/config.worktree)', 'Edit(//w/.git/commondir)', 'Edit(//w/.git/hooks/**)', 'Edit(//w/.git/info/attributes)', 'Edit(//w/.git/clodex/**)',
      'Edit(//w/.codex)', 'Edit(//w/.codex/**)', 'Edit(//w/.claude)', 'Edit(//w/.claude/**)']);
  assert.deepStrictEqual(without.sandbox.filesystem.denyWrite.filter((p) => p.includes('.git/')), []);
  assert.ok(without.sandbox.filesystem.denyWrite.length > 0, 'ENTER: the base denyWrite is populated');
  assert.deepStrictEqual(buildCredentialSandbox({ registryDir: root, list: [], home: '/h', cwd: 'rel' }).sandbox.filesystem.denyWrite,
    without.sandbox.filesystem.denyWrite);
});

test('setupClaudeHook hands the session cwd to the sandbox', () => {
  const root = seededRoot();
  const h = createCliHooks({
    REGISTRY_DIR: root,
    memoryStore: { list: () => [] },
    getUiSettings: () => ({ get: () => ({ statusline: { claude: [], claudeCommand: '' } }) }),
    nodeInterp: process.execPath,
  });
  const prior = process.env.CLODEX_IN_SANDBOX;
  delete process.env.CLODEX_IN_SANDBOX;
  try {
    const s = JSON.parse(fs.readFileSync(
      h.setupClaudeHook('c1', null, null, [], [], [], null, null, [], false, null, [], [], [], '/w'), 'utf-8'));
    assert.ok(s.sandbox.filesystem.denyWrite.includes('/w/.git/config'));
    assert.ok(s.sandbox.filesystem.denyWrite.includes('/w/.git/hooks'));
    assert.ok(s.permissions.deny.includes('Edit(//w/.git/hooks/**)'));
  } finally {
    if (prior !== undefined) process.env.CLODEX_IN_SANDBOX = prior;
  }
});

test('buildCredentialSandbox: a cwd under a symlink denies the real .git paths', () => {
  const root = seededRoot();
  const real = path.join(root, 'projects', 'real');
  fs.mkdirSync(real);
  const link = path.join(root, 'projects', 'link');
  fs.symlinkSync(real, link);
  const realResolved = fs.realpathSync(real);
  const g = buildCredentialSandbox({ registryDir: root, list: [], home: '/h', cwd: link });
  assert.ok(g.sandbox.filesystem.denyWrite.includes(path.join(realResolved, '.git', 'config')));
  assert.ok(g.sandbox.filesystem.denyWrite.includes(path.join(realResolved, '.git', 'hooks')));
  assert.ok(!g.sandbox.filesystem.denyWrite.includes(path.join(link, '.git', 'config')));
});

function addedRepoDenies(root, cwd) {
  const without = buildCredentialSandbox({ registryDir: root, list: [], home: '/h' });
  const g = buildCredentialSandbox({ registryDir: root, list: [], home: '/h', cwd });
  const agentDirs = ['.codex', '.claude'].map((d) => path.join(fs.realpathSync(cwd), d));
  const isAgentDir = (s) => agentDirs.some((d) => s === d || s === `Edit(/${d})` || s === `Edit(/${d}/**)`);
  return {
    denyWrite: g.sandbox.filesystem.denyWrite.filter((p) => !without.sandbox.filesystem.denyWrite.includes(p) && !isAgentDir(p)),
    deny: g.deny.filter((r) => !without.deny.includes(r) && !isAgentDir(r)),
  };
}

test('buildCredentialSandbox: a linked-worktree cwd denies its own git dir and the main repository\'s', () => {
  const root = seededRoot();
  const repo = path.join(root, 'projects', 'main');
  const wt = path.join(root, 'projects', 'wt');
  const own = path.join(repo, '.git', 'worktrees', 'wt');
  fs.mkdirSync(path.join(own), { recursive: true });
  fs.mkdirSync(wt);
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${own}\n\n`);
  fs.writeFileSync(path.join(own, 'commondir'), '../..\n');
  const R = fs.realpathSync(repo);
  const W = fs.realpathSync(wt);
  assert.deepStrictEqual(addedRepoDenies(root, wt), {
    denyWrite: [
      `${W}/.git`,
      `${R}/.git/worktrees/wt/config`, `${R}/.git/worktrees/wt/config.worktree`, `${R}/.git/worktrees/wt/commondir`,
      `${R}/.git/worktrees/wt/hooks`, `${R}/.git/worktrees/wt/info/attributes`,
      `${R}/.git/config`, `${R}/.git/config.worktree`, `${R}/.git/commondir`, `${R}/.git/hooks`, `${R}/.git/info/attributes`, `${R}/.git/clodex`,
    ],
    deny: [
      `Edit(/${W}/.git)`,
      `Edit(/${R}/.git/worktrees/wt/config)`, `Edit(/${R}/.git/worktrees/wt/config.worktree)`, `Edit(/${R}/.git/worktrees/wt/commondir)`,
      `Edit(/${R}/.git/worktrees/wt/hooks/**)`, `Edit(/${R}/.git/worktrees/wt/info/attributes)`,
      `Edit(/${R}/.git/config)`, `Edit(/${R}/.git/config.worktree)`, `Edit(/${R}/.git/commondir)`, `Edit(/${R}/.git/hooks/**)`, `Edit(/${R}/.git/info/attributes)`, `Edit(/${R}/.git/clodex/**)`,
    ],
  });
});

test('buildCredentialSandbox: a .git dir whose commondir points elsewhere denies both dirs, the relative gitdir resolved from the cwd', () => {
  const root = seededRoot();
  const cwd = path.join(root, 'projects', 'seat');
  const other = path.join(root, 'projects', 'elsewhere');
  fs.mkdirSync(path.join(cwd, '.git'), { recursive: true });
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(cwd, '.git', 'commondir'), '../../elsewhere');
  const C = fs.realpathSync(cwd);
  const O = fs.realpathSync(other);
  assert.deepStrictEqual(addedRepoDenies(root, cwd).denyWrite, [
    `${C}/.git/config`, `${C}/.git/config.worktree`, `${C}/.git/commondir`, `${C}/.git/hooks`, `${C}/.git/info/attributes`,
    `${O}/config`, `${O}/config.worktree`, `${O}/commondir`, `${O}/hooks`, `${O}/info/attributes`, `${O}/clodex`,
  ]);
  const rel = path.join(root, 'projects', 'relwt');
  fs.mkdirSync(rel);
  fs.writeFileSync(path.join(rel, '.git'), 'gitdir: ../elsewhere\n');
  assert.deepStrictEqual(addedRepoDenies(root, rel).denyWrite, [
    `${fs.realpathSync(rel)}/.git`,
    `${O}/config`, `${O}/config.worktree`, `${O}/commondir`, `${O}/hooks`, `${O}/info/attributes`, `${O}/clodex`,
  ]);
});

const GIT_DENY_RELS = ['config', 'config.worktree', 'commondir', 'hooks', 'info/attributes'];

test('buildCredentialSandbox: a cwd below the repo top denies the repo\'s .git and nothing under the cwd', () => {
  const root = seededRoot();
  const repo = path.join(root, 'projects', 'repo');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'sub', 'deeper'), { recursive: true });
  const R = fs.realpathSync(repo);
  const got = addedRepoDenies(root, path.join(repo, 'sub', 'deeper'));
  assert.deepStrictEqual(got.denyWrite, [...GIT_DENY_RELS.map((r) => `${R}/.git/${r}`), `${R}/.git/clodex`]);
  assert.deepStrictEqual(got.denyWrite.filter((p) => p.startsWith(`${R}/sub`)), []);
});

test('buildCredentialSandbox: a cwd below a linked worktree denies the pointer, its git dir and the common dir', () => {
  const root = seededRoot();
  const repo = path.join(root, 'projects', 'main');
  const wt = path.join(root, 'projects', 'wt');
  const own = path.join(repo, '.git', 'worktrees', 'wt');
  fs.mkdirSync(own, { recursive: true });
  fs.mkdirSync(path.join(wt, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(wt, '.git'), 'gitdir: ../main/.git/worktrees/wt\n');
  fs.writeFileSync(path.join(own, 'commondir'), '../..\n');
  const R = fs.realpathSync(repo);
  const W = fs.realpathSync(wt);
  assert.deepStrictEqual(addedRepoDenies(root, path.join(wt, 'sub')).denyWrite, [
    `${W}/.git`,
    ...GIT_DENY_RELS.map((r) => `${R}/.git/worktrees/wt/${r}`),
    ...GIT_DENY_RELS.map((r) => `${R}/.git/${r}`),
    `${R}/.git/clodex`,
  ]);
});

test('buildCredentialSandbox: a .git symlink to a directory keeps its pointer deny and denies under the target', () => {
  const root = seededRoot();
  const cwd = path.join(root, 'projects', 'seat');
  const target = path.join(root, 'projects', 'gitstore');
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(target, { recursive: true });
  fs.symlinkSync(target, path.join(cwd, '.git'));
  const C = fs.realpathSync(cwd);
  const T = fs.realpathSync(target);
  const got = addedRepoDenies(root, cwd);
  assert.deepStrictEqual(got.denyWrite, [`${C}/.git`, ...GIT_DENY_RELS.map((r) => `${T}/${r}`), `${T}/clodex`]);
  assert.ok(got.deny.includes(`Edit(/${C}/.git)`));
});

test('buildCredentialSandbox: the repository rows, clodex below the common git folder among them, are the whole difference a cwd makes, the folder absent or present', () => {
  const root = seededRoot();
  const P = path.join(fs.realpathSync(root), 'projects');
  const own = path.join(P, 'main', '.git', 'worktrees', 'wt');
  for (const d of [own, path.join(P, 'wt'), path.join(P, 'bare')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(P, 'wt', '.git'), `gitdir: ${own}\n`);
  fs.writeFileSync(path.join(own, 'commondir'), '../..\n');
  const rows = [
    { what: 'a primary checkout', cwd: 'main', common: 'main/.git', files: ['main/.git/config', 'main/.git/config.worktree', 'main/.git/commondir', 'main/.git/hooks/', 'main/.git/info/attributes', 'main/.git/clodex/'] },
    { what: 'a linked worktree', cwd: 'wt', common: 'main/.git', files: ['wt/.git',
      'main/.git/worktrees/wt/config', 'main/.git/worktrees/wt/config.worktree', 'main/.git/worktrees/wt/commondir', 'main/.git/worktrees/wt/hooks/', 'main/.git/worktrees/wt/info/attributes',
      'main/.git/config', 'main/.git/config.worktree', 'main/.git/commondir', 'main/.git/hooks/', 'main/.git/info/attributes', 'main/.git/clodex/'] },
    { what: 'no git folder', cwd: 'bare', common: 'bare/.git', files: ['bare/.git', 'bare/.git/config', 'bare/.git/config.worktree', 'bare/.git/commondir', 'bare/.git/hooks/', 'bare/.git/info/attributes', 'bare/.git/clodex/'] },
  ];
  const args = { registryDir: root, list: ['~/.aws'], home: '/h', userDataPath: '/ud', seatSocket: '/nowhere/intent.sock' };
  const base = buildCredentialSandbox(args);
  assert.ok(base.deny.length > 50 && base.literalHeads.size > 50, 'ENTER: the block without a cwd is filled');
  for (const { what, cwd, common, files } of rows) {
    const agentDirs = [`${P}/${cwd}/.codex`, `${P}/${cwd}/.claude`];
    const added = [...files.map((f) => `${P}/${f.replace(/\/$/, '')}`), ...agentDirs];
    const expected = {
      ...base,
      deny: [...base.deny, ...files.map((f) => `Edit(/${P}/${f}${f.endsWith('/') ? '**' : ''})`), ...agentDirs.flatMap((d) => [`Edit(/${d})`, `Edit(/${d}/**)`])],
      sandbox: { ...base.sandbox, filesystem: { ...base.sandbox.filesystem, denyWrite: [...base.sandbox.filesystem.denyWrite, ...added] } },
      literalHeads: new Map([...base.literalHeads, ...added.map((p) => [p, [p]])]),
    };
    const dir = path.join(P, common, 'clodex');
    assert.strictEqual(fs.existsSync(dir), false, `ENTER: ${what}: the folder is absent`);
    assert.deepStrictEqual(buildCredentialSandbox({ ...args, cwd: path.join(P, cwd) }), expected, `${what}, folder absent`);
    if (cwd === 'bare') continue;
    fs.mkdirSync(path.join(dir, 'merge-holds'), { recursive: true });
    assert.deepStrictEqual(buildCredentialSandbox({ ...args, cwd: path.join(P, cwd) }), expected, `${what}, folder present`);
    fs.rmSync(dir, { recursive: true });
  }
});

test('buildCredentialSandbox: the seat mirror, temp copy, client token and account dirs are read-denied in both layers', () => {
  const R = seededRoot();
  const g = buildCredentialSandbox({ registryDir: R, list: [], home: '/h' });
  const rows = [
    [`${R}/sessions/*/seat.json`, [`Read(/${R}/sessions/*/seat.json)`, `Edit(/${R}/sessions/*/seat.json)`]],
    [`${R}/sessions/*/.seat.json.tmp.*`, [`Read(/${R}/sessions/*/.seat.json.tmp.*)`, `Edit(/${R}/sessions/*/.seat.json.tmp.*)`]],
    [`${R}/sessions/*/client-token`, [`Read(/${R}/sessions/*/client-token)`, `Edit(/${R}/sessions/*/client-token)`]],
    [`${R}/accounts/*/.credentials.json`, [`Read(/${R}/accounts/*/.credentials.json)`, `Edit(/${R}/accounts/*/.credentials.json)`]],
    ['/h/.claude/.credentials.json', ['Read(//h/.claude/.credentials.json)', 'Edit(//h/.claude/.credentials.json)']],
    ['/h/.claude.json', ['Read(//h/.claude.json)', 'Edit(//h/.claude.json)']],
  ];
  for (const [p, rules] of rows) {
    assert.ok(g.sandbox.filesystem.denyRead.includes(p), `denyRead lists ${p}`);
    assert.ok(g.sandbox.credentials.files.some((f) => f.path === p && f.mode === 'deny'), `credentials.files lists ${p}`);
    for (const r of rules) assert.ok(g.deny.includes(r), `permissions deny ${r}`);
  }
});

test('buildCredentialSandbox: an account settings.json and its writer temp are read-denied, a sibling history file is not', () => {
  const R = seededRoot();
  const g = buildCredentialSandbox({ registryDir: R, list: [], home: '/h' });
  const denied = (p, set) => set.some((glob) => path.matchesGlob(p, glob));
  const rows = [
    [`${R}/accounts/work/settings.json`, true],
    [`${R}/accounts/work/settings.json.tmp`, true],
    [`${R}/accounts/work/history.jsonl`, false],
  ];
  for (const [p, want] of rows) {
    assert.strictEqual(denied(p, g.sandbox.filesystem.denyRead), want, `denyRead ${p}`);
    assert.strictEqual(denied(p, g.sandbox.credentials.files.map((f) => f.path)), want, `credentials.files ${p}`);
    assert.strictEqual(g.deny.includes(`Read(/${R}/accounts/*/${path.basename(p)})`), want, `permissions deny ${p}`);
  }
});

test('buildCredentialSandbox: autorun files a later unsandboxed process runs are write-denied in both layers', () => {
  const R = seededRoot();
  const g = buildCredentialSandbox({ registryDir: R, list: [], home: '/h', cwd: '/w', codexHome: '/opt/codex-home/' });
  const rows = [
    ['~/.zlogin', ['Edit(~/.zlogin)', 'Edit(~/.zlogin/**)']],
    ['~/.zlogout', ['Edit(~/.zlogout)', 'Edit(~/.zlogout/**)']],
    ['~/.profile', ['Edit(~/.profile)', 'Edit(~/.profile/**)']],
    ['~/.bash_login', ['Edit(~/.bash_login)', 'Edit(~/.bash_login/**)']],
    ['~/.config/fish', ['Edit(~/.config/fish)', 'Edit(~/.config/fish/**)']],
    ['~/.codex', ['Edit(~/.codex)', 'Edit(~/.codex/**)']],
    ['/opt/codex-home', ['Edit(//opt/codex-home)', 'Edit(//opt/codex-home/**)']],
    ['/w/.codex', ['Edit(//w/.codex)', 'Edit(//w/.codex/**)']],
    ['/w/.claude', ['Edit(//w/.claude)', 'Edit(//w/.claude/**)']],
  ];
  for (const [p, rules] of rows) {
    assert.ok(g.sandbox.filesystem.denyWrite.includes(p), `denyWrite lists ${p}`);
    for (const r of rules) assert.ok(g.deny.includes(r), `permissions deny ${r}`);
  }
  const unset = buildCredentialSandbox({ registryDir: R, list: [], home: '/h' });
  assert.strictEqual(unset.sandbox.filesystem.denyWrite.includes('/opt/codex-home'), false);
});

test('buildCredentialSandbox: the clodent home is write-denied and its settings.json, which carries the API key, read-denied', () => {
  const R = seededRoot();
  const g = buildCredentialSandbox({ registryDir: R, list: [], home: '/h', clodentHomes: ['/opt/clodent-home/', undefined, null] });
  const writeRows = [
    ['~/.clodent', ['Edit(~/.clodent)', 'Edit(~/.clodent/**)']],
    ['/opt/clodent-home', ['Edit(//opt/clodent-home)', 'Edit(//opt/clodent-home/**)']],
  ];
  for (const [p, rules] of writeRows) {
    assert.ok(g.sandbox.filesystem.denyWrite.includes(p), `denyWrite lists ${p}`);
    for (const r of rules) assert.ok(g.deny.includes(r), `permissions deny ${r}`);
  }
  const readRows = [
    ['/h/.clodent/settings.json', 'Read(//h/.clodent/settings.json)'],
    ['/opt/clodent-home/settings.json', 'Read(//opt/clodent-home/settings.json)'],
  ];
  for (const [p, rule] of readRows) {
    assert.ok(g.sandbox.filesystem.denyRead.includes(p), `denyRead lists ${p}`);
    assert.ok(g.deny.includes(rule), `permissions deny ${rule}`);
    assert.ok(!g.deny.includes(`Read(/${p}/**)`), `${p} is a file rule, not a directory rule`);
  }
  const unset = buildCredentialSandbox({ registryDir: R, list: [], home: '/h' });
  assert.strictEqual(unset.sandbox.filesystem.denyWrite.includes('/opt/clodent-home'), false);
  assert.strictEqual(unset.sandbox.filesystem.denyRead.includes('/opt/clodent-home/settings.json'), false);
});

test('setupClaudeHook writes the seat\'s and the process\'s CLODENT_HOME into the settings file\'s sandbox and deny rules', () => {
  const root = seededRoot();
  const h = createCliHooks({
    REGISTRY_DIR: root,
    memoryStore: { list: () => [] },
    getUiSettings: () => ({ get: () => ({ statusline: { claude: [], claudeCommand: '' } }) }),
    nodeInterp: process.execPath,
  });
  const prior = { sb: process.env.CLODEX_IN_SANDBOX, ch: process.env.CLODENT_HOME };
  delete process.env.CLODEX_IN_SANDBOX;
  process.env.CLODENT_HOME = '/opt/proc-clodent';
  try {
    const s = JSON.parse(fs.readFileSync(
      h.setupClaudeHook('cl1', null, null, ['Explore'], ['WebFetch'], [], null, null, [], false, null, ['~/.ssh'], [], [], '/w', '/opt/seat-clodent'), 'utf-8'));
    for (const dir of ['/opt/seat-clodent', '/opt/proc-clodent']) {
      assert.ok(s.sandbox.filesystem.denyWrite.includes(dir), `denyWrite lists ${dir}`);
      assert.ok(s.sandbox.filesystem.denyRead.includes(`${dir}/settings.json`), `denyRead lists ${dir}/settings.json`);
      assert.ok(s.permissions.deny.includes(`Read(/${dir}/settings.json)`));
      assert.ok(s.permissions.deny.includes(`Edit(/${dir}/**)`));
    }
    assert.ok(s.permissions.deny.includes('WebFetch') && s.permissions.deny.includes('Agent(Explore)'), 'ENTER: the tool denies ride the same file');
    assert.ok(s.sandbox.filesystem.denyRead.some((p) => p.endsWith('/.ssh')), 'ENTER: the listed credential dir rides the same file');
  } finally {
    for (const [k, v] of [['CLODEX_IN_SANDBOX', prior.sb], ['CLODENT_HOME', prior.ch]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test('setupClaudeHook hands CODEX_HOME to the sandbox', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'cli-hooks.js'), 'utf8');
  assert.ok(/buildCredentialSandbox\(\{[^}]*codexHome: process\.env\.CODEX_HOME/.test(src));
});

test('buildCredentialSandbox: the message store and its sidecars are read- and write-denied under the store\'s own file name', () => {
  assert.strictEqual(DM_STORE_FILE, 'dm-store.sqlite');
  const g = buildCredentialSandbox({ registryDir: seededRoot(), list: [], home: '/h', userDataPath: '/ud' });
  for (const p of ['/ud/dm-store.sqlite', '/ud/dm-store.sqlite-wal', '/ud/dm-store.sqlite-shm', '/ud/dm-store.sqlite-journal']) {
    assert.ok(g.sandbox.filesystem.denyRead.includes(p), `denyRead lists ${p}`);
    assert.ok(g.sandbox.credentials.files.some((f) => f.path === p && f.mode === 'deny'), `credentials.files lists ${p}`);
    assert.ok(g.deny.includes(`Read(/${p})`), `permissions deny Read(/${p})`);
    assert.ok(g.deny.includes(`Edit(/${p})`), `permissions deny Edit(/${p})`);
  }
  assert.ok(g.sandbox.filesystem.denyWrite.includes('/ud'), 'the userData dir deny covers shell writes to the store and to ui-settings.json, which holds the enabled-plugins list');
  assert.ok(g.deny.includes('Edit(//ud/ui-settings.json*)'));
  const unknown = buildCredentialSandbox({ registryDir: seededRoot(), list: [], home: '/h', userDataPath: null });
  assert.deepStrictEqual(unknown.deny.filter((r) => r.includes('dm-store')), []);
  assert.ok(unknown.deny.some((r) => r.endsWith('/plugins/**)')), 'ENTER: the registry-based denies are still built');
});

function assertWriteDenied(g, p) {
  assert.ok(g.sandbox.filesystem.denyWrite.includes(p), `denyWrite lists ${p}`);
  assert.ok(g.deny.includes(`Edit(/${p}/**)`), `permissions deny Edit(/${p}/**)`);
}

test('buildCredentialSandbox: the user plugins dir and the client grants file are write-denied before they exist', () => {
  const R = seededRoot();
  const absent = buildCredentialSandbox({ registryDir: R, list: [], home: '/h' });
  assertWriteDenied(absent, `${R}/plugins`);
  assert.ok(absent.sandbox.filesystem.denyWrite.includes(`${R}/operator-clients.json`));
  assert.ok(absent.deny.includes(`Edit(/${R}/operator-clients.json)`));
  fs.mkdirSync(path.join(R, 'plugins', 'copied'), { recursive: true });
  fs.writeFileSync(path.join(R, 'operator-clients.json'), '{}');
  const present = buildCredentialSandbox({ registryDir: R, list: [], home: '/h' });
  assert.deepStrictEqual(present.sandbox.filesystem.denyWrite.filter((p) => /plugins|operator-clients/.test(p)).sort(),
    [`${R}/operator-clients.json`, `${R}/plugins`]);
  assertWriteDenied(present, `${R}/plugins`);
  assert.strictEqual(present.sandbox.filesystem.denyRead.includes(`${R}/plugins`), false);
});

test('buildCredentialSandbox: a symlinked plugin\'s real target is write-denied, through every link on the way and when it does not exist yet', () => {
  const R = seededRoot();
  const src = fs.realpathSync(mkTmpRoot('clx-credsb-src-'));
  fs.mkdirSync(path.join(R, 'plugins'));
  fs.mkdirSync(path.join(src, 'direct'));
  fs.mkdirSync(path.join(src, 'final'));
  fs.symlinkSync(path.join(src, 'final'), path.join(src, 'middle'));
  fs.symlinkSync(path.join(src, 'direct'), path.join(R, 'plugins', 'one'));
  fs.symlinkSync(path.join(src, 'middle'), path.join(R, 'plugins', 'two'));
  fs.symlinkSync(path.join(src, 'missing'), path.join(R, 'plugins', 'three'));
  fs.symlinkSync('loop', path.join(R, 'plugins', 'loop'));
  const g = buildCredentialSandbox({ registryDir: R, list: [], home: '/h' });
  for (const p of [`${src}/direct`, `${src}/middle`, `${src}/final`, `${src}/missing`]) assertWriteDenied(g, p);
  assert.deepStrictEqual(g.sandbox.filesystem.denyRead.filter((p) => p.startsWith(src)), []);
});

test('buildCredentialSandbox: a symlinked user plugins dir is write-denied at its real path, with its plugins\' targets', () => {
  const R = seededRoot();
  const src = fs.realpathSync(mkTmpRoot('clx-credsb-src-'));
  fs.mkdirSync(path.join(src, 'root'));
  fs.mkdirSync(path.join(src, 'plug'));
  fs.symlinkSync('../plug', path.join(src, 'root', 'plug'));
  fs.symlinkSync(path.join(src, 'root'), path.join(R, 'plugins'));
  const g = buildCredentialSandbox({ registryDir: R, list: [], home: '/h' });
  for (const p of [`${R}/plugins`, `${src}/root`, `${src}/plug`]) assertWriteDenied(g, p);
});

test('nodeSecretReadDeny + deniedRead: a file under a denied dir, a sandbox token, a case variant and a real-path base are denied; a shared prefix is not', () => {
  const R = mkTmpRoot('clx-cred-deny-');
  const real = path.join(R, 'real-ud');
  fs.mkdirSync(real, { recursive: true });
  const realRes = fs.realpathSync(real);
  fs.symlinkSync(real, path.join(R, 'ud'));
  const globs = nodeSecretReadDeny({ registryDir: `${R}/r`, userDataPath: `${R}/ud`, home: '/h', fsImpl: fs });
  assert.ok(globs.includes(`${R}/ud/remote.env`) && globs.includes(`${realRes}/remote.env`), 'both the given and the real base are listed');
  assert.ok(globs.includes(`${R}/r/assistant/op-tokens.json`));
  const rows = [
    [`${R}/r/boxes/x/y`, true], [`${R}/ud/sandbox-1/tokens/remote-token`, true], [`${R}/ud/REMOTE.ENV`, true], [`${realRes}/remote.env`, true],
    [`${R}/r/sessions/s/client-token`, true], [`${R}/r/assistant/.op-tokens.json.tmp.1.2`, true], ['/h/.claude/.credentials.json', true],
    [`${R}/ud/tokens/remote-token`, true], [`${realRes}/tokens`, true], [`${R}/ud/sandbox-1/auth.env.tmp`, true], [`${R}/r/teams/alpha/.sandbox.json.tmp.7`, true],
    [`${R}/ud/remote.envx`, false], [`${R}/ud/tokens-old`, false], [`${R}/ud/notes.txt`, false], [`${R}/r/sessions/s/JOURNAL.md`, false], [null, false],
  ];
  for (const [p, want] of rows) assert.strictEqual(deniedRead(p, globs), want, String(p));
});

const everyList = (g) => [...g.sandbox.filesystem.denyRead, ...g.sandbox.filesystem.denyWrite];
const holds = (list, p) => list.some((d) => p === d || p.startsWith(`${d}/`));

function apartFixture() {
  const top = fs.realpathSync(mkTmpRoot('clx-apart-'));
  const D = path.join(top, 'data');
  for (const d of ['projects', 'teams', 'memory', 'logs', 'run', 'plugins']) fs.mkdirSync(path.join(D, d), { recursive: true });
  fs.mkdirSync(path.join(top, 'src', 'one'), { recursive: true });
  fs.writeFileSync(path.join(D, 'accounts.json'), '{}');
  fs.symlinkSync(path.join(top, 'src'), path.join(D, 'fix'));
  fs.symlinkSync(path.join(top, 'src', 'one'), path.join(D, 'plugins', 'one'));
  const args = { platform: 'darwin', registryDir: D, list: ['~/.aws'], home: '/h', userDataPath: '/ud', cwd: '/w', codexHome: '/cx', clodentHomes: ['/cl'], seatSocket: '/nowhere/intent.sock', mcpSecretNames: ['JIRA_TOKEN'] };
  return { top, D, W: path.join(top, 'data-work'), args };
}

test('buildCredentialSandbox: a work root that is null, or given inside a box, changes nothing in the built object', () => {
  const { D, W, args } = apartFixture();
  const today = buildCredentialSandbox(args);
  assert.ok(today.sandbox.filesystem.denyWrite.includes(`${D}/teams`) && today.literalHeads.size > 50, 'ENTER: the object is filled');
  assert.ok(!holds(today.sandbox.filesystem.denyWrite, `${D}/projects`), 'ENTER: today projects is open');
  assert.deepStrictEqual(buildCredentialSandbox({ ...args, workRoot: null }), today);
  assert.deepStrictEqual(buildCredentialSandbox({ ...args, workRoot: undefined }), today);
  const boxed = buildCredentialSandbox({ ...args, inBox: true });
  assert.ok(boxed.deny.length > 50, 'ENTER: a box keeps its rules');
  assert.deepStrictEqual(buildCredentialSandbox({ ...args, inBox: true, workRoot: W }), boxed);
});

test('closesDataFolder: only on darwin, outside a box, with a work root', () => {
  for (const [platform, inBox, workRoot, want] of [
    ['darwin', false, '/d-work', true], ['darwin', true, '/d-work', false], ['darwin', false, null, false], ['darwin', false, undefined, false],
    ['linux', false, '/d-work', false], ['linux', true, '/d-work', false], ['win32', false, '/d-work', false],
  ]) assert.strictEqual(closesDataFolder({ platform, inBox, workRoot }), want, `${platform} ${inBox} ${workRoot}`);
  assert.strictEqual(closesDataFolder({ inBox: false, workRoot: '/d-work' }), process.platform === 'darwin');
});

test('buildCredentialSandbox: on a Linux host outside a box a work root changes nothing in the built object', () => {
  const { D, W, args } = apartFixture();
  const without = buildCredentialSandbox({ ...args, platform: 'linux' });
  assert.ok(without.sandbox.filesystem.denyWrite.includes(`${D}/teams`) && !holds(without.sandbox.filesystem.denyWrite, `${D}/projects`), 'ENTER: the list is filled and projects is open');
  assert.deepStrictEqual(buildCredentialSandbox({ ...args, platform: 'linux', workRoot: W }), without);
  assert.notDeepStrictEqual(buildCredentialSandbox({ ...args, platform: 'darwin', workRoot: W }), without);
});

test('buildCredentialSandbox: with the work root apart the data folder, projects and the hold name are the whole difference', () => {
  const { D, W, args } = apartFixture();
  const today = buildCredentialSandbox(args);
  const now = buildCredentialSandbox({ ...args, workRoot: W });
  const { filesystem } = now.sandbox;
  const at = filesystem.denyWrite.indexOf('~/.aws') + 1;
  assert.deepStrictEqual(filesystem.denyWrite.slice(at, at + 11), [D, `${W}/.lock`,
    `${D}/accounts.json`, `${D}/fix`, `${D}/logs`, `${D}/memory`, `${D}/plugins`, `${D}/projects`, `${D}/run`, `${D}/teams`, path.join(path.dirname(D), 'src', 'one')]);
  const added = [D, `${W}/.lock`, `${D}/projects`];
  assert.deepStrictEqual(filesystem.denyWrite.filter((p) => !added.includes(p)), today.sandbox.filesystem.denyWrite);
  assert.deepStrictEqual({ ...now.sandbox, filesystem: { ...filesystem, denyWrite: null } }, { ...today.sandbox, filesystem: { ...today.sandbox.filesystem, denyWrite: null } });
  const rules = [`Edit(/${D}/**)`, `Edit(/${W}/.lock)`, `Edit(/${D}/projects/**)`];
  assert.deepStrictEqual(now.deny.filter((r) => !today.deny.includes(r)), rules);
  assert.deepStrictEqual(now.deny.filter((r) => !rules.includes(r)), today.deny);
  assert.deepStrictEqual(added.map((p) => now.literalHeads.get(p)), added.map((p) => [p]));
  assert.deepStrictEqual(new Map([...now.literalHeads].filter(([p]) => !added.includes(p))), today.literalHeads);
});

test('buildCredentialSandbox: with the work root apart no path loses its deny, and every name of the data folder has one, made or not', () => {
  const { top, D, W, args } = apartFixture();
  const today = buildCredentialSandbox(args);
  const now = buildCredentialSandbox({ ...args, workRoot: W });
  const rows = [
    ['~/.claude', true], ['~/.claude.json', true], ['~/.zshrc', true], ['~/.zprofile', true], ['~/.zshenv', true], ['~/.zlogin', true], ['~/.zlogout', true],
    ['~/.bashrc', true], ['~/.bash_profile', true], ['~/.bash_login', true], ['~/.profile', true], ['~/.gitconfig', true], ['~/.config/git', true], ['~/.config/fish', true],
    ['~/.codex', true], ['~/.clodent', true], ['~/Library/LaunchAgents', true], ['~/.ssh', true], ['~/.aws', true], ['/cx', true], ['/cl', true], ['/ud', true],
    ['/Applications/Clodex.app', true], [`${top}/src/one`, true],
    ['/w/.git', true], ['/w/.git/config', true], ['/w/.git/config.worktree', true], ['/w/.git/commondir', true], ['/w/.git/hooks', true], ['/w/.git/info/attributes', true], ['/w/.git/clodex', true], ['/w/.codex', true], ['/w/.claude', true],
    [`${D}/accounts.json`, true], [`${D}/fix`, true], [`${D}/logs`, true], [`${D}/memory`, true], [`${D}/plugins`, true], [`${D}/run`, true], [`${D}/teams`, true], [`${D}/operator-clients.json`, true],
    [`${D}/teams/a/team.json`, true], [`${D}/logs/suite-runs.jsonl`, true],
    [`${D}/projects`, false], [`${D}/projects/p-1/tickets.json`, false], [`${D}/projects/p-1/tasks/t1/NOTES.md`, false], [`${D}/made-later`, false], [`${D}/made-later/x`, false], [D, false],
    [`${W}/.lock`, false],
  ];
  const listed = today.sandbox.filesystem.denyWrite;
  assert.deepStrictEqual(listed.filter((p) => !rows.some(([r]) => r === p)), [], 'ENTER: every path of today\'s list is a row');
  for (const [p, before] of rows) {
    assert.deepStrictEqual([holds(listed, p), holds(now.sandbox.filesystem.denyWrite, p)], [before, true], p.replace(top, ''));
  }
  for (const p of [W, `${W}/p-1/tasks/t1/NOTES.md`, `${W}/.lock2`, `${D}-other`]) assert.strictEqual(holds(everyList(now), p), false, `open: ${p.replace(top, '')}`);
});

test('buildCredentialSandbox: projects that is a link is listed with the work root apart, except where its target holds the work root', () => {
  for (const [target, expected] of [['elsewhere', true], ['data-work/old', true], ['data-work', false], ['.', false]]) {
    const { top, D, W, args } = apartFixture();
    fs.mkdirSync(path.join(top, 'elsewhere'));
    fs.mkdirSync(path.join(W, 'old'), { recursive: true });
    fs.rmdirSync(path.join(D, 'projects'));
    fs.symlinkSync(path.join(top, target), path.join(D, 'projects'));
    const { denyWrite } = buildCredentialSandbox({ ...args, workRoot: W }).sandbox.filesystem;
    assert.deepStrictEqual([denyWrite.includes(D), denyWrite.includes(`${D}/projects`)], [true, expected], target);
  }
});

test('setupClaudeHook warns once, with the seat\'s name and no path, when a protected seat works inside the closed data folder', () => {
  const { top, D, W } = apartFixture();
  fs.mkdirSync(path.join(D, 'projects', 'p-1', 'wt'), { recursive: true });
  fs.symlinkSync(path.join(D, 'projects'), path.join(top, 'in'));
  fs.symlinkSync(path.join(D, 'later'), path.join(top, 'soon'));
  fs.symlinkSync('round', path.join(top, 'round'));
  fs.mkdirSync(`${D}-other`);
  const prior = process.env.CLODEX_IN_SANDBOX;
  const inside = path.join(D, 'projects', 'p-1', 'wt');
  const rows = [
    ['below projects', inside, true], ['the data folder itself', D, true], ['through a link', path.join(top, 'in', 'p-1', 'wt'), true],
    ['through a link to a name not made yet', path.join(top, 'soon', 'wt'), true], ['a link to itself', path.join(top, 'round', 'wt'), true, { said: 'cwd-unreadable' }],
    ['a name that begins alike', `${D}-other`, false], ['the work folder', W, false], ['no working folder', null, false],
    ['no protect list', inside, false, { protect: null }], ['one folder', inside, false, { root: { root: W, split: false } }], ['in a box', inside, false, { box: true }],
    ['on linux', inside, false, { platform: 'linux' }],
  ];
  try {
    for (const [what, cwd, warns, { protect = [], root = { root: W, split: true, usable: false }, box = false, platform = 'darwin', said = 'cwd-in-data' } = {}] of rows) {
      if (box) process.env.CLODEX_IN_SANDBOX = '1'; else delete process.env.CLODEX_IN_SANDBOX;
      const lines = [];
      const h = createCliHooks({
        REGISTRY_DIR: D, memoryStore: { list: () => [] }, getUiSettings: () => ({ get: () => ({ statusline: { claude: [], claudeCommand: '' } }) }), nodeInterp: process.execPath,
        getWorkRoot: () => root, seatFolderSplit: () => true, platform, log: { info() {}, error() {}, warn: (...a) => lines.push(a) },
      });
      h.setupClaudeHook('s1', null, null, [], [], [], null, null, [], false, null, protect, [], [], cwd);
      assert.deepStrictEqual(lines, warns ? [['sandbox', `s1: ${said}`]] : [], what);
    }
  } finally {
    if (prior === undefined) delete process.env.CLODEX_IN_SANDBOX; else process.env.CLODEX_IN_SANDBOX = prior;
  }
});
