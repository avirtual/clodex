// The shipped portable LEAD template (t770).
//
// The lead is the seat that carries a project's whole context on every turn, and
// a bare [agent:spawn name:X-lead cwd:Y] used to hand it every skill, every
// plugin and no exec grants at all. These pins hold the shape the default
// resolution now reaches for, and hold it AGAINST the hand template rather than
// against a copy of its fields — the two must not drift apart silently.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { usesTeamRoot } = require('../team-root-expand');
const { mkTmpRoot } = require('./lib/tmp-roots');

const TPL_DIR = path.join(__dirname, '..', 'resources', 'library', 'templates');
const LEAD_PATH = path.join(TPL_DIR, 'clodex-team-lead.json');
const HAND_PATH = path.join(TPL_DIR, 'clodex-team-hand.json');
const tpl = JSON.parse(fs.readFileSync(LEAD_PATH, 'utf-8'));
const hand = JSON.parse(fs.readFileSync(HAND_PATH, 'utf-8'));

test('the shipped lead template writes ${TEAM_ROOT}, never an absolute path', () => {
  assert.strictEqual(tpl.cwd, '${TEAM_ROOT}');
  assert.ok(usesTeamRoot(tpl.cwd), 'and it is the literal the expander recognizes');
});

test('its name matches its filename stem — a role naming it must resolve', () => {
  assert.strictEqual(tpl.name, 'clodex-team-lead');
  assert.strictEqual(path.basename(LEAD_PATH, '.json'), tpl.name);
});

test('the stock lead pins a 1M-context model, every skill off', () => {
  const args = tpl.extraArgs || [];
  assert.strictEqual(args[0], '--model',
    'the FIRST --model is the one honoured (reviewerModelArgs, deriveModelTemplate), so the pin must lead the array');
  assert.match(args[1], /\[1m\]$/,
    'the ruling is 1M everywhere: a bare alias resolves to the 200k window');
  assert.deepStrictEqual(tpl.disabledSkills, ['*']);
});

test('it grants spawn, probes and none of the privileged intents', () => {
  // `spawn` and `scratch` (probes) are what the lead has over a hand, and they
  // had to be added: task, team and team-review are ungateable.
  // term/reboot/team-create are privileged: withoutPrivilegedIntentsFor strips
  // them off any agent-initiated spawn anyway, so a template naming one would
  // read as a grant that silently does nothing.
  assert.ok(tpl.intents.includes('spawn'), 'the lead must be able to open seats');
  for (const priv of ['term', 'reboot', 'team-create']) {
    assert.ok(!tpl.intents.includes(priv), `${priv} is privileged and must stay off`);
  }
  assert.deepStrictEqual(tpl.intents, [...hand.intents, 'spawn', 'scratch'],
    'otherwise the hand\'s intent set exactly — spawn and probes are the only difference');
});

test('it carries the hand\'s three portable exec grants, unchanged', () => {
  // The grant is the capability: without these the lead cannot run its own
  // roster or its own suite, which is what a box-default spawn left it with.
  assert.deepStrictEqual(tpl.execCommands, hand.execCommands);
  assert.deepStrictEqual(tpl.execCommands, ['clodex-team', 'clodex-monitor', 'clodex-run-tests']);
});

test('its tool posture is the hand\'s, read from the hand file rather than copied', () => {
  // A second literal list here is the drift: the hand's posture is reviewed and
  // this template is derived from it, so the pin must fail when they diverge.
  assert.deepStrictEqual(tpl.disabledTools, hand.disabledTools);
  assert.deepStrictEqual(tpl.denyBuiltins, hand.denyBuiltins);
});

test('spawnerHint is the string "on", inverted from the hand it derives from', () => {
  // Shape only. NOTHING reads a template's top-level `spawnerHint`: the live
  // switch is env.CLODEX_SPAWNER_HINT, which session-manager reads off the
  // merged env, and neither this template nor the hand sets it. So this pins
  // that the derived file inverted the field, not that any block was turned on.
  assert.strictEqual(tpl.spawnerHint, 'on');
  assert.strictEqual(hand.spawnerHint, 'off');
  assert.strictEqual(tpl.env && tpl.env.CLODEX_SPAWNER_HINT, undefined,
    'and the field that WOULD take effect is unset, exactly as on the hand');
});

test('it names the team-project append stem, like the hand', () => {
  assert.deepStrictEqual(tpl.appendPromptFiles, ['team-project']);
});

test('it carries no systemPromptFile — the role prompt arrives via the team block', () => {
  // The lead's system prompt is the role's `prompt` (clodex-team-lead), resolved
  // by _teamBlockFor. A template naming one too would fork that resolution.
  assert.strictEqual(tpl.systemPromptFile, null);
});

test('the lead and hand templates differ in exactly name, spawnerHint, intents, agents and stripLevel', () => {
  const keys = new Set([...Object.keys(tpl), ...Object.keys(hand)]);
  const differ = [...keys].filter((k) => JSON.stringify(tpl[k]) !== JSON.stringify(hand[k])).sort();
  assert.deepStrictEqual(differ, ['agents', 'intents', 'name', 'spawnerHint', 'stripLevel']);
  assert.deepStrictEqual(tpl.agents, [],
    'the hand\'s baked subagents are ticket work — the lead grants none by symmetry');
});

test('it seeds into a fresh registry byte-exact and surfaces through the templates store', () => {
  // DEFAULT_LEAD_TEMPLATE naming this stem is only correct if a fresh install
  // actually has the file — an unseeded default resolves to nothing and the
  // spawn falls back to a bare seat.
  const os = require('node:os');
  const { initStores } = require('../stores');
  const userData = mkTmpRoot('t770-ud-');
  const registryDir = mkTmpRoot('t770-reg-');
  try {
    const stores = initStores(userData, { registryDir });
    const dest = path.join(registryDir, 'library', 'templates', 'clodex-team-lead.json');
    assert.ok(fs.existsSync(dest), 'seeded on construction');
    assert.strictEqual(fs.readFileSync(dest, 'utf-8'), fs.readFileSync(LEAD_PATH, 'utf-8'),
      'byte-for-byte the shipped template');
    const seeded = stores.templates.list().find((t) => t.name === 'clodex-team-lead');
    assert.ok(seeded, 'the seeded lead template is listed');
    assert.strictEqual(seeded.cwd, '${TEAM_ROOT}', 'the token survives the store round-trip unexpanded');
    assert.deepStrictEqual(seeded.execCommands, ['clodex-team', 'clodex-monitor', 'clodex-run-tests']);
    for (const cmd of seeded.execCommands) {
      assert.ok(fs.existsSync(path.join(registryDir, 'library', 'exec', `${cmd}.json`)),
        `${cmd}.json seeded alongside it`);
    }
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(registryDir, { recursive: true, force: true });
  }
});

const LIB = path.join(__dirname, '..', 'resources', 'library');
const LIB_PROMPT = 'prompts/system/clodex-team-lead.md';
const STOCK_LEADS = [
  ['templates/clodex-team-lead.json', LIB_PROMPT],
  ['templates/clodex-team-lead-codex.json', LIB_PROMPT],
  ['templates/clodex-team-lead-muse.json', LIB_PROMPT],
  ['kits/clodex/templates/clodex-team-lead.json', 'kits/clodex/prompts/system/clodex-team-lead.md'],
  ['kits/default/templates/lead.json', 'kits/default/prompts/system/lead.md'],
];

test('every stock lead template is in the taught-verb table', () => {
  const found = ['templates', 'kits/clodex/templates', 'kits/default/templates']
    .flatMap((dir) => fs.readdirSync(path.join(LIB, dir)).filter((f) => /(^|-)lead(-[a-z]+)?\.json$/.test(f)).map((f) => `${dir}/${f}`));
  assert.deepStrictEqual(found.sort(), STOCK_LEADS.map((r) => r[0]).sort());
});

test('each intent a stock lead prompt teaches is granted by its template, or the prompt says what it needs', () => {
  const registry = require('../intent-registry');
  const gate = fs.readFileSync(path.join(__dirname, '..', 'session-manager.js'), 'utf-8');
  assert.ok(gate.includes("intentEnabledForSeat(intent.type === 'probe' ? 'scratch' : intent.type === 'dms' ? 'dm' : intent.type,"),
    'ENTER: the fire gate maps verbs to grant keys as this test does');
  const core = new Set(registry.CORE_ROWS.map((r) => r.type));
  const keyOf = (verb) => ({ probe: 'scratch', dms: 'dm' })[verb] || verb;
  for (const [tplRel, promptRel] of STOCK_LEADS) {
    const t = JSON.parse(fs.readFileSync(path.join(LIB, tplRel), 'utf-8'));
    const prompt = fs.readFileSync(path.join(LIB, promptRel), 'utf-8').replace(/\s+/g, ' ');
    const taught = new Set([...prompt.matchAll(/\[agent:([a-z][a-z-]*)( create\b)?/g)]
      .map((m) => (m[2] ? 'team-create' : m[1])).filter((v) => v !== 'end' && v !== 'from'));
    for (const must of ['probe', 'spawn', 'task', 'browser']) assert.ok(taught.has(must), `ENTER: ${promptRel} teaches ${must}`);
    for (const verb of taught) {
      if (verb === 'probe' && t.type !== 'claude') {
        assert.ok(prompt.includes('`[agent:probe]` (Claude seats only)'), `${tplRel}: ${promptRel} says probes are Claude only`);
        continue;
      }
      const granted = core.has(verb) || core.has(keyOf(verb))
        ? registry.intentEnabledForSeat(keyOf(verb), { intents: t.intents })
        : t.intents.includes(verb);
      assert.ok(granted || prompt.includes(`\`${keyOf(verb)}\` intent grant`), `${tplRel}: [agent:${verb}] is taught, not granted and no grant is named`);
    }
  }
});
