'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { run, RENAMED_SECOND } = require('../src/main');
const R = require('../src/resources');
const V = require('../src/verbs');
const { mkTmpRoot } = require('../../test/lib/tmp-roots');

function tmpCtx() {
  const d = mkTmpRoot('nodev-');
  return path.join(d, 'contexts.json');
}

async function cli(argv, file, extra = {}) {
  let stdout = '', stderr = '';
  const code = await run(argv, { stdout: (s) => (stdout += s), stderr: (s) => (stderr += s), env: {}, contextsFile: file, ...extra });
  return { code, stdout, stderr };
}

const offline = { openTransport: async () => { throw new Error('offline (test)'); } };

test('create/use/get/describe/delete node round-trip through the file', async () => {
  const f = tmpCtx();
  let r = await cli(['create', 'node', 'home', '--url', 'http://127.0.0.1:7900', '--token', 'sek'], f);
  assert.strictEqual(r.code, 0);
  assert.strictEqual((fs.statSync(f).mode & 0o777), 0o600);

  r = await cli(['create', 'node', 'work', '--ssh', 'user@box'], f);
  assert.strictEqual(r.code, 0);

  r = await cli(['get', 'nodes'], f);
  assert.match(r.stdout, /\*\s+home/, 'home is current — the first node created');
  assert.match(r.stdout, /work\s+ssh\s+user@box/);

  r = await cli(['use', 'node', 'work'], f);
  assert.strictEqual(r.code, 0);
  r = await cli(['get', 'nodes', '-o', 'json'], f);
  assert.strictEqual(JSON.parse(r.stdout).current, 'work');

  r = await cli(['describe', 'node', 'home'], f, offline);
  assert.match(r.stdout, /token\s+\(set\)/);
  assert.doesNotMatch(r.stdout, /sek/);

  r = await cli(['delete', 'node', 'home', '--force'], f);
  assert.strictEqual(r.code, 0);
  r = await cli(['get', 'nodes', '-o', 'json'], f);
  assert.strictEqual(JSON.parse(r.stdout).nodes.find((n) => n.name === 'home'), undefined);
});

test('the singular/plural spellings behave like every other resource', async () => {
  const f = tmpCtx();
  await cli(['create', 'nodes', 'home', '--url', 'http://127.0.0.1:7900'], f);
  assert.match((await cli(['get', 'node'], f)).stdout, /home/, 'get node is get nodes');
  assert.match((await cli(['describe', 'nodes'], f, offline)).stdout, /name\s+home/, 'describe nodes is describe node');
  assert.strictEqual(R.resolveResource('nodes').singular, 'node');
  assert.strictEqual(R.resolveResource('node').plural, 'nodes');
  const bad = await cli(['get', 'pods'], f);
  assert.match(bad.stderr, /get pods: "pods" is not a resource — did you mean: get <session\|node\|.*> pods/);
});

test('get nodes --current prints the name ALONE, and follows use node', async () => {
  const f = tmpCtx();
  await cli(['create', 'node', 'home', '--url', 'http://127.0.0.1:7900'], f);
  await cli(['create', 'node', 'work', '--url', 'http://127.0.0.1:7901'], f);
  let r = await cli(['get', 'nodes', '--current'], f);
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.stdout, 'home\n', 'the name alone — kubectl config current-context');
  assert.strictEqual(r.stderr, '');
  r = await cli(['use', 'node', 'work'], f);
  assert.strictEqual(r.code, 0);
  r = await cli(['get', 'nodes', '--current'], f);
  assert.strictEqual(r.stdout, 'work\n');
});

test('get nodes --current --ctx refuses a node the store does not know', async () => {
  const f = tmpCtx();
  await cli(['create', 'node', 'home', '--url', 'http://127.0.0.1:7900'], f);
  await cli(['create', 'node', 'work', '--url', 'http://127.0.0.1:7901'], f);
  let r = await cli(['get', 'nodes', '--current', '--ctx', 'nosuch'], f);
  assert.strictEqual(r.code, 2);
  assert.strictEqual(r.stdout, '');
  assert.match(r.stderr, /no such node: nosuch/);
  r = await cli(['get', 'nodes', '--current', '--ctx', 'work'], f);
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.stdout, 'work\n');
});

test('get nodes --current with no current node exits 5 and names the fix', async () => {
  const f = tmpCtx();
  let r = await cli(['get', 'nodes', '--current'], f);
  assert.strictEqual(r.code, 5, 'EXIT.NOTFOUND — there is no current node to print');
  assert.strictEqual(r.stdout, '', 'nothing on stdout, so `$(clodexctl get nodes --current)` is empty not garbage');
  assert.match(r.stderr, /no current node \(clodexctl use node <name>\)/);

  await cli(['create', 'node', 'home', '--url', 'http://127.0.0.1:7900'], f);
  await cli(['delete', 'node', 'home', '--force'], f);
  r = await cli(['get', 'nodes', '--current'], f);
  assert.strictEqual(r.code, 5, 'deleting the current node clears it');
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

test('no node output carries a token — json, yaml, wide, name, or describe', async () => {
  const f = tmpCtx();
  await cli(['create', 'node', 'home', '--url', 'http://127.0.0.1:7900', '--token', 'SUPERSECRET'], f);
  await cli(['create', 'node', 'k8s', '--kubectl', 'pod/clodex-0', '--token', 'SECOND_TOKEN'], f);

  const json = await cli(['get', 'nodes', '-o', 'json'], f);
  assert.strictEqual(json.code, 0, `ENTER: the listing rendered (${json.stderr})`);
  const parsed = JSON.parse(json.stdout);
  assert.deepStrictEqual(parsed.nodes.map((n) => n.name).sort(), ['home', 'k8s'], 'ENTER: both entries are really in the payload');
  assert.strictEqual(findSecretKey(parsed), null, `-o json leaks a secret-shaped key at ${findSecretKey(parsed)}`);
  assert.strictEqual(parsed.nodes[0].tokenSet, true, 'redacted, not dropped — is a token set is still answerable');

  for (const argv of [
    ['get', 'nodes'],
    ['get', 'nodes', '-o', 'json'],
    ['get', 'nodes', '-o', 'yaml'],
    ['get', 'nodes', '-o', 'wide'],
    ['get', 'nodes', '-o', 'name'],
    ['describe', 'node', 'home'],
    ['describe', 'node', 'k8s'],
  ]) {
    const r = await cli(argv, f, offline);
    assert.strictEqual(r.code, 0, `${argv.join(' ')} -> ${r.code}: ${r.stderr}`);
    assert.ok(r.stdout.length > 0, `ENTER: ${argv.join(' ')} printed nothing, so the absences below are vacuous`);
    assert.doesNotMatch(r.stdout, /SUPERSECRET/, `${argv.join(' ')} printed the current node's token`);
    assert.doesNotMatch(r.stdout, /SECOND_TOKEN/, `${argv.join(' ')} printed another node's token`);
  }

  assert.strictEqual(findSecretKey({ nodes: [{ e: { token: 'x' } }] }), '$.nodes[0].e.token');
});

test('a FOREIGN credential-shaped key on a stored entry never reaches -o json', async () => {
  const f = tmpCtx();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({
    current: 'home',
    contexts: {
      home: {
        url: 'http://127.0.0.1:7900',
        token: 'REAL_TOKEN',
        password: 'PASSWORD_LEAKED',
        secret: 'SECRET_LEAKED',
        auth: { bearer: 'AUTH_LEAKED' },
      },
    },
  }), { mode: 0o600 });

  const r = await cli(['get', 'nodes', '-o', 'json'], f);
  assert.strictEqual(r.code, 0, `ENTER: the listing rendered (${r.stderr})`);
  const parsed = JSON.parse(r.stdout);
  assert.deepStrictEqual(parsed.nodes.map((n) => n.name), ['home']);
  assert.deepStrictEqual(parsed.nodes[0].transport, { url: 'http://127.0.0.1:7900' },
    'the transport is an explicit-field projection, so a foreign key is not in it');
  assert.strictEqual(parsed.nodes[0].tokenSet, true);

  assert.strictEqual(findSecretKey(parsed), null, `a secret-shaped key survived at ${findSecretKey(parsed)}`);
  for (const leaked of ['PASSWORD_LEAKED', 'SECRET_LEAKED', 'AUTH_LEAKED', 'REAL_TOKEN']) {
    assert.doesNotMatch(r.stdout, new RegExp(leaked), `${leaked} reached -o json`);
  }
});

test('a credential-shaped key NESTED inside a kind object never reaches -o json', async () => {
  const f = tmpCtx();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({
    current: 'k8s',
    contexts: {
      k8s: { kubectl: { target: 'svc/x', namespace: 'n', password: 'NESTED_PASSWORD', authToken: 'NESTED_AUTHTOKEN' } },
      box: { ssm: { target: 't', region: 'eu-west-1', secret: 'NESTED_SECRET' } },
    },
  }), { mode: 0o600 });

  const r = await cli(['get', 'nodes', '-o', 'json'], f);
  assert.strictEqual(r.code, 0, `ENTER: the listing rendered (${r.stderr})`);
  const parsed = JSON.parse(r.stdout);
  const byName = Object.fromEntries(parsed.nodes.map((n) => [n.name, n]));
  assert.deepStrictEqual(Object.keys(byName).sort(), ['box', 'k8s'], 'ENTER: both entries are really in the payload');

  assert.deepStrictEqual(byName.k8s.transport, { kubectl: { target: 'svc/x', namespace: 'n' } },
    'the legitimate kubectl fields survive and the foreign siblings do not');
  assert.deepStrictEqual(byName.box.transport, { ssm: { target: 't', region: 'eu-west-1' } });

  assert.strictEqual(findSecretKey(parsed), null, `a secret-shaped key survived at ${findSecretKey(parsed)}`);
  for (const leaked of ['NESTED_PASSWORD', 'NESTED_AUTHTOKEN', 'NESTED_SECRET']) {
    assert.doesNotMatch(r.stdout, new RegExp(leaked), `${leaked} reached -o json from inside a kind object`);
  }
});

test('get node <name> --current is USAGE, not a silently ignored name', async () => {
  const f = tmpCtx();
  await cli(['create', 'node', 'home', '--url', 'http://127.0.0.1:7900'], f);
  await cli(['create', 'node', 'work', '--url', 'http://127.0.0.1:7901'], f);

  const r = await cli(['get', 'node', 'home', '--current'], f);
  assert.strictEqual(r.code, 2, `expected USAGE, got ${r.code}: ${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /--current prints the current node and takes no name/);
  assert.strictEqual(r.stdout, '', 'it must not answer with a node name at all');

  const ok = await cli(['get', 'nodes', '--current'], f);
  assert.strictEqual(ok.code, 0, `ENTER: --current alone still prints (${ok.stderr})`);
  assert.strictEqual(ok.stdout, 'home\n');
});

test('verbs.js exports the node family and no ctx spelling', () => {
  assert.deepStrictEqual(Object.keys(V).sort(), [
    'DEPLOYABLE', 'KIND_FIELDS', 'QUERY_KINDS', 'RESOURCE_VERBS', 'SESSION_SUBRESOURCES',
    'apiResources', 'checkResourceWord', 'create', 'createSession',
    'delete', 'deleteSession', 'describe', 'dm', 'entryKind', 'entryTarget',
    'exec', 'execPty', 'filterWorkspace', 'get', 'helloLines', 'info', 'input', 'logs',
    'nodeCreate', 'nodeCurrent', 'nodeDelete', 'nodeDescribe', 'nodeList', 'nodePatch', 'nodeUse',
    'parseIntOr', 'patch', 'patchSession', 'query', 'requireName',
    'restart', 'restartNode', 'restartSession', 'sessionType',
    'takeResourceWord', 'version',
  ]);
});

test('main.js exports only what another module consumes', () => {
  const M = require('../src/main');
  assert.deepStrictEqual(Object.keys(M).sort(), [
    'DELETED_FAMILIES', 'OUTPUT_FORMATS', 'PARSE_OPTS', 'RENAMED_SECOND', 'RENAMED_VERBS',
    'SPECIAL_VERBS', 'TOP_VERBS', 'applyOutput', 'dispatchNode', 'findDeletedJsonFlag',
    'preflightResourceWord', 'refuseBlankFlags', 'renamedLine', 'renamedPointer', 'renamedSecondLine', 'run', 'tokenlessLocalEngineError',
  ]);
});

test('KIND_FIELDS covers every kind field transport.js reads off a kind object', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'transport.js'), 'utf-8');
  const kinds = Object.keys(V.KIND_FIELDS).filter((k) => k !== 'deploy');
  assert.deepStrictEqual(kinds.sort(), ['az', 'gcloud', 'kubectl', 'ssm'],
    'ENTER: the object-valued transport kinds are the ones this scanner covers');

  const found = new Map(kinds.map((k) => [k, new Set()]));
  for (const m of src.matchAll(/\b(?:ctx|entry|e)\.(ssm|kubectl|gcloud|az)\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
    found.get(m[1]).add(m[2]);
  }
  for (const m of src.matchAll(/function (ssm|kubectl|gcloud|az)Argv\(\{([^}]*)\}/g)) {
    for (const part of m[2].split(',')) {
      const name = part.split(/[:=]/)[0].trim();
      if (name) found.get(m[1]).add(name);
    }
  }
  const total = kinds.reduce((n, k) => n + found.get(k).size, 0);
  assert.ok(total >= 12, `ENTER: the scanner really found reads in transport.js (got ${total})`);

  for (const kind of kinds) {
    for (const field of found.get(kind)) {
      assert.ok(V.KIND_FIELDS[kind].includes(field),
        `transport.js reads ${kind}.${field}, but KIND_FIELDS.${kind} does not copy it — get nodes -o json would drop it`);
    }
  }
});

const DOCS_RESOURCE_DOC = {
  ok: true,
  version: 1,
  resources: [{ name: 'docs', singular: 'doc', scope: 'node', verbs: ['list', 'get'] }],
};

const HOW_TO = {
  name: 'how-to', title: 'How to', section: 'Using Clodex',
  content: '# How to\n\nthe first paragraph\n',
};

async function docsNode() {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.url);
    const p = req.url.split('?')[0];
    const send = (status, obj) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (p === '/api/resources') return send(200, DOCS_RESOURCE_DOC);
    if (p === '/api/docs/how-to') return send(200, { ok: true, doc: HOW_TO });
    return send(404, { ok: false, error: 'no such doc' });
  });
  const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
  return { server, port, seen };
}

test('describe doc <name> prints the H1 line of the page after the metadata block', async () => {
  const { server, port, seen } = await docsNode();
  try {
    const r = await cli(['describe', 'doc', 'how-to', '--url', `http://127.0.0.1:${port}`], tmpCtx());
    assert.strictEqual(r.code, 0, r.stderr);
    assert.deepStrictEqual(seen, ['/api/resources', '/api/docs/how-to'], 'ENTER: the describer dialed the doc route');
    assert.strictEqual(r.stdout,
      'name:    how-to\n'
      + 'title:   How to\n'
      + 'section: Using Clodex\n'
      + '\n'
      + '# How to\n'
      + '\n'
      + 'the first paragraph\n'
      + '\n');
  } finally { server.close(); }
});

test('get doc nope exits NOTFOUND — a 404 from the doc route is not a silent empty page', async () => {
  const { server, port, seen } = await docsNode();
  try {
    const r = await cli(['get', 'doc', 'nope', '--url', `http://127.0.0.1:${port}`], tmpCtx());
    assert.strictEqual(r.code, 5, r.stderr);
    assert.deepStrictEqual(seen, ['/api/resources', '/api/docs/nope'], 'ENTER: it really asked for the page');
    assert.strictEqual(r.stdout, '', 'nothing is printed for a page that does not exist');
  } finally { server.close(); }
});

test('docs is wired into BOTH node tables, and both render names really exist on output.js', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'verbs.js'), 'utf8');
  const o = require('../src/output');
  assert.match(src, /docs: \{ key: 'docs', plain: 'renderDocs', wide: 'renderDocs' \}/,
    'ENTER: NODE_LISTS names the docs row (the table is module-private, so read it from source)');
  assert.match(src, /docs: \{ key: 'doc', render: 'describeDoc' \}/,
    'ENTER: NODE_DESCRIBERS names the docs row');
  for (const fn of ['renderDocs', 'renderDocHits', 'describeDoc']) {
    assert.strictEqual(typeof o[fn], 'function', `${fn} is named by a table but not exported by output.js`);
  }
  assert.strictEqual(R.resolveResource('doc').plural, 'docs');
  assert.strictEqual(R.resolveResource('docs').singular, 'doc');
});

test('`nodes` never reaches the wire resource gate — a node is a CLIENT record', async () => {
  const f = tmpCtx();
  await cli(['create', 'node', 'home', '--url', 'http://127.0.0.1:1', '--token', 't'], f);
  const asked = [];
  const client = { get: async (p) => { asked.push(p); throw new Error('the wire must not be consulted about nodes'); } };
  await assert.rejects(() => R.requireResource(client, 'nodes', 'list', 'home'),
    /the wire must not be consulted about nodes/,
    'ENTER: requireResource really is the gate, and it really dials');
  assert.deepStrictEqual(asked, ['/api/resources'], 'ENTER: the gate asks /api/resources');

  const spawnFn = () => { throw new Error('spawnFn called — a node verb opened a transport'); };
  for (const argv of [
    ['get', 'nodes'], ['get', 'nodes', '--current'], ['get', 'nodes', '-o', 'json'],
    ['describe', 'node', 'home'],
    ['create', 'node', 'other', '--url', 'http://127.0.0.1:2'],
    ['use', 'node', 'other'],
    ['delete', 'node', 'other', '--force'],
  ]) {
    const r = await cli(argv, f, { spawnFn });
    assert.strictEqual(r.code, 0, `${argv.join(' ')} -> ${r.code}: ${r.stderr}`);
  }
});

test('-o json answers every node write with an object, not a human sentence', async () => {
  const f = tmpCtx();
  let r = await cli(['create', 'node', 'home', '--url', 'http://127.0.0.1:1', '-o', 'json'], f);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout), { name: 'home', created: true, current: 'home' });

  await cli(['create', 'node', 'work', '--ssh', 'u@box', '--remote-port', '7911'], f);
  r = await cli(['use', 'node', 'work', '-o', 'json'], f);
  assert.deepStrictEqual(JSON.parse(r.stdout), { current: 'work' });

  r = await cli(['get', 'nodes', '-o', 'json'], f);
  const row = JSON.parse(r.stdout).nodes.find((n) => n.name === 'work');
  assert.deepStrictEqual(row.transport, { ssh: 'u@box', remotePort: 7911 },
    'the structured transport survives -o json — the rendered locator is not the only machine-readable form');
});

test('the WIRE verbs refuse a node word outright — no dial, no silent success', async () => {
  const client = { get: async (p) => { throw new Error(`dialled ${p}`); }, post: async () => { throw new Error('dialled'); }, del: async () => { throw new Error('dialled'); } };
  const printed = [];
  const printer = { line: (s) => printed.push(s), json: (o) => printed.push(JSON.stringify(o)) };
  const bundle = { client, ctx: { name: 'home' }, printer, flags: {}, prompt: async () => 'x' };
  for (const [verb, args] of [
    ['get', ['nodes']],
    ['get', ['node']],
    ['describe', ['node', 'home']],
    ['describe', ['nodes']],
    ['create', ['node', 'x']],
    ['delete', ['node', 'x']],
  ]) {
    const fn = verb === 'delete' ? V.delete : V[verb];
    await assert.rejects(() => fn({ ...bundle, args }),
      (e) => {
        assert.strictEqual(e.exitCode, 2, `${verb} ${args.join(' ')} must be a USAGE error, not a dial or a silent resolve`);
        assert.match(e.message, /LOCAL record/, `${verb} ${args.join(' ')}: ${e.message}`);
        return true;
      },
      `${verb} ${args.join(' ')} resolved instead of throwing — the ctl tab would print nothing and exit 0`);
  }
  assert.deepStrictEqual(printed, [], 'nothing was rendered on the way to the refusal');

  await assert.rejects(() => V.get({ ...bundle, args: ['pods'] }), /"pods" is not a resource/,
    'ENTER: an unrelated resource still reaches the normal parse path');
});

test('a word patch does not know is refused naming every word patch takes', async () => {
  const r = await cli(['patch', 'bogus', 'x'], tmpCtx());
  assert.strictEqual(r.code, 2);
  assert.match(r.stderr, /did you mean: patch <session\|testjobs\|node> bogus/);
});

test('patch node in the slash form is hinted with node once', async () => {
  const r = await cli(['patch', 'node/box', '--read-wire-token'], tmpCtx());
  assert.strictEqual(r.code, 2);
  assert.match(r.stderr, /did you mean: patch node node\/box/);
  assert.ok(!r.stderr.includes('node|node'));
});

test('`use` bare names the resource it needs; `use session` is a USAGE error', async () => {
  const f = tmpCtx();
  let r = await cli(['use'], f);
  assert.strictEqual(r.code, 2);
  assert.match(r.stderr, /use needs a resource \(node\)/);

  r = await cli(['use', 'session', 'bob'], f);
  assert.strictEqual(r.code, 2, 'checkResourceWord refuses a resource use does not serve');
  assert.match(r.stderr, /use session is not supported \(node\)/);

  r = await cli(['use', 'node', 'ghost'], f);
  assert.strictEqual(r.code, 2);
  assert.match(r.stderr, /no such node: ghost/);
});

const POINTERS = [
  [['ctx'], 'get nodes'],
  [['ctx', 'add', 'home'], 'create node <name> --url URL'],
  [['ctx', 'use', 'home'], 'use node <name>'],
  [['ctx', 'current'], 'get nodes --current'],
  [['ctx', 'list'], 'get nodes'],
  [['ctx', 'ls'], 'get nodes'],
  [['ctx', 'show', 'home'], 'describe node [name]'],
  [['ctx', 'rm', 'home'], 'delete node <name>'],
  [['ctx', 'remove', 'home'], 'delete node <name>'],
  [['ctx', 'import'], 'create node --import'],
  [['ctx', 'test'], 'describe node [name] --test'],
];

for (const [argv, expected] of POINTERS) {
  test(`\`${argv.join(' ')}\` points at "${expected}", exit 1, and runs nothing`, async () => {
    let dialled = false;
    const r = await cli(argv, tmpCtx(), {
      spawnFn: () => { dialled = true; throw new Error('spawnFn called'); },
    });
    assert.strictEqual(r.code, 1, `${argv.join(' ')}: ${r.stderr}`);
    assert.ok(r.stderr.includes(`was renamed: use clodexctl ${expected}`), `${argv.join(' ')}: ${r.stderr}`);
    assert.strictEqual(dialled, false, `${argv.join(' ')} must run nothing`);
    assert.strictEqual(r.stdout, '', 'the pointer goes to stderr — stdout stays scriptable');
    const sub = argv[1];
    if (sub) assert.strictEqual(typeof RENAMED_SECOND.ctx[sub], 'function', `ctx.${sub} must have its own row`);
  });
}

test('an UNKNOWN ctx sub still points rather than reporting a subcommand', async () => {
  const r = await cli(['ctx', 'nope'], tmpCtx());
  assert.strictEqual(r.code, 1);
  assert.match(r.stderr, /clodexctl ctx nope was renamed: use clodexctl get nodes/);
  assert.doesNotMatch(r.stderr, /unknown ctx subcommand/);
});

test('every deleted sub has its own pointer row — not a default that flattens them', async () => {
  const subs = ['add', 'use', 'current', 'list', 'ls', 'show', 'rm', 'remove', 'import', 'test'];
  for (const s of subs) {
    assert.strictEqual(typeof RENAMED_SECOND.ctx[s], 'function', `${s} must be in the table`);
  }
  const destinations = new Set(subs.map((s) => RENAMED_SECOND.ctx[s]()));
  assert.ok(destinations.size >= 6, `the rows must not collapse to one destination (got ${destinations.size})`);
});

test('create node tunnel: greedy argv, {port} required', async () => {
  const f = tmpCtx();
  let r = await cli(['create', 'node', 'k8s', '--token', 't', '--tunnel', 'kubectl', 'port-forward', 'pod/x', '{port}:7900'], f);
  assert.strictEqual(r.code, 0);
  const saved = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.deepStrictEqual(saved.contexts.k8s.tunnel, ['kubectl', 'port-forward', 'pod/x', '{port}:7900']);

  r = await cli(['create', 'node', 'bad', '--token', 't', '--tunnel', 'kubectl', 'port-forward'], f);
  assert.strictEqual(r.code, 2);
  assert.match(r.stderr, /\{port\} placeholder/);
});

test('create node: conflicting transports rejected', async () => {
  const f = tmpCtx();
  const r = await cli(['create', 'node', 'x', '--url', 'http://h', '--ssh', 'u@h'], f);
  assert.strictEqual(r.code, 2);
  assert.match(r.stderr, /conflicting transports/);
});

test('get nodes KIND names the flag that created the record, not the shared family', async () => {
  const f = tmpCtx();
  await cli(['create', 'node', 'ec2', '--ssm', 'i-0abc'], f);
  await cli(['create', 'node', 'far', '--ssm-ecs', 'CLUSTER/clodex'], f);
  await cli(['create', 'node', 'gcp', '--gcloud-iap', 'clodex-node', '--zone', 'z'], f);
  await cli(['create', 'node', 'azv', '--az-bastion', 'b', '--az-resource-group', 'g', '--az-target', '/s/vm1'], f);
  const r = await cli(['get', 'nodes'], f);
  assert.match(r.stdout, /ec2\s+ssm\s+i-0abc/);
  assert.match(r.stdout, /far\s+ssm-ecs\s+ecs CLUSTER\/clodex/);
  assert.match(r.stdout, /gcp\s+gcloud-iap\s+clodex-node/);
  assert.match(r.stdout, /azv\s+az-bastion\s+b → vm1/);
});

test('delete node confirms by name unless --force, and --force is required for -o json', async () => {
  const f = tmpCtx();
  await cli(['create', 'node', 'doomed', '--url', 'http://h'], f);

  let r = await cli(['delete', 'node', 'doomed', '-o', 'json'], f);
  assert.strictEqual(r.code, 2, 'no prompt to answer in machine mode');
  assert.match(r.stderr, /delete node needs --force/);

  r = await cli(['delete', 'node', 'doomed'], f, { prompt: async () => 'wrong' });
  assert.strictEqual(r.code, 2);
  assert.match(r.stderr, /aborted — confirmation did not match/);
  assert.ok(JSON.parse(fs.readFileSync(f, 'utf8')).contexts.doomed, 'an aborted delete keeps the record');

  r = await cli(['delete', 'node', 'doomed'], f, { prompt: async () => 'doomed' });
  assert.strictEqual(r.code, 0);
  assert.strictEqual(JSON.parse(fs.readFileSync(f, 'utf8')).contexts.doomed, undefined);
});

test('describe node --test (direct): reports identity', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200); res.end(JSON.stringify({ ok: true, app: 'clodex', host: 'box', version: '3.4.0', caps: ['send'] }));
  });
  const port = await new Promise((res) => server.listen(0, '127.0.0.1', () => res(server.address().port)));
  const r = await cli(['describe', 'node', '--test', '--url', `http://127.0.0.1:${port}`], tmpCtx());
  assert.strictEqual(r.code, 0);
  assert.match(r.stdout, /OK — clodex host=box/);
  server.close();
});

test('describe node <name> --test selects that node, not the current one', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200); res.end(JSON.stringify({ ok: true, app: 'clodex', host: 'named', version: '3.4.0', caps: [] }));
  });
  const port = await new Promise((res) => server.listen(0, '127.0.0.1', () => res(server.address().port)));
  const f = tmpCtx();
  await cli(['create', 'node', 'current-one', '--url', 'http://127.0.0.1:1'], f);
  await cli(['create', 'node', 'wanted', '--url', `http://127.0.0.1:${port}`], f);
  const r = await cli(['describe', 'node', 'wanted', '--test', '--verbose'], f);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /host=named/, 'the NAME on the argv chose the node');
  assert.match(r.stdout, new RegExp(`base: http://127\\.0\\.0\\.1:${port}`));
  server.close();
});

test('describe node --test (tunnel): relays child stderr verbatim on failure', async () => {
  const spawnFn = () => {
    const child = new EventEmitter();
    child.pid = null;
    child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => {
      child.stderr.emit('data', Buffer.from('kubectl: pods "x" not found'));
      child.emit('exit', 1);
    });
    return child;
  };
  const f = tmpCtx();
  await cli(['create', 'node', 'k8s', '--token', 't', '--tunnel', 'kubectl', 'port-forward', 'x', '{port}:7900'], f);
  const r = await cli(['describe', 'node', 'k8s', '--test'], f, { spawnFn });
  assert.strictEqual(r.code, 3, 'EXIT.CONNECT');
  assert.match(r.stderr, /pods "x" not found/);
});

async function helloServer(t) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.url);
    res.writeHead(200);
    res.end(JSON.stringify({ ok: true, app: 'clodex', host: 'fakebox.local', version: '3.4.0', caps: ['send'], srcDir: '/SRC_DIR_LEAK', dmOrigins: ['DMORIGIN_LEAK'], webHost: 'WEBHOST_LEAK', wirescope: 'WIRESCOPE_LEAK' }));
  });
  const port = await new Promise((res) => server.listen(0, '127.0.0.1', () => res(server.address().port)));
  t.after(() => server.close());
  return { port, seen };
}

test('describe node <name> dials once and prints the version and host lines', async (t) => {
  const { port, seen } = await helloServer(t);
  const f = tmpCtx();
  await cli(['create', 'node', 'work', '--url', `http://127.0.0.1:${port}`, '--token', 'SUPERSECRET'], f);
  const r = await cli(['describe', 'node', 'work'], f);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /^version     3\.4\.0$/m);
  assert.match(r.stdout, /^host        fakebox\.local$/m);
  assert.match(r.stdout, /^token       \(set\)$/m);
  assert.doesNotMatch(r.stdout, /SUPERSECRET|_LEAK/);
  assert.deepStrictEqual(seen, ['/api/peer/hello'], 'exactly one hello request');
});

test('describe node <name> --test prints the OK line and the version line from ONE hello', async (t) => {
  const { port, seen } = await helloServer(t);
  const f = tmpCtx();
  await cli(['create', 'node', 'work', '--url', `http://127.0.0.1:${port}`], f);
  const r = await cli(['describe', 'node', 'work', '--test'], f);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /OK — clodex host=fakebox\.local version=3\.4\.0/);
  assert.match(r.stdout, /^version     3\.4\.0$/m);
  assert.match(r.stdout, /^host        fakebox\.local$/m);
  assert.deepStrictEqual(seen, ['/api/peer/hello'], 'exactly one hello request');
});

test('describe node on an unreachable node still prints the local fields and exits 0', async () => {
  const f = tmpCtx();
  await cli(['create', 'node', 'dead', '--ssh', 'user@box', '--token', 'SUPERSECRET'], f);
  const failing = { openTransport: async () => { throw new Error('ssh: connect to host box port 22: Connection refused\nsecond line'); } };
  const r = await cli(['describe', 'node', 'dead'], f, failing);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /^version     \(unreachable: ssh: connect to host box port 22: Connection refused\)$/m);
  assert.doesNotMatch(r.stdout, /^host /m);
  assert.doesNotMatch(r.stdout, /second line/);
  assert.match(r.stdout, /^name        dead/m);
  assert.match(r.stdout, /^kind        ssh$/m);
  assert.match(r.stdout, /^locator     user@box$/m);
});

const PIN_BLOB = 'AAAAC3NzaC1lZDI1NTE5AAAAIF0LhpqnG69Zlfw7WtuFEqPePLLceXsN10Lf+wFoAz4U';
const PIN = { keyType: 'ssh-ed25519', blob: PIN_BLOB, host: 'box.example', user: 'user', port: 22 };
const PIN_ROWS = [
  ['a held pin', { sshPin: PIN }, ['sshPin      ssh-ed25519 SHA256:DfUhQoTEIii6YJH/c2AUfLPRVZI6TFoKB7LBhfO59u0']],
  ['no pin', {}, []],
  ['a pin that is null', { sshPin: null }, ['sshPin      (not valid)']],
  ['a pin that is a string', { sshPin: PIN_BLOB }, ['sshPin      (not valid)']],
  ['a pin with no key', { sshPin: { ...PIN, blob: '' } }, ['sshPin      (not valid)']],
  ['a pin of an unknown key type', { sshPin: { ...PIN, keyType: 'made-up' } }, ['sshPin      (not valid)']],
];
for (const [label, extra, lines] of PIN_ROWS) {
  test(`describe node shows the ssh host key pin after the token line and never its blob: ${label}`, async () => {
    const f = tmpCtx();
    fs.writeFileSync(f, JSON.stringify({ current: 'box', contexts: { box: { ssh: 'user@box', token: 'tok-made-up-1', ...extra } } }), { mode: 0o600 });
    const r = await cli(['describe', 'node', 'box'], f, offline);
    assert.deepStrictEqual([r.code, r.stderr], [0, '']);
    const shown = r.stdout.split('\n');
    const at = shown.indexOf('token       (set)');
    assert.ok(at > 0, 'ENTER: the token line is printed');
    assert.deepStrictEqual(shown.slice(at + 1, -2), lines);
    assert.match(shown.at(-2), /^version     \(unreachable: /);
    assert.strictEqual(r.stdout.includes(PIN_BLOB), false);
  });
}

test('describe node answering 401 reads as unreachable, exit 0', async (t) => {
  const server = http.createServer((req, res) => { res.writeHead(401); res.end(JSON.stringify({ error: 'unauthorized' })); });
  const port = await new Promise((res) => server.listen(0, '127.0.0.1', () => res(server.address().port)));
  t.after(() => server.close());
  const f = tmpCtx();
  await cli(['create', 'node', 'locked', '--url', `http://127.0.0.1:${port}`], f);
  const r = await cli(['describe', 'node', 'locked'], f);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /^version     \(unreachable: describe node failed: unauthorized\)$/m);
  assert.doesNotMatch(r.stdout, /^host /m);
});

test('describe node: a transport that never opens is cut at the dial timeout', async () => {
  const f = tmpCtx();
  await cli(['create', 'node', 'hang', '--ssh', 'user@box'], f);
  let guard;
  const bounded = new Promise((_, reject) => {
    guard = setTimeout(() => reject(new Error('describe node did not return within 2s: the dial timeout is not bounding the open')), 2000);
  });
  try {
    const r = await Promise.race([cli(['describe', 'node', 'hang'], f, { openTransport: () => new Promise(() => {}), dialTimeoutMs: 20 }), bounded]);
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /^version     \(unreachable: timed out after 0\.02s\)$/m);
  } finally {
    clearTimeout(guard);
  }
});

test('describe node prints the stored fields BEFORE the dial opens, then the version', async (t) => {
  const { port } = await helloServer(t);
  const f = tmpCtx();
  await cli(['create', 'node', 'slow', '--ssh', 'user@box', '--token', 'SUPERSECRET'], f);
  const writes = [];
  let seenLocal;
  const localPrinted = new Promise((res) => { seenLocal = res; });
  const stdout = (s) => { writes.push(s); if (/^token /m.test(s)) seenLocal(); };
  const openTransport = async () => {
    await localPrinted;
    return { baseUrl: `http://127.0.0.1:${port}`, close: () => {} };
  };
  const code = await run(['describe', 'node', 'slow'], { stdout, stderr: () => {}, env: {}, contextsFile: f, openTransport, dialTimeoutMs: 500 });
  assert.strictEqual(code, 0);
  const all = writes.join('');
  assert.match(all, /^version     3\.4\.0$/m, 'the open waited on the local lines and they came first');
  assert.ok(all.indexOf('locator     user@box') < all.indexOf('version     3.4.0'));
});

test('describe node keeps the tunnel reason that follows a trailing colon', async () => {
  const f = tmpCtx();
  await cli(['create', 'node', 'k8s', '--token', 'SUPERSECRET', '--tunnel', 'kubectl', 'port-forward', 'x', '{port}:7900'], f);
  const failing = { openTransport: async () => { throw new Error('tunnel command exited before the port opened:\nkubectl: pods "x" not found\nthird'); } };
  const r = await cli(['describe', 'node', 'k8s'], f, failing);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /^version     \(unreachable: tunnel command exited before the port opened: kubectl: pods "x" not found\)$/m);
});

test('describe node honours CLODEX_TOKEN as --test does, and both dial the stored locator over CLODEX_URL', async (t) => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.headers.authorization);
    if (req.headers.authorization !== 'Bearer ENVTOKEN') { res.writeHead(401); res.end(JSON.stringify({ error: 'unauthorized' })); return; }
    res.writeHead(200); res.end(JSON.stringify({ ok: true, app: 'clodex', host: 'tokbox', version: '9.9.9', caps: [] }));
  });
  const port = await new Promise((res) => server.listen(0, '127.0.0.1', () => res(server.address().port)));
  t.after(() => server.close());
  const f = tmpCtx();
  await cli(['create', 'node', 'bare', '--url', `http://127.0.0.1:${port}`], f);
  const env = { CLODEX_TOKEN: 'ENVTOKEN', CLODEX_URL: 'http://127.0.0.1:1' };
  const plain = await cli(['describe', 'node', 'bare'], f, { env });
  assert.strictEqual(plain.code, 0, plain.stderr);
  assert.match(plain.stdout, /^version     9\.9\.9$/m);
  const tested = await cli(['describe', 'node', 'bare', '--test'], f, { env });
  assert.strictEqual(tested.code, 0, tested.stderr);
  assert.match(tested.stdout, /^version     9\.9\.9$/m);
  assert.deepStrictEqual(seen, ['Bearer ENVTOKEN', 'Bearer ENVTOKEN']);
});

test('get nodes --versions still dials the stored entry only', async (t) => {
  const { port } = await helloServer(t);
  const f = tmpCtx();
  await cli(['create', 'node', 'work', '--url', `http://127.0.0.1:${port}`], f);
  const r = await cli(['get', 'nodes', '--versions'], f, { env: { CLODEX_URL: 'http://127.0.0.1:1' } });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /work\s+url\s+\S+\s+3\.4\.0/);
});

test('get nodes without --versions never dials and has no VERSION column', async (t) => {
  const { port, seen } = await helloServer(t);
  const f = tmpCtx();
  await cli(['create', 'node', 'work', '--url', `http://127.0.0.1:${port}`], f);
  let opened = 0;
  const counting = { openTransport: async () => { opened++; throw new Error('dialed'); } };
  for (const argv of [['get', 'nodes'], ['get', 'nodes', '-o', 'wide'], ['get', 'nodes', '-o', 'json']]) {
    const r = await cli(argv, f, counting);
    assert.strictEqual(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /VERSION/);
  }
  const json = JSON.parse((await cli(['get', 'nodes', '-o', 'json'], f)).stdout);
  assert.strictEqual('version' in json.nodes[0], false);
  assert.strictEqual('versionError' in json.nodes[0], false);
  assert.strictEqual(opened, 0);
  assert.deepStrictEqual(seen, [], 'the plain listing sent zero requests');
});

test('get nodes --versions adds a VERSION column, (unreachable) for a dead node', async (t) => {
  const { port } = await helloServer(t);
  const f = tmpCtx();
  await cli(['create', 'node', 'work', '--url', `http://127.0.0.1:${port}`], f);
  await cli(['create', 'node', 'dead', '--url', 'http://127.0.0.1:1'], f);
  let r = await cli(['get', 'nodes', '--versions'], f);
  assert.strictEqual(r.code, 0, r.stderr);
  const lines = r.stdout.split('\n');
  assert.match(lines[0], /VERSION\s*$/);
  assert.match(r.stdout, /work\s+url\s+\S+\s+3\.4\.0/);
  assert.match(r.stdout, /dead\s+url\s+\S+\s+\(unreachable\)/);

  r = await cli(['get', 'nodes', '--versions', '-o', 'wide'], f);
  assert.match(r.stdout.split('\n')[0], /TOKEN\s+VERSION\s*$/);

  r = await cli(['get', 'nodes', '--versions', '-o', 'json'], f);
  const nodes = JSON.parse(r.stdout).nodes;
  const work = nodes.find((n) => n.name === 'work');
  const dead = nodes.find((n) => n.name === 'dead');
  assert.strictEqual(work.version, '3.4.0');
  assert.strictEqual(work.versionError, null);
  assert.strictEqual(dead.version, null);
  assert.ok(typeof dead.versionError === 'string' && dead.versionError.length > 0);
});

test('--versions is refused on describe node and on get nodes -o name', async () => {
  const f = tmpCtx();
  await cli(['create', 'node', 'work', '--url', 'http://127.0.0.1:1'], f);
  let r = await cli(['describe', 'node', 'work', '--versions'], f);
  assert.strictEqual(r.code, 2);
  assert.strictEqual(r.stderr, 'clodexctl: describe node always shows the version\n');
  r = await cli(['get', 'nodes', '--versions', '-o', 'name'], f);
  assert.strictEqual(r.code, 2);
  assert.match(r.stderr, /get nodes --versions -o name: name output has one column/);
  r = await cli(['get', 'nodes', '--current', '--versions'], f);
  assert.strictEqual(r.code, 2);
  assert.strictEqual(r.stderr, 'clodexctl: get nodes --current --versions: --current prints a name alone (drop --versions)\n');
  assert.strictEqual(r.stdout, '');
});

test('create node rejects a name that collides with an Object.prototype key, and use/delete node do not find inherited keys', async () => {
  const f = tmpCtx();
  let r = await cli(['create', 'node', '__proto__', '--url', 'http://127.0.0.1:7900'], f);
  assert.strictEqual(r.code, 2, r.stderr);
  r = await cli(['use', 'node', 'constructor'], f);
  assert.strictEqual(r.code, 2, r.stderr);
  r = await cli(['delete', 'node', 'toString', '--force'], f);
  assert.strictEqual(r.code, 2, r.stderr);
  r = await cli(['describe', 'node', 'hasOwnProperty'], f, offline);
  assert.strictEqual(r.code, 2, r.stderr);
  const saved = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { current: null };
  assert.strictEqual(saved.current, null);
});

test('use node and --ctx resolve only own keys — an inherited name is "no such node"', async () => {
  const f = tmpCtx();
  let r = await cli(['create', 'node', 'home', '--url', 'http://127.0.0.1:7900'], f);
  assert.strictEqual(r.code, 0);
  r = await cli(['use', 'node', 'toString'], f);
  assert.strictEqual(r.code, 2);
  assert.match(r.stderr, /no such node: toString/);
  r = await cli(['--ctx', 'toString', 'get', 'sessions'], f);
  assert.strictEqual(r.code, 2);
  assert.match(r.stderr, /no such node: toString/);
});

test('upgrade node and undeploy node resolve only own keys — an inherited name is "no such node"', async () => {
  const f = tmpCtx();
  let r = await cli(['create', 'node', 'home', '--url', 'http://127.0.0.1:7900'], f);
  assert.strictEqual(r.code, 0);
  r = await cli(['upgrade', 'node', 'constructor'], f, offline);
  assert.strictEqual(r.code, 2, r.stderr);
  assert.match(r.stderr, /no such node: constructor/);
  r = await cli(['undeploy', 'node', 'constructor'], f, offline);
  assert.strictEqual(r.code, 2, r.stderr);
  assert.match(r.stderr, /no such node: constructor/);
});

test('create node --token-file stores the trimmed file content (t2041)', async () => {
  const f = tmpCtx();
  const tf = path.join(path.dirname(f), 'wire-token');
  fs.writeFileSync(tf, '  filetok123\n\n');
  const r = await cli(['create', 'node', 'home', '--url', 'http://127.0.0.1:7900', '--token-file', tf], f);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(f, 'utf8')).contexts.home, { url: 'http://127.0.0.1:7900', token: 'filetok123' });
});

test('create node --token - reads the token from stdin, trimmed (t2041)', async () => {
  const f = tmpCtx();
  let reads = 0;
  const r = await cli(['create', 'node', 'home', '--url', 'http://127.0.0.1:7900', '--token', '-'], f, { readStdin: () => { reads++; return 'stdintok456\n'; } });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(reads, 1);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(f, 'utf8')).contexts.home, { url: 'http://127.0.0.1:7900', token: 'stdintok456' });
});

test('create node --token-file with an argv --token is a USAGE error naming the conflict (t2041)', async () => {
  const f = tmpCtx();
  const tf = path.join(path.dirname(f), 'wire-token');
  fs.writeFileSync(tf, 'filetok\n');
  for (const tokenArg of ['argvtok', '-']) {
    const r = await cli(['create', 'node', 'home', '--url', 'http://h', '--token-file', tf, '--token', tokenArg], f, { readStdin: () => 'stdintok' });
    assert.strictEqual(r.code, 2);
    assert.match(r.stderr, /--token-file and --token conflict/);
    assert.strictEqual(fs.existsSync(f), false);
  }
});

test('create node --token T still stores the argv token (t2041)', async () => {
  const f = tmpCtx();
  const r = await cli(['create', 'node', 'home', '--url', 'http://h', '--token', 'argvtok'], f, { readStdin: () => { throw new Error('stdin must not be read'); } });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(JSON.parse(fs.readFileSync(f, 'utf8')).contexts.home.token, 'argvtok');
});

test('create node refuses a token-file or stdin token with inner whitespace/control chars (t2045)', async () => {
  const f = tmpCtx();
  const tf = path.join(path.dirname(f), 'wire-token');
  fs.writeFileSync(tf, 'file tok\n');
  let r = await cli(['create', 'node', 'home', '--url', 'http://h', '--token-file', tf], f);
  assert.strictEqual(r.code, 2, r.stderr);
  assert.match(r.stderr, /--token-file .*whitespace\/control chars/);
  r = await cli(['create', 'node', 'home', '--url', 'http://h', '--token', '-'], f, { readStdin: () => 'stdin\x01tok\n' });
  assert.strictEqual(r.code, 2, r.stderr);
  assert.match(r.stderr, /--token - read a token with whitespace\/control chars from stdin/);
  assert.strictEqual(fs.existsSync(f), false);
});

test('create node --token - maps a stdin read failure to a USAGE error naming stdin (t2045)', async () => {
  const f = tmpCtx();
  const r = await cli(['create', 'node', 'home', '--url', 'http://h', '--token', '-'], f, { readStdin: () => { throw new Error('EAGAIN: resource temporarily unavailable'); } });
  assert.strictEqual(r.code, 2, r.stderr);
  assert.match(r.stderr, /--token - could not read stdin: EAGAIN/);
  assert.strictEqual(fs.existsSync(f), false);
});

test('create node refuses an argv --token with whitespace/control chars (t2045)', async () => {
  const f = tmpCtx();
  const r = await cli(['create', 'node', 'home', '--url', 'http://h', '--token', 'argv tok'], f);
  assert.strictEqual(r.code, 2, r.stderr);
  assert.match(r.stderr, /--token has whitespace\/control chars/);
  assert.strictEqual(fs.existsSync(f), false);
});

for (const [argv, text] of [
  [['patch'], 'patch needs a resource (session|testjobs|node)'],
  [['patch', 'doc', 'x'], 'patch doc is not supported (session|testjobs|node)'],
]) {
  test(`in a terminal the refusal names node too: ${argv.join(' ')}`, async () => {
    const r = await cli(argv, tmpCtx(), offline);
    assert.deepStrictEqual([r.code, r.stdout, r.stderr], [2, '', `clodexctl: ${text}\n`]);
  });
}
