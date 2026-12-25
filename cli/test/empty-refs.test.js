'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { run } = require('../src/main');
const { EXIT } = require('../src/errors');
const { mkTmpRoot } = require('../../test/lib/tmp-roots');

const CONTEXTS = {
  h: { kubectl: { target: 'svc/h', namespace: 'clodex' }, webPort: 8080, token: 't', deploy: { flavor: 'helm', release: 'h', namespace: 'clodex' } },
  f: { ssm: { ecs: 'f/f-node', region: 'us-west-2' }, webPort: 8080, token: 't', deploy: { flavor: 'fargate', stack: 'f', region: 'us-west-2' } },
  s: { ssh: 'u@b', webPort: 7901, token: 't', deploy: { flavor: 'ssh', host: 'u@b' } },
};

async function cli(argv) {
  const contextsFile = path.join(mkTmpRoot('clodexctl-empty-ref-'), 'contexts.json');
  fs.writeFileSync(contextsFile, JSON.stringify({ current: null, contexts: CONTEXTS }));
  const calls = [];
  let probes = 0;
  let stderr = '';
  const probe = async () => { probes += 1; return { app: 'clodex', version: '1.0.0' }; };
  const code = await run(argv, {
    stdout: () => {}, stderr: (s) => (stderr += s), env: {}, contextsFile,
    execFn: async (cmd, args) => { calls.push([cmd, ...args].join(' ')); return { stdout: '' }; },
    spawnFn: (cmd, args) => {
      calls.push([cmd, ...args].join(' '));
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      setImmediate(() => child.emit('exit', 0, null));
      return child;
    },
    pollHello: probe, probeHello: probe, probeHelm: probe, probeFargate: probe,
    probeVersion: async () => { probes += 1; return '1.0.0'; },
    probeActivity: async () => { probes += 1; return { ok: true, enabled: false, snapshot: null }; },
  });
  return { code, stderr, calls, probes };
}

const DOCKER = ['deploy', 'node', 'x', '--docker'];
const FARGATE = ['deploy', 'node', 'x', '--fargate', '--region', 'us-west-2', '--use-bedrock'];
const up = (ctx) => ['upgrade', 'node', ctx];

const TAG = (v) => `--tag needs a tag — "${v}" is empty`;
const IMAGE = (v) => `--image needs an image reference — "${v}" is empty`;
const PARAM = (v) => `--param ImageUri needs an image reference — "${v}" is empty`;

const ROWS = [
  [DOCKER, ['--tag', ''], TAG('')],
  [DOCKER, ['--tag='], TAG('')],
  [DOCKER, ['--tag', ' '], TAG(' ')],
  [DOCKER, ['--image', ''], IMAGE('')],
  [DOCKER, ['--image='], IMAGE('')],
  [DOCKER, ['--image', '  '], IMAGE('  ')],
  [DOCKER, ['--image', 'repo:1', '--tag='], TAG('')],
  [FARGATE, ['--image', ''], IMAGE('')],
  [FARGATE, ['--image='], IMAGE('')],
  [FARGATE, ['--image', ' '], IMAGE(' ')],
  [FARGATE, ['--param', 'ImageUri='], PARAM('')],
  [FARGATE, ['--param=ImageUri= '], PARAM(' ')],
  [up('h'), ['--tag', ''], TAG('')],
  [up('h'), ['--tag='], TAG('')],
  [up('h'), ['--tag', ' '], TAG(' ')],
  [up('h'), ['--image', ''], IMAGE('')],
  [up('h'), ['--image='], IMAGE('')],
  [up('h'), ['--image', ' '], IMAGE(' ')],
  [up('f'), ['--tag', ''], TAG('')],
  [up('f'), ['--tag='], TAG('')],
  [up('f'), ['--tag', ' '], TAG(' ')],
  [up('f'), ['--image', ''], IMAGE('')],
  [up('f'), ['--image='], IMAGE('')],
  [up('f'), ['--image', ' '], IMAGE(' ')],
  [up('f'), ['--param', 'ImageUri='], PARAM('')],
  [up('f'), ['--param=ImageUri='], PARAM('')],
  [up('f'), ['--param', 'ImageUri= '], PARAM(' ')],
  [up('f'), ['--param', 'ImageUri=repo:1', '--param', 'ImageUri='], PARAM('')],
  [up('s'), ['--tag='], TAG('')],
  [up('s'), ['--image='], IMAGE('')],
];

for (const [base, extra, message] of ROWS) {
  test(`${[...base, ...extra].map((a) => JSON.stringify(a)).join(' ')} is refused before any vendor call or probe`, async () => {
    const r = await cli([...base, ...extra]);
    assert.deepStrictEqual(r.calls, []);
    assert.strictEqual(r.probes, 0);
    assert.ok(r.stderr.includes(message), r.stderr);
    assert.strictEqual(r.code, EXIT.USAGE);
  });
}
