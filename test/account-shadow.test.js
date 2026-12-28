'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { createAccountShadow, sanitizeAccountAuto, planAccountAuto, MODE_REFUSED } = require('../account-shadow');
const { createSessionManager } = require('../session-manager');
const { createAccounts, ACCOUNT_UNREADABLE } = require('../accounts');
const { registerIpcHandlers } = require('../ipc-handlers');
const { initStores } = require('../stores');
const { QuotaStore } = require('../wire/quota');
const ticketsMod = require('../tickets-store');
const registry = require('../intent-registry');
const { intentEnabled } = require('../intent-catalog');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');

const NOW_MS = 1787000000000;
const NOW = NOW_MS / 1000;
const HOUR = 3600;
const DAY = 86400;
const P = 'anthropic-ratelimit-unified-';
const SESSION_ENV_ARG = 18;
const row = (label, more = {}) => ({ label, email: `${label}@example.com`, configDir: `/acct/${label}`, plan: 'max', apiKey: false, ...more });
const ACCOUNTS = [row('default'), row('blue'), row('green'), row('keyed', { apiKey: true })];

function headersOf({ org, windows = {}, status = 'allowed' }) {
  const h = { [`${P}status`]: status, 'anthropic-organization-id': org };
  for (const [key, [used, reset, st = 'allowed']] of Object.entries(windows)) {
    h[`${P}${key}-utilization`] = String(used);
    h[`${P}${key}-reset`] = String(reset);
    h[`${P}${key}-status`] = st;
  }
  return h;
}

function reads(store, label, org, windows, { at = NOW - 60, status } = {}) {
  store.note(headersOf({ org, windows, status }), { status: 200, now: at, account: label });
}

function twoLogins(store, base = NOW) {
  reads(store, 'default', 'org-one-secret', { '7d': [0.5, base + 5 * DAY] }, { at: base - 60 });
  reads(store, 'blue', 'org-two-secret', { '7d': [0.3, base + DAY], '7d_oi': [0.2, base + DAY] }, { at: base - 60 });
}

function rig({ mode = 'shadow', pool = ['default', 'blue'], root = mkTmpRoot('clodex-shadow-'), store = new QuotaStore(), fsImpl = fs, accounts = ACCOUNTS, known = null } = {}) {
  const setting = { mode, pool };
  const logged = [];
  const w = { root, store, setting, logged, clock: NOW_MS, known: known || { has: () => true }, listed: 0, file: path.join(root, 'account-shadow.jsonl') };
  w.shadow = createAccountShadow({
    fs: fsImpl, path, dir: root, log: { warn: (...a) => logged.push(a.join(' ')) },
    getSetting: () => setting,
    getAccounts: () => ({ listStrict: () => { w.listed += 1; return accounts; } }),
    getReadings: () => store.snapshotAll(w.clock / 1000),
    isKnownSeat: (seat) => w.known.has(seat),
    now: () => w.clock,
  });
  w.mint = (seat, extraArgs = ['--model', 'opus']) => {
    const d = w.shadow.decide({ extraArgs, env: null });
    w.shadow.start(d, { team: 'crew', role: 'hand', ticket: 't1', seat });
    return d;
  };
  w.rows = () => (fs.existsSync(w.file) ? fs.readFileSync(w.file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return w;
}

function storesIn(prefix) {
  const root = mkTmpRoot(prefix);
  return initStores(path.join(root, 'ud'), { registryDir: path.join(root, 'reg') });
}

const ZERO = { decisions: 0, wouldDiffer: 0, noneEligible: 0, unknownCandidate: 0, error: 0, actualRefused: 0, wouldPickRefused: 0 };

test('one decision, the whole line as a literal, in a file only the owner reads', () => {
  const w = rig();
  twoLogins(w.store);
  w.mint('crew-hand-1', ['--model', 'claude-fable-5']);
  assert.deepStrictEqual(w.rows(), [{
    kind: 'decision', at: NOW_MS, team: 'crew', role: 'hand', ticket: 't1', seat: 'crew-hand-1',
    family: 'fable', actual: 'default', wouldPick: 'blue', differs: true, reason: 'only-eligible',
    candidates: [
      { label: 'default', state: 'unknown', why: 'no-family-meter', used: {}, weekResetH: null },
      { label: 'blue', state: 'eligible', why: 'has-room', used: { '7d': 30, '7d_oi': 20 }, weekResetH: 24 },
    ],
  }]);
  assert.strictEqual(fs.statSync(w.file).mode & 0o777, 0o600);
  assert.deepStrictEqual(w.shadow.counts(), { ...ZERO, decisions: 1, wouldDiffer: 1, unknownCandidate: 1 });
});

test('the record and the log hold no id, e-mail or path', () => {
  const w = rig();
  twoLogins(w.store);
  w.mint('s1');
  w.store.note({}, { status: 429, now: NOW + 5, account: 'blue' });
  w.shadow.observe({ account: 'blue', status: 429 });
  w.shadow.end('s1');
  fs.chmodSync(w.root, 0o700);
  const bad = rig({ root: path.join(w.root, 'gone') });
  bad.mint('s2');
  const text = fs.readFileSync(w.file, 'utf8');
  assert.ok(text.split('\n').length > 2 && bad.logged.length > 0, 'ENTER: two lines and a log line');
  for (const s of [text, bad.logged.join('\n')]) assert.doesNotMatch(s, /secret|org-|@|\/acct|\//);
});

test('off: no line, no file, and the accounts are not even listed', () => {
  const w = rig({ mode: 'off' });
  twoLogins(w.store);
  assert.strictEqual(w.mint('s1'), null);
  w.shadow.observe({ account: 'default', status: 429 });
  w.shadow.end('s1');
  assert.deepStrictEqual([fs.readdirSync(w.root), w.listed, w.shadow.counts()], [[], 0, ZERO]);
  w.setting.mode = 'on';
  assert.strictEqual(w.mint('s2'), null);
  w.setting.mode = 'shadow';
  assert.strictEqual(w.mint('s3').wouldPick, 'default', 'ENTER: the same rig decides in shadow');
});

test('a login that got an API key after it was put in the pool is no candidate', () => {
  const w = rig({ pool: ['keyed', 'gone', 'blue'] });
  twoLogins(w.store);
  reads(w.store, 'keyed', 'org-three', { '7d': [0.01, NOW + HOUR] });
  assert.deepStrictEqual(w.mint('s1').candidates.map((c) => c.label), ['blue']);
});

test('a burst: ten mints in one tick move on when the reserve reaches the margin, and an ended seat gives its place back', () => {
  const w = rig();
  reads(w.store, 'default', 'org-one', { '7d': [0.93, NOW + DAY] });
  reads(w.store, 'blue', 'org-two', { '7d': [0.3, NOW + 5 * DAY] });
  const picks = Array.from({ length: 10 }, (_, i) => w.mint(`s${i}`).wouldPick);
  assert.deepStrictEqual(picks, ['default', 'default', 'default', 'default', 'blue', 'blue', 'blue', 'blue', 'blue', 'blue']);
  w.shadow.end('s0');
  assert.strictEqual(w.mint('s10').wouldPick, 'default');
  assert.strictEqual(w.mint('s11').wouldPick, 'blue');
  w.known = new Set(['s2', 's3', 's10']);
  assert.strictEqual(w.mint('s12').wouldPick, 'default', 'a seat Clodex no longer knows holds no place');
});

test('a seat minted again under its name ends the first record and is counted once', () => {
  const w = rig();
  reads(w.store, 'default', 'org-one', { '7d': [0.93, NOW + DAY] });
  reads(w.store, 'blue', 'org-two', { '7d': [0.3, NOW + 5 * DAY] });
  const picks = Array.from({ length: 6 }, () => w.mint('same').wouldPick);
  assert.deepStrictEqual(picks, Array(6).fill('default'));
  assert.deepStrictEqual(w.rows().slice(0, 3).map((r) => r.kind), ['decision', 'end', 'decision']);
});

test('two labels of one subscription: another label for the same login is no difference', () => {
  const w = rig({ pool: ['blue'] });
  reads(w.store, 'default', 'org-one', { '7d': [0.5, NOW + DAY] });
  reads(w.store, 'blue', 'org-one', { '7d': [0.5, NOW + DAY] });
  const d = w.mint('s1');
  assert.deepStrictEqual([d.wouldPick, d.differs], ['blue', false]);
});

test('the end line: what was refused while the seat ran, and the used percent of both logins', () => {
  const w = rig({ pool: ['blue'] });
  twoLogins(w.store);
  w.mint('s1');
  w.clock += 1000;
  w.shadow.observe({ account: 'green', status: 429 });
  w.shadow.observe({ account: 'blue', status: 200 });
  reads(w.store, 'default', 'org-one-secret', { '7d': [0.61, NOW + 5 * DAY, 'rejected'] }, { at: NOW + 1 });
  w.shadow.observe({ account: 'default', status: 200 });
  reads(w.store, 'default', 'org-one-secret', { '7d': [0.62, NOW + 5 * DAY] }, { at: NOW + 1 });
  w.shadow.end('s1');
  assert.deepStrictEqual(w.rows()[1], {
    kind: 'end', at: NOW_MS + 1000, team: 'crew', role: 'hand', ticket: 't1', seat: 's1', actual: 'default', wouldPick: 'blue',
    actualRefused: true, wouldPickRefused: false, actualUsed: { '7d': 62 }, wouldPickUsed: { '7d': 30 },
  });
  assert.deepStrictEqual(w.shadow.counts(), { ...ZERO, decisions: 1, wouldDiffer: 1, actualRefused: 1 });
  w.shadow.end('s1');
  assert.strictEqual(w.rows().length, 2, 'a seat ends once');
});

test('a 429 counts for every label of the refused subscription; a passed reset gives unknown, not a number', () => {
  const w = rig({ pool: ['blue'] });
  twoLogins(w.store);
  reads(w.store, 'green', 'org-two-secret', { '7d': [0.3, NOW + DAY] });
  w.mint('s1');
  w.shadow.observe({ account: 'green', status: 429 });
  w.clock += 2 * DAY * 1000;
  w.shadow.end('s1');
  const end = w.rows()[1];
  assert.deepStrictEqual([end.actualRefused, end.wouldPickRefused, end.actualUsed, end.wouldPickUsed], [false, true, 'unknown', 'unknown']);
});

for (const [name, via, file] of [
  ['the login itself', 'default', (w) => {
    reads(w.store, 'default', 'org-one-secret', { '7d': [0.5, NOW + 5 * DAY], '5h': [1, NOW + HOUR, 'rejected'] }, { at: NOW - 60 });
  }],
  ['another label of the login', 'green', (w) => {
    reads(w.store, 'green', 'org-one-secret', { '7d': [0.5, NOW + 5 * DAY], '5h': [1, NOW + HOUR, 'rejected'] }, { at: NOW - 120 });
    reads(w.store, 'default', 'org-one-secret', { '7d': [0.5, NOW + 5 * DAY] }, { at: NOW - 60 });
  }],
]) {
  test(`a rejected reading from before the mint is no refusal of this seat: ${name}`, () => {
    const w = rig({ pool: ['blue'] });
    twoLogins(w.store);
    w.clock = (NOW - 180) * 1000;
    w.mint('early');
    w.clock = NOW_MS;
    file(w);
    w.mint('late');
    w.shadow.observe({ account: via, status: 200 });
    w.shadow.end('early');
    w.shadow.end('late');
    const ends = w.rows().filter((r) => r.kind === 'end').map((r) => [r.seat, r.actualRefused]);
    assert.deepStrictEqual(ends, [['early', true], ['late', false]]);
  });
}

for (const [name, hours, reset, used] of [
  ['a reading seven hours old', 7, NOW + DAY, 'unknown'],
  ['a reset that passed an hour ago', 2, NOW + HOUR, 'unknown'],
  ['a reading two hours old before its reset', 2, NOW + DAY, { '7d': 50 }],
]) {
  test(`the used percent at the end: ${name}`, () => {
    const w = rig({ pool: ['default'] });
    reads(w.store, 'default', 'org-one', { '7d': [0.5, reset] });
    w.mint('s1');
    w.clock += hours * HOUR * 1000;
    w.shadow.end('s1');
    assert.deepStrictEqual(w.rows()[1].actualUsed, used);
  });
}

test('the used percent at the end leaves out a family week older than the age bound', () => {
  const w = rig({ pool: ['default'] });
  reads(w.store, 'default', 'org-one', { '7d': [0.5, NOW + DAY], '7d_oi': [0.2, NOW + DAY] }, { at: NOW - 7 * HOUR });
  reads(w.store, 'default', 'org-one', { '7d': [0.6, NOW + DAY] });
  w.mint('s1', ['--model', 'fable']);
  w.shadow.end('s1');
  assert.deepStrictEqual(w.rows()[1].actualUsed, { '7d': 60 });
});

test('the used percent at the end takes the family week from the login of the subscription that read it last', () => {
  const w = rig({ pool: ['default'] });
  reads(w.store, 'blue', 'org-one', { '7d': [0.5, NOW + DAY], '7d_oi': [0.4, NOW + DAY] }, { at: NOW - 600 });
  reads(w.store, 'default', 'org-one', { '7d': [0.6, NOW + DAY] });
  w.mint('s1', ['--model', 'fable']);
  w.shadow.end('s1');
  assert.deepStrictEqual(w.rows()[1].actualUsed, { '7d': 60, '7d_oi': 40 });
});

test('no pick: the end line says nothing about another login', () => {
  const w = rig({ pool: [] });
  twoLogins(w.store);
  assert.strictEqual(w.mint('s1').reason, 'no-pool');
  w.shadow.end('s1');
  const end = w.rows()[1];
  assert.deepStrictEqual([end.wouldPick, end.wouldPickRefused, end.wouldPickUsed], [null, null, null]);
});

test('after a restart the counts and the open seats come back from the record; a refusal nobody watched is unknown', () => {
  const w = rig();
  reads(w.store, 'default', 'org-one', { '7d': [0.93, NOW + DAY] });
  reads(w.store, 'blue', 'org-two', { '7d': [0.3, NOW + 5 * DAY] });
  for (const s of ['s0', 's1', 's2', 's3', 's4']) w.mint(s);
  w.shadow.observe({ account: 'blue', status: 429 });
  w.shadow.end('s4');
  const before = w.shadow.counts();
  assert.deepStrictEqual(before, { ...ZERO, decisions: 5, wouldDiffer: 1, wouldPickRefused: 1 });
  const again = rig({ root: w.root, store: w.store });
  assert.deepStrictEqual(again.shadow.counts(), before);
  assert.strictEqual(again.mint('s5').wouldPick, 'blue', 'the four open seats still hold their place');
  again.shadow.end('s0');
  assert.deepStrictEqual(again.rows().at(-1).actualRefused, 'unknown');
  again.store.note({}, { status: 429, now: NOW + 5, account: 'default' });
  again.shadow.end('s1');
  assert.strictEqual(again.rows().at(-1).actualRefused, true);
});

test('a seat that ends with the mode off gets no line', () => {
  const w = rig();
  twoLogins(w.store);
  w.mint('s1');
  w.setting.mode = 'off';
  w.shadow.end('s1');
  assert.deepStrictEqual(w.rows().map((r) => r.kind), ['decision']);
});

test('the mode turned off while a seat ran leaves its refusals unknown', () => {
  const w = rig();
  twoLogins(w.store);
  w.mint('s1');
  w.setting.mode = 'off';
  w.shadow.observe({ account: 'default', status: 200 });
  w.setting.mode = 'shadow';
  w.shadow.end('s1');
  assert.strictEqual(w.rows()[1].actualRefused, 'unknown');
});

test('the record keeps its newest 2,000 lines and its mode, and heals a cut last line', () => {
  const w = rig();
  twoLogins(w.store);
  const line = (n) => JSON.stringify({ kind: 'end', seat: `old-${n}`, actualRefused: true });
  fs.writeFileSync(w.file, `${Array.from({ length: 2005 }, (_, i) => line(i)).join('\n')}\n{"kind":"dec`, { mode: 0o644 });
  w.mint('s1');
  const rows = w.rows();
  assert.deepStrictEqual([rows.length, rows[0].seat, rows.at(-1).seat], [2000, 'old-6', 's1']);
  w.mint('s2');
  assert.deepStrictEqual([w.rows().length, w.rows()[0].seat, w.shadow.counts().actualRefused], [2000, 'old-7', 1998]);
  assert.strictEqual(fs.statSync(w.file).mode & 0o777, 0o600);
  assert.deepStrictEqual(fs.readdirSync(w.root), ['account-shadow.jsonl']);
});

test('a cut last line is dropped and does not spoil the next one', () => {
  const w = rig();
  twoLogins(w.store);
  fs.writeFileSync(w.file, '{"kind":"end","seat":"old"}\n{"kind":"dec');
  w.mint('s1');
  assert.deepStrictEqual(w.rows().map((r) => r.seat), ['old', 's1']);
});

test('a failing append is counted, the seat still holds its place, and the next line lands', () => {
  let down = true;
  const fsImpl = { ...fs, appendFileSync: (...a) => { if (down) throw Object.assign(new Error('no space /secret'), { code: 'ENOSPC' }); return fs.appendFileSync(...a); } };
  const w = rig({ fsImpl });
  reads(w.store, 'default', 'org-one', { '7d': [0.93, NOW + DAY] });
  reads(w.store, 'blue', 'org-two', { '7d': [0.3, NOW + 5 * DAY] });
  w.mint('s0');
  assert.deepStrictEqual([w.shadow.counts().error, w.shadow.counts().decisions, w.logged], [1, 0, ['accounts login shadow record: a decision failed (ENOSPC)']]);
  down = false;
  assert.deepStrictEqual(['s1', 's2', 's3', 's4'].map((s) => w.mint(s).wouldPick), ['default', 'default', 'default', 'blue']);
  assert.deepStrictEqual(w.rows().map((r) => r.seat), ['s1', 's2', 's3', 's4']);
});

test('a record that cannot be read is left alone and tried again', () => {
  let down = true;
  const fsImpl = { ...fs, readFileSync: (...a) => { if (down) throw Object.assign(new Error('x'), { code: 'EACCES' }); return fs.readFileSync(...a); } };
  const w = rig({ fsImpl });
  twoLogins(w.store);
  fs.writeFileSync(w.file, '{"kind":"end","seat":"old","actualRefused":true}\n');
  assert.strictEqual(w.mint('s1').reason, 'error');
  assert.deepStrictEqual(w.rows().map((r) => r.seat), ['old']);
  down = false;
  w.mint('s2');
  assert.deepStrictEqual(w.rows().map((r) => r.seat), ['old', 's2']);
});

test('the shadow module reaches no process and no network', () => {
  for (const file of ['account-shadow.js', 'account-chooser.js', 'quota-groups.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), /child_process|https?['"]|fetch\(|spawn|\.credentials/);
  }
});

test('the stored setting: anything but shadow reads as off, and the pool holds account labels only', () => {
  assert.deepStrictEqual(sanitizeAccountAuto(undefined), { mode: 'off', pool: [] });
  assert.deepStrictEqual(sanitizeAccountAuto({ mode: 'on', pool: ['blue', 'blue', 'a/b', 7, 'x@y.z'] }), { mode: 'off', pool: ['blue'] });
  assert.deepStrictEqual(sanitizeAccountAuto({ mode: 'shadow' }), { mode: 'shadow', pool: [] });
  const { uiSettings } = storesIn('clodex-shadow-ui-');
  assert.deepStrictEqual(uiSettings.get().accountAuto, { mode: 'off', pool: [] });
  assert.deepStrictEqual(uiSettings.set({ accountAuto: { mode: 'on', pool: ['blue'] } }).accountAuto, { mode: 'off', pool: ['blue'] });
  uiSettings.set({ accountAuto: { mode: 'shadow', pool: ['blue'] } });
  assert.deepStrictEqual(uiSettings.set({ theme: 'midnight' }).accountAuto, { mode: 'shadow', pool: ['blue'] });
});

test('planAccountAuto: a dropped label comes back with its reason, and a patch without a pool keeps it', () => {
  const cur = { mode: 'off', pool: ['blue'] };
  assert.deepStrictEqual(planAccountAuto({ mode: 'shadow', pool: ['default', 'keyed', 'gone', 'green'] }, cur, ACCOUNTS), {
    ok: true,
    value: { mode: 'shadow', pool: ['default', 'green'] },
    dropped: [{ label: 'keyed', why: 'has an API key' }, { label: 'gone', why: 'not a registered account' }],
  });
  assert.deepStrictEqual(planAccountAuto({ mode: 'shadow' }, cur, ACCOUNTS), { ok: true, value: { mode: 'shadow', pool: ['blue'] }, dropped: [] });
  for (const sent of [{ mode: 'on' }, { mode: 'On' }, { mode: null }, null, 'shadow', ['shadow']]) {
    assert.deepStrictEqual(planAccountAuto(sent, cur, ACCOUNTS), { ok: false, error: MODE_REFUSED });
  }
});

function ipc(caller, accounts = { list: () => ACCOUNTS, listStrict: () => ACCOUNTS }) {
  const { uiSettings, agentDefaults } = storesIn('clodex-shadow-ipc-');
  const handlers = new Map();
  const counts = { ...ZERO, decisions: 3 };
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn), on: (ch, fn) => handlers.set(ch, fn),
    uiSettings, agentDefaults, ...caller,
    accounts, enableAccounts: true,
    manager: { _broadcast() {}, accountShadow: () => ({ counts: () => counts }) },
    wirescope: { autoStartWanted: () => false, stop() {} },
    log: { info() {}, warn() {}, error() {} }, hasRemoteToken: () => false,
    syncTerminalReports() {}, rebuildAllStatusScripts() {}, syncRemoteServer() {}, syncPeerManager() {},
  });
  return { set: (p) => handlers.get('settings:set')({}, p), list: () => handlers.get('accounts:list')({}), stored: () => uiSettings.get() };
}

const DESKTOP = { surfaceOfSender: () => 'desktop' };
const WEB_WRITES = { surfaceOfSender: () => 'web', terminalWriteOfSender: () => true };
const SENT = { mode: 'shadow', pool: ['default', 'keyed', 'blue'] };

for (const [who, caller] of [['the desktop app', DESKTOP], ['a web page that may write to terminals', WEB_WRITES]]) {
  test(`settings:set from ${who} stores the mode and the pool, and names the label it dropped`, () => {
    const f = ipc(caller);
    const reply = f.set({ accountAuto: SENT });
    assert.deepStrictEqual(reply.accountAutoDropped, [{ label: 'keyed', why: 'has an API key' }]);
    assert.deepStrictEqual(reply.accountAuto, { mode: 'shadow', pool: ['default', 'blue'] });
    assert.deepStrictEqual(f.stored().accountAuto, { mode: 'shadow', pool: ['default', 'blue'] });
    assert.deepStrictEqual(f.set({ sidebarWidth: 300, accountAuto: { mode: 'on' } }), { ok: false, error: MODE_REFUSED });
    assert.deepStrictEqual([f.stored().accountAuto.mode, f.stored().sidebarWidth], ['shadow', 220]);
    assert.deepStrictEqual(f.list().auto, { mode: 'shadow', pool: ['default', 'blue'], counts: { ...ZERO, decisions: 3 } });
  });
}

for (const [who, caller] of [
  ['a web page that may not write to terminals', { surfaceOfSender: () => 'web', terminalWriteOfSender: () => false }],
  ['the phone surface', { surfaceOfSender: () => 'phone' }],
  ['a caller with no surface', {}],
]) {
  test(`settings:set from ${who}: the login choice is taken out of the patch, and accounts:list has no counts`, () => {
    const f = ipc(caller);
    const reply = f.set({ sidebarWidth: 321, accountAuto: SENT });
    assert.strictEqual(f.stored().sidebarWidth, 321, 'ENTER: the rest of the patch landed');
    assert.deepStrictEqual([f.stored().accountAuto, 'accountAutoDropped' in reply], [{ mode: 'off', pool: [] }, false]);
    assert.deepStrictEqual(Object.keys(f.list()), ['ok', 'accounts']);
  });
}

const ENV = { CLODEX_DISABLE_IPC_PROMPT: '1' };
const HAND = { name: 'clodex-team-hand', type: 'claude', systemPromptFile: 'clodex-team-hand', extraArgs: ['--model', 'opus'], env: ENV };
const REVIEWER = { name: 'clodex-team-reviewer', systemPromptFile: 'clodex-team-reviewer', intents: [], tools: ['Read'], env: ENV };

function board({ mode = 'shadow', handRole = {}, reviewerRole = {}, hand = HAND, reviewer = REVIEWER, accounts = ACCOUNTS, fsImpl = fs } = {}) {
  const home = mkTmpRoot('clodex-shadow-board-');
  const tstore = ticketsMod.createTicketsStore({ clodexHome: home });
  const roles = {
    lead: { brief: 'the lead', dispatch: 'standing' },
    hand: { brief: 'the hand', dispatch: 'spawn', template: 'clodex-team-hand', ...handRole },
    reviewer: { prompt: 'clodex-team-reviewer', brief: 'the reviewer', ...reviewerRole },
  };
  const teamsDir = path.join(home, 'teams');
  const team = { name: 'team', root: '/proj', lead: 'lead', watchdogMs: null, file: path.join(teamsDir, 'team', 'team.json'), roles };
  const store = [];
  const persistence = {
    list: () => store,
    get: (n) => store.find((e) => e.name === n) || (n === 'lead' ? { name: 'lead', extraArgs: [] } : null),
    upsert: (e) => { const i = store.findIndex((x) => x.name === e.name); if (i >= 0) store[i] = { ...store[i], ...e }; else store.push({ ...e }); },
    remove: (n) => { const i = store.findIndex((x) => x.name === n); if (i >= 0) store.splice(i, 1); },
    setWorktree() {}, setStripLevel() {}, setAutoCompact() {},
  };
  const created = [];
  const injected = [];
  const SessionManager = createSessionManager({
    knownSkillNames: () => [], getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({ accountAuto: { mode, pool: ['default', 'blue'] } }) }),
    getPersistence: () => persistence, getTemplates: () => ({ list: () => [hand, reviewer] }),
    getAccounts: () => ({ listStrict: () => (typeof accounts === 'function' ? accounts() : accounts), configDirFor: (l) => (ACCOUNTS.find((a) => a.label === l) || {}).configDir || null }),
    getUserDataPath: () => home, notifyOS() {}, intentEnabled, ...registry,
    fencedLines: require('../intent-scanner').fencedLines,
    fs: fsImpl, path, os: tmpHomeOs(), ensureDir() {},
    countPending: require('../pending-store').countPending, drainPending: require('../pending-store').drainPending,
    hasActivePending: require('../pending-store').hasActivePending, isDraftOpen: require('../proxy-util').isDraftOpen,
    spillToFile: () => '/tmp/spill-stub.txt', MSG_MAX_AGE: 1800, termAvailableFor: require('../drawer-avail').termAvailableFor,
    REGISTRY_DIR: home, AGENT_NAME_RE: /^[a-zA-Z0-9._-]{1,64}$/,
    log: { info() {}, warn() {}, error() {}, debug() {} },
    resolveTeam: (cwd) => (cwd && cwd.startsWith('/proj') ? team : null),
    findProjectRoot: (cwd) => (cwd && cwd.startsWith('/proj') ? '/proj' : null),
    teamsDir, refreshAppMenu() {},
  });
  const m = new SessionManager();
  m._injectText = (_s, text, opts) => { const out = opts && typeof opts.produce === 'function' ? opts.produce() : text; if (out) injected.push(out); };
  for (const k of ['_broadcast', '_sendToSession', '_deliverMessage', '_deliverPassive', '_deliverParkedActive']) m[k] = () => {};
  m._gatedDeliver = () => ({ queued: true });
  m._quotaStore = new QuotaStore();
  twoLogins(m._quotaStore, Date.now() / 1000);
  m.create = async (...args) => { created.push(args); m.sessions.set(args[0], { name: args[0], type: 'claude', agentType: 'claude', cwd: '/proj', pty: { pid: 1 }, activityState: 'idle' }); return { name: args[0] }; };
  const lead = { name: 'lead', type: 'claude', agentType: 'claude', cwd: '/proj', pty: { pid: 1 }, activityState: 'idle' };
  m.sessions.set('lead', lead);
  const settle = async () => { for (let i = 0; i < 4; i += 1) await new Promise((r) => setImmediate(r)); };
  return {
    m, created, injected, home, store, persistence,
    setMode: (next) => { mode = next; },
    rows: () => { try { return fs.readFileSync(path.join(home, 'account-shadow.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } },
    async ticket() {
      m._handleTask(lead, { type: 'task', sub: 'add', who: 'hand', id: null, body: 'build it' });
      const all = tstore.load('/proj');
      for (const x of all) if (!x.taskDir) x.taskDir = `tasks/${x.id}-fixture/SPEC.md`;
      tstore.save('/proj', all);
      m._handleTask(lead, { type: 'task', sub: 'start', who: null, id: 't1', body: '' });
      await settle();
    },
    async review() { m._handleTeamReview(lead, 'review the diff'); await settle(); },
  };
}

for (const kind of ['ticket', 'review']) {
  test(`a ${kind} seat: one line in shadow, none when off, and create() gets the same arguments`, async () => {
    const on = board();
    const off = board({ mode: 'off' });
    await on[kind]();
    await off[kind]();
    assert.strictEqual(on.created.length, 1, 'ENTER: the seat was made');
    assert.deepStrictEqual(on.created[0][SESSION_ENV_ARG], kind === 'ticket' ? { ...ENV, CLODEX_TICKET: 't1' } : ENV);
    assert.deepStrictEqual(on.created, off.created);
    assert.deepStrictEqual(off.rows(), []);
    const seat = on.created[0][0];
    assert.deepStrictEqual(on.rows().map((r) => [r.kind, r.team, r.role, r.ticket, r.seat, r.family, r.actual, r.wouldPick]), [
      ['decision', 'team', kind === 'ticket' ? 'hand' : 'reviewer', kind === 'ticket' ? 't1' : null, seat, kind === 'ticket' ? 'opus' : null, 'default', 'default'],
    ]);
    on.m.accountShadow().end(seat);
    assert.strictEqual(on.rows().at(-1).kind, 'end');
  });

  test(`a ${kind} seat whose role or template names an account is never looked at`, async () => {
    const dir = { env: { ...ENV, CLAUDE_CONFIG_DIR: '/acct/green' } };
    for (const over of [
      { handRole: { account: 'green' }, reviewerRole: { account: 'green' } },
      { handRole: { account: 'default' }, reviewerRole: { account: 'default' } },
      { hand: { ...HAND, ...dir }, reviewer: { ...REVIEWER, ...dir } },
    ]) {
      const f = board(over);
      let asked = 0;
      f.m._accountShadow = { decide: () => { asked += 1; return null; }, start() {}, end() {} };
      await f[kind]();
      assert.deepStrictEqual([f.created.length, asked], [1, 0]);
    }
  });

  test(`a ${kind} seat starts the same when the choice throws and when the line cannot be written`, async () => {
    const plain = board({ mode: 'off' });
    await plain[kind]();
    const thrown = board({ accounts: () => { throw new Error('EACCES /secret'); } });
    await thrown[kind]();
    assert.deepStrictEqual(thrown.created, plain.created);
    assert.deepStrictEqual(thrown.rows().map((r) => [r.reason, r.wouldPick, r.candidates]), [['error', null, []]]);
    assert.strictEqual(thrown.m.accountShadow().counts().error, 1);
    const full = board({ fsImpl: { ...fs, appendFileSync: () => { throw new Error('ENOSPC'); } } });
    await full[kind]();
    assert.deepStrictEqual(full.created, plain.created);
    assert.deepStrictEqual([full.rows(), full.m.accountShadow().counts().error], [[], 1]);
  });

  test(`a ${kind} seat that could not start gives its place back`, async () => {
    const f = board();
    f.m.create = async () => { throw new Error('no'); };
    await f[kind]();
    assert.deepStrictEqual(f.rows().map((r) => r.kind), ['decision', 'end']);
  });
}

test('a ticket seat of another CLI is not looked at', async () => {
  const f = board({ hand: { name: HAND.name, type: 'codex' } });
  await f.ticket();
  assert.deepStrictEqual([f.created.map((a) => a[1]), f.rows()], [['codex'], []]);
});

test('a refusal on the wire reaches the record of the seat that ran', async () => {
  const f = board();
  await f.ticket();
  const seat = f.created[0][0];
  f.m._noteQuotaResponse(f.m.quotaStore(), { agent: seat, status: 429, headers: {} });
  f.m.accountShadow().end(seat);
  assert.deepStrictEqual([f.rows()[1].actual, f.rows()[1].actualRefused], ['default', true]);
});

function unreadableAccounts() {
  const home = mkTmpRoot('clodex-shadow-noreg-');
  fs.mkdirSync(path.join(home, 'accounts.json'));
  return createAccounts({ clodexHome: home, claudeHome: path.join(home, 'claude') });
}

test('a pool write while the accounts registry cannot be read is refused and saves nothing (accountAutoPlan)', () => {
  let real = null;
  const f = ipc(DESKTOP, { list: () => (real ? real.list() : ACCOUNTS), listStrict: () => (real ? real.listStrict() : ACCOUNTS) });
  f.set({ accountAuto: { mode: 'shadow', pool: ['default', 'blue'] } });
  real = unreadableAccounts();
  assert.deepStrictEqual(real.list().map((a) => a.label), ['default'], 'ENTER: list() still answers');
  assert.deepStrictEqual(f.set({ accountAuto: { pool: ['default', 'blue', 'green'] } }), { ok: false, error: ACCOUNT_UNREADABLE });
  assert.deepStrictEqual(f.stored().accountAuto, { mode: 'shadow', pool: ['default', 'blue'] });
  f.set({ accountAuto: { mode: 'off' } });
  assert.deepStrictEqual(f.stored().accountAuto, { mode: 'off', pool: ['default', 'blue'] });
});

test('a mint while the accounts registry cannot be read records an error and makes the seat as before', async () => {
  const real = unreadableAccounts();
  const plain = board({ mode: 'off' });
  await plain.ticket();
  const f = board();
  f.m._accountShadow = createAccountShadow({
    fs, path, dir: f.home, log: { warn() {} },
    getSetting: () => ({ mode: 'shadow', pool: ['default', 'blue'] }),
    getAccounts: () => real, getReadings: () => f.m.quotaStore().snapshotAll(), isKnownSeat: () => true,
  });
  await f.ticket();
  assert.deepStrictEqual(f.created, plain.created);
  assert.deepStrictEqual(f.rows().map((r) => [r.reason, r.wouldPick, r.candidates]), [['error', null, []]]);
});

for (const [name, gone, lines] of [['a seat that crashed', { exitedAt: 1 }, ['decision', 'decision']], ['a seat with a live record', null, ['decision', 'decision', 'end']], ['a seat archived on a date', { archivedAt: 1 }, ['decision', 'decision']], ['a seat marked archived', { archived: true }, ['decision', 'decision']]]) {
  test(`off, then ${name}, then a restart in shadow: its place is ${gone ? 'given back' : 'held'}`, async () => {
    const f = board();
    await f.ticket();
    const seat = f.created[0][0];
    assert.ok(f.persistence.get(seat), 'ENTER: the seat has a record');
    f.setMode('off');
    f.m.sessions.delete(seat);
    if (gone) { f.persistence.upsert({ name: seat, ...gone }); f.m.accountShadow().end(seat); }
    f.m._accountShadow = null;
    f.setMode('shadow');
    const next = f.m.accountShadow().decide({ extraArgs: ['--model', 'opus'], env: null });
    f.m.accountShadow().start(next, { team: 'team', role: 'hand', seat: 'other' });
    f.m.accountShadow().end(seat);
    assert.deepStrictEqual(f.rows().map((r) => r.kind), lines);
  });
}
