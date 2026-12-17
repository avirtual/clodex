'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { run } = require('../scripts/operator-client');
const { createOperatorClients, FILE_NAME } = require('../operator-clients');
const { mkTmpRoot } = require('./lib/tmp-roots');

function cli(dir, ...argv) {
  const out = [];
  const err = [];
  const code = run(['--registry', dir, ...argv], { out: (s) => out.push(s), err: (s) => err.push(s) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

function made(dir, label = 'phone') {
  const r = cli(dir, 'create', label);
  return { id: /id: (opc-[0-9a-f]{16})/.exec(r.out)[1], token: /token: (opc_[0-9a-f]{64})/.exec(r.out)[1], r };
}

function allFiles(dir) {
  return fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
}

test('create prints the token once on stdout, never on stderr or in a file but as a hash', () => {
  const dir = mkTmpRoot('opc-cli-');
  const { token, id, r } = made(dir);
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.out.split(token).length - 1, 1, 'ENTER: token present exactly once in stdout');
  assert.ok(!r.err.includes(token));
  const disk = allFiles(dir);
  assert.ok(disk.includes(id), 'ENTER: the store holds the row');
  assert.ok(!disk.includes(token));
  assert.ok(disk.includes(crypto.createHash('sha256').update(token).digest('hex')));
});

test('every other verb prints neither the token nor the hash', () => {
  const dir = mkTmpRoot('opc-cli-');
  const { token, id } = made(dir);
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const outs = [
    cli(dir, 'grant', id, 'alpha', 'board,seats'),
    cli(dir, 'records', id, 'alpha,beta'),
    cli(dir, 'inbox', id, 'on'),
    cli(dir, 'list'),
    cli(dir, 'revoke', id),
    cli(dir, 'list'),
  ];
  outs.forEach((o) => {
    assert.strictEqual(o.code, 0);
    assert.ok(o.out.includes(id), 'ENTER: output names the client');
    assert.ok(!(o.out + o.err).includes(token));
    assert.ok(!(o.out + o.err).includes(hash));
  });
  assert.match(outs[0].out, /grants: alpha=board,seats/);
  assert.match(outs[1].out, /records: alpha,beta/);
  assert.match(outs[2].out, /inbox: on/);
  assert.match(outs[5].out, /revoked/);
});

test('grant keeps other teams, replaces the named one, and records/inbox keep grants', () => {
  const dir = mkTmpRoot('opc-cli-');
  const { id } = made(dir);
  cli(dir, 'grant', id, 'alpha', 'board');
  cli(dir, 'grant', id, 'beta', 'team');
  cli(dir, 'grant', id, 'alpha', 'seats');
  cli(dir, 'inbox', id, 'on');
  const row = createOperatorClients({ dir, fs, crypto }).list()[0];
  assert.deepStrictEqual(row.grants, [{ team: 'beta', verbs: ['team'], teamId: null, gone: false }, { team: 'alpha', verbs: ['seats'], teamId: null, gone: false }]);
  assert.strictEqual(row.inbox, true);
});

test('unknown team, verb, scope, star and empty values are refused and not stored', () => {
  const dir = mkTmpRoot('opc-cli-');
  const { id } = made(dir);
  const before = fs.readFileSync(path.join(dir, FILE_NAME), 'utf8');
  for (const bad of [
    ['grant', id, '*', 'board'],
    ['grant', id, 'bad/team', 'board'],
    ['grant', id, 'alpha', 'board,rm_rf'],
    ['grant', id, 'alpha', ''],
    ['grant', id, 'alpha', '*'],
    ['records', id, '*'],
    ['records', id, 'a/b'],
    ['inbox', id, 'maybe'],
    ['grant', 'opc-0000000000000000', 'alpha', 'board'],
    ['create', ''],
  ]) {
    const r = cli(dir, ...bad);
    assert.notStrictEqual(r.code, 0, `ENTER: ${bad.join(' ')} fails`);
  }
  assert.strictEqual(fs.readFileSync(path.join(dir, FILE_NAME), 'utf8'), before);
});

test('a running store sees a grant and a revoke written by the script without restart', () => {
  const dir = mkTmpRoot('opc-cli-');
  const running = createOperatorClients({ dir, fs, crypto });
  const { id, token } = made(dir);
  assert.strictEqual(running.identify(token).id, id, 'ENTER: new client accepted');
  assert.strictEqual(running.allows(id, 'alpha', 'board'), false);
  cli(dir, 'grant', id, 'alpha', 'board');
  assert.strictEqual(running.allows(id, 'alpha', 'board'), true);
  cli(dir, 'revoke', id);
  assert.strictEqual(running.allows(id, 'alpha', 'board'), false);
  assert.strictEqual(running.identify(token), null);
});

test('missing registry dir and missing --registry fail without creating anything', () => {
  const dir = path.join(mkTmpRoot('opc-cli-'), 'nope');
  assert.strictEqual(cli(dir, 'list').code, 1);
  assert.ok(!fs.existsSync(dir));
  const err = [];
  assert.strictEqual(run(['list'], { out() {}, err: (s) => err.push(s) }), 2);
});
