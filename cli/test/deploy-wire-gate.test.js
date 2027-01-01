'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const D = require('../src/deploy');
const contextsModule = require('../src/contexts');
const { CliError, EXIT } = require('../src/errors');
const { run } = require('../src/main');
const { mkTmpRoot } = require('../../test/lib/tmp-roots');
const { captureFakes, CAPTURE_CALLS, FIRST_LINE, FIRST_EVENT } = require('./fixtures/ssh-capture');

const TOK = 'tok-made-up-1';
const DEP = { flavor: 'ssh', host: 'user@box' };
const BARE = { ssh: 'user@box', webPort: 7901, deploy: DEP };
const HELD = { ssh: 'user@box', webPort: 7901, token: TOK, deploy: DEP };
const PIN = { keyType: 'ssh-ed25519', blob: 'AAAAC3NzaC1lZDI1NTE5AAAAIF0LhpqnG69Zlfw7WtuFEqPePLLceXsN10Lf+wFoAz4U', host: 'box.example', user: 'user', port: 22 };
const PINNED = { ...HELD, sshPin: PIN };
const PINNED_BARE = { ...BARE, sshPin: PIN };
const ELSEWHERE = { ssh: 'user@other', webPort: 7901, token: TOK, deploy: { flavor: 'ssh', host: 'user@other' } };
const OTHER_PORT = { ssh: 'user@box', remotePort: 7950, webPort: 7901, token: TOK, deploy: DEP };

function fakeSsh(runs, lines, exit, hang) {
  return (cmd, args) => {
    if (cmd !== 'ssh') throw new Error(`${cmd} may not run`);
    const one = { cmd, args, stdin: '' };
    runs.push(one);
    const child = new EventEmitter();
    child.pid = null;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = {
      on: () => {},
      write: (s) => { one.stdin += s; },
      end: () => setImmediate(() => {
        for (const l of lines) child.stdout.emit('data', Buffer.from(l + '\n'));
        if (hang) { hang(); return; }
        child.emit('exit', exit, null);
        child.emit('close', exit, null);
      }),
    };
    child.kill = () => {
      if (!hang) return;
      child.emit('exit', null, 'SIGKILL');
      child.emit('close', null, 'SIGKILL');
    };
    return child;
  };
}

const ANSWERS = {
  hello: async () => ({ app: 'clodex', host: 'box', version: '1.0.0', caps: ['a'] }),
  unauthorized: async () => { throw Object.assign(new CliError(EXIT.AUTH, 'deploy (verify) failed: unauthorized'), { status: 401 }); },
  dead: async () => { throw new CliError(EXIT.CONNECT, 'the tunnel ended'); },
};

const PLAIN = ['::step service', '::ok service', '::done'];

function settingsRun(pinDir) {
  const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'ssh-pin', name), 'utf8');
  return async (args) => ({
    code: 0, stderr: '',
    stdout: args[2] && args[2].startsWith('UserKnownHostsFile=')
      ? fixture('GP-pinned.txt').replace(/^userknownhostsfile .*$/m, `userknownhostsfile ${path.join(pinDir, '622986cb107e864d873a9e5d782f1967.pin')}`)
      : fixture('G-default.txt').replace(/^(userknownhostsfile|globalknownhostsfile) .*$/gm, `$1 ${path.join(pinDir, 'absent')}`),
  });
}

const noSsh = async () => { throw new Error('no other ssh call may run'); };

async function cli(argv, { contexts = {}, current = null, raw, lines = PLAIN, exit = 0, answer = 'hello', pin, capture = {}, contextsFile: sameFile, hang } = {}) {
  let stdout = '', stderr = '';
  const runs = [];
  const probes = [];
  const contextsFile = sameFile || path.join(mkTmpRoot('clodexctl-wiregate-'), 'contexts.json');
  if (!sameFile) fs.writeFileSync(contextsFile, raw === undefined ? JSON.stringify({ current, contexts }) : raw);
  const before = fs.readFileSync(contextsFile, 'utf8');
  const code = await run(argv, {
    stdout: (s) => (stdout += s), stderr: (s) => (stderr += s), env: {},
    spawnFn: fakeSsh(runs, lines, exit, hang), sleepFn: async () => { throw new Error('no wait may run'); },
    execFn: async () => { throw new Error('no vendor command may run'); },
    sshRunFn: pin ? settingsRun(path.join(path.dirname(contextsFile), 'pins')) : capture.sshRunFn || noSsh,
    sshReadFile: capture.sshReadFile || noSsh, sshBytesFn: capture.sshBytesFn || noSsh,
    probeHello: async (dest, port, opts) => { probes.push({ dest, port, token: opts.token, sshPin: opts.sshPin }); return ANSWERS[answer](); },
    probeVersion: async () => '1.0.0',
    probeActivity: async () => ({ ok: true, enabled: false, snapshot: null }),
    contextsFile,
  });
  assert.ok(!(stdout + stderr).includes(TOK), 'the token is in no output');
  const text = fs.readFileSync(contextsFile, 'utf8');
  return { code, stdout, stderr, runs, probes, contextsFile, unchanged: text === before, store: raw === undefined ? JSON.parse(text) : null };
}

const DEPLOY = ['deploy', 'node', 'box', '--ssh', 'user@box', '--repo', 'r', '--branch', 'm'];
const WITH_SSH = 'clodexctl: --wire-gate goes with --ssh\n';
const VALUES = 'clodexctl: --wire-gate takes enroll, node-only or open\n';

const REFUSED_ROWS = [
  ['a near spelling of enroll', [...DEPLOY, '--wire-gate', 'Enroll'], VALUES],
  ['another value', [...DEPLOY, '--wire-gate', 'Open'], VALUES],
  ['a name every object has', [...DEPLOY, '--wire-gate', 'constructor'], VALUES],
  ['an empty value', [...DEPLOY, '--wire-gate='], VALUES],
  ['the flag twice, two values', [...DEPLOY, '--wire-gate', 'node-only', '--wire-gate', 'open'], VALUES],
  ['the flag twice, one value', [...DEPLOY, '--wire-gate=open', '--wire-gate=open'], VALUES],
  ['no value', [...DEPLOY, '--wire-gate', '--dry-run'], 'clodexctl: flag --wire-gate needs a value\n'],
  ['enroll with --docker', ['deploy', 'node', 'box', '--docker', '--wire-gate', 'enroll'], WITH_SSH],
  ['--ssm', ['deploy', 'node', 'box', '--ssm', 'i-1', '--wire-gate', 'node-only'], WITH_SSH],
  ['--docker', ['deploy', 'node', 'box', '--docker', '--wire-gate', 'open'], WITH_SSH],
  ['--helm', ['deploy', 'node', 'box', '--helm', '--wire-gate', 'open'], WITH_SSH],
  ['--fargate', ['deploy', 'node', 'box', '--fargate', '--wire-gate', 'node-only'], WITH_SSH],
];

for (const [name, argv, want] of REFUSED_ROWS) {
  test(`--wire-gate is refused before anything runs: ${name}`, async () => {
    const r = await cli(argv);
    assert.deepStrictEqual([r.code, r.stdout, r.stderr], [EXIT.USAGE, '', want]);
    assert.deepStrictEqual([r.runs, r.probes, r.unchanged], [[], [], true]);
  });
}

const BASE = "export PORT='7900' REPO_URL='r' BRANCH='m' CLODEX_WEB_PAGE_FRESH='socket'";
const UPGRADE = ['upgrade', 'node', 'box', '--repo', 'r', '--branch', 'm'];
const PREAMBLE_ROWS = [
  ['deploy without the flag', DEPLOY, `${BASE} CLODEX_WIRE_GATE_FRESH='token'\n`],
  ['deploy --wire-gate node-only', [...DEPLOY, '--wire-gate', 'node-only'], `${BASE} CLODEX_WIRE_GATE_FRESH='token'\n`],
  ['deploy --wire-gate open', [...DEPLOY, '--wire-gate', 'open'], `${BASE} CLODEX_WIRE_GATE='decline'\n`],
  ['upgrade without the flag', UPGRADE, `${BASE} CLODEX_WIRE_GATE_FRESH='token'\n`],
];

for (const [name, argv, want] of PREAMBLE_ROWS) {
  test(`the bytes sent to the host: ${name}`, async () => {
    const r = await cli(argv, { contexts: { box: BARE } });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.strictEqual(r.runs.length, 1, 'ENTER: the verb made one ssh call');
    assert.deepStrictEqual(r.runs[0].args.slice(-2), ['user@box', 'bash -s']);
    assert.strictEqual(r.runs[0].stdin, want + D.readScript());
  });
}

const DRY_ROWS = [
  ['no flag', [], '  wire gate  enroll — a fresh node makes its wire token; this client pins the ssh host key first, then reads and saves the token (no --wire-gate: a first deploy works as enroll)', 'enroll'],
  ['node-only', ['--wire-gate', 'node-only'], '  wire gate  node-only — a fresh node makes its wire token; this client reads and saves none', 'node-only'],
  ['open', ['--wire-gate', 'open'], "  wire gate  open — no wire token: every local account on that host can use this node's wire", 'open'],
];

for (const [name, extra, line, mode] of DRY_ROWS) {
  test(`dry run: ${name}`, async () => {
    const plain = await cli([...DEPLOY, '--dry-run']);
    const r = await cli([...DEPLOY, ...extra, '--dry-run']);
    assert.strictEqual(r.code, 0, r.stderr);
    const rows = r.stdout.split('\n');
    assert.deepStrictEqual(rows.filter((l) => l.includes('wire gate')), [line]);
    assert.deepStrictEqual(rows.filter((l) => l !== line), plain.stdout.split('\n').filter((l) => l !== DRY_ROWS[0][2]));
    const j = await cli([...DEPLOY, ...extra, '--dry-run', '-o', 'json']);
    assert.deepStrictEqual(j.stdout.trim().split('\n').map((l) => JSON.parse(l)), [{
      type: 'dry-run', host: 'user@box', port: 7900, repo: 'r', branch: 'm', src: null, scriptBytes: D.readScript().length,
      claudeToken: false, noWirescope: false, webPage: null, wireGate: mode, ctxName: 'box',
    }]);
    assert.deepStrictEqual([r.runs, r.probes, r.unchanged, j.runs, j.probes, j.unchanged], [[], [], true, [], [], true]);
  });
}

const REFUSED_LINE = 'installed; anonymous access is refused; an authenticated connection was not checked';
const MADE_LINE = 'the node made its wire token and keeps it in ~/.config/clodex/tokens/remote-token on that host; this client did not read it';
const KEPT_LINE = 'the node kept the wire token it had; this client did not read it';
const VERIFIED = 'verified — clodex host=box version=1.0.0 on user@box:7900';
const VERIFY = { type: 'verify', ok: true, host: 'box', version: '1.0.0', caps: ['a'] };
const SAVED = ['context "box" saved — you can now: clodexctl --ctx box get sessions', '  see it in your browser: clodexctl web box'];
const UPDATED = ['context "box" updated — you can now: clodexctl --ctx box get sessions', '  see it in your browser: clodexctl web box'];
const KEPT_CTX = 'context "box" already exists — kept it (--force to overwrite). Use: clodexctl --ctx box get sessions';
const KEPT_ELSEWHERE = 'context "box" already exists — kept it (--force to overwrite). It is not a context for this ssh destination and port';
const DROP_LINE = 'context "box" held the wire token of the installation this deploy replaced; it was removed from the context';
const SAVED_NO_TOKEN = ['context "box" saved — it holds no wire token for this node; read it with: clodexctl patch node --read-wire-token -- box', '  see it in your browser: clodexctl web box'];
const UPDATED_NO_TOKEN = ['context "box" updated — it holds no wire token for this node; read it with: clodexctl patch node --read-wire-token -- box', '  see it in your browser: clodexctl web box'];
const KEPT_NO_TOKEN = 'context "box" already exists — kept it (--force to overwrite). It holds no wire token for this node; read it with: clodexctl patch node --read-wire-token -- box';
const NO_CTX_NO_TOKEN = 'context "box" holds no wire token for this node; read it with: clodexctl patch node --read-wire-token -- box';
const ENROLL_FIRST = 'installed; owner enrollment required: clodexctl patch node --read-wire-token -- box';
const NOWHERE = [
  'no context here reaches this node. Make one, then read the token into it: clodexctl create node <name> --ssh user@box',
  '  clodexctl patch node --read-wire-token -- <name>',
];
const NOWHERE_PORT = [
  'no context here reaches this node. Make one, then read the token into it: clodexctl create node <name> --ssh user@box --remote-port 8100',
  '  clodexctl patch node --read-wire-token -- <name>',
];
const NOWHERE_EVENT = { type: 'enrollment-required', name: null };
const OTHER_LINE = 'context "other" held the wire token of the installation this deploy replaced; it was removed from the context. Read the new one into it with: clodexctl patch node --read-wire-token -- other';
const OTHER_NO_GATE_LINE = 'context "other" held the wire token of the installation this deploy replaced; it was removed from the context. The node answered a call without a token, so the new one cannot be read into a context while the wire has no gate';
const ANSWERED_OTHERS = "the node reported a gated wire but answered a call without a token; while the wire has no gate, the node's new wire token cannot be read into any context";
const OTHER_EVENTS = [{ type: 'context', action: 'token-dropped', name: 'other' }, { type: 'enrollment-required', name: 'other' }];
const DROPPED = { type: 'context', action: 'token-dropped', name: 'box' };
const ENROLLMENT = { type: 'enrollment-required', name: 'box' };
const ADDED = { type: 'context', action: 'added', name: 'box', webPort: 7901 };
const OVERWRITTEN = { type: 'context', action: 'overwritten', name: 'box', webPort: 7901 };
const SKIPPED = { type: 'context', action: 'skipped', name: 'box', reason: 'exists — --force to overwrite' };
const NO_CTX = { type: 'context', action: 'skipped', reason: '--no-ctx' };
const OPEN_FIRST = "--wire-gate open: this node's wire gets no token; every local account on that host can use it";
const OPEN_LAST = "this node's wire has no token (--wire-gate open): every local account on that host can use it";
const ANSWERED = 'the node reported a gated wire but answered a call without a token';
const NOT_GATED = 'the node made a wire token but did not report a gated wire (wire-gate: open)';
const NO_GATE_WORD = 'the node made a wire token but did not report a gated wire (wire-gate: not reported)';
const HOLDS_NONE = "the node's wire asks for a token and this context holds none";
const NODE_REFUSED = "the node refused this context's wire token";

const failed = (message) => ({ type: 'error', reason: 'verify-failed', message });
const result = (mode, token, gate, anonymous, authenticated) => ({ type: 'wire-gate-result', mode, token, gate, anonymous, authenticated });

const NODE_ONLY = ['--wire-gate', 'node-only'];
const OPEN = ['--wire-gate', 'open'];

const ROWS = [
  {
    name: 'node-only: made and gated, a fresh context', argv: NODE_ONLY, words: ['created', 'gated'], answer: 'unauthorized',
    asked: [null], human: [REFUSED_LINE, MADE_LINE, ...SAVED_NO_TOKEN],
    events: [result('node-only', 'created', 'gated', 'refused', 'not-checked'), ADDED, ENROLLMENT],
    after: { current: 'box', contexts: { box: { ssh: 'user@box', webPort: 7901, deploy: { flavor: 'ssh', host: 'user@box' } } } },
  },
  {
    name: 'node-only: made and gated, a saved token and pin, --force', argv: [...NODE_ONLY, '--force'], contexts: { box: PINNED, other: HELD }, words: ['created', 'gated'], answer: 'unauthorized',
    asked: [null], pin: PIN, code: EXIT.AUTH, human: [DROP_LINE, OTHER_LINE, REFUSED_LINE, MADE_LINE, ...UPDATED_NO_TOKEN], error: ENROLL_FIRST,
    events: [DROPPED, ...OTHER_EVENTS, result('node-only', 'created', 'gated', 'refused', 'not-checked'), OVERWRITTEN, ENROLLMENT],
    after: { current: 'box', contexts: { box: PINNED_BARE, other: BARE } },
  },
  {
    name: 'node-only: made and gated, a saved token, no --force', argv: NODE_ONLY, contexts: { box: HELD, other: HELD }, current: 'other', words: ['created', 'gated'], answer: 'unauthorized',
    asked: [null], code: EXIT.AUTH, human: [DROP_LINE, OTHER_LINE, REFUSED_LINE, MADE_LINE, KEPT_NO_TOKEN], error: ENROLL_FIRST,
    events: [DROPPED, ...OTHER_EVENTS, result('node-only', 'created', 'gated', 'refused', 'not-checked'), SKIPPED, ENROLLMENT],
    after: { current: 'other', contexts: { box: BARE, other: BARE } },
  },
  {
    name: 'node-only: made and gated, --no-ctx', argv: [...NODE_ONLY, '--no-ctx'], words: ['created', 'gated'], answer: 'unauthorized',
    asked: [null], human: [REFUSED_LINE, MADE_LINE, ...NOWHERE],
    events: [result('node-only', 'created', 'gated', 'refused', 'not-checked'), NO_CTX, NOWHERE_EVENT],
  },
  {
    name: 'node-only: made and gated, answered without a token', argv: [...NODE_ONLY, '--force'], contexts: { box: HELD }, words: ['created', 'gated'],
    asked: [null], code: EXIT.SERVER, human: [DROP_LINE], error: ANSWERED,
    events: [DROPPED, result('node-only', 'created', 'gated', 'answered', 'not-checked'), failed(ANSWERED), ENROLLMENT],
    after: { current: null, contexts: { box: BARE } },
  },
  {
    name: 'node-only: made and gated, a context under another name held a token, answered without a token', argv: [...NODE_ONLY, '--force'], contexts: { box: HELD, other: HELD }, words: ['created', 'gated'],
    asked: [null], code: EXIT.SERVER, human: [DROP_LINE, OTHER_LINE], error: ANSWERED_OTHERS,
    events: [DROPPED, ...OTHER_EVENTS, result('node-only', 'created', 'gated', 'answered', 'not-checked'), failed(ANSWERED_OTHERS), ENROLLMENT],
    after: { current: null, contexts: { box: BARE, other: BARE } },
  },
  {
    name: 'no flag: made and gated, --no-ctx, a context under another name held a token, answered without a token', argv: ['--no-ctx'], contexts: { other: HELD }, words: ['created', 'gated'],
    asked: [null], code: EXIT.SERVER, human: [OTHER_LINE], error: ANSWERED_OTHERS,
    events: [...OTHER_EVENTS, result('default', 'created', 'gated', 'answered', 'not-checked'), failed(ANSWERED_OTHERS)],
    after: { current: null, contexts: { other: BARE } },
  },
  {
    name: 'node-only: made and gated, a context under another name held a token, the check fails another way', argv: [...NODE_ONLY, '--force'], contexts: { box: HELD, other: HELD }, words: ['created', 'gated'], answer: 'dead',
    asked: [null], code: EXIT.CONNECT, human: [DROP_LINE, OTHER_LINE, 'installed, but the wire did not answer through the tunnel: the tunnel ended'], error: 'the tunnel ended',
    events: [DROPPED, ...OTHER_EVENTS, result('node-only', 'created', 'gated', 'not-checked', 'not-checked'), failed('the tunnel ended'), ENROLLMENT],
    after: { current: null, contexts: { box: BARE, other: BARE } },
  },
  {
    name: 'node-only: made and open, a context under another name held a token', argv: [...NODE_ONLY, '--force'], contexts: { box: HELD, other: HELD }, words: ['created', 'open'],
    asked: [], code: EXIT.SERVER, human: [DROP_LINE, OTHER_NO_GATE_LINE], error: NOT_GATED,
    events: [DROPPED, ...OTHER_EVENTS, result('node-only', 'created', 'open', 'not-checked', 'not-checked'), failed(NOT_GATED), ENROLLMENT],
    after: { current: null, contexts: { box: BARE, other: BARE } },
  },
  {
    name: 'node-only: made and no gate word, a context under another name held a token', argv: [...NODE_ONLY, '--force'], contexts: { box: HELD, other: HELD }, words: ['created', null],
    asked: [], code: EXIT.SERVER, human: [DROP_LINE, OTHER_LINE], error: NO_GATE_WORD,
    events: [DROPPED, ...OTHER_EVENTS, result('node-only', 'created', null, 'not-checked', 'not-checked'), failed(NO_GATE_WORD), ENROLLMENT],
    after: { current: null, contexts: { box: BARE, other: BARE } },
  },
  {
    name: 'node-only: made and gated, the check fails another way', argv: [...NODE_ONLY, '--force'], contexts: { box: HELD }, words: ['created', 'gated'], answer: 'dead',
    asked: [null], code: EXIT.CONNECT, human: [DROP_LINE, 'installed, but the wire did not answer through the tunnel: the tunnel ended'], error: 'the tunnel ended',
    events: [DROPPED, result('node-only', 'created', 'gated', 'not-checked', 'not-checked'), failed('the tunnel ended'), ENROLLMENT],
    after: { current: null, contexts: { box: BARE } },
  },
  {
    name: 'node-only: made and open', argv: [...NODE_ONLY, '--force'], contexts: { box: HELD }, words: ['created', 'open'],
    asked: [], code: EXIT.SERVER, human: [DROP_LINE], error: NOT_GATED,
    events: [DROPPED, result('node-only', 'created', 'open', 'not-checked', 'not-checked'), failed(NOT_GATED), ENROLLMENT],
    after: { current: null, contexts: { box: BARE } },
  },
  {
    name: 'node-only: made and no gate word', argv: NODE_ONLY, words: ['created', null],
    asked: [], code: EXIT.SERVER, human: [], error: NO_GATE_WORD,
    events: [result('node-only', 'created', null, 'not-checked', 'not-checked'), failed(NO_GATE_WORD)],
  },
  {
    name: 'node-only: kept and gated, no saved token', argv: NODE_ONLY, words: ['kept', 'gated'], answer: 'unauthorized',
    asked: [null], human: ['the node made no new wire token (wire-token: kept, wire-gate: gated)', REFUSED_LINE, KEPT_LINE, ...SAVED_NO_TOKEN],
    events: [result('node-only', 'kept', 'gated', 'refused', 'not-checked'), ADDED, ENROLLMENT],
    after: { current: 'box', contexts: { box: BARE } },
  },
  {
    name: 'node-only: no token word and gated, no saved token', argv: [...NODE_ONLY, '--no-ctx'], words: [null, 'gated'], answer: 'unauthorized',
    asked: [null], human: ['the node made no new wire token (wire-token: not reported, wire-gate: gated)', REFUSED_LINE, KEPT_LINE, ...NOWHERE],
    events: [result('node-only', null, 'gated', 'refused', 'not-checked'), NO_CTX, NOWHERE_EVENT],
  },
  {
    name: 'node-only: kept and gated, no saved token, answered', argv: [...NODE_ONLY, '--force'], contexts: { box: BARE }, words: ['kept', 'gated'],
    asked: [null], code: EXIT.SERVER, human: ['the node made no new wire token (wire-token: kept, wire-gate: gated)'], error: ANSWERED,
    events: [result('node-only', 'kept', 'gated', 'answered', 'not-checked'), failed(ANSWERED)],
  },
  {
    name: 'node-only: kept and gated, a saved token that works', argv: [...NODE_ONLY, '--force'], contexts: { box: PINNED }, words: ['kept', 'gated'],
    asked: [TOK], pin: PIN, human: ['the node made no new wire token (wire-token: kept, wire-gate: gated)', VERIFIED, ...UPDATED],
    events: [result('node-only', 'kept', 'gated', 'not-checked', 'checked'), VERIFY, OVERWRITTEN],
    after: { current: 'box', contexts: { box: PINNED } },
  },
  {
    name: 'node-only: kept and gated, a saved token the node refuses', argv: [...NODE_ONLY, '--force'], contexts: { box: HELD }, words: ['kept', 'gated'], answer: 'unauthorized',
    asked: [TOK], code: EXIT.AUTH, human: ['the node made no new wire token (wire-token: kept, wire-gate: gated)', `installed, but ${NODE_REFUSED}`], error: NODE_REFUSED,
    events: [result('node-only', 'kept', 'gated', 'not-checked', 'not-checked'), failed(NODE_REFUSED)],
  },
  {
    name: 'node-only: neither word', argv: NODE_ONLY, words: [null, null],
    asked: [null], human: ['the node made no new wire token (wire-token: not reported, wire-gate: not reported)', VERIFIED, ...SAVED],
    events: [result('node-only', null, null, 'answered', 'not-checked'), VERIFY, ADDED],
    after: { current: 'box', contexts: { box: BARE } },
  },
  {
    name: 'node-only: none and open, a saved token', argv: [...NODE_ONLY, '--force'], contexts: { box: HELD }, words: ['none', 'open'],
    asked: [TOK], human: ['the node made no new wire token (wire-token: none, wire-gate: open)', VERIFIED, ...UPDATED],
    events: [result('node-only', 'none', 'open', 'not-checked', 'not-checked'), VERIFY, OVERWRITTEN],
    after: { current: 'box', contexts: { box: HELD } },
  },
  {
    name: 'node-only: none and open, but a call without a token is refused', argv: NODE_ONLY, words: ['none', 'open'], answer: 'unauthorized',
    asked: [null], code: EXIT.AUTH, human: ['the node made no new wire token (wire-token: none, wire-gate: open)', `installed, but ${HOLDS_NONE}`], error: HOLDS_NONE,
    events: [result('node-only', 'none', 'open', 'refused', 'not-checked'), failed(HOLDS_NONE)],
  },
  {
    name: 'open: declined and open, a fresh context', argv: OPEN, words: ['declined', 'open'],
    asked: [null], before: [OPEN_FIRST], human: [VERIFIED, ...SAVED, OPEN_LAST],
    events: [result('open', 'declined', 'open', 'answered', 'not-checked'), VERIFY, ADDED],
    after: { current: 'box', contexts: { box: BARE } },
  },
  {
    name: 'open: none and open, a context that is kept', argv: OPEN, contexts: { box: BARE }, words: ['none', 'open'],
    asked: [null], before: [OPEN_FIRST], human: [VERIFIED, KEPT_CTX, OPEN_LAST],
    events: [result('open', 'none', 'open', 'answered', 'not-checked'), VERIFY, SKIPPED],
  },
  {
    name: 'open: declined and open, a saved token, --force', argv: [...OPEN, '--force'], contexts: { box: HELD }, words: ['declined', 'open'],
    asked: [TOK], before: [OPEN_FIRST], human: [VERIFIED, ...UPDATED, OPEN_LAST],
    events: [result('open', 'declined', 'open', 'not-checked', 'not-checked'), VERIFY, OVERWRITTEN],
    after: { current: 'box', contexts: { box: HELD } },
  },
  {
    name: 'open: declined and open, --no-ctx', argv: [...OPEN, '--no-ctx'], words: ['declined', 'open'],
    asked: [null], before: [OPEN_FIRST], human: [VERIFIED, OPEN_LAST],
    events: [result('open', 'declined', 'open', 'answered', 'not-checked'), VERIFY, NO_CTX],
  },
  {
    name: 'open: declined and open, the check fails', argv: OPEN, words: ['declined', 'open'], answer: 'dead',
    asked: [null], code: EXIT.CONNECT, before: [OPEN_FIRST], human: ['installed, but the wire did not answer through the tunnel: the tunnel ended'], error: 'the tunnel ended',
    events: [result('open', 'declined', 'open', 'not-checked', 'not-checked'), failed('the tunnel ended')],
  },
  {
    name: 'open: neither word', argv: OPEN, words: [null, null],
    asked: [null], before: [OPEN_FIRST], human: ['the node did not confirm the choice (wire-token: not reported, wire-gate: not reported)', VERIFIED, ...SAVED],
    events: [result('open', null, null, 'answered', 'not-checked'), VERIFY, ADDED],
    after: { current: 'box', contexts: { box: BARE } },
  },
  {
    name: 'open: declined and gated, no saved token', argv: OPEN, words: ['declined', 'gated'], answer: 'unauthorized',
    asked: [null], code: EXIT.AUTH, before: [OPEN_FIRST], human: ['the node did not confirm the choice (wire-token: declined, wire-gate: gated)', `installed, but ${HOLDS_NONE}`], error: HOLDS_NONE,
    events: [result('open', 'declined', 'gated', 'refused', 'not-checked'), failed(HOLDS_NONE)],
  },
  {
    name: 'open: other and open', argv: [...OPEN, '--no-ctx'], words: ['other', 'open'],
    asked: [null], before: [OPEN_FIRST], human: ['the node did not confirm the choice (wire-token: other, wire-gate: open)', VERIFIED],
    events: [result('open', 'other', 'open', 'answered', 'not-checked'), VERIFY, NO_CTX],
  },
  {
    name: 'node-only: made and gated, a saved token and pin, --no-ctx', argv: [...NODE_ONLY, '--no-ctx'], contexts: { box: PINNED, other: HELD }, words: ['created', 'gated'], answer: 'unauthorized',
    asked: [null], pin: PIN, code: EXIT.AUTH, human: [DROP_LINE, OTHER_LINE, REFUSED_LINE, MADE_LINE, NO_CTX_NO_TOKEN], error: ENROLL_FIRST,
    events: [DROPPED, ...OTHER_EVENTS, result('node-only', 'created', 'gated', 'refused', 'not-checked'), NO_CTX, ENROLLMENT],
    after: { current: null, contexts: { box: PINNED_BARE, other: BARE } },
  },
  {
    name: 'node-only: made and gated, a saved context without a token', argv: NODE_ONLY, contexts: { box: BARE }, words: ['created', 'gated'], answer: 'unauthorized',
    asked: [null], code: EXIT.AUTH, human: [REFUSED_LINE, MADE_LINE, KEPT_NO_TOKEN], error: ENROLL_FIRST,
    events: [result('node-only', 'created', 'gated', 'refused', 'not-checked'), SKIPPED, ENROLLMENT],
  },
  {
    name: 'node-only: made and gated, the name is held for another destination', argv: NODE_ONLY, contexts: { box: ELSEWHERE }, words: ['created', 'gated'], answer: 'unauthorized',
    asked: [null], human: [REFUSED_LINE, MADE_LINE, KEPT_ELSEWHERE, ...NOWHERE],
    events: [result('node-only', 'created', 'gated', 'refused', 'not-checked'), SKIPPED, NOWHERE_EVENT],
  },
  {
    name: 'node-only: made and gated, the name is held for another port', argv: NODE_ONLY, contexts: { box: OTHER_PORT }, words: ['created', 'gated'], answer: 'unauthorized',
    asked: [null], human: [REFUSED_LINE, MADE_LINE, KEPT_ELSEWHERE, ...NOWHERE],
    events: [result('node-only', 'created', 'gated', 'refused', 'not-checked'), SKIPPED, NOWHERE_EVENT],
  },
  {
    name: 'node-only: made and gated, the name is held for another destination, --no-ctx', argv: [...NODE_ONLY, '--no-ctx'], contexts: { box: ELSEWHERE }, words: ['created', 'gated'], answer: 'unauthorized',
    asked: [null], human: [REFUSED_LINE, MADE_LINE, ...NOWHERE],
    events: [result('node-only', 'created', 'gated', 'refused', 'not-checked'), NO_CTX, NOWHERE_EVENT],
  },
  {
    name: 'node-only: made and gated, a contexts file that is not JSON, --no-ctx', argv: [...NODE_ONLY, '--no-ctx'], raw: 'not JSON', words: ['created', 'gated'], answer: 'unauthorized',
    asked: [null], human: [REFUSED_LINE, MADE_LINE, ...NOWHERE],
    events: [result('node-only', 'created', 'gated', 'refused', 'not-checked'), NO_CTX, NOWHERE_EVENT],
  },
  {
    name: 'node-only: kept and gated, a saved context without a token', argv: NODE_ONLY, contexts: { box: BARE }, words: ['kept', 'gated'], answer: 'unauthorized',
    asked: [null], human: ['the node made no new wire token (wire-token: kept, wire-gate: gated)', REFUSED_LINE, KEPT_LINE, KEPT_NO_TOKEN],
    events: [result('node-only', 'kept', 'gated', 'refused', 'not-checked'), SKIPPED, ENROLLMENT],
  },
  {
    name: 'node-only: kept and gated, a saved context without a token, --no-ctx', argv: [...NODE_ONLY, '--no-ctx'], contexts: { box: BARE }, words: ['kept', 'gated'], answer: 'unauthorized',
    asked: [null], human: ['the node made no new wire token (wire-token: kept, wire-gate: gated)', REFUSED_LINE, KEPT_LINE, NO_CTX_NO_TOKEN],
    events: [result('node-only', 'kept', 'gated', 'refused', 'not-checked'), NO_CTX, ENROLLMENT],
  },
  {
    name: 'no flag: kept and gated, a saved context without a token, --no-ctx', argv: ['--no-ctx'], contexts: { box: BARE }, words: ['kept', 'gated'], answer: 'unauthorized',
    asked: [null], code: EXIT.AUTH, human: [REFUSED_LINE, KEPT_LINE, NO_CTX_NO_TOKEN], error: ENROLL_FIRST,
    events: [result('default', 'kept', 'gated', 'refused', 'not-checked'), NO_CTX, ENROLLMENT],
  },
  {
    name: 'node-only: kept and gated, a saved token, no --force', argv: NODE_ONLY, contexts: { box: HELD }, words: ['kept', 'gated'],
    asked: [TOK], human: ['the node made no new wire token (wire-token: kept, wire-gate: gated)', VERIFIED, KEPT_CTX],
    events: [result('node-only', 'kept', 'gated', 'not-checked', 'checked'), VERIFY, SKIPPED],
  },
  {
    name: 'node-only: none and open, a saved token, no --force', argv: NODE_ONLY, contexts: { box: HELD }, words: ['none', 'open'],
    asked: [TOK], human: ['the node made no new wire token (wire-token: none, wire-gate: open)', VERIFIED, KEPT_CTX],
    events: [result('node-only', 'none', 'open', 'not-checked', 'not-checked'), VERIFY, SKIPPED],
  },
  {
    name: 'open: declined and open, a saved token, no --force', argv: OPEN, contexts: { box: HELD }, words: ['declined', 'open'],
    asked: [TOK], before: [OPEN_FIRST], human: [VERIFIED, KEPT_CTX, OPEN_LAST],
    events: [result('open', 'declined', 'open', 'not-checked', 'not-checked'), VERIFY, SKIPPED],
  },
  {
    name: 'no flag: made and gated, a saved token and pin, --force', argv: ['--force'], contexts: { box: PINNED, other: HELD }, words: ['created', 'gated'], answer: 'unauthorized',
    asked: [null], pin: PIN, code: EXIT.AUTH, human: [DROP_LINE, OTHER_LINE, REFUSED_LINE, MADE_LINE, ...UPDATED_NO_TOKEN], error: ENROLL_FIRST,
    events: [DROPPED, ...OTHER_EVENTS, result('default', 'created', 'gated', 'refused', 'not-checked'), OVERWRITTEN, ENROLLMENT],
    after: { current: 'box', contexts: { box: PINNED_BARE, other: BARE } },
  },
  {
    name: 'no flag: made and gated, --no-ctx', argv: ['--no-ctx'], words: ['created', 'gated'], answer: 'unauthorized',
    asked: [null], human: [REFUSED_LINE, MADE_LINE, ...NOWHERE],
    events: [result('default', 'created', 'gated', 'refused', 'not-checked'), NO_CTX, NOWHERE_EVENT],
  },
  {
    name: 'no flag: made and gated, another port, --no-ctx', argv: ['--no-ctx', '--port', '8100'], port: 8100, words: ['created', 'gated'], answer: 'unauthorized',
    asked: [null], human: [REFUSED_LINE, MADE_LINE, ...NOWHERE_PORT],
    events: [result('default', 'created', 'gated', 'refused', 'not-checked'), NO_CTX, NOWHERE_EVENT],
  },
  {
    name: 'no flag: made and gated, the name is held for another destination', argv: [], contexts: { box: ELSEWHERE }, words: ['created', 'gated'], answer: 'unauthorized',
    asked: [null], human: [REFUSED_LINE, MADE_LINE, KEPT_ELSEWHERE, ...NOWHERE],
    events: [result('default', 'created', 'gated', 'refused', 'not-checked'), SKIPPED, NOWHERE_EVENT],
  },
  {
    name: 'no flag: made and gated, --no-ctx, a context under another name reaches the node', argv: ['--no-ctx'], contexts: { other: BARE }, words: ['created', 'gated'], answer: 'unauthorized',
    asked: [null], human: [REFUSED_LINE, MADE_LINE],
    events: [result('default', 'created', 'gated', 'refused', 'not-checked'), NO_CTX],
  },
  {
    name: 'no flag: made and gated, --no-ctx, a context under another name held a token', argv: ['--no-ctx'], contexts: { other: HELD }, words: ['created', 'gated'], answer: 'unauthorized',
    asked: [null], human: [OTHER_LINE, REFUSED_LINE, MADE_LINE],
    events: [...OTHER_EVENTS, result('default', 'created', 'gated', 'refused', 'not-checked'), NO_CTX],
    after: { current: null, contexts: { other: BARE } },
  },
  {
    name: 'no flag: made and gated, --force, contexts of another destination and of another port keep their tokens', argv: ['--force'],
    contexts: { box: HELD, far: ELSEWHERE, port: OTHER_PORT, other: HELD }, words: ['created', 'gated'], answer: 'unauthorized',
    asked: [null], code: EXIT.AUTH, human: [DROP_LINE, OTHER_LINE, REFUSED_LINE, MADE_LINE, ...UPDATED_NO_TOKEN], error: ENROLL_FIRST,
    events: [DROPPED, ...OTHER_EVENTS, result('default', 'created', 'gated', 'refused', 'not-checked'), OVERWRITTEN, ENROLLMENT],
    after: { current: 'box', contexts: { box: BARE, far: ELSEWHERE, port: OTHER_PORT, other: BARE } },
  },
  {
    name: 'no flag: made and gated, --no-ctx, two contexts under other names, one with a pin', argv: ['--no-ctx'], contexts: { a: HELD, b: PINNED }, words: ['created', 'gated'], answer: 'unauthorized',
    asked: [null], human: [
      'context "a" held the wire token of the installation this deploy replaced; it was removed from the context. Read the new one into it with: clodexctl patch node --read-wire-token -- a',
      'context "b" held the wire token of the installation this deploy replaced; it was removed from the context. Read the new one into it with: clodexctl patch node --read-wire-token -- b',
      REFUSED_LINE, MADE_LINE,
    ],
    events: [
      { type: 'context', action: 'token-dropped', name: 'a' }, { type: 'enrollment-required', name: 'a' },
      { type: 'context', action: 'token-dropped', name: 'b' }, { type: 'enrollment-required', name: 'b' },
      result('default', 'created', 'gated', 'refused', 'not-checked'), NO_CTX,
    ],
    after: { current: null, contexts: { a: BARE, b: PINNED_BARE } },
  },
  {
    name: 'no flag: made and gated, --no-ctx, a key of the file that is no valid name', argv: ['--no-ctx'], contexts: { 'a b;c': HELD, other: HELD }, words: ['created', 'gated'], answer: 'unauthorized',
    asked: [null], human: [
      'context "a b;c" held the wire token of the installation this deploy replaced; it was removed from the context. Read the new one into it with: clodexctl patch node --read-wire-token -- <name>',
      OTHER_LINE, REFUSED_LINE, MADE_LINE,
    ],
    events: [
      { type: 'context', action: 'token-dropped', name: 'a b;c' }, { type: 'enrollment-required', name: 'a b;c' }, ...OTHER_EVENTS,
      result('default', 'created', 'gated', 'refused', 'not-checked'), NO_CTX,
    ],
    after: { current: null, contexts: { 'a b;c': BARE, other: BARE } },
  },
  {
    name: 'no flag: made and open', argv: ['--force'], contexts: { box: HELD }, words: ['created', 'open'],
    asked: [], code: EXIT.SERVER, human: [DROP_LINE], error: NOT_GATED,
    events: [DROPPED, result('default', 'created', 'open', 'not-checked', 'not-checked'), failed(NOT_GATED), ENROLLMENT],
    after: { current: null, contexts: { box: BARE } },
  },
  {
    name: 'no flag: made and gated, a saved context without a token, answered without a token', argv: [], contexts: { box: BARE }, words: ['created', 'gated'],
    asked: [null], code: EXIT.SERVER, human: [], error: ANSWERED,
    events: [result('default', 'created', 'gated', 'answered', 'not-checked'), failed(ANSWERED), ENROLLMENT],
  },
  {
    name: 'no flag: kept and gated, a saved token that works', argv: ['--force'], contexts: { box: PINNED }, words: ['kept', 'gated'],
    asked: [TOK], pin: PIN, human: [VERIFIED, ...UPDATED], events: [VERIFY, OVERWRITTEN],
    after: { current: 'box', contexts: { box: PINNED } },
  },
  {
    name: 'no flag: kept and gated, a saved token that works, a context under another name keeps its token', argv: ['--force'], contexts: { box: PINNED, other: HELD }, words: ['kept', 'gated'],
    asked: [TOK], pin: PIN, human: [VERIFIED, ...UPDATED], events: [VERIFY, OVERWRITTEN],
    after: { current: 'box', contexts: { box: PINNED, other: HELD } },
  },
  {
    name: 'no flag: kept and gated, a saved context with a pin and no token', argv: [], contexts: { box: PINNED_BARE }, words: ['kept', 'gated'], answer: 'unauthorized',
    asked: [null], pin: PIN, code: EXIT.AUTH, human: [REFUSED_LINE, KEPT_LINE, KEPT_NO_TOKEN], error: ENROLL_FIRST,
    events: [result('default', 'kept', 'gated', 'refused', 'not-checked'), SKIPPED, ENROLLMENT],
  },
  {
    name: 'no flag: kept and gated, a saved context without a token', argv: [], contexts: { box: BARE }, words: ['kept', 'gated'], answer: 'unauthorized',
    asked: [null], code: EXIT.AUTH, human: [REFUSED_LINE, KEPT_LINE, KEPT_NO_TOKEN], error: ENROLL_FIRST,
    events: [result('default', 'kept', 'gated', 'refused', 'not-checked'), SKIPPED, ENROLLMENT],
  },
  {
    name: 'no flag: kept and gated, a saved context without a token, --force', argv: ['--force'], contexts: { box: BARE }, words: ['kept', 'gated'], answer: 'unauthorized',
    asked: [null], code: EXIT.AUTH, human: [REFUSED_LINE, KEPT_LINE, ...UPDATED_NO_TOKEN], error: ENROLL_FIRST,
    events: [result('default', 'kept', 'gated', 'refused', 'not-checked'), OVERWRITTEN, ENROLLMENT],
    after: { current: 'box', contexts: { box: BARE } },
  },
  {
    name: 'no flag: no token word and gated, a saved context without a token', argv: [], contexts: { box: BARE }, words: [null, 'gated'], answer: 'unauthorized',
    asked: [null], code: EXIT.AUTH, human: [REFUSED_LINE, KEPT_LINE, KEPT_NO_TOKEN], error: ENROLL_FIRST,
    events: [result('default', null, 'gated', 'refused', 'not-checked'), SKIPPED, ENROLLMENT],
  },
  {
    name: 'no flag: kept and gated, --no-ctx', argv: ['--no-ctx'], words: ['kept', 'gated'], answer: 'unauthorized',
    asked: [null], human: [REFUSED_LINE, KEPT_LINE, ...NOWHERE],
    events: [result('default', 'kept', 'gated', 'refused', 'not-checked'), NO_CTX, NOWHERE_EVENT],
  },
  {
    name: 'no flag: other and gated, a saved context without a token', argv: [], contexts: { box: BARE }, words: ['other', 'gated'], answer: 'unauthorized',
    asked: [null], code: EXIT.AUTH, human: [REFUSED_LINE, KEPT_LINE, KEPT_NO_TOKEN], error: ENROLL_FIRST,
    events: [result('default', 'other', 'gated', 'refused', 'not-checked'), SKIPPED, ENROLLMENT],
  },
  {
    name: 'no flag: kept and gated, a saved context without a token, answered without a token', argv: [], contexts: { box: BARE }, words: ['kept', 'gated'],
    asked: [null], code: EXIT.SERVER, human: [], error: ANSWERED,
    events: [result('default', 'kept', 'gated', 'answered', 'not-checked'), failed(ANSWERED)],
  },
  {
    name: 'no flag: kept and gated, the name is held for another destination', argv: [], contexts: { box: ELSEWHERE }, words: ['kept', 'gated'], answer: 'unauthorized',
    asked: [null], human: [REFUSED_LINE, KEPT_LINE, KEPT_ELSEWHERE, ...NOWHERE],
    events: [result('default', 'kept', 'gated', 'refused', 'not-checked'), SKIPPED, NOWHERE_EVENT],
  },
  {
    name: 'no flag: kept and gated, a saved token the node refuses', argv: ['--force'], contexts: { box: HELD }, words: ['kept', 'gated'], answer: 'unauthorized',
    asked: [TOK], code: EXIT.AUTH, human: [`installed, but ${NODE_REFUSED}`], error: NODE_REFUSED, events: [failed(NODE_REFUSED)],
  },
  {
    name: 'no flag: none and open, a saved context without a token', argv: [], contexts: { box: BARE }, words: ['none', 'open'],
    asked: [null], human: [VERIFIED, KEPT_CTX], events: [VERIFY, SKIPPED],
  },
  {
    name: 'no flag: declined and open, --no-ctx', argv: ['--no-ctx'], words: ['declined', 'open'],
    asked: [null], human: [VERIFIED], events: [VERIFY, NO_CTX],
  },
  {
    name: 'no flag: other and open, a saved token', argv: ['--force'], contexts: { box: HELD }, words: ['other', 'open'],
    asked: [TOK], human: [VERIFIED, ...UPDATED], events: [VERIFY, OVERWRITTEN],
    after: { current: 'box', contexts: { box: HELD } },
  },
  {
    name: 'no flag: neither word, a saved context without a token', argv: [], contexts: { box: BARE }, words: [null, null],
    asked: [null], human: [VERIFIED, KEPT_CTX], events: [VERIFY, SKIPPED],
  },
];

for (const row of ROWS) {
  const [token, gate] = row.words;
  const lines = ['::step service', ...(token ? [`::wire-token ${token}`] : []), ...(gate ? [`::wire-gate ${gate}`] : []), '::ok service', '::done'];
  const installer = [
    { type: 'step', name: 'service' }, ...(token ? [{ type: 'wire-token', state: token }] : []), ...(gate ? [{ type: 'wire-gate', state: gate }] : []),
    { type: 'ok', name: 'service' }, { type: 'done' },
  ];
  const common = (r) => {
    assert.deepStrictEqual([r.code, r.stderr], [row.code || 0, row.error ? `clodexctl: ${row.error}\n` : '']);
    assert.deepStrictEqual(r.probes, row.asked.map((t) => ({ dest: 'user@box', port: row.port || 7900, token: t, sshPin: row.pin })));
    assert.strictEqual(r.runs.length, 1, 'the verb made one ssh call');
    if (row.events.includes(NOWHERE_EVENT)) assert.doesNotMatch(r.stdout + r.stderr, /patch node --read-wire-token -- box/);
    if (row.after) assert.deepStrictEqual(r.store, row.after);
    else assert.strictEqual(r.unchanged, true, 'the contexts file has the bytes it had');
  };
  test(`after the install, ${row.name}`, async () => {
    const r = await cli([...DEPLOY, ...row.argv], { ...row, lines });
    common(r);
    assert.deepStrictEqual(r.stdout.split('\n'), [...(row.before || []), '→ service …', '  service ok', ...row.human, '']);
  });
  test(`after the install, -o json, ${row.name}`, async () => {
    const r = await cli([...DEPLOY, ...row.argv, '-o', 'json'], { ...row, lines });
    common(r);
    assert.deepStrictEqual(r.stdout.trim().split('\n').map((l) => JSON.parse(l)), [...installer, ...row.events]);
    if (row.events.some((e) => e.anonymous === 'refused')) assert.doesNotMatch(r.stdout, /verified/);
  });
}

test('upgrade: the host made a new token, so the saved one is dropped and the run ends with the owner enrollment', async () => {
  const lines = ['::step service', '::wire-token created', '::wire-gate gated', '::ok service', '::done'];
  const opts = { contexts: { box: PINNED, other: HELD }, current: 'other', pin: PIN, lines, answer: 'unauthorized' };
  const text = await cli(UPGRADE, opts);
  const rows = text.stdout.split('\n');
  const start = rows.indexOf('→ service …');
  assert.ok(start > 0, 'ENTER: the installer ran after the upgrade head');
  assert.deepStrictEqual(rows.slice(start), ['→ service …', '  service ok', DROP_LINE, OTHER_LINE, REFUSED_LINE, MADE_LINE, ...UPDATED_NO_TOKEN, '']);
  const json = await cli([...UPGRADE, '-o', 'json'], opts);
  const events = json.stdout.trim().split('\n').map((l) => JSON.parse(l));
  const first = events.findIndex((e) => e.type === 'step');
  assert.ok(first >= 0, 'ENTER: the installer ran');
  assert.deepStrictEqual(events.slice(first), [
    { type: 'step', name: 'service' }, { type: 'wire-token', state: 'created' }, { type: 'wire-gate', state: 'gated' }, { type: 'ok', name: 'service' }, { type: 'done' },
    DROPPED, ...OTHER_EVENTS, result('default', 'created', 'gated', 'refused', 'not-checked'), OVERWRITTEN, ENROLLMENT,
  ]);
  for (const r of [text, json]) {
    assert.deepStrictEqual([r.code, r.stderr], [4, `clodexctl: ${ENROLL_FIRST}\n`]);
    assert.deepStrictEqual([r.probes, r.runs.length], [[{ dest: 'user@box', port: 7900, token: null, sshPin: PIN }], 1]);
    assert.deepStrictEqual(r.store, { current: 'other', contexts: { box: PINNED_BARE, other: BARE } });
  }
});

test('upgrade: the host made a new token and the node answers a call without one, so the read named for another context is said not to work', async () => {
  const lines = ['::step service', '::wire-token created', '::wire-gate gated', '::ok service', '::done'];
  const r = await cli(UPGRADE, { contexts: { box: HELD, other: HELD }, current: 'other', lines });
  const rows = r.stdout.split('\n');
  const start = rows.indexOf('→ service …');
  assert.ok(start > 0, 'ENTER: the installer ran after the upgrade head');
  assert.deepStrictEqual(rows.slice(start), ['→ service …', '  service ok', DROP_LINE, OTHER_LINE, '']);
  assert.deepStrictEqual([r.code, r.stderr], [1, `clodexctl: ${ANSWERED_OTHERS}\n`]);
});

test('upgrade: the host kept a token this client does not hold, so the run ends with the owner enrollment and no success', async () => {
  const lines = ['::step service', '::wire-token kept', '::wire-gate gated', '::ok service', '::done'];
  const opts = { contexts: { box: BARE }, current: 'box', lines, answer: 'unauthorized' };
  const text = await cli(UPGRADE, opts);
  const rows = text.stdout.split('\n');
  const start = rows.indexOf('→ service …');
  assert.ok(start > 0, 'ENTER: the installer ran after the upgrade head');
  assert.deepStrictEqual(rows.slice(start), ['→ service …', '  service ok', REFUSED_LINE, KEPT_LINE, ...UPDATED_NO_TOKEN, '']);
  const json = await cli([...UPGRADE, '-o', 'json'], opts);
  const events = json.stdout.trim().split('\n').map((l) => JSON.parse(l));
  const first = events.findIndex((e) => e.type === 'step');
  assert.ok(first >= 0, 'ENTER: the installer ran');
  assert.deepStrictEqual(events.slice(first), [
    { type: 'step', name: 'service' }, { type: 'wire-token', state: 'kept' }, { type: 'wire-gate', state: 'gated' }, { type: 'ok', name: 'service' }, { type: 'done' },
    result('default', 'kept', 'gated', 'refused', 'not-checked'), OVERWRITTEN, ENROLLMENT,
  ]);
  assert.deepStrictEqual(events.filter((e) => e.type === 'upgrade' && e.ok === true), []);
  for (const r of [text, json]) {
    assert.deepStrictEqual([r.code, r.stderr], [4, `clodexctl: ${ENROLL_FIRST}\n`]);
    assert.deepStrictEqual([r.probes, r.runs.length], [[{ dest: 'user@box', port: 7900, token: null, sshPin: undefined }], 1]);
    assert.deepStrictEqual(r.store, { current: 'box', contexts: { box: BARE } });
  }
});

const UNREMOVED_ROWS = [
  {
    name: 'the name of the run and another', argv: [], contexts: { box: HELD, other: HELD }, asked: { box: BARE, other: BARE }, after: [],
    text: 'the node made a new wire token, but the old one could not be removed from these contexts: "box", "other"; remove it from each by hand, then read the new one with: clodexctl patch node --read-wire-token -- <name>',
  },
  {
    name: 'another name only, --no-ctx', argv: ['--no-ctx'], contexts: { other: HELD }, asked: { other: BARE }, after: [],
    text: 'the node made a new wire token, but the old one could not be removed from these contexts: "other"; remove it from each by hand, then read the new one with: clodexctl patch node --read-wire-token -- <name>',
  },
  {
    name: 'another name only, the name of the run holds no token', argv: [], contexts: { box: BARE, other: HELD }, asked: { box: BARE, other: BARE }, after: [ENROLLMENT],
    text: 'the node made a new wire token, but the old one could not be removed from these contexts: "other"; remove it from each by hand, then read the new one with: clodexctl patch node --read-wire-token -- <name>',
  },
];
for (const row of UNREMOVED_ROWS) test(`no flag: a save that throws names every context that held the old token: ${row.name}`, async (t) => {
  const asked = [];
  t.mock.method(contextsModule, 'save', (store) => {
    asked.push(JSON.parse(JSON.stringify(store.contexts)));
    throw new Error("EACCES: permission denied, open '/made-up/contexts.json'");
  });
  const opts = { contexts: row.contexts, lines: ['::step service', '::wire-token created', '::wire-gate gated', '::ok service', '::done'] };
  const text = await cli([...DEPLOY, ...row.argv], opts);
  assert.deepStrictEqual(text.stdout.split('\n'), ['→ service …', '  service ok', '']);
  const json = await cli([...DEPLOY, ...row.argv, '-o', 'json'], opts);
  assert.deepStrictEqual(json.stdout.trim().split('\n').map((l) => JSON.parse(l)), [
    { type: 'step', name: 'service' }, { type: 'wire-token', state: 'created' }, { type: 'wire-gate', state: 'gated' }, { type: 'ok', name: 'service' }, { type: 'done' },
    failed(row.text), ...row.after,
  ]);
  assert.deepStrictEqual(asked, [row.asked, row.asked], 'each run asked for one save that covers every context');
  for (const r of [text, json]) {
    assert.deepStrictEqual([r.code, r.stderr], [EXIT.SERVER, `clodexctl: ${row.text}\n`]);
    assert.deepStrictEqual([r.probes, r.unchanged, r.runs.length], [[], true, 1]);
    assert.doesNotMatch(r.stdout + r.stderr, /EACCES|contexts\.json/);
  }
});

test('no flag: a save that throws names no token read for the other contexts when the installer found no gate', async (t) => {
  const text = 'the node made a new wire token, but the old one could not be removed from these contexts: "other"; remove it from each by hand. The node answered a call without a token, so the new one cannot be read into a context while the wire has no gate';
  t.mock.method(contextsModule, 'save', () => { throw new Error('EACCES'); });
  const r = await cli([...DEPLOY, '--no-ctx'], { contexts: { other: HELD }, lines: ['::step service', '::wire-token created', '::wire-gate open', '::fail service wire-gate-not-in-effect'], exit: 1 });
  assert.deepStrictEqual([r.code, r.stderr, r.unchanged, r.runs.length], [1, `clodexctl: ${text}\n`, true, 1]);
});

const UNREMOVED ='the node made a new wire token, but the old one could not be removed from context "box"; remove it by hand, then read the new one with: clodexctl patch node --read-wire-token -- box';

test('no flag: a save that throws names no token read for the run\'s own context when the installer found no gate', async (t) => {
  const text = 'the node made a new wire token, but the old one could not be removed from context "box"; remove it by hand. The node answered a call without a token, so the new one cannot be read into a context while the wire has no gate';
  t.mock.method(contextsModule, 'save', () => { throw new Error('EACCES'); });
  const r = await cli(DEPLOY, { contexts: { box: HELD }, lines: ['::step service', '::wire-token created', '::wire-gate open', '::fail service wire-gate-not-in-effect'], exit: 1 });
  assert.deepStrictEqual([r.code, r.stderr, r.unchanged, r.runs.length], [1, `clodexctl: ${text}\n`, true, 1]);
});

for (const [mode, extra] of [['node-only', NODE_ONLY], ['no flag', []]]) test(`${mode}: a save that throws stops the run before the check, and names no path`, async (t) => {
  const refused = t.mock.method(contextsModule, 'save', () => { throw new Error("EACCES: permission denied, open '/made-up/contexts.json'"); });
  const lines = ['::step service', '::wire-token created', '::wire-gate gated', '::ok service', '::done'];
  const text = await cli([...DEPLOY, ...extra], { contexts: { box: HELD }, lines });
  assert.deepStrictEqual(text.stdout.split('\n'), ['→ service …', '  service ok', '']);
  const json = await cli([...DEPLOY, ...extra, '-o', 'json'], { contexts: { box: HELD }, lines });
  assert.deepStrictEqual(json.stdout.trim().split('\n').map((l) => JSON.parse(l)), [
    { type: 'step', name: 'service' }, { type: 'wire-token', state: 'created' }, { type: 'wire-gate', state: 'gated' }, { type: 'ok', name: 'service' }, { type: 'done' },
    failed(UNREMOVED),
  ]);
  assert.strictEqual(refused.mock.callCount(), 2, 'ENTER: each run asked for the save');
  for (const r of [text, json]) {
    assert.deepStrictEqual([r.code, r.stderr], [EXIT.SERVER, `clodexctl: ${UNREMOVED}\n`]);
    assert.deepStrictEqual([r.probes, r.unchanged, r.runs.length], [[], true, 1]);
    assert.doesNotMatch(r.stdout + r.stderr, /EACCES|contexts\.json/);
  }
});

const OLD_AND_PIN = { box: PINNED, other: HELD };
const WITHOUT_OLD = { current: null, contexts: { box: PINNED_BARE, other: BARE } };
const STEP = ['::step service'];
const FAILED_1 = 'deploy failed on user@box (exit 1)';
const NO_SSH = "ssh could not connect to user@box over this context's ssh host key pin (auth, host, network, or a host key that is not the pinned one); ssh's own lines above say which";
const NEEDS_ROOT = 'deploy needs root on user@box. Run these on the box, then run the same deploy command again, with the same flags:';
const INSTALLER_ROWS = [
  {
    name: 'made, then no answer on the wire', lines: [...STEP, '::wire-token created', '::fail verify no-hello-on-7900-after-30s'], exit: 1, code: EXIT.SERVER, error: FAILED_1,
    human: ['  verify FAILED — no-hello-on-7900-after-30s', DROP_LINE, OTHER_LINE],
    events: [{ type: 'wire-token', state: 'created' }, { type: 'fail', name: 'verify', reason: 'no-hello-on-7900-after-30s' }, DROPPED, ...OTHER_EVENTS, { type: 'error', reason: 'failed', code: 1 }, ENROLLMENT],
    after: WITHOUT_OLD,
  },
  {
    name: 'made, then the gate is not in effect', lines: [...STEP, '::wire-token created', '::wire-gate open', '::fail service wire-gate-not-in-effect'], exit: 1, code: EXIT.SERVER, error: FAILED_1,
    human: ['  service FAILED — wire-gate-not-in-effect', DROP_LINE, OTHER_NO_GATE_LINE],
    events: [{ type: 'wire-token', state: 'created' }, { type: 'wire-gate', state: 'open' }, { type: 'fail', name: 'service', reason: 'wire-gate-not-in-effect' }, DROPPED, ...OTHER_EVENTS, { type: 'error', reason: 'failed', code: 1 }, ENROLLMENT],
    after: WITHOUT_OLD,
  },
  {
    name: 'made, then the gate is not in effect and the node is stopped', lines: [...STEP, '::wire-token created', '::wire-gate stopped', '::fail service wire-gate-not-in-effect'], exit: 1, code: EXIT.SERVER, error: FAILED_1,
    human: ['  service FAILED — wire-gate-not-in-effect', DROP_LINE, OTHER_NO_GATE_LINE],
    events: [{ type: 'wire-token', state: 'created' }, { type: 'wire-gate', state: 'stopped' }, { type: 'fail', name: 'service', reason: 'wire-gate-not-in-effect' }, DROPPED, ...OTHER_EVENTS, { type: 'error', reason: 'failed', code: 1 }, ENROLLMENT],
    after: WITHOUT_OLD,
  },
  {
    name: 'made, then the gate is not in effect and the node could not be stopped', lines: [...STEP, '::wire-token created', '::wire-gate open-not-stopped'], exit: 255, code: EXIT.CONNECT, error: NO_SSH,
    human: [DROP_LINE, OTHER_NO_GATE_LINE], events: [{ type: 'wire-token', state: 'created' }, { type: 'wire-gate', state: 'open-not-stopped' }, DROPPED, ...OTHER_EVENTS, ENROLLMENT],
    after: WITHOUT_OLD,
  },
  {
    name: 'made, then ssh ends with 255', lines: [...STEP, '::wire-token created'], exit: 255, code: EXIT.CONNECT, error: NO_SSH,
    human: [DROP_LINE, OTHER_LINE], events: [{ type: 'wire-token', state: 'created' }, DROPPED, ...OTHER_EVENTS, ENROLLMENT],
    after: WITHOUT_OLD,
  },
  {
    name: 'made, then ssh ends without the last word', lines: [...STEP, '::wire-token created'], exit: 0, code: EXIT.SERVER, error: 'deploy failed on user@box (exit 0)',
    human: [DROP_LINE, OTHER_LINE], events: [{ type: 'wire-token', state: 'created' }, DROPPED, ...OTHER_EVENTS, { type: 'error', reason: 'failed', code: 0 }, ENROLLMENT],
    after: WITHOUT_OLD,
  },
  {
    name: 'made, then root is needed', lines: [...STEP, '::wire-token created', '::sudo-cmd sudo made-up'], exit: 42, code: EXIT.SERVER, error: 'deploy incomplete — 1 sudo command(s) must be run on user@box first',
    human: ['    sudo made-up', DROP_LINE, OTHER_LINE, '', NEEDS_ROOT, '  sudo made-up'],
    events: [{ type: 'wire-token', state: 'created' }, { type: 'sudo-cmd', command: 'sudo made-up' }, DROPPED, ...OTHER_EVENTS, { type: 'error', reason: 'need-sudo', sudoCmds: ['sudo made-up'] }, ENROLLMENT],
    after: WITHOUT_OLD,
  },
  {
    name: 'kept, then no answer on the wire', lines: [...STEP, '::wire-token kept', '::fail verify no-hello-on-7900-after-30s'], exit: 1, code: EXIT.SERVER, error: FAILED_1,
    human: ['  verify FAILED — no-hello-on-7900-after-30s'],
    events: [{ type: 'wire-token', state: 'kept' }, { type: 'fail', name: 'verify', reason: 'no-hello-on-7900-after-30s' }, { type: 'error', reason: 'failed', code: 1 }],
  },
  {
    name: 'no token word, then a failure', lines: [...STEP, '::fail service restart-failed'], exit: 1, code: EXIT.SERVER, error: FAILED_1,
    human: ['  service FAILED — restart-failed'],
    events: [{ type: 'fail', name: 'service', reason: 'restart-failed' }, { type: 'error', reason: 'failed', code: 1 }],
  },
];
for (const [mode, extra] of [['node-only', NODE_ONLY], ['no flag', []]]) for (const row of INSTALLER_ROWS) {
  test(`${mode}: the installer does not finish: ${row.name}`, async () => {
    const opts = { contexts: OLD_AND_PIN, pin: PIN, lines: row.lines, exit: row.exit };
    const text = await cli([...DEPLOY, ...extra], opts);
    assert.deepStrictEqual(text.stdout.split('\n'), ['→ service …', ...row.human, '']);
    const json = await cli([...DEPLOY, ...extra, '-o', 'json'], opts);
    assert.deepStrictEqual(json.stdout.trim().split('\n').map((l) => JSON.parse(l)), [{ type: 'step', name: 'service' }, ...row.events]);
    for (const r of [text, json]) {
      assert.deepStrictEqual([r.code, r.stderr], [row.code, `clodexctl: ${row.error}\n`]);
      assert.deepStrictEqual([r.probes, r.runs.length], [[], 1]);
      if (row.after) assert.deepStrictEqual(r.store, row.after);
      else assert.strictEqual(r.unchanged, true, 'the contexts file has the bytes it had');
    }
  });
}

test('no flag: with a contexts file that cannot be read the run is no first deploy, and stops as it did', async () => {
  const raw = 'not JSON';
  const real = await cli(DEPLOY, { raw });
  assert.strictEqual(real.code, EXIT.USAGE);
  assert.match(real.stderr, /^clodexctl: contexts file is not valid JSON: /);
  assert.strictEqual(real.stdout, '');
  const text = await cli([...DEPLOY, '--dry-run'], { raw });
  assert.deepStrictEqual(text.stdout.split('\n').filter((l) => l.includes('wire gate')), ['  wire gate  default — a host with no installation makes its wire token; this client reads and saves none']);
  const json = await cli([...DEPLOY, '--dry-run', '-o', 'json'], { raw });
  assert.strictEqual(JSON.parse(json.stdout).wireGate, null);
  for (const r of [real, text, json]) assert.deepStrictEqual([r.runs, r.probes, r.unchanged], [[], [], true]);
});

test('no flag: a first run that stopped after the token was made is finished by the same command', async () => {
  const stopped = ['::step service', '::wire-token created', '::fail service restart-failed'];
  const again = ['::step service', '::wire-token kept', '::wire-gate gated', '::ok service', '::done'];
  for (const extra of [[], ['-o', 'json']]) {
    const argv = [...DEPLOY, ...extra];
    const captures = [captureFakes(), captureFakes()];
    const first = await cli(argv, { lines: stopped, exit: 1, capture: captures[0] });
    assert.deepStrictEqual([first.code, first.stderr], [EXIT.SERVER, `clodexctl: ${FAILED_1}\n`]);
    assert.deepStrictEqual([first.probes, first.runs.length, first.unchanged], [[], 1, true]);
    assert.deepStrictEqual(first.store, { current: null, contexts: {} });
    const second = await cli(argv, { contextsFile: first.contextsFile, lines: again, answer: 'unauthorized', capture: captures[1] });
    assert.deepStrictEqual([second.code, second.stderr], [0, '']);
    assert.deepStrictEqual(captures.map((c) => c.calls), [CAPTURE_CALLS, CAPTURE_CALLS]);
    assert.deepStrictEqual(second.probes, [{ dest: 'user@box', port: 7900, token: null, sshPin: undefined }]);
    assert.strictEqual(second.runs.length, 1, 'the verb made one ssh call');
    assert.deepStrictEqual(second.store, { current: 'box', contexts: { box: BARE } });
    assert.strictEqual(second.contextsFile, first.contextsFile);
    if (extra.length) {
      assert.deepStrictEqual(second.stdout.trim().split('\n').map((l) => JSON.parse(l)), [
        FIRST_EVENT,
        { type: 'step', name: 'service' }, { type: 'wire-token', state: 'kept' }, { type: 'wire-gate', state: 'gated' }, { type: 'ok', name: 'service' }, { type: 'done' },
        result('enroll', 'kept', 'gated', 'refused', 'not-checked'), ADDED, ENROLLMENT,
      ]);
    } else assert.deepStrictEqual(second.stdout.split('\n'), [FIRST_LINE, '→ service …', '  service ok', 'the node made no new wire token (wire-token: kept, wire-gate: gated)', REFUSED_LINE, KEPT_LINE, ...SAVED_NO_TOKEN, '']);
  }
});

test('open: the installer stops, and the run fails as an installer failure does', async () => {
  const lines = ['::step service', '::fail service stop-decline-on-gated'];
  const opts = { contexts: { box: HELD }, lines, exit: 1 };
  const text = await cli([...DEPLOY, ...OPEN, '--force'], opts);
  assert.deepStrictEqual(text.stdout.split('\n'), [OPEN_FIRST, '→ service …', '  service FAILED — stop-decline-on-gated', '']);
  const json = await cli([...DEPLOY, ...OPEN, '--force', '-o', 'json'], opts);
  assert.deepStrictEqual(json.stdout.trim().split('\n').map((l) => JSON.parse(l)), [
    { type: 'step', name: 'service' }, { type: 'fail', name: 'service', reason: 'stop-decline-on-gated' }, { type: 'error', reason: 'failed', code: 1 },
  ]);
  for (const r of [text, json]) {
    assert.deepStrictEqual([r.code, r.stderr], [EXIT.SERVER, 'clodexctl: deploy failed on user@box (exit 1)\n']);
    assert.deepStrictEqual([r.probes, r.unchanged, r.runs.length], [[], true, 1]);
  }
});

const SUDO_ROWS = [
  ['no flag', [], [], 'deploy needs root on user@box. Run these on the box, then run the same deploy command again, with the same flags:'],
  ['node-only', NODE_ONLY, [], 'deploy needs root on user@box. Run these on the box, then run the same deploy command again, with the same flags:'],
  ['open', OPEN, [OPEN_FIRST], 'deploy needs root on user@box. Run these on the box, then run the same deploy command again, with the same flags:'],
];

for (const [name, extra, first, rerun] of SUDO_ROWS) {
  test(`the installer needs sudo, and the line says to run the same command again: ${name}`, async () => {
    const lines = ['::step sys-deps', '::need-sudo apt packages', '::sudo-cmd sudo apt-get update', '::sudo-cmd sudo apt-get install -y make'];
    const opts = { contexts: { box: HELD }, lines, exit: 42 };
    const text = await cli([...DEPLOY, ...extra, '--force'], opts);
    assert.deepStrictEqual(text.stdout.split('\n'), [
      ...first, '→ sys-deps …', '  needs sudo: apt packages', '    sudo apt-get update', '    sudo apt-get install -y make',
      '', rerun, '  sudo apt-get update', '  sudo apt-get install -y make', '',
    ]);
    const json = await cli([...DEPLOY, ...extra, '--force', '-o', 'json'], opts);
    assert.deepStrictEqual(json.stdout.trim().split('\n').map((l) => JSON.parse(l)), [
      { type: 'step', name: 'sys-deps' }, { type: 'need-sudo', what: 'apt packages' },
      { type: 'sudo-cmd', command: 'sudo apt-get update' }, { type: 'sudo-cmd', command: 'sudo apt-get install -y make' },
      { type: 'error', reason: 'need-sudo', sudoCmds: ['sudo apt-get update', 'sudo apt-get install -y make'] },
    ]);
    for (const r of [text, json]) {
      assert.deepStrictEqual([r.code, r.stderr], [EXIT.SERVER, 'clodexctl: deploy incomplete — 2 sudo command(s) must be run on user@box first\n']);
      assert.deepStrictEqual([r.probes, r.unchanged, r.runs.length], [[], true, 1]);
    }
  });
}

test('the help entry and the README row name the flag and its three values', () => {
  const row = require('../src/help').help(['deploy']).text.split('\n').filter((l) => l.includes('--wire-gate enroll|node-only|open'));
  assert.strictEqual(row.length, 1);
  assert.match(row[0], /--wire-gate enroll\|node-only\|open .*\[ssh\]$/);
  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
  assert.ok(readme.includes('[--web-page socket\\|port] [--wire-gate enroll\\|node-only\\|open] [--force]'));
});

test('the deploy help and the README describe the wire token as it is now', () => {
  const help = require('../src/help').help(['deploy']).text;
  assert.ok(help.includes('ssh: a first deploy without --wire-gate, or any deploy with --wire-gate enroll, reads the node\'s wire token when the install succeeds and made a new one in that run, and saves it with the ssh host key pin in the context once the check of it passes (without --force, a context of that name that appeared while the deploy ran is kept as it is); every other ssh run reads no token, and a context it rewrites for the same destination and port keeps the token and pin it held, except a token the node has replaced (see --wire-gate). ssm/helm store the wire token they minted.'));
  assert.ok(!help.includes('tokenless'));
  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
  assert.ok(readme.includes('In this flavor the installer gets no wire-gate input and makes no token itself,'));
  assert.ok(readme.includes('| 4 | auth — 401/403 (missing/wrong token, or not the control holder); also `owner enrollment required`: after `installed` from an ssh deploy or `upgrade` (see `--wire-gate`), and through the admin exec command after `release installed` or `release upgraded` from a helm `deploy` or `upgrade`, `stack deployed` from a fargate `upgrade`, or `nothing was changed` from a helm or fargate `upgrade` |'));
  assert.ok(!readme.includes('The installer itself is'));
});

const MADE_LINES = ['::step service', '::wire-token created', '::wire-gate gated', '::ok service', '::done'];
const OWN_EVENT_ROWS = [
  {
    name: 'the verify fails with an error that is not a 401', opts: { answer: 'dead' }, code: EXIT.CONNECT, count: 1,
    present: [DROPPED, { type: 'error', reason: 'verify-failed', message: 'the tunnel ended' }],
  },
  {
    name: 'the verify is refused with a 401', opts: { answer: 'unauthorized' }, code: EXIT.AUTH, count: 1,
    present: [DROPPED, OVERWRITTEN],
  },
  {
    name: 'the install times out after it reported the new token', opts: {}, timeout: true, code: EXIT.SERVER, count: 1,
    present: [{ type: 'wire-token', state: 'created' }, DROPPED],
    stderrStart: 'clodexctl: deploy timed out on user@box', probes: [],
  },
  {
    name: 'the install kept the token and the verify fails with an error that is not a 401',
    opts: { answer: 'dead', lines: ['::step service', '::wire-token kept', '::wire-gate gated', '::ok service', '::done'] }, code: EXIT.CONNECT, count: 0,
    present: [{ type: 'wire-token', state: 'kept' }, { type: 'error', reason: 'verify-failed', message: 'the tunnel ended' }],
  },
];
for (const row of OWN_EVENT_ROWS) {
  test(`-o json, the enrollment event of the run's own context: ${row.name}`, async (t) => {
    let hang;
    if (row.timeout) {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      hang = () => t.mock.timers.tick(D.DEPLOY_TIMEOUT_MS);
    }
    const r = await cli([...DEPLOY, '--force', '-o', 'json'], { contexts: { box: HELD }, lines: MADE_LINES, ...row.opts, hang });
    const events = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
    for (const wanted of row.present) assert.ok(events.some((e) => JSON.stringify(e) === JSON.stringify(wanted)), `ENTER: ${wanted.type}`);
    assert.strictEqual(events.filter((e) => e.type === 'enrollment-required' && e.name === 'box').length, row.count);
    for (const e of events) if (e.type === 'enrollment-required') assert.deepStrictEqual(e, ENROLLMENT);
    assert.strictEqual(r.code, row.code);
    if (row.stderrStart) assert.ok(r.stderr.startsWith(row.stderrStart), 'the timeout sentence');
    if (row.probes) assert.deepStrictEqual(r.probes, row.probes);
  });
}
