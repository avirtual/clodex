'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { createRemoteWiring } = require('../remote-wiring');
const { createOfferDirectory } = require('../offer-directory');
const { RemoteServer, RESOURCES, DM_MAX_BODY } = require('../remote');
const { createTicketsStore } = require('../tickets-store');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { pathFor, claudeProjectSlug } = require('../clodex-paths');
const { countTurns } = require('../transcript');

const REMOTE_SRC = fs.readFileSync(path.join(__dirname, '..', 'remote.js'), 'utf-8');

const WORKSPACES = [
  { id: 'ws-alpha', name: 'Alpha', open: true, lastFocusedAt: 1700000000000, bounds: { x: 1, y: 2, width: 3, height: 4 } },
  { id: 'ws-beta', name: 'Beta', bounds: null },
];

const PEER_STATUS = {
  id: 'boxy', label: 'Boxy', url: 'http://127.0.0.1:7070', direct: true, online: true,
  host: 'boxy-host', version: '9.9.9', caps: ['send'], platform: 'linux', srcDir: null,
  webHost: null, wirescope: null, sessions: [{ name: 'remote-seat', type: 'claude' }],
};

const TEAM_ALPHA = { root: null, lead: 'alpha-lead', roles: { lead: { dispatch: 'session' } } };
const TEAM_BETA = { root: null, lead: 'beta-lead', roles: { lead: { dispatch: 'session' } } };

const TICKETS_ALPHA = [
  { id: 't1', state: 'open', assignee: 'hand', title: 'alpha open' },
  { id: 't2', state: 'done', assignee: 'hand', title: 'alpha done' },
  { id: 't9', state: 'cancelled', assignee: null, title: 'alpha cancelled' },
];
const TICKETS_BETA = [
  { id: 't1', state: 'done', assignee: 'other', title: 'beta done' },
  { id: 't7', state: 'open', assignee: 'other', title: 'beta only' },
];

const AGENT_MD = '---\ndescription: a library agent\nmodel: opus\n---\nbody text\n';

const DOC_PAGES = {
  'how-to': {
    name: 'how-to', title: 'How to', section: 'Using Clodex',
    content: '# How to\n\n## Anchors\n\nthe anchors body\n',
    sections: { anchors: '## Anchors\n\nthe anchors body\n' },
  },
  messaging: {
    name: 'messaging', title: 'Messaging', section: 'Using Clodex',
    content: '# Messaging\n\n## Park\n\nresend the parked dm\n',
    sections: { park: '## Park\n\nresend the parked dm\n' },
  },
};

const DOC_HIT = {
  name: 'messaging', title: 'Messaging', heading: 'Park', slug: 'park',
  snippet: 'resend the parked dm',
};

function fakeCorpus(overrides = {}) {
  return {
    list: () => Object.values(DOC_PAGES).map((p) => ({ name: p.name, title: p.title, section: p.section })),
    get: (name) => {
      const page = DOC_PAGES[name];
      return page ? { name: page.name, title: page.title, section: page.section, content: page.content } : null;
    },
    section: (name, slug) => {
      const page = DOC_PAGES[name];
      if (!page) return null;
      const body = page.sections[slug];
      if (body == null) return null;
      return { name: page.name, title: page.title, section: page.section, slug, content: body };
    },
    search: (q, limit) => (String(q).includes('park') ? [DOC_HIT].slice(0, limit) : []),
    index: () => ({ sections: [] }),
    ...overrides,
  };
}

const NODE_LOG_SEED = [
  '2026-09-17T00:00:00.000Z  INFO  [app] booted',
  '2026-09-17T01:00:00.000Z  INFO  [remote] listening on 127.0.0.1:7777',
  '2026-09-17T02:00:00.000Z  WARN  [peer] handshake retried',
].join('\n') + '\n';

const FAKE_REPO = path.join(os.tmpdir(), 'clodex-walk-repo');
const FAKE_WORKTREES = [
  { path: FAKE_REPO, branch: 'master', head: 'abcdef12', isMain: true, detached: false, locked: false, prunable: false },
];

function makeDeps() {
  const root = mkTmpRoot('remote-resources-');
  const registry = path.join(root, 'registry');
  const alphaRoot = path.join(root, 'proj-alpha');
  const betaRoot = path.join(root, 'proj-beta');
  const teams = {
    alpha: { ...TEAM_ALPHA, name: 'alpha', root: alphaRoot },
    beta: { ...TEAM_BETA, name: 'beta', root: betaRoot },
  };
  const nodeLog = path.join(root, 'clodex.log');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(nodeLog, NODE_LOG_SEED);

  const seedStore = createTicketsStore({ fs, path, clodexHome: registry });
  seedStore.save(alphaRoot, TICKETS_ALPHA);
  seedStore.save(betaRoot, TICKETS_BETA);

  const sandboxInstances = {
    boxy: { status: async () => ({ state: 'running', ref: 'master', sha: 'deadbeef', ports: { web: 7080 } }) },
  };
  const sandboxManager = {
    list: () => [{ id: 'boxy', label: 'Boxy' }],
    get: (id) => sandboxInstances[id] || null,
  };

  let srv = null;
  const createCalls = [];
  const manager = {
    sessions: new Map([
      ['alice', { name: 'alice', type: 'claude', cwd: path.join(root, 'a'), workspaceId: 'ws-alpha', activityTs: 1700000000000 }],
      ['bob', { name: 'bob', type: 'codex', cwd: path.join(root, 'b'), workspaceId: 'ws-beta', io: 'stream' }],
      ['ghost', { name: 'ghost', type: 'claude', cwd: path.join(root, 'g'), workspaceId: 'ws-alpha', _dead: true }],
    ]),
    create: async (...args) => { createCalls.push(args); return { name: args[0], type: args[1], pid: 7 }; },
    teamActivity: (name) => ({ roles: { lead: { dispatch: 'session', live: [`${name}-lead`], open: [], last: null } } }),
    _sendToSession: () => {},
    _reattachAction: (name, type, cwd) => ({ action: 'reattach', name, type, cwd }),
    resumeCwdOf: (e) => e.cwd,
  };
  const workspaces = {
    list: () => WORKSPACES.map(w => ({ ...w })),
    get: (id) => WORKSPACES.find(w => w.id === id) || null,
  };
  const uiSettings = { get: () => ({ remoteEnabled: true, remotePort: 0, proxyUrl: 'http://127.0.0.1:8123', proxyEnabled: true }) };
  const deps = {
    path, fs, os,
    log: { info() {}, error() {} },
    DEFAULT_WORKSPACE_ID: 'ws-alpha',
    AGENT_NAME_RE: /^[a-zA-Z0-9._-]{1,64}$/,
    REGISTRY_DIR: registry, OUTBOX_DIR: path.join(root, 'outbox'), SELF_LABEL: 'testnode',
    parseCtxFile: () => null, ensureDir: () => {}, homeRelativize: (x) => x,
    claimOutbox: () => [], listOutboxOrigins: () => [],
    manager, proxyPoller: { snapshot: () => null },
    loadManifest: (n) => {
      if (!teams[n]) throw new Error(`no such team "${n}"`);
      return teams[n];
    },
    listTeams: () => Object.keys(teams).sort(),
    getPeerManager: () => ({ statuses: () => [{ ...PEER_STATUS, sessions: [...PEER_STATUS.sessions] }] }),
    getTunnelManager: () => ({ statuses: () => [{ id: 'boxy', kind: 'ssh', state: 'up' }] }),
    getWebTunnelManager: () => ({ statuses: () => [{ id: 'boxy', kind: 'ssh', state: 'down' }] }),
    getSandboxManager: () => sandboxManager,
    gitWorktree: {
      listWorktrees: async (repo) => (repo === FAKE_REPO
        ? { ok: true, repo, worktrees: FAKE_WORKTREES }
        : { ok: false, error: 'Not inside a git repository', repo: null, worktrees: [] }),
    },
    restartClodex: () => {}, restartSession: () => {}, peerProxyView: () => null,
    readSessionArgs: () => ({ ok: false }), applySessionArgs: () => ({ ok: true }),
    readSkillCatalog: () => ({ ok: false }), applySessionSkills: () => ({ ok: false }),
    fetchProxyContext: () => {}, fetchProxyReport: () => {}, fetchProxyBust: () => {},
    fetchSessionFiles: () => {}, fetchFilePeek: () => {}, fetchFileDiff: () => {},
    CLAUDE_TOOLS: ['Bash', 'Read'],
    getPromptLibrary: () => ({ list: () => [] }),
    getAgentLibrary: () => ({
      list: () => [{
        name: 'scout', description: 'a library agent', model: 'opus', tools: 'Read',
        disallowedTools: '', file: 'scout.md', meta: { description: 'a library agent' }, body: 'body text',
      }],
      raw: (n) => (n === 'scout' ? AGENT_MD : null),
    }),
    getHelpCorpus: () => fakeCorpus(),
    getSkillLibrary: () => ({ list: () => [] }),
    getPersistence: () => ({ get: () => undefined, setStripLevel: () => {} }),
    getMemoryStore: () => ({ list: () => [] }),
    getUiSettings: () => uiSettings,
    getWorkspaces: () => workspaces,
    getNotifications: () => null,
    getRemoteServer: () => srv, setRemoteServer: (v) => { srv = v; }, setRemoteError: () => {},
    readRemoteEnvToken: () => null, resolveRemoteToken: (a, b) => a || b || null,
    appVersion: '9.9.9', isPackaged: () => false,
    getNodeLogFile: () => nodeLog,
    getBoxOffer: () => null, getOfferFacts: () => ({}), offerDirectory: createOfferDirectory(),
  };
  return { deps, createCalls, nodeLog };
}

function captureOptions(deps) {
  const remoteMod = require('../remote');
  const orig = remoteMod.RemoteServer;
  let opts = null;
  remoteMod.RemoteServer = function (o) {
    opts = o;
    return { start: () => Promise.resolve(), stop() {}, port: 0, notifySessions() {}, setWtermCallbacks() {} };
  };
  try { createRemoteWiring(deps).syncRemoteServer(); }
  finally { remoteMod.RemoteServer = orig; }
  return opts;
}

function req(port, pathname, opts = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const r = http.request({ host: '127.0.0.1', port, path: pathname, method: opts.method || 'GET', headers: opts.headers || {} }, (res) => {
      if (opts.stream) {
        let body = '';
        res.on('data', (d) => {
          body += d;
          if (opts.until && !body.includes(opts.until)) return;
          settled = true;
          r.destroy();
          resolve({ status: res.statusCode, body });
        });
        return;
      }
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => { settled = true; resolve({ status: res.statusCode, body }); });
    });
    r.on('error', (e) => { if (!settled) { settled = true; reject(e); } });
    if (opts.body) r.write(opts.body);
    r.end();
  });
}

function rawPostStatus(port, pathname, size) {
  return new Promise((resolve) => {
    const sock = net.connect(port, '127.0.0.1');
    let got = '';
    let sent = 0;
    sock.on('data', (d) => { got += d; });
    sock.on('error', () => {});
    sock.on('close', () => resolve(got.split('\r\n')[0]));
    sock.write(`POST ${pathname} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: ${size}\r\n\r\n`);
    const chunk = Buffer.alloc(16384, 120);
    const pump = () => {
      while (!got && sent < size) {
        const n = Math.min(chunk.length, size - sent);
        sent += n;
        if (!sock.write(chunk.subarray(0, n))) return void sock.once('drain', pump);
      }
    };
    pump();
  });
}

async function withNode(extra, fn) {
  const { deps, createCalls, nodeLog } = makeDeps();
  const s = new RemoteServer({ ...captureOptions(deps), ...extra });
  await s.start();
  try { return await fn(s.port, { createCalls, nodeLog }); } finally { s.stop(); }
}

const WALK_ID = {
  sessions: 'alice', peers: 'boxy', teams: 'alpha', tickets: 't7', sandboxes: 'boxy', agents: 'scout',
  docs: 'how-to', testjobs: 'j1',
};

const WALK_QUERY = { worktrees: `?repo=${encodeURIComponent(FAKE_REPO)}` };

const TRANSCRIPT_OUT = { ok: true, messages: [{ seq: 1, role: 'user', text: 'hi' }, { seq: 2, role: 'assistant', text: 'yo' }], cursor: 1, complete: true };
const QUERY_OUT = { ok: true, report: { usd: 1.5 } };
const ARGS_OUT = { ok: true, type: 'claude', extraArgs: ['--x'], catalogs: { agents: ['a1'] } };
const SKILLS_OUT = { ok: true, names: ['pdf'], disabledSkills: [], injectSkills: [] };

function subresourceFixture() {
  const calls = [];
  return {
    calls,
    opts: {
      getTranscript: (name, limit, since, after = null) => {
        calls.push({ route: 'transcript', name, limit, since, after });
        return name === 'ghost' ? { ok: false, error: 'Session not found' } : TRANSCRIPT_OUT;
      },
      readTestjobOutput: (id) => ({ ok: true, id, text: '' }),
      setTestjobSlots: (slots) => ({ ok: true, slots, applied: 'now', running: 0 }),
      setTestjobExclusive: (exclusive) => (exclusive === 'honour' || exclusive === 'ignore' ? { ok: true, exclusive, applied: 'now', running: 0 } : { ok: false, status: 400, error: 'exclusive must be honour or ignore' }),
      setTestjobBoxArgs: ({ boxArgs }) => (Array.isArray(boxArgs) ? { ok: true, count: boxArgs.length, custom: null, applied: 'now', running: 0 } : { ok: false, status: 400, error: 'name boxArgs (a list) or boxArgsLabel' }),
      getAttachInfo: (name) => {
        calls.push({ route: 'attach', name });
        return name === 'ghost' ? { ok: false } : { ok: true, scrollback: Buffer.from('hi'), cols: 100, rows: 30 };
      },
      sendInput: (name, data) => {
        calls.push({ route: 'input', name, data });
        return name === 'ghost' ? { ok: false } : { ok: true };
      },
      resizePty: (name, cols, rows) => {
        calls.push({ route: 'resize', name, cols, rows });
        return name === 'ghost' ? { ok: false } : { ok: true };
      },
      query: (name, kind, args) => {
        calls.push({ route: 'query', name, kind, args });
        return name === 'ghost' ? { ok: false, error: 'no such session' } : QUERY_OUT;
      },
      send: (name, text, images, client) => {
        const call = images && images.length ? { route: 'dm', name, text, images } : { route: 'dm', name, text };
        calls.push(client ? { ...call, client } : call);
        return name === 'ghost' ? { ok: false, error: 'no such session' } : { ok: true };
      },
      killSession: (name) => {
        calls.push({ route: 'kill', name });
        return name === 'ghost' ? { ok: false, error: 'no such session' } : { ok: true, name };
      },
      restartSession: (name, opts) => {
        calls.push({ route: 'restart', name, fresh: !!(opts && opts.fresh) });
        return name === 'ghost' ? { ok: false, error: 'Session not found in persistence' } : { ok: true, restarted: true };
      },
      getSessionArgs: (name) => {
        calls.push({ route: 'argsGet', name });
        return name === 'ghost' ? { ok: false } : ARGS_OUT;
      },
      setSessionArgs: (name, patch) => {
        calls.push({ route: 'argsSet', name, patch });
        return name === 'ghost' ? { ok: false, error: 'Session not found in persistence' } : { ok: true, restarted: !!patch.restart };
      },
      getSkillCatalog: (name) => {
        calls.push({ route: 'skillsGet', name });
        return name === 'ghost' ? { ok: false } : SKILLS_OUT;
      },
      setSessionSkills: (name, disabledSkills, injectSkills) => {
        calls.push({ route: 'skillsSet', name, disabledSkills, injectSkills });
        return name === 'ghost' ? { ok: false, error: 'Session not found in persistence' } : { ok: true };
      },
      sleepSession: (name) => {
        calls.push({ route: 'sleep', name });
        return name === 'ghost' ? { ok: false, code: 404, error: 'Session not found' } : { ok: true, state: 'asleep' };
      },
      wakeSession: (name) => {
        calls.push({ route: 'wake', name });
        return name === 'ghost' ? { ok: false, code: 404, error: 'Session not found' } : { ok: true, state: 'awake' };
      },
      exportMemory: (name) => {
        calls.push({ route: 'memory', name });
        return name === 'ghost' ? { ok: false, code: 404, error: 'Session not found' } : { ok: true, name, units: [], brief: null };
      },
      getProfile: (name) => {
        calls.push({ route: 'profileGet', name });
        return name === 'ghost' ? { ok: false, code: 404, error: 'Session not found' } : { ok: true, name, profile: null, yaml: null, bytes: 0, updatedAt: null };
      },
      setProfile: (name, input, opts) => {
        calls.push({ route: 'profileSet', name, input, opts });
        return name === 'ghost' ? { ok: false, code: 404, error: 'Session not found' } : { ok: true, name, profile: { game: {}, notes: {} }, yaml: '', bytes: 0, updatedAt: 'x' };
      },
      deleteProfile: (name) => {
        calls.push({ route: 'profileDelete', name });
        return name === 'ghost' ? { ok: false, code: 404, error: 'Session not found' } : { ok: true, existed: false };
      },
      setClientToken: (name, token) => {
        calls.push({ route: 'client-token', name });
        return name === 'ghost' ? { ok: false, code: 404, error: 'Session not found' } : { ok: true, set: token != null };
      },
      describeSession: (name) => {
        calls.push({ route: 'describe', name });
        return { ok: true, capabilities: null, activity: { turns: 0, lastTurnTs: null, pendingMail: 0, transcriptPath: null } };
      },
    },
  };
}

const SUB_WALK = {
  transcript: { get: { method: 'GET' } },
  query: { post: { method: 'POST', body: () => JSON.stringify({ kind: 'report', args: {} }) } },
  attach: { get: { method: 'GET', stream: true } },
  control: { post: { method: 'POST', body: () => JSON.stringify({ action: 'acquire', client: 'walk' }), capture: (st, res) => { st.token = JSON.parse(res.body).token; } } },
  input: { post: { method: 'POST', body: (st) => JSON.stringify({ token: st.token, data: 'x' }) } },
  resize: { post: { method: 'POST', body: (st) => JSON.stringify({ token: st.token, cols: 90, rows: 25 }) } },
  dm: { post: { method: 'POST', body: () => JSON.stringify({ text: 'hi' }) } },
  restart: { post: { method: 'POST', body: () => JSON.stringify({ fresh: false }) } },
  args: { get: { method: 'GET' }, patch: { method: 'PATCH', body: () => JSON.stringify({ extraArgs: ['--y'] }) } },
  skills: { get: { method: 'GET' }, patch: { method: 'PATCH', body: () => JSON.stringify({ disabledSkills: [] }) } },
  sleep: { post: { method: 'POST' } },
  wake: { post: { method: 'POST' } },
  memory: { get: { method: 'GET' } },
  'memory/profile': {
    get: { method: 'GET' },
    put: { method: 'PUT', body: () => JSON.stringify({ game: { level: 1 } }) },
    patch: { method: 'PATCH', body: () => JSON.stringify({ notes: { tip: 'x' } }) },
    delete: { method: 'DELETE' },
  },
  'client-token': { put: { method: 'PUT', body: () => JSON.stringify({ token: 'k'.repeat(16) }) } },
  describe: { get: { method: 'GET' } },
  output: { get: { method: 'GET' } },
};

const VERB_WALK = { list: 'GET', get: 'GET', delete: 'DELETE', post: 'POST' };
const VERB_BODY = { post: JSON.stringify({ slots: 1, exclusive: 'honour', boxArgs: [] }) };

test('RESOURCES: every (resource, verb) answers on a fully-injected node, and every name is a literal path in remote.js', async () => {
  const seen = [];
  const walkState = { token: null };
  const fixture = subresourceFixture();
  await withNode(fixture.opts, async (port) => {
    for (const r of RESOURCES) {
      assert.ok(
        REMOTE_SRC.includes(`'/api/${r.name}'`),
        `remote.js spells no literal '/api/${r.name}' — the constant advertises a path the router does not name`,
      );
      for (const verb of r.verbs) {
        const single = !(verb === 'list' || r.singular === r.name);
        if (single) {
          assert.ok(WALK_ID[r.name], `no walk id seeded for ${r.name}.get — the walk cannot exercise it`);
        }
        const p = single ? `/api/${r.name}/${WALK_ID[r.name]}` : `/api/${r.name}${WALK_QUERY[r.name] || ''}`;
        const method = VERB_WALK[verb];
        assert.ok(method, `no walk method seeded for the ${verb} verb — the walk cannot exercise it`);
        const res = await req(port, p, VERB_BODY[verb] ? { method, body: VERB_BODY[verb], headers: { 'content-type': 'application/json' } } : { method });
        assert.strictEqual(res.status, 200, `${r.name}.${verb} → ${method} ${p} answered ${res.status}: ${res.body}`);
        seen.push(`${r.name}.${verb}`);
      }
      const subs = Object.entries(r.subresources || {})
        .sort(([a], [b]) => (a === 'attach' ? 1 : 0) - (b === 'attach' ? 1 : 0));
      for (const [sub, verbs] of subs) {
        assert.ok(
          REMOTE_SRC.includes(`sub === '${sub}'`),
          `remote.js dispatches on no literal sub === '${sub}' — the constant advertises a subresource the router does not name`,
        );
        for (const verb of verbs) {
          const walk = SUB_WALK[sub] && SUB_WALK[sub][verb];
          assert.ok(walk, `no walk shape seeded for ${r.name}/${sub}.${verb} — the walk cannot exercise it`);
          assert.strictEqual(walk.method.toLowerCase(), verb, `${r.name}/${sub} advertises ${verb}, the walk sends ${walk.method}`);
          const p = `/api/${r.name}/${WALK_ID[r.name]}/${sub}`;
          const body = walk.body ? walk.body(walkState) : undefined;
          const res = await req(port, p, { method: walk.method, body, stream: walk.stream, headers: body ? { 'content-type': 'application/json' } : {} });
          assert.strictEqual(res.status, 200, `${r.name}/${sub}.${verb} → ${walk.method} ${p} answered ${res.status}: ${res.body}`);
          if (walk.capture) walk.capture(walkState, res);
          seen.push(`${r.name}/${sub}.${verb}`);
        }
      }
    }
  });
  assert.deepStrictEqual(seen, [
    'sessions.list', 'sessions.get', 'sessions.delete', 'sessions/transcript.get', 'sessions/query.post',
    'sessions/control.post', 'sessions/input.post', 'sessions/resize.post', 'sessions/dm.post',
    'sessions/restart.post', 'sessions/args.get', 'sessions/args.patch', 'sessions/skills.get',
    'sessions/skills.patch', 'sessions/sleep.post', 'sessions/wake.post', 'sessions/memory.get',
    'sessions/memory/profile.get', 'sessions/memory/profile.put', 'sessions/memory/profile.patch', 'sessions/memory/profile.delete',
    'sessions/client-token.put', 'sessions/describe.get', 'sessions/attach.get', 'workspaces.list',
    'peers.list', 'peers.get', 'teams.list', 'teams.get', 'tickets.list', 'tickets.get',
    'sandboxes.list', 'sandboxes.get', 'agents.list', 'agents.get',
    'docs.list', 'docs.get', 'worktrees.list', 'catalogs.get',
    'node/logs.get', 'offers.list', 'testjobs.list', 'testjobs/output.get', 'testjobs/slots.post', 'testjobs/exclusive.post', 'testjobs/box-args.post',
  ], 'the walk must visit every shipped row — an empty or shortened walk passes vacuously');
  assert.strictEqual(seen.length, 46, 'the walk entered 23 resource verbs, the sessions delete, the 21 session subresource verbs and testjobs output');
  assert.strictEqual(RESOURCES.length, 16, 'the walk covered fewer than the 16 shipped resources');
});

test('GET /api/sessions/:name/transcript: the status and body the deleted /api/transcript/ served, limit and since threaded', async () => {
  const fixture = subresourceFixture();
  await withNode(fixture.opts, async (port) => {
    const r = await req(port, '/api/sessions/alice/transcript');
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(JSON.parse(r.body), TRANSCRIPT_OUT);
    assert.deepStrictEqual(fixture.calls[0], { route: 'transcript', name: 'alice', limit: 100, since: null, after: null }, 'the no-query defaults');
    await req(port, '/api/sessions/alice/transcript?limit=9999&since=4');
    assert.deepStrictEqual(fixture.calls[1], { route: 'transcript', name: 'alice', limit: 500, since: 4, after: null }, 'limit clamped at 500, since parsed');
    const miss = await req(port, '/api/sessions/ghost/transcript');
    assert.strictEqual(miss.status, 404, 'a not-ok callback result is still a 404, as the deleted route answered');
    assert.deepStrictEqual(JSON.parse(miss.body), { ok: false, error: 'Session not found' });
  });
});

test('GET .../transcript?after=: an ISO instant reaches the callback, `since` keeps its seq meaning', async () => {
  const fixture = subresourceFixture();
  await withNode(fixture.opts, async (port) => {
    const r = await req(port, '/api/sessions/alice/transcript?after=2026-09-17T02:00:00.000Z');
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(fixture.calls[0],
      { route: 'transcript', name: 'alice', limit: 100, since: null, after: '2026-09-17T02:00:00.000Z' },
      'after arrives VERBATIM — the route does not re-serialize the operator\'s instant');

    await req(port, '/api/sessions/alice/transcript?since=4&after=2026-09-17T02:00:00.000Z');
    assert.deepStrictEqual(fixture.calls[1],
      { route: 'transcript', name: 'alice', limit: 100, since: 4, after: '2026-09-17T02:00:00.000Z' },
      'the two cursors are independent: since stays an integer seq, after an instant');

    await req(port, '/api/sessions/alice/transcript');
    assert.strictEqual(fixture.calls[2].after, null, 'no after query ⇒ null, not the empty string');
  });
});

test('GET .../transcript?after=: an unparseable instant is a 400 and never reaches the callback', async () => {
  const fixture = subresourceFixture();
  await withNode(fixture.opts, async (port) => {
    for (const bad of ['bogus', '', '30m', 'yesterday']) {
      const r = await req(port, `/api/sessions/alice/transcript?after=${encodeURIComponent(bad)}`);
      assert.strictEqual(r.status, 400, `after="${bad}" must be refused, not silently ignored`);
      assert.deepStrictEqual(JSON.parse(r.body), { ok: false, error: 'bad after (expected an ISO-8601 instant)' });
    }
    assert.strictEqual(fixture.calls.length, 0, 'a refused instant reached no transcript read');
  });
});

test('GET /api/node/logs: the current log file tailed, limit honoured and clamped, missing file is empty', async () => {
  await withNode({}, async (port, { nodeLog }) => {
    const all = JSON.parse((await req(port, '/api/node/logs')).body);
    assert.strictEqual(all.ok, true);
    assert.deepStrictEqual(all.lines, NODE_LOG_SEED.split('\n').filter(Boolean),
      'every seeded line, in file order, with no trailing empty');

    const one = JSON.parse((await req(port, '/api/node/logs?limit=1')).body);
    assert.deepStrictEqual(one.lines, ['2026-09-17T02:00:00.000Z  WARN  [peer] handshake retried'],
      'limit takes the NEWEST lines (a tail), not the oldest');

    const clamped = JSON.parse((await req(port, '/api/node/logs?limit=9999')).body);
    assert.strictEqual(clamped.lines.length, 3, 'an oversized limit clamps rather than erroring');

    fs.writeFileSync(nodeLog, `${NODE_LOG_SEED}2026-09-17T04:00:00.000Z  INFO  [app] appended\n`);
    const grown = JSON.parse((await req(port, '/api/node/logs')).body);
    assert.strictEqual(grown.lines.length, 4, 'the route re-reads the file — it holds no snapshot');

    fs.unlinkSync(nodeLog);
    const gone = JSON.parse((await req(port, '/api/node/logs')).body);
    assert.deepStrictEqual(gone, { ok: true, lines: [] }, 'a missing log is an empty page, never a 500');
  });
});

test('GET /api/node/logs: never reads the ROTATED file, and 501s with no host log path', async () => {
  await withNode({}, async (port, { nodeLog }) => {
    fs.writeFileSync(`${nodeLog}.1`, '2026-09-16T00:00:00.000Z  INFO  [app] previous generation\n');
    const body = JSON.parse((await req(port, '/api/node/logs')).body);
    assert.ok(!body.lines.some((l) => l.includes('previous generation')),
      'the rotated .log.1 is a different file and stays off the wire');
  });
  await withNode({ nodeLogFile: null }, async (port) => {
    const r = await req(port, '/api/node/logs');
    assert.strictEqual(r.status, 501, 'a host that supplies no log path refuses rather than guessing ~/.clodex');
    assert.deepStrictEqual(JSON.parse(r.body), { ok: false, error: 'node logs not available' });
    const names = JSON.parse((await req(port, '/api/resources')).body).resources.map(r2 => r2.name);
    assert.ok(!names.includes('node/logs'), 'and it drops out of the catalog, so the CLI says upgrade');
  });
});

test('GET /api/node/logs: a credential-shaped log line is masked before it reaches the wire', async () => {
  const marker = 'Zq7-NOT-A-REAL-VALUE-Zq7';
  await withNode({}, async (port, { nodeLog }) => {
    fs.writeFileSync(nodeLog, [
      `2026-09-17T00:00:00.000Z  INFO  [remote] token=${marker}`,
      `2026-09-17T00:00:01.000Z  INFO  [peer] Authorization: Bearer ${marker}`,
      `2026-09-17T00:00:02.000Z  WARN  [auth] password: ${marker} rejected`,
      `2026-09-17T00:00:03.000Z  INFO  [box] secret=${marker}`,
      '2026-09-17T00:00:04.000Z  INFO  [app] a plain line survives verbatim',
    ].join('\n') + '\n');
    const raw = (await req(port, '/api/node/logs')).body;
    assert.ok(!raw.includes(marker), 'the value appears NOWHERE in the response body, at any depth');
    const { lines } = JSON.parse(raw);
    assert.strictEqual(lines[0], '2026-09-17T00:00:00.000Z  INFO  [remote] token=[redacted]');
    assert.strictEqual(lines[1], '2026-09-17T00:00:01.000Z  INFO  [peer] Authorization=[redacted]',
      'the `Bearer` scheme word is consumed WITH the value — masking only up to it would leave the credential on the wire');
    assert.strictEqual(lines[2], '2026-09-17T00:00:02.000Z  WARN  [auth] password=[redacted] rejected');
    assert.strictEqual(lines[3], '2026-09-17T00:00:03.000Z  INFO  [box] secret=[redacted]');
    assert.strictEqual(lines[4], '2026-09-17T00:00:04.000Z  INFO  [app] a plain line survives verbatim',
      'a line with no credential shape is passed through byte for byte');
  });
});

test('POST /api/sessions/:name/query: the status and body the deleted /api/query/ served, 501 without the callback', async () => {
  const fixture = subresourceFixture();
  const post = (port, p, body) => req(port, p, { method: 'POST', body, headers: { 'content-type': 'application/json' } });
  await withNode(fixture.opts, async (port) => {
    const r = await post(port, '/api/sessions/alice/query', JSON.stringify({ kind: 'report', args: { detail: true } }));
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(JSON.parse(r.body), QUERY_OUT);
    assert.deepStrictEqual(fixture.calls[0], { route: 'query', name: 'alice', kind: 'report', args: { detail: true } });
    assert.strictEqual((await post(port, '/api/sessions/alice/query', 'not json')).status, 400, 'bad JSON is a 400');
    const miss = await post(port, '/api/sessions/ghost/query', JSON.stringify({ kind: 'report' }));
    assert.strictEqual(miss.status, 404);
    assert.deepStrictEqual(JSON.parse(miss.body), { ok: false, error: 'no such session' });
  });
  await withNode({ ...fixture.opts, query: null }, async (port) => {
    const r = await post(port, '/api/sessions/alice/query', JSON.stringify({ kind: 'report' }));
    assert.strictEqual(r.status, 501);
    assert.deepStrictEqual(JSON.parse(r.body), { ok: false, error: 'query not available' });
  });
});

test('the OLD transcript and query paths are gone — 404, no alias, no legacy shim', async () => {
  const fixture = subresourceFixture();
  await withNode(fixture.opts, async (port) => {
    assert.strictEqual((await req(port, '/api/transcript/alice')).status, 404, 'GET /api/transcript/:name still answers');
    assert.strictEqual((await req(port, '/api/transcript/alice?limit=5')).status, 404);
    const q = await req(port, '/api/query/alice', { method: 'POST', body: JSON.stringify({ kind: 'report' }), headers: { 'content-type': 'application/json' } });
    assert.strictEqual(q.status, 404, 'POST /api/query/:name still answers');
    assert.strictEqual(fixture.calls.length, 0, 'no old-path request reached a callback');
  });
  assert.ok(!REMOTE_SRC.includes("'/api/transcript/'"), "remote.js still spells the old '/api/transcript/' prefix");
  assert.ok(!REMOTE_SRC.includes("'/api/query/'"), "remote.js still spells the old '/api/query/' prefix");
});

test('a trailing slash on a session path is a 404, not the resource it looks like', async () => {
  const fixture = subresourceFixture();
  await withNode(fixture.opts, async (port) => {
    const ok = await req(port, '/api/sessions/alice');
    assert.strictEqual(ok.status, 200, 'ENTER: the same request WITHOUT the slash is the shipped resource');

    const slashed = await req(port, '/api/sessions/alice/');
    assert.strictEqual(slashed.status, 404,
      "a trailing slash splits to an empty sub, which matches no route. It answered 400 ('bad session name') "
      + 'before the resource wire and nothing pinned the change, so the status has drifted once already.');
    assert.strictEqual(fixture.calls.length, 0, 'and the slashed spelling reached no callback');
  });
});

test('the OLD attach/control/input/resize paths are gone — 404, no alias, no legacy shim', async () => {
  const fixture = subresourceFixture();
  const post = (port, p, body) => req(port, p, { method: 'POST', body, headers: { 'content-type': 'application/json' } });
  await withNode(fixture.opts, async (port) => {
    assert.strictEqual((await req(port, '/api/attach/alice')).status, 404, 'GET /api/attach/:name still answers');
    assert.strictEqual((await post(port, '/api/control/alice', JSON.stringify({ action: 'acquire' }))).status, 404, 'POST /api/control/:name still answers');
    assert.strictEqual((await post(port, '/api/input/alice', JSON.stringify({ data: 'x' }))).status, 404, 'POST /api/input/:name still answers');
    assert.strictEqual((await post(port, '/api/resize/alice', JSON.stringify({ cols: 90, rows: 25 }))).status, 404, 'POST /api/resize/:name still answers');
    assert.strictEqual(fixture.calls.length, 0, 'no old-path request reached a callback');
  });
  for (const old of ["'/api/attach/'", "'/api/control/'", "'/api/input/'", "'/api/resize/'"]) {
    assert.ok(!REMOTE_SRC.includes(old), `remote.js still spells the old ${old} prefix`);
  }
});

test('GET /api/sessions/:name/attach: the SSE the deleted /api/attach/ served, 501 without the callback', async () => {
  const fixture = subresourceFixture();
  await withNode(fixture.opts, async (port) => {
    const r = await req(port, '/api/sessions/alice/attach', { stream: true, until: 'event: replay' });
    assert.strictEqual(r.status, 200);
    assert.match(r.body, /event: replay\ndata: /, 'the stream carries the replay frame the old route sent');
    const replay = JSON.parse(r.body.split('event: replay\ndata: ')[1].split('\n')[0]);
    assert.deepStrictEqual(
      { b64: replay.b64, cols: replay.cols, rows: replay.rows, holder: replay.holder },
      { b64: Buffer.from('hi').toString('base64'), cols: 100, rows: 30, holder: null },
    );
    const miss = await req(port, '/api/sessions/ghost/attach');
    assert.strictEqual(miss.status, 404, 'a not-ok callback result is still a 404');
    assert.deepStrictEqual(JSON.parse(miss.body), { ok: false, error: 'no such session' });
  });
  await withNode({ ...fixture.opts, getAttachInfo: null }, async (port) => {
    const r = await req(port, '/api/sessions/alice/attach');
    assert.strictEqual(r.status, 501);
    assert.deepStrictEqual(JSON.parse(r.body), { ok: false, error: 'attach not available' });
  });
});

test('sessions/control|input|resize: control-token semantics and resize bounds, byte for byte as the deleted routes served', async () => {
  const fixture = subresourceFixture();
  const post = (port, p, body) => req(port, p, { method: 'POST', body, headers: { 'content-type': 'application/json' } });
  await withNode(fixture.opts, async (port) => {
    const acq = await post(port, '/api/sessions/alice/control', JSON.stringify({ action: 'acquire', client: 'walker' }));
    assert.strictEqual(acq.status, 200);
    const token = JSON.parse(acq.body).token;
    assert.match(token, /^[0-9a-f]{32}$/, 'acquire mints a 16-byte hex token');

    const wrong = await post(port, '/api/sessions/alice/input', JSON.stringify({ token: 'bogus', data: 'evil' }));
    assert.strictEqual(wrong.status, 403);
    assert.deepStrictEqual(JSON.parse(wrong.body), { ok: false, error: 'not the control holder' });

    assert.strictEqual((await post(port, '/api/sessions/alice/input', JSON.stringify({ token, data: 'ls\r' }))).status, 200);
    assert.deepStrictEqual(fixture.calls.at(-1), { route: 'input', name: 'alice', data: 'ls\r' });

    for (const dims of [{ cols: 19, rows: 25 }, { cols: 501, rows: 25 }, { cols: 90, rows: 4 }, { cols: 90, rows: 301 }]) {
      const bad = await post(port, '/api/sessions/alice/resize', JSON.stringify({ token, ...dims }));
      assert.strictEqual(bad.status, 400, `resize ${JSON.stringify(dims)} was accepted`);
      assert.deepStrictEqual(JSON.parse(bad.body), { ok: false, error: 'bad dimensions' });
    }
    assert.strictEqual((await post(port, '/api/sessions/alice/resize', JSON.stringify({ token, cols: 20, rows: 300 }))).status, 200, 'the bounds are inclusive');

    assert.strictEqual((await post(port, '/api/sessions/alice/control', 'not json')).status, 400, 'bad JSON is a 400');
    assert.deepStrictEqual(
      JSON.parse((await post(port, '/api/sessions/alice/control', JSON.stringify({ action: 'nope' }))).body),
      { ok: false, error: 'bad action' },
    );
    assert.strictEqual((await post(port, '/api/sessions/ghost/control', JSON.stringify({ action: 'acquire' }))).status, 404);
    assert.strictEqual((await post(port, '/api/sessions/alice/control', JSON.stringify({ action: 'release', token }))).status, 200);
    assert.strictEqual(
      (await post(port, '/api/sessions/alice/control', JSON.stringify({ action: 'release', token }))).status, 403,
      'the token died with the release',
    );
  });
  await withNode({ ...fixture.opts, sendInput: null }, async (port) => {
    assert.deepStrictEqual(JSON.parse((await post(port, '/api/sessions/alice/control', '{}')).body), { ok: false, error: 'control not available' });
    assert.deepStrictEqual(JSON.parse((await post(port, '/api/sessions/alice/input', '{}')).body), { ok: false, error: 'input not available' });
  });
  await withNode({ ...fixture.opts, resizePty: null }, async (port) => {
    const r = await post(port, '/api/sessions/alice/resize', '{}');
    assert.strictEqual(r.status, 501);
    assert.deepStrictEqual(JSON.parse(r.body), { ok: false, error: 'resize not available' });
  });
});

test('the OLD session-write paths are gone — 404, no alias, no legacy shim', async () => {
  const fixture = subresourceFixture();
  const post = (port, p, body) => req(port, p, { method: 'POST', body, headers: { 'content-type': 'application/json' } });
  await withNode(fixture.opts, async (port) => {
    assert.strictEqual((await post(port, '/api/send', JSON.stringify({ name: 'alice', text: 'hi' }))).status, 404, 'POST /api/send still answers');
    assert.strictEqual((await post(port, '/api/kill/alice', '{}')).status, 404, 'POST /api/kill/:name still answers');
    assert.strictEqual((await post(port, '/api/restart-session/alice', '{}')).status, 404, 'POST /api/restart-session/:name still answers');
    assert.strictEqual((await req(port, '/api/session-args/alice')).status, 404, 'GET /api/session-args/:name still answers');
    assert.strictEqual((await post(port, '/api/session-args/alice', '{}')).status, 404, 'POST /api/session-args/:name still answers');
    assert.strictEqual((await req(port, '/api/skill-catalog/alice')).status, 404, 'GET /api/skill-catalog/:name still answers');
    assert.strictEqual((await post(port, '/api/session-skills/alice', '{}')).status, 404, 'POST /api/session-skills/:name still answers');
    assert.strictEqual(fixture.calls.length, 0, 'no old-path request reached a callback');
  });
  for (const old of ["'/api/send'", "'/api/kill/'", "'/api/restart-session/'", "'/api/session-args/'", "'/api/skill-catalog/'", "'/api/session-skills/'"]) {
    assert.ok(!REMOTE_SRC.includes(old), `remote.js still spells the old ${old} path`);
  }
});

test('POST /api/sessions/:name/dm: the path names the session — a body `name` is ignored, never obeyed', async () => {
  const fixture = subresourceFixture();
  const post = (port, p, body) => req(port, p, { method: 'POST', body, headers: { 'content-type': 'application/json' } });
  await withNode(fixture.opts, async (port) => {
    const r = await post(port, '/api/sessions/alice/dm', JSON.stringify({ name: 'bob', text: 'hi' }));
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(fixture.calls.at(-1), { route: 'dm', name: 'alice', text: 'hi' }, 'the path name won over the body name');

    assert.strictEqual((await post(port, '/api/sessions/alice/dm', JSON.stringify({ text: '   ' }))).status, 400, 'whitespace-only text is empty');
    assert.deepStrictEqual(
      JSON.parse((await post(port, '/api/sessions/alice/dm', JSON.stringify({ name: 'alice' }))).body),
      { ok: false, error: 'empty message' },
    );
    assert.strictEqual((await post(port, '/api/sessions/alice/dm', 'not json')).status, 400, 'bad JSON is a 400');
    const miss = await post(port, '/api/sessions/ghost/dm', JSON.stringify({ text: 'hi' }));
    assert.strictEqual(miss.status, 404, 'a not-ok callback result is still a 404');
  });
});

test('POST /api/sessions/:name/dm: a valid client rides to the send callback, an invalid one is dropped rather than refused', async () => {
  const fixture = subresourceFixture();
  const post = (port, p, body) => req(port, p, { method: 'POST', body, headers: { 'content-type': 'application/json' } });
  const png = { mediaType: 'image/png', data: 'UE5H' };
  await withNode(fixture.opts, async (port) => {
    assert.strictEqual((await post(port, '/api/sessions/alice/dm', JSON.stringify({ text: 'hi', client: 'ios' }))).status, 200);
    assert.deepStrictEqual(fixture.calls.at(-1), { route: 'dm', name: 'alice', text: 'hi', client: 'ios' });
    assert.strictEqual((await post(port, '/api/sessions/alice/dm', JSON.stringify({ text: 'look', images: [png], client: 'ios' }))).status, 200);
    assert.deepStrictEqual(fixture.calls.at(-1), { route: 'dm', name: 'alice', text: 'look', images: [png], client: 'ios' });
    for (const bad of ['iOS', '(via x)', 'a'.repeat(17), 7, '']) {
      const r = await post(port, '/api/sessions/alice/dm', JSON.stringify({ text: 'hi', client: bad }));
      assert.strictEqual(r.status, 200, `client ${JSON.stringify(bad)} is not a 400`);
      assert.deepStrictEqual(fixture.calls.at(-1), { route: 'dm', name: 'alice', text: 'hi' }, `client ${JSON.stringify(bad)} is dropped`);
    }
  });
});

test('POST /api/sessions/:name/dm: images ride through validated, an images-only body is accepted, a bad one is the validator\'s 400', async () => {
  const fixture = subresourceFixture();
  const post = (port, p, body) => req(port, p, { method: 'POST', body, headers: { 'content-type': 'application/json' } });
  const png = { mediaType: 'image/png', data: 'UE5H' };
  await withNode(fixture.opts, async (port) => {
    const only = await post(port, '/api/sessions/alice/dm', JSON.stringify({ text: '', images: [{ ...png, extra: 1 }] }));
    assert.strictEqual(only.status, 200);
    assert.deepStrictEqual(fixture.calls.at(-1), { route: 'dm', name: 'alice', text: '', images: [png] });
    assert.strictEqual((await post(port, '/api/sessions/alice/dm', JSON.stringify({ text: 'look', images: [png] }))).status, 200);
    assert.deepStrictEqual(fixture.calls.at(-1), { route: 'dm', name: 'alice', text: 'look', images: [png] });
    const n = fixture.calls.length;
    const bad = await post(port, '/api/sessions/alice/dm', JSON.stringify({ text: 'x', images: [{ mediaType: 'image/svg+xml', data: 'AAAA' }] }));
    assert.strictEqual(bad.status, 400);
    assert.deepStrictEqual(JSON.parse(bad.body), { ok: false, error: 'unsupported image type: image/svg+xml' });
    assert.strictEqual((await post(port, '/api/sessions/alice/dm', JSON.stringify({ text: 'x', images: 'nope' }))).status, 400);
    assert.deepStrictEqual(JSON.parse((await post(port, '/api/sessions/alice/dm', JSON.stringify({ text: ' ', images: [] }))).body),
      { ok: false, error: 'empty message' });
    assert.strictEqual(fixture.calls.length, n, 'a refused body never reaches send');
  });
});

test('POST /api/sessions/:name/dm: its own body cap fits five 5 MB images; above it is 413, and every other route stays at 64 KB', async () => {
  assert.strictEqual(DM_MAX_BODY, 5 * Math.ceil(5 * 1024 * 1024 / 3) * 4 + 64 * 1024);
  const fixture = subresourceFixture();
  const post = (port, p, body) => req(port, p, { method: 'POST', body, headers: { 'content-type': 'application/json' } });
  const img = { mediaType: 'image/png', data: Buffer.alloc(5 * 1024 * 1024).toString('base64') };
  await withNode(fixture.opts, async (port) => {
    const full = await post(port, '/api/sessions/alice/dm', JSON.stringify({ text: 't'.repeat(60 * 1024), images: [img, img, img, img, img] }));
    assert.strictEqual(full.status, 200);
    assert.strictEqual(fixture.calls.at(-1).images.length, 5);
    assert.strictEqual(await rawPostStatus(port, '/api/sessions/alice/dm', DM_MAX_BODY + 1), 'HTTP/1.1 413 Payload Too Large');
    assert.strictEqual(await rawPostStatus(port, '/api/sessions/alice/input', 100 * 1024), 'HTTP/1.1 413 Payload Too Large');
    const n = fixture.calls.length;
    const small = await post(port, '/api/sessions/alice/dm', JSON.stringify({ text: 'y'.repeat(100 * 1024) }));
    assert.strictEqual(small.status, 200, 'a 100 KB text-only dm is under the dm cap');
    assert.strictEqual(fixture.calls.length, n + 1);
  });
});

test('hello caps carry images, and /api/sessions rows say whether a seat is streamed or a terminal', async () => {
  await withNode({}, async (port) => {
    const caps = JSON.parse((await req(port, '/api/peer/hello')).body).caps;
    assert.ok(caps.includes('images'), `hello caps lack 'images': ${JSON.stringify(caps)}`);
    const list = JSON.parse((await req(port, '/api/sessions')).body).sessions;
    assert.deepStrictEqual(list.map((r) => [r.name, r.io]), [['alice', 'pty'], ['bob', 'stream']]);
  });
});

test('DELETE /api/sessions/:name and POST .../restart: the statuses the deleted kill/restart-session routes served', async () => {
  const fixture = subresourceFixture();
  const post = (port, p, body) => req(port, p, { method: 'POST', body, headers: { 'content-type': 'application/json' } });
  await withNode(fixture.opts, async (port) => {
    const k = await req(port, '/api/sessions/alice', { method: 'DELETE' });
    assert.strictEqual(k.status, 200);
    assert.deepStrictEqual(JSON.parse(k.body), { ok: true, name: 'alice' });
    assert.deepStrictEqual(fixture.calls.at(-1), { route: 'kill', name: 'alice' });
    assert.strictEqual((await req(port, '/api/sessions/ghost', { method: 'DELETE' })).status, 404);

    assert.strictEqual((await post(port, '/api/sessions/alice/restart', JSON.stringify({ fresh: true }))).status, 200);
    assert.deepStrictEqual(fixture.calls.at(-1), { route: 'restart', name: 'alice', fresh: true });
    assert.strictEqual((await post(port, '/api/sessions/alice/restart', '')).status, 200, 'an empty body is a plain restart');
    assert.deepStrictEqual(fixture.calls.at(-1), { route: 'restart', name: 'alice', fresh: false });
    assert.strictEqual((await post(port, '/api/sessions/alice/restart', 'not json')).status, 400, 'bad JSON is a 400');
    assert.strictEqual((await post(port, '/api/sessions/ghost/restart', '{}')).status, 404);
  });
  await withNode({ ...fixture.opts, restartSession: null }, async (port) => {
    const r = await post(port, '/api/sessions/alice/restart', '{}');
    assert.strictEqual(r.status, 501);
    assert.deepStrictEqual(JSON.parse(r.body), { ok: false, error: 'restart not available' });
  });
});

test('sessions/args and sessions/skills: GET reads, PATCH writes, and the merge-patch body reaches the owner', async () => {
  const fixture = subresourceFixture();
  const patch = (port, p, body) => req(port, p, { method: 'PATCH', body, headers: { 'content-type': 'application/json' } });
  await withNode(fixture.opts, async (port) => {
    const a = await req(port, '/api/sessions/alice/args');
    assert.strictEqual(a.status, 200);
    assert.deepStrictEqual(JSON.parse(a.body), ARGS_OUT);
    assert.strictEqual((await req(port, '/api/sessions/ghost/args')).status, 404);

    assert.strictEqual((await patch(port, '/api/sessions/alice/args', JSON.stringify({ extraArgs: ['--y'], restart: true }))).status, 200);
    assert.deepStrictEqual(fixture.calls.at(-1), { route: 'argsSet', name: 'alice', patch: { extraArgs: ['--y'], restart: true } });
    assert.strictEqual((await patch(port, '/api/sessions/alice/args', 'not json')).status, 400);

    const sk = await req(port, '/api/sessions/alice/skills');
    assert.strictEqual(sk.status, 200);
    assert.deepStrictEqual(JSON.parse(sk.body), SKILLS_OUT);
    assert.strictEqual((await req(port, '/api/sessions/ghost/skills')).status, 404);

    assert.strictEqual((await patch(port, '/api/sessions/alice/skills', JSON.stringify({ disabledSkills: ['xlsx'], injectSkills: ['my'] }))).status, 200);
    assert.deepStrictEqual(fixture.calls.at(-1), { route: 'skillsSet', name: 'alice', disabledSkills: ['xlsx'], injectSkills: ['my'] });
    assert.strictEqual((await patch(port, '/api/sessions/alice/skills', 'not json')).status, 400);
  });
  await withNode({ ...fixture.opts, getSessionArgs: null, setSessionSkills: null }, async (port) => {
    assert.deepStrictEqual(JSON.parse((await req(port, '/api/sessions/alice/args')).body), { ok: false, error: 'args not available' });
    assert.deepStrictEqual(JSON.parse((await patch(port, '/api/sessions/alice/skills', '{}')).body), { ok: false, error: 'skills not available' });
  });
});

test('verb gating: a node without killSession drops `delete` from the sessions verbs AND 501s DELETE', async () => {
  const fixture = subresourceFixture();
  await withNode({ ...fixture.opts, killSession: null }, async (port) => {
    const doc = JSON.parse((await req(port, '/api/resources')).body);
    const sessions = doc.resources.find((r) => r.name === 'sessions');
    assert.deepStrictEqual(sessions.verbs, ['list', 'get'], 'the document advertises a delete this node cannot serve');
    const r = await req(port, '/api/sessions/alice', { method: 'DELETE' });
    assert.strictEqual(r.status, 501);
    assert.deepStrictEqual(JSON.parse(r.body), { ok: false, error: 'delete not available' });
    assert.strictEqual(fixture.calls.length, 0, 'the refused DELETE reached no callback');
  });
});

test('per-verb subresource gating: args keeps get and drops patch when only setSessionArgs is absent', async () => {
  const fixture = subresourceFixture();
  await withNode({ ...fixture.opts, setSessionArgs: null }, async (port) => {
    const doc = JSON.parse((await req(port, '/api/resources')).body);
    const sessions = doc.resources.find((r) => r.name === 'sessions');
    assert.deepStrictEqual(sessions.subresources.args, ['get'], 'the read half must survive a missing write callback');
    assert.strictEqual((await req(port, '/api/sessions/alice/args')).status, 200);
    const w = await req(port, '/api/sessions/alice/args', { method: 'PATCH', body: '{}', headers: { 'content-type': 'application/json' } });
    assert.strictEqual(w.status, 501);
  });
  await withNode({ ...fixture.opts, getSessionArgs: null, setSessionArgs: null }, async (port) => {
    const doc = JSON.parse((await req(port, '/api/resources')).body);
    const sessions = doc.resources.find((r) => r.name === 'sessions');
    assert.ok(!('args' in sessions.subresources), 'a subresource with no servable verb is dropped whole');
  });
});

test('subresource gating: a node with the attach/control callbacks nulled omits them from the document AND 501s the routes', async () => {
  const fixture = subresourceFixture();
  const nulled = { ...fixture.opts, getAttachInfo: null, sendInput: null, resizePty: null };
  await withNode(nulled, async (port) => {
    const doc = JSON.parse((await req(port, '/api/resources')).body);
    const sessions = doc.resources.find((r) => r.name === 'sessions');
    assert.deepStrictEqual(
      Object.keys(sessions.subresources), ['transcript', 'query', 'dm', 'restart', 'args', 'skills', 'sleep', 'wake', 'memory', 'memory/profile', 'client-token', 'describe'],
      'the document advertises a subresource this node cannot serve',
    );
    assert.strictEqual((await req(port, '/api/sessions/alice/attach')).status, 501);

    for (const [sub, verbs] of Object.entries(sessions.subresources)) {
      for (const verb of verbs) {
        const walk = SUB_WALK[sub][verb];
        const body = walk.body ? walk.body({ token: null }) : undefined;
        const res = await req(port, `/api/sessions/alice/${sub}`, {
          method: walk.method, body, stream: walk.stream,
          headers: body ? { 'content-type': 'application/json' } : {},
        });
        assert.strictEqual(res.status, 200, `served ${sub}.${verb} answered ${res.status}: ${res.body}`);
      }
    }
  });
});

test('subresource gating: a node with sleepSession nulled omits sleep from the document AND 501s the route', async () => {
  const fixture = subresourceFixture();
  await withNode({ ...fixture.opts, sleepSession: null }, async (port) => {
    const doc = JSON.parse((await req(port, '/api/resources')).body);
    const sessions = doc.resources.find((r) => r.name === 'sessions');
    assert.ok('wake' in sessions.subresources, 'ENTER: the sibling stays advertised');
    assert.ok(!('sleep' in sessions.subresources), 'the document advertises sleep on a node that cannot serve it');
    const res = await req(port, '/api/sessions/alice/sleep', { method: 'POST' });
    assert.strictEqual(res.status, 501);
    assert.deepStrictEqual(JSON.parse(res.body), { ok: false, error: 'sleep not available' });
  });
});

test('/api/sessions/:name/<anything else>: 404, and a deeper path is not read as a subresource', async () => {
  const fixture = subresourceFixture();
  await withNode(fixture.opts, async (port) => {
    for (const p of ['/api/sessions/alice/nope', '/api/sessions/alice/transcript/extra', '/api/sessions/alice/query']) {
      const r = await req(port, p);
      assert.strictEqual(r.status, 404, `GET ${p} answered ${r.status}`);
      assert.deepStrictEqual(JSON.parse(r.body), { ok: false, error: 'not found' });
    }
    const wrongMethod = await req(port, '/api/sessions/alice/transcript', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
    assert.strictEqual(wrongMethod.status, 404, 'the subresource is dispatched on (method, sub), not on sub alone');
    assert.strictEqual(fixture.calls.length, 0, 'no bad-subresource request reached a callback');
  });
});

test('GET /api/sessions/%ZZ: a malformed escape is a 400 bad session name, not a 500', async () => {
  await withNode({}, async (port) => {
    for (const p of ['/api/sessions/%ZZ', '/api/sessions/%E0%A4%A/transcript']) {
      const r = await req(port, p);
      assert.strictEqual(r.status, 400, `${p} answered ${r.status}: ${r.body}`);
      assert.deepStrictEqual(JSON.parse(r.body), { ok: false, error: 'bad session name' });
    }
  });
});

test('GET /api/resources: the document a fully-injected node serves', async () => {
  await withNode({}, async (port) => {
    const r = await req(port, '/api/resources');
    assert.strictEqual(r.status, 200);
    const doc = JSON.parse(r.body);
    assert.deepStrictEqual(doc, { ok: true, version: 9, resources: RESOURCES });
    assert.deepStrictEqual(doc.resources.find((x) => x.name === 'sessions').subresources['client-token'], ['put']);
  });
});

test('hello carries the resources cap', async () => {
  await withNode({}, async (port) => {
    const caps = JSON.parse((await req(port, '/api/peer/hello')).body).caps;
    assert.ok(caps.includes('resources'), `hello caps lack 'resources': ${JSON.stringify(caps)}`);
  });
});

test('GET /api/workspaces: the four-key row, and nothing of the window geometry', async () => {
  await withNode({}, async (port) => {
    const r = await req(port, '/api/workspaces');
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(JSON.parse(r.body), {
      ok: true,
      workspaces: [
        { id: 'ws-alpha', name: 'Alpha', open: true, lastFocusedAt: 1700000000000 },
        { id: 'ws-beta', name: 'Beta', open: false, lastFocusedAt: null },
      ],
    });
  });
});

test('workspaces: 501 and absent from /api/resources when listWorkspaces is not injected', async () => {
  await withNode({ listWorkspaces: null }, async (port) => {
    assert.strictEqual((await req(port, '/api/workspaces')).status, 501);
    const names = JSON.parse((await req(port, '/api/resources')).body).resources.map(r => r.name);
    assert.deepStrictEqual(names, ['sessions', 'peers', 'teams', 'tickets', 'sandboxes', 'agents', 'docs', 'worktrees', 'catalogs', 'node/logs', 'offers', 'testjobs', 'testjobs/slots', 'testjobs/exclusive', 'testjobs/box-args']);
  });
});

test('catalogs: absent from /api/resources when getCatalogs is not injected', async () => {
  await withNode({ getCatalogs: null }, async (port) => {
    const names = JSON.parse((await req(port, '/api/resources')).body).resources.map(r => r.name);
    assert.deepStrictEqual(names, ['sessions', 'workspaces', 'peers', 'teams', 'tickets', 'sandboxes', 'agents', 'docs', 'worktrees', 'node/logs', 'offers', 'testjobs', 'testjobs/slots', 'testjobs/exclusive', 'testjobs/box-args']);
  });
});

const ALICE_ROW = {
  name: 'alice', type: 'claude', io: 'pty', workspace: 'Alpha', workspaceId: 'ws-alpha', activityTs: 1700000000000,
  stats: { model: null, cost: null, requests: null, ctxTok: null, ctxSize: null, ctxPct: null },
  activity: 'idle',
};

test('GET /api/sessions/:name: 200 with the whole row the list serves, plus activity', async () => {
  await withNode({}, async (port) => {
    const r = await req(port, '/api/sessions/alice');
    assert.strictEqual(r.status, 200);
    const { session } = JSON.parse(r.body);
    assert.deepStrictEqual({ ...session, cwd: undefined }, { ...ALICE_ROW, cwd: undefined });
    assert.ok(session.cwd, 'the row carries a cwd');
    const list = JSON.parse((await req(port, '/api/sessions')).body).sessions;
    assert.deepStrictEqual(session, list.find(s => s.name === 'alice'));
    assert.deepStrictEqual(list.map(s => [s.name, s.activityTs]), [['alice', 1700000000000], ['bob', null]],
      'the list carries activityTs, null for a seat never stamped');
  });
});

test('sessionRow: activityTs is the seat\'s epoch ms when stamped and null when not', () => {
  const { deps } = makeDeps();
  deps.manager.sessions = new Map([
    ['s1', { name: 's1', type: 'claude', cwd: '/w/s1', workspaceId: 'ws-alpha', activityTs: 1700000000000 }],
    ['s2', { name: 's2', type: 'codex', cwd: '/w/s2', workspaceId: 'ws-beta', io: 'stream' }],
  ]);
  const opts = captureOptions(deps);
  const stats = { model: null, cost: null, requests: null, ctxTok: null, ctxSize: null, ctxPct: null };
  assert.deepStrictEqual(opts.getSessions(), [
    { name: 's1', type: 'claude', io: 'pty', cwd: '/w/s1', workspace: 'Alpha', workspaceId: 'ws-alpha', activityTs: 1700000000000, stats },
    { name: 's2', type: 'codex', io: 'stream', cwd: '/w/s2', workspace: 'Beta', workspaceId: 'ws-beta', activityTs: null, stats },
  ]);
  assert.deepStrictEqual(opts.getSession('s2').activityTs, null);
});

test('GET /api/sessions/:name: 404 for an unknown name and for a dead session', async () => {
  await withNode({}, async (port) => {
    const miss = await req(port, '/api/sessions/nobody');
    assert.strictEqual(miss.status, 404);
    assert.deepStrictEqual(JSON.parse(miss.body), { ok: false, error: 'Session not found' });
    assert.strictEqual((await req(port, '/api/sessions/ghost')).status, 404, 'a _dead session is not a session');
  });
});

test('GET /api/sessions/:name: 400 on a name NAME_RE refuses', async () => {
  await withNode({}, async (port) => {
    const r = await req(port, '/api/sessions/bad%20name');
    assert.strictEqual(r.status, 400);
    assert.deepStrictEqual(JSON.parse(r.body), { ok: false, error: 'bad session name' });
    assert.strictEqual((await req(port, `/api/sessions/${'x'.repeat(65)}`)).status, 400);
  });
});

test('route order: POST /api/sessions still reaches createSession', async () => {
  await withNode({}, async (port, { createCalls }) => {
    const body = JSON.stringify({ name: 'newbie', type: 'claude', cwd: '/tmp/newbie' });
    const r = await req(port, '/api/sessions', { method: 'POST', body, headers: { 'content-type': 'application/json' } });
    assert.strictEqual(r.status, 200, `create answered ${r.status}: ${r.body}`);
    assert.strictEqual(JSON.parse(r.body).name, 'newbie');
    assert.strictEqual(createCalls.length, 1, 'the create closure ran');
    assert.strictEqual(createCalls[0][0], 'newbie');
  });
});

test('GET /api/sessions?workspace=: filters by workspace name and by id', async () => {
  await withNode({}, async (port) => {
    const names = async (q) => JSON.parse((await req(port, `/api/sessions${q}`)).body).sessions.map(s => s.name);
    assert.deepStrictEqual(await names(''), ['alice', 'bob'], 'both live sessions unfiltered');
    assert.deepStrictEqual(await names('?workspace=Alpha'), ['alice'], 'filtered by display name');
    assert.deepStrictEqual(await names('?workspace=ws-alpha'), ['alice'], 'filtered by id');
    assert.deepStrictEqual(await names('?workspace=Beta'), ['bob']);
    assert.deepStrictEqual(await names('?workspace=ws-beta'), ['bob']);
  });
});

test('GET /api/sessions?workspace=: an unknown value is an empty list, not an error', async () => {
  await withNode({}, async (port) => {
    const r = await req(port, '/api/sessions?workspace=ws-nope');
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(JSON.parse(r.body), { ok: true, sessions: [] });
  });
});

const PEER_ROW = {
  id: 'boxy', label: 'Boxy', url: 'http://127.0.0.1:7070', direct: true, online: true,
  host: 'boxy-host', version: '9.9.9', caps: ['send'], platform: 'linux', srcDir: null,
  webHost: null, wirescope: null,
  tunnel: { id: 'boxy', kind: 'ssh', state: 'up' },
  webTunnel: { id: 'boxy', kind: 'ssh', state: 'down' },
};

test('GET /api/peers: the composed row, with the per-peer sessions array dropped', async () => {
  await withNode({}, async (port) => {
    const r = await req(port, '/api/peers');
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(JSON.parse(r.body), { ok: true, peers: [PEER_ROW] });
    assert.ok(!('sessions' in JSON.parse(r.body).peers[0]), 'a list row carries no sessions array');
  });
});

test('GET /api/peers/:id: 200 keeps sessions, 404 unknown, 400 bad id', async () => {
  await withNode({}, async (port) => {
    const r = await req(port, '/api/peers/boxy');
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(JSON.parse(r.body), {
      ok: true, peer: { ...PEER_ROW, sessions: [{ name: 'remote-seat', type: 'claude' }] },
    });
    const miss = await req(port, '/api/peers/nobody');
    assert.strictEqual(miss.status, 404);
    assert.deepStrictEqual(JSON.parse(miss.body), { ok: false, error: 'Peer not found' });
    const bad = await req(port, '/api/peers/bad%20id');
    assert.strictEqual(bad.status, 400);
    assert.deepStrictEqual(JSON.parse(bad.body), { ok: false, error: 'bad peer id' });
  });
});

test('peers: 501 and absent from /api/resources when listPeers is not injected', async () => {
  await withNode({ listPeers: null }, async (port) => {
    assert.strictEqual((await req(port, '/api/peers')).status, 501);
    assert.strictEqual((await req(port, '/api/peers/boxy')).status, 501);
    const names = JSON.parse((await req(port, '/api/resources')).body).resources.map(r => r.name);
    assert.ok(!names.includes('peers'), `peers is still advertised: ${names.join(',')}`);
  });
});

test('GET /api/teams: the name rows, and the single get folds in activity', async () => {
  await withNode({}, async (port) => {
    const list = await req(port, '/api/teams');
    assert.strictEqual(list.status, 200);
    assert.deepStrictEqual(JSON.parse(list.body), { ok: true, teams: [{ name: 'alpha' }, { name: 'beta' }] });
    const one = await req(port, '/api/teams/alpha');
    assert.strictEqual(one.status, 200);
    const { team } = JSON.parse(one.body);
    assert.strictEqual(team.name, 'alpha');
    assert.strictEqual(team.lead, 'alpha-lead');
    assert.deepStrictEqual(team.activity, {
      roles: { lead: { dispatch: 'session', live: ['alpha-lead'], open: [], last: null } },
    }, 'the single get folds in teamActivity');
  });
});

test('GET /api/teams/:name: 404 unknown, 400 bad name', async () => {
  await withNode({}, async (port) => {
    const miss = await req(port, '/api/teams/nosuch');
    assert.strictEqual(miss.status, 404);
    assert.deepStrictEqual(JSON.parse(miss.body), { ok: false, error: 'Team not found' });
    const bad = await req(port, '/api/teams/bad%20name');
    assert.strictEqual(bad.status, 400);
    assert.deepStrictEqual(JSON.parse(bad.body), { ok: false, error: 'bad team name' });
  });
});

test('teams: 501 and absent from /api/resources when listTeams is not injected', async () => {
  await withNode({ listTeams: null }, async (port) => {
    assert.strictEqual((await req(port, '/api/teams')).status, 501);
    assert.strictEqual((await req(port, '/api/teams/alpha')).status, 501);
    const names = JSON.parse((await req(port, '/api/resources')).body).resources.map(r => r.name);
    assert.ok(!names.includes('teams'), `teams is still advertised: ${names.join(',')}`);
  });
});

test('GET /api/tickets: every board, each row tagged with its team', async () => {
  await withNode({}, async (port) => {
    const r = await req(port, '/api/tickets');
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(JSON.parse(r.body), {
      ok: true,
      tickets: [
        { id: 't1', state: 'open', assignee: 'hand', title: 'alpha open', team: 'alpha' },
        { id: 't2', state: 'done', assignee: 'hand', title: 'alpha done', team: 'alpha' },
        { id: 't9', state: 'cancelled', assignee: null, title: 'alpha cancelled', team: 'alpha' },
        { id: 't1', state: 'done', assignee: 'other', title: 'beta done', team: 'beta' },
        { id: 't7', state: 'open', assignee: 'other', title: 'beta only', team: 'beta' },
      ],
    }, 'both seeded boards are walked — a one-team walk cannot see the ambiguity rule at all');
  });
});

test('GET /api/tickets?team=&state=: the two filters, and the four-value state enum', async () => {
  await withNode({}, async (port) => {
    const ids = async (q) => JSON.parse((await req(port, `/api/tickets${q}`)).body)
      .tickets.map(t => `${t.team}/${t.id}`);
    assert.deepStrictEqual(await ids('?team=alpha'), ['alpha/t1', 'alpha/t2', 'alpha/t9']);
    assert.deepStrictEqual(await ids('?state=open'), ['alpha/t1', 'beta/t7']);
    assert.deepStrictEqual(await ids('?state=done'), ['alpha/t2', 'beta/t1']);
    assert.deepStrictEqual(await ids('?state=cancelled'), ['alpha/t9']);
    assert.deepStrictEqual(await ids('?state=all'), await ids(''), 'all is the default');
    assert.deepStrictEqual(await ids('?team=beta&state=open'), ['beta/t7'], 'the filters compose');
  });
});

test('GET /api/tickets?state=: a value outside the enum is a 400, not an empty list', async () => {
  await withNode({}, async (port) => {
    const r = await req(port, '/api/tickets?state=review');
    assert.strictEqual(r.status, 400, 'review is a loop step, not one of the four stored states');
    assert.deepStrictEqual(JSON.parse(r.body), {
      ok: false, error: 'bad state "review" — one of open, done, cancelled, all',
    });
    assert.strictEqual((await req(port, '/api/tickets?state=')).status, 200, 'an empty state reads as the default');
  });
});

test('GET /api/tickets/:id: an id on two boards is ambiguous, and names both candidates', async () => {
  await withNode({}, async (port) => {
    const r = await req(port, '/api/tickets/t1');
    assert.strictEqual(r.status, 400);
    assert.deepStrictEqual(JSON.parse(r.body), {
      ok: false, error: 'ambiguous ticket id', candidates: ['alpha', 'beta'],
    });
    const scoped = await req(port, '/api/tickets/t1?team=beta');
    assert.strictEqual(scoped.status, 200, '?team= disambiguates');
    assert.deepStrictEqual(JSON.parse(scoped.body).ticket, {
      id: 't1', state: 'done', assignee: 'other', title: 'beta done', team: 'beta',
    });
  });
});

test('GET /api/tickets/:id: a unique id resolves with no ?team=, 404 unknown, 400 bad id', async () => {
  await withNode({}, async (port) => {
    const uniq = await req(port, '/api/tickets/t7');
    assert.strictEqual(uniq.status, 200);
    assert.deepStrictEqual(JSON.parse(uniq.body).ticket, {
      id: 't7', state: 'open', assignee: 'other', title: 'beta only', team: 'beta',
    });
    const miss = await req(port, '/api/tickets/t404');
    assert.strictEqual(miss.status, 404);
    assert.deepStrictEqual(JSON.parse(miss.body), { ok: false, error: 'Ticket not found' });
    assert.strictEqual((await req(port, '/api/tickets/t7?team=alpha')).status, 404,
      'a real id on the wrong board is a miss, not a hit');
    const bad = await req(port, '/api/tickets/nope');
    assert.strictEqual(bad.status, 400);
    assert.deepStrictEqual(JSON.parse(bad.body), { ok: false, error: 'bad ticket id' });
  });
});

test('tickets: 501 and absent from /api/resources when listTickets is not injected', async () => {
  await withNode({ listTickets: null }, async (port) => {
    assert.strictEqual((await req(port, '/api/tickets')).status, 501);
    assert.strictEqual((await req(port, '/api/tickets/t1')).status, 501);
    const names = JSON.parse((await req(port, '/api/resources')).body).resources.map(r => r.name);
    assert.ok(!names.includes('tickets'), `tickets is still advertised: ${names.join(',')}`);
  });
});

test('GET /api/sandboxes: the id/label list, and the single get adds the async status', async () => {
  await withNode({}, async (port) => {
    const list = await req(port, '/api/sandboxes');
    assert.strictEqual(list.status, 200);
    assert.deepStrictEqual(JSON.parse(list.body), { ok: true, sandboxes: [{ id: 'boxy', label: 'Boxy' }] });
    const one = await req(port, '/api/sandboxes/boxy');
    assert.strictEqual(one.status, 200);
    assert.deepStrictEqual(JSON.parse(one.body), {
      ok: true,
      sandbox: { id: 'boxy', label: 'Boxy', state: 'running', ref: 'master', sha: 'deadbeef', ports: { web: 7080 } },
    });
  });
});

test('GET /api/sandboxes/:id: 404 unknown, 400 on an id BOX_ID_RE refuses', async () => {
  await withNode({}, async (port) => {
    const miss = await req(port, '/api/sandboxes/nosuch');
    assert.strictEqual(miss.status, 404);
    assert.deepStrictEqual(JSON.parse(miss.body), { ok: false, error: 'Sandbox not found' });
    const bad = await req(port, '/api/sandboxes/Bad.Id');
    assert.strictEqual(bad.status, 400, 'BOX_ID_RE admits no dots and no capitals');
    assert.deepStrictEqual(JSON.parse(bad.body), { ok: false, error: 'bad sandbox id' });
  });
});

test('sandboxes: 501 and absent from /api/resources on a node with no sandbox manager', async () => {
  await withNode({ listSandboxes: null }, async (port) => {
    assert.strictEqual((await req(port, '/api/sandboxes')).status, 501);
    assert.strictEqual((await req(port, '/api/sandboxes/boxy')).status, 501);
    const names = JSON.parse((await req(port, '/api/resources')).body).resources.map(r => r.name);
    assert.ok(!names.includes('sandboxes'), `sandboxes is still advertised: ${names.join(',')}`);
  });
});

test('headless: no sandbox manager means no sandbox callbacks are wired at all', async () => {
  const { deps } = makeDeps();
  const opts = captureOptions({ ...deps, getSandboxManager: () => null });
  assert.strictEqual(opts.listSandboxes, undefined, 'a headless node wires no sandbox list');
  assert.strictEqual(opts.getSandbox, undefined, 'a headless node wires no sandbox get');
  assert.strictEqual(typeof opts.listPeers, 'function', 'the other four are unaffected');
});

test('GET /api/agents: the library rows, and the single get returns name + content', async () => {
  await withNode({}, async (port) => {
    const list = await req(port, '/api/agents');
    assert.strictEqual(list.status, 200);
    assert.deepStrictEqual(JSON.parse(list.body), {
      ok: true,
      agents: [{ name: 'scout', description: 'a library agent', model: 'opus', tools: 'Read', disallowedTools: '' }],
    });
    const one = await req(port, '/api/agents/scout');
    assert.strictEqual(one.status, 200);
    assert.deepStrictEqual(JSON.parse(one.body), { ok: true, agent: { name: 'scout', content: AGENT_MD } });
  });
});

test('GET /api/agents/:name: 404 unknown, 400 bad name', async () => {
  await withNode({}, async (port) => {
    const miss = await req(port, '/api/agents/nosuch');
    assert.strictEqual(miss.status, 404);
    assert.deepStrictEqual(JSON.parse(miss.body), { ok: false, error: 'Agent not found' });
    const bad = await req(port, '/api/agents/bad%20name');
    assert.strictEqual(bad.status, 400);
    assert.deepStrictEqual(JSON.parse(bad.body), { ok: false, error: 'bad agent name' });
  });
});

test('agents: 501 and absent from /api/resources when listAgents is not injected', async () => {
  await withNode({ listAgents: null }, async (port) => {
    assert.strictEqual((await req(port, '/api/agents')).status, 501);
    assert.strictEqual((await req(port, '/api/agents/scout')).status, 501);
    const names = JSON.parse((await req(port, '/api/resources')).body).resources.map(r => r.name);
    assert.ok(!names.includes('agents'), `agents is still advertised: ${names.join(',')}`);
  });
});

test('GET /api/docs: the list is name/title/section and nothing else', async () => {
  await withNode({}, async (port) => {
    const r = await req(port, '/api/docs');
    assert.strictEqual(r.status, 200, r.body);
    const body = JSON.parse(r.body);
    assert.strictEqual(body.ok, true);
    assert.deepStrictEqual(body.docs, [
      { name: 'how-to', title: 'How to', section: 'Using Clodex' },
      { name: 'messaging', title: 'Messaging', section: 'Using Clodex' },
    ]);
    assert.deepStrictEqual(Object.keys(body.docs[0]), ['name', 'title', 'section'],
      'the row is an explicit projection — a spread would carry content through');
  });
});

test('GET /api/docs?q=: hits carry the five fields and nothing else, limit clamped to 1..50', async () => {
  const calls = [];
  const corpus = fakeCorpus({
    search: (q, limit) => { calls.push({ q, limit }); return [DOC_HIT, { ...DOC_HIT, extra: 'leak' }]; },
  });
  await withNode({ searchDocs: (q, limit) => corpus.search(q, limit) }, async (port) => {
    const r = await req(port, '/api/docs?q=park%20resend');
    assert.strictEqual(r.status, 200, r.body);
    const body = JSON.parse(r.body);
    assert.strictEqual(body.docs, undefined, 'a search answers hits, never the list');
    assert.deepStrictEqual(body.hits[0], {
      name: 'messaging', title: 'Messaging', heading: 'Park', slug: 'park', snippet: 'resend the parked dm',
    });
    assert.deepStrictEqual(Object.keys(body.hits[1]), ['name', 'title', 'heading', 'slug', 'snippet'],
      'a stray field on the corpus hit does not reach the wire');
    assert.deepStrictEqual(calls[0], { q: 'park resend', limit: 20 }, 'the default limit is 20');

    await req(port, '/api/docs?q=park&limit=0');
    assert.strictEqual(calls[1].limit, 1, '0 clamps up to 1');
    await req(port, '/api/docs?q=park&limit=9999');
    assert.strictEqual(calls[2].limit, 50, '9999 clamps down to 50');
    await req(port, '/api/docs?q=park&limit=abc');
    assert.strictEqual(calls[3].limit, 20, 'an unparseable limit falls back to the default');

    const blank = await req(port, '/api/docs?q=%20%20');
    assert.strictEqual(JSON.parse(blank.body).docs.length, 2, 'a whitespace-only q is not a search');
    assert.strictEqual(calls.length, 4, 'and it never reached the search callback');
  });
});

test('GET /api/docs/:name: the whole page, and ?section= the slice plus slug', async () => {
  await withNode({}, async (port) => {
    const whole = await req(port, '/api/docs/how-to');
    assert.strictEqual(whole.status, 200, whole.body);
    assert.deepStrictEqual(JSON.parse(whole.body), {
      ok: true,
      doc: {
        name: 'how-to', title: 'How to', section: 'Using Clodex',
        content: '# How to\n\n## Anchors\n\nthe anchors body\n',
      },
    });
    const slice = await req(port, '/api/docs/how-to?section=anchors');
    assert.strictEqual(slice.status, 200, slice.body);
    assert.deepStrictEqual(JSON.parse(slice.body), {
      ok: true,
      doc: {
        name: 'how-to', title: 'How to', section: 'Using Clodex', slug: 'anchors',
        content: '## Anchors\n\nthe anchors body\n',
      },
    });
  });
});

test('GET /api/docs/:name: 404 unknown doc, 404 unknown section, 400 bad name', async () => {
  await withNode({}, async (port) => {
    const noDoc = await req(port, '/api/docs/nope');
    assert.strictEqual(noDoc.status, 404);
    assert.deepStrictEqual(JSON.parse(noDoc.body), { ok: false, error: 'no such doc' });

    const noSlug = await req(port, '/api/docs/how-to?section=nope');
    assert.strictEqual(noSlug.status, 404);
    assert.deepStrictEqual(JSON.parse(noSlug.body), { ok: false, error: 'no such section' });

    const noDocWithSlug = await req(port, '/api/docs/nope?section=anchors');
    assert.strictEqual(noDocWithSlug.status, 404);
    assert.deepStrictEqual(JSON.parse(noDocWithSlug.body), { ok: false, error: 'no such doc' },
      'an unknown NAME says so even when a section was asked for');

    for (const bad of ['bad%20name', 'a%2Fb', encodeURIComponent('x'.repeat(65))]) {
      const r = await req(port, `/api/docs/${bad}`);
      assert.strictEqual(r.status, 400, `${bad} answered ${r.status}: ${r.body}`);
      assert.deepStrictEqual(JSON.parse(r.body), { ok: false, error: 'bad doc name' });
    }
  });
});

test('docs: 501 and absent from /api/resources when listDocs is not injected', async () => {
  await withNode({ listDocs: null }, async (port) => {
    for (const p of ['/api/docs', '/api/docs?q=park', '/api/docs/how-to', '/api/docs/how-to?section=anchors']) {
      const r = await req(port, p);
      assert.strictEqual(r.status, 501, `${p} answered ${r.status}: ${r.body}`);
      assert.deepStrictEqual(JSON.parse(r.body), { ok: false, error: 'docs not available' });
    }
    const names = JSON.parse((await req(port, '/api/resources')).body).resources.map(r2 => r2.name);
    assert.ok(!names.includes('docs'), `docs is still advertised: ${names.join(',')}`);
  });
  await withNode({}, async (port) => {
    const names = JSON.parse((await req(port, '/api/resources')).body).resources.map(r2 => r2.name);
    assert.ok(names.includes('docs'), 'a wired node DOES advertise docs — the absence above is the injection');
  });
});

test('docs: a callback that THROWS is a 500, and the node keeps serving', async () => {
  const boom = () => { throw new Error('ENOENT: no docs dir'); };
  await withNode({ listDocs: boom, getDoc: boom, getDocSection: boom, searchDocs: boom }, async (port) => {
    for (const p of ['/api/docs', '/api/docs?q=park', '/api/docs/how-to', '/api/docs/how-to?section=anchors']) {
      const r = await req(port, p);
      assert.strictEqual(r.status, 500, `${p} answered ${r.status}: ${r.body}`);
      assert.deepStrictEqual(JSON.parse(r.body), { ok: false, error: 'docs unavailable' },
        'the thrown message never reaches the wire');
    }
    const alive = await req(port, '/api/peer/hello');
    assert.strictEqual(alive.status, 200, 'the process survived every throw');
  });
});

test('wiring: the four docs callbacks exist when getHelpCorpus is a function, and are absent when it is not', () => {
  const { deps } = makeDeps();
  const wired = captureOptions(deps);
  for (const cb of ['listDocs', 'getDoc', 'getDocSection', 'searchDocs']) {
    assert.strictEqual(typeof wired[cb], 'function', `${cb} must be wired from getHelpCorpus`);
  }
  assert.deepStrictEqual(wired.listDocs(), [
    { name: 'how-to', title: 'How to', section: 'Using Clodex' },
    { name: 'messaging', title: 'Messaging', section: 'Using Clodex' },
  ], 'ENTER: the wired lister really reaches the corpus');
  assert.strictEqual(wired.getDoc('how-to').title, 'How to');
  assert.strictEqual(wired.getDocSection('how-to', 'anchors').slug, 'anchors');
  assert.deepStrictEqual(wired.searchDocs('park', 5), [DOC_HIT]);

  const { deps: bare } = makeDeps();
  delete bare.getHelpCorpus;
  const unwired = captureOptions(bare);
  for (const cb of ['listDocs', 'getDoc', 'getDocSection', 'searchDocs']) {
    assert.strictEqual(unwired[cb], undefined, `${cb} must be absent with no getHelpCorpus`);
  }
  assert.strictEqual(typeof unwired.listAgents, 'function', 'the other callbacks are unaffected');
});

function gitAvailable() {
  try { execFileSync('git', ['--version'], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' }); return true; } catch { return false; }
}

function makeRepoWithWorktree() {
  const dir = mkTmpRoot('remote-wt-');
  const run = (...a) => execFileSync('git', ['-C', dir, ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
  run('init', '-q', '-b', 'master');
  run('config', 'user.email', 't@example.com');
  run('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hi\n');
  run('add', '-A');
  run('commit', '-qm', 'init');
  const linked = `${dir}-linked`;
  run('worktree', 'add', '-q', '-b', 'side', linked);
  return { dir, linked };
}

const realWorktrees = { listWorktrees: (repo) => require('../git-worktree').listWorktrees(repo) };

test('GET /api/worktrees?repo=: 200 with every field listWorktrees builds, for a real repo with a linked tree', { skip: !gitAvailable() }, async () => {
  const { dir, linked } = makeRepoWithWorktree();
  await withNode({ listWorktrees: realWorktrees.listWorktrees }, async (port) => {
    const r = await req(port, `/api/worktrees?repo=${encodeURIComponent(dir)}`);
    assert.strictEqual(r.status, 200, r.body);
    const body = JSON.parse(r.body);
    for (const w of body.worktrees) {
      assert.match(w.head, /^[0-9a-f]{8}$/, `head is not 8 hex chars: ${w.head}`);
      w.head = 'HEAD8CHR';
    }
    assert.deepStrictEqual(body, {
      ok: true,
      repo: fs.realpathSync(dir),
      worktrees: [
        { path: fs.realpathSync(dir), branch: 'master', head: 'HEAD8CHR', isMain: true, detached: false, locked: false, prunable: false },
        { path: fs.realpathSync(linked), branch: 'side', head: 'HEAD8CHR', isMain: false, detached: false, locked: false, prunable: false },
      ],
    });
  });
});

test('GET /api/worktrees: `repo` is git\'s TOPLEVEL, not the path that was asked for', { skip: !gitAvailable() }, async () => {
  const { dir } = makeRepoWithWorktree();
  const sub = path.join(dir, 'deep', 'er');
  fs.mkdirSync(sub, { recursive: true });
  const top = fs.realpathSync(dir);
  await withNode({ listWorktrees: realWorktrees.listWorktrees }, async (port) => {
    const r = await req(port, `/api/worktrees?repo=${encodeURIComponent(sub)}`);
    assert.strictEqual(r.status, 200, r.body);
    const body = JSON.parse(r.body);
    assert.strictEqual(body.repo, top, 'the subdirectory that was requested came back instead of the toplevel');
    assert.ok(body.worktrees.some((w) => w.path === top), 'the toplevel is the anchor every worktree path shares');
  });
});

test('GET /api/worktrees: 400 when repo is missing, empty or relative — the callback is never reached', async () => {
  let calls = 0;
  await withNode({ listWorktrees: (repo) => { calls += 1; return { ok: true, repo, worktrees: [] }; } }, async (port) => {
    for (const q of ['', '?repo=', '?repo=relative%2Fpath', '?repo=.']) {
      const r = await req(port, `/api/worktrees${q}`);
      assert.strictEqual(r.status, 400, `${q} answered ${r.status}: ${r.body}`);
      assert.deepStrictEqual(JSON.parse(r.body), { ok: false, error: 'repo must be an absolute path' });
    }
    const good = await req(port, `/api/worktrees?repo=${encodeURIComponent(path.join(os.tmpdir(), 'x'))}`);
    assert.strictEqual(good.status, 200, 'an absolute repo still reaches the callback');
  });
  assert.strictEqual(calls, 1, 'only the absolute path reached the callback');
});

test('GET /api/worktrees: 404 with the callback error for an absolute dir in no git repo', { skip: !gitAvailable() }, async () => {
  const notRepo = mkTmpRoot('remote-wt-nr-');
  await withNode({ listWorktrees: realWorktrees.listWorktrees }, async (port) => {
    const r = await req(port, `/api/worktrees?repo=${encodeURIComponent(notRepo)}`);
    assert.strictEqual(r.status, 404, r.body);
    assert.deepStrictEqual(JSON.parse(r.body), { ok: false, error: 'Not inside a git repository' });
  });
});

test('worktrees: 501 and absent from /api/resources when listWorktrees is not injected', async () => {
  await withNode({ listWorktrees: null }, async (port) => {
    const r = await req(port, `/api/worktrees?repo=${encodeURIComponent(os.tmpdir())}`);
    assert.strictEqual(r.status, 501);
    assert.deepStrictEqual(JSON.parse(r.body), { ok: false, error: 'worktrees not available' });
    const names = JSON.parse((await req(port, '/api/resources')).body).resources.map(r2 => r2.name);
    assert.ok(!names.includes('worktrees'), `worktrees is still advertised: ${names.join(',')}`);
  });
  await withNode({}, async (port) => {
    const names = JSON.parse((await req(port, '/api/resources')).body).resources.map(r2 => r2.name);
    assert.ok(names.includes('worktrees'), 'a wired node DOES advertise worktrees — the absence above is the injection, not the constant');
  });
});

test('wiring: engine-shaped deps produce a listWorktrees callback — gitWorktree is mandatory, not a capability gate', () => {
  const { deps } = makeDeps();
  const opts = captureOptions(deps);
  assert.strictEqual(typeof opts.listWorktrees, 'function', 'the wiring hands the server a worktree lister');
  assert.strictEqual(typeof opts.listPeers, 'function', 'the other callbacks are unaffected');
});

const SECRET_KEYS = ['token', 'auth', 'secret', 'password'];

function findSecretKey(value, trail = '$') {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = findSecretKey(value[i], `${trail}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  for (const [k, v] of Object.entries(value)) {
    if (SECRET_KEYS.includes(k.toLowerCase())) return `${trail}.${k}`;
    const hit = findSecretKey(v, `${trail}.${k}`);
    if (hit) return hit;
  }
  return null;
}

test('no read-only resource response carries a token/auth/secret/password key at any depth', async () => {
  const paths = [
    '/api/resources',
    '/api/peers', '/api/peers/boxy',
    '/api/teams', '/api/teams/alpha',
    '/api/tickets', '/api/tickets?team=alpha', '/api/tickets/t7',
    '/api/sandboxes', '/api/sandboxes/boxy',
    '/api/agents', '/api/agents/scout',
    '/api/docs', '/api/docs?q=park', '/api/docs/how-to', '/api/docs/how-to?section=anchors',
    `/api/worktrees?repo=${encodeURIComponent(FAKE_REPO)}`,
    '/api/sessions', '/api/sessions/alice', '/api/workspaces',
    '/api/node/logs',
  ];
  await withNode({}, async (port) => {
    for (const p of paths) {
      const r = await req(port, p);
      assert.strictEqual(r.status, 200, `${p} answered ${r.status}, so the walk read no body`);
      const hit = findSecretKey(JSON.parse(r.body));
      assert.strictEqual(hit, null, `GET ${p} leaks a secret-shaped key at ${hit}`);
    }
  });
  assert.strictEqual(findSecretKey({ a: [{ b: { token: 'x' } }] }), '$.a[0].b.token',
    'the walker finds a key nested under an array — otherwise every assertion above passes vacuously');
});

test('route order: /api/peer/hello and /api/peer/roster still match ahead of the /api/peers branches', async () => {
  await withNode({}, async (port) => {
    const hello = await req(port, '/api/peer/hello');
    assert.strictEqual(hello.status, 200);
    assert.strictEqual(JSON.parse(hello.body).app, 'clodex', '/api/peer/hello is the hello, not a peer row');
    const roster = await req(port, '/api/peer/roster', {
      method: 'POST', body: JSON.stringify({ rv: 1, via: 'hub', roster: [] }),
      headers: { 'content-type': 'application/json' },
    });
    assert.notStrictEqual(roster.status, 404, '/api/peer/roster still reaches the relay handler');
  });
  assert.ok(
    REMOTE_SRC.indexOf("p === '/api/peer/hello'") < REMOTE_SRC.indexOf("p === '/api/peers'"),
    'the hello branch must be spelled before the peers branch',
  );
  assert.ok(
    REMOTE_SRC.indexOf("p === '/api/peer/roster'") < REMOTE_SRC.indexOf("p === '/api/peers'"),
    'the roster branch must be spelled before the peers branch',
  );
});

test('hello: caps carries voice only when the node was constructed capable', async () => {
  await withNode({ voiceCapable: true }, async (port) => {
    const caps = JSON.parse((await req(port, '/api/peer/hello')).body).caps;
    assert.ok(caps.includes('voice'), 'a capable node offers the voice cap');
  });
  await withNode({ voiceCapable: false }, async (port) => {
    const caps = JSON.parse((await req(port, '/api/peer/hello')).body).caps;
    assert.ok(!caps.includes('voice'), 'a node that cannot record must not offer it');
    assert.ok(caps.includes('resources'), 'and the rest of the caps list is unaffected');
  });
});

test('remote-wiring passes voiceCapable as a boolean read off the machine', () => {
  const { deps } = makeDeps();
  const opts = captureOptions(deps);
  assert.strictEqual(typeof opts.voiceCapable, 'boolean',
    'remote-wiring must pass a boolean, not the capability object, which is truthy whatever it says');
});

test('sendInput refuses a stream seat instead of writing bytes the manager would drop', () => {
  const { deps } = makeDeps();
  const writes = [];
  deps.manager.sessions.set('streamy', { name: 'streamy', type: 'claude', io: 'stream', workspaceId: 'ws-alpha' });
  deps.manager.write = (name, data) => { writes.push([name, data]); };
  const opts = captureOptions(deps);
  assert.deepStrictEqual(opts.sendInput('streamy', 'hi'), { ok: false, error: 'stream seat takes no raw input' });
  assert.deepStrictEqual(writes, []);
  assert.deepStrictEqual(opts.sendInput('alice', 'hi'), { ok: true });
  assert.deepStrictEqual(writes, [['alice', 'hi']]);
});

test('remote-wiring send threads dm images onto _deliverMessage, and a text-only send keeps its old call shape', async () => {
  const { deps } = makeDeps();
  const delivered = [];
  deps.manager.sessions.set('carol', { name: 'carol', type: 'claude', agentType: 'claude', workspaceId: 'ws-alpha' });
  deps.manager._deliverMessage = (...a) => { delivered.push(a); };
  const opts = captureOptions(deps);
  const png = { mediaType: 'image/png', data: 'UE5H' };
  assert.deepStrictEqual(await opts.send('carol', 'look', [png]), { ok: true });
  assert.deepStrictEqual(await opts.send('carol', 'plain', []), { ok: true });
  assert.deepStrictEqual(await opts.send('carol', 'look', [png], 'ios'), { ok: true });
  assert.deepStrictEqual(await opts.send('carol', 'plain', [], 'ios'), { ok: true });
  assert.deepStrictEqual(delivered, [
    ['carol', 'user', 'look', 'dm', '', null, null, [png]],
    ['carol', 'user', 'plain', 'dm'],
    ['carol', 'user', 'look', 'dm', '(via ios)', null, null, [png]],
    ['carol', 'user', 'plain', 'dm', '(via ios)'],
  ]);
  deps.manager._deliverMessage = () => { throw new Error('ENOSPC: no space left on device'); };
  assert.deepStrictEqual(await opts.send('carol', 'look', [png]), { ok: false, code: 500, error: 'delivery failed: ENOSPC: no space left on device' });
});

test('remote-wiring send drops a dm client tag that names a live seat or a system sender, and logs it', async () => {
  const { deps } = makeDeps();
  const delivered = [];
  const logged = [];
  deps.manager.sessions.set('carol', { name: 'carol', type: 'claude', agentType: 'claude', workspaceId: 'ws-alpha' });
  deps.manager._deliverMessage = (...a) => { delivered.push(a); };
  deps.log.info = (...a) => { logged.push(a); };
  const opts = captureOptions(deps);
  for (const client of ['ios', 'team', 'carol', 'x-loop']) assert.deepStrictEqual(await opts.send('carol', 'plain', [], client), { ok: true });
  assert.deepStrictEqual(delivered, [
    ['carol', 'user', 'plain', 'dm', '(via ios)'],
    ['carol', 'user', 'plain', 'dm'],
    ['carol', 'user', 'plain', 'dm'],
    ['carol', 'user', 'plain', 'dm'],
  ]);
  assert.deepStrictEqual(logged.filter((l) => /client tag/.test(l[1])), [
    ['remote', 'client tag refused: team'],
    ['remote', 'client tag refused: carol'],
    ['remote', 'client tag refused: x-loop'],
  ]);
});

test('remote-wiring send refuses a dm client tag that names a live seat in another case', async () => {
  const { deps } = makeDeps();
  const delivered = [];
  const logged = [];
  deps.manager.sessions.set('carol', { name: 'carol', type: 'claude', agentType: 'claude', workspaceId: 'ws-alpha' });
  deps.manager.sessions.set('Codex', { name: 'Codex', type: 'codex', agentType: 'codex', workspaceId: 'ws-alpha' });
  deps.manager._deliverMessage = (...a) => { delivered.push(a); };
  deps.log.info = (...a) => { logged.push(a); };
  const opts = captureOptions(deps);
  assert.deepStrictEqual(await opts.send('carol', 'plain', [], 'codex'), { ok: true });
  assert.deepStrictEqual(delivered, [['carol', 'user', 'plain', 'dm']]);
  assert.deepStrictEqual(logged.filter((l) => /client tag/.test(l[1])), [['remote', 'client tag refused: codex']]);
});

test('POST /api/sessions/:name/dm: a delivery that throws on the box answers 500, and only an unknown seat is 404', async () => {
  const { deps } = makeDeps();
  deps.manager.sessions.set('carol', { name: 'carol', type: 'claude', agentType: 'claude', workspaceId: 'ws-alpha' });
  deps.manager._deliverMessage = () => { throw new Error('ENOSPC: no space left on device'); };
  const fixture = subresourceFixture();
  fixture.opts.send = captureOptions(deps).send;
  const post = (port, p, body) => req(port, p, { method: 'POST', body, headers: { 'content-type': 'application/json' } });
  await withNode(fixture.opts, async (port) => {
    const failed = await post(port, '/api/sessions/carol/dm', JSON.stringify({ text: 'hi' }));
    assert.strictEqual(failed.status, 500);
    const out = JSON.parse(failed.body);
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.code, 500);
    assert.match(out.error, /delivery failed/);
    const miss = await post(port, '/api/sessions/ghost/dm', JSON.stringify({ text: 'hi' }));
    assert.strictEqual(miss.status, 404);
    assert.deepStrictEqual(JSON.parse(miss.body), { ok: false, error: 'Session not found' });
  });
});

test('t1891: sessionRow carries submitNudges once the seat has counts, and omits it before', () => {
  const { deps } = makeDeps();
  deps.manager.sessions = new Map([
    ['s1', { name: 's1', type: 'claude', cwd: '/w/s1', workspaceId: 'ws-alpha', _submitNudges: { fired: 3, exhausted: 1 } }],
    ['s2', { name: 's2', type: 'claude', cwd: '/w/s2', workspaceId: 'ws-alpha' }],
  ]);
  const opts = captureOptions(deps);
  assert.deepStrictEqual(opts.getSession('s1').submitNudges, { fired: 3, exhausted: 1 });
  assert.strictEqual('submitNudges' in opts.getSession('s2'), false);
});

const DESCRIBE_ARGS = {
  ok: true, type: 'codex', extraArgs: ['--model', 'gpt-5'], io: 'stream', effort: 'high',
  intents: ['dm', 'exec'], plugins: null, disabledTools: ['WebFetch'], effectiveTools: {},
  appendPromptFiles: ['house-style'], systemPromptFile: null, agentCatalog: [],
  execCommands: ['zeta-run', 'alpha-check'], env: { SECRET: 'v' }, mcpServers: ['notes', 'fs'],
};

const DESCRIBE_U = (t, ts) => JSON.stringify({ type: 'user', timestamp: ts, message: { content: t } });
const DESCRIBE_A = (t, ts) => JSON.stringify({ type: 'assistant', timestamp: ts, message: { content: [{ type: 'text', text: t }], stop_reason: 'end_turn' } });

function describeDeps({ persisted = {}, args = {}, counter = null } = {}) {
  const made = makeDeps();
  const { deps } = made;
  const reg = deps.REGISTRY_DIR;
  deps.manager.sessions.set('stream1', { name: 'stream1', type: 'codex', agentType: 'codex', cwd: path.join(reg, 'w'), workspaceId: 'ws-alpha', io: 'stream' });
  const jsonl = path.join(reg, 'stream1.jsonl');
  fs.mkdirSync(path.dirname(pathFor(reg, 'stream1', 'transcript')), { recursive: true });
  fs.writeFileSync(jsonl, [DESCRIBE_U('q1', '2026-10-01T00:00:00.000Z'), DESCRIBE_A('a1', '2026-10-01T00:00:01.000Z'),
    DESCRIBE_U('q2', '2026-10-01T00:00:02.000Z'), DESCRIBE_A('a2', '2026-10-01T00:00:03.000Z')].join('\n') + '\n');
  fs.symlinkSync(jsonl, pathFor(reg, 'stream1', 'transcript'));
  deps.countTurns = counter || ((p, opts) => countTurns(p, { cache: new Map(), ...opts }));
  deps.readSessionArgs = (name) => (args[name] || { ok: false });
  deps.getPersistence = () => ({ get: (n) => persisted[n], list: () => Object.values(persisted), setStripLevel: () => {} });
  return { ...made, jsonl };
}

async function withDescribeNode(opts, fn) {
  const { deps, jsonl } = describeDeps(opts);
  const s = new RemoteServer(captureOptions(deps));
  await s.start();
  try { return await fn(s.port, { deps, jsonl }); } finally { s.stop(); }
}

test('GET /api/sessions/:name/describe: a live stream seat answers session, capabilities with exec grant NAMES only, and activity', async () => {
  await withDescribeNode({ args: { stream1: DESCRIBE_ARGS } }, async (port, { jsonl }) => {
    const r = await req(port, '/api/sessions/stream1/describe');
    assert.strictEqual(r.status, 200, r.body);
    const body = JSON.parse(r.body);
    assert.deepStrictEqual(Object.keys(body).sort(), ['activity', 'capabilities', 'ok', 'session']);
    assert.deepStrictEqual(body.session, JSON.parse((await req(port, '/api/sessions/stream1')).body).session,
      'the session block is exactly what GET /api/sessions/:name serves');
    assert.deepStrictEqual(body.capabilities.execGrants, ['alpha-check', 'zeta-run']);
    assert.ok(!('mcpServers' in body.capabilities), 'the MCP selection is local-only and stays off the wire');
    assert.ok(!('execCommands' in body.capabilities), 'exec payload key crossed the wire');
    assert.ok(!('env' in body.capabilities), 'session env crossed the wire');
    assert.ok(!JSON.stringify(body).includes('SECRET'), 'an env key reached the body');
    assert.deepStrictEqual(body.capabilities.extraArgs, ['--model', 'gpt-5']);
    assert.deepStrictEqual(body.activity, {
      turns: 2, lastTurnTs: '2026-10-01T00:00:03.000Z', pendingMail: 0, lastClear: null, transcriptPath: fs.realpathSync(jsonl),
    });
  });
});

test('GET .../describe: a live transcript past the string limit counts every turn, the first one 600 MB back, and says the count is partial', async () => {
  await withDescribeNode({ args: { stream1: DESCRIBE_ARGS } }, async (port, { jsonl }) => {
    fs.writeFileSync(jsonl, DESCRIBE_U('q0', '2026-09-01T00:00:00.000Z') + '\n' + DESCRIBE_A('a0', '2026-09-01T00:00:01.000Z') + '\n');
    fs.truncateSync(jsonl, 600000000);
    fs.appendFileSync(jsonl, '\n' + DESCRIBE_U('q1', '2026-10-01T00:00:00.000Z') + '\n' + DESCRIBE_A('a1', '2026-10-01T00:00:09.000Z') + '\n');
    try {
      const body = JSON.parse((await req(port, '/api/sessions/stream1/describe')).body);
      assert.deepStrictEqual(body.activity, {
        turns: 2, lastTurnTs: '2026-10-01T00:00:09.000Z', turnsPartial: true, turnsSkipped: 1,
        pendingMail: 0, lastClear: null, transcriptPath: fs.realpathSync(jsonl),
      });
    } finally { fs.truncateSync(jsonl, 0); }
  });
});

test('GET .../describe: a live transcript that cannot be read answers zero turns and names the reason', async () => {
  await withDescribeNode({ args: { stream1: DESCRIBE_ARGS }, counter: () => ({ ok: false, reason: 'replaced' }) }, async (port, { jsonl }) => {
    const body = JSON.parse((await req(port, '/api/sessions/stream1/describe')).body);
    assert.deepStrictEqual(body.activity, {
      turns: 0, lastTurnTs: null, turnsError: 'replaced', pendingMail: 0, lastClear: null, transcriptPath: fs.realpathSync(jsonl),
    });
  });
});

test('GET .../describe: a live seat whose transcript is gone answers zero turns with turnsError missing', async () => {
  await withDescribeNode({ args: { stream1: DESCRIBE_ARGS } }, async (port, { jsonl }) => {
    fs.unlinkSync(jsonl);
    const body = JSON.parse((await req(port, '/api/sessions/stream1/describe')).body);
    assert.deepStrictEqual(body.activity, {
      turns: 0, lastTurnTs: null, turnsError: 'missing', pendingMail: 0, lastClear: null, transcriptPath: null,
    });
  });
});

test('GET .../describe: /args keeps its shape — no execGrants on the args projection', async () => {
  await withDescribeNode({ args: { stream1: DESCRIBE_ARGS } }, async (port) => {
    const a = JSON.parse((await req(port, '/api/sessions/stream1/args')).body);
    assert.strictEqual(a.ok, true);
    assert.ok(!('execGrants' in a) && !('execCommands' in a) && !('mcpServers' in a) && !('env' in a), JSON.stringify(Object.keys(a)));
  });
});

test('GET .../describe: an unknown name is 404 Session not found', async () => {
  await withDescribeNode({}, async (port) => {
    const r = await req(port, '/api/sessions/nobody/describe');
    assert.strictEqual(r.status, 404);
    assert.deepStrictEqual(JSON.parse(r.body), { ok: false, error: 'Session not found' });
  });
});

const SLEEPY_OLD = '00000000-2222-3333-4444-555555555555';
const SLEEPY_NOW = '11111111-2222-3333-4444-555555555555';

function sleeperEntry(bodies) {
  const config = mkTmpRoot('remote-sleeper-');
  const dir = path.join(config, 'projects', claudeProjectSlug('/w/sleepy'));
  fs.mkdirSync(dir, { recursive: true });
  const files = {};
  for (const [id, body] of Object.entries(bodies)) {
    files[id] = path.join(dir, `${id}.jsonl`);
    if (body === null) fs.mkdirSync(files[id]);
    else fs.writeFileSync(files[id], body);
  }
  const entry = {
    name: 'sleepy', type: 'claude', class: 'assistant', archivedAt: 1, cwd: '/w/sleepy', workspaceId: 'ws-alpha',
    sessionId: SLEEPY_NOW, retiredSessionIds: [SLEEPY_OLD], lastClear: { at: 1790000000000, reason: 'idle' },
    env: { CLAUDE_CONFIG_DIR: config },
  };
  return { entry, files };
}

test('GET .../describe: a sleeper with persisted args has capabilities, its lastClear, and its activity from the sleeper transcript', async () => {
  const { entry: sleepy } = sleeperEntry({ [SLEEPY_NOW]: DESCRIBE_U('q', '2026-09-01T00:00:00.000Z') + '\n' + DESCRIBE_A('a', '2026-09-01T00:00:05.000Z') + '\n' });
  await withDescribeNode({ persisted: { sleepy }, args: { sleepy: DESCRIBE_ARGS } }, async (port) => {
    const r = await req(port, '/api/sessions/sleepy/describe');
    assert.strictEqual(r.status, 200, r.body);
    const body = JSON.parse(r.body);
    assert.strictEqual(body.session.activity, 'asleep');
    assert.deepStrictEqual(body.capabilities.execGrants, ['alpha-check', 'zeta-run']);
    assert.deepStrictEqual(body.capabilities.extraArgs, ['--model', 'gpt-5']);
    assert.deepStrictEqual(body.activity, { turns: 1, lastTurnTs: '2026-09-01T00:00:05.000Z', pendingMail: 0, lastClear: { at: 1790000000000, reason: 'idle' }, transcriptPath: null });
  });
});

test('GET .../describe: a sleeper whose transcripts pass the string limit counts the turns of both files and says the count is partial', async () => {
  const { entry: sleepy, files } = sleeperEntry({
    [SLEEPY_OLD]: DESCRIBE_U('q0', '2026-08-01T00:00:00.000Z') + '\n' + DESCRIBE_A('a0', '2026-08-01T00:00:01.000Z') + '\n',
    [SLEEPY_NOW]: DESCRIBE_U('q1', '2026-09-01T00:00:00.000Z') + '\n' + DESCRIBE_A('a1', '2026-09-01T00:00:01.000Z') + '\n',
  });
  fs.truncateSync(files[SLEEPY_NOW], 600000000);
  fs.appendFileSync(files[SLEEPY_NOW], '\n' + DESCRIBE_U('q2', '2026-10-01T00:00:00.000Z') + '\n' + DESCRIBE_A('a2', '2026-10-01T00:00:09.000Z') + '\n');
  try {
    await withDescribeNode({ persisted: { sleepy }, args: { sleepy: DESCRIBE_ARGS } }, async (port) => {
      const body = JSON.parse((await req(port, '/api/sessions/sleepy/describe')).body);
      assert.deepStrictEqual(body.activity, {
        turns: 3, lastTurnTs: '2026-10-01T00:00:09.000Z', turnsPartial: true, turnsSkipped: 1,
        pendingMail: 0, lastClear: { at: 1790000000000, reason: 'idle' }, transcriptPath: null,
      });
    });
  } finally { fs.truncateSync(files[SLEEPY_NOW], 0); }
});

test('GET .../describe: a sleeper none of whose transcripts exist answers turnsError missing, not a silent zero', async () => {
  const { entry: sleepy } = sleeperEntry({});
  await withDescribeNode({ persisted: { sleepy }, args: { sleepy: DESCRIBE_ARGS } }, async (port) => {
    const body = JSON.parse((await req(port, '/api/sessions/sleepy/describe')).body);
    assert.deepStrictEqual(body.activity, {
      turns: 0, lastTurnTs: null, turnsError: 'missing',
      pendingMail: 0, lastClear: { at: 1790000000000, reason: 'idle' }, transcriptPath: null,
    });
  });
});

test('GET .../describe: a sleeper with one unreadable transcript answers its reason, not a count of the other file', async () => {
  const { entry: sleepy } = sleeperEntry({
    [SLEEPY_OLD]: null,
    [SLEEPY_NOW]: DESCRIBE_U('q1', '2026-09-01T00:00:00.000Z') + '\n' + DESCRIBE_A('a1', '2026-09-01T00:00:01.000Z') + '\n',
  });
  await withDescribeNode({ persisted: { sleepy }, args: { sleepy: DESCRIBE_ARGS } }, async (port) => {
    const body = JSON.parse((await req(port, '/api/sessions/sleepy/describe')).body);
    assert.deepStrictEqual(body.activity, {
      turns: 0, lastTurnTs: null, turnsError: 'unreadable',
      pendingMail: 0, lastClear: { at: 1790000000000, reason: 'idle' }, transcriptPath: null,
    });
  });
});

test('GET .../describe: a seat whose args are not persisted has null capabilities', async () => {
  await withDescribeNode({}, async (port) => {
    const r = await req(port, '/api/sessions/stream1/describe');
    assert.strictEqual(r.status, 200, r.body);
    const body = JSON.parse(r.body);
    assert.strictEqual(body.session.name, 'stream1');
    assert.strictEqual(body.capabilities, null);
    assert.strictEqual(body.activity.turns, 2);
  });
});

test('GET .../describe: pendingMail counts parked deliveries and ignores claim entries', async () => {
  await withDescribeNode({ args: { stream1: DESCRIBE_ARGS } }, async (port, { deps }) => {
    const dir = path.join(deps.REGISTRY_DIR, 'pending', 'stream1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '1700000000000.1.json'), '{}');
    fs.writeFileSync(path.join(dir, '1700000000001.2.json'), '{}');
    fs.writeFileSync(path.join(dir, '.resend.1700000000002.3.json'), '{}');
    fs.writeFileSync(path.join(dir, 'x.draining.abc.123'), '{}');
    fs.mkdirSync(path.join(dir, '.claims'));
    const body = JSON.parse((await req(port, '/api/sessions/stream1/describe')).body);
    assert.strictEqual(body.activity.pendingMail, 2);
  });
});

test('GET .../describe: pendingMail counts mail held for a context transition with the ordinarily parked', async () => {
  await withDescribeNode({ args: { stream1: DESCRIBE_ARGS } }, async (port, { deps }) => {
    const root = path.join(deps.REGISTRY_DIR, 'pending');
    const pend = require('../pending-store');
    fs.mkdirSync(path.join(root, 'stream1'), { recursive: true });
    fs.mkdirSync(pend.heldDir(root, 'stream1'), { recursive: true });
    fs.writeFileSync(path.join(pend.heldDir(root, 'stream1'), '1700000000000.1.json'), '{}');
    fs.writeFileSync(path.join(pend.heldDir(root, 'stream1'), '1700000000001.2.json'), '{}');
    fs.writeFileSync(path.join(root, 'stream1', '1700000000002.3.json'), '{}');
    const body = JSON.parse((await req(port, '/api/sessions/stream1/describe')).body);
    assert.strictEqual(body.activity.pendingMail, 3);
    assert.strictEqual(pend.parkBacklog(root, 'stream1').count, 3, 'the sender\'s bounce reads the same three');
  });
});

async function withProfileNode(fn) {
  const { createMemoryStore } = require('../memory-store');
  const made = makeDeps();
  const { deps } = made;
  const store = createMemoryStore(mkTmpRoot('clodex-profile-api-'));
  const persisted = {
    asst: { name: 'asst', type: 'claude', class: 'assistant', cwd: '/w/asst', workspaceId: 'ws-alpha' },
    plain: { name: 'plain', type: 'claude', cwd: '/w/plain', workspaceId: 'ws-alpha' },
  };
  deps.manager.sessions.set('asst', { name: 'asst', type: 'claude', agentType: 'claude', cwd: '/w/asst', workspaceId: 'ws-alpha', io: 'stream' });
  deps.getPersistence = () => ({ get: (n) => persisted[n], list: () => Object.values(persisted), setStripLevel: () => {} });
  deps.getMemoryStore = () => store;
  const s = new RemoteServer(captureOptions(deps));
  await s.start();
  try { return await fn(s.port, store); } finally { s.stop(); }
}

const JSON_HDR = { 'content-type': 'application/json' };
const PROFILE_URL = '/api/sessions/asst/memory/profile';

test('memory/profile: GET with none is profile null (JSON) and 204 (YAML)', async () => {
  await withProfileNode(async (port) => {
    const r = await req(port, PROFILE_URL);
    assert.strictEqual(r.status, 200, r.body);
    assert.deepStrictEqual(JSON.parse(r.body), { ok: true, name: 'asst', profile: null, yaml: null, bytes: 0, updatedAt: null });
    const y = await req(port, PROFILE_URL, { headers: { accept: 'text/yaml' } });
    assert.strictEqual(y.status, 204);
    assert.strictEqual(y.body, '');
  });
});

test('memory/profile: PUT JSON then GET Accept text/yaml returns the canonical text', async () => {
  await withProfileNode(async (port) => {
    const put = await req(port, PROFILE_URL, { method: 'PUT', headers: JSON_HDR, body: JSON.stringify({ notes: { tip: 'carrots' }, game: { name: 'Bob', level: 4, horses: { Star: 'bay' } } }) });
    assert.strictEqual(put.status, 200, put.body);
    const body = JSON.parse(put.body);
    const yaml = 'game:\n  name: Bob\n  level: 4\n  horses:\n    Star: bay\nnotes:\n  tip: carrots\n';
    assert.deepStrictEqual({ ...body, updatedAt: typeof body.updatedAt }, {
      ok: true, name: 'asst', profile: { game: { name: 'Bob', level: 4, horses: { Star: 'bay' } }, notes: { tip: 'carrots' } },
      yaml, bytes: Buffer.byteLength(yaml), updatedAt: 'string',
    });
    const y = await req(port, PROFILE_URL, { headers: { accept: 'text/yaml' } });
    assert.strictEqual(y.status, 200);
    assert.strictEqual(y.body, yaml);
    assert.deepStrictEqual(JSON.parse((await req(port, PROFILE_URL)).body), body, 'GET serves the PUT reply shape');
  });
});

test('memory/profile: a text/yaml body is parsed by the strict parser and merged; a bad one is a 400', async () => {
  await withProfileNode(async (port) => {
    await req(port, PROFILE_URL, { method: 'PUT', headers: JSON_HDR, body: JSON.stringify({ game: { name: 'Bob', level: 1 } }) });
    const put = await req(port, PROFILE_URL, { method: 'PUT', headers: { 'content-type': 'text/yaml' }, body: 'game:\n  level: 2\nnotes:\n  tags:\n    - a\n' });
    assert.strictEqual(put.status, 200, put.body);
    assert.deepStrictEqual(JSON.parse(put.body).profile, { game: { name: 'Bob', level: 2 }, notes: { tags: ['a'] } });
    const bad = await req(port, PROFILE_URL, { method: 'PUT', headers: { 'content-type': 'text/yaml' }, body: 'game:\n  a: &x 1\n' });
    assert.strictEqual(bad.status, 400);
    assert.match(JSON.parse(bad.body).error, /^bad profile YAML: line 2: anchors and aliases are not allowed$/);
  });
});

test('memory/profile: merge=0 replaces the body; a bad merge value, an over-cap write and a bad key are 400s', async () => {
  await withProfileNode(async (port) => {
    await req(port, PROFILE_URL, { method: 'PUT', headers: JSON_HDR, body: JSON.stringify({ game: { name: 'Bob' }, notes: { tip: 'x' } }) });
    const r = await req(port, `${PROFILE_URL}?merge=0`, { method: 'PUT', headers: JSON_HDR, body: JSON.stringify({ game: { level: 9 } }) });
    assert.strictEqual(r.status, 200, r.body);
    assert.deepStrictEqual(JSON.parse(r.body).profile, { game: { level: 9 }, notes: {} });
    assert.strictEqual((await req(port, `${PROFILE_URL}?merge=yes`, { method: 'PUT', headers: JSON_HDR, body: '{}' })).status, 400);
    const big = await req(port, PROFILE_URL, { method: 'PUT', headers: JSON_HDR, body: JSON.stringify({ game: { k: 'a'.repeat(5000) } }) });
    assert.strictEqual(big.status, 400);
    assert.match(JSON.parse(big.body).error, /^profile exceeds 4096 bytes \(\d+\)$/);
    const key = await req(port, PROFILE_URL, { method: 'PATCH', headers: JSON_HDR, body: JSON.stringify({ game: { Bad: 1 } }) });
    assert.strictEqual(key.status, 400);
  });
});

test('memory/profile: unknown seat 404, non-assistant 400, on every verb', async () => {
  await withProfileNode(async (port) => {
    for (const [method, body] of [['GET'], ['PUT', '{}'], ['DELETE']]) {
      const headers = body ? JSON_HDR : {};
      const miss = await req(port, '/api/sessions/nobody/memory/profile', { method, headers, body });
      assert.strictEqual(miss.status, 404, `${method} ${miss.body}`);
      assert.deepStrictEqual(JSON.parse(miss.body), { ok: false, code: 404, error: 'Session not found' });
      const plain = await req(port, '/api/sessions/plain/memory/profile', { method, headers, body });
      assert.strictEqual(plain.status, 400, `${method} ${plain.body}`);
      assert.deepStrictEqual(JSON.parse(plain.body), { ok: false, code: 400, error: 'not an assistant seat' });
    }
  });
});

test('memory/profile: DELETE existed true then false', async () => {
  await withProfileNode(async (port) => {
    await req(port, PROFILE_URL, { method: 'PUT', headers: JSON_HDR, body: JSON.stringify({ game: { a: 1 } }) });
    const first = await req(port, PROFILE_URL, { method: 'DELETE' });
    assert.strictEqual(first.status, 200);
    assert.deepStrictEqual(JSON.parse(first.body), { ok: true, existed: true });
    assert.deepStrictEqual(JSON.parse((await req(port, PROFILE_URL, { method: 'DELETE' })).body), { ok: true, existed: false });
  });
});

test('memory/profile: the assistant row carries memory.profile bytes and profileUpdatedAt', async () => {
  await withProfileNode(async (port) => {
    const before = JSON.parse((await req(port, '/api/sessions/asst')).body).session;
    assert.deepStrictEqual(before.memory, { profile: 0, profileUpdatedAt: null });
    const put = JSON.parse((await req(port, PROFILE_URL, { method: 'PUT', headers: JSON_HDR, body: JSON.stringify({ game: { name: 'Bob' } }) })).body);
    const after = JSON.parse((await req(port, '/api/sessions/asst')).body).session;
    assert.deepStrictEqual(after.memory, { profile: put.bytes, profileUpdatedAt: put.updatedAt });
    assert.strictEqual(put.bytes, Buffer.byteLength('game:\n  name: Bob\n'));
  });
});

test('a peer-API profile write or delete rebakes the live seat digest; a refused one does not', () => {
  const { createMemoryStore } = require('../memory-store');
  const { deps } = makeDeps();
  const root = mkTmpRoot('clodex-t2079-rw-');
  const store = createMemoryStore(root);
  const rebaked = [];
  deps.getMemoryStore = () => store;
  deps.getPersistence = () => ({ get: (n) => (n === 'asst' ? { name: 'asst', class: 'assistant' } : undefined), setStripLevel: () => {} });
  deps.manager._refreshOperatorDigest = (n) => rebaked.push(n);
  const opts = captureOptions(deps);
  try {
    assert.strictEqual(opts.setProfile('asst', { data: { notes: { mood: 'calm' } } }).ok, true);
    assert.strictEqual(opts.setProfile('asst', { yaml: 'bogus: 1\n' }).ok, false);
    const over = opts.setProfile('asst', { data: { notes: { big: 'x'.repeat(5000) } } });
    assert.strictEqual(over.ok, false);
    assert.match(over.error, /profile exceeds 4096 bytes/);
    assert.strictEqual(opts.deleteProfile('asst').ok, true);
    assert.deepStrictEqual(rebaked, ['asst', 'asst']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('listTickets: a row only in a team\'s archive is listed with its team', () => {
  const { deps } = makeDeps();
  const alphaRoot = deps.loadManifest('alpha').root;
  createTicketsStore({ fs, path, clodexHome: deps.REGISTRY_DIR })
    .appendArchive(alphaRoot, [{ id: 't50', state: 'done', assignee: 'hand', title: 'alpha archived' }]);
  const rows = captureOptions(deps).listTickets();
  assert.ok(rows.some((r) => r.team === 'alpha' && r.id === 't1'), 'ENTER: the board rows are listed');
  assert.deepStrictEqual(rows.filter((r) => r.id === 't50'),
    [{ id: 't50', state: 'done', assignee: 'hand', title: 'alpha archived', team: 'alpha' }]);
});

test('sessionRow: the ctx file is parsed with the seat\'s launch model', () => {
  const { deps } = makeDeps();
  const seen = [];
  deps.fs = { ...deps.fs, readFileSync: (p, ...rest) => (String(p).endsWith('ctx') ? 'raw' : fs.readFileSync(p, ...rest)) };
  deps.parseCtxFile = (raw, opts) => { seen.push(opts.launchModel); return null; };
  deps.manager.sessions = new Map([
    ['s1', { name: 's1', type: 'claude', cwd: '/w/s1', workspaceId: 'ws-alpha', _launchModel: 'claude-haiku-5-5[1m]' }],
  ]);
  captureOptions(deps).getSessions();
  assert.deepStrictEqual(seen, ['claude-haiku-5-5[1m]']);
});
