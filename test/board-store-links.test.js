'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { createTicketsStore } = require('../tickets-store');
const { openAppend: coreAppend } = require('../ticket-files');
const viewer = require('../plugins/tickets-viewer/engine')._internals;
const { mkTmpRoot } = require('./lib/tmp-roots');

const KEY = 'p-1234abcd';
const VICTIM = '[{"id":"t2","state":"open"}]';
const NEVER = 'MARK-UNTOUCHED\n';
const mkfifo = (at) => cp.execFileSync('mkfifo', [at], { timeout: 30000, killSignal: 'SIGKILL' });
const row = (id, over = {}) => ({ id, state: 'open', title: 'made up', spec: 'made up', assignee: null, openedAt: 1, startedAt: null, ...over });

function coreWorld() {
  const logs = [];
  const root = mkTmpRoot('board-links-root-');
  const store = createTicketsStore({ clodexHome: mkTmpRoot('board-links-home-'), warn: (m) => logs.push(m) });
  const dir = path.dirname(store.ticketsPath(root));
  fs.mkdirSync(dir, { recursive: true });
  return { store, root, dir, logs, other: path.join(mkTmpRoot('board-links-other-'), 'other') };
}

function viewerWorld(t) {
  const logs = [];
  const home = mkTmpRoot('board-links-viewer-');
  const dir = path.join(home, 'projects', KEY);
  fs.mkdirSync(dir, { recursive: true });
  viewer.setClodexHomeForTest(home);
  viewer.setHostForTest({ paths: {}, log: { info() {}, error: (m) => logs.push(m) } });
  t.after(() => { viewer.setHostForTest(null); viewer.setClodexHomeForTest(null); });
  return { dir, logs, other: path.join(mkTmpRoot('board-links-other-'), 'other') };
}

const coreWriters = [
  ['save', 'tickets.json', (w) => w.store.save(w.root, [row('t1')]), (text) => JSON.parse(text)[0].id === 't1'],
  ['writeMeta', 'tickets-archive.meta.json', (w) => w.store.writeMeta(w.root, { maxId: 7 }), (text) => JSON.parse(text).maxId === 7],
];
const viewerClose = () => viewer.closeTicket({ project: KEY, id: 't2' }, 'cancelled');

const WRITERS = [
  ...coreWriters.map(([name, base, write, wrote]) => [`the store's ${name}`, base, () => coreWorld(), write, wrote]),
  ['the viewer\'s mutateBoard', 'tickets.json', viewerWorld, (w) => {
    const res = viewerClose();
    if (!res.ok) throw new Error(res.error);
  }, (text) => JSON.parse(text)[0].state === 'cancelled'],
];

for (const [name, base, world, write, wrote] of WRITERS) {
  for (const [kind, plant] of [['symbolic link', fs.symlinkSync], ['second hard link', fs.linkSync]]) {
    test(`${name}: a ${kind} at the final name is replaced by a regular file and the other file is not written`, (t) => {
      const w = world(t);
      const file = path.join(w.dir, base);
      fs.writeFileSync(w.other, VICTIM);
      plant(w.other, file);
      write(w);
      const st = fs.lstatSync(file);
      assert.deepStrictEqual([st.isFile(), st.nlink, st.mode & 0o777], [true, 1, 0o600]);
      assert.ok(wrote(fs.readFileSync(file, 'utf8')), 'ENTER: the write landed');
      assert.strictEqual(fs.readFileSync(w.other, 'utf8'), VICTIM);
      assert.deepStrictEqual(fs.readdirSync(w.dir), [base]);
    });
  }

  test(`${name}: a link planted at the old temporary name is not followed`, (t) => {
    const w = world(t);
    const file = path.join(w.dir, base);
    fs.writeFileSync(file, VICTIM);
    fs.writeFileSync(w.other, NEVER);
    t.mock.method(Date, 'now', () => 1700000000000);
    const planted = path.join(w.dir, `.${base}.tmp.${process.pid}.1700000000000`);
    fs.symlinkSync(w.other, planted);
    write(w);
    assert.ok(wrote(fs.readFileSync(file, 'utf8')), 'ENTER: the write landed');
    assert.strictEqual(fs.readFileSync(w.other, 'utf8'), NEVER);
    assert.ok(fs.lstatSync(planted).isSymbolicLink());
  });

  test(`${name}: a link at the temporary name it drew fails the write, and board and link stay as they were`, (t) => {
    const w = world(t);
    const file = path.join(w.dir, base);
    fs.writeFileSync(file, VICTIM);
    fs.writeFileSync(w.other, NEVER);
    t.mock.method(crypto, 'randomBytes', () => Buffer.from('aabbccddeeff', 'hex'));
    const planted = path.join(w.dir, `.${base}.${process.pid}.aabbccddeeff.tmp`);
    fs.symlinkSync(w.other, planted);
    assert.throws(() => write(w), /EEXIST/);
    assert.deepStrictEqual([fs.readFileSync(file, 'utf8'), fs.readFileSync(w.other, 'utf8')], [VICTIM, NEVER]);
    assert.ok(fs.lstatSync(planted).isSymbolicLink());
  });
}

const ARCHIVE = 'tickets-archive.jsonl';
const ARCHIVED = `${JSON.stringify({ op: 'archive', at: 'x', row: row('t1', { state: 'done', closedAt: 1 }) })}\n`;
const PLANTS = [
  ['a symbolic link', 'link', (other, file) => fs.symlinkSync(other, file)],
  ['a second hard link', 'hard-link', (other, file) => fs.linkSync(other, file)],
  ['a FIFO', 'not-regular', (other, file) => mkfifo(file)],
];

for (const [name, reason, plant] of PLANTS) {
  test(`the store's archive append refuses ${name} with one log line and writes nothing`, () => {
    const w = coreWorld();
    fs.writeFileSync(w.other, ARCHIVED);
    plant(w.other, path.join(w.dir, ARCHIVE));
    for (const act of [() => w.store.appendArchive(w.root, [row('t2')]), () => w.store.appendRestore(w.root, 't1')]) {
      w.logs.length = 0;
      assert.throws(act, (e) => e.refused === reason && e.message === `refused (${reason}): ${ARCHIVE}`);
      assert.deepStrictEqual(w.logs, [`ticket file refused (${reason}): ${ARCHIVE}`]);
      assert.strictEqual(fs.readFileSync(w.other, 'utf8'), ARCHIVED);
    }
  });
}

for (const [name, reason, plant] of PLANTS.slice(0, 2)) {
  test(`restore and the archive pass at ${name} throw before the board is saved`, () => {
    const w = coreWorld();
    fs.writeFileSync(w.other, ARCHIVED);
    plant(w.other, path.join(w.dir, ARCHIVE));
    w.store.save(w.root, [row('t2', { state: 'cancelled', closedAt: 1 })]);
    const before = fs.readFileSync(w.store.ticketsPath(w.root), 'utf8');
    assert.strictEqual(w.store.archivedOffBoard(w.root, []).size, 1, 'ENTER: the archive has a row to restore');
    for (const act of [() => w.store.restore(w.root, 't1'), () => w.store.archiveOldTickets(w.root)]) {
      assert.throws(act, (e) => e.refused === reason);
      assert.strictEqual(fs.readFileSync(w.store.ticketsPath(w.root), 'utf8'), before);
      assert.strictEqual(fs.readFileSync(w.other, 'utf8'), ARCHIVED);
      assert.strictEqual(fs.existsSync(w.store.metaPath(w.root)), false);
    }
  });

  test(`the viewer's edit of an archived ticket at ${name} is an error, one log line and an unchanged board`, (t) => {
    const w = viewerWorld(t);
    fs.writeFileSync(w.other, ARCHIVED);
    plant(w.other, path.join(w.dir, ARCHIVE));
    fs.writeFileSync(path.join(w.dir, 'tickets.json'), VICTIM);
    const res = viewer.editSpec({ project: KEY, id: 't1', spec: 'made up again' });
    assert.deepStrictEqual(res, { ok: false, error: `could not restore "t1" from ${ARCHIVE} (refused (${reason}))` });
    assert.deepStrictEqual(w.logs, [`ticket file refused (${reason}): ${ARCHIVE}`]);
    assert.strictEqual(fs.readFileSync(path.join(w.dir, 'tickets.json'), 'utf8'), VICTIM);
    assert.strictEqual(fs.readFileSync(w.other, 'utf8'), ARCHIVED);
  });
}

test('the viewer\'s openAppend answers as core\'s does for every kind of file at the name', () => {
  const kinds = [
    ['nothing', () => {}, 'fd'],
    ['a regular file', (other, file) => fs.writeFileSync(file, 'x\n'), 'fd'],
    ['a dangling link', (other, file) => fs.symlinkSync(`${other}-none`, file), 'link'],
    ['a folder', (other, file) => fs.mkdirSync(file), 'EISDIR'],
    ...PLANTS.map(([name, reason, plant]) => [name, plant, reason]),
  ];
  const dir = mkTmpRoot('board-links-append-');
  const answer = (open, file, opts) => {
    try {
      const got = open(file, opts);
      if (got.fd === undefined) return got.refused;
      fs.writeSync(got.fd, 'y\n');
      const { mode } = fs.fstatSync(got.fd);
      fs.closeSync(got.fd);
      return ['fd', mode & 0o777];
    } catch (e) { return e.code; }
  };
  kinds.forEach(([name, plant, want], i) => {
    for (const opts of [undefined, { read: true, mode: 0o644 }]) {
      const got = [['viewer', viewer.openAppend], ['core', (f, o) => coreAppend({ fs }, f, o)]].map(([side, open]) => {
        const at = path.join(dir, `${side}-${i}-${opts ? 1 : 0}`);
        fs.writeFileSync(`${at}-other`, 'x\n');
        plant(`${at}-other`, at);
        const out = answer(open, at, opts);
        assert.strictEqual(fs.readFileSync(`${at}-other`, 'utf8'), 'x\n', name);
        return out;
      });
      assert.deepStrictEqual(got[0], got[1], name);
      assert.strictEqual(Array.isArray(got[0]) ? got[0][0] : got[0], want, name);
    }
  });
});
