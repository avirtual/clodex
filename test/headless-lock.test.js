'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const {
  acquireLock, releaseLock, parseStatStartTime, processIdentity, processCmdline, usableIdentity,
} = require('../headless-lock');
const { skipWithoutPs } = require('./lib/seat-sandbox');

const FILE = '/data/headless.pid';
const OWN = 4242;

function memFs(initial) {
  const files = new Map(initial == null ? [] : [[FILE, initial]]);
  return {
    files,
    readFileSync(p) {
      if (!files.has(p)) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; }
      return files.get(p);
    },
    writeFileSync(p, s) { files.set(p, String(s)); },
    unlinkSync(p) { files.delete(p); },
  };
}

function errno(code) { const e = new Error(code); e.code = code; return e; }

function run({ content, alive = {}, ids = {}, cmds = {}, platform = 'linux' }) {
  const fs = memFs(content);
  const verdict = acquireLock({
    fs,
    file: FILE,
    ownPid: OWN,
    platform,
    probe: (pid) => { if (alive[pid] === 'EPERM') throw errno('EPERM'); if (!alive[pid]) throw errno('ESRCH'); },
    identity: (pid) => (pid in ids ? ids[pid] : null),
    cmdline: (pid) => (pid in cmds ? cmds[pid] : null),
  });
  const after = fs.files.has(FILE) ? fs.files.get(FILE) : null;
  return { verdict, after };
}

const OWN_ID = 'boot-b:9001';
const REFUSED_796 = { action: 'refuse', pid: 796 };

test('debian: old-format 796, pid 796 alive as `/usr/sbin/cron -f` — takes over', () => {
  const { verdict, after } = run({
    content: '796\n', alive: { 796: true }, cmds: { 796: '/usr/sbin/cron -f' }, ids: { [OWN]: OWN_ID },
  });
  assert.deepStrictEqual(verdict, { action: 'take', reason: 'reused', pid: 796 });
  assert.strictEqual(after, '4242\nboot-b:9001');
});

test('old-format file whose pid is a live `node headless-main.js` — refuses', () => {
  const { verdict, after } = run({
    content: '796', alive: { 796: true }, cmds: { 796: 'node headless-main.js' }, ids: { [OWN]: OWN_ID },
  });
  assert.deepStrictEqual(verdict, REFUSED_796);
  assert.strictEqual(after, '796');
});

test('old-format file, live pid, command line unreadable — refuses', () => {
  const { verdict, after } = run({ content: '796', alive: { 796: true }, ids: { [OWN]: OWN_ID } });
  assert.deepStrictEqual(verdict, REFUSED_796);
  assert.strictEqual(after, '796');
});

test('old-format file, pid gone (ESRCH) — takes over as dead', () => {
  const { verdict, after } = run({ content: '796', cmds: { 796: '/usr/sbin/cron -f' }, ids: { [OWN]: OWN_ID } });
  assert.deepStrictEqual(verdict, { action: 'take', reason: 'dead', pid: 796 });
  assert.strictEqual(after, '4242\nboot-b:9001');
});

test('new-format, pid gone (ESRCH) — takes over as dead', () => {
  const { verdict, after } = run({
    content: '796\nboot-a:1200', ids: { 796: 'boot-b:55', [OWN]: OWN_ID },
  });
  assert.deepStrictEqual(verdict, { action: 'take', reason: 'dead', pid: 796 });
  assert.strictEqual(after, '4242\nboot-b:9001');
});

test('new-format, live pid with a different identity — takes over as reused', () => {
  const { verdict, after } = run({
    content: '796\nboot-a:1200', alive: { 796: true }, ids: { 796: 'boot-b:55', [OWN]: OWN_ID },
  });
  assert.deepStrictEqual(verdict, { action: 'take', reason: 'reused', pid: 796 });
  assert.strictEqual(after, '4242\nboot-b:9001');
});

test('new-format, live pid with a different identity behind EPERM — takes over as reused', () => {
  const { verdict, after } = run({
    content: '796\nboot-a:1200', alive: { 796: 'EPERM' }, ids: { 796: 'boot-b:55', [OWN]: OWN_ID },
  });
  assert.deepStrictEqual(verdict, { action: 'take', reason: 'reused', pid: 796 });
  assert.strictEqual(after, '4242\nboot-b:9001');
});

test('new-format with equal identity — refuses', () => {
  const content = '796\nboot-a:1200';
  const { verdict, after } = run({
    content, alive: { 796: true }, cmds: { 796: '/usr/sbin/cron -f' }, ids: { 796: 'boot-a:1200', [OWN]: OWN_ID },
  });
  assert.deepStrictEqual(verdict, REFUSED_796);
  assert.strictEqual(after, '796\nboot-a:1200');
});

test('new-format, identity reader returns null for the live holder — refuses', () => {
  const content = '796\nboot-a:1200';
  const { verdict, after } = run({
    content, alive: { 796: true }, cmds: { 796: '/usr/sbin/cron -f' }, ids: { 796: null, [OWN]: OWN_ID },
  });
  assert.deepStrictEqual(verdict, REFUSED_796);
  assert.strictEqual(after, '796\nboot-a:1200');
});

test('compatibility: what the new writer produces still parses to the pid under the 5.228.0 reader', () => {
  const { after } = run({ content: null, ids: { [OWN]: OWN_ID } });
  assert.strictEqual(after, '4242\nboot-b:9001');
  assert.strictEqual(parseInt(String(after).trim(), 10), 4242);
});

test('an own identity containing a newline or carriage return is written as a bare pid', () => {
  for (const id of ['boot-b\n9001', 'boot-b\r9001']) {
    const { after } = run({ content: null, ids: { [OWN]: id } });
    assert.strictEqual(after, '4242', JSON.stringify(id));
  }
});

test('no lock file — takes it, writing its own identity', () => {
  const { verdict, after } = run({ content: null, ids: { [OWN]: OWN_ID } });
  assert.deepStrictEqual(verdict, { action: 'take', reason: null });
  assert.strictEqual(after, '4242\nboot-b:9001');
});

test('own identity unreadable — the lock is a bare pid', () => {
  const { verdict, after } = run({ content: null });
  assert.deepStrictEqual(verdict, { action: 'take', reason: null });
  assert.strictEqual(after, '4242');
});

test('a file naming this process (either format) — takes it silently', () => {
  for (const content of ['4242', '4242\nboot-a:1']) {
    const { verdict, after } = run({ content, alive: { 4242: true }, ids: { [OWN]: OWN_ID } });
    assert.deepStrictEqual(verdict, { action: 'take', reason: null }, content);
    assert.strictEqual(after, '4242\nboot-b:9001', content);
  }
});

test('unparsable content — takes over silently, as parseInt NaN did on base', () => {
  for (const content of ['garbage', '', 'x\nboot-a:1', '-1', '0']) {
    const { verdict, after } = run({ content, alive: { 1: true }, ids: { [OWN]: OWN_ID } });
    assert.deepStrictEqual(verdict, { action: 'take', reason: null }, content);
    assert.strictEqual(after, '4242\nboot-b:9001', content);
  }
});

test('release removes a file naming this pid, in either format', () => {
  for (const content of ['4242', '4242\nboot-b:9001']) {
    const fs = memFs(content);
    releaseLock({ fs, file: FILE, ownPid: OWN });
    assert.strictEqual(fs.files.has(FILE), false, content);
  }
});

test('release leaves a file that names another pid untouched', () => {
  for (const content of ['796', '796\nboot-a:1200']) {
    const fs = memFs(content);
    releaseLock({ fs, file: FILE, ownPid: OWN });
    assert.strictEqual(fs.files.get(FILE), content);
  }
});

test('stat parser reads field 22 after the LAST `)` when comm is `(a b) c)`', () => {
  const line = '796 ((a b) c)) S 1 796 796 0 -1 4194560 120 0 0 0 3 1 0 0 20 0 1 0 31337 9998336 512 18446744073709551615';
  assert.strictEqual(parseStatStartTime(line), '31337');
  assert.strictEqual(parseStatStartTime('garbage'), null);
});

test('linux identity joins boot_id with the stat starttime; any unreadable part is null', () => {
  const files = {
    '/proc/sys/kernel/random/boot_id': 'b00t-1d\n',
    '/proc/796/stat': '796 (cron) S 1 796 796 0 -1 4194560 120 0 0 0 3 1 0 0 20 0 1 0 4711 9998336 512 1',
  };
  const readFile = (p) => { if (!(p in files)) throw errno('ENOENT'); return files[p]; };
  assert.strictEqual(processIdentity(796, { platform: 'linux', readFile }), 'b00t-1d:4711');
  assert.strictEqual(processIdentity(797, { platform: 'linux', readFile }), null);
});

test('non-linux identity comes from ps run in UTC, trimmed and utc:-prefixed; command line from ps; failure or empty is null', () => {
  const calls = [];
  const run = (args, env) => { calls.push([args, env && env.TZ, env && env.LC_ALL, env && env.PATH]); return '  Thu Dec  3 08:40:01 2026\n'; };
  assert.strictEqual(processIdentity(796, { platform: 'darwin', run }), 'utc:Thu Dec  3 08:40:01 2026');
  assert.deepStrictEqual(calls, [[['-o', 'lstart=', '-p', '796'], 'UTC', 'C', process.env.PATH]]);
  assert.strictEqual(processIdentity(796, { platform: 'darwin', run: () => '\n' }), null);
  assert.strictEqual(processIdentity(796, { platform: 'darwin', run: () => { throw errno('ETIMEDOUT'); } }), null);
  assert.strictEqual(processCmdline(796, { platform: 'darwin', run: () => '/usr/sbin/cron -f\n' }), '/usr/sbin/cron -f');
  assert.strictEqual(processCmdline(796, { platform: 'linux', readFile: () => 'node\0headless-main.js\0' }), 'node headless-main.js');
});

test('real platform: the identity of process.pid is a non-empty string, equal on two calls', (t) => {
  if (skipWithoutPs(t)) return;
  const a = processIdentity(process.pid);
  const b = processIdentity(process.pid);
  assert.strictEqual(typeof a, 'string');
  assert.ok(a.length > 0);
  assert.strictEqual(a, b);
});

test('usableIdentity: off Linux only a utc:-prefixed record counts; on Linux only an unprefixed one does', () => {
  const rows = [
    ['utc:Thu Dec  3 08:40:01 2026', 'darwin', 'utc:Thu Dec  3 08:40:01 2026'],
    ['Thu Dec  3 08:40:01 2026', 'darwin', null],
    ['b00t-1d:4711', 'darwin', null],
    ['b00t-1d:4711', 'linux', 'b00t-1d:4711'],
    ['utc:Thu Dec  3 08:40:01 2026', 'linux', null],
    ['  \n', 'linux', null],
    [null, 'darwin', null],
  ];
  for (const [recorded, platform, want] of rows) {
    assert.strictEqual(usableIdentity(recorded, platform), want, `${JSON.stringify(recorded)} on ${platform}`);
  }
});

const LIVE_HOLDER_ROWS = [
  { what: 'an unprefixed local-time identity that differs, holder is headless-main — refuses',
    recorded: 'Thu Dec  3 08:40:01 2026', now: 'utc:Thu Dec  3 07:40:01 2026', cmd: 'node headless-main.js', want: 'refuse' },
  { what: 'an unprefixed local-time identity that differs, holder command line unreadable — refuses',
    recorded: 'Thu Dec  3 08:40:01 2026', now: 'utc:Thu Dec  3 07:40:01 2026', cmd: null, want: 'refuse' },
  { what: 'an unprefixed local-time identity, holder is not headless-main — takes over on the command line',
    recorded: 'Thu Dec  3 08:40:01 2026', now: 'utc:Thu Dec  3 07:40:01 2026', cmd: '/usr/sbin/cron -f', want: 'take' },
  { what: 'a utc: identity that differs — takes over as reused',
    recorded: 'utc:Thu Dec  3 06:00:00 2026', now: 'utc:Thu Dec  3 07:40:01 2026', cmd: 'node headless-main.js', want: 'take' },
  { what: 'a utc: identity that matches — refuses',
    recorded: 'utc:Thu Dec  3 07:40:01 2026', now: 'utc:Thu Dec  3 07:40:01 2026', cmd: '/usr/sbin/cron -f', want: 'refuse' },
];

for (const row of LIVE_HOLDER_ROWS) {
  test(`macOS, live holder: ${row.what}`, () => {
    const holder = process.pid;
    assert.doesNotThrow(() => process.kill(holder, 0), 'ENTER: the recorded pid answers signal 0');
    const content = `${holder}\n${row.recorded}`;
    const fs = memFs(content);
    const verdict = acquireLock({
      fs, file: FILE, ownPid: OWN, platform: 'darwin',
      identity: (pid) => (pid === holder ? row.now : 'utc:own'),
      cmdline: (pid) => (pid === holder ? row.cmd : null),
    });
    const want = row.want === 'take' ? { action: 'take', reason: 'reused', pid: holder } : { action: 'refuse', pid: holder };
    assert.deepStrictEqual(verdict, want);
    assert.strictEqual(fs.files.get(FILE), row.want === 'take' ? `${OWN}\nutc:own` : content);
  });
}
