'use strict';
// tickets-viewer-renderer.test.js — the board's RENDERING decisions.
//
// The one this file exists for: a board that failed to load and a board with
// nothing on it must not paint the same. That is asserted behaviourally, by
// mounting the overlay against a fake rhost that answers `{ok:false}` and
// checking the DOM says so — a test that only checked the engine's return value
// would pass for a renderer that quietly showed "No open tickets." either way.
//
// jsdom is not a dependency, so the DOM here is the minimum this renderer
// touches, the same shape memory-viewer-renderer.test.js uses.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const viewer = require('../plugins/tickets-viewer/renderer');
const { humanizeAge, ageLine, hitAgeText, summaryText, pendingRoundWord } = viewer;

const HOUR = 60 * 60 * 1000;

// ── the pure pieces ─────────────────────────────────────────────────────────

test('humanizeAge matches core\'s, so the board and [agent:task list] agree', () => {
  // These are core's own roundings (session-manager's humanizeAge). Two
  // different roundings of one age read as two different ages.
  assert.equal(humanizeAge(0), '0s');
  assert.equal(humanizeAge(45 * 1000), '45s');
  assert.equal(humanizeAge(90 * 1000), '2m');
  assert.equal(humanizeAge(45 * 60 * 1000), '45m');
  assert.equal(humanizeAge(5 * HOUR), '5h');
  assert.equal(humanizeAge(50 * HOUR), '2d');
  assert.equal(humanizeAge(-5), '0s', 'a clock that went backwards is not a negative age');
});

test('ageLine shows how long it has been OPEN and how long it has been QUIET', () => {
  // One number cannot distinguish a long job from an abandoned one, which is
  // the whole reason this board sorts the way it does.
  const line = ageLine({ ageMs: 5 * HOUR, quietMs: 30 * 60 * 1000 });
  assert.match(line, /open 5h/);
  assert.match(line, /quiet 30m/);
});

test('ageLine states an unknown age instead of rendering a blank', () => {
  const line = ageLine({ ageMs: null, quietMs: null });
  assert.match(line, /unknown/);
  assert.doesNotMatch(line, /NaN|undefined|null/);
});

test('summaryText omits a zero rather than printing it', () => {
  // A trailer of zeroes trains the eye to skip the line where the non-zero ones
  // appear.
  assert.equal(summaryText({ done: 0, cancelled: 0, unknownState: 0, malformed: 0 }), '');
  assert.equal(summaryText({ done: 3, cancelled: 0, unknownState: 0, malformed: 0 }), '3 done');
  const full = summaryText({ done: 3, cancelled: 2, unknownState: 1, malformed: 4 });
  assert.match(full, /3 done/);
  assert.match(full, /2 cancelled/);
  assert.match(full, /1 in an unrecognised state/);
  assert.match(full, /4 unreadable record/);
});

// ── the DOM harness ─────────────────────────────────────────────────────────

function fakeDom() {
  const make = (tag) => {
    const node = {
      tag, className: '', children: [], listeners: {}, dataset: {},
      isConnected: true, title: '', _text: '',
      set textContent(v) { this._text = String(v); this.children.length = 0; },
      get textContent() { return this._text; },
      // A non-EMPTY assignment is modelled, crudely, as what a browser would do
      // with it: markup becomes elements. Without that, an innerHTML
      // implementation would be indistinguishable from a textContent one here
      // and the "never became an element" assertion would have nothing to fail
      // against. Empty clears the text too — a pane the renderer wiped must not
      // keep reporting content through textOf.
      //
      // _text keeps the RAW string, tags and all, deliberately: the
      // doesNotMatch assertions below (t-stale, `0 open`, "Could not read")
      // stay sensitive precisely because nothing here strips markup out of it.
      // Stripping for browser parity would blunt three live assertions to
      // sharpen none.
      set innerHTML(v) {
        const doc = global.document;
        const held = !!(doc && doc.activeElement && doc.activeElement !== this && this.contains(doc.activeElement));
        for (const c of this.children) { c._detachCount += 1; c.parentNode = null; }
        this.children.length = 0;
        const s = v == null ? '' : String(v);
        this._text = s;
        if (!s) {
          for (let x = this; x; x = x.parentNode) x.scrollTop = 0;
          if (held) doc.activeElement = doc.body;
          return;
        }
        for (const m of s.matchAll(/<([a-zA-Z][a-zA-Z0-9]*)/g)) this.children.push(make(m[1].toLowerCase()));
      },
      _detachCount: 0,
      scrollTop: 0,
      appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
      removeChild(c) {
        const i = this.children.indexOf(c);
        // Throws like the real DOM: a renderer removing a node it does not own
        // is a bug, and a silent no-op here would hide it.
        if (i < 0) throw new Error('removeChild: node is not a child of this node');
        this.children.splice(i, 1);
        c.parentNode = null;
        return c;
      },
      // The editor panel is PREPENDED, so the harness has to model insertion
      // position — appending it instead would still satisfy every text
      // assertion while putting the panel below the fold on a long board.
      insertBefore(c, ref) {
        const i = ref ? this.children.indexOf(ref) : -1;
        if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
        c.parentNode = this;
        return c;
      },
      get firstChild() { return this.children[0] || null; },
      matches(sel) { return String(sel).split(',').map((x) => x.trim()).includes(this.tag); },
      contains(n) {
        for (let x = n; x; x = x.parentNode) if (x === this) return true;
        return false;
      },
      // Form-control state the CRUD surface reads back. `value` is a plain
      // field: the renderer writes it (seeding the editor with an existing
      // spec) and reads it (on submit), and a test drives an edit by setting it.
      value: '',
      placeholder: '',
      parentNode: null,
      focus() { global.document.activeElement = this; },
      addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
      setAttribute() {},
      classList: { toggle: () => {}, add: () => {}, remove: () => {} },
      querySelectorAll: () => [],
      // Bare tag selectors only — the one question asked of it is whether a tag
      // in agent-authored text ever became a node.
      querySelector(sel) {
        const key = /^\[data-tv-focus="(.*)"\]$/.exec(sel);
        for (const c of this.children) {
          if (key ? c.dataset.tvFocus === key[1] : c.tag === sel) return c;
          const hit = c.querySelector(sel);
          if (hit) return hit;
        }
        return null;
      },
      click() { for (const fn of this.listeners.click || []) fn(); },
      // A <select> fires `change`, not `click`. Modelled as its own dispatch so
      // a test drives the assign control the way the operator does — pick a
      // value, then fire — rather than by reaching for the handler directly.
      change(v) {
        if (v !== undefined) this.value = v;
        for (const fn of this.listeners.change || []) fn();
      },
      input(v) {
        if (v !== undefined) this.value = v;
        for (const fn of this.listeners.input || []) fn();
      },
    };
    return node;
  };
  const prevDoc = global.document;
  global.document = { createElement: make, body: make('body') };
  return { root: make('div'), restore: () => { global.document = prevDoc; } };
}

// Every node in the tree whose className contains `cls`.
function allByClass(root, cls, out = []) {
  if (String(root.className).split(/\s+/).includes(cls)) out.push(root);
  for (const c of root.children) allByClass(c, cls, out);
  return out;
}

// The first button whose visible label is exactly `label`. Buttons are found by
// what the operator reads, not by class, so a relabelled control fails loudly
// here instead of silently going untested.
function buttonLabelled(root, label) {
  const hit = [];
  (function walk(n) {
    if (n.tag === 'button' && n.textContent === label) hit.push(n);
    n.children.forEach(walk);
  })(root);
  return hit[0] || null;
}

// window.confirm, stubbed. Returns `answer` and records what it was asked, so a
// destructive action can be tested BOTH ways — confirmed and declined — and the
// decline case can assert nothing was invoked.
function withConfirm(answer, fn) {
  const prev = global.confirm;
  const asked = [];
  global.confirm = (msg) => { asked.push(String(msg)); return answer; };
  return Promise.resolve()
    .then(() => fn(asked))
    .finally(() => { if (prev === undefined) delete global.confirm; else global.confirm = prev; });
}

// All text in the tree, and every class present. The assertions below are about
// what the user can SEE and how it is marked, not about tree shape.
function textOf(node, out = []) {
  if (node._text) out.push(node._text);
  for (const c of node.children) textOf(c, out);
  return out;
}

function classesOf(node, out = []) {
  if (node.className) out.push(...String(node.className).split(/\s+/));
  for (const c of node.children) classesOf(c, out);
  return out;
}

function shaped(id, over = {}) {
  const base = {
    id, title: `title ${id}`, spec: `spec of ${id}`, state: 'open', assignee: 'hand', taskDir: '',
    role: '',
    opener: 'lead', closedBy: '', openedAt: 1, closedAt: null, lastActivityAt: 1,
    ageMs: HOUR, quietMs: HOUR, nudged: false, stalled: false, backlog: false,
    // Empty strings, matching what the engine emits for a ticket carrying
    // neither stamp — so the merge cases below are the only rows that differ
    // from an ordinary one, and an accidental mark elsewhere fails there.
    mergeWaiting: '', mergeError: '', boxHold: '', cost: null, ...over,
  };
  // Derived AFTER the overrides, mirroring the engine (`role || assignee`), so a
  // case that overrides `assignee` alone — the unassigned row, every pre-t295
  // fixture — does not silently keep a stale display name from the default.
  return { shownFor: base.role || base.assignee, ...base };
}

function boardRes(over = {}) {
  return {
    ok: true, project: 'proj-1234abcd', root: '/proj/alpha', team: 'alpha',
    now: Date.now(), stallMs: 30 * 60 * 1000, warning: '',
    open: [], recent: [],
    counts: { open: 0, backlog: 0, done: 0, cancelled: 0, recentOver: 0, recentWindowMs: 24 * HOUR, unknownState: 0, malformed: 0 },
    ...over,
  };
}

// One project row, in the shape `projects` answers with. The left pane lists
// PROJECTS since t304 — the board belongs to the project, and a team is one
// optional name for it.
function projectRow(over = {}) {
  return { key: 'proj-1234abcd', leaf: 'proj', root: '/proj/alpha', team: 'alpha', open: 0, stalled: 0, backlog: 0, parked: 0, warning: '', ...over };
}

function projectsRes(rows) {
  return { ok: true, projects: rows === undefined ? [projectRow()] : rows };
}

// `answers` maps a method to its response, so each case declares exactly what
// the engine said and the assertions are about what the renderer did with it.
// Every invocation is RECORDED: a mutating case asserts what the renderer asked
// the engine to do, which is the only thing this half can be responsible for.
function withDom(answers, fn, opts = {}) {
  const { root, restore } = fakeDom();
  const logged = [];
  const toasts = [];
  const calls = [];
  const rhost = {
    invoke(method, arg) {
      calls.push({ method, arg });
      // Defaults so every case does not have to restate the two reads it does
      // not care about. A case that DOES care overrides them.
      const a = Object.prototype.hasOwnProperty.call(answers, method)
        ? answers[method]
        : ({
          projects: projectsRes(),
          sessions: { ok: true, sessions: [] },
          // A project with no team: the ordinary case, and the one that must
          // render no cost line at all rather than a zero.
          teamCost: { ok: true, team: '', usd: null, counts: null, since: null },
        })[method];
      return Promise.resolve(typeof a === 'function' ? a(arg) : a);
    },
    log: { info: () => {}, error: (...m) => logged.push(m) },
    ui: {
      surfaces: { pane: (spec) => { rhost._pane = spec; return rhost._paneApi; } },
      sidebar: { footerButton: (spec) => { rhost._button = spec; return () => {}; }, requestRelayout: () => {} },
      showToast: (msg, opts) => toasts.push({ msg: String(msg), kind: opts && opts.kind }),
    },
    _paneApi: { hides: 0, hide() { this.hides += 1; } },
    _intervals: new Map(),
    _nextInterval: 1,
    setInterval(fn, ms) { const h = rhost._nextInterval++; rhost._intervals.set(h, { fn, ms }); return h; },
    clearInterval(h) { rhost._intervals.delete(h); },
    _calls: calls,
    _toasts: toasts,
  };
  if (opts.sessions) rhost.sessions = opts.sessions;
  const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
  const run = async () => {
    const teardown = viewer.activate(rhost);
    rhost._pane.mount(root);
    await rhost._pane.onShow();
    // The mount's refresh is fire-and-forget; let its promise chain settle.
    await settle();
    return { rhost, root, teardown, logged, toasts, calls, settle };
  };
  return run().then(async (ctx) => {
    try { await fn(ctx); } finally { ctx.teardown(); restore(); }
  });
}

// ── empty is not broken, on screen ──────────────────────────────────────────

test('a board that FAILED to load does not paint like an empty one', async () => {
  const failed = [];
  const empty = [];
  await withDom({
    projects: projectsRes(),
    board: { ok: false, error: 'tickets.json is not valid JSON' },
  }, ({ root }) => { failed.push(textOf(root).join('\n'), classesOf(root).join(' ')); });

  await withDom({
    projects: projectsRes(),
    board: boardRes(),
  }, ({ root }) => { empty.push(textOf(root).join('\n'), classesOf(root).join(' ')); });

  // The failure names itself, in words a user can act on.
  assert.match(failed[0], /Could not read/);
  assert.match(failed[0], /not valid JSON/, 'the engine\'s reason reaches the screen');
  // And is marked as an error, not as emptiness — .tv-error is styled in red,
  // .tv-empty is dimmed grey.
  assert.match(failed[1], /tv-error/);

  // The empty board says nothing is open and is NOT marked as an error.
  assert.match(empty[0], /No open tickets/);
  assert.doesNotMatch(empty[1], /tv-error/);
  assert.doesNotMatch(empty[0], /Could not read/);
});

test('an unreadable PROJECTS list does not paint like "no projects yet"', async () => {
  const failed = [];
  await withDom({ projects: { ok: false, error: 'could not read /x/projects (EACCES)' }, board: boardRes() },
    ({ root }) => { failed.push(textOf(root).join('\n'), classesOf(root).join(' ')); });
  assert.match(failed[0], /Could not read the projects directory/);
  assert.match(failed[0], /EACCES/);
  assert.match(failed[1], /tv-error/);

  const none = [];
  await withDom({ projects: { ok: true, projects: [] }, board: boardRes() },
    ({ root }) => { none.push(textOf(root).join('\n'), classesOf(root).join(' ')); });
  assert.match(none[0], /No projects yet/);
  assert.doesNotMatch(none[1], /tv-error/);
  // The empty state must not blame a missing TEAM: a board with no team is the
  // ordinary solo case since t304, and telling the operator to create one would
  // send them after the wrong thing.
  assert.doesNotMatch(none[0], /team/i, 'no team is a normal state, not the reason the list is empty');
});

test('an invoke that throws is a stated failure, never an empty board', async () => {
  // The transport dying is a third way to get nothing back, and it must land in
  // the same place as an {ok:false} rather than falling through to a blank.
  await withDom({
    projects: () => { throw new Error('channel is gone'); },
    board: boardRes(),
  }, ({ root }) => {
    const text = textOf(root).join('\n');
    assert.match(text, /Could not read the projects directory/);
    assert.match(classesOf(root).join(' '), /tv-error/);
  });
});

test('a project whose registry is broken shows an error marker, never a count', async () => {
  await withDom({
    projects: projectsRes([projectRow({ key: 'broken-1234abcd', open: undefined, error: 'tickets.json is not valid JSON' })]),
    board: { ok: false, error: 'tickets.json is not valid JSON' },
  }, ({ root }) => {
    const text = textOf(root).join('\n');
    // `0 open` beside a project that could not be read is the false green.
    assert.doesNotMatch(text, /0 open/);
    assert.match(classesOf(root).join(' '), /tv-team-error/);
  });
});

// ── what the board is for ───────────────────────────────────────────────────

// Core re-pins `assignee` to a concrete seat at delivery; both boards render the
// filed ROLE. A viewer rendering the pin raw names a seat for the ticket the
// others call `hand`.
test('a re-pinned row renders the ROLE, so the viewer and the two boards name the same thing', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({
      open: [shaped('t1', { assignee: 'team-hand-9', role: 'hand', shownFor: 'hand' })],
      counts: { ...boardRes().counts, open: 1 },
    }),
  }, ({ root }) => {
    const cells = textOf(root);
    // Exact element text, not a match against the joined tree: `/\bhand\b/` also
    // hits INSIDE `team-hand-9` (a hyphen is a word boundary), so a regex guard
    // here would pass on the very pin the assertion below forbids and the whole
    // property would ride on that `doesNotMatch` alone.
    assert.ok(cells.includes('hand'), 'ENTER: the row rendered its assignee cell as the role');
    assert.doesNotMatch(cells.join('\n'), /team-hand-9/,
      'the seat pin must not surface — the board and the exec leaf both show the role');
  });
});

test('the open list renders id, title, assignee, ages and artifact path', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({
      open: [shaped('t7', { title: 'do the thing', assignee: 'hand', taskDir: 'tasks/do-the-thing', ageMs: 5 * HOUR, quietMs: 20 * 60 * 1000 })],
      counts: { ...boardRes().counts, open: 1 },
    }),
  }, ({ root }) => {
    const text = textOf(root).join('\n');
    for (const must of ['t7', 'do the thing', 'hand', 'open 5h', 'quiet 20m', 'tasks/do-the-thing']) {
      assert.ok(text.includes(must), `the board must show ${JSON.stringify(must)}\n--- got ---\n${text}`);
    }
  });
});

test('a MISSING artifact path is stated, not left blank', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({ open: [shaped('t1', { taskDir: '' })] }),
  }, ({ root }) => {
    // "there is nothing on disk to pick up" is the actionable half of the
    // answer; a blank cell reads as a rendering gap.
    assert.match(textOf(root).join('\n'), /no task directory in the spec/);
    assert.match(classesOf(root).join(' '), /tv-no-artifact/);
  });
});

test('an unassigned ticket says so rather than showing an empty slot', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({ open: [shaped('t1', { assignee: '' })] }),
  }, ({ root }) => {
    assert.match(textOf(root).join('\n'), /unassigned/);
    assert.match(classesOf(root).join(' '), /tv-unassigned/);
  });
});

test('a stalled ticket is MARKED, and an already-nudged one differently', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 2, stalled: 2 })]),
    board: boardRes({
      open: [shaped('t1', { stalled: true, nudged: true }), shaped('t2', { stalled: true })],
    }),
  }, ({ root }) => {
    const text = textOf(root).join('\n');
    assert.match(text, /stalled · nudged/, 'chased and still quiet');
    assert.match(text, /(^|\n)stalled($|\n)/, 'quiet and not yet chased');
    assert.match(classesOf(root).join(' '), /tv-stalled/);
    // The count in the section head names the threshold, so "stalled" is never
    // an unexplained label.
    assert.match(text, /quiet longer than 30m/);
  });
});

test('a BACKLOG ticket is marked as backlog, never as stalled', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 2, stalled: 1, backlog: 1 })]),
    board: boardRes({
      open: [shaped('t1', { assignee: '', backlog: true, quietMs: 40 * HOUR }), shaped('t2', { stalled: true })],
      counts: { ...boardRes().counts, open: 2, backlog: 1 },
    }),
  }, ({ root }) => {
    const text = textOf(root).join('\n');
    const classes = classesOf(root).join(' ');
    assert.match(text, /backlog/, 'unassigned work is labelled for what it is');
    assert.match(classes, /tv-backlog-flag/);
    // The two need opposite actions — assign it versus chase whoever holds it —
    // so the counts stay separate and the stall head counts only the stall.
    assert.match(text, /1 quiet longer than 30m/, 'the backlog row is not in the stall count');
    assert.match(text, /1 unassigned/);
    assert.match(classes, /tv-team-backlog/, 'the sidebar chip is its own, not the stall chip');
  });
});

test('a PARKED ticket is marked parked, never stalled or backlog (t174)', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 2, stalled: 1, parked: 1 })]),
    board: boardRes({
      // Assigned AND parked: the row that would read as ordinary work in flight
      // without the flag, and that the backlog branch cannot claim.
      open: [shaped('t1', { assignee: 'hand', parked: true, quietMs: 40 * HOUR }), shaped('t2', { stalled: true })],
      counts: { ...boardRes().counts, open: 2, parked: 1 },
    }),
  }, ({ root }) => {
    const text = textOf(root).join('\n');
    const classes = classesOf(root).join(' ');
    assert.match(text, /parked/, 'the row says it is held back');
    assert.ok(!/backlog/.test(text), 'and does NOT claim nobody has decided — the lead did');
    assert.match(text, /1 quiet longer than 30m/, 'the parked row is not in the stall count');
    assert.match(text, /1 parked/, 'the head counts it separately');
    assert.match(classes, /tv-team-backlog/, 'the sidebar chip renders');
  });
});

// ── the two merge marks (t534) ──────────────────────────────────────────────
//
// The parity `deepStrictEqual` that guards the two TEXT boards does not reach
// this renderer, so these are the only pins on what the GUI draws for either
// field. They assert the mark is VISIBLE and, separately, that the two are
// DISTINGUISHABLE without reading the words — the property t533 shaped the text
// board's ` !! MERGE FAILED: …` around, restated in this board's badge idiom.

test('a ticket whose merge FAILED is marked, and says which step (t534)', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({
      open: [shaped('t1', { mergeError: 'clean-tree' })],
      counts: { ...boardRes().counts, open: 1 },
    }),
  }, ({ root }) => {
    const text = textOf(root).join('\n');
    const classes = classesOf(root).join(' ');
    assert.match(text, /merge failed/i, 'the row says the merge did not happen');
    // The stored STEP, verbatim: the board's claim is core's, not one of its
    // own, and the step is what tells the lead where to pick the merge up.
    assert.match(text, /clean-tree/, 'and names the step it gave up at');
    assert.match(classes, /tv-merge-error/);
    // The row-level mark, not just the badge: a failed merge is normally read
    // in the recently-closed block, and one small badge on an otherwise
    // ordinary row is easy to scan past.
    assert.match(classes, /tv-merge-failed/);
  });
});

test('a row shows what the loop does with its ticket, once, and a stopped one is red', async () => {
  const at = (id, code, text, over) => shaped(id, { ticketStep: { code, text, since: null }, ...over });
  await withDom({
    projects: projectsRes([projectRow({ open: 8 })]),
    board: boardRes({
      open: [
        at('t1', 'working', 'working'),
        at('t2', 'suite-wait', 'checking: waiting for the suite, 2 runs ahead (11m)'),
        at('t3', 'stopped', 'stopped: needs the lead (verify: suite)'),
        at('t4', 'merge-held', "accepted: waiting on t1's unverified merge (48m)", { mergeWaiting: 'trunk-held', mergeMark: { needsLead: false, text: 'merge waiting on t1' } }),
        at('t5', 'merge-queued', 'accepted: merge queued', { mergeWaiting: 'queued' }),
        at('t6', 'merge-queued', 'accepted: waiting for the suite lock (12m)', { mergeWaiting: 'suite-in-flight' }),
        at('t7', 'done', 'done'),
        at('t8', 'stopped', 'stopped: needs the lead (merge: suite)', { mergeError: 'suite' }),
      ],
      counts: { ...boardRes().counts, open: 8 },
    }),
  }, ({ root }) => {
    const seen = allByClass(root, 'tv-ticket').map((r) => {
      const badges = [...allByClass(r, 'tv-step'), ...allByClass(r, 'tv-merge-waiting'), ...allByClass(r, 'tv-merge-error').filter((b) => !classesOf(b).includes('tv-step'))];
      return [classesOf(r).includes('tv-merge-failed'), badges.map((b) => [b.className, textOf(b).join('')])];
    });
    assert.deepEqual(seen, [
      [false, [['tv-step', 'working']]],
      [false, [['tv-step', 'checking: waiting for the suite, 2 runs ahead (11m)']]],
      [true, [['tv-merge-error tv-step', 'stopped: needs the lead (verify: suite)']]],
      [false, [['tv-step', "accepted: waiting on t1's unverified merge (48m)"]]],
      [false, [['tv-step', 'accepted: merge queued']]],
      [false, [['tv-step', 'accepted: waiting for the suite lock (12m)']]],
      [false, []],
      [true, [['tv-merge-error tv-step', 'stopped: needs the lead (merge: suite)']]],
    ]);
  });
});

test('t2979: a held merge shows its mark on the row, red only when the lead is owed, and neither stored stamp beside it', async () => {
  const marked = (id, needsLead, text, over) => shaped(id, { mergeMark: { needsLead, text }, ...over });
  await withDom({
    projects: projectsRes([projectRow({ open: 4 })]),
    board: boardRes({
      open: [
        marked('t1', true, 'merge unverified: run cut short', { mergeError: 'unverified' }),
        marked('t2', false, 'merge verifying', { mergeError: 'unverified' }),
        marked('t3', false, 'merge waiting on t1', { mergeWaiting: 'trunk-held' }),
        shaped('t4'),
      ],
      counts: { ...boardRes().counts, open: 4 },
    }),
  }, ({ root }) => {
    const seen = allByClass(root, 'tv-ticket').map((r) => {
      const badges = [...allByClass(r, 'tv-merge-error'), ...allByClass(r, 'tv-merge-waiting')];
      return [classesOf(r).includes('tv-merge-failed'), badges.map((b) => [b.className, textOf(b).join('')])];
    });
    assert.deepEqual(seen, [
      [true, [['tv-merge-error', 'merge unverified: run cut short']]],
      [false, [['tv-merge-waiting', 'merge verifying']]],
      [false, [['tv-merge-waiting', 'merge waiting on t1']]],
      [false, []],
    ]);
  });
});

test('t2979: an opened ticket keeps its merge mark in the head, and one with no mark shows none', async () => {
  for (const [mergeMark, want] of [[{ needsLead: true, text: 'merge unverified: no result' }, ['merge unverified: no result']], [null, []]]) {
    await withDom({
      projects: projectsRes([projectRow({ open: 1 })]),
      board: boardRes({ open: [shaped('t1')], counts: { ...boardRes().counts, open: 1 } }),
      ticket: { ok: true, ticket: detail('t1', { mergeMark }) },
    }, async ({ root, settle }) => {
      headOf(root, 't1').click();
      await settle();
      const [head] = allByClass(root, 'tv-detail-head');
      assert.deepEqual(allByClass(head, 'tv-merge-error').map((b) => textOf(b).join('')), want);
    });
  }
});

test('t2979: the closed list shows the merge mark and the flaky first run on a row, and nothing on an ordinary one', async () => {
  await withDom(closedBoard({ closed: closedRes({ rows: [
    closedRow('t1', { mergeMark: { needsLead: true, text: 'merge unverified: no result' }, flake: '' }),
    closedRow('t2', { mergeMark: null, flake: 'flaky first run: a' }),
    closedRow('t3', { mergeMark: null, flake: '' }),
  ], total: 3 }) }), async ({ root, settle }) => {
    summaryNode(root).click();
    await settle();
    const rows = allByClass(root, 'tv-closed-row').map((r) => [...allByClass(r, 'tv-merge-error'), ...allByClass(r, 'tv-merge-waiting')].map((b) => textOf(b).join('')));
    assert.deepEqual(rows, [['merge unverified: no result'], ['flaky first run: a'], []]);
  });
});

test('a ticket whose merge is WAITING is marked, and says why (t534)', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({
      open: [shaped('t1', { mergeWaiting: 'suite-in-flight' }), shaped('t2', { mergeWaiting: 'merging', mergeHomeMin: 41 })],
      counts: { ...boardRes().counts, open: 1 },
    }),
  }, ({ root }) => {
    const text = textOf(root).join('\n');
    const classes = classesOf(root).join(' ');
    assert.match(text, /merge waiting/i, 'the row says the merge is still coming');
    assert.match(text, /suite-in-flight/, 'and names the reason core stamped');
    assert.match(text, /merge waiting: merging, suite at home \(limit 41 min\)/);
    assert.match(classes, /tv-merge-waiting/);
  });
});

// The DISTINCTION, which is the reason core keeps two fields rather than one.
// Both directions, because each half fails a different way: a waiting row
// painted as a failure sends the lead to a merge that needs nothing, and a
// failed row painted quietly leaves the one state requiring intervention
// looking like the one requiring none.
test('waiting and failed are told apart by their MARKS, not only their words (t534)', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 2 })]),
    board: boardRes({
      open: [shaped('t1', { mergeWaiting: 'suite-in-flight' }), shaped('t2', { mergeError: 'clean-tree' })],
      counts: { ...boardRes().counts, open: 2 },
    }),
  }, ({ root }) => {
    const rows = allByClass(root, 'tv-ticket');
    // ENTER: both rows rendered. Every assertion below is about a difference
    // BETWEEN them, and all of those hold vacuously over a board with one row.
    assert.equal(rows.length, 2, 'both rows reached the board');
    const waitingRow = rows.find((r) => textOf(r).join('\n').includes('t1'));
    const failedRow = rows.find((r) => textOf(r).join('\n').includes('t2'));
    assert.ok(waitingRow && failedRow, 'ENTER: each row is identifiable by its id');

    // The waiting row gets NO row-level mark: it resolves by itself, and a
    // painted row would recreate here the "looks like it needs a human"
    // confusion that made core split the fields in the first place.
    assert.doesNotMatch(classesOf(waitingRow).join(' '), /tv-merge-failed/,
      'a deferred merge must not paint the row like a failed one');
    assert.match(classesOf(failedRow).join(' '), /tv-merge-failed/);
    // And the badges are different classes, so the styling that separates them
    // at a glance has something to key on.
    assert.match(classesOf(waitingRow).join(' '), /tv-merge-waiting/);
    assert.doesNotMatch(classesOf(waitingRow).join(' '), /tv-merge-error/);
    assert.match(classesOf(failedRow).join(' '), /tv-merge-error/);
    assert.doesNotMatch(classesOf(failedRow).join(' '), /tv-merge-waiting/);
  });
});

// The precedence, which the row-class expression makes load-bearing. `stalled`
// is NOT gated on the row being open, so a merge that failed and then sat past
// the threshold satisfies both conditions at once, and only one row class can
// win. If the stall took it, the amber edge would cover the red one on exactly
// the rows most needing the lead — and chasing the seat does not clear a merge
// the loop gave up on.
test('a failed merge takes the row edge from a stall it coincides with (t534)', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 1, stalled: 1 })]),
    board: boardRes({
      open: [shaped('t1', { stalled: true, mergeError: 'clean-tree' })],
      counts: { ...boardRes().counts, open: 1 },
    }),
  }, ({ root }) => {
    const rows = allByClass(root, 'tv-ticket');
    // ENTER: the row rendered AND really carries both states, so the class
    // assertions below are about a conflict rather than about a fixture that
    // only ever had one of them.
    assert.equal(rows.length, 1, 'the row reached the board');
    const text = textOf(rows[0]).join('\n');
    assert.match(text, /stalled/, 'ENTER: the stall is genuinely present');
    assert.match(text, /clean-tree/, 'ENTER: and so is the merge failure');
    const classes = classesOf(rows[0]).join(' ');
    assert.match(classes, /tv-merge-failed/, 'the failure wins the row edge');
    assert.doesNotMatch(classes, /tv-stalled/, 'and the stall does not also paint it');
  });
});

// The stylesheet is what makes the previous test's class distinction VISIBLE,
// and a class nothing styles is a mark the lead cannot see. Read as source
// because no fixture here computes styles.
test('both merge classes are styled, and not styled alike (t534)', () => {
  const css = fs.readFileSync(
    path.join(__dirname, '..', 'plugins', 'tickets-viewer', 'style.css'), 'utf8');
  for (const cls of ['.tv-merge-error', '.tv-merge-waiting', '.tv-ticket.tv-merge-failed']) {
    assert.ok(css.includes(cls), `${cls} must be styled, or the mark is invisible`);
  }
  // The DECLARATIONS of a rule, found by the rule itself rather than by
  // slicing between two indexOf hits: the comments here name neighbouring
  // selectors (that is what makes them useful), so a bare indexOf can land in
  // prose ABOUT a class instead of on the class, and slice a block that is
  // empty or belongs to something else. That is not hypothetical — the first
  // version of this test did exactly that and reported an empty block.
  const blockOf = (sel) => {
    const m = new RegExp(`(?:^|\\n)\\s*${sel.replace(/[.]/g, '\\.')}\\s*\\{([^}]*)\\}`).exec(css);
    assert.ok(m, `no rule found for ${sel}`);
    return m[1];
  };
  // The failure takes the error red the board already uses for .tv-error; the
  // deferral must NOT, or the two badges are one mark wearing two names.
  assert.match(blockOf('.tv-merge-error'), /var\(--error\)/,
    'the failure badge is the error red');
  assert.doesNotMatch(blockOf('.tv-merge-waiting'), /var\(--error\)/,
    'the waiting badge must not wear the failure colour');
  // The row edge is the same red as the badge — one state, one colour.
  assert.match(blockOf('.tv-ticket.tv-merge-failed'), /var\(--error\)/,
    'the row edge matches the badge it belongs to');
});

// Both marks survive into the RECENTLY-CLOSED block. This is the case the
// open-only `stalled`/`parked`/`backlog` chain does not cover and the one the
// text boards call the normal reading: the loop merges after `task done`, so a
// merge that failed or deferred is usually read on a row that is already done.
test('both merge marks render on a recently-CLOSED row too, even one that is also flagged stalled (t534)', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 0 })]),
    board: boardRes({
      recent: [
        shaped('t1', { state: 'done', closedAt: 1, closedBy: 'hand', stalled: true, mergeError: 'clean-tree' }),
        shaped('t2', { state: 'done', closedAt: 1, closedBy: 'hand', stalled: true, mergeWaiting: 'suite-in-flight' }),
      ],
      counts: { ...boardRes().counts, done: 2 },
    }),
  }, ({ root }) => {
    const text = textOf(root).join('\n');
    // ENTER: the closed block rendered at all. Without this the two matches
    // below could be satisfied by a board that painted nothing.
    assert.match(text, /Recently closed/, 'the closed section is on screen');
    assert.match(text, /clean-tree/, 'the failure reaches a closed row');
    assert.match(text, /suite-in-flight/, 'and so does the deferral');

    const rows = allByClass(root, 'tv-ticket');
    assert.equal(rows.length, 2, 'ENTER: both closed rows rendered');
    const failedRow = rows.find((r) => textOf(r).join('\n').includes('clean-tree'));
    assert.ok(failedRow, 'ENTER: the failed row is identifiable by its step');
    // The precedence WHERE IT BITES. This row is stalled and failed at once, so
    // the amber would take the edge on source order and hide the red — on a
    // closed row, which is where a failed merge is normally read.
    assert.match(classesOf(failedRow).join(' '), /tv-merge-failed/,
      'the row-level mark is not gated on the row being open');
    assert.doesNotMatch(classesOf(failedRow).join(' '), /tv-stalled/,
      'and the stall does not take the edge from it here either');
  });
});

test('an ordinary row carries NEITHER merge mark (t534)', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({
      open: [shaped('t1')],
      counts: { ...boardRes().counts, open: 1 },
    }),
  }, ({ root }) => {
    // ENTER: the row is there. `doesNotMatch` over an empty board is true of
    // everything, which is exactly the shape CLAUDE.md warns about.
    assert.match(textOf(root).join('\n'), /t1/, 'the ordinary row rendered');
    const classes = classesOf(root).join(' ');
    assert.doesNotMatch(classes, /tv-merge-error|tv-merge-waiting|tv-merge-failed/,
      'a ticket with no merge stamp must not claim one');
    assert.doesNotMatch(textOf(root).join('\n'), /merge/i);
  });
});

test('a manifest core would reject is WARNED about while the tickets still render', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 1, warning: 'team.json "root" is not an absolute path — core would refuse this team' })]),
    board: boardRes({ open: [shaped('t1')], warning: 'team.json "root" is not an absolute path — core would refuse this team', counts: { ...boardRes().counts, open: 1 } }),
  }, ({ root }) => {
    const text = textOf(root).join('\n');
    const classes = classesOf(root).join(' ');
    assert.match(text, /manifest is unusable/);
    assert.match(text, /absolute path/, 'the engine\'s reason reaches the screen');
    // The rows are real, so this is a warning beside them, not an error instead
    // of them — and the sidebar keeps its count for the same reason.
    assert.match(text, /t1/);
    assert.match(text, /1 open/);
    assert.match(classes, /tv-warning/);
    assert.match(classes, /tv-team-warning/);
    assert.doesNotMatch(classes, /tv-team-error/, 'a bad manifest is not an unreadable registry');
  });
});

// ── the spec body ───────────────────────────────────────────────────────────

// The row whose head carries `id`. Every expand assertion goes through the head
// the user would actually click, not through a hand-picked node.
function headOf(root, id) {
  let found = null;
  (function walk(n) {
    if (String(n.className).includes('tv-ticket-head') && textOf(n).includes(id)) found = n;
    n.children.forEach(walk);
  })(root);
  return found;
}

function detail(id, over = {}) {
  return {
    ...shaped(id),
    spec: `spec of ${id}`,
    respecs: [],
    report: 'the flat report',
    rounds: [],
    mergeMsg: null,
    taskDirPath: `/home/u/.clodex/projects/proj/tasks/${id}-work`,
    ...over,
  };
}

function round(over = {}) {
  return {
    round: 1, report: 'round one report', reportedBy: 'hand', reportedAt: null,
    verdict: 'ACCEPT', mustFix: null, reviewedAt: null,
    verdictFile: 'review-t1-r1.verdict.md', diffFile: 'review-t1-r1.diff',
    verdictText: null, diffStat: null, ...over,
  };
}

test('clicking a ticket opens its HISTORY: spec, the round\'s report, verdict, must-fix, diff stat and merge', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({
      open: [shaped('t1')],
      counts: { ...boardRes().counts, open: 1 },
    }),
    ticket: { ok: true, ticket: detail('t1', {
      spec: 'the original ask',
      rounds: [round({
        report: 'what the hand did',
        verdict: 'REWORK',
        mustFix: 'the cache is never invalidated',
        diffStat: { files: 3, added: 40, removed: 12 },
      })],
      mergeMsg: 'Merge t1: the thing landed',
    }) },
  }, async ({ root, rhost, settle }) => {
    headOf(root, 't1').click();
    await settle();

    const asked = rhost._calls.filter((c) => c.method === 'ticket');
    assert.equal(asked.length, 1, 'the pane is painted from the engine, not from the board row');
    assert.deepEqual(asked[0].arg, { project: 'proj-1234abcd', id: 't1' });

    assert.equal(allByClass(root, 'tv-round').length, 1, 'ENTER: one round really rendered');

    const text = textOf(root).join('\n');
    assert.match(text, /the original ask/);
    assert.match(text, /what the hand did/);
    assert.match(text, /REWORK/);
    assert.match(text, /the cache is never invalidated/);
    assert.match(text, /3 files, \+40 −12/);
    assert.match(text, /Merge t1: the thing landed/);
    assert.match(classesOf(root).join(' '), /tv-mustfix/);
  });
});

test('a RECENTLY-CLOSED row opens its history too — closed tickets are the point', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({
      open: [shaped('t1')],
      recent: [shaped('t9', { state: 'done', closedAt: Date.now() - HOUR, closedBy: 'lead' })],
      counts: { ...boardRes().counts, open: 1, done: 1 },
    }),
    ticket: (arg) => ({ ok: true, ticket: detail(arg.id, {
      state: 'done',
      spec: 'what t9 was asked to do',
      rounds: [round({ verdict: 'ACCEPT' })],
    }) }),
  }, async ({ root, rhost, settle }) => {
    headOf(root, 't9').click();
    await settle();

    const asked = rhost._calls.filter((c) => c.method === 'ticket');
    assert.equal(asked.length, 1, 'a closed row is not inert');
    assert.equal(asked[0].arg.id, 't9');
    assert.match(textOf(root).join('\n'), /what t9 was asked to do/);
  });
});

test('a ticket with NO spec says so rather than opening a blank', async () => {
  // Whitespace belongs here and not in a case of its own: "\n  \n" is truthy,
  // so a presence test passes it through to an empty <pre> — the same blank box
  // an absent spec would give, which is exactly what this branch exists to
  // prevent.
  for (const spec of ['', '\n  \n']) {
    await withDom({
      projects: projectsRes([projectRow({ open: 1 })]),
      board: boardRes({ open: [shaped('t1')], counts: { ...boardRes().counts, open: 1 } }),
      ticket: { ok: true, ticket: detail('t1', { spec }) },
    }, async ({ root, settle }) => {
      headOf(root, 't1').click();
      await settle();
      // Same rule the artifact path follows: an empty body reads as a rendering
      // gap, and "there is nothing recorded" is the actionable half of the answer.
      assert.match(textOf(root).join('\n'), /no spec recorded/, `spec ${JSON.stringify(spec)}`);
      assert.match(classesOf(root).join(' '), /tv-no-spec/, `spec ${JSON.stringify(spec)}`);
    });
  }
});

test('a REFUSED ticket read names the reason and renders no round', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({ open: [shaped('t1')], counts: { ...boardRes().counts, open: 1 } }),
    ticket: { ok: false, error: 'its task dir does not resolve under the projects root' },
  }, async ({ root, settle }) => {
    headOf(root, 't1').click();
    await settle();

    const text = textOf(root).join('\n');
    assert.match(text, /does not resolve under the projects root/, 'the engine\'s reason reaches the screen');
    assert.match(classesOf(root).join(' '), /tv-error/);
    assert.equal(allByClass(root, 'tv-round').length, 0, 'a refusal carries no rounds to render');
    assert.doesNotMatch(text, /Loading…/, 'and the pane is never left on its placeholder');
  });
});

test('an unreviewed ticket says so, and a null verdict is AWAITING rather than blank', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 2 })]),
    board: boardRes({ open: [shaped('t1'), shaped('t2')], counts: { ...boardRes().counts, open: 2 } }),
    ticket: (arg) => ({ ok: true, ticket: arg.id === 't1'
      ? detail('t1', { rounds: [], mergeMsg: null })
      : detail('t2', { rounds: [round({ verdict: null })], mergeMsg: null }) }),
  }, async ({ root, settle }) => {
    headOf(root, 't1').click();
    await settle();
    let text = textOf(root).join('\n');
    assert.match(text, /Review rounds \(0\)/);
    assert.match(text, /no review rounds recorded/);
    assert.doesNotMatch(text, /Merge/, 'a ticket that was never merged must not grow a Merge heading over nothing');

    buttonLabelled(root, '← Back').click();
    await settle();
    headOf(root, 't2').click();
    await settle();
    text = textOf(root).join('\n');
    assert.equal(allByClass(root, 'tv-round').length, 1, 'ENTER: the round really rendered');
    assert.match(text, /awaiting verdict/, 'a round the reviewer has not ruled on says so');
  });
});

test('the verdict text is COLLAPSED behind a toggle that also closes again', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({ open: [shaped('t1')], counts: { ...boardRes().counts, open: 1 } }),
    ticket: { ok: true, ticket: detail('t1', {
      rounds: [round({ verdictText: 'VERDICT: REWORK\nthe long reasoning nobody asked for yet' })],
    }) },
  }, async ({ root, settle }) => {
    headOf(root, 't1').click();
    await settle();

    assert.doesNotMatch(textOf(root).join('\n'), /long reasoning/, 'collapsed by default');
    assert.equal(allByClass(root, 'tv-verdict').length, 0);

    buttonLabelled(root, 'Show verdict').click();
    assert.match(textOf(root).join('\n'), /long reasoning/);
    assert.equal(allByClass(root, 'tv-verdict').length, 1);

    buttonLabelled(root, 'Hide verdict').click();
    assert.equal(allByClass(root, 'tv-verdict').length, 0, 'a toggle that only opens is a disclosure, not a toggle');
    assert.doesNotMatch(textOf(root).join('\n'), /long reasoning/);
  });
});

test('Back leaves the detail pane and re-reads the board', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({ open: [shaped('t1', { title: 'the open one' })], counts: { ...boardRes().counts, open: 1 } }),
    ticket: { ok: true, ticket: detail('t1', { spec: 'deep in the history' }) },
  }, async ({ root, rhost, settle }) => {
    headOf(root, 't1').click();
    await settle();
    assert.match(textOf(root).join('\n'), /deep in the history/);
    const boardsBefore = rhost._calls.filter((c) => c.method === 'board').length;

    buttonLabelled(root, '← Back').click();
    await settle();

    assert.ok(rhost._calls.filter((c) => c.method === 'board').length > boardsBefore,
      'the board is RE-READ, not restored from a stale render');
    assert.match(textOf(root).join('\n'), /the open one/);
    assert.doesNotMatch(textOf(root).join('\n'), /deep in the history/);
  });
});

test('typing in the search box asks the engine, lists the hits, and a hit opens its history', async (t) => {
  // Only setTimeout is faked: withDom settles on setImmediate, and faking that
  // too would deadlock every await in this file.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({ open: [shaped('t1')], counts: { ...boardRes().counts, open: 1 } }),
    search: { ok: true, hits: [
      { id: 't40', title: 'the cache ticket', state: 'done', closedAt: Date.now() - HOUR, snippet: '…invalidated the CACHE on write…' },
    ] },
    ticket: (arg) => ({ ok: true, ticket: detail(arg.id, { spec: 'what t40 asked for' }) }),
  }, async ({ root, rhost, settle }) => {
    const box = allByClass(root, 'tv-search')[0];
    assert.ok(box, 'ENTER: the search box is on the board pane');

    box.input('cache');
    assert.equal(rhost._calls.filter((c) => c.method === 'search').length, 0,
      'debounced: a keystroke is not a disk read of every ticket record');
    t.mock.timers.tick(viewer.SEARCH_DEBOUNCE_MS + 1);
    await settle();

    const asked = rhost._calls.filter((c) => c.method === 'search');
    assert.equal(asked.length, 1);
    assert.deepEqual(asked[0].arg, { project: 'proj-1234abcd', q: 'cache' });

    const text = textOf(root).join('\n');
    assert.match(text, /t40/);
    assert.match(text, /the cache ticket/);
    assert.match(text, /invalidated the CACHE on write/);
    assert.equal(allByClass(root, 'tv-search')[0].value, 'cache',
      'the box keeps what was typed — a search that loses its query on its own result runs once');

    headOf(root, 't40').click();
    await settle();
    const opened = rhost._calls.filter((c) => c.method === 'ticket');
    assert.equal(opened.length, 1);
    assert.equal(opened[0].arg.id, 't40');
    assert.match(textOf(root).join('\n'), /what t40 asked for/);
  });
});

test('a search with no hits and a search that FAILED do not paint the same', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({ open: [shaped('t1')], counts: { ...boardRes().counts, open: 1 } }),
    search: { ok: true, hits: [] },
  }, async ({ root, settle }) => {
    allByClass(root, 'tv-search')[0].input('nothing matches this');
    t.mock.timers.tick(viewer.SEARCH_DEBOUNCE_MS + 1);
    await settle();
    assert.match(textOf(root).join('\n'), /no tickets match/);
    assert.doesNotMatch(classesOf(root).join(' '), /tv-error/, 'an empty result is not a broken one');
  });

  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({ open: [shaped('t1')], counts: { ...boardRes().counts, open: 1 } }),
    search: { ok: false, error: 'tickets.json is not valid JSON' },
  }, async ({ root, settle }) => {
    allByClass(root, 'tv-search')[0].input('anything');
    t.mock.timers.tick(viewer.SEARCH_DEBOUNCE_MS + 1);
    await settle();
    const text = textOf(root).join('\n');
    assert.match(text, /Could not search/);
    assert.match(text, /not valid JSON/);
    assert.match(classesOf(root).join(' '), /tv-error/);
    assert.doesNotMatch(text, /no tickets match/, 'a failure must not read as an empty result');
  });
});

test('an OPEN hit is never dated as closed — `search` matches open records too', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({ open: [shaped('t1')], counts: { ...boardRes().counts, open: 1 } }),
    search: { ok: true, hits: [
      { id: 't50', title: 'still running', state: 'open', closedAt: null, snippet: '…the WIDGET half is not built yet…' },
      { id: 't40', title: 'long finished', state: 'done', closedAt: Date.now() - HOUR, snippet: '…the WIDGET shipped…' },
      { id: 't41', title: 'closed, unstamped', state: 'done', closedAt: null, snippet: '…the WIDGET again…' },
    ] },
  }, async ({ root, settle }) => {
    allByClass(root, 'tv-search')[0].input('widget');
    t.mock.timers.tick(viewer.SEARCH_DEBOUNCE_MS + 1);
    await settle();

    assert.equal(allByClass(root, 'tv-hit').length, 3, 'ENTER: all three hits really rendered');
    const text = textOf(root).join('\n');
    assert.match(text, /closed 1h ago/, 'the closed, stamped hit keeps its age');
    assert.match(text, /closed at an unknown time/, 'a CLOSED hit with no stamp still says so');
    assert.equal(text.match(/closed at an unknown time/g).length, 1,
      'the OPEN hit is not dated as closed');
    assert.doesNotMatch(text, /closed 0s ago/, 'and never dated from a null stamp as "just now"');
  });
});

test('t1355: an unruled round names the verify phase the loop is in', () => {
  assert.equal(pendingRoundWord({ phase: 'suite', since: 1, run: 1 }), 'suite running…');
  assert.equal(pendingRoundWord({ phase: 'suite', since: 1, run: 2 }), 're-measuring…');
  assert.equal(pendingRoundWord({ phase: 'suite', since: 1, run: 1, homeMin: 41 }), 'suite running, suite at home (limit 41 min)…');
  assert.equal(pendingRoundWord({ phase: 'reviewer', since: 1, run: null }), 'awaiting verdict');
  assert.equal(pendingRoundWord(null), 'awaiting verdict');
});

test('hitAgeText decides from the STATE, never from the stamp', () => {
  const now = 10 * HOUR;
  assert.equal(hitAgeText({ state: 'open', closedAt: null }, now), '',
    'an open ticket has no closing to date');
  assert.equal(hitAgeText({ state: 'open', closedAt: now - HOUR }, now), '',
    'even a stray stamp does not close an open ticket');
  assert.equal(hitAgeText({ state: 'done', closedAt: null }, now), 'closed at an unknown time');
  assert.equal(hitAgeText({ state: 'cancelled', closedAt: null }, now), 'closed at an unknown time',
    'cancelled is closed too');
  assert.equal(hitAgeText({ state: 'done', closedAt: now - HOUR }, now), 'closed 1h ago');
  assert.equal(hitAgeText({ state: '(no state)', closedAt: null }, now), '',
    'a stateless record is not assumed closed');
});

test('clearing the query keeps the search box ATTACHED, so the caret survives', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({ open: [shaped('t1', { title: 'the open one' })], counts: { ...boardRes().counts, open: 1 } }),
    search: { ok: true, hits: [
      { id: 't40', title: 'a closed one', state: 'done', closedAt: Date.now() - HOUR, snippet: '…match…' },
    ] },
  }, async ({ root, rhost, settle }) => {
    const box = allByClass(root, 'tv-search')[0];
    const detachedAtStart = box._detachCount;

    box.input('cache');
    t.mock.timers.tick(viewer.SEARCH_DEBOUNCE_MS + 1);
    await settle();
    assert.match(textOf(root).join('\n'), /a closed one/, 'ENTER: the hits really rendered');

    const boardsBefore = rhost._calls.filter((c) => c.method === 'board').length;
    box.input('');
    t.mock.timers.tick(viewer.SEARCH_DEBOUNCE_MS + 1);
    await settle();

    assert.ok(rhost._calls.filter((c) => c.method === 'board').length > boardsBefore,
      'ENTER: clearing the box really repainted the board');
    assert.match(textOf(root).join('\n'), /the open one/, 'and the open list is back');
    assert.equal(box._detachCount, detachedAtStart,
      'the box was never detached, so a real browser never took its focus away');
    assert.equal(allByClass(root, 'tv-search').length, 1, 'and there is still exactly one box');
    assert.equal(allByClass(root, 'tv-search')[0], box, 'the SAME node, not a rebuilt one');
  });
});

test('Back from a HIT returns to the hits, not to the board the box no longer describes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({ open: [shaped('t1', { title: 'the open one' })], counts: { ...boardRes().counts, open: 1 } }),
    search: { ok: true, hits: [
      { id: 't40', title: 'the closed one', state: 'done', closedAt: Date.now() - HOUR, snippet: '…the CACHE…' },
    ] },
    ticket: (arg) => ({ ok: true, ticket: detail(arg.id, { spec: 'deep in t40' }) }),
  }, async ({ root, rhost, settle }) => {
    allByClass(root, 'tv-search')[0].input('cache');
    t.mock.timers.tick(viewer.SEARCH_DEBOUNCE_MS + 1);
    await settle();
    headOf(root, 't40').click();
    await settle();
    assert.match(textOf(root).join('\n'), /deep in t40/, 'ENTER: the hit really opened');

    const boardsBefore = rhost._calls.filter((c) => c.method === 'board').length;
    buttonLabelled(root, '← Back').click();
    await settle();

    const text = textOf(root).join('\n');
    assert.match(text, /the closed one/, 'the hits are back');
    assert.doesNotMatch(text, /the open one/, 'not the board, which the query no longer describes');
    assert.equal(rhost._calls.filter((c) => c.method === 'board').length, boardsBefore,
      'and the board was not re-read at all');
    assert.equal(allByClass(root, 'tv-search')[0].value, 'cache', 'the box still shows the query it matches');
  });
});

test('a search does not destroy an open editor, or the spec typed into it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({ open: [shaped('t1')], counts: { ...boardRes().counts, open: 1 } }),
    search: { ok: true, hits: [
      { id: 't40', title: 'a closed one', state: 'done', closedAt: Date.now() - HOUR, snippet: '…match…' },
    ] },
  }, async ({ root, settle }) => {
    buttonLabelled(root, '+ New ticket').click();
    allByClass(root, 'tv-editor-spec')[0].value = 'a draft worth minutes';

    allByClass(root, 'tv-search')[0].input('already filed?');
    t.mock.timers.tick(viewer.SEARCH_DEBOUNCE_MS + 1);
    await settle();

    assert.match(textOf(root).join('\n'), /a closed one/, 'ENTER: the search really painted');
    const area = allByClass(root, 'tv-editor-spec')[0];
    assert.ok(area, 'the editor survives a search');
    assert.equal(area.value, 'a draft worth minutes', 'and so does the text in it');
  });
});

test('a long title stays recoverable on hover after the head took a click hint', async () => {
  // .tv-ticket-title ellipsizes, so its own hover is the only way back to the
  // full text. The head now carries the expand hint; if the title span does not
  // carry its own, the nearer-element rule hands the reader the hint instead.
  const long = 'a title far too long for the row to show without ellipsizing it somewhere';
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({ open: [shaped('t1', { title: long })], counts: { ...boardRes().counts, open: 1 } }),
  }, ({ root }) => {
    let titleNode = null;
    (function walk(n) {
      if (String(n.className).includes('tv-ticket-title')) titleNode = n;
      n.children.forEach(walk);
    })(root);
    assert.equal(titleNode.title, long);
  });
});

test('a spec, a report and a verdict containing markup render as TEXT, never as elements', async () => {
  // Every string on this pane is agent-authored, and the pane now shows three
  // more of them than the board did. The text assertion alone is satisfied by an
  // innerHTML implementation too — the querySelector half is the one that can
  // fail.
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({ open: [shaped('t1')], counts: { ...boardRes().counts, open: 1 } }),
    ticket: { ok: true, ticket: detail('t1', {
      spec: 'spec <b>bold</b> <img src=x onerror="boom()">',
      rounds: [round({
        report: 'report <b>bold</b>',
        verdictText: 'verdict <b>bold</b>',
      })],
    }) },
  }, async ({ root, settle }) => {
    headOf(root, 't1').click();
    await settle();
    buttonLabelled(root, 'Show verdict').click();

    const text = textOf(root).join('\n');
    assert.match(text, /spec <b>bold<\/b>/, 'the markup is shown to the reader, as the characters it is');
    assert.match(text, /report <b>bold<\/b>/);
    assert.match(text, /verdict <b>bold<\/b>/);
    assert.equal(root.querySelector('b'), null, 'and never became an element');
    assert.equal(root.querySelector('img'), null);
  });
});

test('recently-closed renders below the open list and is capped-marked', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({
      open: [shaped('t1')],
      recent: [shaped('t9', { state: 'done', closedAt: Date.now() - HOUR, closedBy: 'hand' })],
      counts: { ...boardRes().counts, done: 12, cancelled: 2, recentOver: 2 },
    }),
  }, ({ root }) => {
    const text = textOf(root).join('\n');
    assert.match(text, /Recently closed/);
    assert.match(text, /closed 1h ago/);
    assert.match(text, /by hand/);
    assert.match(text, /\+2 more/);
    // Counted in the trailer, not shown as rows.
    assert.match(text, /12 done/);
    assert.match(text, /2 cancelled/);
    // And it is placed AFTER the open section: order is the whole point of
    // "available but not competing for space".
    assert.ok(text.indexOf('Open (1)') < text.indexOf('Recently closed'),
      'open work leads the board');
  });
});

test('the recently-closed head says unfinished only when a row is kept past the window', async () => {
  const now = Date.now();
  const cases = [[HOUR, 'Recently closed (last 1d)'], [30 * HOUR, 'Recently closed (last 1d) and unfinished']];
  for (const [age, head] of cases) {
    await withDom({
      projects: projectsRes([projectRow()]),
      board: boardRes({ now, recent: [shaped('t1', { state: 'done', closedAt: now - HOUR }), shaped('t2', { state: 'done', closedAt: now - age })] }),
    }, ({ root }) => {
      const heads = textOf(root).filter((s) => s.startsWith('Recently closed'));
      assert.deepStrictEqual(heads, [head]);
    });
  }
});

test('no recently-closed section at all when there is none', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({ open: [shaped('t1')] }),
  }, ({ root }) => {
    assert.doesNotMatch(textOf(root).join('\n'), /Recently closed/);
  });
});

test('a board fetch that lands after a RELOAD does not paint over it', async () => {
  // The monotonic-token bug class we fixed in memory-viewer. selectSeq alone is
  // not enough: renderProjects returns EARLY when the list fails, so it never
  // starts a new select and never bumps selectSeq — an in-flight board result
  // then paints tickets over the error the user is looking at.
  let resolveBoard;
  const pending = new Promise((r) => { resolveBoard = r; });
  let listCalls = 0;
  const { root, restore } = fakeDom();
  const rhost = {
    invoke(method) {
      if (method === 'projects') {
        listCalls += 1;
        return Promise.resolve(listCalls === 1
          ? projectsRes([projectRow({ open: 1 })])
          : { ok: false, error: 'could not read /x/projects (EACCES)' });
      }
      // `sessions` rides with the board fetch, so it must hang too — resolving
      // it while the board hangs would let the select finish half-way.
      return pending;
    },
    log: { info: () => {}, error: () => {} },
    ui: {
      surfaces: { pane: (spec) => { rhost._pane = spec; return { hide: () => {} }; } },
      sidebar: { footerButton: () => () => {}, requestRelayout: () => {} },
      showToast: () => {},
    },
    setInterval: () => 1,
    clearInterval: () => {},
  };
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
  const teardown = viewer.activate(rhost);
  try {
    rhost._pane.mount(root);
    await rhost._pane.onShow();   // list ok → selects the project → board hangs
    await settle();
    await rhost._pane.onShow();   // reload: the list now fails, no new select
    await settle();
    resolveBoard(boardRes({ open: [shaped('t-stale')], counts: { ...boardRes().counts, open: 1 } }));
    await settle();

    const text = textOf(root).join('\n');
    assert.match(text, /Could not read the projects directory/, 'the reload\'s error survives');
    assert.doesNotMatch(text, /t-stale/, 'a board from before the reload must not paint');
  } finally { teardown(); restore(); }
});

// ── the CRUD surface (t304) ─────────────────────────────────────────────────

// The board a mutating case starts from: one open ticket, one live seat to
// assign it to.
function crudAnswers(over = {}) {
  return {
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({ open: [shaped('t1', { title: 'do the thing', spec: 'the original spec' })], counts: { ...boardRes().counts, open: 1 } }),
    sessions: { ok: true, sessions: ['hand-1', 'hand-2'] },
    ...over,
  };
}

test('every CRUD action is reachable with NO team defined', async () => {
  // The ticket's premise: the board is the project's, so a project no team
  // names must still offer the whole surface. A control that only appeared for
  // a team would strand the solo operator the feature is for.
  await withDom(crudAnswers({
    projects: projectsRes([projectRow({ team: '', open: 1 })]),
    board: boardRes({
      team: '', open: [shaped('t1')], counts: { ...boardRes().counts, open: 1 },
    }),
  }), ({ root }) => {
    for (const label of ['+ New ticket', 'Edit spec', 'Close', 'Cancel']) {
      assert.ok(buttonLabelled(root, label), `${label} must be reachable with no team`);
    }
    assert.equal(allByClass(root, 'tv-assign').length, 1, 'and so must the assign control');
  });
});

test('the add form opens a ticket with the spec and assignee the operator chose', async () => {
  await withDom(crudAnswers({ add: { ok: true, id: 't2', delivered: true } }), async ({ root, calls, settle }) => {
    buttonLabelled(root, '+ New ticket').click();

    const area = allByClass(root, 'tv-editor-spec')[0];
    assert.ok(area, 'the editor opened');
    // A textarea, never a prompt(): a spec is multi-line, and prompt collapses
    // it to one line — which would silently rewrite every spec typed into it.
    assert.equal(area.tag, 'textarea');
    area.value = 'tasks/new-thing — a new ticket\n\nwith a second line';

    const picker = allByClass(root, 'tv-editor-assignee')[0];
    assert.ok(picker, 'the add form offers an assignee');
    picker.value = 'hand-2';

    buttonLabelled(root, 'Open ticket').click();
    await settle();

    const add = calls.find((c) => c.method === 'add');
    assert.ok(add, 'the engine was asked to add');
    assert.deepEqual(add.arg, {
      project: 'proj-1234abcd',
      spec: 'tasks/new-thing — a new ticket\n\nwith a second line',
      assignee: 'hand-2',
    }, 'the whole multi-line spec crosses, with the chosen seat');

    // The surface is pull-on-open, so a write that did not re-read would leave
    // the operator looking at a board that no longer matches the disk.
    assert.ok(calls.filter((c) => c.method === 'board').length >= 2,
      'the board is re-read after a successful write');
    assert.equal(allByClass(root, 'tv-editor-spec').length, 0, 'and the editor closed');
  });
});

test('the add form defaults to UNASSIGNED, which is a backlog ticket', async () => {
  await withDom(crudAnswers({ add: { ok: true, id: 't2', delivered: false } }), async ({ root, calls, settle }) => {
    buttonLabelled(root, '+ New ticket').click();
    allByClass(root, 'tv-editor-spec')[0].value = 'no seat for this one';
    buttonLabelled(root, 'Open ticket').click();
    await settle();

    // Opening to the backlog is a first-class outcome, not a degraded one — it
    // is the only outcome available on a box with nothing running.
    assert.equal(calls.find((c) => c.method === 'add').arg.assignee, '');
  });
});

test('an add with an empty spec never reaches the engine', async () => {
  await withDom(crudAnswers(), async ({ root, calls, toasts, settle }) => {
    buttonLabelled(root, '+ New ticket').click();
    allByClass(root, 'tv-editor-spec')[0].value = '   \n\n  ';
    buttonLabelled(root, 'Open ticket').click();
    await settle();

    assert.equal(calls.filter((c) => c.method === 'add').length, 0,
      'the operator is told before a round trip, not after');
    assert.match(toasts.map((t) => t.msg).join('\n'), /needs a spec/);
    assert.ok(allByClass(root, 'tv-editor-spec')[0], 'and the editor stays open with their text');
  });
});

test('the spec editor opens SEEDED with the current spec, and saves the edit', async () => {
  await withDom(crudAnswers({ editSpec: { ok: true } }), async ({ root, calls, settle }) => {
    buttonLabelled(root, 'Edit spec').click();

    const area = allByClass(root, 'tv-editor-spec')[0];
    // Seeded, because an editor that opened blank turns every edit into a
    // rewrite from scratch — and the engine replaces the whole field.
    assert.equal(area.value, 'the original spec', 'the editor starts from what is there');

    area.value = 'the corrected spec';
    buttonLabelled(root, 'Save spec').click();
    await settle();

    assert.deepEqual(calls.find((c) => c.method === 'editSpec').arg,
      { project: 'proj-1234abcd', id: 't1', spec: 'the corrected spec' });
  });
});

test('the assign control offers the live seats and reassigns on pick', async () => {
  await withDom(crudAnswers({ assign: { ok: true, delivered: true } }), async ({ root, calls, settle }) => {
    const picker = allByClass(root, 'tv-assign')[0];
    const options = picker.children.map((o) => o.value);
    // A select over live seats, not a text field: with no team an assignee IS a
    // session name, so the valid answers are known and typing one is a chance
    // to typo a ticket into a seat that does not exist.
    assert.ok(options.includes('hand-2'), 'a live seat is offered');
    assert.ok(options.includes(''), 'and the no-change option leads');

    picker.change('hand-2');
    await settle();

    assert.deepEqual(calls.find((c) => c.method === 'assign').arg,
      { project: 'proj-1234abcd', id: 't1', assignee: 'hand-2' });
  });
});

test('picking the no-change option does NOT reassign', async () => {
  await withDom(crudAnswers({ assign: { ok: true, delivered: true } }), async ({ root, calls, settle }) => {
    allByClass(root, 'tv-assign')[0].change('');
    await settle();
    // The head option exists to display the current holder; firing on it would
    // reassign a ticket to nobody every time the control was touched.
    assert.equal(calls.filter((c) => c.method === 'assign').length, 0);
  });
});

test('an assignment nobody could be told about is REPORTED, not silently ok', async () => {
  await withDom(crudAnswers({ assign: { ok: true, delivered: false } }), async ({ root, toasts, settle }) => {
    allByClass(root, 'tv-assign')[0].change('hand-2');
    await settle();

    // The one outcome an ok/error pair cannot express: the ticket IS assigned,
    // so this is not a failure, but a seat that was never sent the spec will
    // never start — and that looks exactly like a seat working quietly.
    const said = toasts.map((t) => t.msg).join('\n');
    assert.match(said, /hand-2/);
    assert.match(said, /not delivered|not running/i);
  });
});

test('a delivered assignment says nothing at all', async () => {
  await withDom(crudAnswers({ assign: { ok: true, delivered: true } }), async ({ root, toasts, settle }) => {
    allByClass(root, 'tv-assign')[0].change('hand-2');
    await settle();
    // The accept half of the case above: a notice on every success trains the
    // operator to dismiss the one that matters.
    assert.deepEqual(toasts, []);
  });
});

test('close and cancel CONFIRM first, and do nothing when declined', async () => {
  for (const [label, method] of [['Close', 'close'], ['Cancel', 'cancel']]) {
    // Declined.
    await withConfirm(false, (asked) => withDom(crudAnswers({ [method]: { ok: true } }),
      async ({ root, calls, settle }) => {
        buttonLabelled(root, label).click();
        await settle();
        assert.equal(asked.length, 1, `${label} asks first`);
        assert.match(asked[0], /t1/, 'and names the ticket it would act on');
        assert.equal(calls.filter((c) => c.method === method).length, 0,
          `a declined ${label} must not reach the engine`);
      }));

    // Confirmed — the accept half, without which the assertion above passes for
    // a button that does nothing at all.
    await withConfirm(true, () => withDom(crudAnswers({ [method]: { ok: true } }),
      async ({ root, calls, settle }) => {
        buttonLabelled(root, label).click();
        await settle();
        assert.deepEqual(calls.find((c) => c.method === method).arg,
          { project: 'proj-1234abcd', id: 't1' }, `a confirmed ${label} acts`);
      }));
  }
});

test('the Close and Cancel questions say what they skip and what stays', async () => {
  const want = {
    Close: 'Close t1 as done?\n\ndo the thing\n\nNo checks, review or merge will run. The seat, its branch and its folder stay.',
    Cancel: 'Cancel t1?\n\ndo the thing\n\nCancelled tickets are not counted as done. The seat, its branch and its folder stay.',
  };
  for (const [label, question] of Object.entries(want)) {
    await withConfirm(false, (asked) => withDom(crudAnswers(), async ({ root, settle }) => {
      buttonLabelled(root, label).click();
      await settle();
      assert.deepStrictEqual(asked, [question]);
    }));
  }
  await withDom(crudAnswers(), async ({ root }) => {
    assert.equal(buttonLabelled(root, 'Close').title, 'Mark this ticket done without review or merge');
  });
});

test('a failed write is reported and does NOT close the editor', async () => {
  await withDom(crudAnswers({ add: { ok: false, error: 'refusing to write: tickets.json is not valid JSON' } }),
    async ({ root, toasts, settle }) => {
      buttonLabelled(root, '+ New ticket').click();
      allByClass(root, 'tv-editor-spec')[0].value = 'some real work';
      buttonLabelled(root, 'Open ticket').click();
      await settle();

      const said = toasts.map((t) => t.msg).join('\n');
      assert.match(said, /refusing to write/, 'the engine\'s reason reaches the operator');
      assert.equal(toasts[0].kind, 'error');
      // The text must survive: closing the editor on failure discards what the
      // operator typed, and a spec is minutes of writing.
      assert.equal(allByClass(root, 'tv-editor-spec')[0].value, 'some real work',
        'the operator does not lose their spec to a failed write');
    });
});

test('a CLOSED ticket offers no lifecycle action', async () => {
  await withDom(crudAnswers({
    board: boardRes({
      open: [], recent: [shaped('t9', { state: 'done', closedAt: Date.now() - HOUR, closedBy: 'hand' })],
    }),
  }), ({ root }) => {
    // Reopening is `[agent:task reject]`, which carries the notice to the seat
    // that a silent state flip here would not. Offering Close on a closed row
    // would also overwrite closedAt/closedBy with the viewer's.
    assert.equal(buttonLabelled(root, 'Close'), null);
    assert.equal(buttonLabelled(root, 'Cancel'), null);
    assert.equal(allByClass(root, 'tv-assign').length, 0);
    // The row itself is still there — this is about actions, not visibility.
    assert.match(textOf(root).join('\n'), /t9/);
  });
});

test('the surface is one pane titled Tickets and registers no footer button of its own', async () => {
  await withDom(crudAnswers(), ({ rhost }) => {
    assert.equal(rhost._pane.title, 'Tickets');
    assert.equal(rhost._pane.glyph, '▤');
    assert.equal(rhost._button, undefined);
  });
});

test('the pane: onShow twice in a row starts one 15 s poll, onHide clears it', async () => {
  await withDom(crudAnswers(), async ({ rhost }) => {
    assert.equal(rhost._intervals.size, 1, 'ENTER: the first onShow started one poll');
    await rhost._pane.onShow();
    assert.equal(rhost._intervals.size, 1);
    assert.equal([...rhost._intervals.values()][0].ms, 15000);
    rhost._pane.onHide();
    assert.equal(rhost._intervals.size, 0);
    rhost._pane.onHide();
    await rhost._pane.onShow();
    assert.equal(rhost._intervals.size, 1);
  });
});

test('the pane: × hides the pane', async () => {
  await withDom(crudAnswers(), ({ rhost, root }) => {
    const x = allByClass(root, 'tv-close')[0];
    assert.ok(x, 'ENTER: the head has a ×');
    x.click();
    assert.equal(rhost._paneApi.hides, 1);
  });
});

test('the pane: a poll tick re-reads the board, and is skipped while focus is inside the pane', async () => {
  await withDom(crudAnswers(), async ({ rhost, root, calls, settle }) => {
    const tick = [...rhost._intervals.values()][0].fn;
    const projectsAsked = () => calls.filter((c) => c.method === 'projects').length;
    const before = projectsAsked();
    tick();
    await settle();
    assert.equal(projectsAsked(), before + 1, 'ENTER: an idle tick re-reads');
    const input = allByClass(root, 'tv-search')[0];
    global.document.activeElement = input;
    try {
      tick();
      await settle();
      assert.equal(projectsAsked(), before + 1, 'a tick while focus is in the pane reads nothing');
    } finally {
      delete global.document.activeElement;
    }
    tick();
    await settle();
    assert.equal(projectsAsked(), before + 2);
  });
});

test('the pane: a poll tick is skipped while the edit form is open', async () => {
  await withDom(crudAnswers(), async ({ rhost, root, calls, settle }) => {
    const tick = [...rhost._intervals.values()][0].fn;
    const projectsAsked = () => calls.filter((c) => c.method === 'projects').length;
    const add = buttonLabelled(root, '+ New ticket') || buttonLabelled(root, 'New ticket');
    assert.ok(add, 'ENTER: the board offers a new-ticket button');
    add.click();
    assert.equal(allByClass(root, 'tv-editor').length, 1, 'ENTER: the editor is open');
    const before = projectsAsked();
    tick();
    await settle();
    assert.equal(projectsAsked(), before);
  });
});

test('the pane: a poll tick keeps the Feed view instead of snapping back to the board', async () => {
  await withDom({ ...crudAnswers(), feed: { ok: true, events: [] } }, async ({ rhost, root, settle }) => {
    const tick = [...rhost._intervals.values()][0].fn;
    buttonLabelled(root, 'Feed').click();
    await settle();
    const active = () => allByClass(root, 'tv-filter-active').map((b) => b.textContent);
    assert.deepEqual(active(), ['Feed'], 'ENTER: the feed is showing');
    assert.equal(allByClass(root, 'tv-project-select')[0].value, 'proj-1234abcd', 'ENTER: the project is selected');
    tick();
    await settle();
    assert.deepEqual(active(), ['Feed']);
    assert.equal(allByClass(root, 'tv-project-select')[0].value, 'proj-1234abcd', 'the refreshed project list keeps the selection');
  });
});

test('the pane: focus on a button in the pane does not park the poll', async () => {
  await withDom(crudAnswers(), async ({ rhost, root, calls, settle }) => {
    const tick = [...rhost._intervals.values()][0].fn;
    const projectsAsked = () => calls.filter((c) => c.method === 'projects').length;
    const feed = buttonLabelled(root, 'Feed');
    assert.ok(feed && root.contains(feed), 'ENTER: the Feed button is inside the pane');
    const before = projectsAsked();
    global.document.activeElement = feed;
    try {
      tick();
      await settle();
    } finally {
      delete global.document.activeElement;
    }
    assert.equal(projectsAsked(), before + 1);
  });
});

function heldBoard() {
  const first = boardRes({ open: [shaped('t1', { title: 'first row' })], counts: { ...boardRes().counts, open: 1 } });
  const held = { calls: 0, release: null };
  held.answer = () => {
    held.calls += 1;
    if (held.calls === 1) return first;
    return new Promise((resolve) => { held.release = resolve; });
  };
  return held;
}

test('the pane: a quiet tick keeps the old rows up until the new ones load, with no "Loading…"', async () => {
  const held = heldBoard();
  await withDom(crudAnswers({ board: held.answer }), async ({ rhost, root, settle }) => {
    const tick = [...rhost._intervals.values()][0].fn;
    const ids = () => allByClass(root, 'tv-id').map((n) => n.textContent);
    assert.deepEqual(ids(), ['t1'], 'ENTER: the first board is painted');
    tick();
    await settle();
    assert.ok(held.release, 'ENTER: the tick asked for the board and is waiting on it');
    assert.deepEqual(ids(), ['t1']);
    assert.doesNotMatch(textOf(root).join('\n'), /Loading…/);
    held.release(boardRes({ open: [shaped('t2', { title: 'second row' })], counts: { ...boardRes().counts, open: 1 } }));
    await settle();
    assert.deepEqual(ids(), ['t2']);
  });
});

test('the pane: a quiet board read that lands after the operator opened Feed does not paint over it', async () => {
  const held = heldBoard();
  await withDom(crudAnswers({ board: held.answer, feed: { ok: true, rows: [] } }), async ({ rhost, root, settle }) => {
    const tick = [...rhost._intervals.values()][0].fn;
    const active = () => allByClass(root, 'tv-filter-active').map((b) => b.textContent);
    tick();
    await settle();
    assert.ok(held.release, 'ENTER: the tick is waiting on the board');
    buttonLabelled(root, 'Feed').click();
    await settle();
    assert.deepEqual(active(), ['Feed'], 'ENTER: the feed is showing');
    held.release(boardRes({ open: [shaped('t2')], counts: { ...boardRes().counts, open: 1 } }));
    await settle();
    assert.deepEqual(active(), ['Feed']);
    assert.deepEqual(allByClass(root, 'tv-id').map((n) => n.textContent), []);
  });
});

test('the pane: a quiet tick keeps the board\'s scroll position', async () => {
  await withDom(crudAnswers(), async ({ rhost, root, calls, settle }) => {
    const tick = [...rhost._intervals.values()][0].fn;
    const board = allByClass(root, 'tv-board')[0];
    board.scrollTop = 240;
    const before = calls.filter((c) => c.method === 'board').length;
    tick();
    await settle();
    assert.equal(calls.filter((c) => c.method === 'board').length, before + 1, 'ENTER: the tick re-read the board');
    assert.equal(board.scrollTop, 240);
  });
});

test('the pane: a quiet tick hands keyboard focus to the rebuilt control', async () => {
  await withDom(crudAnswers(), async ({ rhost, root, calls, settle }) => {
    const tick = [...rhost._intervals.values()][0].fn;
    const old = buttonLabelled(root, 'Feed');
    old.focus();
    assert.equal(global.document.activeElement, old, 'ENTER: the Feed switch has focus');
    const before = calls.filter((c) => c.method === 'board').length;
    tick();
    await settle();
    assert.equal(calls.filter((c) => c.method === 'board').length, before + 1, 'ENTER: the tick re-read the board');
    const now = global.document.activeElement;
    assert.notEqual(now, global.document.body);
    assert.notEqual(now, old);
    assert.equal(now.tag, 'button');
    assert.equal(now.textContent, 'Feed');
    assert.equal(now.dataset.tvFocus, 'view:feed');
    assert.ok(root.contains(now));
  });
});

function heldAfterFirst(first) {
  const held = { calls: 0, release: null };
  held.answer = (arg) => {
    held.calls += 1;
    if (held.calls === 1) return typeof first === 'function' ? first(arg) : first;
    return new Promise((resolve) => { held.release = resolve; });
  };
  return held;
}

async function tickKeepsFocus({ root, rhost, calls, settle }, label, key, method) {
  const tick = [...rhost._intervals.values()][0].fn;
  const old = buttonLabelled(root, label);
  assert.ok(old, `ENTER: the ${label} button rendered`);
  old.focus();
  assert.equal(global.document.activeElement, old, `ENTER: ${label} has focus`);
  const before = calls.filter((c) => c.method === method).length;
  tick();
  await settle();
  assert.equal(calls.filter((c) => c.method === method).length, before + 1, `ENTER: the tick re-read ${method}`);
  const now = global.document.activeElement;
  assert.notEqual(now, old);
  assert.equal(now.tag, 'button');
  assert.equal(now.textContent, label);
  assert.equal(now.dataset.tvFocus, key);
  assert.ok(root.contains(now));
}

test('the pane: a quiet tick keeps keyboard focus on the Feed\'s Refresh button', async () => {
  const rows = [{ at: 3000, id: 't7', title: 'a', kind: 'merged', by: 'ticket-loop' }];
  await withDom(feedBoard({ ok: true, rows, limit: 200 }), async (ctx) => {
    buttonLabelled(ctx.root, 'Feed').click();
    await ctx.settle();
    await tickKeepsFocus(ctx, 'Refresh', 'refresh', 'feed');
  });
});

for (const [label, key] of [['Newer', 'newer'], ['Older', 'older']]) {
  test(`the pane: a quiet tick keeps keyboard focus on the Closed list's ${label} pager`, async () => {
    await withDom(closedBoard({
      closed: (arg) => closedRes({ rows: [closedRow(`t${arg.offset}`)], total: 120, offset: arg.offset }),
    }), async (ctx) => {
      summaryNode(ctx.root).click();
      await ctx.settle();
      buttonLabelled(ctx.root, 'Older').click();
      await ctx.settle();
      assert.match(textOf(ctx.root).join('\n'), /51–51 of 120/, 'ENTER: both pager buttons lead somewhere');
      await tickKeepsFocus(ctx, label, key, 'closed');
    });
  });
}

test('the pane: a quiet Feed read that lands while the operator is typing in the pane does not repaint', async () => {
  const held = heldAfterFirst({ ok: true, rows: [{ at: 3000, id: 't7', title: 'a', kind: 'merged', by: 'ticket-loop' }], limit: 200 });
  await withDom(feedBoard(held.answer), async ({ rhost, root, settle }) => {
    const tick = [...rhost._intervals.values()][0].fn;
    buttonLabelled(root, 'Feed').click();
    await settle();
    const list = allByClass(root, 'tv-feed')[0];
    assert.ok(list, 'ENTER: the feed is painted');
    tick();
    await settle();
    assert.ok(held.release, 'ENTER: the tick is waiting on the feed');
    global.document.activeElement = allByClass(root, 'tv-search')[0];
    try {
      held.release({ ok: true, rows: [{ at: 4000, id: 't9', title: 'b', kind: 'add', by: 'lead' }], limit: 200 });
      await settle();
      assert.equal(allByClass(root, 'tv-feed')[0], list);
      assert.deepEqual(allByClass(root, 'tv-feed-row').map((n) => n.dataset.tvFocus), ['ticket:t7']);
    } finally {
      delete global.document.activeElement;
    }
  });
});

test('the pane: a quiet Closed read that lands while the operator is typing in the pane does not repaint', async () => {
  const held = heldAfterFirst(closedRes({ rows: [closedRow('t40')], total: 1 }));
  await withDom(closedBoard({ closed: held.answer }), async ({ rhost, root, settle }) => {
    const tick = [...rhost._intervals.values()][0].fn;
    summaryNode(root).click();
    await settle();
    const list = allByClass(root, 'tv-hits')[0];
    assert.ok(list, 'ENTER: the closed list is painted');
    tick();
    await settle();
    assert.ok(held.release, 'ENTER: the tick is waiting on the closed list');
    global.document.activeElement = allByClass(root, 'tv-search')[0];
    try {
      held.release(closedRes({ rows: [closedRow('t41')], total: 1 }));
      await settle();
      assert.equal(allByClass(root, 'tv-hits')[0], list);
      assert.match(textOf(root).join('\n'), /t40/);
      assert.doesNotMatch(textOf(root).join('\n'), /t41/);
    } finally {
      delete global.document.activeElement;
    }
  });
});

test('the pane: a quiet board read that lands after the operator opened the editor does not paint over it', async () => {
  const held = heldBoard();
  await withDom(crudAnswers({ board: held.answer }), async ({ rhost, root, settle }) => {
    const tick = [...rhost._intervals.values()][0].fn;
    tick();
    await settle();
    assert.ok(held.release, 'ENTER: the tick is waiting on the board');
    buttonLabelled(root, '+ New ticket').click();
    const editor = allByClass(root, 'tv-editor')[0];
    assert.ok(editor, 'ENTER: the editor is open');
    held.release(boardRes({ open: [shaped('t2')], counts: { ...boardRes().counts, open: 1 } }));
    await settle();
    assert.equal(allByClass(root, 'tv-editor')[0], editor);
    assert.deepEqual(allByClass(root, 'tv-id').map((n) => n.textContent), ['t1']);
  });
});

test('the pane: onShow still paints "Loading…" while the board is on its way', async () => {
  const held = heldBoard();
  await withDom(crudAnswers({ board: held.answer }), async ({ rhost, root, settle }) => {
    assert.doesNotMatch(textOf(root).join('\n'), /Loading…/, 'ENTER: the first board is painted');
    await rhost._pane.onShow();
    await settle();
    assert.ok(held.release, 'ENTER: onShow asked for the board and is waiting on it');
    assert.match(textOf(root).join('\n'), /Loading…/);
    held.release(boardRes());
    await settle();
  });
});

// ── what a ticket cost ──────────────────────────────────────────────────────
//
// The four rows are the four ANSWERS the engine can give, and the pairs that
// must not collapse into each other are the point: a done ticket with a figure
// vs one whose figure is null (`cost unknown`, never `$0` — that ticket burned
// real money nobody could attribute), and an open ticket the wire can price vs
// one it cannot (nothing at all, which is the normal case and must not paint as
// free work).

test('a DONE ticket renders hand + review as one figure, with the split in the tooltip', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 0 })]),
    board: boardRes({
      open: [],
      recent: [shaped('t803', {
        state: 'done', closedAt: Date.now() - HOUR, closedBy: 'hand',
        cost: { usd: 21.64, reviewsUsd: 3.10, rounds: 1, attribution: 'seat', live: false },
      })],
    }),
  }, ({ root }) => {
    const text = textOf(root).join('\n');
    assert.ok(text.includes('~$24.74'), `the row must show hand+review summed\n--- got ---\n${text}`);
    const cell = allByClass(root, 'tv-cost')[0];
    assert.ok(cell, 'the figure rides a tv-cost span');
    assert.match(cell.title, /hand \$21\.64/, 'the tooltip splits out the hand');
    assert.match(cell.title, /review \$3\.10/, 'and the review rounds');
  });
});

test('an OPEN ticket the wire can price says the number is LIVE', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({
      open: [shaped('t9', { cost: { usd: 8.10, reviewsUsd: null, rounds: 0, attribution: 'live', live: true } })],
      counts: { ...boardRes().counts, open: 1 },
    }),
  }, ({ root }) => {
    const text = textOf(root).join('\n');
    // The marker is what stops a lead reading a mid-flight figure as final.
    assert.ok(text.includes('~$8.10 ·live'), `an open row shows a live figure\n--- got ---\n${text}`);
    assert.match(classesOf(root).join(' '), /tv-cost-live/);
  });
});

test('an open ticket with NO telemetry renders no cost at all, never $0', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({
      open: [shaped('t9', { cost: null })],
      counts: { ...boardRes().counts, open: 1 },
    }),
  }, ({ root }) => {
    const text = textOf(root).join('\n');
    assert.ok(!/\$/.test(text), `no dollar figure anywhere on a priceless row\n--- got ---\n${text}`);
    assert.equal(allByClass(root, 'tv-cost').length, 0, 'and no empty cost cell either');
  });
});

test('a done ticket nobody could attribute says COST UNKNOWN, not zero', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 0 })]),
    board: boardRes({
      open: [],
      recent: [shaped('t900', {
        state: 'done', closedAt: Date.now() - HOUR, closedBy: 'lead',
        cost: { usd: null, reviewsUsd: null, rounds: 0, attribution: 'seat-lifetime', live: false },
      })],
    }),
  }, ({ root }) => {
    const text = textOf(root).join('\n');
    assert.ok(text.includes('cost unknown'), `an unattributable ticket says so\n--- got ---\n${text}`);
    // ENTER: the assertion above is only worth anything if the alternative it
    // denies would have been visible — a `$0.00` renders as text like any other.
    assert.ok(!text.includes('$0'), 'a false zero is the exact thing this row must never show');
    assert.match(allByClass(root, 'tv-cost')[0].title, /upper bound/,
      'the tooltip says WHY it is unknown — the seat outlives the ticket');
  });
});

test('the board header carries the team total when the ledger has one', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({ open: [shaped('t1')], counts: { ...boardRes().counts, open: 1 } }),
    teamCost: {
      ok: true, team: 'alpha', since: Date.parse('2026-07-01T00:00:00Z'),
      usd: { tickets: 3691, reviews: 494, standing: 27, total: 4212 },
      counts: { tickets: 442, reviews: 262, standing: 3, unattributed: 44, unpriced: 0 },
    },
  }, ({ root }) => {
    const text = textOf(root).join('\n');
    assert.ok(text.includes('team alpha: ~$4,212'), `the header shows the team total\n--- got ---\n${text}`);
    assert.equal(allByClass(root, 'tv-team-cost')[0].title,
      'Ledger since 2026-07-01: tickets ~$3,691 over 442 hands (44 unattributed) · reviews ~$494 over 262 rounds · standing seats ~$27.00 (3). The per-ticket figure on a row is its hand alone.');
  });
});

test('teamCostTitle omits zero parentheticals, singularises one round, and drops the date without since', () => {
  assert.equal(viewer.teamCostTitle({
    ok: true, team: 'beta', since: null,
    usd: { tickets: 10, reviews: 1, standing: 0, total: 11 },
    counts: { tickets: 2, reviews: 1, standing: 0, unattributed: 0, unpriced: 0 },
  }), 'Ledger: tickets ~$10.00 over 2 hands · reviews ~$1.00 over 1 round · standing seats ~$0.00. The per-ticket figure on a row is its hand alone.');
});

test('teamCostTitle falls back to the bare head for a since outside the Date range, and singularises one hand', () => {
  assert.equal(viewer.teamCostTitle({
    ok: true, team: 'beta', since: 1e16,
    usd: { tickets: 10, reviews: 1, standing: 0, total: 11 },
    counts: { tickets: 1, reviews: 2, standing: 0, unattributed: 0, unpriced: 0 },
  }), 'Ledger: tickets ~$10.00 over 1 hand · reviews ~$1.00 over 2 rounds · standing seats ~$0.00. The per-ticket figure on a row is its hand alone.');
});

test('a project with no team gets no cost header rather than a zero one', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({ open: [shaped('t1')], counts: { ...boardRes().counts, open: 1 } }),
    teamCost: { ok: true, team: '', usd: null, counts: null, since: null },
  }, ({ root }) => {
    assert.equal(allByClass(root, 'tv-team-cost').length, 0);
    assert.ok(!/\$/.test(textOf(root).join('\n')), 'no figure at all when there is no ledger');
  });
});

test('a teamCost read that FAILED leaves the board intact and silent', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({ open: [shaped('t1')], counts: { ...boardRes().counts, open: 1 } }),
    teamCost: { ok: false, error: 'could not read cost.jsonl' },
  }, ({ root }) => {
    const text = textOf(root).join('\n');
    // The board is the deliverable; a cost line is a garnish and must never
    // take the rows down with it.
    assert.ok(text.includes('t1'), 'the rows still render');
    assert.equal(allByClass(root, 'tv-team-cost').length, 0, 'and the failed total renders nothing');
  });
});

function closedRes(over = {}) {
  return { ok: true, rows: [], total: 0, offset: 0, limit: 50, ...over };
}

function closedRow(id, over = {}) {
  return { id, title: `title ${id}`, state: 'done', assignee: 'hand', closedAt: Date.now() - HOUR, verdict: null, rounds: 0, ...over };
}

function closedBoard(over = {}) {
  return {
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({
      open: [shaped('t1', { title: 'the open one' })],
      counts: { ...boardRes().counts, open: 1, done: 12, cancelled: 3 },
    }),
    ...over,
  };
}

function summaryNode(root) {
  return allByClass(root, 'tv-summary')[0] || null;
}

test('the done/cancelled trailer is a BUTTON that opens the closed list, and a plain line when there is nothing closed', async () => {
  await withDom(closedBoard({ closed: closedRes() }), async ({ root, rhost, settle }) => {
    const line = summaryNode(root);
    assert.ok(line, 'ENTER: the trailer really rendered');
    assert.match(String(line.className), /tv-summary-link/);
    assert.equal(line.title, 'Browse closed tickets');
    assert.equal(line.tabIndex, 0, 'reachable by keyboard, not mouse-only');

    line.click();
    await settle();
    const asked = rhost._calls.filter((c) => c.method === 'closed');
    assert.equal(asked.length, 1);
    assert.deepEqual(asked[0].arg, { project: 'proj-1234abcd', state: 'all', offset: 0, limit: 50 });
  });

  await withDom({
    projects: projectsRes([projectRow({ open: 1 })]),
    board: boardRes({
      open: [shaped('t1')],
      counts: { ...boardRes().counts, open: 1, done: 0, cancelled: 0, malformed: 2 },
    }),
  }, async ({ root, rhost, settle }) => {
    const line = summaryNode(root);
    assert.ok(line, 'ENTER: a trailer with only unreadable records still renders');
    assert.doesNotMatch(String(line.className), /tv-summary-link/,
      'nothing closed means nothing to browse, so the line is not a door');
    line.click();
    await settle();
    assert.equal(rhost._calls.filter((c) => c.method === 'closed').length, 0);
  });
});

test('a closed row shows its outcome, and clicking it opens that ticket\'s history', async () => {
  await withDom(closedBoard({
    closed: closedRes({
      rows: [
        closedRow('t40', { title: 'the cache one', verdict: 'ACCEPT', rounds: 2 }),
        closedRow('t41', { title: 'the abandoned one', state: 'cancelled', assignee: '', verdict: null, rounds: 0 }),
      ],
      total: 2,
    }),
    ticket: (arg) => ({ ok: true, ticket: detail(arg.id, { spec: `deep in ${arg.id}` }) }),
  }), async ({ root, rhost, settle }) => {
    summaryNode(root).click();
    await settle();

    const text = textOf(root).join('\n');
    assert.match(text, /t40/);
    assert.match(text, /the cache one/);
    assert.match(text, /ACCEPT/);
    assert.match(text, /2 rounds/);
    assert.match(text, /closed 1h ago/);
    assert.match(text, /unassigned/, 'a row nobody held says so rather than showing a blank');
    assert.match(text, /cancelled/);
    assert.match(classesOf(root).join(' '), /tv-verdict-accept/);

    headOf(root, 't40').click();
    await settle();
    const opened = rhost._calls.filter((c) => c.method === 'ticket');
    assert.equal(opened.length, 1);
    assert.equal(opened[0].arg.id, 't40');
    assert.match(textOf(root).join('\n'), /deep in t40/);
  });
});

test('the pager disables the edge it is at and walks the other way', async () => {
  await withDom(closedBoard({
    closed: closedRes({ rows: Array.from({ length: 50 }, (_, i) => closedRow(`t${i}`)), total: 120, offset: 0 }),
  }), async ({ root, rhost, settle }) => {
    summaryNode(root).click();
    await settle();

    assert.match(textOf(root).join('\n'), /1–50 of 120/);
    assert.equal(buttonLabelled(root, 'Newer').disabled, true, 'there is nothing newer than the first page');
    assert.equal(buttonLabelled(root, 'Older').disabled, false);

    buttonLabelled(root, 'Older').click();
    await settle();
    const asked = rhost._calls.filter((c) => c.method === 'closed');
    assert.equal(asked.length, 2);
    assert.deepEqual(asked[1].arg, { project: 'proj-1234abcd', state: 'all', offset: 50, limit: 50 });
  });

  await withDom(closedBoard({
    closed: closedRes({ rows: Array.from({ length: 20 }, (_, i) => closedRow(`t${i}`)), total: 120, offset: 100 }),
  }), async ({ root, settle }) => {
    summaryNode(root).click();
    await settle();
    assert.match(textOf(root).join('\n'), /101–120 of 120/);
    assert.equal(buttonLabelled(root, 'Older').disabled, true, 'the last page has nothing older');
    assert.equal(buttonLabelled(root, 'Newer').disabled, false);
  });
});

test('picking a state filter re-asks from the FIRST page, not from wherever the reader was', async () => {
  await withDom(closedBoard({
    closed: (arg) => closedRes({ rows: [closedRow(`t${arg.offset}`)], total: 120, offset: arg.offset }),
  }), async ({ root, rhost, settle }) => {
    summaryNode(root).click();
    await settle();
    buttonLabelled(root, 'Older').click();
    await settle();
    assert.match(textOf(root).join('\n'), /51–51 of 120/, 'ENTER: the reader really walked off page one');

    buttonLabelled(root, 'Done').click();
    await settle();
    const asked = rhost._calls.filter((c) => c.method === 'closed');
    assert.deepEqual(asked[asked.length - 1].arg,
      { project: 'proj-1234abcd', state: 'done', offset: 0, limit: 50 });
  });
});

test('a closed list that FAILED and one that is EMPTY do not paint the same', async () => {
  await withDom(closedBoard({ closed: { ok: false, error: 'tickets.json is not valid JSON' } }),
    async ({ root, settle }) => {
      summaryNode(root).click();
      await settle();
      const text = textOf(root).join('\n');
      assert.match(text, /Could not list closed tickets/);
      assert.match(text, /not valid JSON/);
      assert.match(classesOf(root).join(' '), /tv-error/);
      assert.doesNotMatch(text, /no closed tickets/);
    });

  await withDom(closedBoard({ closed: closedRes() }), async ({ root, settle }) => {
    summaryNode(root).click();
    await settle();
    assert.match(textOf(root).join('\n'), /no closed tickets/);
    assert.doesNotMatch(classesOf(root).join(' '), /tv-error/);
  });
});

test('a closed row\'s title and verdict render as TEXT, never as elements', async () => {
  await withDom(closedBoard({
    closed: closedRes({
      rows: [closedRow('t40', { title: 'title <b>bold</b> <img src=x onerror="boom()">', verdict: 'ACCEPT <b>bold</b>' })],
      total: 1,
    }),
  }), async ({ root, settle }) => {
    summaryNode(root).click();
    await settle();
    const text = textOf(root).join('\n');
    assert.match(text, /title <b>bold<\/b>/);
    assert.match(text, /ACCEPT <b>bold<\/b>/);
    assert.equal(root.querySelector('b'), null, 'and never became an element');
    assert.equal(root.querySelector('img'), null);
  });
});

test('Back from a closed row returns to the closed list at the same page and filter', async () => {
  await withDom(closedBoard({
    closed: (arg) => closedRes({
      rows: [closedRow(`t${arg.offset}`, { title: `page at ${arg.offset} of ${arg.state}` })],
      total: 120,
      offset: arg.offset,
    }),
    ticket: (arg) => ({ ok: true, ticket: detail(arg.id, { spec: 'deep in the history' }) }),
  }), async ({ root, rhost, settle }) => {
    summaryNode(root).click();
    await settle();
    buttonLabelled(root, 'Done').click();
    await settle();
    buttonLabelled(root, 'Older').click();
    await settle();
    assert.match(textOf(root).join('\n'), /page at 50 of done/, 'ENTER: the reader is on page two of the done filter');

    headOf(root, 't50').click();
    await settle();
    assert.match(textOf(root).join('\n'), /deep in the history/, 'ENTER: the row really opened');

    const boardsBefore = rhost._calls.filter((c) => c.method === 'board').length;
    buttonLabelled(root, '← Back').click();
    await settle();

    const asked = rhost._calls.filter((c) => c.method === 'closed');
    assert.deepEqual(asked[asked.length - 1].arg,
      { project: 'proj-1234abcd', state: 'done', offset: 50, limit: 50 });
    assert.match(textOf(root).join('\n'), /page at 50 of done/, 'and the same page is on screen');
    assert.equal(rhost._calls.filter((c) => c.method === 'board').length, boardsBefore,
      'the board is not re-read: it is not what the reader was looking at');
  });
});

test('Back from the closed LIST returns to the board, and selecting a project forgets the list', async () => {
  await withDom(closedBoard({ closed: closedRes({ rows: [closedRow('t40')], total: 1 }) }),
    async ({ root, rhost, settle }) => {
      summaryNode(root).click();
      await settle();
      const boardsBefore = rhost._calls.filter((c) => c.method === 'board').length;

      buttonLabelled(root, '← Back').click();
      await settle();

      assert.match(textOf(root).join('\n'), /the open one/, 'the board is back');
      assert.ok(rhost._calls.filter((c) => c.method === 'board').length > boardsBefore,
        'and it was re-read rather than restored from a stale render');
    });
});

test('every event kind a record carries lands under exactly the chip the design names', () => {
  const table = [
    ['add', 'Filed'],
    ['start', 'Working'],
    ['assign', 'Working'],
    ['nudge', 'Working'],
    ['early-wake', 'Working'],
    ['done', 'Review'],
    ['verdict', 'Review'],
    ['reject', 'Review'],
    ['respec', 'Review'],
    ['verify-hold', 'Review'],
    ['merged', 'Landed'],
    ['accept', 'Landed'],
    ['merge-failed', 'Trouble'],
    ['cancel', 'Trouble'],
    ['undelivered', 'Trouble'],
  ];
  for (const [kind, chip] of table) assert.equal(viewer.feedChipFor(kind), chip, kind);
  assert.equal(viewer.feedChipFor('something-new'), null);
  assert.deepStrictEqual(viewer.FEED_CHIPS.map(([label]) => label), ['Filed', 'Working', 'Review', 'Landed', 'Trouble']);
});

function feedBoard(feed) {
  return { projects: projectsRes([projectRow()]), board: boardRes(), feed };
}

test('the Feed switch asks `feed` and paints a row per event, with day separators', async () => {
  const at = new Date(2026, 8, 27, 9, 5).getTime();
  const earlier = new Date(2026, 8, 26, 23, 40).getTime();
  const rows = [
    { at, id: 't7', title: 'ship the feed', kind: 'merged', by: 'ticket-loop' },
    { at: earlier, id: 't6', title: 'older', kind: 'add', by: 'lead' },
  ];
  await withDom(feedBoard({ ok: true, rows, limit: 200 }), async ({ root, settle, calls }) => {
    buttonLabelled(root, 'Feed').click();
    await settle();
    assert.deepStrictEqual(calls.filter((c) => c.method === 'feed').map((c) => c.arg), [{ project: 'proj-1234abcd' }]);
    const feedRows = allByClass(root, 'tv-feed-row').map((n) => n.textContent);
    assert.deepStrictEqual(feedRows, [
      '09:05 · t7 · merged · by ticket-loop · ship the feed',
      '23:40 · t6 · add · by lead · older',
    ]);
    assert.deepStrictEqual(allByClass(root, 'tv-feed-day').map((n) => n.textContent), ['2026-09-27', '2026-09-26']);
    assert.ok(buttonLabelled(root, 'Refresh'), 'a Refresh button, since nothing re-reads on a timer');
  });
});

test('a Feed chip narrows the rows to its kinds, and a row opens the ticket detail', async () => {
  const rows = [
    { at: 3000, id: 't7', title: 'a', kind: 'merged', by: 'ticket-loop' },
    { at: 2000, id: 't8', title: 'b', kind: 'undelivered', by: 'lead' },
  ];
  await withDom({ ...feedBoard({ ok: true, rows, limit: 200 }), ticket: { ok: false, error: 'nope' } },
    async ({ root, settle, calls }) => {
      buttonLabelled(root, 'Feed').click();
      await settle();
      buttonLabelled(root, 'Trouble').click();
      await settle();
      const shown = allByClass(root, 'tv-feed-row');
      assert.deepStrictEqual(shown.map((n) => n.dataset.tvKind), ['undelivered']);
      shown[0].click();
      await settle();
      assert.deepStrictEqual(calls.filter((c) => c.method === 'ticket').map((c) => c.arg), [{ project: 'proj-1234abcd', id: 't8' }]);
    });
});

test('an empty feed says history starts now, and a failed one does not paint the same', async () => {
  await withDom(feedBoard({ ok: true, rows: [], limit: 200 }), async ({ root, settle }) => {
    buttonLabelled(root, 'Feed').click();
    await settle();
    assert.match(textOf(root).join('\n'), /No ticket events yet — history is recorded from this release on\./);
    assert.doesNotMatch(classesOf(root).join(' '), /tv-error/);
  });
  await withDom(feedBoard({ ok: false, error: 'tickets.json is not valid JSON' }), async ({ root, settle }) => {
    buttonLabelled(root, 'Feed').click();
    await settle();
    const text = textOf(root).join('\n');
    assert.match(text, /Could not read this project's ticket events: tickets.json is not valid JSON/);
    assert.doesNotMatch(text, /No ticket events yet/);
  });
});

function seatStub(state) {
  return {
    active: () => state.name,
    listWorkspace: async () => {
      if (state.reject) throw new Error('listWorkspace down');
      return state.rows;
    },
  };
}

function selectedKey(root) {
  const selects = allByClass(root, 'tv-project-select');
  assert.equal(selects.length, 1);
  return selects[0].value;
}

const alphaRow = projectRow({ key: 'alpha-1111', root: '/p/alpha', team: 'alpha' });
const betaRow = projectRow({ key: 'beta-2222', root: '/p/beta', team: 'beta' });
const gammaRow = projectRow({ key: 'gamma-3333', root: '/p/gamma', team: 'gamma' });

test('follow: onShow selects the active seat\'s team project over an earlier selection', async () => {
  const state = { name: null, rows: [] };
  await withDom(crudAnswers({ projects: projectsRes([betaRow, alphaRow]) }), async ({ rhost, root, settle }) => {
    assert.equal(selectedKey(root), 'beta-2222', 'ENTER: no active seat falls to the first project');
    state.name = 'hand-1';
    state.rows = [{ name: 'hand-0', cwd: '/p/beta', team: 'beta' }, { name: 'hand-1', cwd: '/elsewhere', team: 'alpha' }];
    await rhost._pane.onShow();
    await settle();
    assert.equal(selectedKey(root), 'alpha-1111');
  }, { sessions: seatStub(state) });
});

test('follow: with no team the deepest root holding the seat\'s cwd wins', async () => {
  const outer = projectRow({ key: 'outer-1', root: '/r/outer', team: '' });
  const inner = projectRow({ key: 'inner-2', root: '/r/outer/inner', team: '' });
  const state = { name: 'hand-1', rows: [{ name: 'hand-1', cwd: '/r/outer/inner/x', team: null }] };
  await withDom(crudAnswers({ projects: projectsRes([outer, inner]) }), async ({ root }) => {
    assert.equal(selectedKey(root), 'inner-2');
  }, { sessions: seatStub(state) });
});

test('follow: a root is not a prefix of a sibling folder that merely starts with its name', async () => {
  const other = projectRow({ key: 'other-1', root: '/z', team: '' });
  const outer = projectRow({ key: 'outer-2', root: '/r/outer', team: '' });
  const state = { name: 'hand-1', rows: [{ name: 'hand-1', cwd: '/r/outerX', team: null }] };
  await withDom(crudAnswers({ projects: projectsRes([other, outer]) }), async ({ root }) => {
    assert.equal(selectedKey(root), 'other-1');
  }, { sessions: seatStub(state) });
});

test('follow: no matching project keeps the previous selection, not the first row', async () => {
  const state = { name: 'hand-1', rows: [{ name: 'hand-1', cwd: '/p/alpha', team: 'alpha' }] };
  await withDom(crudAnswers({ projects: projectsRes([betaRow, alphaRow]) }), async ({ rhost, root, settle }) => {
    assert.equal(selectedKey(root), 'alpha-1111', 'ENTER: the seat\'s team project is selected');
    state.rows = [{ name: 'hand-1', cwd: '/nowhere', team: 'zeta' }];
    await rhost._pane.onShow();
    await settle();
    assert.equal(selectedKey(root), 'alpha-1111');
  }, { sessions: seatStub(state) });
});

test('follow: a project picked after onShow survives a poll tick', async () => {
  const state = { name: 'hand-1', rows: [{ name: 'hand-1', cwd: '/p/alpha', team: 'alpha' }] };
  await withDom(crudAnswers({ projects: projectsRes([alphaRow, gammaRow]) }), async ({ rhost, root, settle }) => {
    assert.equal(selectedKey(root), 'alpha-1111', 'ENTER: onShow followed the seat');
    allByClass(root, 'tv-project-select')[0].change('gamma-3333');
    await settle();
    [...rhost._intervals.values()][0].fn();
    await settle();
    assert.equal(selectedKey(root), 'gamma-3333');
  }, { sessions: seatStub(state) });
});

test('follow: a rejecting listWorkspace does not throw and keeps the selection', async () => {
  const state = { name: 'hand-1', rows: [{ name: 'hand-1', cwd: '/p/alpha', team: 'alpha' }] };
  await withDom(crudAnswers({ projects: projectsRes([betaRow, alphaRow]) }), async ({ rhost, root, settle, logged }) => {
    assert.equal(selectedKey(root), 'alpha-1111', 'ENTER: onShow followed the seat');
    state.reject = true;
    await rhost._pane.onShow();
    await settle();
    assert.equal(selectedKey(root), 'alpha-1111');
    assert.deepEqual(logged, []);
  }, { sessions: seatStub(state) });
});

test('follow: a root with a trailing slash still matches the seat\'s cwd equal to it', async () => {
  const other = projectRow({ key: 'other-1', root: '/z', team: '' });
  const outer = projectRow({ key: 'outer-2', root: '/r/outer/', team: '' });
  const state = { name: 'hand-1', rows: [{ name: 'hand-1', cwd: '/r/outer', team: null }] };
  await withDom(crudAnswers({ projects: projectsRes([other, outer]) }), async ({ root }) => {
    assert.equal(selectedKey(root), 'outer-2');
  }, { sessions: seatStub(state) });
});

test('follow: a project picked while the follow reload is in flight is not overridden when it lands', async () => {
  const state = { name: 'hand-1', rows: [{ name: 'hand-1', cwd: '/p/alpha', team: 'alpha' }] };
  const answers = crudAnswers({ projects: projectsRes([alphaRow, gammaRow]) });
  await withDom(answers, async ({ rhost, root, settle }) => {
    assert.equal(selectedKey(root), 'alpha-1111', 'ENTER: onShow followed the seat');
    let land;
    answers.projects = () => new Promise((r) => { land = r; });
    rhost._pane.onShow();
    await settle();
    assert.equal(typeof land, 'function', 'ENTER: the follow reload is waiting on projects');
    allByClass(root, 'tv-project-select')[0].change('gamma-3333');
    await settle();
    land(projectsRes([alphaRow, gammaRow]));
    await settle();
    assert.equal(selectedKey(root), 'gamma-3333');
  }, { sessions: seatStub(state) });
});

test('project select: each option carries its label and non-zero counts; an unreadable project shows ! and no counts', async () => {
  const leaf = projectRow({ key: 'leaf-1', leaf: 'leaf', team: 'team', root: '/l', open: 3, stalled: 1, backlog: 0, parked: 2 });
  const bad = projectRow({ key: 'bad-2', leaf: 'bad', team: '', root: '/b', open: 0, error: 'registry unreadable' });
  await withDom(crudAnswers({ projects: projectsRes([leaf, bad]) }), async ({ root }) => {
    const select = allByClass(root, 'tv-project-select')[0];
    assert.deepEqual(select.children.map((o) => o.textContent), [
      'leaf · team · 3 open · 1 stalled · 2 parked',
      'bad · !',
    ]);
    assert.deepEqual(select.children.map((o) => o.value), ['leaf-1', 'bad-2']);
    assert.deepEqual(select.children.map((o) => o.title), ['leaf-1\n/l', 'bad-2\n/b']);
  });
});

test('project select: changing it to gamma fetches gamma\'s board and shows gamma\'s chips beside it', async () => {
  const alpha = projectRow({ key: 'alpha-1111', root: '/p/alpha', team: 'alpha', open: 1 });
  const gamma = projectRow({ key: 'gamma-3333', root: '/p/gamma', team: 'gamma', open: 4, stalled: 2 });
  await withDom(crudAnswers({ projects: projectsRes([alpha, gamma]) }), async ({ root, calls, settle }) => {
    const chips = () => textOf(allByClass(root, 'tv-project-chips')[0]);
    assert.deepEqual(chips(), ['1 open'], 'ENTER: alpha\'s chips are showing');
    const select = allByClass(root, 'tv-project-select')[0];
    select.change('gamma-3333');
    await settle();
    assert.equal(calls.filter((c) => c.method === 'board').at(-1).arg, 'gamma-3333');
    assert.deepEqual(chips(), ['2', '4 open']);
    assert.deepEqual(allByClass(root, 'tv-team-stalled').map((c) => c.title), ['2 open ticket(s) quiet past the stall threshold']);
  });
});

test('project select: a poll tick while it has focus keeps the same node and focus, and updates the counts in place', async () => {
  const counts = { open: 1 };
  const answers = crudAnswers({ projects: () => projectsRes([projectRow({ open: counts.open })]) });
  await withDom(answers, async ({ rhost, root, calls, settle }) => {
    const tick = [...rhost._intervals.values()][0].fn;
    const select = allByClass(root, 'tv-project-select')[0];
    assert.equal(select.children[0].textContent, 'proj · alpha · 1 open', 'ENTER: the first count');
    global.document.activeElement = select;
    try {
      const before = calls.filter((c) => c.method === 'projects').length;
      counts.open = 5;
      tick();
      await settle();
      assert.equal(calls.filter((c) => c.method === 'projects').length, before + 1, 'the tick re-read the projects');
      assert.strictEqual(allByClass(root, 'tv-project-select')[0], select);
      assert.equal(select.children[0].textContent, 'proj · alpha · 5 open');
      assert.strictEqual(global.document.activeElement, select);
    } finally {
      delete global.document.activeElement;
    }
  });
});

test('t2382: a ticket held at verify: box shows its reason on the board, and a row without one shows no hold mark', async () => {
  await withDom({
    projects: projectsRes([projectRow({ open: 0 })]),
    board: boardRes({
      recent: [
        shaped('t8', { state: 'done', closedAt: Date.now() - HOUR, closedBy: 'hand', boxHold: 'no share' }),
        shaped('t9', { state: 'done', closedAt: Date.now() - HOUR, closedBy: 'hand' }),
      ],
      counts: { ...boardRes().counts, done: 2 },
    }),
  }, ({ root }) => {
    const text = textOf(root);
    assert.deepStrictEqual(text.filter((s) => /^held: /.test(s)), ['held: box — no share']);
    assert.deepStrictEqual(classesOf(root).filter((c) => c === 'tv-box-hold'), ['tv-box-hold']);
  });
});
