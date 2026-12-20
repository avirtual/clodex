const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { createSeatImport, IMPORT_MAX_BYTES } = require('../seat-import');
const { claudeProjectSlug, seatPathFor, legacySeatPathFor } = require('../clodex-paths');
const { mkTmpRoot } = require('./lib/tmp-roots');

const PROJECTS = mkTmpRoot('clodex-seatimp-proj-');
const CWD = path.join(PROJECTS, 'proj.app');
const SLUG = claudeProjectSlug(CWD);
const SID = '11111111-2222-3333-4444-555555555555';

function mkRoots() {
  const root = mkTmpRoot('clodex-seatimp-');
  const claudeProjects = mkTmpRoot('clodex-seatimp-cp-');
  fs.mkdirSync(path.join(root, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(root, 'sessions', '.migrated'),
    `${JSON.stringify({ kinds: { messages: 'x', notices: 'x', promptcache: 'x', memory: 'x', spill: 'x', monitors: 'x', run: 'x' } })}\n`);
  return { root, claudeProjects };
}

function stubReminders() {
  const added = [];
  return { added, add(row) { added.push(row); return { id: `r${added.length}`, ...row }; } };
}

function mkImport(extra = {}) {
  const { root, claudeProjects } = mkRoots();
  const reminders = stubReminders();
  const imp = createSeatImport({ root, claudeProjects, reminders, fs, ...extra });
  return { root, claudeProjects, reminders, imp };
}

function record(over = {}) {
  return { type: 'claude', sessionId: SID, cwd: CWD, ...over };
}

function put(imp, id, relPath, body) {
  return imp.putFile({ id, relPath, bytes: Buffer.from(body) });
}

function listTree(root) {
  const out = [];
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) out.push(`L ${r} -> ${fs.readlinkSync(path.join(dir, e.name))}`);
      else if (e.isDirectory()) { out.push(`D ${r}`); walk(path.join(dir, e.name), r); }
      else out.push(`F ${r} ${fs.readFileSync(path.join(dir, e.name), 'utf8')}`);
    }
  };
  walk(root, '');
  return out;
}

test('begin refuses an absolute cwd that path.resolve would still change', () => {
  const { imp } = mkImport();
  for (const cwd of ['/a/b/', '/a/./b', '/a/b/../b']) {
    assert.match(imp.begin({ name: 'ana', record: record({ cwd }) }).error,
      /cwd must be resolved/,
      `${cwd}: the transcript slug is the cwd VERBATIM, the far spawn is its resolved form`);
  }
  assert.strictEqual(imp.begin({ name: 'ana', record: record({ cwd: CWD }) }).ok, true);
});

test('begin judges the far cwd against this box: parent, file-in-the-way, and Clodex data roots', () => {
  const home = mkTmpRoot('clodex-seatimp-home-');
  const clodexHome = path.join(home, '.clodex');
  const claudeHome = path.join(home, '.claude');
  const userData = path.join(home, 'Application Support', 'Clodex');
  for (const d of [clodexHome, claudeHome, userData]) fs.mkdirSync(d, { recursive: true });
  fs.mkdirSync(path.join(clodexHome, 'projects'));

  const projects = mkTmpRoot('clodex-seatimp-far-');
  const existingDir = path.join(projects, 'already-there');
  fs.mkdirSync(existingDir);
  const aFile = path.join(projects, 'notes.txt');
  fs.writeFileSync(aFile, 'x');

  const { imp } = mkImport({
    refuseUnder: [clodexHome, claudeHome, userData],
    hostLabel: 'murmurfi',
  });

  const rows = [
    {
      cwd: path.join(projects, 'no-such-home', 'agentic-crypto'),
      want: `far folder's parent does not exist: ${path.join(projects, 'no-such-home')} — on murmurfi the project lives somewhere else`,
    },
    { cwd: aFile, want: `far path is a file, not a folder: ${aFile}` },
    {
      cwd: path.join(clodexHome, 'projects', 'x'),
      want: `far path is inside Clodex's own data: ${path.join(clodexHome, 'projects', 'x')}`,
    },
    {
      cwd: path.join(claudeHome, 'projects'),
      want: `far path is inside Clodex's own data: ${path.join(claudeHome, 'projects')}`,
    },
    {
      cwd: path.join(userData, 'seat'),
      want: `far path is inside Clodex's own data: ${path.join(userData, 'seat')}`,
    },
    { cwd: path.join(projects, 'not-yet'), want: null },
    { cwd: existingDir, want: null },
  ];

  const got = rows.map((r, i) => {
    const out = imp.begin({ name: `s${i}`, record: record({ cwd: r.cwd }) });
    return out.ok ? null : out.error;
  });
  assert.deepStrictEqual(got, rows.map((r) => r.want));
});

test('begin refuses a differently-cased path into Clodex data on a case-insensitive volume', (t) => {
  const clodexHome = path.join(mkTmpRoot('clodex-seatimp-home-'), '.clodex');
  fs.mkdirSync(path.join(clodexHome, 'projects'), { recursive: true });
  const swapped = clodexHome.replace('/.clodex', '/.CLODEX');
  if (!fs.existsSync(swapped)) { t.skip(`case-sensitive filesystem: ${swapped} is not ${clodexHome}`); return; }
  const folding = mkImport({
    refuseUnder: [clodexHome], hostLabel: 'murmurfi', caseInsensitive: true,
  }).imp;
  assert.strictEqual(
    folding.begin({ name: 'case', record: record({ cwd: path.join(swapped, 'x') }) }).error,
    `far path is inside Clodex's own data: ${path.join(swapped, 'x')}`,
    'a case-insensitive volume reaches the same directory through a differently-cased path',
  );
});

test('begin refuses a bad name, a codex seat, a missing sessionId and a relative cwd', () => {
  const { imp } = mkImport();
  assert.match(imp.begin({ name: '..', record: record() }).error, /invalid seat name/);
  assert.match(imp.begin({ name: 'a/b', record: record() }).error, /invalid seat name/);
  assert.strictEqual(imp.begin({ name: 'ana', record: record({ type: 'codex' }) }).error,
    'codex seats cannot be moved yet');
  assert.match(imp.begin({ name: 'ana', record: record({ sessionId: undefined }) }).error,
    /sessionId is required/);
  assert.match(imp.begin({ name: 'ana', record: record({ sessionId: 'nope' }) }).error,
    /sessionId is required/);
  assert.match(imp.begin({ name: 'ana', record: record({ cwd: 'rel/path' }) }).error,
    /cwd must be an absolute path/);
  assert.match(imp.begin({ name: 'ana', record: null }).error, /record must be an object/);
});

test('begin and commit each refuse a legacy-claim and a reserved seat name', () => {
  for (const name of ['.resend.x', '.claims', 'alice.draining.rehome.999999']) {
    const { root, imp } = mkImport();
    assert.strictEqual(imp.begin({ name, record: record() }).error, `"${name}" is a reserved name`);
    assert.ok(!fs.existsSync(path.join(root, 'import')) || fs.readdirSync(path.join(root, 'import')).length === 0,
      `${name}: begin staged nothing`);
    const { id } = imp.begin({ name: 'ana', record: record() });
    put(imp, id, 'transcript.jsonl', '{"t":1}\n');
    const mf = path.join(root, 'import', id, 'manifest.json');
    fs.writeFileSync(mf, JSON.stringify({ ...JSON.parse(fs.readFileSync(mf, 'utf8')), name }));
    assert.strictEqual(imp.commit({ id }).error, `"${name}" is a reserved name`);
  }
});

test('begin refuses a second staging for a name already in progress', () => {
  const { imp } = mkImport();
  const first = imp.begin({ name: 'ana', record: record() });
  assert.strictEqual(first.ok, true);
  assert.match(first.id, /^[0-9a-f]{16}$/);
  assert.deepStrictEqual(first.dropped, []);
  assert.strictEqual(imp.begin({ name: 'ana', record: record() }).error,
    'import of ana already in progress');
  assert.strictEqual(imp.begin({ name: 'bob', record: record() }).ok, true);
});

test('putFile confines every staged path and refuses out-of-order chunks', () => {
  const { imp } = mkImport();
  const { id } = imp.begin({ name: 'ana', record: record() });

  assert.strictEqual(put(imp, id, 'seat/../../escape', 'x').error, "path segment '..' is refused");
  assert.strictEqual(put(imp, id, 'seat/run/x', 'x').error, "seat kind 'run' is not imported");
  assert.strictEqual(put(imp, id, 'seat/bogus/x', 'x').error, "unknown seat kind 'bogus'");
  assert.strictEqual(put(imp, id, 'library/memory/x', 'x').error, "unknown top-level entry 'library'");
  assert.strictEqual(put(imp, id, 'transcript.jsonl/x', 'x').error, "'transcript.jsonl' is a file, not a directory");
  assert.strictEqual(put(imp, id, 'reminders.json/x', 'x').error, "'reminders.json' is a file, not a directory");
  assert.strictEqual(put(imp, id, 'loadlog.jsonl/x', 'x').error, "'loadlog.jsonl' is a file, not a directory");
  assert.strictEqual(put(imp, id, 'seat/memory', 'x').error, "a staged path under 'seat/' needs a kind and a file");

  assert.deepStrictEqual(put(imp, id, 'transcript.jsonl', 'abc'), { ok: true, size: 3 });
  assert.strictEqual(imp.putFile({ id, relPath: 'transcript.jsonl', bytes: Buffer.from('d'), offset: 9 }).error,
    'out-of-order chunk');
  assert.deepStrictEqual(imp.putFile({ id, relPath: 'transcript.jsonl', bytes: Buffer.from('d'), offset: 3 }),
    { ok: true, size: 4 });
  assert.strictEqual(put(imp, id, 'seat/memory/a.md', 'x').ok, true);
});

test('putFile over the byte cap marks the staging failed and commit then refuses', () => {
  const { root } = mkRoots();
  const imp = createSeatImport({
    root, claudeProjects: root, reminders: stubReminders(), fs, maxBytes: 16,
  });
  assert.strictEqual(IMPORT_MAX_BYTES, 536870912);
  assert.strictEqual(createSeatImport({ root, claudeProjects: root, reminders: null, fs }).maxBytes, 536870912);

  const { id } = imp.begin({ name: 'ana', record: record() });
  assert.deepStrictEqual(put(imp, id, 'transcript.jsonl', '0123456789'), { ok: true, size: 10 });

  const over = imp.putFile({ id, relPath: 'seat/memory/a.md', bytes: Buffer.alloc(7), offset: 0 });
  assert.strictEqual(over.error, 'import exceeds the 16 byte cap');
  assert.strictEqual(fs.existsSync(path.join(root, 'import', id, 'files', 'seat', 'memory', 'a.md')), false);
  assert.strictEqual(put(imp, id, 'seat/memory/b.md', 'x').error, 'staging is failed: import exceeds the 16 byte cap');
  assert.strictEqual(imp.commit({ id }).error, 'staging is failed: import exceeds the 16 byte cap');
});

test('seat/messages/ takes only depth-1 delivered message names; anything else fails the whole import, naming the path', () => {
  const accepted = mkImport();
  const ok = accepted.imp.begin({ name: 'ana', record: record() });
  for (const rel of ['seat/messages/msg-123-4.txt', 'seat/messages/img-1700000000000-1.png', 'seat/messages/file-1700000000000-2-notes.md']) {
    assert.deepStrictEqual(put(accepted.imp, ok.id, rel, 'x'), { ok: true, size: 1 }, `ENTER: ${rel} is accepted`);
  }
  put(accepted.imp, ok.id, 'transcript.jsonl', '{"t":1}\n');
  assert.strictEqual(accepted.imp.commit({ id: ok.id }).ok, true);
  assert.deepStrictEqual(fs.readdirSync(seatPathFor(accepted.root, 'ana', 'messages')).sort(),
    ['file-1700000000000-2-notes.md', 'img-1700000000000-1.png', 'msg-123-4.txt']);

  for (const rel of ['seat/messages/.claude/settings.json', 'seat/messages/CLAUDE.md', 'seat/messages/.mcp.json', 'seat/messages/a/b.txt', 'seat/messages/msg-1-2.txt/x']) {
    const { imp } = mkImport();
    const { id } = imp.begin({ name: 'ana', record: record() });
    const reason = `'${rel}' is not a delivered message file: seat/messages/ takes only msg-, img- and file- names, one level deep`;
    assert.deepStrictEqual(put(imp, id, rel, '{}'), { ok: false, error: reason }, rel);
    assert.strictEqual(put(imp, id, 'transcript.jsonl', '{"t":1}\n').error, `staging is failed: ${reason}`, rel);
    assert.strictEqual(imp.commit({ id }).error, `staging is failed: ${reason}`, rel);
  }
});

test('commit refuses a staged seat/messages/ entry that is not a regular file with a message name', () => {
  const { root, imp } = mkImport();
  const { id } = imp.begin({ name: 'ana', record: record() });
  put(imp, id, 'transcript.jsonl', '{"t":1}\n');
  put(imp, id, 'seat/messages/msg-1-2.txt', 'x');
  fs.mkdirSync(path.join(root, 'import', id, 'files', 'seat', 'messages', '.claude'));
  const reason = "'seat/messages/.claude' is not a delivered message file: seat/messages/ takes only msg-, img- and file- names, one level deep";
  assert.strictEqual(imp.commit({ id }).error, reason);
  assert.strictEqual(fs.existsSync(seatPathFor(root, 'ana', 'messages')), false);
});

test('commit installs transcript, seat kinds, links, pending, loadlog and reminders', () => {
  const { root, claudeProjects, reminders, imp } = mkImport();
  const { id } = imp.begin({ name: 'ana', record: record({ env: { CLAUDE_CONFIG_DIR: '/acct/a' } }) });

  put(imp, id, 'transcript.jsonl', '{"t":1}\n');
  put(imp, id, 'seat/memory/unit.md', 'mem-body');
  put(imp, id, 'seat/messages/msg-1-2.txt', 'msg-body');
  put(imp, id, 'pending/p1.json', '{"p":1}');
  put(imp, id, 'loadlog.jsonl', '{"l":1}\n');
  put(imp, id, 'reminders.json', JSON.stringify([
    { id: 'old1', agent: 'ana', kind: 'every', spec: '30m', body: 'ping', nextFireAt: 42 },
    { id: 'old2', agent: 'ana', kind: 'in', spec: '1h', body: 'bound', nextFireAt: 7, ticket: 't9' },
  ]));

  const res = imp.commit({ id });
  assert.strictEqual(res.ok, true, res.error);
  assert.strictEqual(res.name, 'ana');
  assert.deepStrictEqual(res.record, record({ env: { CLAUDE_CONFIG_DIR: '/acct/a' } }));

  const transcript = path.join(claudeProjects, SLUG, `${SID}.jsonl`);
  assert.strictEqual(res.installed.transcript, transcript);
  assert.strictEqual(fs.readFileSync(transcript, 'utf8'), '{"t":1}\n');
  assert.strictEqual(fs.existsSync(path.join(claudeProjects, SLUG, `${SID}.jsonl.import-${id}`)), false);

  assert.strictEqual(fs.readFileSync(path.join(seatPathFor(root, 'ana', 'memory'), 'unit.md'), 'utf8'), 'mem-body');
  assert.strictEqual(fs.readFileSync(path.join(seatPathFor(root, 'ana', 'messages'), 'msg-1-2.txt'), 'utf8'), 'msg-body');

  for (const kind of ['memory', 'messages', 'notices', 'promptcache', 'spill', 'monitors']) {
    const legacy = legacySeatPathFor(root, 'ana', kind);
    assert.strictEqual(fs.lstatSync(legacy).isSymbolicLink(), true, `${kind} legacy spelling is a symlink`);
    assert.strictEqual(fs.realpathSync(legacy), fs.realpathSync(seatPathFor(root, 'ana', kind)));
  }
  assert.strictEqual(fs.existsSync(legacySeatPathFor(root, 'ana', 'run')), false);

  assert.strictEqual(res.installed.pending, path.join(root, 'pending', 'ana'));
  assert.strictEqual(fs.readFileSync(path.join(root, 'pending', 'ana', 'p1.json'), 'utf8'), '{"p":1}');
  assert.strictEqual(res.installed.loadlog, path.join(root, 'library', 'memory-loadlog', 'ana.jsonl'));
  assert.strictEqual(fs.readFileSync(res.installed.loadlog, 'utf8'), '{"l":1}\n');

  assert.strictEqual(res.installed.reminders, 2);
  assert.deepStrictEqual(reminders.added, [
    { agent: 'ana', kind: 'every', spec: '30m', body: 'ping', nextFireAt: 42, ticket: null },
    { agent: 'ana', kind: 'in', spec: '1h', body: 'bound', nextFireAt: 7, ticket: null },
  ]);
  assert.deepStrictEqual(res.dropped, ['reminders.ticket-bound:1', 'account']);

  assert.strictEqual(fs.existsSync(path.join(root, 'sessions', 'ana', 'seat.json')), false);
  assert.strictEqual(fs.existsSync(path.join(root, 'import', id)), false);
});

test('an identical transcript is left alone and the rest still installs', () => {
  const { root, claudeProjects, imp } = mkImport();
  fs.mkdirSync(path.join(claudeProjects, SLUG), { recursive: true });
  fs.writeFileSync(path.join(claudeProjects, SLUG, `${SID}.jsonl`), '{"t":1}\n');

  const { id } = imp.begin({ name: 'ana', record: record() });
  put(imp, id, 'transcript.jsonl', '{"t":1}\n');
  put(imp, id, 'seat/memory/unit.md', 'mem-body');

  const res = imp.commit({ id });
  assert.strictEqual(res.ok, true, res.error);
  assert.strictEqual(res.installed.transcript, 'identical');
  assert.strictEqual(fs.readFileSync(path.join(seatPathFor(root, 'ana', 'memory'), 'unit.md'), 'utf8'), 'mem-body');
  assert.deepStrictEqual(res.dropped, []);
});

test('commit refuses a collision and leaves the tree untouched', () => {
  const cases = [
    ['sessions/ana', (root) => fs.mkdirSync(path.join(root, 'sessions', 'ana'), { recursive: true })],
    ['messages/ana', (root) => fs.mkdirSync(path.join(root, 'messages', 'ana'), { recursive: true })],
    ['pending/ana', (root) => fs.mkdirSync(path.join(root, 'pending', 'ana'), { recursive: true })],
    ['library/memory-loadlog/ana.jsonl', (root) => {
      fs.mkdirSync(path.join(root, 'library', 'memory-loadlog'), { recursive: true });
      fs.writeFileSync(path.join(root, 'library', 'memory-loadlog', 'ana.jsonl'), 'old\n');
    }],
    ['a different transcript', (root, cp) => {
      fs.mkdirSync(path.join(cp, SLUG), { recursive: true });
      fs.writeFileSync(path.join(cp, SLUG, `${SID}.jsonl`), 'DIFFERENT\n');
    }],
  ];

  for (const [label, seed] of cases) {
    const { root, claudeProjects, reminders, imp } = mkImport();
    const opened = imp.begin({ name: 'ana', record: record() });
    assert.strictEqual(opened.ok, true, `${label}: begin`);
    put(imp, opened.id, 'transcript.jsonl', '{"t":1}\n');
    put(imp, opened.id, 'seat/memory/unit.md', 'mem-body');
    put(imp, opened.id, 'loadlog.jsonl', 'new\n');
    put(imp, opened.id, 'reminders.json', '[{"kind":"every","spec":"30m"}]');

    seed(root, claudeProjects);
    const before = listTree(root);
    const beforeCp = listTree(claudeProjects);

    const res = imp.commit({ id: opened.id });
    assert.strictEqual(res.ok, false, `${label}: commit must refuse`);
    assert.deepStrictEqual(listTree(root), before, `${label}: registry untouched`);
    assert.deepStrictEqual(listTree(claudeProjects), beforeCp, `${label}: projects untouched`);
    assert.deepStrictEqual(reminders.added, [], `${label}: no reminder re-added`);
  }
});

test('commit refuses a staging with no transcript and one with a malformed reminders.json', () => {
  const { root, imp } = mkImport();
  const a = imp.begin({ name: 'ana', record: record() });
  put(imp, a.id, 'seat/memory/unit.md', 'mem-body');
  assert.strictEqual(imp.commit({ id: a.id }).error, 'no transcript.jsonl was staged');

  const b = imp.begin({ name: 'bob', record: record() });
  put(imp, b.id, 'transcript.jsonl', '{"t":1}\n');
  put(imp, b.id, 'reminders.json', 'not json');
  const before = listTree(root);
  assert.match(imp.commit({ id: b.id }).error, /reminders.json is malformed/);
  assert.deepStrictEqual(listTree(root), before);

  const c = imp.begin({ name: 'cid', record: record() });
  put(imp, c.id, 'transcript.jsonl', '{"t":1}\n');
  put(imp, c.id, 'reminders.json', '{"not":"an array"}');
  assert.match(imp.commit({ id: c.id }).error, /must be an array of rows/);
});

test('abort removes the staging and a second abort refuses', () => {
  const { root, imp } = mkImport();
  const { id } = imp.begin({ name: 'ana', record: record() });
  put(imp, id, 'transcript.jsonl', 'x');
  assert.deepStrictEqual(imp.abort({ id }), { ok: true });
  assert.strictEqual(fs.existsSync(path.join(root, 'import', id)), false);
  assert.match(imp.abort({ id }).error, /unknown staging/);
  assert.match(imp.abort({ id: 'a/b' }).error, /unknown staging/);
});

test('a traversing id cannot delete the registry root or a sibling staging', () => {
  const { root, imp } = mkImport();
  const live = imp.begin({ name: 'ana', record: record() });
  put(imp, live.id, 'transcript.jsonl', '{"t":1}\n');

  for (const id of ['..', '.', '...', 'a'.repeat(16), '0123456789abcdeF', '0123456789abcde']) {
    assert.match(imp.abort({ id }).error, /unknown staging/, `abort ${id}`);
    assert.match(imp.commit({ id }).error, /unknown staging/, `commit ${id}`);
    assert.match(imp.putFile({ id, relPath: 'transcript.jsonl', bytes: Buffer.from('x') }).error,
      /unknown staging/, `putFile ${id}`);
    assert.strictEqual(fs.existsSync(root), true, `registry root survives ${id}`);
    assert.strictEqual(fs.existsSync(path.join(root, 'import')), true, `import dir survives ${id}`);
    assert.strictEqual(fs.existsSync(path.join(root, 'sessions')), true, `sessions dir survives ${id}`);
    assert.strictEqual(fs.existsSync(path.join(root, 'import', live.id, 'files', 'transcript.jsonl')), true,
      `sibling staging survives ${id}`);
  }

  assert.deepStrictEqual(imp.abort({ id: live.id }), { ok: true });
});

test('abort refuses a bare directory under import/ that has no manifest', () => {
  const { root, imp } = mkImport();
  const orphan = 'abcdef0123456789';
  fs.mkdirSync(path.join(root, 'import', orphan, 'files'), { recursive: true });
  assert.match(imp.abort({ id: orphan }).error, /unknown staging/);
  assert.strictEqual(fs.existsSync(path.join(root, 'import', orphan)), true);
});

test('sweep reaps a manifest-less staging on its directory timestamp', () => {
  const { root } = mkRoots();
  let clock = 1_000_000_000_000;
  const imp = createSeatImport({ root, claudeProjects: root, reminders: stubReminders(), fs, now: () => clock });

  const orphan = path.join(root, 'import', 'fedcba9876543210');
  fs.mkdirSync(path.join(orphan, 'files'), { recursive: true });
  const old = new Date(Date.now() - 3 * 60 * 60 * 1000);
  fs.utimesSync(orphan, old, old);

  clock = Date.now();
  assert.deepStrictEqual(imp.sweep(), ['fedcba9876543210']);
  assert.strictEqual(fs.existsSync(orphan), false);
});

test('an fs error in the write phase comes back as a refusal, not a throw', () => {
  const { root, claudeProjects } = mkRoots();
  const imp = createSeatImport({
    root,
    claudeProjects: path.join(claudeProjects, 'blocked'),
    reminders: stubReminders(),
    fs,
  });
  fs.writeFileSync(path.join(claudeProjects, 'blocked'), 'not a directory');

  const { id } = imp.begin({ name: 'ana', record: record() });
  put(imp, id, 'transcript.jsonl', '{"t":1}\n');

  const res = imp.commit({ id });
  assert.strictEqual(res.ok, false);
  assert.match(res.error, /^install failed: /);
  assert.strictEqual(fs.existsSync(path.join(root, 'sessions', 'ana')), false);
});

test('sweep removes a staging older than an hour by manifest startedAt and keeps a fresh one', () => {
  const { root } = mkRoots();
  let clock = 1_000_000_000_000;
  const imp = createSeatImport({ root, claudeProjects: root, reminders: stubReminders(), fs, now: () => clock });

  const stale = imp.begin({ name: 'ana', record: record() });
  clock += 30 * 60 * 1000;
  const fresh = imp.begin({ name: 'bob', record: record() });
  clock += 31 * 60 * 1000;

  assert.deepStrictEqual(imp.sweep(), [stale.id]);
  assert.strictEqual(fs.existsSync(path.join(root, 'import', stale.id)), false);
  assert.strictEqual(fs.existsSync(path.join(root, 'import', fresh.id)), true);
  assert.deepStrictEqual(imp.sweep(), []);
});

test('sweep ages a staging from its last putFile chunk, so a slow transfer is not reaped mid-flight', () => {
  const { root } = mkRoots();
  let clock = 1_000_000_000_000;
  const imp = createSeatImport({ root, claudeProjects: root, reminders: stubReminders(), fs, now: () => clock });
  const slow = imp.begin({ name: 'ana', record: record() });
  clock += 50 * 60 * 1000;
  put(imp, slow.id, 'transcript.jsonl', '{"t":1}\n');
  clock += 11 * 60 * 1000;
  assert.deepStrictEqual(imp.sweep(), [], 'a staging started 61 minutes ago but written 11 minutes ago was reaped');
  clock += 50 * 60 * 1000;
  assert.deepStrictEqual(imp.sweep(), [slow.id], 'ENTER: an idle staging is still reaped');
});

test('claudeProjectSlug flattens both separators and engine composes through it', () => {
  assert.strictEqual(claudeProjectSlug('/Users/x/proj.app'), '-Users-x-proj-app');
  assert.strictEqual(claudeProjectSlug('/a/b-c/.hidden'), '-a-b-c--hidden');

  const src = fs.readFileSync(path.join(__dirname, '..', 'engine.js'), 'utf8');
  const fn = src.match(/function claudeProjectDir\(cwd[^)]*\)[\s\S]*?\n}/)[0];
  assert.match(fn, /claudeProjectDirFor\([^\n]*, cwd, fs, file\)/);
  assert.doesNotMatch(fn, /\.replace\(/);
  assert.match(src, /claudeProjectDirFor[^\n]*\}\s*=\s*require\('\.\/clodex-paths'\)/);
});

test('commit counts a reminder row the store refuses as dropped instead of failing the install', () => {
  const lines = [];
  const reminders = {
    added: [],
    add(row) {
      if (row.spec === 'bad') throw new Error('invalid spec');
      this.added.push(row);
      return { id: `r${this.added.length}`, ...row };
    },
  };
  const { imp } = mkImport({ reminders, log: { info: (tag, msg) => lines.push(`${tag}: ${msg}`) } });
  const { id } = imp.begin({ name: 'ana', record: record() });
  put(imp, id, 'transcript.jsonl', '{"t":1}\n');
  put(imp, id, 'reminders.json', JSON.stringify([
    { kind: 'every', spec: '30m', body: 'ping' },
    { kind: 'every', spec: 'bad', body: 'nope', ticket: 't9' },
  ]));

  const res = imp.commit({ id });
  assert.strictEqual(res.ok, true, res.error);
  assert.strictEqual(res.installed.reminders, 1);
  assert.deepStrictEqual(reminders.added.map((r) => r.spec), ['30m']);
  assert.deepStrictEqual(res.dropped, ['reminders.refused:1']);
  assert.ok(lines.some((l) => /^seat-import: reminder row refused for ana: invalid spec$/.test(l)), lines.join('\n'));
});

test('a commit that fails after the seat dir is made rolls the install back so a fresh import of the name can begin', () => {
  const { root, claudeProjects } = mkRoots();
  const failing = {
    ...fs,
    renameSync(a, b) {
      if (b.endsWith('ana.jsonl') && b.includes('memory-loadlog')) throw new Error('EIO');
      return fs.renameSync(a, b);
    },
  };
  const imp = createSeatImport({ root, claudeProjects, reminders: stubReminders(), fs: failing });
  const { id } = imp.begin({ name: 'ana', record: record() });
  put(imp, id, 'transcript.jsonl', '{"t":1}\n');
  put(imp, id, 'seat/memory/u.md', 'mem');
  put(imp, id, 'loadlog.jsonl', '{"l":1}\n');

  const res = imp.commit({ id });
  assert.strictEqual(res.ok, false);
  assert.match(res.error, /^install failed/);
  assert.match(res.error, /EIO/, 'ENTER: the failure is the loadlog rename, which runs after the seat dir is made');
  assert.strictEqual(res.installed, undefined);
  assert.strictEqual(fs.existsSync(path.join(root, 'sessions', 'ana')), false);
  assert.strictEqual(fs.existsSync(path.join(claudeProjects, SLUG, `${SID}.jsonl`)), false);
  assert.throws(() => fs.lstatSync(legacySeatPathFor(root, 'ana', 'memory')), { code: 'ENOENT' });
  assert.strictEqual(fs.existsSync(path.join(root, 'import', id)), false);
  assert.strictEqual(imp.begin({ name: 'ana', record: record() }).ok, true);
});

test('a failed commit keeps an identical transcript that was already in place', () => {
  const { root, claudeProjects } = mkRoots();
  const failing = {
    ...fs,
    renameSync(a, b) {
      if (b.includes('memory-loadlog')) throw new Error('EIO');
      return fs.renameSync(a, b);
    },
  };
  const target = path.join(claudeProjects, SLUG, `${SID}.jsonl`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, '{"t":1}\n');
  const imp = createSeatImport({ root, claudeProjects, reminders: stubReminders(), fs: failing });
  const { id } = imp.begin({ name: 'ana', record: record() });
  put(imp, id, 'transcript.jsonl', '{"t":1}\n');
  put(imp, id, 'loadlog.jsonl', '{"l":1}\n');

  assert.match(imp.commit({ id }).error, /^install failed/);
  assert.strictEqual(fs.readFileSync(target, 'utf8'), '{"t":1}\n');
  assert.strictEqual(fs.existsSync(path.join(root, 'sessions', 'ana')), false);
});

test('begin reaps a stale staging for the same name instead of refusing it as in progress', () => {
  const { root } = mkRoots();
  let clock = 1_000_000_000_000;
  const imp = createSeatImport({ root, claudeProjects: root, reminders: stubReminders(), fs, now: () => clock });
  const first = imp.begin({ name: 'ana', record: record() });
  assert.strictEqual(first.ok, true);
  clock += 61 * 60 * 1000;
  assert.strictEqual(imp.begin({ name: 'ana', record: record() }).ok, true);
  assert.strictEqual(fs.existsSync(path.join(root, 'import', first.id)), false);
});

test('begin reaps a fresh staging the byte cap marked failed instead of refusing it as in progress', () => {
  const { root } = mkRoots();
  const imp = createSeatImport({ root, claudeProjects: root, reminders: stubReminders(), fs, maxBytes: 4 });
  const first = imp.begin({ name: 'ana', record: record() });
  assert.strictEqual(put(imp, first.id, 'transcript.jsonl', '0123456789').error, 'import exceeds the 4 byte cap');
  assert.strictEqual(imp.begin({ name: 'ana', record: record() }).ok, true);
  assert.strictEqual(fs.existsSync(path.join(root, 'import', first.id)), false);
});

test('a transcript copy that fails leaves no .import- temp file in the project dir', () => {
  const { root, claudeProjects } = mkRoots();
  const failing = {
    ...fs,
    copyFileSync(a, b) {
      fs.writeFileSync(b, 'partial');
      const e = new Error('ENOSPC: no space left on device');
      e.code = 'ENOSPC';
      throw e;
    },
  };
  const imp = createSeatImport({ root, claudeProjects, reminders: stubReminders(), fs: failing });
  const { id } = imp.begin({ name: 'ana', record: record() });
  put(imp, id, 'transcript.jsonl', '{"t":1}\n');

  assert.strictEqual(imp.commit({ id }).ok, false);
  assert.deepStrictEqual(fs.readdirSync(path.join(claudeProjects, SLUG)).filter((f) => f.includes('.import-')), []);
});

test('begin refuses a far cwd that reaches a refuseUnder root through a symlink', () => {
  const { root, claudeProjects } = mkRoots();
  const guarded = mkTmpRoot('clodex-seatimp-home-');
  const imp = createSeatImport({ root, claudeProjects, reminders: stubReminders(), fs, refuseUnder: [guarded] });
  const linkParent = mkTmpRoot('clodex-seatimp-far-');
  fs.symlinkSync(guarded, path.join(linkParent, 'l'));

  assert.match(imp.begin({ name: 'ana', record: record({ cwd: path.join(linkParent, 'l', 'proj') }) }).error,
    /inside Clodex's own data/);
  assert.strictEqual(imp.begin({ name: 'ana', record: record({ cwd: path.join(linkParent, 'proj') }) }).ok, true);
});
