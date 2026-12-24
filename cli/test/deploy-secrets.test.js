'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const D = require('../src/deploy.js');

const execFileP = promisify(execFile);
const FAKE = 'sk-fake-login-0000';
const WIRE = 'fake-wire-token-1111';

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clodexctl-secrets-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('preamble: the Claude login is never exported', () => {
  const p = D.buildPreamble({ port: 7900, repo: 'r', branch: 'm', claudeToken: FAKE, noWirescope: true });
  assert.match(p, new RegExp(`CLODEX_CLAUDE_TOKEN='${FAKE}'`));
  assert.doesNotMatch(p, /export[^\n;]*CLODEX_CLAUDE_TOKEN/);
});

test('preamble + installer: children do not see the login, the service step still writes it', (t) => {
  const dir = tmp(t);
  const src = path.join(dir, 'src');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'node-secrets.js'), '');
  const block = D.readScript().match(/^if \[ -n "\$\{CLODEX_CLAUDE_TOKEN:-\}" \]; then\n[\s\S]*?\n^fi$/m);
  assert.ok(block, 'ENTER: the token block was found in the installer');
  const child = `'${process.execPath}' -e 'process.stdout.write("child=" + (process.env.CLODEX_CLAUDE_TOKEN || "none") + "\\n")'`;
  const script = D.buildPreamble({ port: 7900, repo: 'r', branch: 'm', claudeToken: FAKE })
    + [
      'set -u',
      'log() { :; }',
      'fail() { echo "fail $*"; exit 1; }',
      `SRC_DIR='${src}'`,
      `UNIT_DIR='${path.join(dir, 'unit')}'`,
      child,
      block[0],
      'echo "after=${CLODEX_CLAUDE_TOKEN:-none}"',
    ].join('\n') + '\n';
  const out = execFileSync('bash', ['-s'], { input: script, env: { PATH: process.env.PATH, HOME: dir, CLODEX_CLAUDE_TOKEN: 'inherited', ELECTRON_RUN_AS_NODE: '1' }, timeout: 10000 }).toString();
  assert.strictEqual(out, 'child=none\nafter=none\n');
  assert.strictEqual(fs.readFileSync(path.join(dir, '.config/clodex/tokens/claude-token'), 'utf8'), `${FAKE}\n`);
});

function stubExec(t, body) {
  const stub = path.join(tmp(t), 'aws');
  fs.writeFileSync(stub, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return (cmd, args) => execFileP(stub, args, { timeout: 10000 });
}

for (const [label, body, detail] of [
  ['exit code', 'exit 7', 'exit code 7'],
  ['signal', 'kill -TERM $$', 'killed by SIGTERM'],
]) {
  test(`silent aws failure (${label}): the error names the subcommand only, not argv`, async (t) => {
    const execFn = stubExec(t, body);
    const script = `echo ${WIRE}\n${'x'.repeat(4000)}`;
    await assert.rejects(
      D.ssmSendCommand({ target: 'i-1', script }, { execFn, retries: 0 }),
      (e) => {
        assert.strictEqual(e.message, `aws send-command failed: ${detail}`);
        return true;
      },
    );
  });
}

test('silent helm failure: a --set value does not reach the error', async (t) => {
  const execFn = stubExec(t, 'exit 3');
  await assert.rejects(
    D.runVendor(execFn, ['helm', 'upgrade', '--set', `secrets.x=${WIRE}`], 'upgrade --install'),
    (e) => {
      assert.strictEqual(e.message, 'helm upgrade --install failed: exit code 3');
      return true;
    },
  );
});
