'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const D = require('../src/deploy');
const { mkTmpRoot } = require('../../test/lib/tmp-roots');

const LIMIT = { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' };
const VALUE = 'fake-wire-value';
const VALID = { text: `${VALUE}\n` };
const BY_FILE = '[Service]\nEnvironment=CLODEX_REMOTE_TOKEN_FILE=%h/.config/clodex/tokens/remote-token\n';
const PLAIN = `[Service]\nEnvironment=CLODEX_REMOTE_TOKEN=${VALUE}\n`;
const BOTH = `${BY_FILE}Environment=CLODEX_REMOTE_TOKEN=${VALUE}\n`;
const IN_SETTINGS = `CLODEX_REMOTE_TOKEN=${VALUE}\n`;
const TOKEN = { CLODEX_WIRE_GATE: 'token' };
const ROTATE = { CLODEX_WIRE_GATE: 'rotate' };
const DECLINE = { CLODEX_WIRE_GATE: 'decline' };
const FRESH = { CLODEX_WIRE_GATE_FRESH: 'token' };

const PLAN_ROWS = [
  ['nothing anywhere, no input', {}, {}, 'none', 'none'],
  ['nothing anywhere, input token', TOKEN, {}, 'create', 'create'],
  ['nothing but the unit, input token', TOKEN, { unit: true }, 'create', 'create'],
  ['nothing anywhere, fresh input', FRESH, {}, 'create', 'create'],
  ['a unit without its drop-in, fresh input', FRESH, { unit: true }, 'none', 'none'],
  ['a unit without its drop-in, no input', {}, { unit: true }, 'none', 'none'],
  ['a unit that is a dangling link, fresh input', FRESH, { unitLink: true }, 'none', 'none'],
  ['nothing anywhere, another fresh value', { CLODEX_WIRE_GATE_FRESH: 'yes' }, {}, 'none', 'none'],
  ['nothing anywhere, input decline', DECLINE, {}, 'decline', 'decline'],
  ['nothing anywhere, input decline beside the fresh input', { ...DECLINE, ...FRESH }, {}, 'decline', 'decline'],
  ['nothing but the unit, input rotate', ROTATE, { unit: true }, 'none', 'none'],
  ['settings without a token, input token', TOKEN, { settings: 'OTHER=x\nCLODEX_REMOTE_TOKEN= \n' }, 'create', 'create'],

  ['file and drop-in, no input', {}, { file: VALID, dropin: BY_FILE, unit: true }, 'keep', 'stop-token-file-unused'],
  ['file and a drop-in without a unit, fresh input', FRESH, { file: VALID, dropin: BY_FILE }, 'keep', 'stop-token-file-unused'],
  ['file and drop-in, input token', TOKEN, { file: VALID, dropin: BY_FILE, unit: true }, 'keep', 'adopt'],
  ['file and drop-in, input rotate', ROTATE, { file: VALID, dropin: BY_FILE, unit: true }, 'rotate', 'rotate'],
  ['file and drop-in, input decline', DECLINE, { file: VALID, dropin: BY_FILE, unit: true }, 'stop-decline-on-gated', 'stop-decline-on-gated'],
  ['file and a drop-in with the full path', {}, { file: VALID, dropinPath: true, unit: true }, 'keep', 'stop-token-file-unused'],
  ['file without a newline at its end', {}, { file: { text: VALUE }, dropin: BY_FILE }, 'keep', 'stop-token-file-unused'],
  ['file and a drop-in with both lines', {}, { file: VALID, dropin: BOTH, unit: true }, 'keep', 'keep'],

  ['plain drop-in and no file, no input', {}, { dropin: PLAIN, unit: true }, 'keep', 'keep'],
  ['plain drop-in without a unit, fresh input', FRESH, { dropin: PLAIN }, 'keep', 'keep'],
  ['plain drop-in and no file, input token', TOKEN, { dropin: PLAIN, unit: true }, 'keep', 'keep'],
  ['plain drop-in and no file, input rotate', ROTATE, { dropin: PLAIN, unit: true }, 'rotate', 'rotate'],
  ['plain drop-in and no file, input decline', DECLINE, { dropin: PLAIN, unit: true }, 'stop-decline-on-gated', 'stop-decline-on-gated'],
  ['plain drop-in and a file', {}, { file: VALID, dropin: PLAIN, unit: true }, 'keep', 'keep'],
  ['plain drop-in and an empty file, no input', {}, { file: { text: '' }, dropin: PLAIN, unit: true }, 'keep', 'keep'],
  ['plain drop-in and an empty file, input token', TOKEN, { file: { text: '' }, dropin: PLAIN, unit: true }, 'keep', 'keep'],
  ['plain drop-in and an empty file, input rotate', ROTATE, { file: { text: '' }, dropin: PLAIN, unit: true }, 'rotate', 'rotate'],
  ['plain drop-in and an empty file, input decline', DECLINE, { file: { text: '' }, dropin: PLAIN, unit: true }, 'stop-decline-on-gated', 'stop-decline-on-gated'],
  ['drop-in with both lines and an empty file', {}, { file: { text: '' }, dropin: BOTH, unit: true }, 'stop-token-file-invalid', 'keep'],

  ['drop-in, file missing, no input', {}, { dropin: BY_FILE, unit: true }, 'stop-token-file-missing', 'stop-token-file-missing'],
  ['drop-in, file missing, fresh input', FRESH, { dropin: BY_FILE }, 'stop-token-file-missing', 'stop-token-file-missing'],
  ['drop-in, file missing, input decline', DECLINE, { dropin: BY_FILE }, 'stop-token-file-missing', 'stop-token-file-missing'],
  ['drop-in, file missing, input token', TOKEN, { dropin: BY_FILE, unit: true }, 'rotate', 'rotate'],
  ['drop-in, file missing, input rotate', ROTATE, { dropin: BY_FILE, unit: true }, 'rotate', 'rotate'],
  ['drop-in with both lines, file missing', {}, { dropin: BOTH, unit: true }, 'stop-token-file-missing', 'keep'],
  ['drop-in, a link in place of the file', {}, { link: true, dropin: BY_FILE }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['drop-in, a dangling link in place of the file', {}, { link: 'dangling', dropin: BY_FILE }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['drop-in, file with mode 644', {}, { file: { ...VALID, mode: 0o644 }, dropin: BY_FILE, notRoot: true }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['drop-in, file with mode 400', {}, { file: { ...VALID, mode: 0o400 }, dropin: BY_FILE, notRoot: true }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['drop-in, file of another user', {}, { file: VALID, dropin: BY_FILE, otherUser: true, notRoot: true }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['drop-in, empty file', {}, { file: { text: '' }, dropin: BY_FILE }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['drop-in, file with only spaces', {}, { file: { text: '  \n\n' }, dropin: BY_FILE }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['drop-in, file with two lines', {}, { file: { text: `${VALUE}\n${VALUE}\n` }, dropin: BY_FILE }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['drop-in, empty file, input token', TOKEN, { file: { text: '' }, dropin: BY_FILE }, 'rotate', 'rotate'],
  ['drop-in, empty file, input rotate', ROTATE, { file: { text: '' }, dropin: BY_FILE }, 'rotate', 'rotate'],
  ['empty file, no drop-in', {}, { file: { text: '' } }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['empty file, no drop-in, input token', TOKEN, { file: { text: '' } }, 'rotate', 'rotate'],

  ['file, no drop-in, no input', {}, { file: VALID, unit: true }, 'stop-token-file-unused', 'stop-token-file-unused'],
  ['file, no drop-in, fresh input', FRESH, { file: VALID }, 'stop-token-file-unused', 'stop-token-file-unused'],
  ['file, no drop-in, input token', TOKEN, { file: VALID, unit: true }, 'adopt', 'adopt'],
  ['file, no drop-in, input rotate', ROTATE, { file: VALID, unit: true }, 'rotate', 'rotate'],
  ['file, no drop-in, input decline', DECLINE, { file: VALID, unit: true }, 'stop-decline-on-gated', 'stop-decline-on-gated'],

  ['drop-in with neither line', {}, { file: VALID, dropin: '[Service]\n' }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['drop-in with neither line, input token', TOKEN, { dropin: '[Service]\n' }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['drop-in with the line commented out', {}, { file: VALID, dropin: '[Service]\n#Environment=CLODEX_REMOTE_TOKEN_FILE=%h/.config/clodex/tokens/remote-token\n' }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['drop-in with an empty plain value', {}, { dropin: '[Service]\nEnvironment=CLODEX_REMOTE_TOKEN= \n' }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['drop-in that names another file', {}, { file: VALID, dropin: '[Service]\nEnvironment=CLODEX_REMOTE_TOKEN_FILE=/srv/other\n' }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['drop-in this user cannot read', {}, { file: VALID, dropin: BY_FILE, dropinMode: 0o000, notRoot: true }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['drop-in this user cannot read, input rotate', ROTATE, { file: VALID, dropin: BY_FILE, dropinMode: 0o000, notRoot: true }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],

  ['token in the settings file, no input', {}, { settings: IN_SETTINGS, unit: true }, 'other', 'other'],
  ['token in the settings file, fresh input', FRESH, { settings: IN_SETTINGS }, 'other', 'other'],
  ['token in the settings file, input token', TOKEN, { settings: IN_SETTINGS }, 'stop-token-in-settings', 'stop-token-in-settings'],
  ['token in the settings file, input rotate', ROTATE, { settings: IN_SETTINGS }, 'stop-token-in-settings', 'stop-token-in-settings'],
  ['token in the settings file, input decline', DECLINE, { settings: IN_SETTINGS }, 'stop-decline-on-gated', 'stop-decline-on-gated'],
  ['settings file this user cannot read, input decline', DECLINE, { settings: IN_SETTINGS, settingsMode: 0o000, notRoot: true }, 'stop-decline-on-gated', 'stop-decline-on-gated'],
  ['token in the settings file beside file and drop-in', {}, { file: VALID, dropin: BY_FILE, settings: IN_SETTINGS }, 'keep', 'stop-token-file-unused'],

  ['another value of the input', { CLODEX_WIRE_GATE: 'Token' }, {}, 'stop-wire-choice-invalid', 'stop-wire-choice-invalid'],
  ['another value of the input on a gated node', { CLODEX_WIRE_GATE: 'open' }, { file: VALID, dropin: BY_FILE }, 'stop-wire-choice-invalid', 'stop-wire-choice-invalid'],
];

const root = !!process.getuid && process.getuid() === 0 && 'uid 0 owns and reads every file, so owner and mode say nothing';

function functionText(name, open, close) {
  const s = D.readScript();
  const start = s.indexOf(`\n${name}() ${open}\n`);
  const end = s.indexOf(`\n${close}\n`, start);
  assert.ok(start > 0 && end > start, `ENTER: ${name} was found in the installer`);
  return s.slice(start + 1, end + 3);
}

function put(file, text, mode) {
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
}

function plan(vars, state, source) {
  const dir = mkTmpRoot('clodexctl-wire-');
  const at = (n) => path.join(dir, n);
  const [file, dropin, settings, unit] = ['remote-token', 'remote-token.conf', 'remote.env', 'clodex.service'].map(at);
  if (state.file) put(file, state.file.text, state.file.mode ?? 0o600);
  if (state.link) {
    if (state.link !== 'dangling') put(at('elsewhere'), VALID.text, 0o600);
    fs.symlinkSync(at('elsewhere'), file);
  }
  if (state.dropinPath) put(dropin, `[Service]\nEnvironment=CLODEX_REMOTE_TOKEN_FILE=${file}\n`, 0o600);
  if (state.dropin != null) put(dropin, state.dropin, state.dropinMode ?? 0o600);
  if (state.settings) put(settings, state.settings, state.settingsMode ?? 0o600);
  if (state.unit) put(unit, '[Unit]\n', 0o644);
  if (state.unitLink) fs.symlinkSync(at('no-unit'), unit);
  const before = fs.readdirSync(dir).sort();
  const text = `set -uo pipefail\n${state.otherUser ? 'id() { echo 4242; }\n' : ''}${functionText('wire_token_plan', '{', '}')}wire_token_plan "$@"`;
  const out = execFileSync('bash', ['-c', text, 'bash', file, dropin, settings, unit, source], {
    ...LIMIT, env: { PATH: '/usr/bin:/bin', ...vars },
  });
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), before, 'the plan writes nothing');
  return out;
}

for (const [name, vars, state, withSource, withOldSource] of PLAN_ROWS) {
  for (const [source, label, want] of [['1', 'this source', withSource], ['0', 'an older source', withOldSource]]) {
    test(`installer wire_token_plan: ${name}, ${label}, gives ${want}`, { skip: !!state.notRoot && root }, () => {
      assert.strictEqual(plan(vars, state, source), `${want}\n`);
    });
  }
}

function make(file) {
  return execFileSync('bash', ['-c', `set -uo pipefail\n${functionText('wire_token_make', '(', ')')}wire_token_make "$1"`, 'bash', file], {
    ...LIMIT, env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

test('installer wire_token_make: 48 hex characters, mode 600 in a mode 700 folder, a new value each time, nothing on stdout', () => {
  const dir = path.join(mkTmpRoot('clodexctl-wire-'), 'clodex', 'tokens');
  const file = path.join(dir, 'remote-token');
  const values = [];
  for (const round of [1, 2]) {
    assert.ok(make(file) === '', `stdout is empty in round ${round}`);
    values.push(fs.readFileSync(file, 'utf8'));
    assert.ok(/^[0-9a-f]{48}\n$/.test(values.at(-1)), `the shape is right in round ${round}`);
    assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
    assert.strictEqual(fs.statSync(dir).mode & 0o777, 0o700);
    assert.deepStrictEqual(fs.readdirSync(dir), ['remote-token'], 'no temp file stays');
    fs.chmodSync(dir, 0o755);
  }
  assert.ok(values[0] !== values[1], 'the second value is another one');
});

test('installer wire_token_make: a link is replaced and its target left alone, a folder in the way is refused', () => {
  const dir = mkTmpRoot('clodexctl-wire-');
  const file = path.join(dir, 'remote-token');
  const target = path.join(dir, 'target');
  put(target, 'left alone', 0o600);
  fs.symlinkSync(target, file);
  assert.ok(make(file) === '');
  assert.ok(fs.lstatSync(file).isFile());
  assert.strictEqual(fs.readFileSync(target, 'utf8'), 'left alone');
  const folder = path.join(dir, 'folder');
  fs.mkdirSync(folder);
  assert.throws(() => make(folder), (e) => e.status === 1);
  assert.deepStrictEqual(fs.readdirSync(folder), []);
});

const CALLER = [
  'wire_dropin_write() (',
  '  umask 077',
  '  mkdir -p "${WIRE_DROPIN%/*}" && rm -f "$WIRE_DROPIN.tmp" || exit 1',
  '  if [ "$WIRE_SOURCE_READS_FILE" = "1" ]; then',
  '    printf \'[Service]\\nEnvironment=CLODEX_REMOTE_TOKEN_FILE=%%h/.config/clodex/tokens/remote-token\\n\' > "$WIRE_DROPIN.tmp" || exit 1',
  '  else',
  '    { printf \'[Service]\\n\' && sed -n \'/[^[:space:]]/{s/%/%%/g;s/^[[:space:]]*/Environment=CLODEX_REMOTE_TOKEN=/;s/[[:space:]]*$//;p;}\' "$WIRE_FILE"; } > "$WIRE_DROPIN.tmp" || exit 1',
  '  fi',
  '  mv -f "$WIRE_DROPIN.tmp" "$WIRE_DROPIN"',
  ')',
  'WIRE_FILE="$HOME/.config/clodex/tokens/remote-token"',
  'WIRE_DECLINED="$HOME/.config/clodex/tokens/wire-declined"',
  'WIRE_DROPIN="$UNIT_DIR/clodex.service.d/remote-token.conf"',
  'WIRE_SOURCE_READS_FILE=0',
  '[ -f "$SRC_DIR/node-secrets.js" ] && WIRE_SOURCE_READS_FILE=1',
  'WIRE_UNIT_NEW=1',
  'if [ -e "$UNIT_DIR/clodex.service" ] || [ -L "$UNIT_DIR/clodex.service" ]; then WIRE_UNIT_NEW=0; fi',
  'WIRE_PLAN="$(wire_token_plan "$WIRE_FILE" "$WIRE_DROPIN" "$CONFIG_DIR/remote.env" "$UNIT_DIR/clodex.service" "$WIRE_SOURCE_READS_FILE")"',
  'case "$WIRE_PLAN" in',
  '  stop-wire-choice-invalid) echo "::log CLODEX_WIRE_GATE is set to something else than token, rotate or decline; run again with one of these, or without it" ;;',
  '  stop-token-file-missing) echo "::log the service is set to use a wire token file that is not there; put the file back, or run again with CLODEX_WIRE_GATE=rotate to make a new token" ;;',
  '  stop-token-file-invalid) echo "::log the wire token file is not usable: it must be a regular file of this user with mode 600 and one line; repair it, or run again with CLODEX_WIRE_GATE=rotate to make a new token" ;;',
  '  stop-token-file-unused) echo "::log a wire token file exists but nothing makes this version of the service use it, so the node would start open; run again with CLODEX_WIRE_GATE=token to use it, or CLODEX_WIRE_GATE=rotate to make a new token" ;;',
  '  stop-token-dropin-invalid) echo "::log remote-token.conf cannot be read or does not name the wire token; repair or remove it, then run again with CLODEX_WIRE_GATE=token" ;;',
  '  stop-token-in-settings) echo "::log this node has its wire token in remote.env; run again without CLODEX_WIRE_GATE to keep it, or remove it there first" ;;',
  '  stop-decline-on-gated) echo "::log this node has a wire token and the installer never opens such a node; run again without CLODEX_WIRE_GATE to keep the token" ;;',
  'esac',
  'case "$WIRE_PLAN" in',
  '  stop-*) fail service "${WIRE_PLAN#stop-}" ;;',
  '  create|rotate)',
  '    wire_token_make "$WIRE_FILE" || fail service "wire-token-write-failed"',
  '    wire_dropin_write || fail service "wire-dropin-write-failed" ;;',
  '  adopt) wire_dropin_write || fail service "wire-dropin-write-failed" ;;',
  '  decline)',
  '    ( umask 077; mkdir -p "${WIRE_DECLINED%/*}" && : > "$WIRE_DECLINED" ) || fail service "wire-declined-write-failed" ;;',
  '  keep|other|none) ;;',
  '  *) fail service "wire-token-plan-failed" ;;',
  'esac',
  'case "$WIRE_PLAN" in',
  '  create) echo "::wire-token created" ;;',
  '  rotate) echo "::wire-token rotated" ;;',
  '  keep|adopt) echo "::wire-token kept" ;;',
  '  decline) echo "::wire-token declined" ;;',
  '  *) echo "::wire-token $WIRE_PLAN" ;;',
  'esac',
  '',
].join('\n');
const GATE = [
  'wire_hello_with_token() (',
  '  umask 077',
  '  head="$(mktemp "${WIRE_FILE%/*}/.hello-header.XXXXXX")" || exit 1',
  '  trap \'rm -f "$head"\' EXIT',
  '  sed -n \'/[^[:space:]]/{s/^[[:space:]]*/Authorization: Bearer /;s/[[:space:]]*$//;p;}\' "$WIRE_FILE" > "$head" || exit 1',
  '  curl -sS -m 3 -H @"$head" "http://127.0.0.1:$PORT/api/peer/hello" 2>/dev/null',
  ')',
  'case "$hello" in',
  '  *\'HTTPCODE:401\') WIRE_GATE=gated ;;',
  '  *) WIRE_GATE=open ;;',
  'esac',
  'case "$WIRE_GATE:$WIRE_PLAN" in',
  '  open:create|open:rotate|open:keep|open:adopt|open:other)',
  '    if [ "$WIRE_UNIT_NEW" = "1" ]; then',
  '      systemctl --user stop clodex.service >&2',
  '      case "$(systemctl --user is-active clodex.service 2>/dev/null)" in',
  '        inactive|failed)',
  '          echo "::log the new node answered without a token although one is set; its service was stopped"',
  '          echo "::wire-gate stopped" ;;',
  '        *)',
  '          echo "::log the new node answered without a token although one is set, and its service could not be stopped"',
  '          echo "::wire-gate open-not-stopped" ;;',
  '      esac',
  '    else',
  '      echo "::log the node answers without a token although one is set; its service is still running"',
  '      echo "::wire-gate open"',
  '    fi',
  '    fail service "wire-gate-not-in-effect" ;;',
  'esac',
  'echo "::wire-gate $WIRE_GATE"',
  'WIRE_FILE_USED=0',
  'case "$WIRE_PLAN" in',
  '  create|rotate|adopt) WIRE_FILE_USED=1 ;;',
  '  keep) grep -q \'^Environment=CLODEX_REMOTE_TOKEN_FILE=\' "$WIRE_DROPIN" && WIRE_FILE_USED="$WIRE_SOURCE_READS_FILE" ;;',
  'esac',
  'if [ "$WIRE_FILE_USED" = "1" ]; then',
  '  hello=""',
  '  for _ in 1 2 3; do',
  '    hello="$(wire_hello_with_token)"',
  '    case "$hello" in *\'"app":"clodex"\'*) break;; esac',
  '    sleep 1',
  '  done',
  '  case "$hello" in',
  '    *\'"app":"clodex"\'*) log "the node accepts its wire token" ;;',
  '    *)',
  '      echo "::log the node asks for a token but did not accept the one in its token file"',
  '      fail service "wire-token-not-accepted" ;;',
  '  esac',
  'fi',
  '',
].join('\n');
const UNIT_INSTALL = 'sed "s#^WorkingDirectory=.*#WorkingDirectory=$SRC_DIR#" "$SRC_DIR/peering/clodex.service" > "$UNIT_DIR/clodex.service"';

function linuxHalf() {
  const s = D.readScript();
  const at = s.indexOf('\nelse\nmkdir -p "$UNIT_DIR"\n');
  assert.ok(at > 0, 'ENTER: the Linux half of the service step was found');
  return { mac: s.slice(s.indexOf('\nstep service\n'), at), linux: s.slice(at) };
}

test('installer: the token block is exactly this and sits before the unit file is installed', () => {
  const { linux } = linuxHalf();
  const at = linux.indexOf(CALLER);
  const unit = linux.indexOf(UNIT_INSTALL);
  assert.ok(at > 0, 'the block is as written here');
  assert.ok(linux.indexOf('\nwire_token_plan() {\n') < at && linux.indexOf('\nwire_token_make() (\n') < at);
  assert.ok(unit > 0, 'ENTER: the unit install was found');
  assert.ok(at + CALLER.length <= unit, 'the token is on disk before the unit is');
  assert.ok(unit < linux.indexOf('systemctl --user restart clodex.service'));
});

test('installer: the running wire is asked after the wait for the service, exactly this way', () => {
  const { linux } = linuxHalf();
  const wait = linux.indexOf('  *) fail verify "no-hello-on-127.0.0.1:$PORT-after-30s" ;;\nesac\n');
  const at = linux.indexOf(GATE);
  assert.ok(wait > 0, 'ENTER: the wait was found');
  assert.ok(at > wait, 'the block is as written here, after the wait');
  assert.strictEqual(linux.slice(at + GATE.length), 'fi\n\necho "::done"\n');
});

test('installer: on macOS the only trace is the none marker', () => {
  const { mac } = linuxHalf();
  assert.strictEqual(mac.split('  echo "::wire-token none"\n').length - 1, 1);
  assert.doesNotMatch(mac, /WIRE_|remote-token|wire-gate/);
});

test('installer: no tracing, and no token in an argument', () => {
  const s = D.readScript();
  assert.ok(s.includes('curl -sS -m 3 -H @"$head"'), 'ENTER: the header goes through a file');
  assert.doesNotMatch(s, /set -[a-z]*x|-H ["'](?!@)|xtrace/);
  assert.strictEqual(s.split('Authorization: Bearer').length - 1, 1, 'only the sed line writes the header');
});

test('installer: both copies carry the token block and are byte-equal', () => {
  const desktop = fs.readFileSync(path.join(__dirname, '..', '..', 'peering', 'clodex-deploy.sh'), 'utf8');
  assert.ok(desktop.includes(CALLER) && desktop.includes(GATE), 'ENTER: the desktop copy has the new blocks');
  assert.strictEqual(D.readScript(), desktop);
});
