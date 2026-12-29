'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const tb = require('../team-box');
const { createTicketMethods } = require('../team-tickets');
const { parseIntent } = require('../intent-scanner');
const registry = require('../intent-registry');
const { mkTmpRoot } = require('./lib/tmp-roots');

const GOOD = 'ARG CLODEX_BASE\nFROM ${CLODEX_BASE}\nUSER root\nRUN apt-get install -y jq\nUSER clodex\n';

function mkTeam({ bootstrap = null, noBox = false } = {}) {
  const home = mkTmpRoot('t2277-');
  const teamsDir = path.join(home, 'teams');
  const dir = path.join(teamsDir, 'clodex');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const root = path.join(home, 'proj');
  fs.mkdirSync(root);
  const team = { name: 'clodex', root, lead: 'lead', file: path.join(dir, 'team.json'), dir, roles: { lead: {}, hand: {} } };
  fs.writeFileSync(team.file, '{"name":"clodex","root":"/proj","lead":"lead","roles":{"lead":{},"hand":{}}}\n');
  const box = { getConfig: () => ({ bootstrap }) };
  const manager = { get: (id) => (!noBox && id === 'team-clodex' ? box : null) };
  const methods = createTicketMethods({
    fs, path, teamsDir,
    listTeams: () => ['clodex'],
    resolveTeam: (cwd) => (cwd === '/proj' ? team : null),
    refreshAppMenu: () => {},
    getSandboxManager: () => manager,
    getPeerManager: () => null,
    log: { info() {}, warn() {}, error() {} },
  }, {});
  const injected = [];
  const m = Object.create(methods);
  m._injectText = (_s, text) => { injected.push(text); };
  m.recordMisfire = () => true;
  const lead = { name: 'lead', agentType: 'claude', cwd: '/proj' };
  const hand = { name: 'clodex-hand', agentType: 'claude', cwd: '/proj' };
  const fire = (session, action, body = '') => {
    m._handleTeam(session, { type: 'team', sub: 'box', action, body });
    return injected[injected.length - 1];
  };
  const fireFile = (session, file, body = '') => {
    m._handleTeam(session, { type: 'team', sub: 'box', action: 'set', file, body });
    return injected[injected.length - 1];
  };
  return { home, root, dir, lead, hand, fire, fireFile, file: path.join(dir, 'box', 'Dockerfile'), meta: path.join(dir, 'box', 'box.json') };
}

const readMeta = (t) => JSON.parse(fs.readFileSync(t.meta, 'utf8'));

const REFUSED = [
  ['no FROM at all', '# a box\nRUN apt-get install -y jq\n', /the definition has no FROM/],
  ['COPY . .', 'FROM node:25-bookworm\nCOPY . .\n', /line 2: COPY without --from= is refused/],
  ['ENV API_TOKEN=x', 'FROM node:25-bookworm\nENV API_TOKEN=x\n', /line 2 looks like a secret/],
  ['a secret inside a RUN heredoc', 'FROM node:25-bookworm\nRUN <<EOF\nset -e\nexport GH_TOKEN=abc\nEOF\n', /line 4 looks like a secret/],
  ['a secret mount', 'FROM node:25-bookworm\nRUN --mount=type=secret,id=npm npm ci\n', /line 2: secret and ssh mounts are refused/],
  ['# syntax=', '# syntax=docker/dockerfile:1\nFROM node:25-bookworm\n', /line 1: parser directives/],
  ['65537 bytes', `FROM node:25-bookworm\n${'#'.repeat(65537 - 23)}\n`, /^the definition is 65537 bytes; the cap is 65536$/],
  ['1001 lines', `FROM node:25-bookworm\n${'RUN true\n'.repeat(1000)}`, /^the definition has 1001 lines; the cap is 1000$/],
];

for (const [label, text, why] of REFUSED) {
  test(`validateBoxDefinition refuses: ${label}`, () => {
    if (label === '65537 bytes') assert.strictEqual(Buffer.byteLength(text), 65537, 'ENTER: the row is the size it names');
    if (label === '1001 lines') assert.strictEqual(text.split('\n').length - 1, 1001, 'ENTER: the row is the length it names');
    const r = tb.validateBoxDefinition(text);
    assert.strictEqual(r.ok, false);
    assert.match(r.error, why);
  });
}

const ACCEPTED = [
  ['FROM node:25-bookworm single stage', 'FROM node:25-bookworm\nRUN apt-get update && apt-get install -y jq\nWORKDIR /work\nCMD ["bash"]\n'],
  ['multi-stage ending on a non-Clodex image', 'FROM golang:1.22 AS build\nRUN go install example.com/tool@latest\n'
    + 'FROM debian:bookworm-slim\nCOPY --from=build /go/bin/tool /usr/local/bin/tool\nRUN <<EOF\nset -e\necho COPY . . is text here\nEOF\nUSER root\n'],
  ['ARG CLODEX_BASE / FROM ${CLODEX_BASE}', 'ARG CLODEX_BASE\nFROM ${CLODEX_BASE}\nUSER root\nRUN apt-get install -y jq\nUSER clodex\n'],
];

for (const [label, text] of ACCEPTED) {
  test(`validateBoxDefinition accepts: ${label}`, () => {
    assert.deepStrictEqual(tb.validateBoxDefinition(text), { ok: true, text, definitionHash: tb.boxFingerprint(text) });
  });
}

test('show passes --build-arg CLODEX_BASE only when the file declares that ARG', () => {
  const t = mkTeam();
  t.fire(t.lead, 'set', 'FROM node:25-bookworm\nRUN true\n');
  assert.strictEqual(t.fire(t.lead, 'show').split('\n')[2], `checked for form; not built — build it by hand: docker build -t clodex-box:fa502f955d13 --label clodex.box=fa502f955d138e4a78faa0ef2c6525d18955f6e2d5dbeac135c8f9ab60ae884f - < ${t.file}`);
});

test('definitionHash: CRLF equals LF, a one-byte edit differs', () => {
  const lf = tb.boxFingerprint(GOOD);
  assert.match(lf, /^[0-9a-f]{64}$/);
  assert.strictEqual(tb.boxFingerprint(GOOD.replace(/\n/g, '\r\n')), lf);
  assert.notStrictEqual(tb.boxFingerprint(GOOD.replace('jq', 'jr')), lf);
});

test('rev: 1 after set, unchanged and unwritten after an identical set, 2 after a change, 3 after clear then set', () => {
  const t = mkTeam();
  assert.match(t.fire(t.lead, 'set', GOOD), /^\[agent:team\] box definition rev 1 · definition hash [0-9a-f]{64} — saved to .*; checked for form; not built$/);
  assert.strictEqual(readMeta(t).rev, 1);
  const ino = [fs.statSync(t.file).ino, fs.statSync(t.meta).ino];

  assert.match(t.fire(t.lead, 'set', GOOD.replace(/\n/g, '\r\n')), /rev 1 .* unchanged, nothing written; checked for form; not built$/);
  assert.deepStrictEqual([fs.statSync(t.file).ino, fs.statSync(t.meta).ino], ino, 'an identical set replaces neither file');
  assert.strictEqual(readMeta(t).rev, 1);

  t.fire(t.lead, 'set', GOOD.replace('jq', 'git'));
  assert.strictEqual(readMeta(t).rev, 2);

  assert.strictEqual(t.fire(t.lead, 'clear'), '[agent:team] box definition cleared (was rev 2); kept in history — the next set or init is rev 3');
  assert.strictEqual(fs.existsSync(t.file), false);
  t.fire(t.lead, 'set', GOOD);
  assert.strictEqual(readMeta(t).rev, 3);
  assert.deepStrictEqual(readMeta(t).history.map((h) => [h.rev, h.text]), [[1, GOOD], [2, GOOD.replace('jq', 'git')]]);
});

test('a refused set leaves the stored file and rev untouched', () => {
  const t = mkTeam();
  t.fire(t.lead, 'set', GOOD);
  assert.match(t.fire(t.lead, 'set', 'ARG CLODEX_BASE\nFROM ${CLODEX_BASE}\nCOPY . .\n'),
    /^\[agent:team\] error: box definition refused, the stored one is unchanged: line 3: COPY without --from= is refused/);
  assert.strictEqual(fs.readFileSync(t.file, 'utf8'), GOOD);
  assert.strictEqual(readMeta(t).rev, 1);
});

test('init writes the literal Dockerfile for a known bootstrap and records its ancestry', () => {
  const t = mkTeam({ bootstrap: { packages: ['jq', 'git'], setup: 'npm i -g pnpm\r\necho done\n', start: 'echo start' } });
  assert.match(t.fire(t.lead, 'init'), /^\[agent:team\] box definition rev 1 · definition hash [0-9a-f]{64} — generated from bootstrap [0-9a-f]{12}, saved to .*; checked for form; not built$/);
  assert.deepStrictEqual(fs.readFileSync(t.file, 'utf8'), [
    'ARG CLODEX_BASE',
    'FROM ${CLODEX_BASE}',
    'USER root',
    'RUN apt-get update -qq \\',
    ' && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends jq git \\',
    ' && rm -rf /var/lib/apt/lists/*',
    "RUN <<'CLODEX_SETUP'",
    'set -e',
    'npm i -g pnpm',
    'echo done',
    'CLODEX_SETUP',
    'USER clodex',
    '',
  ].join('\n'));
  const setupSh = '#!/bin/sh\nset -e\nexport DEBIAN_FRONTEND=noninteractive\napt-get update -qq\n'
    + 'apt-get install -y -qq --no-install-recommends jq git\nnpm i -g pnpm\r\necho done\n';
  assert.strictEqual(readMeta(t).fromBootstrap, require('node:crypto').createHash('sha256').update(setupSh).digest('hex').slice(0, 12));
});

test('init refuses when a definition exists, and when the team has no sandbox box', () => {
  const t = mkTeam({ bootstrap: { packages: ['jq'] } });
  t.fire(t.lead, 'set', GOOD);
  assert.strictEqual(t.fire(t.lead, 'init'), '[agent:team] error: this team already has a box definition — [agent:team box clear] first');
  assert.strictEqual(fs.readFileSync(t.file, 'utf8'), GOOD);
  const n = mkTeam({ noBox: true });
  assert.strictEqual(n.fire(n.lead, 'init'), '[agent:team] error: this team has no sandbox box config to generate from — [agent:team box set] <Dockerfile> instead');
  assert.strictEqual(fs.existsSync(n.file), false);
});

test('show: rev and definition hash on line 1, the bootstrap line in all three states, one docker build line', () => {
  const t = mkTeam({ bootstrap: { packages: ['jq'] } });
  t.fire(t.lead, 'set', GOOD);
  const hash = tb.boxFingerprint(GOOD);
  const shown = t.fire(t.lead, 'show').split('\n');
  assert.strictEqual(shown[0], `[agent:team] box definition rev 1 · definition hash ${hash}`);
  assert.strictEqual(shown[1], 'not generated from bootstrap');
  assert.strictEqual(shown.filter((l) => l.includes('docker build')).length, 1);
  assert.match(shown[2], /^checked for form; not built — build it by hand: docker build -t clodex-box:f79656bcd1b6 --label clodex\.box=f79656bcd1b67f19a5ffe0ae5fe6dd9dff3db6f4476b500d5c4613834039fde4 --build-arg CLODEX_BASE=ghcr\.io\/avirtual\/clodex:\d+\.\d+\.\d+ - < .*\/box\/Dockerfile$/);

  t.fire(t.lead, 'clear');
  t.fire(t.lead, 'init');
  const from = readMeta(t).fromBootstrap;
  assert.match(from, /^[0-9a-f]{12}$/);
  assert.strictEqual(t.fire(t.lead, 'show').split('\n')[1], `generated from bootstrap ${from}; edited since: no`);
  assert.strictEqual(t.fire(t.lead, 'show'), t.fire(t.lead, ''), 'bare box is show');

  t.fire(t.lead, 'set', `${fs.readFileSync(t.file, 'utf8')}RUN true\n`);
  assert.strictEqual(t.fire(t.lead, 'show').split('\n')[1], `generated from bootstrap ${from}; edited since: yes`);
});

test('history keeps the 20 most recent prior definitions and drops the oldest', () => {
  const t = mkTeam();
  for (let i = 1; i <= 22; i += 1) t.fire(t.lead, 'set', `${GOOD}RUN echo ${i}\n`);
  const meta = readMeta(t);
  assert.strictEqual(meta.rev, 22);
  assert.strictEqual(meta.history.length, 20);
  assert.deepStrictEqual([meta.history[0].rev, meta.history[0].text], [2, `${GOOD}RUN echo 2\n`]);
  assert.deepStrictEqual([meta.history[19].rev, meta.history[19].text], [21, `${GOOD}RUN echo 21\n`]);
});

test('a hand gets the lead-only refusal and writes nothing', () => {
  const t = mkTeam();
  assert.strictEqual(t.fire(t.hand, 'set', GOOD), '[agent:team] error: only the team lead (lead) can edit team metadata');
  assert.strictEqual(fs.existsSync(path.join(t.dir, 'box')), false);
});

test('box parses: set carries a greedy body, the bare form is show', () => {
  assert.deepStrictEqual(parseIntent('[agent:team box]'), { type: 'team', sub: 'box', action: 'show', body: '' });
  assert.deepStrictEqual(parseIntent('[agent:team box set] FROM x'), { type: 'team', sub: 'box', action: 'set', body: 'FROM x' });
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team box set] x')), 'greedy');
  assert.strictEqual(registry.bodyModeFor(parseIntent('[agent:team box init]')), 'none');
});

test('box set file: parses bodiless; the body form stays greedy', () => {
  const i = parseIntent('[agent:team box set file:ops/Dockerfile.box]');
  assert.deepStrictEqual(i, { type: 'team', sub: 'box', action: 'set', file: 'ops/Dockerfile.box', body: '' });
  assert.strictEqual(registry.bodyModeFor(i), 'none');
  const b = parseIntent('[agent:team box set]\nFROM x\nRUN true');
  assert.deepStrictEqual(b, { type: 'team', sub: 'box', action: 'set', body: 'FROM x\nRUN true' });
  assert.strictEqual(registry.bodyModeFor(b), 'greedy');
});

test('box set file: stores the file with the hash the body form gives for the same text', () => {
  const expected = require('node:crypto').createHash('sha256').update(GOOD, 'utf8').digest('hex');
  const t = mkTeam();
  fs.mkdirSync(path.join(t.root, 'ops'));
  fs.writeFileSync(path.join(t.root, 'ops', 'Dockerfile.box'), GOOD);
  assert.strictEqual(t.fireFile(t.lead, 'ops/Dockerfile.box'),
    `[agent:team] box definition rev 1 · definition hash ${expected} — read ops/Dockerfile.box (${Buffer.byteLength(GOOD)} bytes), saved to ${t.file}; checked for form; not built`);
  assert.strictEqual(fs.existsSync(t.file), true);
  assert.strictEqual(fs.readFileSync(t.file, 'utf8'), GOOD);
  assert.strictEqual(readMeta(t).definitionHash, expected);
  const b = mkTeam();
  assert.strictEqual(b.fire(b.lead, 'set', GOOD),
    `[agent:team] box definition rev 1 · definition hash ${expected} — saved to ${b.file}; checked for form; not built`);
  assert.strictEqual(readMeta(b).definitionHash, expected);
});

const FILE_REFUSALS = [
  ['../ outside the root', (t) => ['../elsewhere/Dockerfile', ''], (t) => `file:../elsewhere/Dockerfile is outside the team root ${t.root}`],
  ['an absolute path outside the root', (t) => [path.join(t.home, 'elsewhere', 'Dockerfile'), ''], (t) => `file:${path.join(t.home, 'elsewhere', 'Dockerfile')} is outside the team root ${t.root}`],
  ['a symlink inside the root pointing outside', () => ['link.box', ''], (t) => `file:link.box resolves to ${fs.realpathSync(path.join(t.home, 'elsewhere', 'Dockerfile'))}, outside the team root ${fs.realpathSync(t.root)}`],
  ['a missing file', () => ['ops/missing.box', ''], () => 'file:ops/missing.box does not exist'],
  ['a directory', () => ['ops', ''], () => 'file:ops is a directory'],
  ['a file over 64 KiB', () => ['ops/big.box', ''], () => 'file:ops/big.box is 65537 bytes; the cap is 65536'],
  ['file: together with a body', () => ['ops/Dockerfile.box', 'FROM x\n'], () => 'box set takes file:ops/Dockerfile.box or a body, not both'],
];

for (const [label, args, why] of FILE_REFUSALS) {
  test(`box set file: refuses ${label} and leaves the stored definition unchanged`, () => {
    const t = mkTeam();
    fs.mkdirSync(path.join(t.root, 'ops'));
    fs.writeFileSync(path.join(t.root, 'ops', 'Dockerfile.box'), `${GOOD}RUN true\n`);
    fs.writeFileSync(path.join(t.root, 'ops', 'big.box'), `FROM x\n${'#'.repeat(65537 - 8)}\n`);
    assert.strictEqual(fs.statSync(path.join(t.root, 'ops', 'big.box')).size, 65537, 'ENTER: the big row is the size it names');
    fs.mkdirSync(path.join(t.home, 'elsewhere'));
    fs.writeFileSync(path.join(t.home, 'elsewhere', 'Dockerfile'), `${GOOD}RUN false\n`);
    fs.symlinkSync(path.join(t.home, 'elsewhere', 'Dockerfile'), path.join(t.root, 'link.box'));
    t.fire(t.lead, 'set', GOOD);
    const before = readMeta(t);
    assert.strictEqual(before.rev, 1);
    const [file, body] = args(t);
    assert.strictEqual(t.fireFile(t.lead, file, body), `[agent:team] error: ${why(t)} — the stored box definition is unchanged`);
    const after = readMeta(t);
    assert.deepStrictEqual([after.rev, after.definitionHash], [1, before.definitionHash]);
    assert.strictEqual(fs.readFileSync(t.file, 'utf8'), GOOD);
  });
}

const FETCH_LINE = (n) => `RUN curl -fL https://example.com/pkg-${String(n).padStart(3, '0')}.tgz -o /tmp/p.tgz && echo "${'ab'.repeat(32)}  /tmp/p.tgz" | sha256sum -c\n`;
const BIG = `ARG CLODEX_BASE\nFROM \${CLODEX_BASE}\nUSER root\n${Array.from({ length: 223 }, (_, i) => FETCH_LINE(i)).join('')}RUN echo ${'x'.repeat(646)}\n`;

test('a 36605-byte, 227-line definition is stored through the body form and through file:', () => {
  assert.strictEqual(Buffer.byteLength(BIG), 36605, 'ENTER: the definition is the size it names');
  assert.strictEqual(BIG.split('\n').length - 1, 227, 'ENTER: the definition is the length it names');
  const expected = require('node:crypto').createHash('sha256').update(BIG, 'utf8').digest('hex');
  const b = mkTeam();
  assert.strictEqual(b.fire(b.lead, 'set', BIG),
    `[agent:team] box definition rev 1 · definition hash ${expected} — saved to ${b.file}; checked for form; not built`);
  assert.strictEqual(fs.readFileSync(b.file, 'utf8'), BIG);
  const f = mkTeam();
  fs.writeFileSync(path.join(f.root, 'Dockerfile.box'), BIG);
  assert.strictEqual(f.fireFile(f.lead, 'Dockerfile.box'),
    `[agent:team] box definition rev 1 · definition hash ${expected} — read Dockerfile.box (36605 bytes), saved to ${f.file}; checked for form; not built`);
  assert.strictEqual(fs.readFileSync(f.file, 'utf8'), BIG);
});

const SKIP_ROOT = { skip: process.getuid && process.getuid() === 0 };
const DAMAGED = [['cut off', '{"v":1,"rev":7,"hist'], ['the wrong shape', '[]']];
const boxDir = (t) => path.dirname(t.meta);
const folder = (t) => fs.readdirSync(boxDir(t)).sort().map((n) => [n, fs.readFileSync(path.join(boxDir(t), n), 'base64')]);
const keptName = (t) => {
  const names = fs.readdirSync(boxDir(t)).filter((n) => n.startsWith('box.json.corrupt-'));
  assert.strictEqual(names.length, 1, 'ENTER: one copy was kept');
  return names[0];
};
const damagedTeam = (text) => {
  const t = mkTeam();
  t.fire(t.lead, 'set', GOOD);
  fs.writeFileSync(t.meta, text);
  return t;
};

for (const [label, text] of DAMAGED) {
  test(`set keeps a box.json that is ${label} aside and restarts at rev 1`, () => {
    const t = damagedTeam(text);
    const reply = t.fire(t.lead, 'set', GOOD.replace('jq', 'git'));
    const kept = keptName(t);
    assert.strictEqual(fs.readFileSync(path.join(boxDir(t), kept), 'utf8'), text);
    assert.strictEqual(readMeta(t).rev, 1);
    assert.ok(reply.endsWith(`checked for form; not built; box.json was damaged and is kept as ${kept}, rev restarts at 1`), reply);
  });

  test(`clear keeps a box.json that is ${label} aside and writes rev 0`, () => {
    const t = damagedTeam(text);
    const reply = t.fire(t.lead, 'clear');
    const kept = keptName(t);
    assert.strictEqual(fs.readFileSync(path.join(boxDir(t), kept), 'utf8'), text);
    assert.strictEqual(readMeta(t).rev, 0);
    assert.strictEqual(fs.existsSync(t.file), false);
    assert.strictEqual(reply, `[agent:team] box definition cleared (was rev 0); kept in history — the next set or init is rev 1; box.json was damaged and is kept as ${kept}, rev restarts at 1`);
  });
}

test('show and init on a damaged box.json with no definition both name what is kept', () => {
  const t = mkTeam({ bootstrap: { packages: ['jq'] } });
  t.fire(t.lead, 'set', GOOD);
  t.fire(t.lead, 'clear');
  fs.writeFileSync(t.meta, '[]');
  assert.strictEqual(t.fire(t.lead, 'show'),
    '[agent:team] no box definition — [agent:team box set] <Dockerfile> or [agent:team box init] makes one\n'
    + 'box.json is damaged: rev and prior definitions are unknown; the next set, init or clear keeps it aside under a .corrupt- name');
  const reply = t.fire(t.lead, 'init');
  const kept = keptName(t);
  assert.strictEqual(fs.readFileSync(path.join(boxDir(t), kept), 'utf8'), '[]');
  assert.strictEqual(readMeta(t).rev, 1);
  assert.ok(reply.endsWith(`checked for form; not built; box.json was damaged and is kept as ${kept}, rev restarts at 1`), reply);
});

test('show of a damaged box.json says so and moves nothing', () => {
  const t = damagedTeam('[]');
  const before = folder(t);
  assert.strictEqual(t.fire(t.lead, 'show').split('\n')[4],
    'box.json is damaged: rev and prior definitions are unknown; the next set, init or clear keeps it aside under a .corrupt- name');
  assert.deepStrictEqual(folder(t), before);
});

test('an identical set on a damaged box.json writes and moves nothing', () => {
  const t = damagedTeam('[]');
  const before = folder(t);
  assert.match(t.fire(t.lead, 'set', GOOD), /unchanged, nothing written; checked for form; not built$/);
  assert.deepStrictEqual(folder(t), before);
});

test('a damaged box.json that cannot be moved aside refuses set and clear and changes nothing', SKIP_ROOT, () => {
  const t = damagedTeam('[]');
  const before = folder(t);
  fs.chmodSync(boxDir(t), 0o500);
  try {
    assert.strictEqual(t.fire(t.lead, 'set', GOOD.replace('jq', 'git')),
      '[agent:team] error: box definition refused, the stored one is unchanged: box.json is damaged and could not be moved aside (EACCES)');
    assert.strictEqual(t.fire(t.lead, 'clear'),
      '[agent:team] error: box.json is damaged and could not be moved aside (EACCES) — the stored box definition is unchanged');
  } finally { fs.chmodSync(boxDir(t), 0o700); }
  assert.deepStrictEqual(folder(t), before);
});

test('a box.json that cannot be opened answers an error and set changes nothing', SKIP_ROOT, () => {
  const t = mkTeam();
  t.fire(t.lead, 'set', GOOD);
  const before = folder(t);
  fs.chmodSync(t.meta, 0);
  let reply;
  try { reply = t.fire(t.lead, 'set', GOOD.replace('jq', 'git')); } finally { fs.chmodSync(t.meta, 0o600); }
  assert.match(reply, /^\[agent:team\] error: /);
  assert.deepStrictEqual(folder(t), before);
});

test('the log line of a kept box.json names base names only', () => {
  const t = damagedTeam('[]');
  const lines = [];
  const r = tb.writeBox(t.dir, GOOD.replace('jq', 'git'), { log: { warn: (tag, line) => lines.push([tag, line]) } });
  assert.deepStrictEqual(lines, [['team', `box.json is damaged; moved aside to ${r.kept}`]]);
});
