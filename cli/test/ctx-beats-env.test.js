'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { run } = require('../src/main');
const { RESOURCES_DOC } = require('./fixtures/resources-doc');

async function node(t) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.headers.authorization || null);
    req.resume();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const route = req.url.split('?')[0];
    res.end(JSON.stringify(route === '/api/resources' ? RESOURCES_DOC
      : { ok: true, app: 'clodex', host: 'box', version: '1.0.0', caps: [], sessions: [] }));
  });
  const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
  t.after(() => server.close());
  return { seen, url: `http://127.0.0.1:${port}` };
}

async function fixture(t) {
  const prod = await node(t);
  const other = await node(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxenv-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const contextsFile = path.join(dir, 'contexts.json');
  fs.writeFileSync(contextsFile, JSON.stringify({ current: 'prod', contexts: { prod: { url: prod.url, token: 'CTXTOKEN' } } }), { mode: 0o600 });
  const cli = async (argv, env) => {
    let stdout = '', stderr = '';
    const code = await run(argv, { stdout: (s) => (stdout += s), stderr: (s) => (stderr += s), env, contextsFile });
    return { code, stdout, stderr };
  };
  return { prod, other, cli };
}

const NOTE = 'clodexctl: using the named context "prod"; CLODEX_URL/CLODEX_TOKEN from the environment ignored\n';

for (const argv of [
  ['--ctx', 'prod', 'delete', 'session', 'x', '--force'],
  ['--ctx', 'prod', 'get', 'sessions'],
  ['--ctx', 'prod', 'describe', 'node', '--test'],
]) {
  test(`${argv.join(' ')}: CLODEX_URL and CLODEX_TOKEN do not redirect it`, async (t) => {
    const { prod, other, cli } = await fixture(t);
    const r = await cli(argv, { CLODEX_URL: other.url, CLODEX_TOKEN: 'ENVTOKEN' });
    assert.deepStrictEqual(other.seen, []);
    assert.ok(prod.seen.length > 0, `ENTER: ${r.stderr}`);
    assert.deepStrictEqual([...new Set(prod.seen)], ['Bearer CTXTOKEN']);
    assert.ok(r.stderr.startsWith(NOTE), r.stderr);
    assert.doesNotMatch(r.stderr, /ENVTOKEN|CTXTOKEN|127\.0\.0\.1/);
  });
}

test('without --ctx the environment still chooses the node and token', async (t) => {
  const { prod, other, cli } = await fixture(t);
  const r = await cli(['get', 'sessions'], { CLODEX_URL: other.url, CLODEX_TOKEN: 'ENVTOKEN' });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(prod.seen, []);
  assert.ok(other.seen.length > 0, 'ENTER');
  assert.deepStrictEqual([...new Set(other.seen)], ['Bearer ENVTOKEN']);
  assert.doesNotMatch(r.stderr, /ignored/);
});

for (const verb of [['port-forward', '18999:7900'], ['web']]) {
  test(`${verb[0]} --ctx: a tunnel context is not replaced by CLODEX_URL`, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxenv-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const contextsFile = path.join(dir, 'contexts.json');
    fs.writeFileSync(contextsFile, JSON.stringify({ current: null, contexts: { prod: { ssh: 'user@prod.invalid' } } }), { mode: 0o600 });
    let stderr = '';
    const dialed = [];
    await run([...verb, '--ctx', 'prod', '--no-open'], {
      stdout: () => {}, stderr: (s) => (stderr += s), contextsFile,
      env: { CLODEX_URL: 'http://127.0.0.1:1' },
      openTransport: async (ctx) => { dialed.push(ctx.ssh || ctx.url); throw new Error('stop here'); },
    });
    assert.deepStrictEqual(dialed, ['user@prod.invalid']);
    assert.ok(stderr.startsWith(NOTE), stderr);
  });
}
