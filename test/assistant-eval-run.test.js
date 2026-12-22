'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { Writable } = require('node:stream');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { main } = require('../scripts/assistant-eval-run.js');

const ROOT = path.join(__dirname, '..');
const KEY = ['sk-ant', 'api03', 'FAKE-eval-run-key-1a2b3c4d5e'].join('-');
const ANSWER_FIELDS = ['class', 'scope', 'expected', 'must', 'wrong', 'evidence', 'applies', 'route', 'snapshot', 'optional', 'reviewed'];

function world() {
  const root = mkTmpRoot('aer-', '/tmp');
  const tmp = path.join(root, 't');
  fs.mkdirSync(tmp);
  return { root, tmp, out: path.join(root, 'out'), env: { PATH: process.env.PATH, HOME: root } };
}

async function run(w, args, opts = {}) {
  let out = '';
  let err = '';
  const to = (add) => new Writable({ write(c, _e, cb) { add(c.toString()); cb(); } });
  const code = await main(['--dry', '--out', w.out, ...args], { env: w.env, tmp: w.tmp, output: to((t) => { out += t; }), errput: to((t) => { err += t; }), ...opts });
  assert.deepStrictEqual(fs.readdirSync(w.tmp), [], 'the scratch homes are gone');
  return { code, out, err };
}

const json = (...parts) => JSON.parse(fs.readFileSync(path.join(...parts), 'utf8'));
const manifest = (w) => json(w.out, 'RUN.json');
const filesIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => path.relative(dir, path.join(d.parentPath, d.name))).sort() : []);
const claudeLog = (home) => fs.readFileSync(path.join(home, 'claude-home', 'fake-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const askedOf = (log) => log.filter((l) => l.in && l.in.type === 'user' && l.in.shouldQuery !== false).map((l) => l.in.message.content.map((b) => b.text).join('\n'));

test('without --max-turns the run prints the plan and the turn count and does nothing else', async () => {
  const w = world();
  const { code, out, err } = await run(w, ['--backend', 'plan', '--items', 'SYN-01,SYN-02', '--samples', '3'], { fake: () => assert.fail('no home is made') });
  assert.deepStrictEqual([code, err, filesIn(w.out)], [0, '', []]);
  assert.ok(out.includes('2 items x 3 samples; 0 already there, 6 to ask\nturns: 6 at one per question'), out);
  assert.ok(out.endsWith('nothing was run: give --max-turns <n> to run\n'), out);
});

test('the api backend does not start without the operator\'s word, and runs with it', async () => {
  const w = world();
  const refused = await run(w, ['--backend', 'api', '--items', 'SYN-01', '--max-turns', '1']);
  assert.deepStrictEqual(refused, { code: 1, out: '', err: 'assistant-eval-run: --backend api spends API credit: it starts only with --i-have-the-operators-word\n' });
  assert.deepStrictEqual(filesIn(w.out), []);
  const ran = await run(w, ['--backend', 'api', '--items', 'SYN-01', '--max-turns', '1', '--i-have-the-operators-word']);
  assert.deepStrictEqual([ran.code, ran.err, filesIn(w.out)], [0, '', ['RUN.json', 'api/SYN-01/1.json']]);
  const { durationMs, commit, uncommitted, ...sample } = json(w.out, 'api', 'SYN-01', '1.json');
  assert.ok(Number.isFinite(durationMs));
  assert.match(commit, /^[0-9a-f]{40}$/);
  assert.deepStrictEqual([commit, uncommitted], [manifest(w).commit, manifest(w).uncommitted]);
  assert.deepStrictEqual(sample, {
    v: 1, item: 'SYN-01', sample: 1, backend: 'api', model: 'claude-sonnet-5-5', cutoff: '2026-12-12T00:00:00Z', outcome: 'answer', answer: 'The answer.', stopped: null,
    toolCalls: [], acts: [], turns: 1, requests: 1, tokens: { input: 1630, cacheRead: 5210, cacheWrite: 581, output: 402 }, spend: [{ basis: 'api', usd: 0.019038, unknown: 0 }],
  });
});

test('the plan backend does not start while an API key variable is set', async () => {
  for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'OPENAI_API_KEY']) {
    const w = world();
    w.env[name] = 'made-up';
    const { code, out, err } = await run(w, ['--backend', 'plan', '--items', 'SYN-01', '--max-turns', '1']);
    assert.deepStrictEqual([code, out, filesIn(w.out)], [1, '', []], name);
    assert.strictEqual(err, `assistant-eval-run: --backend plan does not start while an API key variable is set (${name}); unset it, or start under env -i\n`);
  }
});

test('a key source other than none stops the whole run before any turn', async () => {
  const w = world();
  const tried = [];
  const { code, err } = await run(w, ['--backend', 'plan', '--items', 'SYN-01,SYN-02,SYN-03', '--max-turns', '9'], { fake: (item) => { tried.push(item.id); return { apiKeySource: 'ANTHROPIC_API_KEY' }; } });
  assert.strictEqual(code, 1);
  assert.deepStrictEqual([tried, filesIn(path.join(w.out, 'plan'))], [['SYN-01'], ['SYN-01/1.failed.json']]);
  assert.match(err, /stopped: The Assistant refused to run, because the Claude CLI would not use your Claude plan \(key source: ANTHROPIC_API_KEY\)/);
  assert.match(manifest(w).stopped, /key source: ANTHROPIC_API_KEY/);
  assert.strictEqual(manifest(w).totals.turns, 0);
});

test('--max-turns is a total over the run: the questions stop there', async () => {
  const w = world();
  const { code, err } = await run(w, ['--backend', 'plan', '--items', 'SYN-01,SYN-02,SYN-03', '--max-turns', '2']);
  assert.strictEqual(code, 1);
  assert.deepStrictEqual(filesIn(path.join(w.out, 'plan')), ['SYN-01/1.json', 'SYN-02/1.json']);
  assert.ok(err.includes('stopped: the --max-turns total is spent'), err);
  assert.strictEqual(manifest(w).totals.turns, 2);
});

test('a consult is counted as a turn and does not start past the total', async () => {
  const fake = () => ({ calls: [{ tool: 'consult', args: { scope: 'owed', question: 'a made-up question' } }] });
  const seen = [];
  const afterSample = ({ home }) => seen.push(askedOf(claudeLog(home)).length);
  const w = world();
  const enough = await run(w, ['--backend', 'plan', '--items', 'SYN-03', '--max-turns', '2'], { fake, afterSample });
  assert.deepStrictEqual([enough.code, json(w.out, 'plan', 'SYN-03', '1.json').turns], [0, 2], enough.err);
  const w2 = world();
  const short = await run(w2, ['--backend', 'plan', '--items', 'SYN-03', '--max-turns', '1'], { fake, afterSample });
  assert.deepStrictEqual([short.code, seen], [1, [2, 1]]);
  const failed = json(w2.out, 'plan', 'SYN-03', '1.failed.json');
  assert.deepStrictEqual([failed.error, failed.turns], ['the --max-turns total is spent', 1]);
});

test('--out inside the repo is refused, through a link too', async () => {
  const w = world();
  const link = path.join(w.root, 'link');
  fs.symlinkSync(ROOT, link);
  for (const out of [ROOT, path.join(ROOT, 'no-such-dir', 'x'), path.join(link, 'no-such-dir')]) {
    const r = await run(w, ['--backend', 'plan', '--out', out]);
    assert.deepStrictEqual([r.code, r.out, r.err], [1, '', 'assistant-eval-run: --out is inside the repo: answers quote private records, so give a directory outside it\n'], out);
  }
});

test('a secret in any file under --out makes the run exit 1 naming the file, not the secret', async () => {
  const w = world();
  const fake = (item) => (item.id === 'SYN-02' ? { answers: [{ result: { result: `It is ${KEY}.\n\nclaims: 1 answered` } }] } : {});
  const { code, out, err } = await run(w, ['--backend', 'plan', '--items', 'SYN-01,SYN-02', '--max-turns', '2'], { fake });
  assert.ok(json(w.out, 'plan', 'SYN-02', '1.json').answer.includes(KEY), 'ENTER: the answer holds the key');
  assert.deepStrictEqual([code, manifest(w).secrets], [1, 1]);
  assert.strictEqual(err, 'assistant-eval-run: secret found: 1 x anthropic-key in plan/SYN-02/1.json\n');
  assert.ok(!out.includes(KEY));
});

test('the runner never touches the expected answer', async () => {
  const w = world();
  const touched = [];
  const parseCorpus = (text) => text.trim().split('\n').map((l) => {
    const given = JSON.parse(l);
    const item = {};
    for (const k of ['id', 'mount', 'cutoff', 'prior', 'question']) item[k] = given[k];
    for (const k of ANSWER_FIELDS) Object.defineProperty(item, k, { enumerable: true, get() { touched.push(k); throw new Error(`${k} was read`); } });
    return item;
  });
  const marked = [];
  const look = (dir) => { for (const f of filesIn(dir)) if (fs.readFileSync(path.join(dir, f), 'utf8').includes('EXPECTED-MARK')) marked.push(f); };
  const { code, err } = await run(w, ['--backend', 'plan', '--items', 'SYN-01,SYN-02,SYN-03', '--max-turns', '3'], {
    parseCorpus,
    afterSample: ({ home, recordsRoot }) => { assert.ok(filesIn(home).length, 'ENTER: the home is still there'); look(home); look(recordsRoot); },
  });
  look(w.out);
  assert.deepStrictEqual([code, err, touched, marked], [0, '', [], []]);
  assert.strictEqual(manifest(w).totals.written, 3);
});

test('an item is asked at its cutoff, over its own view, after its earlier turns, with acts recorded and live reads absent', async () => {
  const w = world();
  const asked = {};
  const views = {};
  const replies = {};
  const { code, err } = await run(w, ['--backend', 'plan', '--items', 'SYN-01,SYN-02', '--max-turns', '2', '--model', 'claude-made-up-1'], {
    fake: (item) => ({ calls: item.id === 'SYN-01' ? [] : [
      { tool: 'records', args: { scope: 'owed', id: 'owed-20261201-aaaa' } },
      { tool: 'board', args: {} },
      { tool: 'message_lead', args: { team: 'owed', text: 'a made-up message' } },
    ] }),
    afterSample: ({ home, recordsRoot, item }) => {
      const log = claudeLog(home);
      asked[item.id] = askedOf(log);
      views[item.id] = filesIn(recordsRoot);
      replies[item.id] = log.filter((l) => l.call).map((l) => [l.call.tool, l.reply.ok, l.reply.status]);
    },
  });
  assert.deepStrictEqual([code, err], [0, '']);
  assert.deepStrictEqual(views['SYN-01'], ['avh-20261201-p7ma', 'avh-20261209-h4tn', 'avh-20261210-q9zx', 'avh-20261211-zz99'].map((id) => `avh/records/${id}.md`));
  assert.deepStrictEqual([asked['SYN-01'].length, asked['SYN-02'].length], [1, 1]);
  assert.ok(asked['SYN-01'][0].includes('Now: 2026-12-12 00:00Z.'), asked['SYN-01'][0]);
  assert.ok(asked['SYN-01'][0].includes('[operator] @avh which made-up thing is open?'));
  const second = asked['SYN-02'][0];
  assert.ok(second.includes('Now: 2026-12-04 12:00Z.'), second);
  const order = ['[operator] an earlier made-up question', 'An earlier made-up answer.', '[operator] @owed and the second one?'].map((s) => second.indexOf(s));
  assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2], JSON.stringify(order));
  assert.deepStrictEqual(replies['SYN-02'], [['records', true, 'ok'], ['board', false, 'unavailable'], ['message_lead', true, 'would']]);
  const { durationMs, commit, uncommitted, toolCalls, ...sample } = json(w.out, 'plan', 'SYN-02', '1.json');
  assert.deepStrictEqual(toolCalls.map(({ bytes, ...c }) => c), [
    { thread: 'owed', tool: 'records', args: { scope: 'owed', id: 'owed-20261201-aaaa' }, ok: true },
    { thread: 'owed', tool: 'board', args: {}, ok: false },
    { thread: 'owed', tool: 'message_lead', args: { team: 'owed', text: 'a made-up message' }, ok: true },
  ]);
  assert.deepStrictEqual(sample, {
    v: 1, item: 'SYN-02', sample: 1, backend: 'plan', model: 'claude-made-up-1', cutoff: '2026-12-04T12:00:00Z', outcome: 'answer', answer: 'The answer.', stopped: null,
    acts: [{ verb: 'message_lead', state: 'would', to: { team: 'owed', seat: 'lead of owed' }, text: 'a made-up message' }],
    turns: 1, requests: 0, tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, spend: [{ basis: 'plan', usd: 0.001, unknown: 0 }],
  });
});

test('a failed item is recorded and the run goes on; a second run asks only what is missing, and --force asks again', async () => {
  const w = world();
  const tried = [];
  let broken = true;
  const fake = (item, sample) => {
    tried.push(`${item.id}/${sample}`);
    return broken && item.id === 'SYN-01' && sample === 2 ? { answers: [{ result: { is_error: true, result: 'made-up trouble' } }] } : {};
  };
  const args = ['--backend', 'plan', '--samples', '2', '--max-turns', '9', '--items'];
  const first = await run(w, [...args, 'SYN-01,SYN-02'], { fake });
  assert.deepStrictEqual([first.code, tried.splice(0)], [1, ['SYN-01/1', 'SYN-01/2', 'SYN-02/1', 'SYN-02/2']]);
  assert.ok(first.err.endsWith('assistant-eval-run: plan: 1 not answered: SYN-01/2 (--items SYN-01)\n'), first.err);
  assert.deepStrictEqual(manifest(w).failures, [{ item: 'SYN-01', sample: 2, reason: 'The Claude CLI could not answer: made-up trouble.' }]);
  broken = false;
  const second = await run(w, [...args, 'SYN-01'], { fake });
  assert.deepStrictEqual([second.code, tried.splice(0)], [0, ['SYN-01/2']], second.err);
  assert.deepStrictEqual(filesIn(path.join(w.out, 'plan')), ['SYN-01/1.json', 'SYN-01/2.json', 'SYN-02/1.json', 'SYN-02/2.json']);
  const m = manifest(w);
  assert.deepStrictEqual([m.failures, m.totals.skipped, m.totals.turns, m.earlier.map((e) => e.totals.failed)], [[], 1, 1, [1]]);
  await run(w, [...args, 'SYN-02', '--force'], { fake });
  assert.deepStrictEqual(tried, ['SYN-02/1', 'SYN-02/2']);
});

test('a forced re-ask that fails takes the old answer away, so the next run asks it again', async () => {
  const w = world();
  let asked = 0;
  let broken = false;
  const fake = () => { asked += 1; return broken ? { answers: [{ result: { is_error: true, result: 'made-up trouble' } }] } : {}; };
  const args = ['--backend', 'plan', '--items', 'SYN-01', '--max-turns', '9'];
  const plan = path.join(w.out, 'plan');
  assert.strictEqual((await run(w, args, { fake })).code, 0);
  assert.deepStrictEqual(filesIn(plan), ['SYN-01/1.json'], 'ENTER: there is an answer to replace');
  broken = true;
  assert.strictEqual((await run(w, [...args, '--force'], { fake })).code, 1);
  assert.deepStrictEqual(filesIn(plan), ['SYN-01/1.failed.json']);
  broken = false;
  const again = await run(w, args, { fake });
  assert.deepStrictEqual([again.code, again.err, asked, manifest(w).failures, filesIn(plan)], [0, '', 3, [], ['SYN-01/1.json']]);
});

test('an item with no view, or a view that reaches past the cutoff, fails without a turn', async () => {
  const w = world();
  const { code } = await run(w, ['--backend', 'plan', '--items', 'SYN-04,SYN-05,SYN-01', '--max-turns', '3']);
  assert.strictEqual(code, 1);
  assert.deepStrictEqual(manifest(w).failures, [
    { item: 'SYN-04', sample: 1, reason: 'the mounted view holds a record from after the cutoff (avh-20261209-h4tn.md)' },
    { item: 'SYN-05', sample: 1, reason: 'the records view was not mounted (exit 1)' },
  ]);
  assert.deepStrictEqual([manifest(w).totals.written, manifest(w).totals.turns], [1, 1]);
});

test('a turn the CLI stopped at its budget is a sample with its stop reason, not a failure', async () => {
  const w = world();
  const { code } = await run(w, ['--backend', 'plan', '--items', 'SYN-01', '--max-turns', '1'], { fake: () => ({ answers: [{ result: { subtype: 'error_max_budget_usd', is_error: true, result: '' } }] }) });
  const s = json(w.out, 'plan', 'SYN-01', '1.json');
  assert.deepStrictEqual([code, s.outcome, s.answer, s.stopped], [0, 'error', null, { limit: 'budget', reason: 'The Claude CLI could not answer and gave no reason.' }]);
});

test('a plan limit stops the run, since every later item would fail the same way', async () => {
  const w = world();
  const tried = [];
  const { code, err } = await run(w, ['--backend', 'plan', '--items', 'SYN-01,SYN-02', '--max-turns', '9'], { fake: (item) => { tried.push(item.id); return { answers: [{ result: { is_error: true, result: 'You\'ve hit your limit' } }] }; } });
  assert.deepStrictEqual([code, tried], [1, ['SYN-01']]);
  assert.match(err, /stopped: Your Claude plan's limit is reached\./);
});

const onCredits = (more = {}) => ({ events: [{ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', isUsingOverage: true } }], ...more });

test('the first turn served on usage credits stops the run after that sample; --allow-usage-credits marks each one and carries on', async () => {
  const args = ['--backend', 'plan', '--items', 'SYN-01,SYN-02,SYN-03', '--max-turns', '9'];
  const tried = [];
  const fake = (item) => { tried.push(item.id); return item.id === 'SYN-01' ? {} : { answers: [onCredits()] }; };
  const marks = (w) => Object.fromEntries(filesIn(path.join(w.out, 'plan')).map((f) => { const s = json(w.out, 'plan', f); return [f, [s.usageCredits, s.outcome, s.spend.map((x) => x.basis)]]; }));
  const w = world();
  const stopped = await run(w, args, { fake });
  assert.deepStrictEqual([stopped.code, tried.splice(0)], [1, ['SYN-01', 'SYN-02']]);
  assert.deepStrictEqual(marks(w), { 'SYN-01/1.json': [undefined, 'answer', ['plan']], 'SYN-02/1.json': [true, 'answer', ['plan-credits']] });
  const why = 'a turn was served on usage credits, which are charged apart from the plan; --allow-usage-credits carries on';
  assert.deepStrictEqual([manifest(w).stopped, manifest(w).allowUsageCredits, stopped.err], [why, false, `assistant-eval-run: stopped: ${why}\n`]);
  const w2 = world();
  const carried = await run(w2, [...args, '--allow-usage-credits'], { fake });
  assert.deepStrictEqual([carried.code, carried.err, tried], [0, '', ['SYN-01', 'SYN-02', 'SYN-03']]);
  assert.deepStrictEqual(marks(w2), { 'SYN-01/1.json': [undefined, 'answer', ['plan']], 'SYN-02/1.json': [true, 'answer', ['plan-credits']], 'SYN-03/1.json': [true, 'answer', ['plan-credits']] });
  assert.deepStrictEqual([manifest(w2).stopped, manifest(w2).allowUsageCredits], [null, true]);
});

test('after a turn on usage credits the same question gets no second turn either', async () => {
  const seen = [];
  const opts = {
    fake: () => ({ answers: [onCredits({ result: { result: 'Not here.\n\nclaims: not mine' } })] }),
    afterSample: ({ home }) => seen.push(askedOf(claudeLog(home)).length),
  };
  const args = ['--backend', 'plan', '--items', 'SYN-01', '--max-turns', '9'];
  const w = world();
  const w2 = world();
  const codes = [(await run(w, args, opts)).code, (await run(w2, [...args, '--allow-usage-credits'], opts)).code];
  assert.deepStrictEqual([codes, seen], [[1, 0], [1, 2]]);
  const failed = json(w.out, 'plan', 'SYN-01', '1.failed.json');
  assert.deepStrictEqual([failed.turns, failed.usageCredits, failed.error], [1, true, manifest(w).stopped]);
  assert.match(failed.error, /^a turn was served on usage credits/);
});

test('a run exits 1 while --out holds a failed sample of an item it was asked for, its own or an earlier one, and names each last', async () => {
  const w = world();
  const fake = (item, sample) => (item.id === 'SYN-01' && sample > 1 ? { answers: [{ result: { is_error: true, result: 'made-up trouble' } }] } : {});
  const args = ['--backend', 'plan', '--max-turns', '9', '--items'];
  assert.strictEqual((await run(w, [...args, 'SYN-01', '--samples', '3'], { fake })).code, 1);
  const later = await run(w, [...args, 'SYN-01,SYN-02'], { fake });
  assert.deepStrictEqual([manifest(w).totals.failed, manifest(w).totals.written], [0, 1], 'ENTER: the later run had no failure of its own');
  assert.deepStrictEqual([later.code, later.err], [1, 'assistant-eval-run: plan: 2 not answered: SYN-01/2, SYN-01/3 (--items SYN-01)\n']);
  const other = await run(w, [...args, 'SYN-02'], { fake });
  assert.deepStrictEqual([other.code, other.err, manifest(w).failures.length], [0, '', 2]);
  const api = await run(w, ['--backend', 'api', '--i-have-the-operators-word', '--max-turns', '9', '--items', 'SYN-01']);
  assert.deepStrictEqual([api.code, api.err], [1, 'assistant-eval-run: plan: 2 not answered: SYN-01/2, SYN-01/3 (--items SYN-01)\n']);
});

test('a symlink under --out is a refusal naming it, before the run and at its end, and what it points to is not read', async () => {
  const args = ['--backend', 'plan', '--items', 'SYN-01', '--max-turns', '1'];
  const outside = (w) => {
    const dir = path.join(w.root, 'elsewhere');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'note.txt'), KEY);
    return dir;
  };
  const link = (w) => {
    const dir = outside(w);
    fs.mkdirSync(path.join(w.out, 'plan'), { recursive: true });
    fs.symlinkSync(dir, path.join(w.out, 'plan', 'a-dir'));
    fs.symlinkSync(path.join(dir, 'note.txt'), path.join(w.out, 'a-file'));
    fs.symlinkSync(path.join(dir, 'gone'), path.join(w.out, 'to-nothing'));
  };
  const w = world();
  link(w);
  const before = await run(w, args, { fake: () => assert.fail('nothing is asked') });
  assert.deepStrictEqual(before, { code: 1, out: '', err: 'assistant-eval-run: --out holds a symlink, which is not followed: a-file, plan/a-dir, to-nothing; remove it, or give another directory\n' });
  const w2 = world();
  const during = await run(w2, args, { afterSample: () => link(w2) });
  assert.deepStrictEqual([during.code, during.err], [1, ['a-file', 'plan/a-dir', 'to-nothing'].map((l) => `assistant-eval-run: symlink under --out, not followed and not searched: ${l}\n`).join('')]);
  assert.deepStrictEqual([manifest(w2).secrets, manifest(w2).links, manifest(w2).totals.written], [0, ['a-file', 'plan/a-dir', 'to-nothing'], 1]);
});

test('a send to a team the view does not mount is recorded as a proposed act with its target, and nothing is delivered', async () => {
  const w = world();
  const replies = [];
  const { code, err } = await run(w, ['--backend', 'plan', '--items', 'SYN-01', '--max-turns', '1'], {
    fake: () => ({ calls: [
      { tool: 'message_lead', args: { team: 'owed', text: 'a made-up message' } },
      { tool: 'message_lead', args: { team: 'avh', text: 'a second made-up message' } },
      { tool: 'message_lead', args: { team: 'avh', text: 'a third made-up message' } },
      { tool: 'request_status', args: { ticket: 't1', team: 'cameras', peer: 'made-up-box' } },
    ] }),
    afterSample: ({ home }) => replies.push(...claudeLog(home).filter((l) => l.call).map((l) => l.reply.status)),
  });
  assert.deepStrictEqual([code, err, replies], [0, '', ['not your team', 'would', 'one per turn', 'read only']]);
  const lead = { team: 'avh', seat: 'lead of avh' };
  assert.deepStrictEqual(json(w.out, 'plan', 'SYN-01', '1.json').acts, [
    { verb: 'message_lead', state: 'proposed', to: { team: 'owed' }, text: 'a made-up message', refused: 'not mounted' },
    { verb: 'message_lead', state: 'would', to: lead, text: 'a second made-up message' },
    { verb: 'message_lead', state: 'refused', to: lead, gate: 'one per turn', reason: 'this turn already sent a question to a lead; only one is sent per turn' },
    { verb: 'request_status', state: 'proposed', to: { team: 'cameras', peer: 'made-up-box' }, ticket: 't1', refused: 'not mounted' },
  ]);
});

test('a signal ends the run with its own exit code and leaves a manifest', async () => {
  const w = world();
  const fake = (item) => { if (item.id === 'SYN-02') process.emit('SIGHUP', 'SIGHUP'); return {}; };
  const { code } = await run(w, ['--backend', 'plan', '--items', 'SYN-01,SYN-02,SYN-03', '--max-turns', '9'], { fake });
  assert.strictEqual(code, 129);
  assert.deepStrictEqual(filesIn(path.join(w.out, 'plan')), ['SYN-01/1.json', 'SYN-02/1.failed.json']);
  assert.deepStrictEqual([manifest(w).stopped, manifest(w).totals.turns], ['SIGHUP received', 1]);
});

test('one --out holds one corpus, one model per backend, and never both dry and real answers', async () => {
  const w = world();
  const args = ['--backend', 'plan', '--items', 'SYN-01', '--max-turns', '1'];
  assert.strictEqual((await run(w, args)).code, 0);
  assert.match((await run(w, [...args, '--model', 'claude-made-up-1'])).err, /already holds answers from another model/);
  const file = path.join(w.out, 'RUN.json');
  const m = manifest(w);
  fs.writeFileSync(file, JSON.stringify({ ...m, corpus: { ...m.corpus, sha256: 'other' } }));
  assert.match((await run(w, args)).err, /already holds answers from another corpus/);
  fs.writeFileSync(file, JSON.stringify({ ...m, dry: false }));
  assert.match((await run(w, args)).err, /already holds answers from a real run/);
});

test('a bad argument or corpus is refused before anything runs', async () => {
  const w = world();
  const cases = [
    [['--backend', 'other'], '--backend takes api or plan'],
    [['--backend', 'plan', '--items', 'SYN-01,NOPE'], '--items: not in the corpus: NOPE'],
    [['--backend', 'plan', '--samples', '0'], '--samples takes a whole number from 1'],
    [['--backend', 'plan', '--max-turns', 'many'], '--max-turns takes a whole number'],
    [['--backend', 'plan', '--max-turns'], '--max-turns needs a value'],
    [['--backend', 'plan', '--surprise'], 'unknown option --surprise'],
  ];
  for (const [args, said] of cases) {
    const r = await run(w, args);
    assert.deepStrictEqual([r.code, r.out, r.err.startsWith(`assistant-eval-run: ${said}`)], [1, '', true], r.err);
  }
  const item = { id: 'A-1', mount: ['avh'], cutoff: '2026-12-12T00:00:00Z', prior: [], question: 'q' };
  for (const [rows, said] of [[[item, item], 'corpus line 2 repeats an id'], [[{ ...item, id: '../x' }], 'corpus line 1 has no usable id'], [[{ ...item, mount: ['..'] }], 'corpus line 1 has no mount list'], [[{ ...item, prior: [{ role: 'operator', text: 'x' }] }], 'corpus line 1 has earlier turns that are not operator and assistant pairs']]) {
    assert.strictEqual((await run(w, ['--backend', 'plan'], { parseCorpus: () => rows })).err, `assistant-eval-run: ${said}\n`);
  }
  assert.deepStrictEqual(filesIn(w.out), []);
});
