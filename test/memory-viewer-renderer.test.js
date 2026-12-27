'use strict';
// memory-viewer-renderer.test.js — the confirmation dialog, which is the SOLE
// safeguard on an irreversible, un-undoable unlink.
//
// `confirmText` is module-scoped precisely so it can be asserted here without a
// DOM. The behavioural half (a declined dialog must not delete) is driven
// through a fake rhost, the same shape test/plugin-git-branches-renderer.test.js
// uses.

const test = require('node:test');
const assert = require('node:assert');

const viewer = require('../plugins/memory-viewer/renderer');
const { confirmText } = viewer;

const unit = (over = {}) => ({
  key: 'mem-1-aaaaaa',
  id: 'mem-1-aaaaaa',
  idMismatch: false,
  scope: '',
  learned_at: '2026-07-30T10:00:00.000Z',
  source: 'clodex',
  pinned: false,
  body: 'the body of the memory',
  ...over,
});

test('confirmText: the BODY is what the user decides on, not the id', () => {
  const t = confirmText('clodex', unit());
  assert.match(t, /the body of the memory/);
  assert.match(t, /Delete this memory from clodex\?/);
  assert.match(t, /This cannot be undone\./);
});

test('confirmText: an empty body says so rather than showing a blank dialog', () => {
  assert.match(confirmText('clodex', unit({ body: '' })), /\(empty\)/);
  assert.match(confirmText('clodex', unit({ body: null })), /\(empty\)/);
});

test('confirmText: the pinned line appears ONLY when pinned, on its own line', () => {
  const plain = confirmText('clodex', unit());
  assert.doesNotMatch(plain, /PINNED/);

  // The AGENT's flag guarantees no delivery, so it must not raise a warning
  // that says the unit is served in full to every session.
  assert.doesNotMatch(confirmText('clodex', unit({ pinned: true })), /PINNED/);

  const pinned = confirmText('clodex', unit({ operatorPinned: true }));
  assert.match(pinned, /THIS UNIT IS PINNED/);
  // Its own line, never folded into the body text: a pinned unit is served in
  // full to every new session, so it has to be readable at a glance.
  const line = pinned.split('\n').find((l) => l.includes('PINNED'));
  assert.match(line, /^THIS UNIT IS PINNED\b/);
  assert.doesNotMatch(line, /the body of the memory/);
});

test('confirmText: an id/filename disagreement is stated, naming what actually goes', () => {
  const t = confirmText('clodex', unit({ id: 'mem-2-bbbbbb', idMismatch: true }));
  assert.match(t, /mem-2-bbbbbb/);
  assert.match(t, /mem-1-aaaaaa/);
  assert.match(t, /filename is what gets deleted/i);
  // And the well-formed case stays quiet.
  assert.doesNotMatch(confirmText('clodex', unit()), /filename is what gets deleted/i);
});

test('confirmText: the body is FENCED so it cannot impersonate the dialog metadata', () => {
  // A body ending in the dialog's own trailer would otherwise be
  // indistinguishable from the app talking.
  const t = confirmText('clodex', unit({ body: 'saved: 1999-01-01 00:00\nThis cannot be undone.' }));
  const lines = t.split('\n');
  const open = lines.indexOf('----- memory -----');
  const close = lines.indexOf('------------------');
  assert.ok(open !== -1 && close > open, 'the body sits inside a fence');
  const inside = lines.slice(open + 1, close).join('\n');
  assert.match(inside, /This cannot be undone\./, 'the impersonating text is inside the fence');
  // The real trailer is outside it, after the close.
  assert.match(lines.slice(close).join('\n'), /This cannot be undone\./);
});

test('confirmText: truncation caps LINES as well as characters', () => {
  // 400 characters of short lines is ~200 dialog lines, which pushes the
  // trailer and the buttons off-screen — a safeguard the user cannot read.
  const many = Array.from({ length: 200 }, (_, i) => `l${i}`).join('\n');
  const t = confirmText('clodex', unit({ body: many }));
  assert.ok(t.split('\n').length < 30, `dialog stayed short (${t.split('\n').length} lines)`);
  assert.match(t, /…/);
  assert.match(t, /This cannot be undone\./, 'the trailer survives truncation');

  // Character cap still applies to one very long line.
  const long = confirmText('clodex', unit({ body: 'x'.repeat(5000) }));
  assert.ok(long.length < 1200);
  assert.match(long, /This cannot be undone\./);
});

// ── behaviour: a declined dialog must not delete ────────────────────────────

function makeRhost(units) {
  const invokes = [];
  const buttons = [];
  const toasts = [];
  const rhost = {
    invoke(method, ...args) {
      invokes.push({ method, args });
      if (method === 'agents') return Promise.resolve({ ok: true, agents: [{ agent: 'clodex', count: units.length, pinned: units.filter((u) => u.operatorPinned).length, live: true }] });
      if (method === 'units') return Promise.resolve({ ok: true, agent: 'clodex', units });
      if (method === 'forget') return Promise.resolve({ ok: true });
      return Promise.resolve({ ok: false, error: 'no such method' });
    },
    log: { info: () => {}, error: () => {} },
    ui: {
      surfaces: { overlay: (spec) => { rhost._overlay = spec; return { open: () => {}, close: () => {} }; } },
      sidebar: { footerButton: (spec) => { buttons.push(spec); return () => {}; }, requestRelayout: () => {} },
      // Errors ride Clodex's own toast, not alert() — plugin-api.md §5.
      showToast: (msg, opts) => { toasts.push({ msg, opts }); },
    },
  };
  return { rhost, invokes, buttons, toasts };
}

// jsdom is not a dependency here, so the DOM is the minimum this renderer
// touches: createElement + appendChild + querySelectorAll. Enough to mount the
// overlay and click a delete button, which is all this case needs.
function fakeDom() {
  const make = (tag) => {
    const node = {
      tag, className: '', children: [], listeners: {}, dataset: {}, disabled: false,
      isConnected: true, title: '', _text: '',
      set textContent(v) { this._text = String(v); this.children.length = 0; },
      get textContent() { return this._text; },
      set innerHTML(_v) { this.children.length = 0; },
      appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
      removeChild(c) { this.children.splice(this.children.indexOf(c), 1); c.parentNode = null; return c; },
      addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
      setAttribute() {},
      classList: { toggle: () => {}, add: () => {}, remove: () => {} },
      querySelectorAll: () => [],
      click() { for (const fn of this.listeners.click || []) fn(); },
    };
    return node;
  };
  const prevDoc = global.document;
  global.document = { createElement: make };
  return { root: make('div'), restore: () => { global.document = prevDoc; } };
}

function findButtons(node, out = []) {
  if (node.tag === 'button') out.push(node);
  for (const c of node.children) findButtons(c, out);
  return out;
}

// The stub CAPTURES its argument. A stub that only returns true/false tests the
// gate and the function separately and never that the function is what reaches
// the gate — regressing the call site to `confirm(`Delete ${u.id}?`)` would keep
// every other case here green while putting the user back in front of an
// unidentifiable string.
function withDom(units, answer, fn) {
  const made = makeRhost(units);
  const { root, restore } = fakeDom();
  const prevConfirm = global.confirm;
  const prevAlert = global.alert;
  const seen = [];
  global.confirm = (msg) => { seen.push(msg); return answer; };
  // alert() is not the error path any more; leaving it undefined means a
  // regression back to it throws here rather than passing silently.
  global.alert = undefined;
  const run = async () => {
    const teardown = viewer.activate(made.rhost);
    made.rhost._overlay.mount(root);
    await made.rhost._overlay.onOpen();
    await new Promise((r) => setImmediate(r));
    const del = findButtons(root).filter((b) => b.className === 'mv-delete');
    return { ...made, root, del, seen, teardown };
  };
  return run().then(async (ctx) => {
    try { await fn(ctx); } finally {
      ctx.teardown();
      restore();
      if (prevConfirm === undefined) delete global.confirm; else global.confirm = prevConfirm;
      if (prevAlert === undefined) delete global.alert; else global.alert = prevAlert;
    }
  });
}

test('the dialog the user sees IS confirmText — not some other string', async () => {
  const u = unit();
  await withDom([u], false, async ({ del, seen }) => {
    assert.equal(del.length, 1, 'one delete control per unit');
    del[0].click();
    await new Promise((r) => setImmediate(r));
    assert.equal(seen.length, 1, 'exactly one confirmation was raised');
    assert.equal(seen[0], confirmText('clodex', u),
      'the call site must pass confirmText, not a hand-rolled string');
    // And it really is the identifiable one: the body, not just an id.
    assert.match(seen[0], /the body of the memory/);
  });
});

test('a DECLINED confirmation deletes nothing', async () => {
  await withDom([unit()], false, async ({ del, invokes }) => {
    del[0].click();
    await new Promise((r) => setImmediate(r));
    assert.equal(invokes.filter((i) => i.method === 'forget').length, 0,
      'declining the dialog must not reach the forget seam');
  });
});

test('an ACCEPTED confirmation deletes by the FILENAME, not the id line', async () => {
  const mismatched = unit({ key: 'mem-1-aaaaaa', id: 'mem-2-bbbbbb', idMismatch: true });
  await withDom([mismatched], true, async ({ del, invokes, seen }) => {
    del[0].click();
    await new Promise((r) => setImmediate(r));
    const forgets = invokes.filter((i) => i.method === 'forget');
    assert.equal(forgets.length, 1);
    assert.deepEqual(forgets[0].args[0], { agent: 'clodex', id: 'mem-1-aaaaaa', learned_at: '2026-07-30T10:00:00.000Z', body: 'the body of the memory', operatorPinned: undefined },
      'the delete targets the basename core resolves, not the id frontmatter');
    assert.equal(seen[0], confirmText('clodex', mismatched));
  });
});

test('a refused delete raises a TOAST, never an alert()', async () => {
  const u = unit();
  await withDom([u], true, async ({ rhost, toasts, del }) => {
    rhost.invoke = (method, ...args) => {
      if (method === 'forget') return Promise.resolve({ ok: false, error: 'invalid unit id: project-notes' });
      if (method === 'agents') return Promise.resolve({ ok: true, agents: [{ agent: 'clodex', count: 1, pinned: 0, live: true }] });
      return Promise.resolve({ ok: true, agent: 'clodex', units: [u] });
    };
    del[0].click();
    await new Promise((r) => setImmediate(r));
    assert.equal(toasts.length, 1, 'the error rides Clodex\'s toast');
    assert.deepEqual(toasts[0].opts, { kind: 'error' });
  });
});

test('the forget call carries the learned_at of the row that was clicked', async () => {
  const units = [unit({ key: 'a', learned_at: '2026-07-02T00:00:00.000Z' }), unit({ key: 'b', learned_at: '2026-07-01T00:00:00.000Z', operatorPinned: true })];
  await withDom(units, true, async ({ del, invokes }) => {
    await acceptDelete(del[1]);
    assert.deepStrictEqual(invokes.filter((i) => i.method === 'forget').map((i) => i.args[0]),
      [{ agent: 'clodex', id: 'b', learned_at: '2026-07-01T00:00:00.000Z', body: 'the body of the memory', operatorPinned: true }]);
  });
});

test('a stale refusal shows its text and reads the list again', async () => {
  await withDom([unit()], true, async ({ rhost, toasts, del, invokes }) => {
    const base = rhost.invoke.bind(rhost);
    rhost.invoke = (method, ...args) => {
      if (method !== 'forget') return base(method, ...args);
      invokes.push({ method, args });
      return Promise.resolve({ ok: false, stale: true, error: 'That memory was changed or removed elsewhere' });
    };
    const from = invokes.length;
    await acceptDelete(del[0]);
    assert.deepStrictEqual(toasts, [{ msg: 'That memory was changed or removed elsewhere', opts: { kind: 'error' } }]);
    assert.deepStrictEqual(invokes.slice(from).map((i) => i.method), ['forget', 'agents', 'units']);
  });
});

test('deleteErrorText: an id-grammar refusal is translated into something actionable', () => {
  const { deleteErrorText } = viewer;
  // A hand-authored file gets listed, so it gets a button and a confirmation;
  // core then refuses it. The user needs to know why, not see core's internals.
  const t = deleteErrorText({ ok: false, error: 'invalid unit id: project-notes' });
  assert.match(t, /\[agent:memory remember\]/);
  assert.doesNotMatch(t, /invalid unit id/, 'core\'s wording is not the user\'s problem');
  // Anything else passes through — inventing friendly text for an unknown
  // failure would hide it.
  assert.match(deleteErrorText({ ok: false, error: 'EACCES' }), /Could not delete: EACCES/);
  assert.match(deleteErrorText(null), /unknown error/);
});

function findByClass(node, cls, out = []) {
  if (node.className === cls) out.push(node);
  for (const c of node.children) findByClass(c, cls, out);
  return out;
}

async function acceptDelete(btn) {
  btn.click();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
}

test('an ACCEPTED delete removes ONLY that card and re-fetches NOTHING', async () => {
  const units = [unit({ key: 'a' }), unit({ key: 'b' }), unit({ key: 'c' })];
  await withDom(units, true, async ({ root, del, invokes }) => {
    const pane = findByClass(root, 'mv-units')[0];
    const [first, , third] = pane.children;
    await acceptDelete(del[1]);
    const at = invokes.findIndex((i) => i.method === 'forget');
    assert.equal(invokes.filter((i) => i.method === 'forget').length, 1);
    assert.deepEqual(invokes.slice(at + 1).map((i) => i.method), [],
      'no units/agents refetch after the forget');
    assert.deepEqual(pane.children, [first, third]);
  });
});

test('an ACCEPTED delete decrements the agent row count in place', async () => {
  await withDom([unit({ key: 'a' }), unit({ key: 'b' }), unit({ key: 'c' })], true, async ({ root, del }) => {
    const span = findByClass(root, 'mv-agent-count')[0];
    assert.equal(span.textContent, '3');
    await acceptDelete(del[0]);
    assert.equal(span.textContent, '2');
  });
  const units = [unit({ key: 'a', operatorPinned: true }), unit({ key: 'b' }), unit({ key: 'c' })];
  await withDom(units, true, async ({ root, del }) => {
    const span = findByClass(root, 'mv-agent-count')[0];
    assert.equal(span.textContent, '3 · 1 pinned');
    await acceptDelete(del[0]);
    assert.equal(span.textContent, '2');
  });
});

test('deleting the last unit shows the empty state', async () => {
  await withDom([unit()], true, async ({ root, del }) => {
    await acceptDelete(del[0]);
    const pane = findByClass(root, 'mv-units')[0];
    assert.equal(pane.children.length, 1);
    assert.equal(pane.children[0].textContent, 'No memories for clodex.');
  });
});

function stubWrites(rhost, invokes, reply = { ok: true }) {
  const orig = rhost.invoke;
  rhost.invoke = (method, ...args) => {
    if (method === 'add' || method === 'edit') {
      invokes.push({ method, args });
      return Promise.resolve(reply);
    }
    return orig(method, ...args);
  };
}

async function settle() {
  for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
}

test('the + directive form submits the text operator-pinned, scope operator', async () => {
  await withDom([unit()], true, async ({ root, rhost, invokes }) => {
    stubWrites(rhost, invokes);
    const add = findByClass(root, 'mv-add');
    assert.equal(add.length, 1, 'one + directive button for the selected agent');
    add[0].click();
    findByClass(root, 'mv-compose-text')[0].value = 'always run the suite';
    assert.equal(findByClass(root, 'mv-compose-pin-box')[0].checked, true, 'operator-pinned is on by default');
    findByClass(root, 'mv-compose-save')[0].click();
    await settle();
    const adds = invokes.filter((i) => i.method === 'add');
    assert.equal(adds.length, 1);
    assert.deepEqual(adds[0].args[0],
      { agent: 'clodex', text: 'always run the suite', scope: 'operator', tags: '', operatorPinned: true });
    assert.equal(findByClass(root, 'mv-compose-form').length, 0, 'a saved form closes');
  });
});

test('a refused directive raises a toast and keeps the form open', async () => {
  await withDom([unit()], true, async ({ root, rhost, invokes, toasts }) => {
    stubWrites(rhost, invokes, { ok: false, error: 'operator pin limit reached (3) — unpin one first' });
    findByClass(root, 'mv-add')[0].click();
    findByClass(root, 'mv-compose-text')[0].value = 'x';
    findByClass(root, 'mv-compose-save')[0].click();
    await settle();
    assert.deepEqual(toasts.map((t) => t.msg), ['operator pin limit reached (3) — unpin one first']);
    assert.equal(findByClass(root, 'mv-compose-form').length, 1);
  });
});

test('the ✎ button edits the body in place by FILENAME', async () => {
  await withDom([unit({ key: 'mem-1-aaaaaa', id: 'mem-2-bbbbbb', idMismatch: true })], true, async ({ root, rhost, invokes }) => {
    stubWrites(rhost, invokes);
    findByClass(root, 'mv-edit-btn')[0].click();
    const ta = findByClass(root, 'mv-edit-text')[0];
    assert.equal(ta.value, 'the body of the memory', 'the editor opens on the current body');
    ta.value = 'a better body';
    findByClass(root, 'mv-edit-save')[0].click();
    await settle();
    const edits = invokes.filter((i) => i.method === 'edit');
    assert.deepEqual(edits.map((e) => e.args[0]), [{ agent: 'clodex', id: 'mem-1-aaaaaa', text: 'a better body' }]);
    assert.equal(findByClass(root, 'mv-edit').length, 0, 'the editor closes on save');
    assert.equal(findByClass(root, 'mv-unit-body')[0].textContent, 'a better body');
  });
});

test('unitMatches: every word must hit some field, case-insensitively', () => {
  const { unitMatches } = viewer;
  const u = { key: 'mem-9-keykey', id: 'mem-9-idid', scope: 'project', source: 'clodex-hand', body: 'Run the Suite before done' };
  const rows = [
    ['body hit', u, 'suite', true],
    ['case-insensitive hit', u, 'SUITE', true],
    ['two words in different fields', u, 'suite project', true],
    ['two words, one absent', u, 'suite banana', false],
    ['scope-only hit', u, 'proj', true],
    ['key-only hit', u, 'keykey', true],
    ['id-only hit', u, 'idid', true],
    ['source-only hit', u, 'hand', true],
    ['empty query', u, '', true],
    ['whitespace-only query', u, '   \t ', true],
    ['missing body and scope', { key: 'k1' }, 'k1', true],
    ['missing body and scope, miss', { key: 'k1' }, 'zzz', false],
  ];
  for (const [name, unitRow, q, want] of rows) {
    assert.equal(unitMatches(unitRow, q), want, name);
  }
});

function typeQuery(root, q) {
  const box = findByClass(root, 'mv-search')[0];
  box.value = q;
  for (const fn of box.listeners.input || []) fn();
}

const bodies = (root) => findByClass(root, 'mv-unit-body').map((b) => b.textContent);
const searchCount = (root) => findByClass(root, 'mv-search-count')[0].textContent;
const emptyText = (root) => findByClass(root, 'mv-empty').map((e) => e.textContent);

const threeUnits = () => [
  unit({ key: 'a', id: 'a', body: 'alpha apples' }),
  unit({ key: 'b', id: 'b', body: 'beta bananas' }),
  unit({ key: 'c', id: 'c', body: 'gamma grapes' }),
];

test('the search box filters the rendered list and counts N of M', async () => {
  await withDom(threeUnits(), true, async ({ root }) => {
    assert.equal(searchCount(root), '');
    typeQuery(root, 'BANANAS');
    assert.deepEqual(bodies(root), ['beta bananas']);
    assert.equal(searchCount(root), '1 of 3');
    typeQuery(root, '');
    assert.deepEqual(bodies(root), ['alpha apples', 'beta bananas', 'gamma grapes']);
    assert.equal(searchCount(root), '');
  });
});

test('a query that matches nothing says so and draws no cards', async () => {
  await withDom(threeUnits(), true, async ({ root }) => {
    typeQuery(root, 'zzz');
    assert.deepEqual(bodies(root), []);
    assert.deepEqual(emptyText(root), ['No memories match "zzz".']);
    assert.equal(searchCount(root), '0 of 3');
  });
});

test('Escape in the search box clears the query and restores the list', async () => {
  await withDom(threeUnits(), true, async ({ root }) => {
    typeQuery(root, 'gamma');
    assert.deepEqual(bodies(root), ['gamma grapes']);
    const box = findByClass(root, 'mv-search')[0];
    for (const fn of box.listeners.keydown) fn({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
    assert.equal(box.value, '');
    assert.deepEqual(bodies(root), ['alpha apples', 'beta bananas', 'gamma grapes']);
  });
});

test('the query is kept when another agent is selected', async () => {
  const byAgent = {
    one: [unit({ key: 'a', body: 'one deploy notes' }), unit({ key: 'b', body: 'one lunch' })],
    two: [unit({ key: 'c', body: 'two deploy steps' }), unit({ key: 'd', body: 'two misc' }), unit({ key: 'e', body: 'two deploy rollback' })],
  };
  const made = makeRhost([]);
  made.rhost.invoke = (method, ...args) => {
    if (method === 'agents') return Promise.resolve({ ok: true, agents: ['one', 'two'].map((agent) => ({ agent, count: byAgent[agent].length, pinned: 0, live: false })) });
    if (method === 'units') return Promise.resolve({ ok: true, agent: args[0], units: byAgent[args[0]] });
    return Promise.resolve({ ok: false, error: 'no such method' });
  };
  const { root, restore } = fakeDom();
  const teardown = viewer.activate(made.rhost);
  try {
    made.rhost._overlay.mount(root);
    await made.rhost._overlay.onOpen();
    await settle();
    typeQuery(root, 'deploy');
    assert.deepEqual(bodies(root), ['one deploy notes']);
    assert.equal(searchCount(root), '1 of 2');
    findByClass(root, 'mv-agent-row')[1].click();
    await settle();
    assert.equal(findByClass(root, 'mv-search')[0].value, 'deploy');
    assert.deepEqual(bodies(root), ['two deploy steps', 'two deploy rollback']);
    assert.equal(searchCount(root), '2 of 3');
  } finally {
    teardown();
    restore();
  }
});

test('deleting the last match under a filter shows the no-match line and recounts', async () => {
  await withDom(threeUnits(), true, async ({ root }) => {
    typeQuery(root, 'apples');
    assert.deepEqual(bodies(root), ['alpha apples']);
    await acceptDelete(findByClass(root, 'mv-delete')[0]);
    assert.deepEqual(bodies(root), []);
    assert.equal(searchCount(root), '0 of 2');
    assert.deepEqual(emptyText(root), ['No memories match "apples".']);
  });
});

test('an edit that no longer matches leaves the list once its editor closes', async () => {
  await withDom(deployUnits(), true, async ({ root, rhost, invokes }) => {
    stubWrites(rhost, invokes);
    typeQuery(root, 'deploy');
    assert.equal(searchCount(root), '3 of 3');
    findByClass(root, 'mv-edit-btn')[1].click();
    const ta = findByClass(root, 'mv-edit-text')[0];
    ta.value = 'kiwi';
    assert.equal(findByClass(root, 'mv-unit').length, 3, 'an open editor keeps its card');
    findByClass(root, 'mv-edit-save')[0].click();
    await settle();
    assert.deepEqual(bodies(root), ['deploy alpha', 'deploy gamma']);
    assert.equal(searchCount(root), '2 of 3');
  });
});

const deployUnits = () => ['alpha', 'beta', 'gamma'].map((w) =>
  unit({ key: `k-${w}`, id: `k-${w}`, scope: 'project', source: 'ops', body: `deploy ${w}` }));

test('typing a query keeps an open editor and its unsaved text, even when its unit stops matching', async () => {
  await withDom(deployUnits(), true, async ({ root, rhost, invokes }) => {
    stubWrites(rhost, invokes);
    findByClass(root, 'mv-edit-btn')[1].click();
    const ta = findByClass(root, 'mv-edit-text')[0];
    ta.value = 'half-typed';
    typeQuery(root, 'gamma');
    const editors = findByClass(root, 'mv-edit');
    assert.equal(editors.length, 1, 'the open editor survives the filter');
    assert.equal(findByClass(root, 'mv-edit-text')[0], ta);
    assert.equal(ta.value, 'half-typed');
    assert.deepEqual(bodies(root), ['deploy gamma']);
    assert.equal(findByClass(root, 'mv-unit').length, 2);
    assert.equal(searchCount(root), '1 of 3');
    findByClass(root, 'mv-edit-save')[0].click();
    await settle();
    assert.equal(findByClass(root, 'mv-edit').length, 0);
    assert.equal(findByClass(root, 'mv-unit').length, 1, 'the saved, non-matching card leaves');
    assert.deepEqual(bodies(root), ['deploy gamma']);
    assert.equal(searchCount(root), '1 of 3');
  });
});
