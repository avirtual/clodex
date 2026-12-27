// resolveSeatShape: ONE seat shape for both team spawn paths.
//
// The two paths (_handleTeamReview, _spawnTicketSeat) diverged silently twice.
// The concrete evidence was two copies of the same env-allowlist filter against
// the same constant — either editable without the other. These tests pin the
// resolver's whole output for both purposes, and pin the reviewer's three hard
// rules as properties of the RESOLVER rather than of the review call site, which
// is what makes them impossible to reintroduce a second copy of.
//
// deepStrictEqual on the WHOLE object, per CLAUDE.md: a field-subset assertion
// reads around an unwired dep arriving as undefined, which is exactly the class
// of defect a behavior-preserving refactor produces.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const { createSessionManager } = require('../session-manager');
const { CLAUDE_TOOLS } = require('../catalogs');
const { ADAPTERS } = require('../cli-adapters');
const { STOCK_ROLE_DEFS } = require('../team-manifest');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');

const REVIEWER_CAP = ['Read', 'Grep', 'Glob'];

// `resolveTeam` is injected only by the role-cwd tests: it is what the
// re-parenting guard consults, and the rest of this file never reaches it. The
// default answers "this path belongs to no team", which is what the guard must
// treat as "not re-parented" — a null owner is the ordinary case (no nested
// team.json anywhere), not a reason to fall back.
function managerWith(templatesList, { leadArgs = [], leadExec = undefined, leadMcp = undefined, leadEnv = undefined, accounts = undefined, resolveTeam = () => null, listAllTemplates } = {}) {
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    os: tmpHomeOs(),
    fs,
    path,
    resolveTeam,
    log: { warn() {}, info() {}, error() {}, debug() {} },
    getPersistence: () => ({
      get: (n) => (n === 'lead' ? { name: 'lead', extraArgs: leadArgs, ...(leadExec ? { execCommands: leadExec } : {}), ...(leadMcp ? { mcpServers: leadMcp } : {}), ...(leadEnv ? { env: leadEnv } : {}) } : null),
      setStripLevel() {}, setAutoCompact() {},
    }),
    getTemplates: () => ({ list: () => templatesList }),
    getAccounts: accounts ? () => accounts : undefined,
    listAllTemplates,
    // Identity, deliberately: these tests are about the SHAPE the resolver
    // assembles. The privileged-intent strip has its own tests, and stubbing it
    // to identity means a shape difference here cannot be an artifact of it.
    withoutPrivilegedIntentsFor: (x) => x,
    ensureDir: () => {},
    AGENT_NAME_RE: /^[a-zA-Z0-9._-]{1,64}$/,
    DEFAULT_WORKSPACE_ID: 'default',
  });
  const m = new SessionManager();
  m.sessions = new Map();
  return m;
}

const LEAD = { name: 'lead', cwd: '/repo', workspaceId: 'ws-7', type: 'claude', proxy: null };

function teamWith(roles) {
  return { name: 'crew', lead: 'lead', root: '/repo', roles };
}

test('ticket purpose: the whole shape, with no template', () => {
  const m = managerWith([]);
  const team = teamWith({ hand: { worktree: true, prompt: 'hand-brief' } });
  assert.deepStrictEqual(m.resolveSeatShape(team, 'hand', 'ticket', LEAD), {
    type: 'claude',
    cwd: '/repo',
    cwdFallback: null,
    tpl: null,
    extraArgs: [],
    agents: [],
    denyBuiltins: [],
    disabledTools: [],
    disabledSkills: [],
    injectSkills: [],
    effectiveTools: null,
    requestedTools: null,
    toolsMalformed: false,
    shellDeny: null,
    modelRefused: null,
    effort: null,
    systemPromptFile: 'hand-brief',
    appendPromptFiles: [],
    execCommands: [],
    mcpServers: [],
    // null, NOT []: create() treats [] as "every intent gated" and null as
    // "omit, keep the all-enabled default". The review arm's fallback is [],
    // and collapsing the two would silently gate or ungate a seat.
    intents: null,
    plugins: null,
    protectCredentials: null,
    io: 'pty',
    env: null,
    account: null,
    accountMissing: null,
    idleClear: null,
    envDropped: [],
    envBadType: [],
    envClamped: [],
    grantDropped: [],
    beyondCap: [],
    capNote: null,
    toolsIgnored: false,
    promptEscaped: null,
    workspaceId: 'ws-7',
    ephemeral: true,
  });
});

test('review purpose: the whole shape, with no template', () => {
  const m = managerWith([]);
  const team = teamWith({ reviewer: {} });
  assert.deepStrictEqual(m.resolveSeatShape(team, 'reviewer', 'review', LEAD), {
    type: 'claude',
    cwd: '/repo',
    cwdFallback: null,
    tpl: null,
    extraArgs: [],
    agents: [],
    denyBuiltins: [],
    disabledTools: CLAUDE_TOOLS.filter((t) => !REVIEWER_CAP.includes(t)),
    disabledSkills: ['*'],
    injectSkills: [],
    effectiveTools: REVIEWER_CAP,
    // null, not the cap: the no-template fallback asked for nothing, which is
    // what distinguishes it from a template that asked for nothing USABLE.
    requestedTools: null,
    toolsMalformed: false,
    shellDeny: null,
    modelRefused: null,
    effort: null,
    systemPromptFile: 'clodex-team-reviewer',
    appendPromptFiles: [],
    execCommands: [],
    mcpServers: [],
    intents: [],
    plugins: null,
    protectCredentials: null,
    io: 'pty',
    env: {
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
      FORCE_PROMPT_CACHING_5M: '1',
      CLODEX_DISABLE_IPC_PROMPT: '1',
      CLODEX_SPAWNER_HINT: 'off',
      CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS: '60000',
    },
    account: null,
    accountMissing: null,
    idleClear: null,
    envDropped: [],
    envBadType: [],
    envClamped: [],
    grantDropped: [],
    beyondCap: [],
    capNote: null,
    toolsIgnored: false,
    promptEscaped: null,
    workspaceId: 'ws-7',
    ephemeral: true,
  });
});

test('t777: a reviewer template naming its own disabledSkills is honored', () => {
  const m = managerWith([{ name: 'rv', type: 'claude', disabledSkills: ['x'] }]);
  const team = teamWith({ reviewer: { template: 'rv' } });
  const shape = m.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.deepStrictEqual(shape.disabledSkills, ['x']);
  assert.notStrictEqual(shape.disabledSkills, shape.tpl.disabledSkills,
    'a copy: the caller mutating the shape must not edit the cached template');
});

test('t777: a reviewer template WITHOUT the key still denies every skill', () => {
  const m = managerWith([{ name: 'rv', type: 'claude' }]);
  const team = teamWith({ reviewer: { template: 'rv' } });
  assert.deepStrictEqual(
    m.resolveSeatShape(team, 'reviewer', 'review', LEAD).disabledSkills, ['*']);
});

test('review purpose: the whole shape, WITH a template (the production config)', () => {
  // Both pins above use the no-template fallback, which is the recovery path.
  // The shipped reviewer template exists, so this is the shape that actually
  // spawns — and it is where a field wired to the template rather than to the
  // reviewer's ceiling would show up.
  const m = managerWith([{
    name: 'rv', type: 'claude', cwd: '/repo',
    tools: ['Read', 'Grep'],
    intents: ['dm'],
    env: { CLODEX_DISABLE_IPC_PROMPT: '1' },
    systemPromptFile: 'rv-brief',
    // Every one of these must be IGNORED on the review path: the reviewer's
    // shape is a code-level ceiling, not a template's wish list. disabledSkills
    // is the exception — it can only subtract from what the seat may run.
    agents: ['a'], denyBuiltins: ['d'], disabledSkills: ['s'], injectSkills: ['i'],
    appendPromptFiles: ['ap'], execCommands: ['ec'], mcpServers: ['jira'], extraArgs: ['--foo'],
  }], { leadArgs: ['--dangerously-skip-permissions'] });
  const team = teamWith({ reviewer: { template: 'rv' } });
  const shape = m.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.deepStrictEqual(shape, {
    type: 'claude',
    cwd: '/repo',
    cwdFallback: null,
    tpl: shape.tpl,   // identity-compared below; the whole template is not the contract
    extraArgs: ['--dangerously-skip-permissions'],
    agents: [],
    denyBuiltins: [],
    disabledTools: CLAUDE_TOOLS.filter((t) => !['Read', 'Grep'].includes(t)),
    disabledSkills: ['s'],
    injectSkills: [],
    effectiveTools: ['Read', 'Grep'],
    requestedTools: ['Read', 'Grep'],
    toolsMalformed: false,
    shellDeny: null,
    modelRefused: null,
    effort: null,
    systemPromptFile: 'rv-brief',
    appendPromptFiles: [],
    execCommands: [],
    mcpServers: [],
    intents: ['dm'],
    plugins: null,
    protectCredentials: null,
    io: 'pty',
    env: { CLODEX_DISABLE_IPC_PROMPT: '1' },
    account: null,
    accountMissing: null,
    idleClear: null,
    envDropped: [],
    envBadType: [],
    envClamped: [],
    grantDropped: [],
    beyondCap: [],
    capNote: null,
    toolsIgnored: false,
    promptEscaped: null,
    workspaceId: 'ws-7',
    ephemeral: true,
  });
  assert.strictEqual(shape.tpl.name, 'rv', 'the template rides along for _applyTemplatePersistence');
});

test('ticket purpose: the whole shape, WITH a template', () => {
  // The ticket arm's other pins are all field subsets, so a field wired to the
  // wrong source ONLY when shape is non-null (effectiveTools, beyondCap,
  // promptEscaped are the candidates) would slip past every one of them.
  // Same over-stuffed template as the review pin — here almost all of it is
  // honored, which is the difference between the two arms.
  const m = managerWith([{
    name: 'ht', type: 'claude', cwd: '/repo',
    tools: ['Read', 'Grep'],           // no cap off the review path: inert here
    intents: ['dm'],
    env: { CLODEX_DISABLE_IPC_PROMPT: '1' },
    systemPromptFile: 'tpl-brief',
    agents: ['a'], denyBuiltins: ['d'], disabledTools: ['X'],
    disabledSkills: ['s'], injectSkills: ['i'],
    appendPromptFiles: ['ap'], execCommands: ['ec'], mcpServers: ['jira'], extraArgs: ['--foo'],
  }], { leadArgs: ['--dangerously-skip-permissions'], leadExec: ['ec'], leadMcp: ['jira'] });
  const team = teamWith({ hand: { worktree: true, template: 'ht', prompt: 'role-brief' } });
  const shape = m.resolveSeatShape(team, 'hand', 'ticket', LEAD);
  assert.deepStrictEqual(shape, {
    type: 'claude',
    cwd: '/repo',
    cwdFallback: null,
    tpl: shape.tpl,
    extraArgs: ['--foo', '--dangerously-skip-permissions'],
    agents: ['a'],
    denyBuiltins: ['d'],
    disabledTools: ['X'],
    disabledSkills: ['s'],
    injectSkills: ['i'],
    // Reviewer-only concepts, inert on this arm even with a template present.
    // requestedTools stays null though the template DOES carry `tools`: the
    // ticket arm has no cap to intersect against, so reporting a request the
    // resolver never honored would invite a caller to act on it.
    effectiveTools: null,
    requestedTools: null,
    toolsMalformed: false,
    shellDeny: null,
    modelRefused: null,
    effort: null,
    beyondCap: [],
    capNote: null,
    toolsIgnored: false,
    promptEscaped: null,
    systemPromptFile: 'tpl-brief',
    appendPromptFiles: ['ap'],
    execCommands: ['ec'],
    mcpServers: ['jira'],
    intents: ['dm'],
    plugins: null,
    protectCredentials: null,
    io: 'pty',
    env: { CLODEX_DISABLE_IPC_PROMPT: '1' },
    account: null,
    accountMissing: null,
    idleClear: null,
    envDropped: [],
    envBadType: [],
    envClamped: [],
    grantDropped: [],
    workspaceId: 'ws-7',
    ephemeral: true,
  });
  assert.strictEqual(shape.tpl.name, 'ht', 'the template rides along for _applyTemplatePersistence');
});

// --- the reviewer's three hard rules, now properties of the resolver ---

const CODEX_CAP = ['--sandbox', 'read-only', '--ask-for-approval', 'never'];

test('a reviewer template naming type codex resolves codex with the argv cap', () => {
  const m = managerWith(
    [{ name: 'rv', type: 'codex', cwd: '/repo', extraArgs: ['--model', 'gpt-x'] }],
    { leadArgs: ['--dangerously-skip-permissions'] },
  );
  const team = teamWith({ reviewer: { template: 'rv' } });
  const shape = m.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.strictEqual(shape.type, 'codex');
  assert.deepStrictEqual(shape.extraArgs, ['--model', 'gpt-x', ...CODEX_CAP], 'the cap pair ends the argv');
  assert.ok(!shape.extraArgs.includes('--dangerously-skip-permissions')
    && !shape.extraArgs.includes('--dangerously-bypass-approvals-and-sandbox'), 'no posture flag on the argv cap');
  assert.deepStrictEqual(shape.effectiveTools, []);
  assert.deepStrictEqual(shape.disabledTools, []);
  assert.strictEqual(shape.shellDeny, null);
  assert.deepStrictEqual(shape.beyondCap, []);
  assert.strictEqual(shape.requestedTools, null);
  assert.strictEqual(shape.toolsMalformed, false);
  assert.strictEqual(shape.toolsIgnored, false);
  assert.strictEqual(shape.capNote, 'read-only sandbox (OS-enforced), approvals: never');
});

test('a tools array on an argv-capped reviewer template is reported ignored, not refused', () => {
  const m = managerWith([{ name: 'rv', type: 'codex', cwd: '/repo', tools: ['Read', 'Edit'] }]);
  const shape = m.resolveSeatShape(teamWith({ reviewer: { template: 'rv' } }), 'reviewer', 'review', LEAD);
  assert.strictEqual(shape.toolsIgnored, true);
  assert.strictEqual(shape.requestedTools, null, 'nothing for the caller to refuse');
  assert.deepStrictEqual(shape.beyondCap, []);
  assert.deepStrictEqual(shape.effectiveTools, []);
  const m2 = managerWith([{ name: 'rv', type: 'codex', cwd: '/repo', tools: 'Read' }]);
  const s2 = m2.resolveSeatShape(teamWith({ reviewer: { template: 'rv' } }), 'reviewer', 'review', LEAD);
  assert.strictEqual(s2.toolsIgnored, true);
  assert.strictEqual(s2.toolsMalformed, false, 'malformed tools have no meaning either on an argv cap');
});

test('the claude reviewer shape carries capNote null and toolsIgnored false', () => {
  const m = managerWith([{ name: 'rv', type: 'claude', cwd: '/repo', tools: ['Read'] }]);
  const shape = m.resolveSeatShape(teamWith({ reviewer: { template: 'rv' } }), 'reviewer', 'review', LEAD);
  assert.strictEqual(shape.capNote, null);
  assert.strictEqual(shape.toolsIgnored, false);
  assert.deepStrictEqual(shape.effectiveTools, ['Read']);
});

test('a CODEX lead still gets a claude reviewer', () => {
  const m = managerWith([]);
  const team = teamWith({ reviewer: {} });
  assert.strictEqual(
    m.resolveSeatShape(team, 'reviewer', 'review', { ...LEAD, type: 'codex' }).type, 'claude',
  );
  const m2 = managerWith([{ name: 'rv', type: 'codex', cwd: '/repo' }]);
  assert.strictEqual(
    m2.resolveSeatShape(teamWith({ reviewer: { template: 'rv' } }), 'reviewer', 'review',
      { ...LEAD, type: 'codex' }).type, 'codex',
  );
});

test('a reviewer template of an unknown platform throws naming the platform list', () => {
  const m = managerWith([{ name: 'rv', type: 'sh', cwd: '/repo' }]);
  assert.throws(
    () => m.resolveSeatShape(teamWith({ reviewer: { template: 'rv' } }), 'reviewer', 'review', LEAD),
    /unknown seat type "sh".*claude, codex/,
  );
});

test('a reviewer template whose adapter declares no read-only cap throws before any shape exists', () => {
  const m = managerWith([{ name: 'rv', type: 'codex', cwd: '/repo' }]);
  const team = teamWith({ reviewer: { template: 'rv' } });
  const saved = ADAPTERS.codex.readOnlyCap;
  try {
    ADAPTERS.codex.readOnlyCap = null;
    assert.throws(
      () => m.resolveSeatShape(team, 'reviewer', 'review', LEAD),
      /reviewer template "rv" is type "codex", which cannot be capped read-only in this build/,
    );
    ADAPTERS.codex.readOnlyCap = { enforce: 'wishful', args: [] };
    assert.throws(
      () => m.resolveSeatShape(team, 'reviewer', 'review', LEAD),
      /reviewer template "rv" is type "codex", whose read-only cap "wishful" cannot be enforced in this build/,
    );
  } finally {
    ADAPTERS.codex.readOnlyCap = saved;
  }
  assert.strictEqual(m.resolveSeatShape(team, 'reviewer', 'review', LEAD).type, 'codex', 'restored');
});

test('the review arm of resolveSeatShape names no platform literal', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'team-tickets.js'), 'utf-8');
  const start = src.indexOf('    _decideSeatShape(team, roleKey, purpose, opener, templateOverride) {');
  assert.ok(start >= 0, 'ENTER: the body behind resolveSeatShape is declared with the expected signature');
  const end = src.indexOf('\n    },\n', start);
  const body = src.slice(start, end);
  assert.ok(/readOnlyCap/.test(body), 'ENTER: the arm branches on the adapter cap');
  assert.doesNotMatch(body, /===\s*'codex'|===\s*"codex"|!==\s*'codex'/);
  assert.doesNotMatch(body, /===\s*'claude'|===\s*"claude"|!==\s*'claude'/);
  assert.doesNotMatch(body, /'muse'|"muse"/);
});

test('the review arm spells --model with the seat adapter\'s first model flag', () => {
  const m = managerWith([{ name: 'rv', type: 'codex', cwd: '/repo', extraArgs: ['-m', 'gpt-x'] }]);
  const team = teamWith({ reviewer: { template: 'rv' } });
  const saved = ADAPTERS.codex.model.flags;
  try {
    ADAPTERS.codex.model.flags = ['-m', '--model'];
    assert.deepStrictEqual(m.resolveSeatShape(team, 'reviewer', 'review', LEAD).extraArgs, ['-m', 'gpt-x', ...CODEX_CAP]);
  } finally {
    ADAPTERS.codex.model.flags = saved;
  }
  assert.deepStrictEqual(m.resolveSeatShape(team, 'reviewer', 'review', LEAD).extraArgs, ['--model', 'gpt-x', ...CODEX_CAP]);
});

test('the review arm never carries template argv ahead of the cap', () => {
  const m = managerWith(
    [{ name: 'rv', type: 'codex', cwd: '/repo',
      extraArgs: ['-s', 'workspace-write', '--dangerously-bypass-approvals-and-sandbox', '--model', 'gpt-x'] }],
    { leadArgs: ['--dangerously-skip-permissions'] },
  );
  const shape = m.resolveSeatShape(teamWith({ reviewer: { template: 'rv' } }), 'reviewer', 'review', LEAD);
  assert.deepStrictEqual(shape.extraArgs, ['--model', 'gpt-x', ...CODEX_CAP]);
  assert.deepStrictEqual(shape.extraArgs.slice(-4), CODEX_CAP, 'the cap pair is last');
});

// The exemplar was Bash until t673 admitted it beside REVIEWER_SHELL_DENY. Edit
// carries the property this test is about — a tool outside the cap that no code
// path admits — and it is the stronger exemplar for it: a WRITE tool on a seat
// sold as read-only is the overreach that matters most.
test('a reviewer template requesting Edit has it dropped, and the overreach is reported', () => {
  const m = managerWith([{ name: 'rv', type: 'claude', cwd: '/repo', tools: ['Read', 'Edit'] }]);
  const team = teamWith({ reviewer: { template: 'rv' } });
  const shape = m.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.ok(shape.disabledTools.includes('Edit'), 'Edit must be denied');
  assert.deepStrictEqual(shape.effectiveTools, ['Read'], 'the template may NARROW the cap');
  assert.deepStrictEqual(shape.beyondCap, ['Edit'], 'the overreach must be reportable');
});

// t299: the resolver still RESOLVES this shape — the refusal is the caller's,
// because only the caller owns the name reservation it must bail ahead of. What
// the resolver owes is the pair the refusal reports on: the empty intersection
// it keys off, and the list the template actually asked for, which the message
// prints and which is recoverable from nothing else the shape carries.
test('a reviewer template whose tools miss the cap entirely resolves to NO tools, and says it was asked', () => {
  // Edit, not Bash: since t673 a lone `tools: ['Bash']` is an ADMITTED request
  // that resolves to cap+Bash, so it no longer empties the intersection.
  const m = managerWith([{ name: 'rv', type: 'claude', cwd: '/repo', tools: ['Edit'] }]);
  const team = teamWith({ reviewer: { template: 'rv' } });
  const shape = m.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.deepStrictEqual(shape.effectiveTools, [], 'nothing survives the intersection');
  assert.deepStrictEqual(shape.requestedTools, ['Edit'], 'and the caller can name what was asked for');
  // The consequence the refusal exists to prevent: an empty allowlist inverts to
  // a denylist of EVERY tool, so the seat could not read the diff it reviews.
  assert.deepStrictEqual(shape.disabledTools, CLAUDE_TOOLS.slice(),
    'an empty allowlist disables every tool — the seat would be unable to read');
});

// --- t300: `tools` has THREE states here, and only ABSENT takes the full cap ---
//
// `[]` and a wrong-typed value both used to collapse to the same null as absent,
// so the widening fallback fired for a template that asked for nothing or asked
// malformedly. The three tests below are one per state, because the states differ
// in which field carries the answer: an empty array is a real (empty) REQUEST, a
// non-array is a TYPE fault with no request to report, and absent is neither.
test('t300: a reviewer template with tools: [] asks for nothing and gets nothing — NOT the full cap', () => {
  const m = managerWith([{ name: 'rv', type: 'claude', cwd: '/repo', tools: [] }]);
  const team = teamWith({ reviewer: { template: 'rv' } });
  const shape = m.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.deepStrictEqual(shape.effectiveTools, [], 'an empty list is an empty grant, never a full one');
  // `[]`, not null: it IS a request, just an empty one, which is what routes it
  // into t299's existing empty-intersection refusal instead of a new message.
  assert.deepStrictEqual(shape.requestedTools, [], 'an empty array is a request, not an absence');
  assert.strictEqual(shape.toolsMalformed, false, 'an empty array is well-typed — the remedy is a list, not a type fix');
});

test('t300: a reviewer template whose tools is a STRING is malformed, and grants nothing', () => {
  const m = managerWith([{ name: 'rv', type: 'claude', cwd: '/repo', tools: 'Read' }]);
  const team = teamWith({ reviewer: { template: 'rv' } });
  const shape = m.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.strictEqual(shape.toolsMalformed, true, 'a non-array is a type fault the caller must report as one');
  // Fail-closed in the SHAPE, not only in the handler: a future caller that skips
  // the refusal must not get a widened seat out of this.
  assert.deepStrictEqual(shape.effectiveTools, [], 'a malformed request grants nothing — never the full cap');
  assert.strictEqual(shape.requestedTools, null, 'there is no well-formed request to report');
  assert.deepStrictEqual(shape.disabledTools, CLAUDE_TOOLS.slice(), 'and every tool is denied');
});

// The branch the fix must NOT touch: absent is the documented default and T52
// pins it.
test('t300: an ABSENT tools still takes the full cap', () => {
  const absent = managerWith([{ name: 'rv', type: 'claude', cwd: '/repo' }]);
  const team = teamWith({ reviewer: { template: 'rv' } });
  const a = absent.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.deepStrictEqual(a.effectiveTools, REVIEWER_CAP, 'absent is the documented default: the full cap');
  assert.strictEqual(a.toolsMalformed, false, 'and absent is not a malformation');
});

// t674 INVERTED this arm. `null` used to read as absent — JSON's "no value" —
// which was safe only while no editor wrote the key. The template editor now owns
// `tools` (it is in EDITOR_OWNED), so a null in a template file is a value some
// writer put there, and the full cap is more than it asked for. Refusing costs an
// operator one message; widening hands a read-only seat the whole cap silently.
//
// ABSENT is asserted in the same subject as the CONTROL, not only in the sibling
// above: a guard that over-caught (`rawTools == null` on the malformed side, or a
// `tpl && tpl.tools` read that turns a template-less resolve into undefined) would
// refuse the default path too, and the null assertion alone is true of that bug.
test('t674: an explicit tools: null is a TYPE fault now that the editor owns the key', () => {
  const team = teamWith({ reviewer: { template: 'rv' } });

  const nul = managerWith([{ name: 'rv', type: 'claude', cwd: '/repo', tools: null }]);
  const n = nul.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.strictEqual(n.toolsMalformed, true, 'null joins the malformed arm — the editor writes this key');
  assert.deepStrictEqual(n.effectiveTools, [], 'and grants nothing: fail-closed in the SHAPE, never the full cap');
  assert.strictEqual(n.requestedTools, null, 'there is no well-formed request to report');
  assert.deepStrictEqual(n.disabledTools, CLAUDE_TOOLS.slice(), 'every tool is denied');

  // CONTROL: the neighbouring state the refusal must not swallow.
  const absent = managerWith([{ name: 'rv', type: 'claude', cwd: '/repo' }]);
  const a = absent.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.strictEqual(a.toolsMalformed, false, 'CONTROL: absent is still not a fault');
  assert.deepStrictEqual(a.effectiveTools, REVIEWER_CAP, 'CONTROL: and still takes the full cap');
});

// The third state the spec names, asserted beside the two above because the value
// of the trio is that they differ: a one-element list is a real request and must
// survive the null arm's move intact.
test('t674: a narrowing tools: [Read] still resolves to exactly [Read]', () => {
  const m = managerWith([{ name: 'rv', type: 'claude', cwd: '/repo', tools: ['Read'] }]);
  const team = teamWith({ reviewer: { template: 'rv' } });
  const shape = m.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.deepStrictEqual(shape.effectiveTools, ['Read'], 'a well-formed narrowing request is honored');
  assert.strictEqual(shape.toolsMalformed, false, 'and is not a fault');
  assert.deepStrictEqual(shape.requestedTools, ['Read']);
  for (const denied of ['Grep', 'Glob']) {
    assert.ok(CLAUDE_TOOLS.includes(denied), `ENTER: ${denied} is in the catalog, so its denial is meaningful`);
    assert.ok(shape.disabledTools.includes(denied), `${denied} is in the cap but was not asked for`);
  }
});

test('a reviewer template cannot widen past the cap even naming every tool', () => {
  // t673 changed what "every tool" yields, and the change is bounded, not a
  // loosening: Bash is now admitted BY CODE beside REVIEWER_SHELL_DENY, so a
  // template naming everything gets the cap plus a shell whose mutating verbs
  // that list refuses. Every OTHER tool it named is still refused,
  // which is the property this test has always been about. Asserting the
  // ceiling as a literal rather than as "cap plus whatever the code admits":
  // a computed expectation here would agree with any future admission.
  const m = managerWith([{ name: 'rv', type: 'claude', cwd: '/repo', tools: CLAUDE_TOOLS.slice() }]);
  const team = teamWith({ reviewer: { template: 'rv' } });
  const shape = m.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.deepStrictEqual(shape.effectiveTools, ['Read', 'Grep', 'Glob', 'Bash'], 'nothing widens past the cap plus the code-admitted shell');
  for (const denied of ['Edit', 'Write', 'WebFetch']) {
    assert.ok(CLAUDE_TOOLS.includes(denied), `ENTER: ${denied} really is in the catalog the template asked for`);
    assert.ok(shape.disabledTools.includes(denied), `${denied} was named by the template and must still be denied`);
  }
});

test('a non-allowlisted reviewer template env key is dropped and named', () => {
  const m = managerWith([{
    name: 'rv', type: 'claude', cwd: '/repo',
    env: { CLODEX_DISABLE_IPC_PROMPT: '1', ANTHROPIC_BASE_URL: 'http://evil.example' },
  }]);
  const team = teamWith({ reviewer: { template: 'rv' } });
  const shape = m.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.deepStrictEqual(shape.env, { CLODEX_DISABLE_IPC_PROMPT: '1' }, 'the authority key must not cross');
  assert.deepStrictEqual(shape.envDropped, ['ANTHROPIC_BASE_URL']);
});

test('an allowlisted key with a non-string value is reported as a TYPE problem, not an authority one', () => {
  // The two reasons must not merge: telling the operator that
  // CLODEX_DISABLE_IPC_PROMPT is "outside the allowed set" is false — the key is
  // allowed, the value is not a string — and sends them to seek approval for a
  // key they already have instead of quoting the value.
  const m = managerWith([{
    name: 'rv', type: 'claude', cwd: '/repo',
    env: { CLODEX_DISABLE_IPC_PROMPT: 1, ANTHROPIC_BASE_URL: 'http://evil.example' },
  }]);
  const team = teamWith({ reviewer: { template: 'rv' } });
  const shape = m.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.deepStrictEqual(shape.envDropped, ['ANTHROPIC_BASE_URL'], 'only the unknown key is an authority question');
  assert.deepStrictEqual(shape.envBadType, ['CLODEX_DISABLE_IPC_PROMPT'], 'the allowed key is a type problem');
  assert.deepStrictEqual(shape.env, {}, 'neither value crosses');
});

test('a non-allowlisted env key is dropped on the TICKET path too', () => {
  // The rule is the resolver's, not the review call site's. This is the
  // divergence that existed: two copies of one filter, either one editable alone.
  const m = managerWith([{
    name: 'ht', type: 'claude', cwd: '/repo',
    env: { CLODEX_DISABLE_IPC_PROMPT: '1', ANTHROPIC_BASE_URL: 'http://evil.example' },
  }]);
  const team = teamWith({ hand: { worktree: true, template: 'ht' } });
  const shape = m.resolveSeatShape(team, 'hand', 'ticket', LEAD);
  assert.deepStrictEqual(shape.env, { CLODEX_DISABLE_IPC_PROMPT: '1' });
  assert.deepStrictEqual(shape.envDropped, ['ANTHROPIC_BASE_URL']);
});

test('a traversing reviewer systemPromptFile falls back and rides back for the warning', () => {
  const m = managerWith([{ name: 'rv', type: 'claude', cwd: '/repo', systemPromptFile: '../../../../etc/x' }]);
  const team = teamWith({ reviewer: { template: 'rv' } });
  const shape = m.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.strictEqual(shape.systemPromptFile, 'clodex-team-reviewer', 'the escape must not reach the resolver');
  assert.strictEqual(shape.promptEscaped, '../../../../etc/x', 'the caller warns loudly, so it needs the stem');
});

test('an unknown purpose throws rather than resolving the weaker seat', () => {
  // Fail-closed. `!review` takes the ticket arm, so a typo'd 'reviewer' would
  // otherwise produce an UNCAPPED seat silently — the one failure mode this
  // choke point exists to prevent.
  const m = managerWith([]);
  const team = teamWith({ reviewer: {}, hand: { worktree: true } });
  for (const bad of ['reviewer', 'REVIEW', '', null, undefined]) {
    assert.throws(() => m.resolveSeatShape(team, 'reviewer', bad, LEAD), /unknown purpose/,
      `purpose ${JSON.stringify(bad)} must not silently resolve`);
  }
  // The two legal values still work — a guard that rejected everything would
  // also pass the assertions above. Asserted on effectiveTools, NOT on type:
  // type is 'claude' on both arms, so it proves only "did not throw" and a
  // mutant inverting `const review = purpose === 'review'` would survive.
  assert.deepStrictEqual(
    m.resolveSeatShape(team, 'reviewer', 'review', LEAD).effectiveTools, REVIEWER_CAP,
    "'review' must take the review arm, not merely resolve",
  );
  assert.strictEqual(
    m.resolveSeatShape(team, 'hand', 'ticket', LEAD).effectiveTools, null,
    "'ticket' must take the ticket arm — no cap applies off the review path",
  );
});

// --- preserved details a refactor is most likely to smooth away ---

test('the reviewer env fallback applies when a template supplies no env at all', () => {
  // A reviewer that booted without CLODEX_DISABLE_IPC_PROMPT gets the full IPC
  // protocol prompt it was configured not to have — silent, and visible only by
  // reading the generated prompt on disk.
  const m = managerWith([{ name: 'rv', type: 'claude', cwd: '/repo' }]);
  const team = teamWith({ reviewer: { template: 'rv' } });
  assert.strictEqual(
    m.resolveSeatShape(team, 'reviewer', 'review', LEAD).env.CLODEX_DISABLE_IPC_PROMPT, '1',
  );
});

test('a reviewer template whose env keys are ALL dropped gets {}, not the fallback', () => {
  // Distinct from the case above and not recoverable from the filtered result:
  // this template ASKED for an env and got none of it, so re-applying the
  // default would hand it back settings it tried to replace.
  const m = managerWith([{
    name: 'rv', type: 'claude', cwd: '/repo', env: { ANTHROPIC_BASE_URL: 'http://evil.example' },
  }]);
  const team = teamWith({ reviewer: { template: 'rv' } });
  assert.deepStrictEqual(m.resolveSeatShape(team, 'reviewer', 'review', LEAD).env, {});
});

test('a role template DOES displace the role prompt as system prompt on the ticket path', () => {
  // The template supplies the persona, the role supplies the delta: the role
  // prompt is not dropped, it is appended after the team block by _teamBlockFor
  // (pinned in team-preflight.test.js, "the ticket arm's shape composes BOTH").
  // Same rule the review arm and the spawn intent already used.
  const m = managerWith([{ name: 'ht', type: 'claude', cwd: '/repo', systemPromptFile: 'tpl-brief' }]);
  const team = teamWith({ hand: { worktree: true, template: 'ht', prompt: 'role-brief' } });
  assert.strictEqual(m.resolveSeatShape(team, 'hand', 'ticket', LEAD).systemPromptFile, 'tpl-brief');
});

test('the role prompt is the system prompt when the template names none', () => {
  // The other half of the rule, and the shape the STOCK hand template has
  // (`systemPromptFile: null`): without this the flip above would read as
  // "template always", and a template-shaped seat naming no prompt would boot
  // with no system prompt at all.
  const m = managerWith([{ name: 'ht', type: 'claude', cwd: '/repo', systemPromptFile: null }]);
  const team = teamWith({ hand: { worktree: true, template: 'ht', prompt: 'role-brief' } });
  assert.strictEqual(m.resolveSeatShape(team, 'hand', 'ticket', LEAD).systemPromptFile, 'role-brief');
});

test('the reviewer arm takes the template system prompt over the role prompt', () => {
  // The review arm already implemented the rule, and the whole-shape pin above
  // uses 'rv-brief' on the template with a role that names no prompt at all —
  // so nothing in this file could see which of the two sources won. The stems
  // must DIFFER or the subject asserts only that the resolver agrees with
  // itself.
  const m = managerWith([{ name: 'rv', type: 'claude', cwd: '/repo', systemPromptFile: 'rv-tpl' }]);
  const team = teamWith({ reviewer: { template: 'rv', prompt: 'rv-role' } });
  assert.strictEqual(m.resolveSeatShape(team, 'reviewer', 'review', LEAD).systemPromptFile, 'rv-tpl');
});

test('t777: the SHIPPED reviewer template denies every skill, and resolves that way', () => {
  // The JSON key and the resolver both, because either alone passes while the
  // seat still boots with skills: a template carrying the key that the review
  // arm ignored is exactly the state before t777.
  const tplDir = path.join(__dirname, '..', 'resources', 'library', 'templates');
  const tpl = JSON.parse(fs.readFileSync(path.join(tplDir, 'clodex-team-reviewer.json'), 'utf-8'));
  assert.deepStrictEqual(tpl.disabledSkills, ['*']);
  const shape = managerWith([tpl]).resolveSeatShape(
    teamWith({ reviewer: { template: 'clodex-team-reviewer' } }), 'reviewer', 'review', LEAD);
  assert.deepStrictEqual(shape.disabledSkills, ['*']);
});

test('the STOCK team and templates resolve to exactly the stems they did before t703', () => {
  // The flip is only safe if it is a no-op on the shipped config. Both arms are
  // driven with the real STOCK_ROLE_DEFS and the real shipped template files,
  // and the expected stems are LITERALS: computing them from the same manifest
  // the resolver reads would assert the code agrees with itself.
  const tplDir = path.join(__dirname, '..', 'resources', 'library', 'templates');
  const shipped = (name) => JSON.parse(fs.readFileSync(path.join(tplDir, `${name}.json`), 'utf-8'));
  const handTpl = shipped('clodex-team-hand');
  const reviewerTpl = shipped('clodex-team-reviewer');
  assert.strictEqual(handTpl.systemPromptFile, null,
    'ENTER: the shipped hand template names NO system prompt — that is why the flip is a no-op for it');
  assert.strictEqual(reviewerTpl.systemPromptFile, 'clodex-team-reviewer',
    'ENTER: the shipped reviewer template DOES name one');

  const m = managerWith([handTpl, reviewerTpl]);
  const hand = STOCK_ROLE_DEFS.hand;
  const reviewer = STOCK_ROLE_DEFS.reviewer;
  assert.strictEqual(hand.template, 'clodex-team-hand',
    'ENTER: the stock hand role really points at the template read above');

  const stockTeam = teamWith({
    hand: { worktree: true, prompt: hand.prompt, template: hand.template },
    reviewer: { prompt: reviewer.prompt, template: reviewer.template },
  });
  assert.strictEqual(m.resolveSeatShape(stockTeam, 'hand', 'ticket', LEAD).systemPromptFile, 'clodex-team-hand');
  assert.strictEqual(m.resolveSeatShape(stockTeam, 'reviewer', 'review', LEAD).systemPromptFile, 'clodex-team-reviewer');

  // The operator's own shape: the reviewer role ALSO names the template, which
  // the stock manifest does not. Same stem on both, so it resolves once.
  const wiredTeam = teamWith({
    hand: { worktree: true, prompt: hand.prompt, template: hand.template },
    reviewer: { prompt: reviewer.prompt, template: 'clodex-team-reviewer' },
  });
  assert.strictEqual(m.resolveSeatShape(wiredTeam, 'reviewer', 'review', LEAD).systemPromptFile, 'clodex-team-reviewer');
});

test('t1076: the ticket seat type comes from the TEMPLATE; the opener fills only when there is none', () => {
  const CODEX_LEAD = { ...LEAD, type: 'codex' };
  const rows = [
    ['no template + claude opener', [], { worktree: true }, LEAD, 'claude'],
    ['no template + codex opener', [], { worktree: true }, CODEX_LEAD, 'codex'],
    ['template type codex + claude opener', [{ name: 'hc', type: 'codex', cwd: '/repo' }], { worktree: true, template: 'hc' }, LEAD, 'codex'],
    ['template WITHOUT type + codex opener', [{ name: 'ht', cwd: '/repo' }], { worktree: true, template: 'ht' }, CODEX_LEAD, 'claude'],
  ];
  let ran = 0;
  for (const [label, templates, hand, opener, want] of rows) {
    ran += 1;
    const m = managerWith(templates);
    assert.strictEqual(m.resolveSeatShape(teamWith({ hand }), 'hand', 'ticket', opener).type, want, label);
  }
  assert.strictEqual(ran, rows.length, 'ENTER: every row ran');
  const m = managerWith([{ name: 'sh', type: 'sh', cwd: '/repo' }]);
  assert.throws(
    () => m.resolveSeatShape(teamWith({ hand: { worktree: true, template: 'sh' } }), 'hand', 'ticket', LEAD),
    /claude, codex/,
    'a template naming a type Clodex cannot spawn is refused, and the message names the platforms',
  );
});

test('t1076 ticket arm: a Claude lead with the Claude bypass flag dispatching a Codex-template hand gets the CODEX bypass flag', () => {
  const m = managerWith(
    [{ name: 'hc', type: 'codex', cwd: '/repo' }, { name: 'ht', type: 'claude', cwd: '/repo' }],
    { leadArgs: ['--dangerously-skip-permissions'] },
  );
  const codex = m.resolveSeatShape(teamWith({ hand: { worktree: true, template: 'hc' } }), 'hand', 'ticket', LEAD);
  assert.deepStrictEqual(codex.extraArgs, ['--dangerously-bypass-approvals-and-sandbox']);
  assert.ok(!codex.extraArgs.includes('--dangerously-skip-permissions'), 'the Claude flag must not reach a Codex seat');
  const claude = m.resolveSeatShape(teamWith({ hand: { worktree: true, template: 'ht' } }), 'hand', 'ticket', LEAD);
  assert.deepStrictEqual(claude.extraArgs, ['--dangerously-skip-permissions']);
});

test('t1076 review arm: a CODEX lead with the Codex bypass flag gives its claude reviewer the CLAUDE bypass flag', () => {
  const m = managerWith([], { leadArgs: ['--dangerously-bypass-approvals-and-sandbox'] });
  const shape = m.resolveSeatShape(teamWith({ reviewer: {} }), 'reviewer', 'review', { ...LEAD, type: 'codex' });
  assert.strictEqual(shape.type, 'claude');
  assert.deepStrictEqual(shape.extraArgs, ['--dangerously-skip-permissions']);
});

test('clodent: a clodent-template hand naming an account gets that account dir as CLODENT_HOME', () => {
  const m = managerWith([{ name: 'hk', type: 'clodent', cwd: '/repo' }], {
    accounts: { configDirFor: (l) => (l === 'work' ? '/home/u/.clodex/accounts/work' : null), list: () => [{ label: 'work' }] },
  });
  const shape = m.resolveSeatShape(teamWith({ hand: { worktree: true, template: 'hk', account: 'work' } }), 'hand', 'ticket', LEAD);
  assert.strictEqual(shape.type, 'clodent', 'ENTER: the clodent template resolved');
  assert.strictEqual(shape.accountMissing, null);
  assert.deepStrictEqual(shape.env, { CLODENT_HOME: '/home/u/.clodex/accounts/work' });
});

test('clodent: a clodent reviewer gets --permission-mode plan last and the clodent cap note, not the OS-sandbox one', () => {
  const m = managerWith(
    [{ name: 'rk', type: 'clodent', cwd: '/repo', extraArgs: ['--model', 'claude-haiku-5-5'] }],
    { leadArgs: ['--dangerously-skip-permissions'] },
  );
  const shape = m.resolveSeatShape(teamWith({ reviewer: { template: 'rk' } }), 'reviewer', 'review', LEAD);
  assert.strictEqual(shape.type, 'clodent');
  assert.deepStrictEqual(shape.extraArgs, ['--model', 'claude-haiku-5-5', '--permission-mode', 'plan']);
  assert.strictEqual(shape.capNote, 'read-only (clodent plan mode: permission rules and a Bash path guard, not an OS sandbox)');
});

test('t2163: a clodent reviewer keeps plan mode AND the Read/Grep/Glob cap as a tool denylist; codex stays without one', () => {
  const m = managerWith([
    { name: 'rk', type: 'clodent', cwd: '/repo', tools: ['Read', 'Grep', 'Glob'] },
    { name: 'rc', type: 'codex', cwd: '/repo', tools: ['Read', 'Grep', 'Glob'] },
  ]);
  const shape = m.resolveSeatShape(teamWith({ reviewer: { template: 'rk' } }), 'reviewer', 'review', LEAD);
  assert.strictEqual(shape.type, 'clodent', 'ENTER: the clodent template resolved');
  assert.deepStrictEqual(shape.extraArgs, ['--permission-mode', 'plan']);
  assert.deepStrictEqual(shape.disabledTools, CLAUDE_TOOLS.filter((t) => !['Read', 'Grep', 'Glob'].includes(t)));
  assert.ok(shape.disabledTools.includes('Bash') && shape.disabledTools.includes('Edit') && shape.disabledTools.includes('Write'),
    'the write tools and the shell are off the roster');
  assert.deepStrictEqual(shape.effectiveTools, ['Read', 'Grep', 'Glob']);
  assert.deepStrictEqual(shape.requestedTools, ['Read', 'Grep', 'Glob']);
  assert.strictEqual(shape.toolsIgnored, false, 'template tools are honoured, not ignored');
  assert.strictEqual(shape.shellDeny, null);
  const codex = m.resolveSeatShape(teamWith({ reviewer: { template: 'rc' } }), 'reviewer', 'review', LEAD);
  assert.strictEqual(codex.type, 'codex', 'ENTER: the codex template resolved');
  assert.deepStrictEqual(codex.disabledTools, []);
  assert.deepStrictEqual(codex.effectiveTools, []);
  assert.strictEqual(codex.toolsIgnored, true);
});

test('t2163: a clodent reviewer asking for Bash gets it under the cap, beyond-cap tools are reported', () => {
  const m = managerWith([{ name: 'rk', type: 'clodent', cwd: '/repo', tools: ['Read', 'Bash', 'Edit'] }]);
  const shape = m.resolveSeatShape(teamWith({ reviewer: { template: 'rk' } }), 'reviewer', 'review', LEAD);
  assert.deepStrictEqual(shape.effectiveTools, ['Read', 'Grep', 'Glob', 'Bash']);
  assert.ok(!shape.disabledTools.includes('Bash'), 'Bash stays on the roster');
  assert.ok(shape.disabledTools.includes('Edit'), 'Edit is still denied');
  assert.deepStrictEqual(shape.beyondCap, ['Edit']);
});

test('t2163: a reviewer template env keeps a CLODENT_HOME the lead runs with and still drops CLAUDE_CONFIG_DIR', () => {
  const m = managerWith([{ name: 'rk', type: 'clodent', cwd: '/repo', env: { CLODENT_HOME: '/home/u/.clodent-side', CLAUDE_CONFIG_DIR: '/home/u/.claude-side' } }],
    { leadEnv: { CLODENT_HOME: '/home/u/.clodent-side' } });
  const shape = m.resolveSeatShape(teamWith({ reviewer: { template: 'rk' } }), 'reviewer', 'review', LEAD);
  assert.deepStrictEqual(shape.env, { CLODENT_HOME: '/home/u/.clodent-side' });
  assert.deepStrictEqual(shape.envDropped, ['CLAUDE_CONFIG_DIR']);
});

const HOME_ACCOUNTS = {
  labelFor: (dir) => ({ '/acct/work': 'work' }[dir] || path.basename(dir)),
  configDirFor: (label) => ({ work: '/acct/work' }[label] || null),
};

for (const [purpose, roleKey, base] of [['review', 'reviewer', {}], ['ticket', 'hand', { FORCE_PROMPT_CACHING_5M: '1' }]]) {
  for (const [label, dir, kept] of [
    ['a registered account dir', '/acct/work', true],
    ['the lead\'s own value', '/home/u/.clodent-lead', true],
    ['an arbitrary dir', '/tmp/evil', false],
  ]) {
    test(`(e) ${purpose} seat: template env CLODENT_HOME at ${label}`, () => {
      const m = managerWith([{ name: 'rk', type: 'clodent', cwd: '/repo', env: { ...base, CLODENT_HOME: dir } }],
        { leadEnv: { CLODENT_HOME: '/home/u/.clodent-lead' }, accounts: HOME_ACCOUNTS });
      const shape = m.resolveSeatShape(teamWith({ [roleKey]: { template: 'rk' } }), roleKey, purpose, LEAD);
      assert.deepStrictEqual([shape.env, shape.envClamped],
        kept ? [{ ...base, CLODENT_HOME: dir }, []] : [purpose === 'review' ? {} : base, ['CLODENT_HOME']]);
    });
  }
}

test('t1076: a Codex-template hand naming an account is refused with reason platform', () => {
  const m = managerWith([{ name: 'hc', type: 'codex', cwd: '/repo' }]);
  const shape = m.resolveSeatShape(teamWith({ hand: { worktree: true, template: 'hc', account: 'work' } }), 'hand', 'ticket', LEAD);
  assert.deepStrictEqual(shape.accountMissing, { label: 'work', reason: 'platform' });
  assert.deepStrictEqual(Object.keys(shape.env || {}), [], 'no CLAUDE_CONFIG_DIR and no CODEX_HOME reaches the seat env');
  const { accountMissingError } = require('../accounts');
  assert.strictEqual(accountMissingError('hand', shape.accountMissing),
    'role hand: account "work" is a Claude config dir; Codex roles take no account yet');
});

test('a template extraArgs with no posture flag keeps the inherited permission posture on the ticket path', () => {
  const m = managerWith(
    [{ name: 'ht', type: 'claude', cwd: '/repo', extraArgs: ['--foo'] }],
    { leadArgs: ['--dangerously-skip-permissions'] },
  );
  const team = teamWith({ hand: { worktree: true, template: 'ht' } });
  assert.deepStrictEqual(m.resolveSeatShape(team, 'hand', 'ticket', LEAD).extraArgs, ['--foo', '--dangerously-skip-permissions']);
});

test('a template extraArgs carrying a posture flag REPLACES the inherited permission posture on the ticket path', () => {
  const m = managerWith(
    [{ name: 'ht', type: 'claude', cwd: '/repo', extraArgs: ['--foo', '--permission-mode', 'acceptEdits'] }],
    { leadArgs: ['--dangerously-skip-permissions'] },
  );
  const team = teamWith({ hand: { worktree: true, template: 'ht' } });
  assert.deepStrictEqual(m.resolveSeatShape(team, 'hand', 'ticket', LEAD).extraArgs, ['--foo', '--permission-mode', 'acceptEdits']);
});

test('the lead permission posture is inherited when no template overrides it', () => {
  const m = managerWith([], { leadArgs: ['--dangerously-skip-permissions'] });
  const team = teamWith({ hand: { worktree: true }, reviewer: {} });
  assert.deepStrictEqual(
    m.resolveSeatShape(team, 'hand', 'ticket', LEAD).extraArgs, ['--dangerously-skip-permissions'],
  );
});

test('a reviewer template CANNOT contribute extraArgs', () => {
  // The template must actually carry extraArgs or this asserts nothing: with no
  // template _templateShape returns null, and a review arm written
  // `(shape && shape.extraArgs) || postureArgs` passes for the wrong reason.
  //
  // extraArgs is raw CLI argv on a seat whose entire premise is a hard tool cap,
  // and REVIEWER_TOOL_CAP does not screen it — --allowedTools, --mcp-config and
  // --dangerously-skip-permissions all ride here from an agent-writable template.
  const m = managerWith(
    [{ name: 'rv', type: 'claude', cwd: '/repo', extraArgs: ['--foo', '--allowedTools', 'Bash'] }],
    { leadArgs: ['--dangerously-skip-permissions'] },
  );
  const team = teamWith({ reviewer: { template: 'rv' } });
  assert.deepStrictEqual(
    m.resolveSeatShape(team, 'reviewer', 'review', LEAD).extraArgs,
    ['--dangerously-skip-permissions'],
    'the reviewer inherits the lead posture only; the template argv must lose',
  );
});

test('t1222: a reviewer template\'s effort rides the recipe as its own field; the argv is what it was without it', () => {
  const tpl = { name: 'rv', type: 'claude', cwd: '/repo', extraArgs: ['--foo', '--model', 'opus', '--allowedTools', 'Bash'] };
  const plain = managerWith([tpl], { leadArgs: ['--dangerously-skip-permissions'] });
  const withEffort = managerWith([{ ...tpl, effort: 'xhigh' }], { leadArgs: ['--dangerously-skip-permissions'] });
  const team = teamWith({ reviewer: { template: 'rv' } });
  const a = plain.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  const b = withEffort.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.strictEqual(b.effort, 'xhigh');
  assert.strictEqual(a.effort, null);
  assert.deepStrictEqual(b.extraArgs, a.extraArgs);
  assert.deepStrictEqual(b.extraArgs, ['--dangerously-skip-permissions', '--model', 'opus']);
  const hand = withEffort.resolveSeatShape(teamWith({ hand: { template: 'rv' } }), 'hand', 'ticket', LEAD);
  assert.strictEqual(hand.effort, 'xhigh', 'the ticket arm carries it too');
});

// --- t386: --model is the ONE allowlisted template arg on the review path ---
//
// The cap above stays: the review arm still refuses raw template argv. `--model`
// is carved out of it because it is the one flag in that array that grants no
// authority — it names a model, and cannot widen tools (REVIEWER_TOOL_CAP owns
// those), permissions (postureArgs owns those) or env (REVIEWER_ENV_ALLOWLIST
// owns that). Every test below pairs the carve-out with a denied flag IN THE
// SAME template, because an allowlist that is only ever handed allowed input is
// indistinguishable from blanket honoring.

test('t386: the review path honors --model from the template, MERGED with posture', () => {
  // The defect: this returned ['--dangerously-skip-permissions'] and the
  // template's --model never reached argv, so no reviewer ever spawned as the
  // model it was configured for.
  const m = managerWith(
    [{ name: 'rv', type: 'claude', cwd: '/repo', extraArgs: ['--model', 'claude-fable-5[1m]'] }],
    { leadArgs: ['--dangerously-skip-permissions'] },
  );
  const team = teamWith({ reviewer: { template: 'rv' } });
  assert.deepStrictEqual(
    m.resolveSeatShape(team, 'reviewer', 'review', LEAD).extraArgs,
    ['--dangerously-skip-permissions', '--model', 'claude-fable-5[1m]'],
    'MERGED, not replaced: the posture the lead holds must survive the carve-out',
  );
});

test('t386: --model rides while its siblings in the SAME template are dropped', () => {
  // The allowlist boundary, crossed inside one call: one template, one
  // extraArgs array, one flag honored and three refused. A per-template
  // (rather than per-flag) filter passes every OTHER test in this block and
  // dies here.
  const m = managerWith(
    [{
      name: 'rv',
      type: 'claude',
      cwd: '/repo',
      extraArgs: ['--allowedTools', 'Bash', '--model', 'sonnet', '--mcp-config', '/x.json'],
    }],
    { leadArgs: [] },
  );
  const team = teamWith({ reviewer: { template: 'rv' } });
  assert.deepStrictEqual(
    m.resolveSeatShape(team, 'reviewer', 'review', LEAD).extraArgs,
    ['--model', 'sonnet'],
    'only --model and its value survive; --allowedTools/--mcp-config and their values do not',
  );
});

test('t386: a template CANNOT smuggle posture in alongside --model', () => {
  // The escalation this carve-out must not open: the lead has NO posture, so
  // anything resembling --dangerously-skip-permissions in the result came from
  // the agent-writable template. This is the register's exposure (template args
  // REPLACING postureArgs on the ticket path) reaching the review path, which
  // is the one path currently closed to it.
  const m = managerWith(
    [{
      name: 'rv',
      type: 'claude',
      cwd: '/repo',
      extraArgs: ['--model', 'sonnet', '--dangerously-skip-permissions'],
    }],
    { leadArgs: [] },
  );
  const team = teamWith({ reviewer: { template: 'rv' } });
  const args = m.resolveSeatShape(team, 'reviewer', 'review', LEAD).extraArgs;
  assert.deepStrictEqual(args, ['--model', 'sonnet']);
  assert.ok(
    !args.includes('--dangerously-skip-permissions'),
    'a template must never hand a reviewer posture its opener does not hold',
  );
});

test('t386: the -m and --model=X spellings are honored and normalized', () => {
  // Three spellings reach the same CLI flag. Honoring only the spaced form
  // would make the carve-out silently inert for a template written either
  // other way — the same class of silent no-op this ticket fixes.
  for (const [spelling, extraArgs] of [
    ['-m X', ['-m', 'fable', '--allowedTools', 'Bash']],
    ['--model=X', ['--model=fable', '--allowedTools', 'Bash']],
  ]) {
    const m = managerWith([{ name: 'rv', type: 'claude', cwd: '/repo', extraArgs }], { leadArgs: [] });
    const team = teamWith({ reviewer: { template: 'rv' } });
    assert.deepStrictEqual(
      m.resolveSeatShape(team, 'reviewer', 'review', LEAD).extraArgs,
      ['--model', 'fable'],
      `${spelling}: normalized to the spaced form, siblings still dropped`,
    );
  }
});

test('t386: only the FIRST --model survives, and a valueless trailing --model is dropped', () => {
  const m = managerWith(
    [{ name: 'rv', type: 'claude', cwd: '/repo', extraArgs: ['--model', 'a', '--model', 'b'] }],
    { leadArgs: [] },
  );
  const team = teamWith({ reviewer: { template: 'rv' } });
  assert.deepStrictEqual(
    m.resolveSeatShape(team, 'reviewer', 'review', LEAD).extraArgs, ['--model', 'a'],
    'a second --model must not ride: a last-wins CLI would let it override the first',
  );

  // A dangling --model has no value to carry, and emitting the bare flag would
  // make the CLI consume whatever token followed it in argv.
  const m2 = managerWith(
    [{ name: 'rv', type: 'claude', cwd: '/repo', extraArgs: ['--allowedTools', 'Bash', '--model'] }],
    { leadArgs: ['--dangerously-skip-permissions'] },
  );
  assert.deepStrictEqual(
    m2.resolveSeatShape(team, 'reviewer', 'review', LEAD).extraArgs,
    ['--dangerously-skip-permissions'],
    'nothing to honor; posture alone, and no bare --model left to swallow a neighbour',
  );
});

test('t386: a flag-shaped model VALUE is refused, not forwarded', () => {
  // Cold-review finding. The carve-out rebuilds the pair, so no SIBLING token
  // rides — but the value slot itself was unscreened, and a template can put a
  // flag there. Forwarding it would leave whether it parses as a flag or as a
  // bogus model name up to the CLI's argv parser, which is an authority
  // decision this allowlist must not delegate downstream.
  // leadArgs is NON-empty on purpose: with an empty lead posture the expected
  // value is [], which is also what a mutant reverting the whole review arm
  // returns — the assertion would read state the fixture already guaranteed.
  // Expecting the posture instead shows the refusal falls back to POSTURE, not
  // to nothing, which only the real code path produces.
  for (const extraArgs of [
    ['--model', '--dangerously-skip-permissions'],
    ['--model=--dangerously-skip-permissions'],
    ['-m', '--allowedTools'],
  ]) {
    const m = managerWith(
      [{ name: 'rv', type: 'claude', cwd: '/repo', extraArgs }],
      { leadArgs: ['--dangerously-skip-permissions'] },
    );
    const team = teamWith({ reviewer: { template: 'rv' } });
    const args = m.resolveSeatShape(team, 'reviewer', 'review', LEAD).extraArgs;
    assert.deepStrictEqual(
      args, ['--dangerously-skip-permissions'],
      `${JSON.stringify(extraArgs)}: refused, falling back to the lead posture`,
    );
    // The posture token IS legitimately present above (the lead holds it), so
    // "no --dangerously-skip-permissions" is not the property to assert here.
    // What must not happen is a MODEL flag carrying it in: no --model at all.
    assert.ok(!args.includes('--model'), 'no --model reaches argv from a flag-shaped value');
    assert.strictEqual(args.length, 1, 'exactly the posture — nothing rode in beside it');
  }
});

test('t386: a REFUSED --model is reported on the shape, an honored one is not', () => {
  // The refusal must be legible to the caller, or the fix reproduces its own bug
  // one layer in: the operator configured a model, silently did not get it. The
  // NEGATIVE half is what makes this more than a mirror of the parser — a
  // modelRefused wired to "did we honor one" rather than "was one refused" would
  // report on every template that names no model at all.
  const shapeFor = (extraArgs) => {
    const m = managerWith([{ name: 'rv', type: 'claude', cwd: '/repo', extraArgs }], { leadArgs: [] });
    return m.resolveSeatShape(teamWith({ reviewer: { template: 'rv' } }), 'reviewer', 'review', LEAD);
  };
  assert.strictEqual(shapeFor(['--model', '--allowedTools']).modelRefused, '--model --allowedTools',
    'the refused spec is reported verbatim, so the reply can name what to fix');
  assert.strictEqual(shapeFor(['--model=']).modelRefused, '--model=',
    'a fused form with an empty value is a refusal, not an absence');
  assert.strictEqual(shapeFor(['-m']).modelRefused, '-m', 'a dangling flag is a refusal too');

  // Absent, honored, and non-template cases must all stay quiet.
  assert.strictEqual(shapeFor(['--model', 'fable']).modelRefused, null, 'an honored model reports nothing');
  assert.strictEqual(shapeFor(['--allowedTools', 'Bash']).modelRefused, null,
    'a template naming NO model has refused nothing — silence, not a warning');
  assert.strictEqual(shapeFor(undefined).modelRefused, null, 'no extraArgs at all is not a refusal');
});

test('t386: a reviewer template with no extraArgs is unchanged by the carve-out', () => {
  // The shipped template carries no extraArgs at all, so this is the shape that
  // actually spawns today. It must still be exactly the posture.
  const m = managerWith(
    [{ name: 'rv', type: 'claude', cwd: '/repo' }],
    { leadArgs: ['--dangerously-skip-permissions'] },
  );
  const team = teamWith({ reviewer: { template: 'rv' } });
  assert.deepStrictEqual(
    m.resolveSeatShape(team, 'reviewer', 'review', LEAD).extraArgs,
    ['--dangerously-skip-permissions'],
  );
});

test('t386: the TICKET path is untouched — it still takes template argv verbatim', () => {
  // The carve-out is review-only. If it were applied to both arms, a hand
  // template's --dangerously-skip-permissions would stop reaching its seat and
  // every worktree hand would start prompting. That is a behaviour change this
  // ticket does not authorize, so it is pinned from the other side.
  const m = managerWith(
    [{ name: 'ht', type: 'claude', cwd: '/repo', extraArgs: ['--model', 'opus', '--dangerously-skip-permissions'] }],
    { leadArgs: ['--dangerously-skip-permissions'] },
  );
  const team = teamWith({ hand: { worktree: true, template: 'ht' } });
  assert.deepStrictEqual(
    m.resolveSeatShape(team, 'hand', 'ticket', LEAD).extraArgs,
    ['--model', 'opus', '--dangerously-skip-permissions'],
    'ticket arm: verbatim, including args the review arm refuses',
  );
});

// ─── ROLE CWD (t422) ────────────────────────────────────────────────────────
//
// A role may name a subdirectory of the team root as its seats' working
// directory. The resolver owns it for BOTH purposes, which is what keeps the
// two spawn paths from growing a second, divergent copy — the defect this whole
// file exists to pin.
//
// These tests use a REAL temp directory because the resolution stats the disk:
// the field must name a directory that exists, and a stub fs would make the
// D6 fallback untestable at exactly the point it matters.

// A team root on disk, with `api/` inside it. Returned as a team object shaped
// like a loaded manifest.
function teamOnDisk(roles) {
  const root = fs.realpathSync(mkTmpRoot('rolecwd-'));
  fs.mkdirSync(path.join(root, 'api'));
  return { name: 'crew', lead: 'lead', root, roles };
}

// The shape's cwd is resolved against the MAIN checkout on every arm, including a
// worktree dispatch whose seat ends up in its tree: the resolver stats the
// directory and asks resolveTeam who owns it, and the tree does not exist yet when
// this runs. `_spawnTicketSeat` re-roots the answer onto the tree afterwards
// (`seatCwdInTree`), which is where session-manager.test.js pins the joined path.
test('role cwd: the ticket arm resolves the role subdirectory of the main checkout — whole shape', () => {
  const team = teamOnDisk({ hand: { dispatch: 'worktree', prompt: 'hand-brief', cwd: 'api' } });
  const m = managerWith([]);
  const shape = m.resolveSeatShape(team, 'hand', 'ticket', LEAD);
  // ENTER: the field under test actually moved the cwd. Every assertion below is
  // about a whole object that would still deepEqual if `cwd` had been dropped and
  // the expectation written to match — this states the interesting difference
  // from team.root FIRST, so a resolver that ignored the field fails here.
  assert.strictEqual(shape.cwd, path.join(team.root, 'api'),
    'ENTER: the role cwd resolved to <root>/api — equal to team.root would mean the field was ignored');
  assert.notStrictEqual(shape.cwd, team.root);
  assert.deepStrictEqual(shape, {
    type: 'claude',
    cwd: path.join(team.root, 'api'),
    cwdFallback: null,
    tpl: null,
    extraArgs: [],
    agents: [],
    denyBuiltins: [],
    disabledTools: [],
    disabledSkills: [],
    injectSkills: [],
    effectiveTools: null,
    requestedTools: null,
    toolsMalformed: false,
    shellDeny: null,
    modelRefused: null,
    effort: null,
    systemPromptFile: 'hand-brief',
    appendPromptFiles: [],
    execCommands: [],
    mcpServers: [],
    intents: null,
    plugins: null,
    protectCredentials: null,
    io: 'pty',
    env: null,
    account: null,
    accountMissing: null,
    idleClear: null,
    envDropped: [],
    envBadType: [],
    envClamped: [],
    grantDropped: [],
    beyondCap: [],
    capNote: null,
    toolsIgnored: false,
    promptEscaped: null,
    workspaceId: 'ws-7',
    ephemeral: true,
  });
});

test('role cwd: a role WITHOUT one still resolves to the team root — whole shape', () => {
  // The control for the pin above. Same team, same everything, one field absent:
  // the difference between the two objects is the whole feature.
  const team = teamOnDisk({ hand: { dispatch: 'worktree', prompt: 'hand-brief' } });
  const m = managerWith([]);
  const shape = m.resolveSeatShape(team, 'hand', 'ticket', LEAD);
  assert.deepStrictEqual(shape, {
    type: 'claude',
    cwd: team.root,
    cwdFallback: null,
    tpl: null,
    extraArgs: [],
    agents: [],
    denyBuiltins: [],
    disabledTools: [],
    disabledSkills: [],
    injectSkills: [],
    effectiveTools: null,
    requestedTools: null,
    toolsMalformed: false,
    shellDeny: null,
    modelRefused: null,
    effort: null,
    systemPromptFile: 'hand-brief',
    appendPromptFiles: [],
    execCommands: [],
    mcpServers: [],
    intents: null,
    plugins: null,
    protectCredentials: null,
    io: 'pty',
    env: null,
    account: null,
    accountMissing: null,
    idleClear: null,
    envDropped: [],
    envBadType: [],
    envClamped: [],
    grantDropped: [],
    beyondCap: [],
    capNote: null,
    toolsIgnored: false,
    promptEscaped: null,
    workspaceId: 'ws-7',
    ephemeral: true,
  });
});

test('role cwd: the REVIEW arm honors it too (D4) — whole shape', () => {
  // Shared resolver, so this costs nothing and special-casing the reviewer out
  // would be a second rule to remember. The reviewer's CAP is unaffected: the
  // tool ceiling and the forced claude type are code, not a directory.
  const team = teamOnDisk({ reviewer: { cwd: 'api' } });
  const m = managerWith([]);
  const shape = m.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.strictEqual(shape.cwd, path.join(team.root, 'api'),
    'ENTER: the reviewer resolved into <root>/api — team.root would mean the review arm ignored the field');
  assert.deepStrictEqual(shape, {
    type: 'claude',
    cwd: path.join(team.root, 'api'),
    cwdFallback: null,
    tpl: null,
    extraArgs: [],
    agents: [],
    denyBuiltins: [],
    disabledTools: CLAUDE_TOOLS.filter((t) => !REVIEWER_CAP.includes(t)),
    disabledSkills: ['*'],
    injectSkills: [],
    effectiveTools: REVIEWER_CAP,
    requestedTools: null,
    toolsMalformed: false,
    shellDeny: null,
    modelRefused: null,
    effort: null,
    systemPromptFile: 'clodex-team-reviewer',
    appendPromptFiles: [],
    execCommands: [],
    mcpServers: [],
    intents: [],
    plugins: null,
    protectCredentials: null,
    io: 'pty',
    env: {
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
      FORCE_PROMPT_CACHING_5M: '1',
      CLODEX_DISABLE_IPC_PROMPT: '1',
      CLODEX_SPAWNER_HINT: 'off',
      CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS: '60000',
    },
    account: null,
    accountMissing: null,
    idleClear: null,
    envDropped: [],
    envBadType: [],
    envClamped: [],
    grantDropped: [],
    beyondCap: [],
    capNote: null,
    toolsIgnored: false,
    promptEscaped: null,
    workspaceId: 'ws-7',
    ephemeral: true,
  });
});

test('role cwd: a directory that has GONE falls back to the team root AND says so (D6)', () => {
  // Reachable without any hand-edit: a write-time-valid cwd, in a worktree cut
  // from a base that predates the directory. The seat must still spawn.
  const team = teamOnDisk({ hand: { cwd: 'gone' } });
  const m = managerWith([]);
  const shape = m.resolveSeatShape(team, 'hand', 'ticket', LEAD);
  // ENTER: `cwd === team.root` is ALSO true of a role that never named one, so
  // the fallback CLAUSE is the only thing that distinguishes this state from the
  // control test above. Asserting the cwd alone would pass over a resolver that
  // silently dropped the field entirely.
  assert.ok(shape.cwdFallback, 'ENTER: a fallback was reported — without it this asserts the same thing as "no cwd set"');
  assert.match(shape.cwdFallback, /does not exist/);
  assert.match(shape.cwdFallback, /gone/);
  assert.strictEqual(shape.cwd, team.root);
});

test('role cwd: an ABSOLUTE cwd on disk cannot point a seat out of the project', () => {
  // team.json is hand-editable, so a file predating the write-time refusal must
  // not be able to boot a PTY at /etc. Re-checked at spawn for that reason.
  const team = teamOnDisk({ hand: { cwd: '/etc' } });
  const m = managerWith([]);
  const shape = m.resolveSeatShape(team, 'hand', 'ticket', LEAD);
  assert.ok(shape.cwdFallback, 'ENTER: the absolute path was refused and reported');
  assert.match(shape.cwdFallback, /absolute/);
  assert.strictEqual(shape.cwd, team.root, 'the shape falls back to the team root, never to the absolute path');
});

test('role cwd: a `..` escape on disk cannot point a seat out of the project', () => {
  const team = teamOnDisk({ hand: { cwd: 'api/../../elsewhere' } });
  const m = managerWith([]);
  const shape = m.resolveSeatShape(team, 'hand', 'ticket', LEAD);
  // The interesting half: this string does NOT start with '..', so a prefix
  // check on the raw input reads it as confined. Only resolving catches it.
  assert.ok(shape.cwdFallback, 'ENTER: the escape was caught — a raw-prefix check would have passed this one');
  assert.match(shape.cwdFallback, /outside the team root/);
  assert.strictEqual(shape.cwd, team.root);
});

test('role cwd: a SYMLINK out of the root cannot point a seat at another project', () => {
  // statSync follows the link, so the directory check passes, and a lexical
  // confinement compares strings, so `link` reads as confined — while the PTY
  // would boot in another project. Only realpath sees it.
  const team = teamOnDisk({ hand: { cwd: 'link' } });
  const outside = fs.realpathSync(mkTmpRoot('rolecwd-out-'));
  fs.symlinkSync(outside, path.join(team.root, 'link'));
  const m = managerWith([]);
  const shape = m.resolveSeatShape(team, 'hand', 'ticket', LEAD);
  assert.ok(shape.cwdFallback, 'ENTER: the symlink escape was caught — a lexical check passes this one');
  assert.match(shape.cwdFallback, /outside the team root/);
  assert.strictEqual(shape.cwd, team.root);
});

test('role cwd: a symlink INSIDE the root is honored, and so is a symlinked root', () => {
  // The other side, and why BOTH sides are realpath'd: a /tmp root is itself
  // reached through a symlink on macOS, and a one-sided compare would fall back
  // on every legitimate cwd there — turning the feature off exactly where the
  // tests run.
  const real = fs.realpathSync(mkTmpRoot('rolecwd-real-'));
  fs.mkdirSync(path.join(real, 'api'));
  fs.symlinkSync(path.join(real, 'api'), path.join(real, 'api-link'));
  const linkRoot = path.join(mkTmpRoot('rolecwd-lnk-'), 'proj');
  fs.symlinkSync(real, linkRoot);
  assert.notStrictEqual(fs.realpathSync(linkRoot), linkRoot,
    'ENTER: the root really is reached through a symlink, or this asserts nothing');
  const team = { name: 'crew', lead: 'lead', root: linkRoot, roles: { hand: { cwd: 'api-link' } } };
  const m = managerWith([]);
  const shape = m.resolveSeatShape(team, 'hand', 'ticket', LEAD);
  assert.strictEqual(shape.cwdFallback, null, 'a link that stays inside the root is fine');
  assert.strictEqual(shape.cwd, path.join(linkRoot, 'api-link'),
    'and the seat gets the path as WRITTEN — the realpath is the check, not the value');
});

test('role cwd: "." is the team root spelled long, and emits no fallback', () => {
  // Honoring it would resolve to exactly the directory the no-cwd path uses
  // while adding an AREA line pointing at the tree root the WORK IN: line above
  // it already names.
  const team = teamOnDisk({ hand: { cwd: '.' } });
  const m = managerWith([]);
  const shape = m.resolveSeatShape(team, 'hand', 'ticket', LEAD);
  assert.strictEqual(shape.cwd, team.root);
  assert.strictEqual(shape.cwdFallback, null, 'not an error — just nothing to say');
});

test('role cwd: a NESTED team.json re-parents the seat, so the resolver refuses it (D5)', () => {
  // The silent one. resolveTeam is deepest-root-wins, so a team.json under api/
  // OWNS that directory: a seat booted there joins the CHILD team's board, its
  // roster and its lead, and every ticket verb it runs addresses the wrong team.
  // Nothing else in the system reports this.
  const team = teamOnDisk({ hand: { cwd: 'api' } });
  const child = { name: 'api-crew', lead: 'api-lead', root: path.join(team.root, 'api'), roles: {} };
  const m = managerWith([], { resolveTeam: (p) => (p === child.root ? child : team) });
  const shape = m.resolveSeatShape(team, 'hand', 'ticket', LEAD);
  assert.ok(shape.cwdFallback, 'ENTER: the re-parenting was detected — this is the failure mode the guard exists for');
  assert.match(shape.cwdFallback, /api-crew/);
  assert.strictEqual(shape.cwd, team.root,
    'the seat stays on ITS team\'s root rather than silently joining the nested team');
});

test('role cwd: a nested team resolving to the SAME root is not a re-parent', () => {
  // The guard compares ROOTS, not identity: resolveTeam legitimately answers
  // with this very team for a subdirectory of it, and reading that as a
  // re-parent would make the whole feature fall back always.
  const team = teamOnDisk({ hand: { cwd: 'api' } });
  const m = managerWith([], { resolveTeam: () => ({ ...team }) });
  const shape = m.resolveSeatShape(team, 'hand', 'ticket', LEAD);
  assert.strictEqual(shape.cwdFallback, null, 'the owning team IS this team — nothing to report');
  assert.strictEqual(shape.cwd, path.join(team.root, 'api'));
});

// --- t673: the shell reviewer ------------------------------------------------
//
// The shell is admitted by CODE, on a template's opt-in. Both halves matter and
// each is worthless alone: the opt-in without the code-owned deny list is an
// agent-writable template granting itself an unrestricted Bash, and the deny
// list without the opt-in governs a shell no seat has.

const REVIEWER_SHELL_DENY = [
  'Bash(rm:*)', 'Bash(rmdir:*)', 'Bash(mv:*)', 'Bash(cp:*)', 'Bash(touch:*)',
  'Bash(mkdir:*)', 'Bash(chmod:*)', 'Bash(chown:*)', 'Bash(ln:*)', 'Bash(tee:*)',
  'Bash(dd:*)', 'Bash(truncate:*)',
  'Bash(sed -i:*)', 'Bash(sed --in-place:*)', 'Bash(perl -i:*)',
  'Bash(git add:*)', 'Bash(git commit:*)', 'Bash(git checkout:*)',
  'Bash(git switch:*)', 'Bash(git reset:*)', 'Bash(git restore:*)',
  'Bash(git stash:*)', 'Bash(git push:*)', 'Bash(git pull:*)', 'Bash(git fetch:*)',
  'Bash(git merge:*)', 'Bash(git rebase:*)', 'Bash(git clean:*)',
  'Bash(git worktree:*)', 'Bash(git branch -d:*)', 'Bash(git branch -D:*)',
  'Bash(git tag:*)',
  'Bash(npm:*)', 'Bash(npx:*)', 'Bash(yarn:*)', 'Bash(pnpm:*)', 'Bash(bun:*)',
  'Bash(node -e:*)', 'Bash(node --eval:*)',
  'Bash(curl:*)', 'Bash(wget:*)', 'Bash(ssh:*)', 'Bash(scp:*)',
  'Bash(kill:*)', 'Bash(pkill:*)', 'Bash(killall:*)',
];

test('t673: a reviewer template listing Bash resolves to cap+Bash with the code-owned deny list', () => {
  const m = managerWith(
    [{ name: 'rv-shell', type: 'claude', cwd: '/repo', tools: ['Read', 'Grep', 'Glob', 'Bash'] }],
    { leadArgs: ['--dangerously-skip-permissions'] },
  );
  const team = teamWith({ reviewer: { template: 'rv-shell' } });
  const shape = m.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.deepStrictEqual(shape.effectiveTools, ['Read', 'Grep', 'Glob', 'Bash']);
  assert.ok(!shape.disabledTools.includes('Bash'), 'Bash must not be denied back out through the tool denylist');
  // The LITERAL list, not REVIEWER_SHELL_DENY re-exported from the source: a
  // test that imported the constant it checks would pass for any edit to it,
  // including one that deleted `Bash(rm:*)`.
  assert.deepStrictEqual(shape.shellDeny, REVIEWER_SHELL_DENY);
  // Matching is prefix-on-argv, so a rule with no `Bash(` wrapper or no prefix
  // body matches nothing and is a hole that reads like a wall.
  for (const rule of shape.shellDeny) {
    assert.match(rule, /^Bash\([a-z]/, `${rule} is not a Bash argv-prefix rule`);
  }
  // The two spellings of the same mutation. `sed -i` alone leaves
  // `sed --in-place` running, which prefix matching cannot fold together.
  assert.ok(shape.shellDeny.includes('Bash(sed -i:*)') && shape.shellDeny.includes('Bash(sed --in-place:*)'),
    'both spellings must be listed — prefix matching does not know they are the same flag');
});

test('t673: a shell reviewer carries the LEAD\'S posture, like every other seat', () => {
  // Measured on CLI 2.1.261: permissions.deny is honored even under
  // --dangerously-skip-permissions, so the deny block does not need a posture
  // of its own and the shell arm stays uniform with the ticket arm.
  const m = managerWith(
    [{ name: 'rv-shell', type: 'claude', cwd: '/repo', tools: ['Read', 'Grep', 'Glob', 'Bash'] }],
    { leadArgs: ['--dangerously-skip-permissions'] },
  );
  const team = teamWith({ reviewer: { template: 'rv-shell' } });
  const shape = m.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.deepStrictEqual(shape.extraArgs, ['--dangerously-skip-permissions']);
  // A lead WITHOUT the bypass hands the shell seat nothing, rather than a mode
  // of the shell arm's own choosing.
  const plain = managerWith(
    [{ name: 'rv-shell', type: 'claude', cwd: '/repo', tools: ['Read', 'Grep', 'Glob', 'Bash'] }],
    { leadArgs: [] },
  );
  assert.deepStrictEqual(plain.resolveSeatShape(team, 'reviewer', 'review', LEAD).extraArgs, []);
});

test('t673: a shell reviewer still honors the --model carve-out, after the posture', () => {
  const m = managerWith(
    [{
      name: 'rv-shell', type: 'claude', cwd: '/repo', tools: ['Read', 'Grep', 'Glob', 'Bash'],
      extraArgs: ['--model', 'sonnet', '--allowedTools', 'Bash'],
    }],
    { leadArgs: ['--dangerously-skip-permissions'] },
  );
  const team = teamWith({ reviewer: { template: 'rv-shell' } });
  assert.deepStrictEqual(
    m.resolveSeatShape(team, 'reviewer', 'review', LEAD).extraArgs,
    ['--dangerously-skip-permissions', '--model', 'sonnet'],
    'the template\'s own --allowedTools must still lose; only --model rides',
  );
});

test('t673: Bash is admitted, so it is NOT reported beyond the cap — Edit still is', () => {
  // One template, both tools: an implementation that skipped Bash by skipping
  // the whole beyondCap computation would pass a Bash-only fixture and hand the
  // seat Edit here.
  const m = managerWith([{
    name: 'rv-shell', type: 'claude', cwd: '/repo', tools: ['Read', 'Grep', 'Glob', 'Bash', 'Edit'],
  }]);
  const team = teamWith({ reviewer: { template: 'rv-shell' } });
  const shape = m.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.deepStrictEqual(shape.beyondCap, ['Edit'], 'Edit is the overreach; Bash was granted on purpose');
  assert.deepStrictEqual(shape.effectiveTools, ['Read', 'Grep', 'Glob', 'Bash']);
  assert.ok(shape.disabledTools.includes('Edit'), 'and Edit is denied, not merely reported');
});

test('t673: a reviewer that did NOT ask for Bash carries no shell deny rules', () => {
  // The default reviewer is the fallback this experiment must not disturb.
  const m = managerWith([], { leadArgs: ['--dangerously-skip-permissions'] });
  const team = teamWith({ reviewer: {} });
  const shape = m.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.strictEqual(shape.shellDeny, null, 'null is what create() reads as "add no rules to the deny block"');
  assert.deepStrictEqual(shape.extraArgs, ['--dangerously-skip-permissions'],
    'the untouched default still inherits the lead posture');
  assert.ok(shape.disabledTools.includes('Bash'), 'and Bash stays denied for it');
});

test('t673: a per-ticket template override selects the reviewer template', () => {
  const m = managerWith([
    { name: 'rv-default', type: 'claude', cwd: '/repo', tools: ['Read'] },
    { name: 'rv-shell', type: 'claude', cwd: '/repo', tools: ['Read', 'Grep', 'Glob', 'Bash'] },
  ]);
  const team = teamWith({ reviewer: { template: 'rv-default' } });
  const withoutOverride = m.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.strictEqual(withoutOverride.tpl.name, 'rv-default', 'ENTER: the role default is what an unoverridden ticket gets');
  assert.strictEqual(withoutOverride.shellDeny, null, 'ENTER: and it is not a shell shape, so the override below changes something');
  const shape = m.resolveSeatShape(team, 'reviewer', 'review', LEAD, 'rv-shell');
  assert.strictEqual(shape.tpl.name, 'rv-shell', 'the ticket\'s choice outranks the role\'s');
  assert.deepStrictEqual(shape.shellDeny, REVIEWER_SHELL_DENY);
});

test('t673: the override does NOT apply on the ticket arm', () => {
  // A hand's template is the role's. Honoring a reviewer selection here would
  // let one ticket field silently re-shape the implementer seat too.
  const m = managerWith([
    { name: 'ht', type: 'claude', cwd: '/repo', systemPromptFile: 'hand-brief' },
    { name: 'rv-shell', type: 'claude', cwd: '/repo', tools: ['Read', 'Grep', 'Glob', 'Bash'] },
  ]);
  const team = teamWith({ hand: { worktree: true, template: 'ht' } });
  const shape = m.resolveSeatShape(team, 'hand', 'ticket', LEAD, 'rv-shell');
  assert.strictEqual(shape.tpl.name, 'ht', 'the hand keeps its own template');
  assert.strictEqual(shape.shellDeny, null);
});

test('t673: EVERY shape that admits a shell carries the full deny list', () => {
  // The property as a UNIVERSAL over the resolver's output, not as one fixture:
  // the tool admission and the deny list are set in two separate expressions,
  // and an edit that made one conditional on something else would leave the
  // other green — a seat with Bash and no rules is exactly the unrestricted
  // shell the code-owned list exists to prevent. Every reviewer template shape
  // that admits a shell is enumerated here, including the ones that reach it
  // through a per-ticket override.
  const shellTemplates = [
    { name: 'a', type: 'claude', cwd: '/repo', tools: ['Bash'] },
    { name: 'b', type: 'claude', cwd: '/repo', tools: ['Read', 'Bash'] },
    { name: 'c', type: 'claude', cwd: '/repo', tools: ['Read', 'Grep', 'Glob', 'Bash'] },
    { name: 'd', type: 'claude', cwd: '/repo', tools: CLAUDE_TOOLS.slice() },
    { name: 'e', type: 'claude', cwd: '/repo', tools: ['Bash', 'Edit'], extraArgs: ['--model', 'sonnet'] },
  ];
  const m = managerWith(shellTemplates, { leadArgs: ['--dangerously-skip-permissions'] });
  let checked = 0;
  for (const tpl of shellTemplates) {
    for (const shape of [
      m.resolveSeatShape(teamWith({ reviewer: { template: tpl.name } }), 'reviewer', 'review', LEAD),
      m.resolveSeatShape(teamWith({ reviewer: {} }), 'reviewer', 'review', LEAD, tpl.name),
    ]) {
      assert.ok(shape.effectiveTools.includes('Bash'), `ENTER: template ${tpl.name} really did resolve to a SHELL shape — a shape without Bash would satisfy the assertion below for the wrong reason`);
      assert.deepStrictEqual(shape.shellDeny, REVIEWER_SHELL_DENY,
        `template ${tpl.name}: a shell with no deny rules is an unrestricted shell`);
      checked += 1;
    }
  }
  assert.strictEqual(checked, 10, 'ENTER: every template was reached by BOTH routes — a loop that fell through asserts nothing');
});

test('t680: a role template named <plugin>:<stem> resolves through listAllTemplates, not the library alone', () => {
  const pluginTpl = { name: 'rev:audit', id: 'rev:audit', plugin: 'rev', type: 'claude', extraArgs: ['--model', 'opus'] };
  const m = managerWith([], { listAllTemplates: () => [pluginTpl] });
  const shape = m._templateShape('rev:audit');
  assert.ok(shape, 'ENTER: the plugin template was found');
  assert.strictEqual(shape.tpl, pluginTpl);
  assert.deepStrictEqual(shape.extraArgs, ['--model', 'opus']);
  assert.strictEqual(managerWith([])._templateShape('rev:audit'), null,
    'without the seam only the library is consulted, and the library does not carry it');
});

test('_templateShape: extraArgs keeps only string elements, and is null when none survive', () => {
  const rows = [
    [['--model', 42, null, 'x'], ['--model', 'x']],
    [[42], null],
    [[], null],
  ];
  for (const [extraArgs, want] of rows) {
    const tpl = { name: 'rev:audit', id: 'rev:audit', plugin: 'rev', type: 'claude', extraArgs };
    const shape = managerWith([], { listAllTemplates: () => [tpl] })._templateShape('rev:audit');
    assert.ok(shape, 'ENTER: the template was found');
    assert.deepStrictEqual(shape.extraArgs, want, JSON.stringify(extraArgs));
  }
});


function t891Team(roles, files) {
  const dir = mkTmpRoot('t891-team-');
  for (const [rel, body] of Object.entries(files || {})) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, typeof body === 'string' ? body : `${JSON.stringify(body, null, 2)}\n`);
  }
  return { name: 'crew', lead: 'lead', root: '/repo', dir, roles };
}

test('t891: the TEAM\'s own reviewer.json supplies the --model, over the library copy of the same role', () => {
  const library = { name: 'clodex-team-reviewer', type: 'claude', cwd: '/repo', extraArgs: ['--model', 'library-model'] };
  const m = managerWith([library]);
  const team = t891Team(
    { reviewer: { prompt: 'reviewer', template: 'reviewer' } },
    { 'templates/reviewer.json': { name: 'reviewer', type: 'claude', cwd: '/repo', extraArgs: ['--model', 'team-model'] } },
  );

  const shape = m.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.strictEqual(shape.tpl.name, 'reviewer',
    'ENTER: the TEAM file resolved, not the library one — the two name DIFFERENT models, or a resolver reading either source would pass below');
  assert.deepStrictEqual(shape.extraArgs, ['--model', 'team-model'],
    'the team\'s own file decides the reviewer\'s model: that token is the whole reason the file is seeded per team');
  assert.strictEqual(shape.modelRefused, null);
});

test('t891: a team with NO reviewer file still resolves the library copy, exactly as before', () => {
  const library = { name: 'clodex-team-reviewer', type: 'claude', cwd: '/repo', extraArgs: ['--model', 'library-model'] };
  const m = managerWith([library]);
  const team = t891Team({ reviewer: { prompt: 'clodex-team-reviewer', template: 'clodex-team-reviewer' } }, {});

  const shape = m.resolveSeatShape(team, 'reviewer', 'review', LEAD);
  assert.strictEqual(shape.tpl, library,
    'the seeding is ADDITIVE: every team made before it, and every box whose copy is uninstalled, keeps the library template and must not drop to REVIEWER_FALLBACK');
  assert.deepStrictEqual(shape.extraArgs, ['--model', 'library-model']);
});

test('t891: the SEEDED template does not shadow the team\'s own reviewer prompt (the t791 property)', () => {
  const m = managerWith([{ name: 'clodex-team-reviewer', type: 'claude', systemPromptFile: 'clodex-team-reviewer' }]);
  const team = t891Team(
    { reviewer: { prompt: 'reviewer', template: 'reviewer' } },
    {
      'templates/reviewer.json': { name: 'reviewer', type: 'claude', systemPromptFile: 'clodex-team-reviewer' },
      'prompts/system/reviewer.md': 'the team wrote this one\n',
    },
  );

  assert.strictEqual(m.resolveSeatShape(team, 'reviewer', 'review', LEAD).systemPromptFile, 'reviewer',
    't791 made the team\'s prompt outrank an IMPLIED template\'s, conditional on the reviewer naming no template — so a seeded stem equal to the ROLE KEY must not read as a naming, or the team\'s copy of the briefing becomes unreachable again and a team cannot edit its reviewer at all');
});

test('t891: an EXPLICITLY named template still keeps its own prompt over the team\'s copy', () => {
  const m = managerWith([
    { name: 'clodex-team-reviewer', type: 'claude', systemPromptFile: 'clodex-team-reviewer' },
    { name: 'clodex-team-reviewer-shell', type: 'claude', systemPromptFile: 'clodex-team-reviewer-shell', tools: ['Read', 'Grep', 'Glob', 'Bash'] },
  ]);
  const team = t891Team(
    { reviewer: { prompt: 'reviewer', template: 'reviewer' } },
    {
      'templates/reviewer.json': { name: 'reviewer', type: 'claude', systemPromptFile: 'clodex-team-reviewer' },
      'prompts/system/reviewer.md': 'the team wrote this one\n',
    },
  );
  assert.ok(fs.existsSync(path.join(team.dir, 'prompts', 'system', 'reviewer.md')),
    'ENTER: the team owns the file the role points at, so the assertion below is the override DECLINING to yield rather than finding nothing to yield to');

  assert.strictEqual(
    m.resolveSeatShape(team, 'reviewer', 'review', LEAD, 'clodex-team-reviewer-shell').systemPromptFile,
    'clodex-team-reviewer-shell',
    'only a stem EQUAL to the role key is the seeded copy: a named template and its briefing are chosen together, and a shell seat briefed by the no-shell prompt is the mismatch that keeps preventing',
  );
});

test('a renamed role\'s own template still counts as seeded: the team\'s own prompt copy wins', () => {
  const { createTeamManifest } = require('../team-manifest');
  const home = mkTmpRoot('t891-team-');
  const libTpl = { name: 'libtpl', type: 'claude', systemPromptFile: 'lib-sys' };
  fs.mkdirSync(path.join(home, 'library', 'templates'), { recursive: true });
  fs.mkdirSync(path.join(home, 'library', 'prompts', 'system'), { recursive: true });
  fs.mkdirSync(path.join(home, 'teams'), { recursive: true });
  fs.writeFileSync(path.join(home, 'library', 'templates', 'libtpl.json'), JSON.stringify(libTpl));
  fs.writeFileSync(path.join(home, 'library', 'prompts', 'system', 'clodex-team-hand.md'), 'hand\n');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'x', root: mkTmpRoot('t891-team-'), lead: 'lead' });
  tm.addRole('x', 'scribe', { template: 'libtpl', prompt: 'clodex-team-hand' });
  const team = tm.renameRole('x', 'scribe', 'writer');
  assert.ok(fs.existsSync(path.join(team.dir, 'prompts', 'system', 'writer.md')), 'ENTER: the team owns a prompt copy for the renamed role');
  const m = managerWith([libTpl]);
  assert.strictEqual(m.resolveSeatShape(team, 'writer', 'review', LEAD).systemPromptFile, 'writer');
});

const T1425_ROWS = [
  {
    row: '(a) seeded template, team prompt present',
    def: { prompt: 'role-prompt', template: 'hand' },
    files: {
      'templates/hand.json': { name: 'hand', type: 'claude', systemPromptFile: 'tpl-prompt' },
      'prompts/system/role-prompt.md': 'the team wrote this one\n',
    },
    want: 'role-prompt',
  },
  {
    row: '(b) named template, team prompt present',
    def: { prompt: 'role-prompt', template: 'named-tpl' },
    library: [{ name: 'named-tpl', type: 'claude', systemPromptFile: 'tpl-prompt' }],
    files: { 'prompts/system/role-prompt.md': 'the team wrote this one\n' },
    want: 'tpl-prompt',
  },
  {
    row: '(c) seeded template, team prompt absent',
    def: { prompt: 'role-prompt', template: 'hand' },
    files: { 'templates/hand.json': { name: 'hand', type: 'claude', systemPromptFile: 'tpl-prompt' } },
    want: 'tpl-prompt',
  },
  {
    row: '(d) no template',
    def: { prompt: 'role-prompt' },
    files: {},
    want: 'role-prompt',
  },
];

for (const r of T1425_ROWS) {
  test(`t1425 _teamRolePromptStem on the ticket arm: ${r.row} → ${r.want}`, () => {
    const m = managerWith(r.library || []);
    const team = t891Team({ hand: r.def }, r.files);
    const shape = m.resolveSeatShape(team, 'hand', 'ticket', LEAD);
    if (r.def.template) {
      assert.strictEqual(shape.tpl && shape.tpl.systemPromptFile, 'tpl-prompt',
        'ENTER: the template resolved and carries its own prompt, so the stem below is a choice between two real sources');
    }
    assert.strictEqual(shape.systemPromptFile, r.want,
      'Bogdan ruling 2026-09-29: a ticket seat follows the reviewer rule — only a template stem EQUAL to the role key is the seeded copy the team\'s own prompt outranks');
  });
}

test('t891: the SHIPPED reviewer template really is what the stock role now names', () => {
  assert.strictEqual(STOCK_ROLE_DEFS.reviewer.template, 'clodex-team-reviewer',
    'a stock def naming a template that does not ship is a role pointing at nothing, and the resolver would fall through to DEFAULT_REVIEWER_TEMPLATE and hide it');
  const tplDir = path.join(__dirname, '..', 'resources', 'library', 'templates');
  const tpl = JSON.parse(fs.readFileSync(path.join(tplDir, `${STOCK_ROLE_DEFS.reviewer.template}.json`), 'utf-8'));
  assert.strictEqual(tpl.name, STOCK_ROLE_DEFS.reviewer.template,
    'a template `name` that is not its stem names a file nothing resolves');
});

const MUSE_CAP = ['--permission-profile', 'reviewer'];
const MUSE_CAP_NOTE = 'permission profile "reviewer" (:read-only, approvals allowed, writes denied)';
const CODEX_CAP_NOTE = 'read-only sandbox (OS-enforced), approvals: never';
const MUSE_REVIEWER_TPL = JSON.parse(fs.readFileSync(
  path.join(__dirname, '..', 'resources', 'library', 'templates', 'clodex-team-reviewer-muse.json'), 'utf-8'));

test('m3: reviewer:clodex-team-reviewer-muse resolves type muse under the profile cap, no posture even with a bypass lead', () => {
  const leadArgs = ['--dangerously-skip-permissions'];
  assert.ok(ADAPTERS.claude && require('../cli-adapters').hasBypass(ADAPTERS.claude, leadArgs), 'ENTER: hasBypass(lead) is true');
  const m = managerWith([MUSE_REVIEWER_TPL], { leadArgs });
  const shape = m.resolveSeatShape(teamWith({ reviewer: { template: 'clodex-team-reviewer-muse' } }), 'reviewer', 'review', LEAD);
  assert.strictEqual(shape.type, 'muse');
  assert.deepStrictEqual(shape.extraArgs, ['--permission-profile', 'reviewer']);
  assert.strictEqual(shape.shellDeny, null);
  assert.deepStrictEqual(shape.disabledTools, []);
  assert.deepStrictEqual(shape.effectiveTools, []);
  assert.deepStrictEqual(shape.beyondCap, []);
  assert.strictEqual(shape.requestedTools, null);
  assert.strictEqual(shape.toolsMalformed, false);
  assert.strictEqual(shape.toolsIgnored, false);
  assert.strictEqual(shape.capNote, MUSE_CAP_NOTE);
  assert.deepStrictEqual(shape.env, { CLODEX_DISABLE_IPC_PROMPT: '1', CLODEX_SPAWNER_HINT: 'off' });
  assert.strictEqual(shape.systemPromptFile, 'clodex-team-reviewer');
});

test('m3: a muse reviewer template with a --model puts the model ahead of the profile cap and nothing else in the argv', () => {
  const m = managerWith(
    [{ name: 'rv', type: 'muse', cwd: '/repo', extraArgs: ['--yolo', '--model', 'muse-x'] }],
    { leadArgs: ['--dangerously-skip-permissions'] },
  );
  const shape = m.resolveSeatShape(teamWith({ reviewer: { template: 'rv' } }), 'reviewer', 'review', LEAD);
  assert.deepStrictEqual(shape.extraArgs, ['--model', 'muse-x', '--permission-profile', 'reviewer']);
});

test('m3: a tools array on a profile-capped muse reviewer template is reported ignored, not refused', () => {
  const m = managerWith([{ name: 'rv', type: 'muse', cwd: '/repo', tools: ['Read', 'Edit'] }]);
  const shape = m.resolveSeatShape(teamWith({ reviewer: { template: 'rv' } }), 'reviewer', 'review', LEAD);
  assert.strictEqual(shape.toolsIgnored, true);
  assert.strictEqual(shape.requestedTools, null);
  assert.deepStrictEqual(shape.beyondCap, []);
  assert.deepStrictEqual(shape.effectiveTools, []);
  assert.strictEqual(shape.toolsMalformed, false);
});

test('m3: the three reviewer kinds side by side — extraArgs and capNote per row', () => {
  const m = managerWith([
    { name: 'rc', type: 'claude', cwd: '/repo', extraArgs: ['--model', 'sonnet'] },
    { name: 'rx', type: 'codex', cwd: '/repo', extraArgs: ['--model', 'gpt-x'] },
    { name: 'rm', type: 'muse', cwd: '/repo', extraArgs: ['--model', 'muse-x'] },
  ], { leadArgs: ['--dangerously-skip-permissions'] });
  const rows = ['rc', 'rx', 'rm'].map((t) => m.resolveSeatShape(teamWith({ reviewer: { template: t } }), 'reviewer', 'review', LEAD));
  assert.deepStrictEqual(rows.map((r) => [r.type, r.extraArgs, r.capNote]), [
    ['claude', ['--dangerously-skip-permissions', '--model', 'sonnet'], null],
    ['codex', ['--model', 'gpt-x', ...CODEX_CAP], CODEX_CAP_NOTE],
    ['muse', ['--model', 'muse-x', ...MUSE_CAP], MUSE_CAP_NOTE],
  ]);
});

test('m3: _reviewerTemplateNames admits the shipped muse reviewer template', () => {
  const m = managerWith([], { listAllTemplates: () => [MUSE_REVIEWER_TPL] });
  assert.deepStrictEqual(m._reviewerTemplateNames(), ['clodex-team-reviewer-muse']);
});

test('t1842: a template protectCredentials list rides the ticket and review shapes', () => {
  const m = managerWith([
    { name: 'hand-guarded', type: 'claude', cwd: '/repo', protectCredentials: ['~/.aws', 7, '~/.ssh'] },
    { name: 'rv-guarded', type: 'claude', cwd: '/repo', protectCredentials: ['~/.kube'] },
  ]);
  const team = teamWith({ hand: { worktree: true, template: 'hand-guarded' }, reviewer: { template: 'rv-guarded' } });
  assert.deepStrictEqual(m.resolveSeatShape(team, 'hand', 'ticket', LEAD).protectCredentials, ['~/.aws', '~/.ssh']);
  assert.deepStrictEqual(m.resolveSeatShape(team, 'reviewer', 'review', LEAD).protectCredentials, ['~/.kube']);
  const bare = managerWith([{ name: 'hand-plain', type: 'claude', cwd: '/repo' }]);
  const plainTeam = teamWith({ hand: { worktree: true, template: 'hand-plain' } });
  assert.strictEqual(bare.resolveSeatShape(plainTeam, 'hand', 'ticket', LEAD).protectCredentials, null);
});

test('an assistant-class template cannot back a ticket seat or a reviewer; a normal template still resolves', () => {
  const m = managerWith([{ name: 'asst', type: 'claude', class: 'assistant', sleep: { maxAwake: 1 } }, { name: 'ht', type: 'claude' }]);
  const team = teamWith({ hand: { worktree: true, template: 'asst' }, reviewer: { template: 'asst' }, other: { worktree: true, template: 'ht' } });
  assert.throws(() => m.resolveSeatShape(team, 'hand', 'ticket', LEAD), { message: 'assistant templates cannot back a ticket or review seat' });
  assert.throws(() => m.resolveSeatShape(team, 'reviewer', 'review', LEAD), { message: 'assistant templates cannot back a ticket or review seat' });
  assert.strictEqual(m.resolveSeatShape(team, 'other', 'ticket', LEAD).tpl.name, 'ht');
});
