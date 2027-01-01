'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const D = require('../src/deploy');
const { mkTmpRoot } = require('../../test/lib/tmp-roots');

const RECOGNIZED = '[Service]\nEnvironment=CLODEX_WIRESCOPE=off\n';
const WEB = '[Service]\nEnvironment=MADE_UP_WEB=1\n';
const WIRE = '[Service]\nEnvironment=MADE_UP_WIRE=1\n';
const COPIES = [['cli', 'deploy', 'clodex-deploy.sh'], ['peering', 'clodex-deploy.sh']];
const asRoot = !!process.getuid && process.getuid() === 0 && 'uid 0 ignores the modes this row sets';

function cutFn(name) {
  const fn = D.readScript().match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}$`, 'm'));
  assert.ok(fn, `ENTER: ${name} was found in the installer`);
  return fn[0];
}

function bash(script, args, vars) {
  return spawnSync('bash', ['-c', `set -uo pipefail\n${script}`, 'bash', ...args], {
    env: { PATH: '/usr/bin:/bin', ...vars }, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL',
  });
}

function snapshot(dir) {
  return fs.readdirSync(dir).sort().map((name) => {
    const at = path.join(dir, name);
    const st = fs.lstatSync(at);
    const mode = (st.mode & 0o7777).toString(8);
    if (st.isSymbolicLink()) return [name, 'link', fs.readlinkSync(at)];
    if (st.isDirectory()) return [name, 'folder', mode, snapshot(at)];
    if (!(st.mode & 0o400)) return [name, 'file', mode, st.size, st.mtimeMs];
    return [name, 'file', mode, fs.readFileSync(at, 'latin1')];
  });
}

function mode(file, request) {
  const r = bash(`${cutFn('wirescope_mode')}\nwirescope_mode "$1"`, [file], request === undefined ? {} : { CLODEX_NO_WIRESCOPE: request });
  assert.deepStrictEqual([r.status, r.stderr], [0, '']);
  return r.stdout;
}

const MODE_ROWS = [
  [undefined, null, 'on-default'],
  [undefined, RECOGNIZED, 'off-kept'],
  ['', null, 'on-default'],
  ['', RECOGNIZED, 'off-kept'],
  ['1', null, 'off-asked'],
  ['1', RECOGNIZED, 'off-asked'],
  ['true', null, 'off-asked'],
  ['true', RECOGNIZED, 'off-asked'],
  ['yes', null, 'off-asked'],
  ['yes', RECOGNIZED, 'off-asked'],
  ['on', null, 'off-asked'],
  ['on', RECOGNIZED, 'off-asked'],
  ['0', null, 'on-asked'],
  ['0', RECOGNIZED, 'on-asked'],
  ['false', null, 'on-asked'],
  ['false', RECOGNIZED, 'on-asked'],
  ['no', null, 'on-asked'],
  ['no', RECOGNIZED, 'on-asked'],
  ['off', null, 'on-asked'],
  ['off', RECOGNIZED, 'on-asked'],
  ['2', null, 'invalid'],
  ['2', RECOGNIZED, 'invalid'],
  ['ON', null, 'invalid'],
  ['ON', RECOGNIZED, 'invalid'],
  ['maybe', null, 'invalid'],
  ['maybe', RECOGNIZED, 'invalid'],
  ['maybe', '# made up\n', 'invalid'],
];

const said = (request) => (request === undefined ? 'no variable' : `the variable ${JSON.stringify(request)}`);

for (const [request, content, want] of MODE_ROWS) {
  const held = content === null ? 'no file' : content === RECOGNIZED ? 'the recognized file' : 'another file';
  test(`installer wirescope_mode: ${said(request)} and ${held} gives ${want}, and writes nothing`, () => {
    const dir = mkTmpRoot('clodexctl-wirescope-');
    const file = path.join(dir, 'wirescope.conf');
    if (content !== null) fs.writeFileSync(file, content, { mode: 0o644 });
    assert.strictEqual(mode(file, request), `${want}\n`);
    assert.deepStrictEqual(snapshot(dir), content === null ? [] : [['wirescope.conf', 'file', '644', content]]);
  });
}

const write = (content) => (file) => fs.writeFileSync(file, content);
const UNRECOGNIZED_ROWS = [
  ['an empty file', write('')],
  ['the two lines without the last newline', write('[Service]\nEnvironment=CLODEX_WIRESCOPE=off')],
  ['the two lines and a blank line', write('[Service]\nEnvironment=CLODEX_WIRESCOPE=off\n\n')],
  ['CRLF line ends', write('[Service]\r\nEnvironment=CLODEX_WIRESCOPE=off\r\n')],
  ['a third line', write('[Service]\nEnvironment=CLODEX_WIRESCOPE=off\nEnvironment=OTHER=1\n')],
  ['a zero byte after the two lines', write('[Service]\nEnvironment=CLODEX_WIRESCOPE=off\n\0')],
  ['the value on', write('[Service]\nEnvironment=CLODEX_WIRESCOPE=on\n')],
  ['a leading note line', write('# note\n[Service]\nEnvironment=CLODEX_WIRESCOPE=off\n')],
  ['a folder', (file) => fs.mkdirSync(file)],
  ['a link to a recognized file', (file) => {
    fs.writeFileSync(`${file}.real`, RECOGNIZED);
    fs.symlinkSync(`${file}.real`, file);
  }],
  ['a link to nothing', (file) => fs.symlinkSync(`${file}.gone`, file)],
  ['a file of mode 000', (file) => fs.writeFileSync(file, RECOGNIZED, { mode: 0o000 }), asRoot, true],
];

for (const [name, make, skip = false, sealed = false] of UNRECOGNIZED_ROWS) {
  for (const request of [undefined, '1', '0']) {
    test(`installer wirescope_mode: ${name}, with ${said(request)}, is unrecognized and left as it was`, { skip }, () => {
      const dir = mkTmpRoot('clodexctl-wirescope-');
      const file = path.join(dir, 'wirescope.conf');
      make(file);
      const before = snapshot(dir);
      assert.ok(before.some(([n]) => n === 'wirescope.conf'), 'ENTER: something is at the path');
      assert.strictEqual(mode(file, request), 'unrecognized\n');
      assert.deepStrictEqual(snapshot(dir), before);
      if (sealed) {
        fs.chmodSync(file, 0o600);
        assert.strictEqual(fs.readFileSync(file, 'utf8'), RECOGNIZED);
      }
    });
  }
}

test('installer wirescope_mode: a drop-in folder this user cannot search is unrecognized, not read as no file', { skip: asRoot }, () => {
  const dir = path.join(mkTmpRoot('clodexctl-wirescope-'), 'clodex.service.d');
  fs.mkdirSync(dir);
  const file = path.join(dir, 'wirescope.conf');
  fs.writeFileSync(file, RECOGNIZED);
  fs.chmodSync(dir, 0o600);
  try {
    assert.strictEqual(mode(file, undefined), 'unrecognized\n');
  } finally { fs.chmodSync(dir, 0o700); }
  assert.strictEqual(fs.readFileSync(file, 'utf8'), RECOGNIZED);
});

function applyIn(content, word, folderMode) {
  const dir = mkTmpRoot('clodexctl-wirescope-');
  const file = path.join(dir, 'wirescope.conf');
  fs.writeFileSync(path.join(dir, 'web.conf'), WEB);
  fs.writeFileSync(path.join(dir, 'wire.conf'), WIRE);
  if (content !== null) fs.writeFileSync(file, content);
  const fn = cutFn('wirescope_apply');
  if (folderMode !== undefined) fs.chmodSync(dir, folderMode);
  const r = bash(`${fn}\nwirescope_apply "$1" "$2"`, [word, file], {});
  if (folderMode !== undefined) fs.chmodSync(dir, 0o700);
  return { status: r.status, files: Object.fromEntries(fs.readdirSync(dir).sort().map((n) => [n, fs.readFileSync(path.join(dir, n), 'utf8')])) };
}

const APPLY_ROWS = [
  ['off-asked', null, { 'web.conf': WEB, 'wire.conf': WIRE, 'wirescope.conf': '[Service]\nEnvironment=CLODEX_WIRESCOPE=off\n' }],
  ['off-asked', RECOGNIZED, { 'web.conf': WEB, 'wire.conf': WIRE, 'wirescope.conf': '[Service]\nEnvironment=CLODEX_WIRESCOPE=off\n' }],
  ['off-kept', RECOGNIZED, { 'web.conf': WEB, 'wire.conf': WIRE, 'wirescope.conf': '[Service]\nEnvironment=CLODEX_WIRESCOPE=off\n' }],
  ['on-asked', RECOGNIZED, { 'web.conf': WEB, 'wire.conf': WIRE }],
  ['on-asked', null, { 'web.conf': WEB, 'wire.conf': WIRE }],
  ['on-default', null, { 'web.conf': WEB, 'wire.conf': WIRE }],
];

for (const [word, content, files] of APPLY_ROWS) {
  test(`installer wirescope_apply: ${word} with ${content === null ? 'no file' : 'the recognized file'} leaves exactly these files`, () => {
    assert.deepStrictEqual(applyIn(content, word), { status: 0, files });
  });
}

test('installer wirescope_apply: off-asked in a folder this user cannot write gives status 1 and no file', { skip: asRoot }, () => {
  assert.deepStrictEqual(applyIn(null, 'off-asked', 0o500), { status: 1, files: { 'web.conf': WEB, 'wire.conf': WIRE } });
});

test('installer wirescope_apply: on-asked in a folder this user cannot write gives status 2 and the file stays', { skip: asRoot }, () => {
  assert.deepStrictEqual(applyIn(RECOGNIZED, 'on-asked', 0o500), { status: 2, files: { 'web.conf': WEB, 'wire.conf': WIRE, 'wirescope.conf': RECOGNIZED } });
});

for (const copy of COPIES) {
  const readCopy = () => fs.readFileSync(path.join(__dirname, '..', '..', ...copy), 'utf8');

  test(`installer ${copy[0]} copy: the choice is made before ensure_node, applied once in the service step, and sys-deps is unchanged`, () => {
    const s = readCopy();
    const only = (text) => {
      assert.strictEqual(s.split(text).length - 1, 1, `ENTER: once in the script: ${text.trim()}`);
      return s.indexOf(text);
    };
    const preflight = only('\nstep preflight\n');
    const ensure = only('\nensure_node\n');
    const service = only('\nstep service\n');
    for (const line of [
      '\nWIRESCOPE_MODE="$(wirescope_mode "$WIRESCOPE_CONF")"\n',
      'fail preflight "wirescope-choice-invalid"',
      'fail preflight "wirescope-dropin-unrecognized"',
    ]) {
      const at = only(line);
      assert.ok(preflight < at && at < ensure, `between step preflight and ensure_node: ${line.trim()}`);
    }
    const apply = only('\nwirescope_apply "');
    assert.ok(apply > only('need_sudo "enable systemd linger'), 'applied after the linger block');
    assert.ok(apply < only('\nsystemctl --user daemon-reload'), 'applied before the reload');
    const after = s.slice(ensure);
    const named = [...after.matchAll(/^.*wirescope\.conf.*$/gm)];
    assert.deepStrictEqual(named.map((m) => m[0]), ['wirescope_apply "$WIRESCOPE_MODE" "$WEB_DROPIN_DIR/wirescope.conf"']);
    assert.ok(ensure + named[0].index > service, 'named only in the service step');
    const sysDeps = s.slice(only('\nstep sys-deps\n') + 1, only('\nstep source\n') + 1);
    assert.strictEqual(crypto.createHash('sha256').update(sysDeps).digest('hex'),
      '6a864c0e374178d7bb6d5586c548746d1e6db244a691957f1ec170d8664256fc');
  });
}

test('installer: a failed write and a failed removal of wirescope.conf each stop the service step with their own reason', () => {
  const s = D.readScript();
  const from = s.indexOf('\nwirescope_apply "') + 1;
  assert.ok(from > 0, 'ENTER: the call was found');
  const block = s.slice(from, s.indexOf('\nesac\n', from) + 6);
  const run = (status) => bash(`fail() { echo "::fail $1 $2"; exit 1; }\nwirescope_apply() { return ${status}; }\nWIRESCOPE_MODE=x\nWEB_DROPIN_DIR=x\n${block}echo after`, [], {});
  assert.deepStrictEqual([0, 1, 2].map((n) => run(n).stdout), [
    'after\n',
    '::fail service wirescope-dropin-write-failed\n',
    '::fail service wirescope-dropin-remove-failed\n',
  ]);
});

function decide(content, request, mac, absent) {
  const s = D.readScript();
  const from = s.indexOf('\nWIRESCOPE_CONF="') + 1;
  const to = s.indexOf('\nensure_node\n') + 1;
  assert.ok(from > 0 && to > from, 'ENTER: the decision was found before ensure_node');
  const root = mkTmpRoot('clodexctl-wirescope-');
  const units = absent === 'unit-dir' ? path.join(root, 'missing') : root;
  const folder = path.join(units, 'clodex.service.d');
  const file = path.join(folder, 'wirescope.conf');
  if (absent === undefined) fs.mkdirSync(folder);
  else assert.ok(!fs.existsSync(folder), 'ENTER: there is no drop-in folder');
  if (absent === 'unit-dir') assert.ok(!fs.existsSync(units), 'ENTER: there is no unit folder');
  if (content !== null) fs.writeFileSync(file, content);
  const r = bash(`fail() { echo "::fail $1 $2"; exit 1; }\n${cutFn('wirescope_mode')}\n${s.slice(from, to)}echo "$WIRESCOPE_MODE $WIRESCOPE_OFF"`, [], {
    UNIT_DIR: units, IS_MAC: mac ? '1' : '0', ...(request === undefined ? {} : { CLODEX_NO_WIRESCOPE: request }),
  });
  assert.strictEqual(r.stderr, '');
  if (absent !== undefined) assert.ok(!fs.existsSync(folder), 'the drop-in folder was not made');
  if (absent === 'unit-dir') assert.ok(!fs.existsSync(units), 'the unit folder was not made');
  return r.stdout;
}

const LOG = '::log wirescope off switch (clodex.service.d/wirescope.conf): ';
const DECISION_ROWS = [
  ['the recognized file and no variable', RECOGNIZED, undefined, false,
    `${LOG}this host already holds it and no flag was given, so it stays; --wirescope removes it\n::wirescope-off kept\noff-kept 1\n`],
  ['no file and the variable 1', null, '1', false,
    `${LOG}asked for with --no-wirescope, to be written in the service step; --wirescope removes it\n::wirescope-off asked\noff-asked 1\n`],
  ['the recognized file and the variable 0', RECOGNIZED, '0', false,
    `${LOG}its removal was asked for with --wirescope; a file this host holds is to be removed in the service step\n::wirescope-off removal-asked\non-asked 0\n`],
  ['no file and no variable', null, undefined, false,
    `${LOG}this host holds none and no flag was given, so none is added\n::wirescope-off none\non-default 0\n`],
  ['no file and the variable maybe', null, 'maybe', false, '::fail preflight wirescope-choice-invalid\n'],
  ['another file and no variable', '# made up\n', undefined, false,
    '::log clodex.service.d/wirescope.conf is not the file this installer writes, or this user cannot open it or its folder; give this user access to both, or move the file away, or restore its two lines ([Service] and Environment=CLODEX_WIRESCOPE=off), then run again\n::fail preflight wirescope-dropin-unrecognized\n'],
  ['macOS, another file and no variable', '# made up\n', undefined, true, 'on-default 0\n'],
  ['macOS, the recognized file and no variable', RECOGNIZED, undefined, true, 'on-default 0\n'],
  ['macOS and the variable 1', null, '1', true, 'off-asked 1\n'],
  ['macOS and the variable 0', null, '0', true, 'on-asked 0\n'],
  ['macOS and the variable maybe', null, 'maybe', true, '::fail preflight wirescope-choice-invalid\n'],
  ['no folder and no variable', null, undefined, false,
    `${LOG}this host holds none and no flag was given, so none is added\n::wirescope-off none\non-default 0\n`, 'folder'],
  ['no folder and the variable 1', null, '1', false,
    `${LOG}asked for with --no-wirescope, to be written in the service step; --wirescope removes it\n::wirescope-off asked\noff-asked 1\n`, 'folder'],
  ['no folder and the variable 0', null, '0', false,
    `${LOG}its removal was asked for with --wirescope; a file this host holds is to be removed in the service step\n::wirescope-off removal-asked\non-asked 0\n`, 'folder'],
  ['a unit folder that does not exist and no variable', null, undefined, false,
    `${LOG}this host holds none and no flag was given, so none is added\n::wirescope-off none\non-default 0\n`, 'unit-dir'],
];

for (const [name, content, request, mac, want, absent] of DECISION_ROWS) {
  test(`installer wirescope decision: ${name}`, () => {
    assert.strictEqual(decide(content, request, mac, absent), want);
  });
}

const MADE_UP = 'tok-made-up-1';
const UNREAD = "::log wirescope off switch after the restart: the environment the node's process was started with could not be read, so nothing is known about it\n::wirescope-off-env unread\n";
const ENVIRON_ROWS = [
  ['the off switch', ['CLODEX_WIRESCOPE=off'], 'off\n'],
  ['the off switch and a later entry with another value', ['CLODEX_WIRESCOPE=off', 'CLODEX_WIRESCOPE=0'], 'off\n'],
  ['a number as the value', ['CLODEX_WIRESCOPE=0'], 'other\n'],
  ['an empty value', ['CLODEX_WIRESCOPE='], 'other\n'],
  ['a longer word as the value', ['CLODEX_WIRESCOPE=offx'], 'other\n'],
  ['only names and lines that look like it', ['XCLODEX_WIRESCOPE=off', 'CLODEX_WIRESCOPE_PORT=7801', 'NOTE=a\nCLODEX_WIRESCOPE=off'], 'unset\n'],
  ['a missing file', null, 'unread\n'],
  ['an empty file', [], 'unread\n'],
];

for (const [name, entries, want] of ENVIRON_ROWS) {
  test(`installer wirescope_env_word: ${name} gives ${want.trim()} and nothing else`, () => {
    const file = path.join(mkTmpRoot('clodexctl-wirescope-'), 'environ');
    if (entries !== null) {
      const all = entries.length ? ['PATH=/made/up', `CLODEX_REMOTE_TOKEN=${MADE_UP}`, ...entries, 'LAST=1'] : [];
      fs.writeFileSync(file, Buffer.from(all.map((e) => `${e}\0`).join(''), 'latin1'));
    }
    const r = bash(`${cutFn('wirescope_env_word')}\nwirescope_env_word "$1"`, [file], {});
    assert.ok(!`${r.stdout}${r.stderr}`.includes(MADE_UP), 'no value of the file is in a stream');
    assert.deepStrictEqual([r.status, r.stdout, r.stderr], [0, want, '']);
  });
}

test('installer wirescope_env_word: a file this user cannot read gives unread and nothing else', { skip: asRoot }, () => {
  const file = path.join(mkTmpRoot('clodexctl-wirescope-'), 'environ');
  fs.writeFileSync(file, 'CLODEX_WIRESCOPE=off\0', { mode: 0o000 });
  const r = bash(`${cutFn('wirescope_env_word')}\nwirescope_env_word "$1"`, [file], {});
  assert.deepStrictEqual([r.status, r.stdout, r.stderr], [0, 'unread\n', '']);
});

const TOKEN_ENTRY = `CLODEX_REMOTE_TOKEN=${MADE_UP}\0`;
const CUT_ROWS = [
  ['the off switch with no NUL after it', `${TOKEN_ENTRY}CLODEX_WIRESCOPE=off`, 'unread\n'],
  ['a part of the off switch with no NUL after it', `${TOKEN_ENTRY}CLODEX_WIRESCOPE=of`, 'unread\n'],
  ['a complete off switch before a cut entry', `${TOKEN_ENTRY}CLODEX_WIRESCOPE=off\0PATH=/usr/b`, 'off\n'],
  ['only a piece with no NUL', `CLODEX_REMOTE_TOKEN=${MADE_UP}`, 'unread\n'],
];

for (const [name, content, want] of CUT_ROWS) {
  test(`installer wirescope_env_word: ${name} gives ${want.trim()} and nothing else`, () => {
    const file = path.join(mkTmpRoot('clodexctl-wirescope-'), 'environ');
    fs.writeFileSync(file, Buffer.from(content, 'latin1'));
    const r = bash(`${cutFn('wirescope_env_word')}\nwirescope_env_word "$1"`, [file], {});
    assert.ok(!`${r.stdout}${r.stderr}`.includes(MADE_UP), 'no value of the file is in a stream');
    assert.deepStrictEqual([r.status, r.stdout, r.stderr], [0, want, '']);
  });
}

const AS_CHOSEN_OFF = "::log wirescope off switch after the restart: the node's process was started with CLODEX_WIRESCOPE=off, as chosen\n";
const AS_CHOSEN_UNSET = "::log wirescope off switch after the restart: the node's process was started without CLODEX_WIRESCOPE, as chosen\n";
const SET_ELSEWHERE = "::log wirescope off switch after the restart: the node's process was started with CLODEX_WIRESCOPE=off although this run left no off switch of the installer; something else sets it, such as another unit file or the user manager's environment\n";
const REMOVED_ELSEWHERE = "::log wirescope off switch after the restart: the node's process was started without CLODEX_WIRESCOPE although the installer's off switch is in place; something else removes or overrides it\n";
const ANOTHER_VALUE = "::log wirescope off switch after the restart: the node's process was started with CLODEX_WIRESCOPE set to a value that is not off, which the installer does not write; the node decides what that value means\n";
const REPORT_ROWS = [
  ['off-kept', 'off', `${AS_CHOSEN_OFF}::wirescope-off-env off\n`],
  ['off-asked', 'off', `${AS_CHOSEN_OFF}::wirescope-off-env off\n`],
  ['on-asked', 'off', `${SET_ELSEWHERE}::wirescope-off-env off-unexpected\n`],
  ['on-default', 'off', `${SET_ELSEWHERE}::wirescope-off-env off-unexpected\n`],
  ['off-kept', 'unset', `${REMOVED_ELSEWHERE}::wirescope-off-env unset-unexpected\n`],
  ['off-asked', 'unset', `${REMOVED_ELSEWHERE}::wirescope-off-env unset-unexpected\n`],
  ['on-asked', 'unset', `${AS_CHOSEN_UNSET}::wirescope-off-env unset\n`],
  ['on-default', 'unset', `${AS_CHOSEN_UNSET}::wirescope-off-env unset\n`],
  ['off-kept', 'other', `${ANOTHER_VALUE}::wirescope-off-env other\n`],
  ['off-asked', 'other', `${ANOTHER_VALUE}::wirescope-off-env other\n`],
  ['on-asked', 'other', `${ANOTHER_VALUE}::wirescope-off-env other\n`],
  ['on-default', 'other', `${ANOTHER_VALUE}::wirescope-off-env other\n`],
  ['off-kept', 'unread', UNREAD],
  ['off-asked', 'unread', UNREAD],
  ['on-asked', 'unread', UNREAD],
  ['on-default', 'unread', UNREAD],
];

const report = (chosen, found) => {
  const r = bash(`${cutFn('wirescope_env_report')}\nwirescope_env_report "$1" "$2"`, [chosen, found], {});
  assert.deepStrictEqual([r.status, r.stderr], [0, '']);
  return r.stdout;
};

for (const [chosen, found, want] of REPORT_ROWS) {
  test(`installer wirescope_env_report: ${chosen} and ${found}`, () => {
    assert.strictEqual(report(chosen, found), want);
  });
}

test('installer wirescope_env_report: an unknown mode or found word prints the unread pair', () => {
  for (const [chosen, found] of [['invalid', 'off'], ['invalid', 'other'], ['off-kept', 'invalid'], ['', '']]) {
    assert.strictEqual(report(chosen, found), UNREAD, `${chosen}:${found}`);
  }
});

function callSite(systemctl, reader = cutFn('wirescope_env_word')) {
  const s = D.readScript();
  const wait = '  *) fail verify "no-hello-on-127.0.0.1:$PORT-after-30s" ;;\nesac\n';
  const from = s.indexOf(wait) + wait.length;
  const to = s.indexOf('wire_hello_with_token() (');
  assert.ok(from > wait.length && to > from, 'ENTER: the call was found between the wait and the wire check');
  const r = bash(`fail() { echo "::fail $1 $2"; exit 1; }\nsystemctl() { ${systemctl}; }\n${reader}\n${cutFn('wirescope_env_report')}\nWIRESCOPE_MODE=off-kept\n${s.slice(from, to)}echo "after"`, [], {});
  assert.deepStrictEqual([r.status, r.stderr], [0, '']);
  return r.stdout;
}

for (const [name, systemctl] of [
  ['the pid 0', 'echo 0'],
  ['nothing and status 1', 'return 1'],
  ['the pid 12x', 'echo 12x'],
]) {
  test(`installer: the report after the restart, when systemctl answers ${name}, is unread and the script goes on`, () => {
    assert.strictEqual(callSite(systemctl), `${UNREAD}after\n`);
    assert.strictEqual(callSite(systemctl, 'wirescope_env_word() { echo off; }'), `${UNREAD}after\n`, 'the reader is not asked');
  });
}

test('installer: the report after the restart hands the environ file of the main process to the reader and its word to the reporter', () => {
  const out = callSite('[ "$*" = "--user show -p MainPID --value clodex.service" ] && echo 4242',
    'wirescope_env_word() { [ "$1" = /proc/4242/environ ] && echo unset; }');
  assert.strictEqual(out, `${REMOVED_ELSEWHERE}::wirescope-off-env unset-unexpected\nafter\n`);
});

test('installer: systemctl show is asked for the main pid and for nothing else', () => {
  const s = D.readScript();
  assert.deepStrictEqual(s.match(/systemctl --user show.*?clodex\.service/g), ['systemctl --user show -p MainPID --value clodex.service']);
  assert.strictEqual(s.split('systemctl --user show').length - 1, 1);
  assert.ok(!s.includes('-p Environment'));
});
