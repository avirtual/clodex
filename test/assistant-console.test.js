'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const {
  hasAssistantApi, evidenceLine, rowOf, rowsOf, spendTable, costLine, actingView, operatorModelView, backendView, askingView, countsTowardBadge,
  digestCard, mountAssistantConsole, settingsSummary, workingMarks,
} = require('../renderer/lib/assistant-console');

const REPO = path.join(__dirname, '..');
const timeOf = (iso) => iso.slice(11, 16);

class FakeEl {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.ownText = '';
    this.className = '';
    this.style = {};
    this.dataset = {};
    this.hidden = false;
    this.value = '';
    this.listeners = {};
    const self = this;
    this.classList = {
      add: (c) => { const s = self.classes(); s.add(c); self.className = [...s].join(' '); },
      remove: (c) => { const s = self.classes(); s.delete(c); self.className = [...s].join(' '); },
      toggle: (c, on) => { const s = self.classes(); if (on === undefined ? !s.has(c) : on) s.add(c); else s.delete(c); self.className = [...s].join(' '); },
      contains: (c) => self.classes().has(c),
    };
  }

  classes() { return new Set(this.className.split(/\s+/).filter(Boolean)); }

  set textContent(t) { this.ownText = String(t); this.children = []; }

  get textContent() { return this.ownText + this.children.map((c) => c.textContent).join(''); }

  append(...kids) { this.children.push(...kids); }

  replaceChildren(...kids) { this.children = kids; this.ownText = ''; }

  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }

  fire(type, ev = {}) { for (const fn of this.listeners[type] || []) fn({ preventDefault() {}, ...ev }); }

  focus() { this.focused = true; }

  contains(n) { return n === this || this.children.some((c) => c.contains(n)); }
}

function fakeDoc() {
  const byId = {};
  for (const id of ['assistant-entry', 'assistant-console', 'work-row', 'terminal-container']) {
    byId[id] = new FakeEl('div');
  }
  byId['assistant-entry'].hidden = true;
  byId['terminal-container'].offsetWidth = 640;
  const calls = [];
  return {
    byId,
    calls,
    getElementById: (id) => { calls.push(id); return byId[id] || null; },
    createElement: (tag) => new FakeEl(tag),
    body: new FakeEl('body'),
    listeners: {},
    addEventListener: FakeEl.prototype.addEventListener,
    fire: FakeEl.prototype.fire,
  };
}

function findAll(root, pred, out = []) {
  if (pred(root)) out.push(root);
  for (const c of root.children) findAll(c, pred, out);
  return out;
}

function fakeApi(over = {}) {
  const calls = [];
  const rec = (name, ret) => (...args) => { calls.push([name, ...args]); return Promise.resolve(typeof ret === 'function' ? ret(...args) : ret); };
  const api = {
    opAssistantState: rec('state', { enabled: true, acting: 'dry', proc: 'idle', scopes: [], spend: { usd: 0, turns: 0, allUsd: 0 } }),
    opAssistantLog: rec('log', { entries: [], more: false }),
    opAssistantSend: rec('send', { ok: true, id: 'e-1' }),
    opAssistantSetConfig: rec('setConfig', { ok: true, problems: [] }),
    opAssistantActivity: rec('activity', { entries: [], more: false }),
    opAssistantDigest: rec('digest', { since: null, teams: [] }),
    onOpAssistantChanged: (fn) => { api.changed = fn; },
    ...over,
  };
  for (const [k, v] of Object.entries(over)) if (typeof v === 'function' && !k.startsWith('on')) api[k] = rec(k, v);
  return { api, calls };
}

const flush = () => new Promise((r) => setImmediate(r));

test('a window.api with no Assistant methods hides the entry and constructs nothing', () => {
  const doc = fakeDoc();
  const api = { createSession() {}, onPtyData() {} };
  assert.strictEqual(hasAssistantApi(api), false);
  assert.strictEqual(mountAssistantConsole({ api, doc }), null);
  assert.deepStrictEqual(doc.calls, []);
  assert.strictEqual(doc.byId['assistant-entry'].hidden, true);
  assert.deepStrictEqual(doc.byId['assistant-console'].children, []);
});

test('with the Assistant methods the entry is shown above the list', () => {
  const doc = fakeDoc();
  const { api } = fakeApi();
  const c = mountAssistantConsole({ api, doc, timeOf });
  assert.ok(c);
  assert.strictEqual(doc.byId['assistant-entry'].hidden, false);
  assert.match(doc.byId['assistant-entry'].textContent, /^Assistant/);
});

test('an answer carries the evidence line of plan 3.3', () => {
  const e = {
    id: 'e-20261213-0007', at: '2026-12-13T10:52:10Z', kind: 'answer', thread: 'clodex', replyTo: 'e-20261213-0006',
    text: 'Two notes wait on you.', claim: 'answered', usd: 0.0104, ms: 4810,
    tools: [{ tool: 'board', args: {}, at: '2026-12-13T10:52:00Z' }, { tool: 'ticket', args: { id: 't2687' }, at: '2026-12-13T10:52:02Z' }],
    evidence: {
      records: { tier: 'all', loaded: 184, of: 184, newestAt: '2026-12-13T07:37:03Z' },
      board: { readAt: '2026-12-13T10:52:10Z', newer: 3 },
      journal: { newestAt: '2026-12-13T08:37:23Z', lines: 6 },
      mirror: null, behind: true,
    },
  };
  assert.deepStrictEqual(rowOf(e, { timeOf }), {
    id: 'e-20261213-0007', kind: 'answer', time: '10:52', chip: 'clodex', text: 'Two notes wait on you.',
    lines: [{ cls: 'evidence', text: 'clodex · 0.0104 USD · 4.8 s · 184 of 184 records, newest 3 h 15 m old · board read now (3 events newer) · journal 2 h 15 m · records behind · read: board now, ticket t2687' }],
    actions: [], dim: false,
  });
});

test('a remote mirror reads as its age and its node', () => {
  const at = '2026-12-13T10:00:00Z';
  assert.strictEqual(evidenceLine({ at, thread: 'avh', evidence: { mirror: { node: 'avh-team', at: '2026-12-13T09:56:00Z' } } }), 'avh · mirror of avh-team 4 m old');
  assert.strictEqual(evidenceLine({ at, thread: 'avh', evidence: { mirror: { node: 'avh-team', at: '2026-12-13T07:00:00Z', offline: true } } }), 'avh · mirror 3 h old, avh-team offline');
});

test('a refusal, a decline with its button, an operator line and an unknown kind', () => {
  const log = [
    { id: 'e-1', at: '2026-12-13T09:00:00Z', kind: 'operator', text: '@clodex how is avh doing?', target: ['clodex'] },
    { id: 'e-2', at: '2026-12-13T09:00:05Z', kind: 'decline', thread: 'clodex', replyTo: 'e-1', text: 'Not mine.', needs: 'avh' },
    { id: 'e-3', at: '2026-12-13T09:01:00Z', kind: 'refused', thread: 'clodex', code: 'unknown-thread', detail: '@nope' },
    { id: 'e-4', at: '2026-12-13T09:02:00Z', kind: 'mystery', x: 1 },
  ];
  assert.deepStrictEqual(rowsOf(log, { timeOf }), [
    { id: 'e-1', kind: 'operator', time: '09:00', chip: '@clodex', text: '@clodex how is avh doing?', lines: [], actions: [], dim: false },
    {
      id: 'e-2', kind: 'decline', time: '09:00', chip: 'clodex', text: 'Not mine.',
      lines: [{ cls: 'decline', text: 'clodex says this is not its topic' }],
      actions: [{ label: 'Ask @avh', do: 'compose', text: '@avh how is avh doing? ' }], dim: false,
    },
    { id: 'e-3', kind: 'refused', time: '09:01', chip: 'clodex', text: 'Refused: unknown thread: @nope', lines: [], actions: [], dim: false, cls: 'refused' },
    { id: 'e-4', kind: 'mystery', time: '09:02', chip: '', text: 'unknown entry: mystery', lines: [], actions: [], dim: true },
  ]);
});

test('the cost line shows unsettled reservations as their own figure and no limit', () => {
  const st = { spend: { day: '2026-12-13', usd: 0.4213, unsettledUsd: 0.2, unsettled: 2, turns: 7, allUsd: 3.1 }, next: { thread: 'clodex', warm: false, bytes: 132096, usd: 0.38 } };
  assert.strictEqual(costLine(st), 'today 0.42 USD · 7 turns · unsettled 2 (0.20 USD) · all time 3.10 USD · next: cold, loads 129 KB, about 0.38');
  assert.strictEqual(costLine({ spend: { usd: 0, turns: 1, allUsd: 0 }, next: { warm: true, usd: 0.012 } }), 'today 0.00 USD · 1 turn · all time 0.00 USD · next: warm, about 0.01');
});

const JOB = {
  id: 'e-20261214-0041', at: '2026-12-14T02:15:30Z', kind: 'job', job: 'j-20261214-0007', role: 'watch', team: 'clodex', node: '',
  cause: { events: ['f-20261214-0031'], rule: null }, usd: 0.0112, ms: 18400,
  tools: [{ tool: 'ticket', args: { id: 't2687' }, at: '2026-12-14T02:15:10Z', bytes: 2210 }], decision: 'answered 1, left 1', tag: { rev: 'a1b2c3d4' },
};

test('an act row shows cause, evidence, reason, outcome and the job cost', () => {
  const act = {
    id: 'e-20261214-0042', at: '2026-12-14T02:15:31Z', kind: 'act', job: 'j-20261214-0007',
    verb: 'answer_note', to: { node: '', team: 'clodex', seat: 'clodex-lead' }, payload: 'Yes, 160 KB is final.', reason: 'answer_from_record',
    disposition: 'reports', trigger: 'e-20261214-0040',
    evidence: { records: ['clodex-20261213-a1b2'], reads: ['ticket t2687 02:15Z'], newestRecordAt: '2026-12-13T23:15:31Z' },
    twin: "clodexctl dm clodex 'Yes, 160 KB is final.'", state: 'delivered', delivered: 'injected', reply: 'pending',
  };
  const rows = rowsOf([act, JOB], { timeOf });
  assert.deepStrictEqual(rows[0], {
    id: 'e-20261214-0042', kind: 'act', time: '02:15', chip: 'clodex',
    head: 'answer_note → clodex-lead on team clodex, this machine', text: 'Yes, 160 KB is final.',
    lines: [
      { cls: 'twin', text: "clodexctl dm clodex 'Yes, 160 KB is final.'" },
      { cls: 'cause', text: 'cause: e-20261214-0040' },
      { cls: 'evidence', text: 'evidence: records clodex-20261213-a1b2 · read ticket t2687 02:15Z · newest record 3 h old' },
      { cls: 'reason', text: 'answer_from_record · reports · answered 1, left 1' },
      { cls: 'outcome', text: 'delivered (injected, reply pending)' },
      { cls: 'cost', text: '0.0112 USD · 18.4 s · rev a1b2c3d4' },
    ],
    actions: [], dim: false, cls: '',
  });
  assert.deepStrictEqual(rows[1].lines, [{ cls: 'cost', text: '0.0112 USD · 18.4 s · rev a1b2c3d4' }, { cls: 'evidence', text: 'read: ticket t2687' }]);
});

test('a refused act names its gate, and a long message that started it is cut', () => {
  const row = rowOf({ id: 'e-9', at: '2026-12-14T03:00:00Z', kind: 'act', verb: 'message_lead', to: { node: '', team: 'avh', seat: 'avh-lead' }, trigger: 'e-8', asked: 'x'.repeat(201), state: 'refused', gate: 'off' }, { timeOf });
  assert.deepStrictEqual(row.lines, [{ cls: 'cause', text: `cause: you: "${'x'.repeat(200)}…"` }, { cls: 'outcome', text: 'refused (by off)' }]);
  assert.strictEqual(row.cls, 'refused');
});

test('a left row is one dim line', () => {
  assert.deepStrictEqual(rowOf({ id: 'e-44', at: '2026-12-14T04:00:00Z', kind: 'left', job: 'j-1', team: 'clodex', cause: ['f-1', 'f-2'], why: 'done report, nothing due' }, { timeOf }), {
    id: 'e-44', kind: 'left', time: '04:00', chip: 'clodex', text: 'nothing needed: done report, nothing due (2 events)', lines: [], actions: [], dim: true,
  });
});

test('a held item offers its two actions; a resolved one offers none', () => {
  const held = { id: 'e-43', at: '2026-12-14T05:00:00Z', kind: 'held', job: 'j-2', team: 'avh', about: 'n-902', question: 'Ship 1.4 tonight?', recommend: 'wait for the smoke run', evidence: [], state: 'open' };
  assert.deepStrictEqual(rowOf(held, { timeOf }), {
    id: 'e-43', kind: 'held', time: '05:00', chip: 'avh', head: 'held', text: 'Ship 1.4 tonight?',
    lines: [{ cls: 'recommend', text: 'recommend: wait for the smoke run' }, { cls: 'about', text: 'about n-902' }],
    actions: [{ label: 'Answer myself', do: 'compose', text: '@avh ' }, { label: 'Do as recommended', do: 'resolve', id: 'e-43', how: 'recommended' }],
    dim: false,
  });
  assert.deepStrictEqual(rowOf({ ...held, state: 'resolved' }, { timeOf }).actions, []);
});

test('the badge counts reported and held entries only', () => {
  const rows = [
    { kind: 'held', id: 'h' }, { kind: 'act', id: 'a1', disposition: 'reports' }, { kind: 'act', id: 'a2', disposition: 'alone' },
    { kind: 'answer', id: 'x' }, { kind: 'left', id: 'l' },
  ];
  assert.deepStrictEqual(rows.filter(countsTowardBadge).map((e) => e.id), ['h', 'a1']);
});

test('the away card lists team counts, reported acts and open held items', () => {
  const card = digestCard(
    { since: '2026-12-14T00:00:00Z', teams: [{ team: 'clodex', node: '', open: 3, waiting: 1, events: 12, acted: 2, held: 1 }] },
    [
      { id: 'a', at: '2026-12-14T01:00:00Z', kind: 'act', disposition: 'reports', verb: 'answer_note', target: 'clodex', state: 'delivered' },
      { id: 'b', at: '2026-12-13T23:00:00Z', kind: 'act', disposition: 'reports', verb: 'answer_note', target: 'clodex', state: 'delivered' },
      { id: 'h', at: '2026-12-14T02:00:00Z', kind: 'held', team: 'avh', question: 'q', state: 'open' },
    ],
    { timeOf },
  );
  assert.deepStrictEqual(card.lines, ['clodex: 3 open · 1 waiting on you · 12 events · 2 acted · 1 held']);
  assert.deepStrictEqual(card.reported.map((r) => r.id), ['a']);
  assert.deepStrictEqual(card.held.map((r) => r.id), ['h']);
  assert.strictEqual(card.hidden, false);
});

test('the acting control has three positions and Off says what it stops', () => {
  assert.deepStrictEqual(actingView('dry').map((a) => [a.value, a.on]), [['on', false], ['dry', true], ['off', false]]);
  assert.strictEqual(actingView('off')[2].tip, 'Prevents new Assistant actions and stops every running answer.');
});

test('clicking Off calls setConfig with the literal patch', async () => {
  const doc = fakeDoc();
  const { api, calls } = fakeApi();
  mountAssistantConsole({ api, doc, timeOf });
  const off = findAll(doc.byId['assistant-console'], (n) => n.dataset && n.dataset.value === 'off')[0];
  assert.ok(off, 'ENTER: the Off button exists');
  off.fire('click');
  await flush();
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'setConfig'), [['setConfig', { acting: 'off' }]]);
});

test('the model view marks Lighter on the default, Stronger when chosen or held by the gate, and the gate note replaces the cost line', () => {
  const on = (v) => v.options.map((o) => [o.label, o.on]);
  const dflt = operatorModelView({ operator: 'claude-sonnet-5-6', other: 'claude-sonnet-5-6', clodent: '0.11.1' });
  assert.deepStrictEqual([on(dflt), dflt.line], [[['Lighter', true], ['Stronger', false]], 'Stronger: costs more per answer']);
  assert.deepStrictEqual(on(operatorModelView({ operator: 'claude-fable-5-2', other: 'claude-sonnet-5-6' })), [['Lighter', false], ['Stronger', true]]);
  assert.deepStrictEqual(on(operatorModelView({ operator: 'claude-sonnet-5-5', other: 'claude-sonnet-5-6' })), [['Lighter', true], ['Stronger', false]]);
  const gated = operatorModelView({ operator: 'claude-sonnet-5-6', other: 'claude-sonnet-5-6', clodent: '0.11.0', note: 'the stronger model needs a newer clodent (0.11.1 or later; found 0.11.0)' });
  assert.deepStrictEqual([on(gated), gated.line], [[['Lighter', false], ['Stronger', true]], 'the stronger model needs a newer clodent (0.11.1 or later; found 0.11.0)']);
});

test('clicking Stronger writes operatorModel through setConfig, and the panel shows the gate line from state', async () => {
  const doc = fakeDoc();
  const note = 'the stronger model needs a newer clodent (0.11.1 or later; found 0.11.0)';
  const { api, calls } = fakeApi({ opAssistantState: () => ({ enabled: true, acting: 'dry', proc: 'idle', scopes: [], spend: { usd: 0, turns: 0, allUsd: 0 }, models: { operator: 'claude-sonnet-5-6', other: 'claude-sonnet-5-6', clodent: '0.11.0', note } }) });
  mountAssistantConsole({ api, doc, timeOf });
  await flush();
  const strong = findAll(doc.byId['assistant-console'], (n) => n.dataset && n.dataset.model === 'claude-fable-5-2')[0];
  assert.ok(strong, 'ENTER: the Stronger button exists');
  const line = findAll(doc.byId['assistant-console'], (n) => n.className.includes('assistant-opmodel-line'))[0];
  assert.strictEqual(line.textContent, note);
  assert.strictEqual(strong.classList.contains('on'), true);
  strong.fire('click');
  await flush();
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'setConfig'), [['setConfig', { operatorModel: 'claude-fable-5-2' }]]);
});

test('Enter sends; a refusal keeps the text and shows inline', async () => {
  const doc = fakeDoc();
  const { api, calls } = fakeApi({ opAssistantSend: () => ({ ok: false, code: 'no-lead', detail: 'avh' }) });
  mountAssistantConsole({ api, doc, timeOf });
  const input = findAll(doc.byId['assistant-console'], (n) => n.tagName === 'textarea')[0];
  input.value = '> ship it';
  input.fire('keydown', { key: 'Enter', shiftKey: false });
  await flush();
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'opAssistantSend'), [['opAssistantSend', { text: '> ship it' }]]);
  assert.strictEqual(input.value, '> ship it');
  const refusal = findAll(doc.byId['assistant-console'], (n) => n.className === 'assistant-refusal')[0];
  assert.strictEqual(refusal.textContent, 'that scope has no lead: avh');
  input.fire('keydown', { key: 'Enter', shiftKey: true });
  await flush();
  assert.strictEqual(calls.filter((c) => c[0] === 'opAssistantSend').length, 1);
});

test('show hides the terminals by class; hide removes it; arrivals while hidden count', async () => {
  const doc = fakeDoc();
  const { api } = fakeApi();
  const c = mountAssistantConsole({ api, doc, timeOf });
  api.changed({ entries: [{ id: 'h', kind: 'held', team: 'avh' }, { id: 'x', kind: 'answer', thread: 'clodex' }], state: false });
  const count = findAll(doc.byId['assistant-entry'], (n) => n.className === 'assistant-entry-count')[0];
  assert.strictEqual(count.textContent, '1');
  c.show();
  assert.strictEqual(doc.byId['work-row'].classList.contains('assistant-up'), true);
  assert.strictEqual(doc.byId['assistant-console'].style.width, '640px');
  assert.strictEqual(count.textContent, '');
  c.hide();
  assert.strictEqual(doc.byId['work-row'].classList.contains('assistant-up'), false);
  assert.strictEqual(c.isUp(), false);
  await flush();
});

test('a second show paints what arrived while hidden and reloads the digest', async () => {
  const doc = fakeDoc();
  const { api, calls } = fakeApi();
  const c = mountAssistantConsole({ api, doc, timeOf });
  c.show();
  await flush();
  c.hide();
  api.changed({ entries: [{ id: 'h2', kind: 'held', team: 'avh', question: 'q2' }] });
  c.show();
  await flush();
  const list = findAll(doc.byId['assistant-console'], (n) => n.className === 'assistant-log')[0];
  assert.ok(findAll(list, (n) => n.className === 'assistant-row-text' && n.textContent === 'q2').length, 'the held row is painted');
  assert.strictEqual(calls.filter((x) => x[0] === 'digest').length, 2);
});

test('a second Enter while a send is in flight sends nothing; text typed meanwhile survives', async () => {
  const doc = fakeDoc();
  let resolve;
  const { api, calls } = fakeApi({ opAssistantSend: () => new Promise((r) => { resolve = r; }) });
  mountAssistantConsole({ api, doc, timeOf });
  const input = findAll(doc.byId['assistant-console'], (n) => n.tagName === 'textarea')[0];
  input.value = 'one';
  input.fire('keydown', { key: 'Enter' });
  input.fire('keydown', { key: 'Enter' });
  await flush();
  input.value = 'two';
  resolve({ ok: true, id: 'e-1' });
  await flush();
  assert.strictEqual(calls.filter((x) => x[0] === 'opAssistantSend').length, 1);
  assert.strictEqual(input.value, 'two');
});

test('the terminal container is hidden by visibility, never display:none', () => {
  const css = fs.readFileSync(path.join(REPO, 'renderer/styles.css'), 'utf8');
  const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .map(([, sel, body]) => ({ sels: sel.split(',').map((s) => s.trim()), body }));
  for (const sel of ['#work-row.assistant-up #terminal-container', '#work-row.assistant-up #terminal-container .terminal-wrapper.visible']) {
    const hits = rules.filter((r) => r.sels.includes(sel));
    assert.ok(hits.length, `ENTER: a rule for ${sel}`);
    for (const r of hits) {
      assert.match(r.body, /visibility:\s*hidden/);
      assert.doesNotMatch(r.body, /display/);
    }
  }
  const visibleRule = rules.find((r) => r.sels.includes('.terminal-wrapper.visible'));
  assert.ok(visibleRule && /visibility:\s*visible/.test(visibleRule.body), 'ENTER: the wrapper rule the override must beat');
  const html = fs.readFileSync(path.join(REPO, 'renderer/index.html'), 'utf8');
  assert.ok(html.indexOf('id="assistant-entry"') < html.indexOf('id="session-list"'));
  assert.match(html, /<div id="terminal-container"><\/div>\s*<div id="assistant-console"><\/div>/);
});

test('switchSession hides the console and updateSidebarActive marks no row while it is up', () => {
  const src = fs.readFileSync(path.join(REPO, 'renderer/renderer.js'), 'utf8');
  const sw = /\nfunction switchSession\(name\) \{\n([\s\S]*?)\n\}\n/.exec(src);
  assert.ok(sw, 'ENTER: switchSession found');
  const hide = sw[1].indexOf('assistantConsole.hide()');
  assert.ok(hide > 0 && hide < sw[1].indexOf('activeSession = name'));
  const usa = /\nfunction updateSidebarActive\(\) \{\n([\s\S]*?)\n\}\n/.exec(src);
  assert.ok(usa, 'ENTER: updateSidebarActive found');
  assert.match(usa[1], /assistantConsole\.isUp\(\)/);
});

test('disabled shows only the needs line and its Enable; Enable reloads state and log', async () => {
  const doc = fakeDoc();
  let enabled = false;
  const { api, calls } = fakeApi({
    opAssistantState: () => ({ enabled, acting: 'dry', proc: 'down', scopes: [], spend: { usd: 0, turns: 0, allUsd: 0 } }),
    opAssistantSetConfig: () => { enabled = true; return { ok: true, problems: [] }; },
  });
  mountAssistantConsole({ api, doc, timeOf });
  await flush();
  const top = doc.byId['assistant-console'].children;
  const shown = top.filter((n) => !n.hidden).map((n) => n.className);
  assert.deepStrictEqual(shown, ['assistant-needs']);
  const enable = findAll(doc.byId['assistant-console'], (n) => n.className === 'assistant-enable')[0];
  assert.strictEqual(enable.hidden, false);
  assert.strictEqual(doc.byId['assistant-entry'].hidden, false);
  enable.fire('click');
  await flush();
  await flush();
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'opAssistantSetConfig'), [['opAssistantSetConfig', { enabled: true }]]);
  assert.ok(calls.some((c) => c[0] === 'log'), 'ENTER: the log was loaded after enabling');
  assert.deepStrictEqual(top.filter((n) => !n.hidden).map((n) => n.className), ['assistant-head', 'assistant-log', 'assistant-composer', 'assistant-cost']);
});

test('a state call answered by a refusal hides the entry', async () => {
  const doc = fakeDoc();
  const { api } = fakeApi({ opAssistantState: () => ({ ok: false, code: 'error', detail: 'no handler: opAssistant:state' }) });
  mountAssistantConsole({ api, doc, timeOf });
  assert.strictEqual(doc.byId['assistant-entry'].hidden, false);
  await flush();
  assert.strictEqual(doc.byId['assistant-entry'].hidden, true);
});

test('an act outcome pushed without an id settles its pending claim in place', async () => {
  const doc = fakeDoc();
  const { api } = fakeApi();
  const c = mountAssistantConsole({ api, doc, timeOf });
  c.show();
  await flush();
  const claim = { at: '2026-12-13T10:00:00Z', kind: 'act', op: 'op-1', verb: 'request_status', state: 'pending', to: { team: 'clodex', seat: 'lead' } };
  c.onChanged({ entries: [claim] });
  c.onChanged({ entries: [{ ...claim, state: 'delivered' }] });
  const rows = findAll(doc.byId['assistant-console'], (n) => typeof n.className === 'string' && n.className.startsWith('assistant-row kind-act'));
  assert.strictEqual(rows.length, 1);
  assert.match(rows[0].textContent, /delivered/);
});

test('a handover entry is one dim line naming who handed over and to which scope', () => {
  const e = { id: 'e-9', at: '2026-12-13T09:03:00Z', kind: 'handover', thread: 'front', replyTo: 'e-8', job: 'operator', role: 'front', text: 'Handed.', claim: 'answered', handedTo: 'avh', usd: 0.01, ms: 900, tier: 'all', tail: [], tools: [] };
  assert.deepStrictEqual(rowOf(e, { timeOf }), {
    id: 'e-9', kind: 'handover', time: '09:03', chip: 'front', text: 'handed over to @avh', lines: [], actions: [], dim: true,
  });
});

test('an entry kind the console does not know is a dim label, never a JSON dump', () => {
  const row = rowOf({ id: 'e-10', at: '2026-12-13T09:04:00Z', kind: 'zebra-crossing', secret: 'payload' }, { timeOf });
  assert.deepStrictEqual(row, { id: 'e-10', kind: 'zebra-crossing', time: '09:04', chip: '', text: 'unknown entry: zebra-crossing', lines: [], actions: [], dim: true });
});

test('the answer chip names who answered for all four shapes', () => {
  const cases = [
    [{ kind: 'answer', thread: 'front', text: 'a' }, 'front'],
    [{ kind: 'answer', thread: 'avh', text: 'a' }, 'avh'],
    [{ kind: 'answer', thread: 'front', via: ['avh'], text: 'a' }, 'front via avh'],
    [{ kind: 'answer', thread: 'avh', via: ['front'], handoverFrom: 'e-9', text: 'a' }, 'avh via front'],
  ];
  assert.deepStrictEqual(cases.map(([e]) => rowOf(e, { timeOf }).chip), cases.map(([, want]) => want));
});

test('the cost line and the figure under an answer mark an estimate as one and keep it apart from billed dollars', () => {
  const own = { usd: 0.4, turns: 1, unsettled: 0, unsettledUsd: 0, monthUsd: 2, allUsd: 3 };
  assert.strictEqual(costLine({ spend: { ...own, estimates: [] } }), 'today 0.40 USD · 1 turn · this month 2.00 USD · all time 3.00 USD');
  assert.strictEqual(costLine({ spend: { ...own, estimates: [{ ...own, basis: 'plan', usd: 0.7, unsettled: 1, unsettledUsd: 0.1 }, { ...own, basis: 'plan-credits', usd: 0.9 }] } }), [
    'API, billed: today 0.40 USD · 1 turn · this month 2.00 USD · all time 3.00 USD',
    'plan, estimate at list price: today ≈ 0.70 USD · 1 turn · unsettled 1 (≈ 0.10 USD) · this month ≈ 2.00 USD · all time ≈ 3.00 USD',
    'usage credits, estimate at list price: today ≈ 0.90 USD · 1 turn · this month ≈ 2.00 USD · all time ≈ 3.00 USD',
  ].join(' | '));
  assert.deepStrictEqual([undefined, 'plan', 'plan-credits'].map((basis) => evidenceLine({ thread: 'a', usd: 0.25, basis })), ['a · 0.25 USD', 'a · ≈ 0.25 USD at list price', 'a · ≈ 0.25 USD at list price']);
});

test('the spend table has a row per compare group and basis, and a total row per basis', () => {
  const r = {
    front: { api: { turns: 3, usd: 0.03, medianUsd: 0.01, p90Usd: 0.012, medianTools: 1, medianRequests: 2 }, plan: { turns: 2, usd: 0.25, medianRequests: 1 } },
    lead: { api: { turns: 1, usd: 0.5, medianUsd: 0.5, p90Usd: 0.5, medianTools: 0, medianRequests: 4 } },
  };
  assert.deepStrictEqual(spendTable(r), {
    rows: [{ group: 'front', basis: 'api', turns: 3, requests: 2, usd: 0.03 }, { group: 'front', basis: 'plan', turns: 2, requests: 1, usd: 0.25 }, { group: 'lead', basis: 'api', turns: 1, requests: 4, usd: 0.5 }],
    totals: [{ basis: 'api', turns: 4, usd: 0.53 }, { basis: 'plan', turns: 2, usd: 0.25 }],
  });
  assert.deepStrictEqual(spendTable({}), { empty: 'No spend is recorded yet.', rows: [], totals: [] });
  assert.deepStrictEqual(spendTable({ ok: false, code: 'read-only' }), { refusal: 'read only', rows: [], totals: [] });
});

test('the Spend tab calls compare by role and draws the table with its total', async () => {
  const doc = fakeDoc();
  const { api, calls } = fakeApi({ opAssistantCompare: () => ({ front: { api: { turns: 2, usd: 0.25, medianRequests: 3 }, 'plan-credits': { turns: 1, usd: 0.5, medianRequests: 1 } } }) });
  mountAssistantConsole({ api, doc, timeOf });
  const tab = findAll(doc.byId['assistant-console'], (n) => n.className === 'assistant-tab' && n.textContent === 'Spend')[0];
  assert.ok(tab, 'ENTER: the Spend tab exists');
  tab.fire('click');
  await flush();
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'opAssistantCompare'), [['opAssistantCompare', { by: 'role' }]]);
  const rows = findAll(doc.byId['assistant-console'], (n) => n.tagName === 'tr').map((r) => r.children.map((c) => c.textContent));
  assert.deepStrictEqual(rows, [
    ['Group', 'Basis', 'Turns', 'Median requests', 'USD'],
    ['front', 'API, billed', '2', '3', '0.25 USD'], ['front', 'usage credits, estimate', '1', '1', '≈ 0.50 USD at list price'],
    ['Total', 'API, billed', '2', '', '0.25 USD'], ['Total', 'usage credits, estimate', '1', '', '≈ 0.50 USD at list price'],
  ]);
  const view = findAll(doc.byId['assistant-console'], (n) => n.className === 'assistant-spend')[0];
  assert.strictEqual(view.hidden, false);
});

test('an empty compare draws one line saying no spend is recorded', async () => {
  const doc = fakeDoc();
  const { api } = fakeApi({ opAssistantCompare: () => ({}) });
  mountAssistantConsole({ api, doc, timeOf });
  findAll(doc.byId['assistant-console'], (n) => n.className === 'assistant-tab' && n.textContent === 'Spend')[0].fire('click');
  await flush();
  const body = findAll(doc.byId['assistant-console'], (n) => n.className === 'assistant-spend-body')[0];
  assert.strictEqual(body.textContent, 'No spend is recorded yet.');
});

test('an answer that cites a record it never read whole carries one dim line naming the ids', () => {
  const row = rowOf({ id: 'e-7', at: '2026-12-13T10:52:00Z', kind: 'answer', thread: 'avh', text: 'Paid per lap.', usd: 0.01, ms: 1000, unread: ['avh-20261130-zz99'] }, { timeOf });
  assert.deepStrictEqual(row.lines.slice(-1), [{ cls: 'unread', text: 'cited without reading: avh-20261130-zz99' }]);
  assert.strictEqual(rowOf({ id: 'e-8', at: '2026-12-13T10:52:00Z', kind: 'answer', thread: 'avh', text: 'x', usd: 0.01, ms: 1000 }, { timeOf }).lines.length, 1);
});

function held(over = {}) {
  const sends = [];
  const { api, calls } = fakeApi({ opAssistantSend: (q) => new Promise((r) => { sends.push({ q, r }); }), ...over });
  const doc = fakeDoc();
  const c = mountAssistantConsole({ api, doc, timeOf });
  const root = doc.byId['assistant-console'];
  const input = findAll(root, (n) => n.tagName === 'textarea')[0];
  const enter = (text) => { input.value = text; input.fire('keydown', { key: 'Enter' }); };
  const rows = (cls) => findAll(root, (n) => n.classList.contains('assistant-row') && n.classList.contains(cls));
  const sent = () => calls.filter((x) => x[0] === 'opAssistantSend').map((x) => x[1].text);
  return { api, calls, c, root, input, enter, rows, sent, sends };
}

const rowText = (n) => findAll(n, (k) => k.className === 'assistant-row-text')[0].textContent;

test('Enter clears the input and draws a pending row and a working line before the send resolves', async () => {
  const h = held();
  h.enter('  how is avh?  ');
  assert.strictEqual(h.input.value, '');
  assert.deepStrictEqual(h.rows('pending').map(rowText), ['how is avh?']);
  assert.strictEqual(h.rows('assistant-working').length, 1);
  await flush();
  assert.deepStrictEqual(h.sent(), ['how is avh?']);
  assert.strictEqual(h.sends.length, 1, 'the send is still open');
  h.sends[0].r({ ok: true, id: 'e-1' });
  await flush();
  assert.strictEqual(h.rows('assistant-working').length, 0);
});

test('the logged operator entry replaces the pending row instead of adding a second one', async () => {
  const h = held();
  h.c.show();
  await flush();
  h.enter('status?');
  await flush();
  h.api.changed({ entries: [{ id: 'e-9', at: '2026-12-14T10:00:00Z', kind: 'operator', text: 'status?', target: ['clodex'] }] });
  const all = () => findAll(h.root, (n) => n.classList.contains('assistant-row') && n.children.length && rowText(n) === 'status?');
  assert.strictEqual(all().length, 1);
  assert.strictEqual(h.rows('local').length, 0);
  assert.strictEqual(h.rows('assistant-working').length, 1, 'still working until the turn ends');
  h.sends[0].r({ ok: true, id: 'e-9' });
  await flush();
  assert.strictEqual(all().length, 1);
});

test('Enter during a turn sends the next message at once; both stay pending until each send resolves', async () => {
  const h = held();
  h.enter('one');
  await flush();
  h.enter('two');
  await flush();
  assert.strictEqual(h.input.value, '');
  assert.deepStrictEqual(h.sent(), ['one', 'two']);
  assert.deepStrictEqual(h.rows('pending').map(rowText), ['one', 'two']);
  h.sends[1].r({ ok: true, id: 'e-2' });
  await flush();
  assert.strictEqual(h.rows('assistant-working').length, 1, 'one still running');
  h.sends[0].r({ ok: true, id: 'e-1' });
  await flush();
  assert.strictEqual(h.rows('assistant-working').length, 0);
});

test('each working member in state().pool draws its own working mark', async () => {
  assert.deepStrictEqual(workingMarks({ pool: [{ member: 'clodex', state: 'working' }, { member: 'front', state: 'warm' }, { member: 'loose', state: 'working' }] }, true), ['@clodex working…', '@loose working…']);
  assert.deepStrictEqual(workingMarks({ pool: [{ member: 'front', state: 'warm' }] }, true), ['Working…']);
  assert.deepStrictEqual(workingMarks({ pool: [] }, false), []);
  const pool = [{ member: 'clodex', state: 'working' }, { member: 'front', state: 'working' }];
  const h = held({ opAssistantState: () => ({ enabled: true, acting: 'dry', proc: 'busy', scopes: [], pool }) });
  h.c.show();
  await flush();
  assert.deepStrictEqual(h.rows('assistant-working').map((n) => findAll(n, (x) => x.className === 'assistant-working-text')[0].textContent), ['@clodex working…', '@front working…']);
});

test('whitespace never sends and draws nothing', async () => {
  const h = held();
  h.enter('  \n\t ');
  await flush();
  assert.deepStrictEqual(h.sent(), []);
  assert.strictEqual(h.rows('local').length, 0);
});

test('a send that throws turns the pending row into an error row and puts the text back', async () => {
  const h = held({ opAssistantSend: () => { throw new Error('boom'); } });
  h.enter('ask');
  assert.strictEqual(h.input.value, '');
  await flush();
  assert.strictEqual(h.input.value, 'ask');
  const err = h.rows('refused');
  assert.deepStrictEqual(err.map(rowText), ['ask']);
  assert.strictEqual(findAll(err[0], (n) => n.className === 'assistant-line error')[0].textContent, 'not sent: error: boom');
  assert.strictEqual(h.rows('pending').length, 0);
});

test('Stop asks to stop the member the operator is looking at, and only that one', async () => {
  const h = held({
    opAssistantState: () => ({ enabled: true, acting: 'dry', proc: 'busy', current: 'loose', scopes: [{ scope: 'clodex', count: 1 }, { scope: 'loose', count: 1 }], pool: [{ member: 'loose', state: 'working' }] }),
    opAssistantAbort: () => ({ ok: true, member: 'loose' }),
  });
  h.c.show();
  await flush();
  findAll(h.root, (n) => n.className === 'assistant-stop')[0].fire('click');
  await flush();
  const { calls } = h;
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'opAssistantAbort'), [['opAssistantAbort', { member: 'loose' }]]);
});

test('Stop while busy with no member working, as while the router places a message or a challenge runs, names no member', async () => {
  const h = held({
    opAssistantState: () => ({ enabled: true, acting: 'on', proc: 'busy', current: 'clodex', scopes: [{ scope: 'clodex', count: 1 }], pool: [{ member: 'clodex', state: 'warm' }] }),
    opAssistantAbort: () => ({ ok: true, member: null }),
  });
  h.c.show();
  await flush();
  findAll(h.root, (n) => n.className === 'assistant-stop')[0].fire('click');
  await flush();
  assert.deepStrictEqual(h.calls.filter((c) => c[0] === 'opAssistantAbort'), [['opAssistantAbort', { member: null }]]);
});

test('each working mark stops its own member, and Stop with an idle current topic names none', async () => {
  const h = held({
    opAssistantState: () => ({ enabled: true, acting: 'dry', proc: 'busy', current: 'clodex', scopes: [{ scope: 'clodex', count: 1 }], pool: [{ member: 'clodex', state: 'warm' }, { member: 'front', state: 'working' }] }),
    opAssistantAbort: () => ({ ok: true, member: null }),
  });
  h.c.show();
  await flush();
  const marks = h.rows('assistant-working');
  assert.deepStrictEqual(marks.map((m) => findAll(m, (n) => n.className === 'assistant-stop-member').length), [1]);
  findAll(marks[0], (n) => n.className === 'assistant-stop-member')[0].fire('click');
  await flush();
  findAll(h.root, (n) => n.className === 'assistant-stop')[0].fire('click');
  await flush();
  assert.deepStrictEqual(h.calls.filter((c) => c[0] === 'opAssistantAbort'), [['opAssistantAbort', { member: 'front' }], ['opAssistantAbort', { member: null }]]);
});

test('operator rows carry the session view operator badge and answer rows do not', async () => {
  const h = held({
    opAssistantLog: () => ({ entries: [
      { id: 'e-1', at: '2026-12-14T10:00:00Z', kind: 'operator', text: 'q', target: ['clodex'] },
      { id: 'e-2', at: '2026-12-14T10:00:05Z', kind: 'answer', thread: 'clodex', text: 'a' },
    ], more: false }),
  });
  h.c.show();
  await flush();
  const badge = (row) => findAll(row, (n) => n.classList.contains('tr-sender-operator'));
  const op = h.rows('kind-operator');
  const ans = h.rows('kind-answer');
  assert.strictEqual(op.length, 1, 'ENTER: the operator row is drawn');
  assert.strictEqual(ans.length, 1, 'ENTER: the answer row is drawn');
  assert.strictEqual(badge(op[0]).length, 1);
  assert.strictEqual(findAll(badge(op[0])[0], (n) => n.className === 'tr-sender-glyph')[0].textContent, '●');
  assert.strictEqual(badge(ans[0]).length, 0);
});

test('a follow-up answer carries a dim line saying it answers the earlier question', () => {
  const row = rowOf({ id: 'e-5', at: '2026-12-14T10:00:00Z', kind: 'answer', thread: 'clodex', text: 'Done now.', followUp: 'e-3' }, { timeOf });
  assert.deepStrictEqual(row.lines[0], { cls: 'followup', text: 'answers your earlier question' });
  assert.strictEqual(rowOf({ id: 'e-6', at: '2026-12-14T10:00:00Z', kind: 'answer', thread: 'clodex', text: 'x' }, { timeOf }).lines.some((l) => l.cls === 'followup'), false);
});

test('the Members view lists each member with its teams, says the general assistant reads every team, and Confirm sends the proposal\'s own diff and revision', async () => {
  const change = { kind: 'move-source', key: 'n1:1:avh@7', from: 'clodex', to: 'avh' };
  const members = {
    ok: true, rev: 4,
    members: [
      { id: 'clodex', label: 'clodex', state: 'warm', sources: [{ team: 'avh', key: 'n1:1:avh@7', live: true }] },
      { id: 'avh', label: 'Rides', state: 'cold', sources: [] },
    ],
    unassigned: [{ team: 'spare', key: 'n1:1:spare@7' }],
    proposals: [{ id: 'p3', rev: 4, member: 'avh', team: 'avh', from: 'clodex', to: 'avh', change, stale: false }],
  };
  const doc = fakeDoc();
  const { api, calls } = fakeApi({ opAssistantMembers: () => members, opAssistantMembersApply: () => ({ ok: true, rev: 5 }) });
  const c = mountAssistantConsole({ api, doc, timeOf });
  c.show();
  await flush();
  const root = doc.byId['assistant-console'];
  const buttonNamed = (t) => findAll(root, (k) => k.tagName === 'button' && k.textContent === t);
  buttonNamed('Members')[0].fire('click');
  await flush();
  const text = root.children.find((k) => k.className.includes('assistant-members')).textContent;
  for (const s of ['The general assistant reads every team, assigned or not.', 'Proposal: move team avh from clodex to avh', 'clodex · warm', 'Rides (avh) · cold', 'no team: records only', 'Unassigned teams: spare']) assert.ok(text.includes(s), s);
  buttonNamed('Confirm')[0].fire('click');
  await flush();
  assert.deepStrictEqual(calls.filter((x) => x[0] === 'opAssistantMembersApply'), [['opAssistantMembersApply', { rev: 4, change, proposal: 'p3' }]]);
});

async function openMembers(members) {
  const doc = fakeDoc();
  const { api, calls } = fakeApi({ opAssistantMembers: () => members, opAssistantMembersApply: () => ({ ok: true, rev: 5 }) });
  const c = mountAssistantConsole({ api, doc, timeOf });
  c.show();
  await flush();
  const root = doc.byId['assistant-console'];
  findAll(root, (k) => k.tagName === 'button' && k.textContent === 'Members')[0].fire('click');
  await flush();
  return { root, calls, buttons: (t) => findAll(root, (k) => k.tagName === 'button' && k.textContent === t), selects: () => findAll(root, (k) => k.tagName === 'select') };
}

const teamsAndPeers = {
  ok: true, rev: 6,
  members: [{ id: 'clodex', label: 'clodex', state: 'warm', sources: [{ team: 'far', peer: 'mini', key: 'n2:1:far@7', live: true, online: true, older: true }] }],
  unassigned: [{ team: 'same', key: 'n1:1:same@7' }, { team: 'spare', key: 'n1:1:spare@7' }],
  peers: [{ label: 'mini', online: true }],
  peerUnassigned: [{ key: 'n2:1:same@9', node: 'n2', team: 'same', peer: 'mini', older: true }],
  proposals: [],
};

test('a Members row has one Add team control: local teams first, then peer teams of an older Clodex marked read only, same-named ones distinct', async () => {
  const v = await openMembers(teamsAndPeers);
  assert.strictEqual(v.buttons('Add team').length, 1);
  assert.strictEqual(v.buttons('Add peer team').length, 0);
  const add = v.selects().find((s) => s.children.some((o) => o.textContent === 'spare'));
  assert.deepStrictEqual(add.children.map((o) => o.textContent), ['same', 'spare', 'same on mini, read only: that machine runs an older Clodex']);
  assert.ok(v.root.textContent.includes('far on mini · connected · read only: that machine runs an older Clodex'));
});

test('Add team sends the change a local choice and a peer choice always sent', async () => {
  const v = await openMembers(teamsAndPeers);
  const add = v.selects().find((s) => s.children.some((o) => o.textContent === 'spare'));
  add.value = add.children[1].value;
  v.buttons('Add team')[0].fire('click');
  await flush();
  const v2 = await openMembers(teamsAndPeers);
  const add2 = v2.selects().find((s) => s.children.some((o) => o.textContent === 'spare'));
  add2.value = add2.children[2].value;
  v2.buttons('Add team')[0].fire('click');
  await flush();
  const sent = (x) => x.calls.filter((c) => c[0] === 'opAssistantMembersApply');
  assert.deepStrictEqual(sent(v), [['opAssistantMembersApply', { rev: 6, change: { kind: 'add-source', id: 'clodex', team: 'spare' } }]]);
  assert.deepStrictEqual(sent(v2), [['opAssistantMembersApply', { rev: 6, change: { kind: 'add-source', id: 'clodex', team: 'same', peer: 'n2' } }]]);
});

test('a peer with no token acts over its connection; the token field sits behind Limit with a client token…, Connect sends the pasted token once, clears the field and never draws it', async () => {
  const TOKEN = `opc_${'cd34'.repeat(16)}`;
  const EVERY = ['board', 'ticket', 'team', 'seats', 'seat_output', 'seat_files', 'events', 'message_lead', 'request_status'];
  let connected = false;
  const unscoped = { client: true, unscoped: true, allows: EVERY, observedAt: '2026-12-17T09:00:00Z', unencrypted: true };
  const members = () => ({
    ok: true, rev: 6,
    members: [{ id: 'clodex', label: 'clodex', state: 'warm', sources: [{ team: 'far', peer: 'mini', node: 'n2', key: 'n2:1:far@7', live: true, online: true, ...(connected ? { client: true, allows: ['board', 'message_lead', 'request_status'], observedAt: '2026-12-17T09:05:00Z', unencrypted: true } : unscoped) }] }],
    unassigned: [],
    peers: [{ id: 'n2', label: 'mini', online: true, client: connected, ...(connected ? {} : { unscoped: true }), unencrypted: true }],
    peerUnassigned: [{ key: 'n2:1:near@9', node: 'n2', team: 'near', peer: 'mini', ...(connected ? { client: true, allows: ['board'], observedAt: '2026-12-17T09:05:00Z', unencrypted: true } : unscoped) }],
    proposals: [],
  });
  const doc = fakeDoc();
  const { api, calls } = fakeApi({ opAssistantMembers: members, opAssistantNodeConnect: () => { connected = true; return { ok: true, node: 'n2' }; }, opAssistantNodeDisconnect: () => { connected = false; return { ok: true, node: 'n2', cleared: true }; } });
  const c = mountAssistantConsole({ api, doc, timeOf });
  c.show();
  await flush();
  const root = doc.byId['assistant-console'];
  const buttons = (t) => findAll(root, (k) => k.tagName === 'button' && k.textContent === t);
  buttons('Members')[0].fire('click');
  await flush();
  assert.ok(root.textContent.includes('far on mini · connected · can message the lead, can ask for status (as of 09:00) · the link is not encrypted'), 'ENTER: no token acts over the connection');
  assert.ok(root.textContent.includes('mini: connected · the Assistant acts over this connection · the link is not encrypted'));
  assert.ok(!root.textContent.includes('read only'));
  assert.deepStrictEqual(findAll(root, (k) => k.tagName === 'input' && k.type === 'password'), []);
  assert.strictEqual(buttons('Connect…').length, 0);
  buttons('Limit with a client token…')[0].fire('click');
  const input = findAll(root, (k) => k.tagName === 'input' && k.type === 'password')[0];
  input.value = `  ${TOKEN} `;
  buttons('Connect…')[0].fire('click');
  await flush();
  await flush();
  assert.deepStrictEqual(calls.filter((x) => x[0] === 'opAssistantNodeConnect'), [['opAssistantNodeConnect', { node: 'n2', token: TOKEN }]]);
  assert.strictEqual(input.value, '');
  assert.ok(root.textContent.includes('far on mini · connected · can message the lead, can ask for status (as of 09:05) · the link is not encrypted'), root.textContent);
  assert.ok(root.textContent.includes('near on mini (read only on that machine (as of 09:05) · the link is not encrypted)'));
  assert.ok(!JSON.stringify(findAll(root, () => true).map((k) => [k.textContent, k.value])).includes(TOKEN));
  assert.ok(root.textContent.includes('mini: connected · limited by a client token · the link is not encrypted'));
  buttons('Remove client token')[0].fire('click');
  await flush();
  await flush();
  assert.deepStrictEqual(calls.filter((x) => x[0] === 'opAssistantNodeDisconnect'), [['opAssistantNodeDisconnect', { node: 'n2' }]]);
  assert.ok(root.textContent.includes('mini: connected · the Assistant acts over this connection'));
});

test('a peer whose machine no longer accepts the Assistant says so and shows none of its old allowed verbs', async () => {
  const members = () => ({
    ok: true, rev: 6,
    members: [{ id: 'clodex', label: 'clodex', state: 'warm', sources: [{ team: 'far', peer: 'mini', node: 'n2', key: 'n2:1:far@7', live: true, online: true, client: true, allows: [], revoked: true, observedAt: '2026-12-17T09:05:00Z', unencrypted: false }] }],
    unassigned: [], peers: [{ id: 'n2', label: 'mini', online: true, client: true, unencrypted: false }], peerUnassigned: [], proposals: [],
  });
  const doc = fakeDoc();
  const { api } = fakeApi({ opAssistantMembers: members });
  const c = mountAssistantConsole({ api, doc, timeOf });
  c.show();
  await flush();
  const root = doc.byId['assistant-console'];
  findAll(root, (k) => k.tagName === 'button' && k.textContent === 'Members')[0].fire('click');
  await flush();
  assert.ok(root.textContent.includes('far on mini · connected · that machine no longer accepts the Assistant (as of 09:05)'), root.textContent);
  assert.ok(!root.textContent.includes('read only on that machine'));
});

test('a peer team its machine grants this client nothing is listed as not allowed by that machine', async () => {
  const members = () => ({
    ok: true, rev: 6,
    members: [{ id: 'clodex', label: 'clodex', state: 'warm', sources: [] }],
    unassigned: [], peers: [{ id: 'n2', label: 'mini', online: true, client: true, unencrypted: false }],
    peerUnassigned: [{ key: 'n2:1:none@9', node: 'n2', team: 'none', peer: 'mini', client: true, allows: [], observedAt: '2026-12-17T09:05:00Z', unencrypted: false }], proposals: [],
  });
  const doc = fakeDoc();
  const { api } = fakeApi({ opAssistantMembers: members });
  const c = mountAssistantConsole({ api, doc, timeOf });
  c.show();
  await flush();
  const root = doc.byId['assistant-console'];
  findAll(root, (k) => k.tagName === 'button' && k.textContent === 'Members')[0].fire('click');
  await flush();
  assert.ok(root.textContent.includes('none on mini (not allowed by that machine (as of 09:05))'), root.textContent);
  assert.ok(!root.textContent.includes('read only on that machine'));
});

test('the console source carries no Add peer team control', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'renderer', 'lib', 'assistant-console.js'), 'utf8');
  assert.ok(src.includes("'Add team'"), 'ENTER: the Add team button is in the source');
  assert.ok(!src.includes('Add peer team'));
});

test('an open Members view reloads only after the state a change announced has been read', async () => {
  let release = null;
  let held = false;
  const base = { enabled: true, acting: 'dry', proc: 'idle', scopes: [], spend: { usd: 0, turns: 0, allUsd: 0 } };
  const doc = fakeDoc();
  const { api, calls } = fakeApi({
    opAssistantState: () => (held ? new Promise((r) => { release = () => r(base); }) : base),
    opAssistantMembers: () => ({ ok: true, rev: 1, members: [], unassigned: [], proposals: [] }),
  });
  const c = mountAssistantConsole({ api, doc, timeOf });
  c.show();
  await flush();
  findAll(doc.byId['assistant-console'], (k) => k.tagName === 'button' && k.textContent === 'Members')[0].fire('click');
  await flush();
  const loads = () => calls.filter((x) => x[0] === 'opAssistantMembers').length;
  const before = loads();
  assert.ok(before >= 1, 'ENTER: the Members view loaded once');
  held = true;
  api.changed({ entries: [{ id: 'e-9', kind: 'review', thread: 'clodex', job: 'review', outcome: 'nothing' }], state: true });
  await flush();
  assert.ok(release, 'ENTER: the state read is in flight');
  assert.strictEqual(loads(), before);
  release();
  await flush();
  assert.strictEqual(loads(), before + 1);
});

test('a host-woken answer is shown as automation, apart from an answer to the operator', () => {
  const auto = rowOf({ id: 'e-5', at: '2026-12-14T10:00:00Z', kind: 'answer', thread: 'clodex', text: 'Done now.', followUp: 'e-3', automation: true }, { timeOf });
  assert.deepStrictEqual(auto.lines.slice(0, 2), [{ cls: 'followup', text: 'answers your earlier question' }, { cls: 'automation', text: 'automation: written without a new message from you' }]);
  assert.strictEqual(rowOf({ id: 'e-6', at: '2026-12-14T10:00:00Z', kind: 'answer', thread: 'clodex', text: 'x' }, { timeOf }).lines.some((l) => l.cls === 'automation'), false);
});

const PLAN_FAILED = { cause: 'limit', text: 'Your Claude plan\'s weekly limit is reached. It resets at 14:10.', at: '2026-12-22T10:00:00.000Z', switchTo: 'api' };
const planState = (over = {}) => ({ enabled: true, acting: 'dry', proc: 'idle', scopes: [], needs: null, backend: { id: 'plan', checks: 'off', failed: null, credits: null, ...over } });

test('the backend view names the account in use, that checks are off, a stop and an answer paid from usage credits', () => {
  const view = (backend) => { const v = backendView({ backend }); return [v.options.filter((o) => o.on).map((o) => o.value), v.line, v.switchTo]; };
  assert.deepStrictEqual(view({ id: 'api' }), [['api'], '', null]);
  assert.deepStrictEqual(view(planState().backend), [['plan'], 'ready · scheduled checks are off', null]);
  assert.deepStrictEqual(view(planState({ credits: { at: 'x' } }).backend), [['plan'], 'ready · scheduled checks are off · the last answer was paid from usage credits', null]);
  assert.deepStrictEqual(view(planState({ failed: PLAN_FAILED }).backend), [['plan'], 'stopped · scheduled checks are off', 'api']);
  assert.deepStrictEqual(view(undefined), [[], '', null]);
});

async function mounted(state, over = {}, opts = {}) {
  const doc = fakeDoc();
  const { api, calls } = fakeApi({ opAssistantState: () => state, ...over });
  const c = mountAssistantConsole({ api, doc, timeOf, ...opts });
  await flush();
  const root = doc.byId['assistant-console'];
  const one = (cls) => findAll(root, (n) => n.classes().has(cls))[0];
  return { root, calls, one, doc, c };
}

test('a stopped plan shows its cause with one Switch to API account button, which writes backend api and nothing else', async () => {
  const { root, calls, one } = await mounted(planState({ failed: PLAN_FAILED }));
  assert.strictEqual(one('assistant-needs').hidden, false);
  assert.strictEqual(one('assistant-needs-text').textContent, PLAN_FAILED.text);
  assert.deepStrictEqual([one('assistant-switch').hidden, one('assistant-switch').textContent], [false, 'Switch to API account']);
  assert.strictEqual(calls.filter((c) => c[0] === 'setConfig').length, 0);
  one('assistant-switch').fire('click');
  await flush();
  findAll(root, (n) => n.dataset.backend === 'plan')[0].fire('click');
  await flush();
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'setConfig'), [['setConfig', { backend: 'api' }], ['setConfig', { backend: 'plan' }]]);
});

test('the switch is hidden while nothing has failed, and a refused change is said', async () => {
  const { root, one } = await mounted(planState(), { opAssistantSetConfig: () => ({ ok: false, code: 'refused', detail: 'at the desktop' }) });
  assert.deepStrictEqual([one('assistant-backend').hidden, one('assistant-switch').hidden, one('assistant-needs').hidden], [false, true, true]);
  findAll(root, (n) => n.dataset.backend === 'api')[0].fire('click');
  await flush();
  assert.strictEqual(findAll(root, (n) => n.className === 'assistant-refusal')[0].textContent, 'Backend not changed: refused: at the desktop');
});

test('the web build shows the cause but offers neither the backend control nor the switch', async () => {
  const { root, one } = await mounted(planState({ failed: PLAN_FAILED }), {}, { web: true });
  assert.strictEqual(one('assistant-needs-text').textContent, PLAN_FAILED.text);
  assert.deepStrictEqual(findAll(root, (n) => n.dataset.backend || n.classes().has('assistant-switch') || n.classes().has('assistant-backend')), []);
  const source = fs.readFileSync(path.join(REPO, 'renderer', 'renderer.js'), 'utf8');
  assert.match(source, /mountAssistantConsole\(\{[^\n]*web: Boolean\(window\.__CLODEX_WEB__\) \}\)/);
});

const MODELS = { operator: 'claude-sonnet-5-6', other: 'claude-sonnet-5-6' };
const rowsShown = (h) => findAll(h.root, (n) => n.classes().has('assistant-setting') && !n.hidden)
  .map((n) => findAll(n, (x) => x.className === 'assistant-setting-label')[0].textContent);

test('the header summary names the acting mode, the model and the backend, and leaves out what the state does not carry', async () => {
  const cases = [
    [{ acting: 'on', models: MODELS, backend: { id: 'plan' } }, 'Acting on · Lighter · Claude plan'],
    [{ acting: 'dry', models: { ...MODELS, operator: 'claude-fable-5-2' }, backend: { id: 'api' } }, 'Acting dry · Stronger · API account'],
    [{ acting: 'off' }, 'Acting off'],
    [{ acting: 'on', asking: { mode: 'on' }, models: MODELS }, 'Acting on · Asking on · Lighter'],
    [{ acting: 'on', asking: { mode: 'dry' } }, 'Acting on · Asking dry'],
    [{ acting: 'on', asking: { mode: 'off' } }, 'Acting on'],
  ];
  assert.deepStrictEqual(cases.map(([s]) => settingsSummary(s)), cases.map(([, want]) => want));
  assert.strictEqual(settingsSummary(cases[0][0], { web: true }), 'Acting on · Lighter');
  const h = await mounted(planState({}));
  const line = h.one('assistant-summary');
  assert.deepStrictEqual([line.textContent, line.title], ['Acting dry · Claude plan', 'Acting dry · Claude plan']);
});

const COUNTED = { asked: 5, inTime: 2, late: 1, unanswered: { mixed: 1 }, withdrawn: 1, unknown: 0, open: 0, medianMs: 90000 };
const NONE = { asked: 0, inTime: 0, late: 0, unanswered: {}, withdrawn: 0, unknown: 0, open: 0, medianMs: null };
const QUESTIONS = {
  day: { all: NONE, teams: {} },
  week: { all: COUNTED, teams: { harbor: { ...NONE, asked: 2, inTime: 2, medianMs: 30000 }, kites: { ...NONE, asked: 3, late: 1, unanswered: { mixed: 1 }, withdrawn: 1 } } },
};
const FLOOR = {
  gen: 1, since: '2026-12-10T00:00:00.000Z', dispatched: 9, settled: 8, timely: 4, inTurn: 3, late: 1,
  teams: { harbor: { dispatched: 5, settled: 5, timely: 3 }, kites: { dispatched: 4, settled: 3, timely: 1 } }, of: 20, need: 6, withinMs: 600000, steppedDown: null,
};
const askingState = (over = {}, more = {}) => ({
  enabled: true, acting: 'on', proc: 'idle', scopes: [],
  asking: { mode: 'off', sending: false, why: 'off', teams: [], local: ['harbor', 'kites'], localKnown: true, gen: null, floor: null, limits: { perTeam: 6, perDay: 12 }, floorRule: { need: 6, of: 20, withinMs: 600000 }, ...over },
  ...more,
});
const ON = { mode: 'on', sending: true, why: null, teams: ['harbor'] };
const NOT_ON = (why, more = {}) => ({ ...ON, sending: false, why, ...more });
const tick = (name, on, disabled = false) => ({ name, on, stale: false, disabled });
const gone = (name) => ({ name, on: false, stale: true, disabled: false });

test('the asking view: one row for each state it can be in', () => {
  const tips = {
    off: 'Never puts a question of its own to a lead (default).',
    dry: 'Writes the question it would put into its log; sends nothing.',
    on: "Puts a short question of its own to the leads ticked below, marked as the Assistant's, never as yours. At most 6 in 24 hours to the lead of one team and 12 in all.",
  };
  const base = {
    hidden: false, status: '', teams: [tick('harbor', false), tick('kites', false)], teamsLine: '', counts: [], floor: [],
    fixed: [
      'If fewer than 6 of the first 20 questions are answered within 10 minutes, Clodex sets this back to Dry by itself and tells you in your inbox.',
      'Passing that count proves little: quick "I don\'t know" answers pass it too. Read the answers yourself.',
      'One wrong attribution, unauthorized action or duplicate: switch it off.',
      'Changing this restarts the Assistant and stops an answer that is running.',
    ],
  };
  const harbor = { teams: [tick('harbor', true), tick('kites', false)] };
  const floor = ['First 20: 9 sent · 8 settled · 4 answered within 10 minutes (3 in turn, 1 late)', 'First 20, harbor: 5 sent · 5 settled · 3 answered within 10 minutes', 'First 20, kites: 4 sent · 3 settled · 1 answered within 10 minutes'];
  const counts = [
    'Last 24 hours: 0 asked · 0 answered in time · 0 answered late · 0 unanswered · 0 withdrawn · 0 unknown outcome · 0 still open',
    'Last 7 days: 5 asked · 2 answered in time · 1 answered late · 1 unanswered (mixed 1) · 1 withdrawn · 0 unknown outcome · 0 still open · median time to an answer 1.5 min',
    'Last 7 days, harbor: 2 asked · 2 answered in time · 0 answered late · 0 unanswered · 0 withdrawn · 0 unknown outcome · 0 still open · median time to an answer 30 s',
    'Last 7 days, kites: 3 asked · 0 answered in time · 1 answered late · 1 unanswered (mixed 1) · 1 withdrawn · 0 unknown outcome · 0 still open',
  ];
  const other = { ...FLOOR, need: 7, of: 25, withinMs: 300000, teams: {} };
  for (const [label, state, chosen, want] of [
    ['off', askingState(), 'off', {}],
    ['off, with counts the state still holds', askingState({ floor: FLOOR }, { questions: QUESTIONS }), 'off', {}],
    ['the Assistant is off', askingState({}, { enabled: false }), 'off', { hidden: true }],
    ['dry', askingState({ mode: 'dry', why: 'dry' }), 'dry', {}],
    ['on and sending, two teams counted', askingState({ ...ON, floor: FLOOR }, { questions: QUESTIONS }), 'on', { ...harbor, status: 'Sending', counts, floor }],
    ['the numbers of the running count', askingState({ ...ON, floor: other }), 'on', { ...harbor, status: 'Sending', floor: ['First 25: 9 sent · 8 settled · 4 answered within 5 minutes (3 in turn, 1 late)'], fixed: [base.fixed[0].replace('6 of the first 20', '7 of the first 25').replace('10 minutes', '5 minutes'), ...base.fixed.slice(1)] }],
    ['acting', askingState(NOT_ON('acting')), 'on', { ...harbor, status: 'On, but not sending: Acting is not On' }],
    ['no-team', askingState(NOT_ON('no-team', { teams: [] })), 'on', { status: 'On, but no team is ticked' }],
    ['disabled', askingState(NOT_ON('disabled')), 'on', { ...harbor, status: 'On, but not sending: the Assistant is disabled' }],
    ['read-only', askingState(NOT_ON('read-only')), 'on', { ...harbor, status: 'On, but not sending: read only' }],
    ['floor', askingState(NOT_ON('floor')), 'on', { ...harbor, status: 'Held back by the first-20 rule; nothing is sent' }],
    ['unstamped', askingState(NOT_ON('unstamped')), 'on', { ...harbor, status: 'On, but not sending: the settings file could not be written' }],
    ['a reason this console does not know', askingState(NOT_ON('moon')), 'on', { ...harbor, status: 'On, but not sending: moon' }],
    ['a stale team', askingState({ ...ON, teams: ['mill', 'harbor'] }), 'on', { status: 'Sending', teams: [...harbor.teams, gone('mill')] }],
    ['the teams could not be read, one listed', askingState(NOT_ON('no-team', { teams: ['mill'], local: [], localKnown: false })), 'on', { status: 'On, but not sending: the teams could not be read', teams: [tick('mill', true, true)], teamsLine: 'The teams of this Clodex could not be read' }],
    ['no ticked team could be read', askingState(NOT_ON('no-team', { teams: ['mill'], local: [], unloaded: ['mill'] })), 'on', { status: 'On, but not sending: no ticked team could be read', teams: [{ ...gone('mill'), unread: true }], teamsLine: 'The team mill could not be read. Repair or remove its folder, or remove it from this list.' }],
    ['the teams could not be read, none listed', askingState(NOT_ON('no-team', { teams: [], local: [], localKnown: false })), 'on', { status: 'On, but no team is ticked', teams: [], teamsLine: 'The teams of this Clodex could not be read' }],
    ['a step down', askingState({ mode: 'dry', why: 'dry', floor: { ...FLOOR, steppedDown: { at: '2026-12-18T12:05:00.000Z', timely: 5 } } }), 'dry', { floor: [...floor, 'Set back to Dry on 2026-12-18: 5 of 20 answered within 10 minutes.'] }],
  ]) {
    const options = [['off', 'Off'], ['dry', 'Dry'], ['on', 'On']].map(([value, name]) => ({ value, label: name, tip: tips[value], on: value === chosen }));
    assert.deepStrictEqual(askingView(state, { dateOf: (iso) => iso.slice(0, 10) }), { ...base, options, ...want }, label);
  }
  for (const state of [null, {}, { enabled: true, acting: 'on' }]) assert.deepStrictEqual(askingView(state), { hidden: true, options: [], teams: [], teamsLine: '', status: '', counts: [], floor: [], fixed: [] });
  const steppedNow = askingState({ mode: 'dry', why: 'dry', floor: { ...FLOOR, teams: {}, steppedDown: { at: new Date().toISOString(), timely: 5 } } });
  assert.match(askingView(steppedNow).floor[1], /^Set back to Dry on \d+ \w{3} \d{4} \d\d:\d\d: /, 'today is named with its date too');
});

const askingWrites = (h) => h.calls.filter((c) => c[0] === 'setConfig').map((c) => c[1]);
const boxOf = (h, name) => findAll(h.one('assistant-asking-teams'), (n) => n.classes().has('assistant-asking-team') && n.textContent === name)[0].children[0];
async function tickTeam(h, name, on) { const box = boxOf(h, name); box.checked = on; box.fire('change'); await flush(); }

test('Ask leads by itself stands after Acting, on the desktop only, with its sentences in view in every mode; a click writes the literal patch', async () => {
  const full = askingState({}, { models: MODELS, backend: { id: 'api' } });
  const h = await mounted(full);
  assert.deepStrictEqual(rowsShown(h), ['Acting', 'Ask leads by itself', 'Model for your questions', 'Backend', 'Reachable from the phone', 'Turn off']);
  for (const mode of ['off', 'dry', 'on']) assert.strictEqual((await mounted(askingState({ mode }))).one('assistant-asking-fixed').children.length, 4, mode);
  for (const mode of ['on', 'dry', 'off']) { findAll(h.root, (n) => n.dataset.asking === mode)[0].fire('click'); await flush(); }
  assert.deepStrictEqual(askingWrites(h), [{ asking: 'on' }, { asking: 'dry' }, { asking: 'off' }]);
  const web = await mounted(askingState(ON, { models: MODELS }), {}, { web: true });
  assert.deepStrictEqual(rowsShown(web), ['Acting', 'Model for your questions', 'Reachable from the phone']);
  assert.deepStrictEqual(findAll(web.root, (n) => n.dataset.asking || [...n.classes()].some((c) => c.startsWith('assistant-asking'))), []);
  assert.deepStrictEqual([web.one('assistant-summary').textContent, (await mounted(askingState(ON))).one('assistant-summary').textContent], ['Acting on · Lighter', 'Acting on · Asking on']);
  assert.ok(!rowsShown(await mounted(planState())).includes('Ask leads by itself'), 'a state without the key');
});

test('a tick writes the whole list without the names that are no team any more, and Remove takes such a name out', async () => {
  const state = askingState({ ...ON, teams: ['mill', 'harbor'], local: ['<b>x</b>', 'harbor', 'kites'] });
  const h = await mounted(state);
  assert.deepStrictEqual(h.one('assistant-asking-teams').children.map((n) => n.textContent), ['<b>x</b>', 'harbor', 'kites', 'mill: no longer a team on this ClodexRemove']);
  assert.deepStrictEqual(['<b>x</b>', 'harbor', 'kites'].map((t) => boxOf(h, t).checked), [false, true, false]);
  await tickTeam(h, 'kites', true);
  assert.strictEqual(boxOf(h, 'kites').checked, false, 'the box shows what is saved');
  await tickTeam(h, 'harbor', false);
  const stale = h.one('assistant-asking-stale');
  assert.deepStrictEqual(findAll(stale, (n) => n.tagName === 'input'), []);
  findAll(stale, (n) => n.tagName === 'button')[0].fire('click');
  await flush();
  assert.deepStrictEqual(askingWrites(h), [{ askingTeams: ['harbor', 'kites'] }, { askingTeams: [] }, { askingTeams: ['harbor'] }]);
  assert.doesNotMatch(fs.readFileSync(path.join(REPO, 'renderer', 'lib', 'assistant-console.js'), 'utf8'), /innerHTML|insertAdjacentHTML/);
});

test('two ticks in a row write one after the other, the second on top of the first', async () => {
  const state = askingState({ ...ON, teams: [] });
  const h = await mounted(state, { opAssistantSetConfig: (patch) => { state.asking = { ...state.asking, ...(patch.askingTeams ? { teams: patch.askingTeams } : {}) }; return { ok: true, problems: [] }; } });
  for (const name of ['harbor', 'kites']) { const box = boxOf(h, name); box.checked = true; box.fire('change'); }
  await flush();
  await flush();
  assert.deepStrictEqual(h.calls.filter((c) => c[0] === 'opAssistantSetConfig').map((c) => c[1]), [{ askingTeams: ['harbor'] }, { askingTeams: ['harbor', 'kites'] }]);
  assert.deepStrictEqual([boxOf(h, 'harbor').checked, boxOf(h, 'kites').checked], [true, true]);
});

test('with a team list that could not be read the ticks are disabled and no list is written', async () => {
  const h = await mounted(askingState(NOT_ON('no-team', { local: [], localKnown: false })));
  assert.deepStrictEqual([boxOf(h, 'harbor').checked, boxOf(h, 'harbor').disabled, h.one('assistant-asking-teams-line').textContent, h.one('assistant-asking-stale')], [true, true, 'The teams of this Clodex could not be read', undefined]);
  await tickTeam(h, 'harbor', false);
  assert.deepStrictEqual([askingWrites(h), boxOf(h, 'harbor').checked], [[], true]);
  const damaged = await mounted(askingState({ ...ON, teams: ['harbor', 'mill'], local: [], localKnown: false }));
  await tickTeam(damaged, 'harbor', false);
  assert.deepStrictEqual([askingWrites(damaged), boxOf(damaged, 'mill').checked, damaged.one('assistant-asking-stale')], [[], true, undefined]);
});

test('an unread team is named, has a Remove, and stays in the list every other tick writes', async () => {
  const h = await mounted(askingState({ ...ON, teams: ['harbor', '<b>x</b>'], local: ['harbor', 'kites'], unloaded: ['<b>x</b>'] }));
  assert.strictEqual(h.one('assistant-asking-teams-line').textContent, 'The team <b>x</b> could not be read. Repair or remove its folder, or remove it from this list.');
  assert.deepStrictEqual(h.one('assistant-asking-teams').children.map((n) => n.textContent), ['harbor', 'kites', '<b>x</b>: could not be readRemove']);
  await tickTeam(h, 'kites', true);
  findAll(h.one('assistant-asking-stale'), (n) => n.tagName === 'button')[0].fire('click');
  await flush();
  assert.deepStrictEqual(askingWrites(h), [{ askingTeams: ['harbor', '<b>x</b>', 'kites'] }, { askingTeams: ['harbor'] }]);
});

test('a refused list of teams shows the reason of the service in the row', async () => {
  const h = await mounted(askingState(ON), { opAssistantSetConfig: () => ({ ok: false, problems: ['askingTeams must be a list of at most 16 team names'] }) });
  h.one('assistant-settings-btn').fire('click');
  await tickTeam(h, 'kites', true);
  assert.strictEqual(findAll(h.one('assistant-asking'), (n) => n.classes().has('assistant-refusal'))[0].textContent, 'Teams not changed: askingTeams must be a list of at most 16 team names');
});

test('the header row holds the tabs, the summary, Stop and Settings, and the settings are only in the panel', async () => {
  const h = await mounted({ ...planState(), models: MODELS, proc: 'busy' });
  const [head] = h.root.children;
  assert.deepStrictEqual(head.children.map((n) => n.textContent), ['Conversation', 'Activity', 'Spend', 'Members', 'Acting dry · Lighter · Claude plan', 'Stop', 'Settings']);
  assert.strictEqual(h.one('assistant-stop').hidden, false);
  const panel = h.one('assistant-settings');
  assert.strictEqual(findAll(panel, (n) => n.className === 'assistant-acting-opt' || n.classes().has('on')).length, 10, 'ENTER: the ten choices are in the panel');
  assert.deepStrictEqual(findAll(panel, (n) => n.classes().has('assistant-stop')), []);
});

test('the panel has one row per setting the state carries, and no Backend row in the web build', async () => {
  const full = { ...planState(), models: MODELS };
  assert.deepStrictEqual(rowsShown(await mounted(full)), ['Acting', 'Model for your questions', 'Backend', 'Reachable from the phone', 'Turn off']);
  assert.deepStrictEqual(rowsShown(await mounted({ ...full, models: undefined, backend: null })), ['Acting', 'Reachable from the phone', 'Turn off']);
  const web = await mounted(full, {}, { web: true });
  assert.deepStrictEqual(rowsShown(web), ['Acting', 'Model for your questions', 'Reachable from the phone']);
  assert.strictEqual(web.one('assistant-summary').textContent, 'Acting dry · Lighter');
});

test('each row says what its choices do, and the Backend row carries the live status with the failure text', async () => {
  const h = await mounted({ ...planState({ failed: PLAN_FAILED }), models: MODELS, phone: true });
  const desc = (cls) => findAll(h.one(cls), (n) => n.classes().has('assistant-setting-desc')).map((n) => n.textContent);
  assert.deepStrictEqual(['assistant-acting', 'assistant-opmodel', 'assistant-backend', 'assistant-phone'].map(desc), [
    ['On: Acts as its table allows.', 'Dry: Logs every act as it would be done; delivers nothing.', 'Off: Prevents new Assistant actions and stops every running answer.'],
    ['Stronger: costs more per answer'],
    ['API account: Answers are paid by the api account (default).', 'Claude plan: Answers use your Claude subscription login; scheduled checks are off.'],
    ['Shows the Assistant on the phone page.'],
  ]);
  assert.strictEqual(h.one('assistant-backend-line').textContent, "stopped · scheduled checks are off · Your Claude plan's weekly limit is reached. It resets at 14:10.");
  assert.deepStrictEqual([h.one('assistant-phone-box').checked, h.one('assistant-phone-state').textContent], [true, 'On']);
});

test('a refusal shows in the row of the setting it belongs to while the panel is open, and is gone when it opens again', async () => {
  const refuse = { opAssistantSetConfig: () => ({ ok: false, code: 'refused', detail: 'at the desktop' }) };
  const h = await mounted({ ...planState(), models: MODELS }, refuse);
  const lines = () => ['assistant-acting', 'assistant-opmodel', 'assistant-backend', 'assistant-phone']
    .map((cls) => findAll(h.one(cls), (n) => n.classes().has('assistant-refusal'))[0].textContent);
  h.one('assistant-settings-btn').fire('click');
  const refused = async (act) => { act(); await flush(); return lines(); };
  assert.deepStrictEqual(await refused(() => findAll(h.root, (n) => n.dataset.backend === 'api')[0].fire('click')), ['', '', 'Backend not changed: refused: at the desktop', '']);
  assert.strictEqual(findAll(h.root, (n) => n.className === 'assistant-refusal')[0].textContent, '');
  assert.deepStrictEqual(await refused(() => findAll(h.root, (n) => n.dataset.value === 'off')[0].fire('click')), ['Acting not changed: refused: at the desktop', '', '', '']);
  assert.deepStrictEqual(await refused(() => findAll(h.root, (n) => n.dataset.model === 'claude-fable-5-2')[0].fire('click')), ['', 'Model not changed: refused: at the desktop', '', '']);
  h.one('assistant-phone-box').checked = true;
  assert.deepStrictEqual(await refused(() => h.one('assistant-phone-box').fire('change')), ['', '', '', 'Phone setting not changed: refused: at the desktop']);
  assert.deepStrictEqual(h.calls.filter((c) => c[0] === 'opAssistantSetConfig').map((c) => c[1]), [{ backend: 'api' }, { acting: 'off' }, { operatorModel: 'claude-fable-5-2' }, { phone: true }]);
  h.one('assistant-settings-btn').fire('click');
  h.one('assistant-settings-btn').fire('click');
  assert.deepStrictEqual([h.one('assistant-settings').hidden, lines()], [false, ['', '', '', '']]);
});

test('Settings opens the panel; the button, Escape and a click outside close it and give the button its focus back', async () => {
  const h = await mounted({ ...planState(), models: MODELS });
  const btn = h.one('assistant-settings-btn');
  const panel = h.one('assistant-settings');
  const closes = {
    button: () => btn.fire('click'),
    escape: () => h.doc.fire('keydown', { key: 'Escape' }),
    outside: () => h.doc.fire('mousedown', { target: h.one('assistant-input') }),
  };
  assert.strictEqual(panel.hidden, true);
  for (const [how, close] of Object.entries(closes)) {
    btn.fire('click');
    assert.deepStrictEqual([how, panel.hidden, btn.ariaExpanded, panel.focused], [how, false, 'true', true]);
    h.doc.fire('mousedown', { target: h.one('assistant-backend-line') });
    h.doc.fire('mousedown', { target: btn });
    h.doc.fire('keydown', { key: 'a' });
    assert.strictEqual(panel.hidden, false, `${how}: a click inside, on the button and another key leave it open`);
    btn.focused = false;
    close();
    assert.deepStrictEqual([how, panel.hidden, btn.ariaExpanded, btn.focused], [how, true, 'false', true]);
  }
  btn.focused = false;
  h.doc.fire('keydown', { key: 'Escape' });
  assert.strictEqual(btn.focused, false, 'Escape with the panel closed takes no focus');
});

test('a click outside that leaves nothing focused gives the button its focus on release', async () => {
  const h = await mounted(planState());
  const btn = h.one('assistant-settings-btn');
  h.c.openSettings();
  h.doc.fire('mousedown', { target: h.one('assistant-log') });
  btn.focused = false;
  h.doc.activeElement = h.one('assistant-input');
  h.doc.fire('mouseup');
  assert.strictEqual(btn.focused, false);
  h.doc.activeElement = h.doc.body;
  h.doc.fire('mouseup');
  assert.strictEqual(btn.focused, true);
});

test('openSettings shows the console with the panel open; hiding the console closes it; a disabled Assistant shows only Enable', async () => {
  const h = await mounted(planState());
  h.c.openSettings();
  assert.deepStrictEqual([h.c.isUp(), h.one('assistant-settings').hidden, h.c.isAvailable()], [true, false, true]);
  h.c.hide();
  assert.deepStrictEqual([h.c.isUp(), h.one('assistant-settings').hidden], [false, true]);
  const off = await mounted({ ...planState(), enabled: false });
  off.c.openSettings();
  assert.deepStrictEqual([off.c.isUp(), off.one('assistant-settings').hidden, off.one('assistant-enable').hidden], [true, true, false]);
  const none = await mounted({ ok: false, code: 'error' });
  assert.strictEqual(none.c.isAvailable(), false);
});

test('an Assistant disabled while the panel is open closes the panel', async () => {
  const state = planState();
  const h = await mounted(state);
  h.c.openSettings();
  await flush();
  assert.strictEqual(h.one('assistant-settings').hidden, false);
  state.enabled = false;
  h.c.onChanged({ entries: [], state: true });
  await flush();
  assert.strictEqual(h.one('assistant-settings').hidden, true);
});

test('Preferences has one Assistant row, hidden without a usable console, whose button closes Preferences and opens the panel', () => {
  const html = fs.readFileSync(path.join(REPO, 'renderer/index.html'), 'utf8');
  const row = /<div id="prefs-assistant-row" class="prefs-row" hidden>\n([\s\S]*?)<\/div>/.exec(html);
  assert.ok(row, 'ENTER: the row ships hidden');
  assert.strictEqual(html.match(/id="prefs-assistant-/g).length, 2);
  assert.doesNotMatch(row[1], /<input|<select/);
  const src = fs.readFileSync(path.join(REPO, 'renderer/renderer.js'), 'utf8');
  assert.match(src, /prefsAssistantRow\.hidden = !\(assistantConsole && assistantConsole\.isAvailable\(\)\);/);
  assert.match(src, /getElementById\('prefs-assistant-open'\)\.addEventListener\('click', \(\) => \{\n  closePrefs\(\);\n  assistantConsole\.openSettings\(\);\n\}\);/);
});

const offButtons = (h) => ['assistant-off-ask', 'assistant-off-yes', 'assistant-off-no', 'assistant-off-text'].map((c) => !h.one(c).hidden);

test('Turn off the Assistant asks first, says the scheduled checks stop too, and sends enabled false only on the second button', async () => {
  const state = planState();
  const h = await mounted(state, { opAssistantSetConfig: (patch) => { state.enabled = patch.enabled; return { ok: true, problems: [] }; } });
  const sent = () => h.calls.filter((c) => c[0] === 'opAssistantSetConfig').map((c) => c[1]);
  h.c.openSettings();
  assert.strictEqual(h.one('assistant-off-ask').textContent, 'Turn off the Assistant');
  assert.deepStrictEqual(offButtons(h), [true, false, false, false]);
  h.one('assistant-off-ask').fire('click');
  assert.deepStrictEqual(offButtons(h), [false, true, true, true]);
  assert.match(h.one('assistant-off-text').textContent, /the scheduled checks stop too/);
  h.one('assistant-off-no').fire('click');
  await flush();
  assert.deepStrictEqual([offButtons(h), sent()], [[true, false, false, false], []]);
  h.one('assistant-off-ask').fire('click');
  h.c.hide();
  h.c.openSettings();
  assert.deepStrictEqual(offButtons(h), [true, false, false, false], 'the question is not left open behind a closed panel');
  h.one('assistant-off-ask').fire('click');
  h.one('assistant-off-yes').fire('click');
  await flush();
  assert.deepStrictEqual(sent(), [{ enabled: false }]);
  assert.deepStrictEqual([h.one('assistant-settings').hidden, h.one('assistant-enable').hidden, h.one('assistant-needs-text').textContent], [true, false, 'The Assistant is disabled.']);
});

test('a refused turn-off is said in its own row; the web build has no such row', async () => {
  const h = await mounted(planState(), { opAssistantSetConfig: () => ({ ok: false, code: 'read-only', detail: 'another assistant service holds it' }) });
  h.c.openSettings();
  h.one('assistant-off-yes').fire('click');
  await flush();
  assert.strictEqual(findAll(h.one('assistant-off'), (n) => n.classes().has('assistant-refusal'))[0].textContent, 'Assistant not changed: read only: another assistant service holds it');
  const unsaved = await mounted(planState(), { opAssistantSetConfig: () => ({ ok: false, code: 'off-unsaved', detail: 'it is off now, but this could not be saved' }) });
  unsaved.c.openSettings();
  unsaved.one('assistant-off-yes').fire('click');
  await flush();
  assert.strictEqual(findAll(unsaved.one('assistant-off'), (n) => n.classes().has('assistant-refusal'))[0].textContent, 'Assistant: it is off now, but this could not be saved');
  const web = await mounted(planState(), {}, { web: true });
  assert.deepStrictEqual(findAll(web.root, (n) => /assistant-off/.test(n.className)), []);
});

test('the project picker sends the choice, shows the topic the service then reports, and says a refusal', async () => {
  const state = { ...planState(), current: 'front', scopes: [{ scope: 'clodex', count: 1 }, { scope: 'loose', count: 1 }] };
  const h = await mounted(state, {
    opAssistantSetCurrent: (topic) => {
      if (topic === 'gone') return { ok: false, code: 'unknown-thread', detail: 'there is no project or topic named "gone"' };
      state.current = topic;
      return { ok: true, current: topic };
    },
  });
  const sel = h.one('assistant-thread');
  const said = () => findAll(h.root, (n) => n.className === 'assistant-refusal')[0].textContent;
  const shown = () => sel.children.find((o) => o.value === sel.value).textContent;
  const pick = async (topic) => { sel.value = topic; sel.fire('change'); await flush(); return [shown(), said()]; };
  assert.strictEqual(shown(), 'General assistant');
  assert.deepStrictEqual(await pick('gone'), ['General assistant', 'Topic not changed: there is no project or topic named "gone"']);
  assert.deepStrictEqual(await pick('loose'), ['@loose', '']);
  state.current = 'clodex/core';
  h.c.onChanged({ entries: [], state: true });
  await flush();
  assert.strictEqual(shown(), '@clodex/core');
  assert.deepStrictEqual(h.calls.filter((c) => c[0] === 'opAssistantSetCurrent').map((c) => c[1]), ['gone', 'loose']);
});
