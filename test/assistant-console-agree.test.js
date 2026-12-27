'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const records = require('../scripts/clodex-records.js');
const { createService } = require('../operator-assistant-service.js');
const { createActs } = require('../operator-assistant-acts.js');
const { rowOf, rowsOf, threadOptions, needsText } = require('../renderer/lib/assistant-console');

const REPO = path.join(__dirname, '..');
const FAKE = path.join(__dirname, 'fixtures', 'assistant-fake-clodent');
const KEY = 'sk-ant-api03-FAKE-literal-key-9f8e7d';
const TOOLS = ['board', 'ticket', 'team', 'seats', 'seat_output', 'seat_files', 'inbox', 'records', 'host', 'activity', 'cost', 'releases', 'brief', 'notes', 'request_status', 'message_lead', 'holds', 'answer_permission', 'consult', 'hand_over', 'propose_assignment'].map((n) => `mcp__clodex__${n}`);
const RECORD = (scope) => `id: ${scope}-20261201-aaaa\nscope: ${scope}\nnode: murmur\nwriter: ${scope}-lead\nrecorded_at: 2026-12-01T12:00:00Z\nkind: decision\ntopics: core\ntaken_by: self\n\nc1 statement: Ship it on Friday.\n`;
const timeOf = () => '';

function world(calls = [], { acting = 'on', reply = 'The answer.\n\nclaims: 1 answered', board = async () => [] } = {}) {
  const root = mkTmpRoot('aagree-');
  const home = path.join(root, 'h');
  const accountDir = path.join(root, 'acct');
  const recordsRoot = path.join(root, 'rec');
  for (const s of ['clodex', 'loose']) {
    fs.mkdirSync(path.join(recordsRoot, s, 'records'), { recursive: true });
    fs.writeFileSync(path.join(recordsRoot, s, 'records', `${s}-20261201-aaaa.md`), RECORD(s));
  }
  fs.mkdirSync(accountDir, { recursive: true });
  fs.writeFileSync(path.join(accountDir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: KEY } }));
  fs.mkdirSync(path.join(home, 'clodent-home'), { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ v: 1, enabled: true, acting }));
  fs.writeFileSync(path.join(home, 'clodent-home', 'fake.json'), JSON.stringify({ tools: TOOLS, memberCalls: calls, replies: [reply] }));
  const pushed = [];
  const delivered = [];
  const svc = createService({
    home, accountDir, bin: FAKE, recordsRoot, records,
    ports: { local: { board, seatTeam: () => null } },
    deliverAsOperator: (seat, text) => { delivered.push([seat, text]); return { ok: true, status: 'delivered' }; },
    resolveLead: async (team) => (team === 'clodex' ? 'clodex-lead' : null),
    ticketOf: async () => null,
    hasTeam: (t) => t === 'clodex',
    broadcast: (e) => pushed.push(e),
    supervisorOptions: { env: { PATH: process.env.PATH } },
    routerOptions: { ask: null },
    lockOptions: { platform: 'darwin', ownPid: 111, probe: () => {}, identity: () => 'utc:start-111', cmdline: () => null },
  });
  return { svc, pushed, delivered, home };
}

const shownText = (r) => [r.chip, r.head, r.text, ...r.lines.map((l) => l.text)].filter((t) => t !== undefined).join('\n');
const SAY = { tool: 'message_lead', args: { team: 'clodex', text: 'Is the merge gate green?' } };

test('every entry the service writes is drawn by the console: no unknown entry and no undefined in a row', async () => {
  const w = world([[SAY]]);
  try {
    for (const text of ['/topics', '/help', '/cost', '/challenge', '@clodex', '@clodex ask the lead if the gate is green', '@clodex and now?']) {
      assert.strictEqual((await w.svc.send({ text })).ok, true, text);
    }
    assert.strictEqual((await w.svc.stopRequest({ requestId: 'nosuchrequest', surface: 'desk' })).ok, true);
    const views = { pushed: w.pushed, log: w.svc.log({ limit: 200 }).entries, activity: w.svc.activity({ limit: 200 }).entries };
    const kinds = new Set(views.log.map((e) => e.kind));
    for (const k of ['command', 'operator', 'note', 'refused', 'act', 'answer', 'route', 'stop']) assert.ok(kinds.has(k), `ENTER: the service wrote a ${k} entry`);
    for (const [view, list] of Object.entries(views)) {
      for (const row of rowsOf(list, { timeOf })) assert.doesNotMatch(shownText(row), /unknown entry|undefined|\bnull\b/, `${view}: ${row.kind}`);
    }
    const refused = rowsOf(views.log, { timeOf }).filter((r) => r.kind === 'refused').map((r) => r.text);
    assert.deepStrictEqual(refused, ['Refused: /challenge needs words: say what I should argue against.']);
  } finally {
    w.svc.dispose();
  }
});

test('every kind named where the conversation or the service writes an entry has its own row', () => {
  const kinds = new Set(['answer', 'decline']);
  for (const file of ['operator-assistant-chat.js', 'operator-assistant-service.js']) {
    for (const m of fs.readFileSync(path.join(REPO, file), 'utf8').matchAll(/\b(?:emit|noted)\(\{ kind: '([a-z-]+)'/g)) kinds.add(m[1]);
  }
  for (const k of ['command', 'handover', 'aborted', 'error', 'review', 'hold', 'stop']) assert.ok(kinds.has(k), `ENTER: ${k} was found in the source`);
  assert.deepStrictEqual([...kinds].filter((kind) => /unknown entry/.test(rowOf({ kind }, { timeOf }).text)), []);
});

test('a command reply is drawn as its own text with its line breaks, under the command typed', async () => {
  const w = world();
  try {
    assert.strictEqual((await w.svc.send({ text: '/topics' })).ok, true);
    const row = rowOf(w.svc.log({}).entries[0], { timeOf });
    assert.deepStrictEqual([row.kind, row.chip, row.text, row.dim], ['command', '/topics', '  clodex (1)\n    core (1)\n  loose (1)\n    core (1)\nNo current topic.', false]);
    assert.match(fs.readFileSync(path.join(REPO, 'renderer/styles.css'), 'utf8'), /\.assistant-row-text \{ white-space: pre-wrap;/);
  } finally {
    w.svc.dispose();
  }
});

test('the row of a send names the seat, the team, the machine, the words and the message that started it, in every list', async () => {
  const w = world([[SAY]]);
  const asked = '@clodex ask the lead if the gate is green';
  try {
    assert.strictEqual((await w.svc.send({ text: asked })).ok, true);
    assert.deepStrictEqual(w.delivered, [['clodex-lead', `Is the merge gate green?\n\nThe operator's own words to the Assistant, copied by Clodex. They ask for a message to be sent (the text above is the Assistant's wording):\n> ${asked}`]], 'ENTER: the message was sent');
    const log = w.svc.log({}).entries;
    const op = log.find((e) => e.kind === 'operator');
    const act = log.find((e) => e.kind === 'act');
    assert.deepStrictEqual([act.trigger, act.job], [op.id, null]);
    for (const list of [w.pushed.filter((e) => e.kind !== 'act' || e.state === 'delivered'), log, w.svc.activity({}).entries]) {
      const rows = rowsOf(list, { timeOf }).filter((r) => r.kind === 'act');
      assert.strictEqual(rows.length, 1, 'ENTER: the act is in the list');
      const { chip, head, text, lines } = rows[0];
      assert.deepStrictEqual({ chip, head, text, lines }, {
        chip: 'clodex', head: 'message_lead → clodex-lead on team clodex, this machine', text: 'Is the merge gate green?',
        lines: [{ cls: 'cause', text: `cause: you: "${asked}"` }, { cls: 'outcome', text: 'delivered' }],
      });
    }
    const dir = path.join(w.home, 'log');
    const labels = [];
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl'))) {
      const lines = fs.readFileSync(path.join(dir, f), 'utf8').split('\n');
      for (const l of lines.filter(Boolean).map((x) => JSON.parse(x))) if (l.verb === 'message_lead') labels.push(l.sendAsked);
      fs.writeFileSync(path.join(dir, f), lines.filter((l) => !l || JSON.parse(l).kind !== 'operator').join('\n'));
    }
    assert.deepStrictEqual(labels, [true], 'ENTER: the log line holds the label');
    const orphan = w.svc.log({}).entries.filter((e) => e.kind === 'act');
    assert.deepStrictEqual(orphan.map((e) => ['asked' in e, rowOf(e, { timeOf }).lines[0].text]), [[false, `cause: ${op.id}`]], 'with his message gone from the log, the label is not drawn as his words');
  } finally {
    w.svc.dispose();
  }
});

test('a dry send and a refused send name their cause too, and a refusal before any destination names none', async () => {
  const w = world([[SAY], [{ tool: 'message_lead', args: { team: 'clodex', text: `the key is ${KEY}` } }], [SAY]], { acting: 'dry' });
  try {
    for (const text of ['@clodex ask it', '@clodex send the key', '@loose ask it']) assert.strictEqual((await w.svc.send({ text })).ok, true);
    const rows = rowsOf(w.svc.log({}).entries, { timeOf }).filter((r) => r.kind === 'act').map((r) => [r.head, ...r.lines.map((l) => l.text)]);
    const to = 'message_lead → clodex-lead on team clodex, this machine';
    assert.deepStrictEqual(rows, [
      [to, 'cause: you: "@clodex ask it"', 'would do (dry)'],
      [to, 'cause: you: "@clodex send the key"', 'the message contains a credential; not sent', 'refused (by secret)'],
    ]);
    const log = w.svc.log({ limit: 200 }).entries;
    const activity = w.svc.activity({ limit: 200 }).entries;
    assert.ok(log.some((e) => e.kind === 'operator' && /send the key/.test(e.text)) && w.pushed.length, 'ENTER: the run that sends the key is in the lists');
    for (const [view, value] of Object.entries({ rows: rowsOf(log, { timeOf }), activityRows: rowsOf(activity, { timeOf }), log, activity, pushed: w.pushed })) {
      assert.ok(!JSON.stringify(value).includes(KEY), view);
    }
  } finally {
    w.svc.dispose();
  }
  const noted = [];
  const acts = createActs({ dir: null, mode: () => 'on', read: () => [], append: () => {}, note: (e) => noted.push(e), resolveLead: async () => null });
  const job = { state: 'running', generation: 1, trigger: 'e-1', mandate: { node: '', team: 'a', verbs: ['message_lead'] } };
  await acts.run({ job, generation: 1, verb: 'message_lead', args: { text: 'hi' } });
  const row = rowOf(noted[0], { timeOf });
  assert.deepStrictEqual([row.head, row.lines.map((l) => l.text)], ['message_lead', ['cause: e-1', 'team a has no running lead', 'refused (by no lead)']]);
});

test('a send to a team on another machine names that machine, and the lead whose seat this machine does not know', async () => {
  const written = [];
  const src = { peer: 'murmur', team: 'avh', node: 'p1', key: 'p1:1:avh@0' };
  const acts = createActs({
    dir: null, mode: () => 'on', read: () => [], append: (e) => { written.push(e); }, note: (e) => { written.push(e); },
    peerLink: () => ({ state: 'ok', client: { act: async (team, a) => ({ ok: true, value: { op: a.op, team, verb: a.verb, state: 'delivered', reason: null } }) } }),
  });
  const job = { state: 'running', generation: 1, seedOf: 'avh', trigger: 'e-1', mandate: { node: '', team: '', teams: [], peers: [src], verbs: ['message_lead'] } };
  assert.strictEqual((await acts.run({ job, generation: 1, verb: 'message_lead', args: { peer: 'murmur', team: 'avh', text: 'hi' } })).ok, true);
  const row = rowOf(written[0], { timeOf });
  assert.deepStrictEqual([row.chip, row.head, row.text], ['avh', 'message_lead → the lead of team avh, murmur', 'hi']);
});

test('the trigger takes no part in duplicate detection: the same words to the same lead are still refused as already asked', async () => {
  const w = world([[SAY], [SAY]]);
  try {
    for (const text of ['@clodex ask it', '@clodex ask it again']) assert.strictEqual((await w.svc.send({ text })).ok, true);
    const acts = w.svc.log({}).entries.filter((e) => e.kind === 'act');
    assert.deepStrictEqual(acts.map((e) => [e.state, e.gate || null, e.asked, e.job]), [['delivered', null, '@clodex ask it', null], ['refused', 'duplicate', '@clodex ask it again', null]]);
    assert.strictEqual(w.delivered.length, 1);
  } finally {
    w.svc.dispose();
  }
});

test('choosing a topic commits it, a name that is no topic is refused in words and changes nothing, and the choice survives a restart of the file', async () => {
  const w = world();
  try {
    assert.deepStrictEqual(await w.svc.setCurrent('loose'), { ok: true, current: 'loose' });
    assert.strictEqual(w.svc.state().current, 'loose');
    assert.deepStrictEqual(await w.svc.setCurrent('nope'), { ok: false, code: 'unknown-thread', detail: 'there is no project or topic named "nope"' });
    assert.deepStrictEqual(await w.svc.setCurrent(''), { ok: false, code: 'unknown-thread', detail: 'no project or topic was named' });
    assert.strictEqual(w.svc.state().current, 'loose');
    assert.deepStrictEqual(await w.svc.setCurrent('front'), { ok: true, current: 'front' });
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(w.home, 'state.json'), 'utf8')).current, 'front');
    assert.deepStrictEqual(threadOptions(w.svc.state()).map((o) => [o.value, o.label]), [['front', 'General assistant'], ['clodex', '@clodex'], ['loose', '@loose']]);
    assert.strictEqual((await w.svc.setConfig({ enabled: false })).ok, true);
    assert.strictEqual((await w.svc.setCurrent('loose')).code, 'disabled');
  } finally {
    w.svc.dispose();
  }
});

test('a topic chosen while an answer runs stays chosen when that answer arrives', async () => {
  let choose = async () => {};
  const w = world([[{ tool: 'board', args: {} }]], { board: async () => { await choose(); return []; } });
  try {
    let picked = null;
    choose = async () => { picked = picked || await w.svc.setCurrent('loose'); };
    assert.strictEqual((await w.svc.send({ text: '@clodex what is open?' })).ok, true);
    assert.deepStrictEqual(picked, { ok: true, current: 'loose' }, 'ENTER: the topic was chosen during the answer');
    assert.ok(w.pushed.some((e) => e.kind === 'answer' && e.thread === 'clodex'), 'ENTER: the answer arrived');
    assert.strictEqual(w.svc.state().current, 'loose');
    assert.strictEqual((await w.svc.send({ text: '@clodex and now?' })).ok, true);
    assert.strictEqual(w.svc.state().current, 'clodex');
  } finally {
    w.svc.dispose();
  }
});

test('a choice that cannot be saved is refused and leaves the topic as it was', async () => {
  const w = world();
  try {
    await w.svc.setCurrent('clodex');
    fs.rmSync(path.join(w.home, 'state.json'));
    fs.mkdirSync(path.join(w.home, 'state.json'));
    const r = await w.svc.setCurrent('loose');
    assert.deepStrictEqual([r.ok, r.code], [false, 'error']);
    assert.strictEqual(w.svc.state().current, 'clodex');
  } finally {
    w.svc.dispose();
  }
});

test('a choice made while state.json cannot be opened is refused, and taken once it can be', async () => {
  const w = world();
  try {
    fs.mkdirSync(path.join(w.home, 'state.json'));
    const r = await w.svc.setCurrent('loose');
    assert.deepStrictEqual([r.ok, r.code, w.svc.state().current], [false, 'error', null]);
    fs.rmdirSync(path.join(w.home, 'state.json'));
    assert.strictEqual((await w.svc.setCurrent('loose')).ok, true);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(w.home, 'state.json'), 'utf8')).current, 'loose');
  } finally {
    w.svc.dispose();
  }
});

const UNSAVED = [
  ['the write fails', (home) => fs.mkdirSync(path.join(home, 'config.json.tmp')), /EISDIR/],
  ['config.json cannot be read', (home) => { fs.rmSync(path.join(home, 'config.json')); fs.mkdirSync(path.join(home, 'config.json')); }, /config\.json cannot be opened \(EISDIR\)/],
];

for (const [name, breakIt, cause] of UNSAVED) {
  test(`turning it off when ${name} says it is off now and that a restart turns it on again`, async () => {
    const w = world();
    try {
      assert.strictEqual((await w.svc.send({ text: '/topics' })).ok, true);
      assert.ok(fs.existsSync(path.join(w.home, 'service.lock')), 'ENTER: the service holds its lock');
      breakIt(w.home);
      const r = await w.svc.setConfig({ enabled: false });
      assert.deepStrictEqual([r.ok, r.code], [false, 'off-unsaved']);
      assert.match(r.detail, /^it is off now, but this could not be saved, so a restart turns it on again \(/);
      assert.match(r.detail, cause);
      const st = w.svc.state();
      assert.deepStrictEqual([st.enabled, st.readOnly, fs.existsSync(path.join(w.home, 'service.lock'))], [false, false, false]);
      assert.match(needsText(st), /^The Assistant is off: this could not be saved, so a restart turns it on again \(/);
      assert.strictEqual((await w.svc.send({ text: '/topics' })).code, 'disabled');
      assert.strictEqual((await w.svc.setConfig({ enabled: false })).code, 'disabled');
    } finally {
      w.svc.dispose();
    }
  });
}

test('a member with no records stays in the topic list after another topic is chosen', async () => {
  const w = world();
  try {
    fs.writeFileSync(path.join(w.home, 'members.json'), JSON.stringify({ v: 1, rev: 1, members: { bare: { label: 'bare', sources: [] } } }));
    assert.deepStrictEqual(await w.svc.setCurrent('bare'), { ok: true, current: 'bare' });
    assert.deepStrictEqual(await w.svc.setCurrent('loose'), { ok: true, current: 'loose' });
    assert.deepStrictEqual(threadOptions(w.svc.state()).map((o) => o.value), ['front', 'clodex', 'loose', 'bare']);
  } finally {
    w.svc.dispose();
  }
});
