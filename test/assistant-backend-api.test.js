'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createSupervisor } = require('../operator-assistant-supervisor.js');

test('the api backend starts clodent with exactly this command, environment, options and settings file', async () => {
  const root = mkTmpRoot('assistant-api-');
  const accountDir = path.join(root, 'account');
  const home = path.join(root, 'assistant');
  fs.mkdirSync(accountDir);
  fs.writeFileSync(path.join(accountDir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: 'made-up' } }));
  const starts = [];
  const checks = [];
  const spawn = (cmd, args, opts) => {
    const c = Object.assign(new EventEmitter(), { pid: 4242, stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough() });
    starts.push({ cmd, args, opts });
    setImmediate(() => c.stdout.write(`${JSON.stringify({ type: 'system', subtype: 'init', model: 'm', tools: ['mcp__clodex__board'], instruction_files: [], clodent_version: '0.11.0' })}\n`));
    return c;
  };
  const sup = createSupervisor({
    home, accountDir, bin: '/fake/clodent', model: 'claude-sonnet-5-5', effort: 'medium', coreFile: '/fake/core.md', spawn,
    spawnSync: (cmd, args, opts) => { checks.push([cmd, args, opts.env]); return { stdout: 'clodent 0.11.0\n' }; },
    isAlive: () => true, kernelStartTime: () => 1, groupKill: () => true, hostPid: 9, procOptions: { randomId: () => 'session-1' },
    env: { PATH: '/bin', HOME: '/home/op', USER: 'op', TMPDIR: '/tmp/x', LANG: 'C', ANTHROPIC_API_KEY: 'other', CLAUDE_CONFIG_DIR: '/x' },
    channelEnv: () => ({ env: { CLODEX_INTENT_SOCK: '/s.sock', CLODEX_INTENT_CRED: 'cred' }, tools: ['mcp__clodex__board'] }),
    proxyBase: async () => 'http://127.0.0.1:7800',
  });
  assert.strictEqual(sup.replays, false);
  assert.strictEqual((await sup.procs.desk.ensure()).proc, 'idle');
  const clodentHome = path.join(home, 'clodent-home');
  const base = { PATH: '/bin', HOME: '/home/op', TMPDIR: '/tmp/x', LANG: 'C', CLODENT_HOME: clodentHome };
  assert.deepStrictEqual(starts, [{
    cmd: '/fake/clodent',
    args: ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--model', 'claude-sonnet-5-5', '--effort', 'medium', '--cache-ttl', '1h', '--budget', '50',
      '--disallowedTools', 'Read,Write,Edit,Bash,Grep,Glob,WebSearch,WebFetch', '--system-prompt-file', '/fake/core.md', '--session-id', 'session-1', '--settings', path.join(home, 'replay-settings.json')],
    opts: {
      cwd: path.join(home, 'work'), stdio: ['pipe', 'pipe', 'pipe'], detached: true,
      env: { ...base, CLODEX_INTENT_SOCK: '/s.sock', CLODEX_INTENT_CRED: 'cred', ANTHROPIC_API_KEY: 'made-up', ANTHROPIC_BASE_URL: 'http://127.0.0.1:7800/agent/assistant-desk/anthropic' },
    },
  }]);
  assert.deepStrictEqual(checks, [['/fake/clodent', ['--version'], base]]);
  assert.strictEqual(fs.readFileSync(path.join(home, 'replay-settings.json'), 'utf8'), '{"statusLine":{"type":"command","command":"true"}}\n');
  assert.strictEqual(fs.statSync(clodentHome).mode & 0o777, 0o700);
  sup.dispose();
});
