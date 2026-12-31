'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { runExec, runCli } = require('../scripts/clodex-records.js');
const { validateExecDef, validateAgainstSchema, parseAndValidate } = require('../exec-schema');
const { scanIntentLines } = require('../intent-segments');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { resolveSelfLabel } = require('./lib/engine-isolation');
const { FIXTURE, K3FQ, text, writeScope } = require('./lib/records-fixture');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'clodex-records.js');
const DEF = JSON.parse(fs.readFileSync(path.join(ROOT, 'resources', 'library', 'exec', 'clodex-records.json'), 'utf8'));
const NOW = () => new Date('2026-12-12T17:59:16.482Z');

const PAYLOAD_LINES = [
  '[agent:exec clodex-records] {"action":"add","kind":"decision","topics":["ride-xp"],"taken_by":"principal","at":"2026-12-12T17:57:01Z",',
  '  "supersedes":[{"id":"avh-20261201-p7ma","clause":"all","how":"replaces"},',
  '                {"id":"avh-20261209-h4tn","clause":"c4","how":"reverses"}],',
  '  "depends_on":["avh-20261209-h4tn"],',
  '  "names":[{"term":"ride xp","means":"experience a horse earns while it is ridden"}],',
  '  "clauses":[{"type":"statement","text":"A horse earns ride XP for at most 2 hours of riding a day.",',
  '              "quote":"a horse earns ride xp for at most 2 hours of riding a day"},',
  '             {"type":"statement","text":"The pay formula is kept as it is."},',
  '             {"type":"unknown","text":"Whether the 2 hours are moving time or time in the world."}]}',
];
const PAYLOAD = JSON.parse(PAYLOAD_LINES.join('\n').slice('[agent:exec clodex-records] '.length));

function seeded() {
  const root = mkTmpRoot('records-add-');
  writeScope(path.join(root, 'memory'), 'avh', { 'avh-20261201-p7ma': FIXTURE['avh-20261201-p7ma'], 'avh-20261209-h4tn': FIXTURE['avh-20261209-h4tn'] });
  return root;
}

const envOf = (home, over = {}) => ({ CLODEX_HOME: home, CLODEX_SEAT: 'avh-lead', CLODEX_TEAM: 'avh', CLODEX_LABEL: 'murmur', ...over });
const randOf = (...xs) => () => xs.shift();
const listing = (home, scope = 'avh') => fs.readdirSync(path.join(home, 'memory', scope, 'records')).sort();

test('the 4.6 payload writes the 4.2 record file byte for byte', () => {
  const home = seeded();
  const res = runExec(JSON.stringify(PAYLOAD), { env: envOf(home), now: NOW, rand: randOf('k3fq') });
  assert.deepStrictEqual(res, { code: 0, stdout: '', stderr: 'recorded avh-20261212-k3fq\n' });
  assert.strictEqual(fs.readFileSync(path.join(home, 'memory', 'avh', 'records', 'avh-20261212-k3fq.md'), 'utf8'), text(K3FQ));
});

const P7MA_ONLY = { action: 'add', kind: 'decision', topics: ['ride-xp'], taken_by: 'self', clauses: [{ type: 'statement', text: 'It is so.' }] };
const REFUSALS = [
  ['writer in the payload', { ...P7MA_ONLY, writer: 'operator' }, {}, 'refused schema: payload.writer: not allowed'],
  ['scope in the payload', { ...P7MA_ONLY, scope: 'other' }, {}, 'refused schema: payload.scope: not allowed'],
  ['node in the payload', { ...P7MA_ONLY, node: 'elsewhere' }, {}, 'refused schema: payload.node: not allowed'],
  ['a term with an equals sign', { ...P7MA_ONLY, names: [{ term: 'a =', means: 'x' }] }, {}, 'refused schema: payload.names[0].term: may not contain ='],
  ['a node label with a space', P7MA_ONLY, { CLODEX_LABEL: 'my node' }, 'refused no-node: the node name is unknown'],
  ['a clause spanning lines', { ...P7MA_ONLY, clauses: [{ type: 'statement', text: 'a\nc2 statement: b' }] }, {}, 'refused schema: payload.clauses[0].text: one line, no control characters, no leading or trailing space'],
  ['a topic with a space', { ...P7MA_ONLY, topics: ['ride xp'] }, {}, 'refused schema: payload.topics[0]: one word, no spaces or control characters'],
  ['no clauses key', { action: 'add', kind: 'decision', topics: ['ride-xp'], taken_by: 'self' }, {}, 'refused schema: payload.clauses: required'],
  ['an unknown action', { action: 'rewrite' }, {}, 'refused schema: payload.action: not one of add|check|show|help'],
  ['a supersedes id not held', { ...P7MA_ONLY, supersedes: [{ id: 'avh-20261101-gone', clause: 'all', how: 'replaces' }] }, {}, 'refused not-held: avh-20261101-gone not held in scope avh'],
  ['a depends_on id not held', { ...P7MA_ONLY, depends_on: ['avh-20261102-lost'] }, {}, 'refused not-held: avh-20261102-lost not held in scope avh'],
  ['a clause the target does not have', { ...P7MA_ONLY, supersedes: [{ id: 'avh-20261209-h4tn', clause: 'c9', how: 'drops' }] }, {}, 'refused missing-clause: avh-20261209-h4tn#c9 does not exist'],
  ['a quote under taken_by self', { ...P7MA_ONLY, clauses: [{ type: 'statement', text: 'It is so.', quote: 'it is so' }] }, {}, 'refused quote-not-principal line 11: a quote is allowed only when taken_by is principal'],
  ['a bad kind', { ...P7MA_ONLY, kind: 'wish' }, {}, 'refused bad-kind line 6: kind is one of decision, rule, commitment, question, outcome, observation'],
  ['no seat named by the host', P7MA_ONLY, { CLODEX_SEAT: '', CLODEX_TEAM: 'avh' }, 'refused no-writer: the writer is unknown: the host did not name the seat'],
  ['no team and no seat', P7MA_ONLY, { CLODEX_SEAT: '', CLODEX_TEAM: '' }, 'refused no-scope: `` is not a scope name'],
];

test('each refusal names its code and the offending field, clause or id, and writes nothing', () => {
  for (const [label, payload, env, want] of REFUSALS) {
    const home = seeded();
    const res = runExec(JSON.stringify(payload), { env: envOf(home, env), now: NOW, rand: randOf('aaaa') });
    assert.deepStrictEqual(res, { code: 1, stdout: '', stderr: `${want}\n` }, label);
    assert.deepStrictEqual(listing(home), ['avh-20261201-p7ma.md', 'avh-20261209-h4tn.md'], label);
  }
});

test('a second add onto a clause already closed is refused and names the closer; superseding the closer whole lets it through', () => {
  const home = seeded();
  assert.strictEqual(runExec(JSON.stringify(PAYLOAD), { env: envOf(home), now: NOW, rand: randOf('k3fq') }).stderr, 'recorded avh-20261212-k3fq\n');
  const again = { ...P7MA_ONLY, supersedes: [{ id: 'avh-20261201-p7ma', clause: 'c1', how: 'drops' }] };
  const res = runExec(JSON.stringify(again), { env: envOf(home), now: NOW, rand: randOf('zzzz') });
  assert.deepStrictEqual(res, { code: 1, stdout: '', stderr: 'refused already-targeted: avh-20261201-p7ma#c1 is already targeted by avh-20261212-k3fq; supersede avh-20261212-k3fq all as well\n' });
  const partial = { ...again, supersedes: [...again.supersedes, { id: 'avh-20261212-k3fq', clause: 'c2', how: 'drops' }] };
  assert.strictEqual(runExec(JSON.stringify(partial), { env: envOf(home), now: NOW, rand: randOf('zzzz') }).stderr.split(':')[0], 'refused already-targeted');
  const whole = { ...again, supersedes: [...again.supersedes, { id: 'avh-20261212-k3fq', clause: 'all', how: 'replaces' }] };
  assert.strictEqual(runExec(JSON.stringify(whole), { env: envOf(home), now: NOW, rand: randOf('zzzz') }).stderr, 'recorded avh-20261212-zzzz\n');
});

test('a seat on no team writes under its own name', () => {
  const home = mkTmpRoot('records-add-');
  const res = runExec(JSON.stringify(P7MA_ONLY), { env: envOf(home, { CLODEX_TEAM: '', CLODEX_SEAT: 'solo' }), now: NOW, rand: randOf('ab12') });
  assert.strictEqual(res.stderr, 'recorded solo-20261212-ab12\n');
  const file = fs.readFileSync(path.join(home, 'memory', 'solo', 'records', 'solo-20261212-ab12.md'), 'utf8');
  assert.deepStrictEqual(file.split('\n').slice(0, 4), ['id: solo-20261212-ab12', 'scope: solo', 'node: murmur', 'writer: solo']);
});

test('run outside the app with no CLODEX_LABEL, the node is the host name without .local', (t) => {
  t.mock.method(os, 'hostname', () => 'made-up-box.local');
  const home = seeded();
  const env = envOf(home);
  delete env.CLODEX_LABEL;
  assert.strictEqual(runExec(JSON.stringify(P7MA_ONLY), { env, now: NOW, rand: randOf('nd01') }).stderr, 'recorded avh-20261212-nd01\n');
  const file = fs.readFileSync(path.join(home, 'memory', 'avh', 'records', 'avh-20261212-nd01.md'), 'utf8');
  assert.strictEqual(file.split('\n')[2], 'node: made-up-box');
});

function nodeLine(over, id) {
  const home = seeded();
  const env = envOf(home, over);
  assert.strictEqual(runExec(JSON.stringify(P7MA_ONLY), { env, now: NOW, rand: randOf(id) }).stderr, `recorded avh-20261212-${id}\n`);
  return fs.readFileSync(path.join(home, 'memory', 'avh', 'records', `avh-20261212-${id}.md`), 'utf8').split('\n')[2];
}

const NODE_ROWS = [
  ['the label the app hands over wins over CLODEX_LABEL', { CLODEX_NODE_LABEL: 'wire-box', CLODEX_LABEL: 'murmur' }, 'box.lan', 'node: wire-box'],
  ['a handed label with a space falls through', { CLODEX_NODE_LABEL: 'wire box', CLODEX_LABEL: 'murmur' }, 'box.lan', 'node: murmur'],
  ['a dot-only handed label falls through', { CLODEX_NODE_LABEL: '..', CLODEX_LABEL: 'murmur' }, 'box.lan', 'node: murmur'],
  ['a 65 character handed label falls through', { CLODEX_NODE_LABEL: 'a'.repeat(65), CLODEX_LABEL: 'murmur' }, 'box.lan', 'node: murmur'],
  ['an empty handed label falls through to the host name', { CLODEX_NODE_LABEL: '', CLODEX_LABEL: '' }, 'box.local', 'node: box'],
  ['an address-shaped host name is not recorded', { CLODEX_LABEL: '' }, '192.0.2.7', 'node: unnamed'],
  ['an address-shaped CLODEX_LABEL is not recorded', { CLODEX_LABEL: '192.0.2.7' }, 'box.lan', 'node: unnamed'],
  ['an address-shaped handed label is not recorded', { CLODEX_NODE_LABEL: '192.0.2.7', CLODEX_LABEL: 'murmur' }, 'box.lan', 'node: unnamed'],
  ['an address with a trailing dot handed as label is not recorded', { CLODEX_NODE_LABEL: '192.0.2.7.', CLODEX_LABEL: 'murmur' }, 'box.lan', 'node: unnamed'],
];

for (const [title, over, hostname, line] of NODE_ROWS) {
  test(`node line: ${title}`, (t) => {
    t.mock.method(os, 'hostname', () => hostname);
    assert.strictEqual(nodeLine(over, 'nd02'), line);
  });
}

const SHAPE_ROWS = [
  ['box', false],
  ['box7', false],
  ['7', false],
  ['made-up.lan', false],
  ['box.7', false],
  ['4.', true],
  ['4.2', true],
  ['192.0.2.7', true],
  ['192.0.2.7.', true],
  ['192.0.2.7..', false],
  ['build-box.', false],
];

for (const [name, shaped] of SHAPE_ROWS) {
  test(`address shape: the records script and the engine agree on ${name}`, () => {
    const warns = [];
    resolveSelfLabel({ CLODEX_LABEL: name }, 'box', { warn: (tag, msg) => warns.push(msg) }, { platform: 'linux' });
    assert.deepStrictEqual(warns.map((w) => w.startsWith('wire label is address-shaped')), shaped ? [true] : []);
    assert.strictEqual(nodeLine({ CLODEX_LABEL: name }, 'nd03'), `node: ${shaped ? 'unnamed' : name}`);
  });
}

test('check in a scope with no records yet answers empty, not a refusal', () => {
  const home = mkTmpRoot('records-add-');
  assert.deepStrictEqual(runExec('{"action":"check"}', { env: envOf(home) }), { code: 0, stdout: '', stderr: 'all 0 records are unattested: no host has vouched for any author\nconflicts: none\n' });
});

test('the mint skips an id a held record names and retries an id whose path is taken', () => {
  const home = seeded();
  writeScope(path.join(home, 'memory'), 'avh', {
    'avh-20261211-dep1': text(['id: avh-20261211-dep1', 'scope: avh', 'node: murmur', 'writer: avh-lead', 'recorded_at: 2026-12-11T09:00:00Z', 'kind: decision', 'topics: ride-xp', 'taken_by: self', 'depends_on: avh-20261212-futr', '', 'c1 statement: Later.']),
  });
  fs.mkdirSync(path.join(home, 'memory', 'avh', 'records', 'avh-20261212-busy.md'));
  const res = runExec(JSON.stringify(P7MA_ONLY), { env: envOf(home), now: NOW, rand: randOf('futr', 'busy', 'free') });
  assert.strictEqual(res.stderr, 'recorded avh-20261212-free\n');
});

test('from a shell, add <scope> --file writes with writer cli', () => {
  const home = seeded();
  const file = path.join(home, 'payload.json');
  fs.writeFileSync(file, JSON.stringify(PAYLOAD));
  const res = runCli(['add', 'avh', '--file', file, '--root', path.join(home, 'memory')], { env: { CLODEX_LABEL: 'murmur' }, now: NOW, rand: randOf('k3fq') });
  assert.deepStrictEqual(res, { code: 0, stdout: 'recorded avh-20261212-k3fq\n', stderr: '' });
  const want = text(K3FQ).replace('writer: avh-lead\n', 'writer: cli\n');
  assert.strictEqual(fs.readFileSync(path.join(home, 'memory', 'avh', 'records', 'avh-20261212-k3fq.md'), 'utf8'), want);
});

test('stdin mode replies on stderr and writes nothing to stdout', () => {
  const home = seeded();
  const env = { ...process.env, ...envOf(home) };
  const add = spawnSync(process.execPath, [SCRIPT], { timeout: 30000, killSignal: 'SIGKILL', input: JSON.stringify(PAYLOAD), env, encoding: 'utf8' });
  assert.strictEqual(add.status, 0, add.stderr);
  assert.strictEqual(add.stdout, '');
  assert.match(add.stderr, /^recorded avh-\d{8}-[a-z0-9]{4}\n$/);
  const check = spawnSync(process.execPath, [SCRIPT], { timeout: 30000, killSignal: 'SIGKILL', input: '{"action":"check"}', env, encoding: 'utf8' });
  assert.strictEqual(check.stdout, '');
  assert.match(check.stderr, /^all 3 records are unattested/);
  const refused = spawnSync(process.execPath, [SCRIPT], { timeout: 30000, killSignal: 'SIGKILL', input: '{"action":"add","writer":"x"}', env, encoding: 'utf8' });
  assert.deepStrictEqual([refused.status, refused.stdout, refused.stderr], [1, '', 'refused schema: payload.writer: not allowed\n']);
});

test('the def passes validateExecDef and its schema refuses writer, scope and node', () => {
  assert.deepStrictEqual(validateExecDef(DEF, 'clodex-records'), { ok: true });
  assert.deepStrictEqual(validateAgainstSchema(DEF.schema, PAYLOAD), { ok: true });
  for (const key of ['writer', 'scope', 'node']) {
    assert.deepStrictEqual(validateAgainstSchema(DEF.schema, { ...PAYLOAD, [key]: 'x' }), { ok: false, error: `payload.${key}: not allowed` });
  }
});

test('an exec intent whose payload spans lines is read as one intent with the whole payload', () => {
  const segs = scanIntentLines([...PAYLOAD_LINES, 'after']).filter((s) => s.kind === 'intent');
  assert.strictEqual(segs.length, 1);
  assert.strictEqual(segs[0].intent.cmd, 'clodex-records');
  assert.strictEqual(segs[0].to, PAYLOAD_LINES.length);
  const parsed = parseAndValidate(DEF, segs[0].intent.body);
  assert.deepStrictEqual(parsed, { ok: true, value: PAYLOAD });
});
