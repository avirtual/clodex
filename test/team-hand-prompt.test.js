'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { extractTaskDir } = require('../tickets-store');
const { resolveTaskDir } = require('../team-cost');
const { projectDirFor } = require('../clodex-paths');

const DIR = path.join(__dirname, '..', 'resources', 'library', 'prompts', 'system');
const hand = fs.readFileSync(path.join(DIR, 'clodex-team-hand.md'), 'utf-8');
const reviewer = fs.readFileSync(path.join(DIR, 'clodex-team-reviewer.md'), 'utf-8');

function bullet(text, head) {
  const at = text.indexOf(head);
  assert.ok(at >= 0, `bullet "${head}" present`);
  const rest = text.slice(at + 1);
  const next = rest.search(/\n(- |\n|#)/);
  return text.slice(at, next < 0 ? undefined : at + 1 + next);
}

test('the hand prompt delegates unmapped reading, not a file count, and drops the cheap-context claim', () => {
  assert.ok(hand.includes('a question still open'), 'the open-question trigger is named');
  assert.ok(hand.includes('clodex-agents:clodex-locate'), 'and the agent it hands the survey to');
  assert.doesNotMatch(hand, /names\s+more than two files/, 'the file-count trigger is gone');
  assert.doesNotMatch(hand, /yours\s+is cheap/, 'the opening no longer calls the hand context cheap');
});

test('C11: a blocked hand dms its lead urgently', () => {
  assert.match(hand, /dm <lead> urgent/);
});

test('C8: a verdict-prescribed qualifier is allowed', () => {
  assert.match(hand, /unless a verdict prescribes the qualifier/);
});

test('G7: a hand touching the runner carries the empty-suite rule', () => {
  assert.ok(hand.includes('TOTALS: 0 pass, 0 fail, 0 tests'));
});

test('G1: the hand prompt says where the task artifact is', () => {
  assert.ok(hand.includes("task-dir path on your spec's title line"));
});

const LIBRARY = path.join(DIR, '..', '..');
for (const [file, folder] of [
  ['prompts/system/clodex-team-hand.md', '$CLODEX_SEAT_WORK/<leaf>-<hash>/tasks/'],
  ['kits/clodex/prompts/system/clodex-team-hand.md', '$CLODEX_SEAT_WORK/<leaf>-<hash>/tasks/'],
  ['kits/default/prompts/system/hand.md', '$CLODEX_SEAT_WORK/<leaf>-<hash>/tasks/'],
  ['prompts/system/clodex-team-lead.md', '$CLODEX_SEAT_WORK/<leaf>-<hash>/tasks/<task>/'],
  ['kits/clodex/prompts/system/clodex-team-lead.md', '$CLODEX_SEAT_WORK/<leaf>-<hash>/tasks/<task>/'],
  ['kits/default/prompts/system/lead.md', '$CLODEX_SEAT_WORK/<leaf>-<hash>/tasks/<task>/'],
]) {
  test(`${file} names the task folder by CLODEX_SEAT_WORK and the TASK DIR line`, () => {
    const text = fs.readFileSync(path.join(LIBRARY, file), 'utf-8');
    assert.ok(text.includes(folder));
    assert.ok(text.includes('`TASK DIR:`'));
    assert.ok(!text.includes('.clodex/projects'));
  });
}

for (const file of ['prompts/system/clodex-team-lead.md', 'kits/clodex/prompts/system/clodex-team-lead.md', 'kits/default/prompts/system/lead.md']) {
  test(`${file}: the task dir form it prescribes for a ticket's first line resolves to the project's artifact dir`, () => {
    const b = bullet(fs.readFileSync(path.join(LIBRARY, file), 'utf-8'), '- Artifacts live outside');
    assert.match(b, /on a\s+ticket's\s+first\s+line/, 'ENTER: the bullet says what goes on the first line');
    const forms = b.match(/`[^`]*tasks\/<task>\/`/g);
    const form = forms[forms.length - 1].slice(1, -1);
    const home = path.join(path.sep, 'h');
    const root = path.join(home, '.clodex');
    const projectDir = projectDirFor(root, '/work/app');
    const line = `Title words — ${form.replace('<leaf>-<hash>', path.basename(projectDir)).replace('<task>', 'foo')}`;
    for (const workDir of [null, path.join(home, '.clodex-work', path.basename(projectDir))]) {
      assert.strictEqual(
        resolveTaskDir({ taskDir: extractTaskDir(line), projectDir, projectsRoot: path.join(root, 'projects'), homedir: home, workDir }),
        path.join(projectDir, 'tasks', 'foo'),
      );
    }
  });
}

test('C6: the rework bullet carries no self-compact exception', () => {
  const b = bullet(hand, '- Compaction:');
  assert.ok(!b.includes('context compact'), b);
});

test('R3: the reviewer scope arrives from ticket-loop', () => {
  assert.ok(reviewer.includes('from ticket-loop'));
});

test('C2: the reviewer prompt no longer says the lead spawned it', () => {
  assert.ok(!reviewer.includes('The lead spawned you'));
});

test('the shipped lead and hand prompts both name `sandbox port add`', () => {
  const lead = fs.readFileSync(path.join(DIR, 'clodex-team-lead.md'), 'utf-8');
  assert.match(lead, /From a desktop seat, publish a port[\s\S]*\[agent:team sandbox port add <container>\[:<host>\] \[proto:http\]\][\s\S]*Inside the\s+box, `sandbox port …`, `sandbox status` and\s+`sandbox bootstrap packages\|setup\|start\|show\|clear` are relayed to the host\s+\(the box needs the relay grant, on by default for a team's own box\); up,\s+rebuild, restart and down stay desktop-only\./);
  assert.match(hand, /a missing one is\s+published from the Sandbox panel by the operator or by a lead on a desktop\s+seat with `sandbox port add`\./);
});
