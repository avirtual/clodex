'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { createEngine, sessionListNote } = require('./lib/engine-isolation');
const { initStores } = require('../stores');
const { mkTmpRoot } = require('./lib/tmp-roots');

const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const BACKUP_AT = Date.UTC(2026, 11, 24, 9, 5, 7);
const RESTORED = 'stores sessions.json was moved aside; recovered from .bak (launch snapshot)';
const INCOMPLETE = 'stores sessions.json was moved aside; .bak was read but the restored list could not be saved';
const LOST = 'stores sessions.json was moved aside; no usable .bak, no session was restored';
const BLOCKED = 'stores sessions.json was moved aside; .bak could not be read, saves are refused until it can be';
const BACKUP_REFUSED = 'stores sessions.json.bak could not be read (EACCES); saves to it are refused';
const SAVE_REFUSED = 'stores the session list could not be read or restored; changes are not saved until it can be';
const MOVED_AFTER = 'sessions.json.corrupt-2026-12-24T09-05-07-001Z';
const MOVED_BEFORE = 'sessions.json.corrupt-2026-12-24T09-05-06-999Z';
const UNDELIVERED = 'stores the note about the damaged sessions.json could not be delivered';

const rec = (name) => ({ name, type: 'claude', workspaceId: 'default' });
const turn = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 5; i++) await turn(); };

function world({ primary = '{ cut', backup = JSON.stringify([rec('from-bak')]) } = {}) {
  const userData = mkTmpRoot('session-list-ud-');
  const registryDir = mkTmpRoot('session-list-reg-');
  const file = path.join(userData, 'sessions.json');
  const bak = `${file}.bak`;
  if (primary !== null) fs.writeFileSync(file, primary);
  if (backup !== null) {
    fs.writeFileSync(bak, backup);
    fs.utimesSync(bak, new Date(BACKUP_AT), new Date(BACKUP_AT));
  }
  const lines = [];
  const atLine = [];
  const say = (tag, message) => {
    lines.push(`${tag} ${message}`);
    let now = null;
    try { now = JSON.parse(fs.readFileSync(file, 'utf-8')).map((e) => e.name); } catch {}
    atLine.push(now);
  };
  const open = () => initStores(userData, {
    log: { info: say, warn: say, error: say }, registryDir,
    resourcesDir: path.join(registryDir, '__no_seed__'),
    skillsResourcesDir: path.join(registryDir, '__no_seed_skills__'),
    envDefaultsFile: path.join(registryDir, '__no_env_defaults__.json'),
  }).persistence;
  const kept = () => fs.readdirSync(userData).filter((n) => n.startsWith('sessions.json.corrupt-')).sort();
  return { userData, registryDir, file, bak, lines, atLine, open, kept };
}

function failRestoreWrite(t, file) {
  const real = fs.renameSync;
  const m = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === file) throw Object.assign(new Error(`ENOSPC: no space left on device, rename '${from}' -> '${to}'`), { code: 'ENOSPC' });
    return real(from, to);
  });
  return () => m.mock.restore();
}

test('a restored list raises one event, after the list is back on disk, and later reads and a clean relaunch raise none', async () => {
  const w = world();
  const p = w.open();
  const events = [];
  p.setRecoveryListener((e) => events.push(e));
  assert.deepStrictEqual(p.list(), [rec('from-bak')]);
  assert.deepStrictEqual(events, [], 'nothing is handed over inside the read');
  await settle();
  const [kept] = w.kept();
  assert.deepStrictEqual(events, [{ kind: 'restored', kept, backupAt: BACKUP_AT }]);
  assert.deepStrictEqual(w.lines, [`stores sessions.json could not be parsed; moved aside to ${kept}`, RESTORED]);
  assert.deepStrictEqual(w.atLine, [null, ['from-bak']], 'the restored line comes after the write');

  for (let i = 0; i < 10; i++) p.list();
  await settle();
  const again = w.open();
  const later = [];
  again.setRecoveryListener((e) => later.push(e));
  assert.deepStrictEqual(again.list(), [rec('from-bak')]);
  await settle();
  assert.deepStrictEqual([events.length, later, w.kept()], [1, [], [kept]]);
});

test('a second damage raises a second event with the second kept name', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 27, 10, 0, 0) });
  const w = world();
  const p = w.open();
  const events = [];
  p.setRecoveryListener((e) => events.push(e));
  p.list();
  await settle();
  t.mock.timers.tick(60000);
  fs.writeFileSync(w.file, '{}');
  assert.deepStrictEqual(p.list(), [rec('from-bak')]);
  await settle();
  assert.deepStrictEqual(events, [
    { kind: 'restored', kept: 'sessions.json.corrupt-2026-12-27T10-00-00-000Z', backupAt: BACKUP_AT },
    { kind: 'restored', kept: 'sessions.json.corrupt-2026-12-27T10-01-00-000Z', backupAt: BACKUP_AT },
  ]);
  assert.deepStrictEqual(w.kept(), events.map((e) => e.kept));
});

for (const row of [
  { name: 'an object', backup: '{"a":1}', backupAt: BACKUP_AT },
  { name: 'not parseable', backup: '[{"name":', backupAt: BACKUP_AT },
  { name: 'only null rows', backup: '[null,null]', backupAt: BACKUP_AT },
  { name: 'missing', backup: null, backupAt: null },
]) {
  test(`a backup that is ${row.name} raises lost, once`, async () => {
    const w = world({ backup: row.backup });
    const p = w.open();
    const events = [];
    p.setRecoveryListener((e) => events.push(e));
    assert.deepStrictEqual(p.list(), []);
    p.list();
    await settle();
    assert.deepStrictEqual(events, [{ kind: 'lost', kept: w.kept()[0], backupAt: row.backupAt }]);
    assert.deepStrictEqual(w.lines.filter((l) => !l.includes('; moved aside to ')), [LOST]);
  });
}

for (const row of [
  { name: 'written before the damage', backupTime: BACKUP_AT },
  { name: 'dated after the damage', backupTime: Date.UTC(2099, 0, 1) },
]) {
  test(`a backup ${row.name} that cannot be read refuses every save, says so once, and is restored when it can be read`, { skip: isRoot && 'root reads a 000 file' }, async () => {
    const w = world();
    const bakText = fs.readFileSync(w.bak, 'utf-8');
    fs.utimesSync(w.bak, new Date(row.backupTime), new Date(row.backupTime));
    fs.chmodSync(w.bak, 0o000);
    const p = w.open();
    const events = [];
    p.setRecoveryListener((e) => events.push(e));
    try {
      for (let i = 0; i < 3; i++) {
        assert.deepStrictEqual(p.list(), []);
        p.upsert(rec('new'));
        assert.strictEqual(fs.existsSync(w.file), false, `save ${i} was refused`);
      }
      await settle();
    } finally {
      fs.chmodSync(w.bak, 0o600);
    }
    const [kept, ...more] = w.kept();
    assert.deepStrictEqual(more, []);
    assert.deepStrictEqual(events, [{ kind: 'blocked', kept, backupAt: row.backupTime }]);
    assert.deepStrictEqual(w.lines, [`stores sessions.json could not be parsed; moved aside to ${kept}`, BACKUP_REFUSED, BLOCKED, SAVE_REFUSED]);
    assert.strictEqual(fs.readFileSync(w.bak, 'utf-8'), bakText);

    assert.deepStrictEqual(p.list(), [rec('from-bak')]);
    await settle();
    assert.deepStrictEqual(events.slice(1), [{ kind: 'restored', kept, backupAt: row.backupTime }]);
    p.upsert(rec('new'));
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(w.file, 'utf-8')), [rec('from-bak'), rec('new')]);
    assert.strictEqual(fs.readFileSync(w.bak, 'utf-8'), bakText);
  });
}

test('two launches with a backup that cannot be read leave its bytes alone, and the third restores it', { skip: isRoot && 'root reads a 000 file' }, async () => {
  const w = world();
  const bakText = fs.readFileSync(w.bak, 'utf-8');
  const events = [];
  fs.chmodSync(w.bak, 0o000);
  try {
    for (let launch = 0; launch < 2; launch++) {
      const p = w.open();
      p.setRecoveryListener((e) => events.push([launch, e]));
      p.upsert(rec(`new${launch}`));
      p.upsert(rec(`more${launch}`));
      await settle();
      assert.strictEqual(fs.existsSync(w.file), false);
    }
  } finally {
    fs.chmodSync(w.bak, 0o600);
  }
  const kept = w.kept()[0];
  assert.deepStrictEqual(events, [
    [0, { kind: 'blocked', kept, backupAt: BACKUP_AT }],
    [1, { kind: 'blocked', kept, backupAt: BACKUP_AT }],
  ]);
  assert.strictEqual(fs.readFileSync(w.bak, 'utf-8'), bakText);
  assert.deepStrictEqual(w.open().list(), [rec('from-bak')]);
  assert.strictEqual(fs.readFileSync(w.bak, 'utf-8'), bakText);
});

for (const row of [
  { name: 'as old as its last save', copyAt: Date.UTC(2026, 11, 20) },
  { name: 'newer than the backup', copyAt: Date.UTC(2026, 11, 25) },
]) {
  test(`a missing list with a copy moved aside after the backup is restored, the copy ${row.name}`, async () => {
    const w = world({ primary: null });
    for (const name of [MOVED_BEFORE, MOVED_AFTER, 'sessions.json.corrupt-zz', 'sessions.json.bak.corrupt-2026-12-25T00-00-00-000Z']) {
      fs.writeFileSync(path.join(w.userData, name), '{ cut');
      fs.utimesSync(path.join(w.userData, name), new Date(row.copyAt), new Date(row.copyAt));
    }
    const p = w.open();
    const events = [];
    p.setRecoveryListener((e) => events.push(e));
    assert.deepStrictEqual(p.list(), [rec('from-bak')]);
    await settle();
    assert.deepStrictEqual(events, [{ kind: 'restored', kept: MOVED_AFTER, backupAt: BACKUP_AT }]);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(w.file, 'utf-8')), [rec('from-bak')]);
  });
}

for (const row of [
  { name: 'a backup and no damaged copy', world: { primary: null }, copy: null },
  { name: 'a copy moved aside before the backup was written', world: { primary: null }, copy: MOVED_BEFORE },
  { name: 'no backup', world: { primary: null, backup: null }, copy: null },
  { name: 'no backup and a damaged copy', world: { primary: null, backup: null }, copy: MOVED_AFTER },
]) {
  test(`a missing list with ${row.name} starts empty, silent and saving`, async () => {
    const w = world(row.world);
    if (row.copy) fs.writeFileSync(path.join(w.userData, row.copy), '{ cut');
    const p = w.open();
    const events = [];
    p.setRecoveryListener((e) => events.push(e));
    assert.deepStrictEqual(p.list(), []);
    p.upsert(rec('new'));
    await settle();
    assert.deepStrictEqual([events, w.lines], [[], []]);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(w.file, 'utf-8')), [rec('new')]);
  });
}

for (const row of [
  { name: 'its folder cannot be listed', method: 'readdirSync', at: (w) => w.userData, code: 'EMFILE' },
  { name: 'the date of the backup cannot be read', method: 'statSync', at: (w) => w.bak, code: 'EIO' },
]) {
  test(`a missing list after a damage refuses saves while ${row.name}, says the code once, and is restored after`, async (t) => {
    const w = world({ primary: null });
    fs.writeFileSync(path.join(w.userData, MOVED_AFTER), '{ cut');
    const bakText = fs.readFileSync(w.bak, 'utf-8');
    const p = w.open();
    const events = [];
    p.setRecoveryListener((e) => events.push(e));
    const real = fs[row.method];
    const m = t.mock.method(fs, row.method, (at, ...rest) => {
      if (at === row.at(w)) throw Object.assign(new Error(row.code), { code: row.code });
      return real(at, ...rest);
    });
    for (let i = 0; i < 2; i++) {
      p.upsert(rec('new'));
      assert.deepStrictEqual(p.list(), []);
    }
    await settle();
    m.mock.restore();
    assert.deepStrictEqual([fs.existsSync(w.file), fs.readFileSync(w.bak, 'utf-8'), events], [false, bakText, []]);
    assert.deepStrictEqual(w.lines, [`stores sessions.json is missing and its folder or .bak could not be checked (${row.code})`, SAVE_REFUSED]);
    assert.deepStrictEqual(p.list(), [rec('from-bak')]);
    await settle();
    assert.deepStrictEqual(events, [{ kind: 'restored', kept: MOVED_AFTER, backupAt: BACKUP_AT }]);
    assert.strictEqual(fs.readFileSync(w.bak, 'utf-8'), bakText);
  });
}

test('a list deleted by hand after a restore starts empty at the next launch', async () => {
  const w = world();
  const bakText = fs.readFileSync(w.bak, 'utf-8');
  assert.deepStrictEqual(w.open().list(), [rec('from-bak')]);
  fs.unlinkSync(w.file);
  const next = w.open();
  const events = [];
  next.setRecoveryListener((e) => events.push(e));
  assert.deepStrictEqual(next.list(), []);
  await settle();
  assert.deepStrictEqual(events, []);
  assert.strictEqual(fs.readFileSync(w.bak, 'utf-8'), bakText);
});

test('a list the next save brings back after a failed restore counts as recovered', async (t) => {
  const w = world();
  const p = w.open();
  const undo = failRestoreWrite(t, w.file);
  p.list();
  undo();
  p._save([rec('from-bak'), rec('new')]);
  assert.deepStrictEqual(p.list(), [rec('from-bak'), rec('new')]);
  fs.unlinkSync(w.file);
  assert.deepStrictEqual(w.open().list(), []);
});

test('a restored list that cannot be written raises incomplete once, and restored when the write succeeds', async (t) => {
  const w = world();
  const p = w.open();
  const events = [];
  p.setRecoveryListener((e) => events.push(e));
  const undo = failRestoreWrite(t, w.file);
  for (let i = 0; i < 6; i++) assert.deepStrictEqual(p.list(), [rec('from-bak')]);
  undo();
  await settle();
  const [kept] = w.kept();
  assert.deepStrictEqual(events, [{ kind: 'incomplete', kept, backupAt: BACKUP_AT }]);
  assert.deepStrictEqual(w.lines, [
    `stores sessions.json could not be parsed; moved aside to ${kept}`,
    'stores persistence save failed: ENOSPC',
    INCOMPLETE,
  ]);
  assert.deepStrictEqual(p.list(), [rec('from-bak')]);
  await settle();
  assert.deepStrictEqual(events.slice(1), [{ kind: 'restored', kept, backupAt: BACKUP_AT }]);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(w.file, 'utf-8')), [rec('from-bak')]);
});

test('rows that are not objects are dropped from a restored list and from a readable one', async () => {
  const rows = JSON.stringify([null, rec('from-bak'), 7, 'x', [1]]);
  const w = world({ backup: rows });
  const p = w.open();
  const events = [];
  p.setRecoveryListener((e) => events.push(e));
  assert.deepStrictEqual(p.list(), [rec('from-bak')]);
  await settle();
  assert.deepStrictEqual(events, [{ kind: 'restored', kept: w.kept()[0], backupAt: BACKUP_AT }]);
  fs.writeFileSync(w.file, rows);
  assert.deepStrictEqual(p.list(), [rec('from-bak')]);
});

test('a list of rows with no object among them is moved aside like any damaged list', async () => {
  const w = world({ primary: '[null]' });
  assert.deepStrictEqual(w.open().list(), [rec('from-bak')]);
  assert.deepStrictEqual(w.lines, [`stores sessions.json holds no session record; moved aside to ${w.kept()[0]}`, RESTORED]);
});

test('a listener that throws changes nothing in the read and costs one warning line', async () => {
  const w = world();
  const p = w.open();
  let calls = 0;
  p.setRecoveryListener(() => { calls += 1; throw new Error(`secret ${w.userData}`); });
  assert.deepStrictEqual(p.list(), [rec('from-bak')]);
  await settle();
  p.list();
  await settle();
  assert.strictEqual(calls, 1);
  assert.deepStrictEqual(w.lines.slice(1), [RESTORED, UNDELIVERED]);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(w.file, 'utf-8')), [rec('from-bak')]);
});

test('an event raised before the listener is set arrives once when it is set, and a listener may read the list', async () => {
  const w = world();
  const p = w.open();
  p.list();
  await settle();
  const events = [];
  p.setRecoveryListener((e) => { events.push([e.kind, p.list().map((s) => s.name)]); });
  assert.deepStrictEqual(events, []);
  await settle();
  assert.deepStrictEqual(events, [['restored', ['from-bak']]]);
});

test('a refused save of an unreadable session list is said in the app log', { skip: isRoot && 'root reads a 000 file' }, () => {
  const w = world({ primary: '[]' });
  fs.chmodSync(w.file, 0o000);
  try {
    w.open().upsert(rec('new'));
    assert.deepStrictEqual(w.lines, [
      'stores sessions.json could not be read (EACCES); saves to it are refused',
      'stores the session list could not be read or restored; changes are not saved until it can be',
    ]);
  } finally {
    fs.chmodSync(w.file, 0o600);
  }
});

test('the note of each kind, word for word', () => {
  const kept = 'sessions.json.corrupt-2026-12-27T10-00-00-000Z';
  const note = (body) => ({ from: 'Clodex (app)', author: 'host', kind: 'session-list', ask: false, workspaceId: null, body });
  assert.deepStrictEqual(sessionListNote({ kind: 'restored', kept, backupAt: BACKUP_AT }), note('The session list file was damaged and was restored from the last available backup (written 2026-12-24 09:05 UTC). Sessions created after that backup may be missing. Sessions removed after it may be back and may have started again: check the running sessions before you continue. The damaged file was kept as sessions.json.corrupt-2026-12-27T10-00-00-000Z.'));
  assert.deepStrictEqual(sessionListNote({ kind: 'restored', kept, backupAt: null }), note('The session list file was damaged and was restored from the last available backup. Sessions created after that backup may be missing. Sessions removed after it may be back and may have started again: check the running sessions before you continue. The damaged file was kept as sessions.json.corrupt-2026-12-27T10-00-00-000Z.'));
  assert.deepStrictEqual(sessionListNote({ kind: 'incomplete', kept, backupAt: BACKUP_AT }), note('The session list file was damaged. A backup was read, but the restored list could not be saved, so the session list may be incomplete or empty after the next start. The damaged file was kept as sessions.json.corrupt-2026-12-27T10-00-00-000Z.'));
  assert.deepStrictEqual(sessionListNote({ kind: 'lost', kept, backupAt: null }), note('The session list file was damaged and no usable backup was found, so no session was restored. The damaged file was kept as sessions.json.corrupt-2026-12-27T10-00-00-000Z.'));
  assert.deepStrictEqual(sessionListNote({ kind: 'blocked', kept, backupAt: BACKUP_AT }), note('The session list file was damaged, and its backup could not be read just now, so changes to sessions are not being saved. Clodex tries the backup again at every read and restores the list when it can. The damaged file was kept as sessions.json.corrupt-2026-12-27T10-00-00-000Z.'));
});

function openEngine(w) {
  const say = (tag, message) => w.lines.push(`${tag} ${message}`);
  return createEngine({
    userDataPath: w.userData,
    seams: { noSeed: true, registryDir: path.join(w.registryDir, 'home') },
    log: { info: say, warn: say, error: say },
  });
}

test('the engine writes one note to the inbox with no window and no page, and none at the next start', async () => {
  const w = world();
  const engine = openEngine(w);
  await settle();
  const notes = engine.stores.notifications.list();
  assert.strictEqual(notes.length, 1);
  const { id, createdAt } = notes[0];
  assert.deepStrictEqual(notes, [{
    id, from: 'Clodex (app)', workspaceId: null,
    body: `The session list file was damaged and was restored from the last available backup (written 2026-12-24 09:05 UTC). Sessions created after that backup may be missing. Sessions removed after it may be back and may have started again: check the running sessions before you continue. The damaged file was kept as ${w.kept()[0]}.`,
    createdAt, readAt: null, author: 'host', kind: 'session-list',
  }]);
  engine.shutdown();

  const next = openEngine(w);
  await settle();
  assert.deepStrictEqual(next.stores.notifications.list(), notes);
  next.shutdown();
});

test('an inbox that cannot be read costs one warning, not the start or the restored list', { skip: isRoot && 'root reads a 000 file' }, async () => {
  const w = world();
  const inbox = path.join(w.userData, 'notifications.json');
  fs.writeFileSync(inbox, '[]');
  fs.chmodSync(inbox, 0o000);
  try {
    const engine = openEngine(w);
    await settle();
    assert.deepStrictEqual(engine.stores.persistence.list().map((e) => e.name), ['from-bak']);
    assert.deepStrictEqual(w.lines.filter((l) => l === RESTORED || l === UNDELIVERED), [RESTORED, UNDELIVERED]);
    engine.shutdown();
  } finally {
    fs.chmodSync(inbox, 0o600);
  }
  assert.strictEqual(fs.readFileSync(inbox, 'utf-8'), '[]');
});
