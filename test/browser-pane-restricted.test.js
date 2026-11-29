'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createScheduler, isRestricted, RESTRICTED_OK } = require('../plugins/browser-pane/scheduler');
const { parseLine, toCommand, SUBCOMMANDS } = require('../plugins/browser-pane/grammar');
const { linkOf, followLink, restrictedAct } = require('../plugins/browser-pane/child');
const R = require('../plugins/browser-pane/replies');

process.env.TMPDIR = mkTmpRoot('clodex-bp-restricted-');

const PAGE = { url: 'https://portal.example.com/bills', title: 'My Bills', doc: 1 };
const DEFAULTS = {
  open: (a) => ({ status: 200, url: a.url, title: 'Bills', doc: 1, idle: { ok: true, ms: 1000 }, login: {} }),
  read: () => ({ ...PAGE, contentType: 'text/html', text: 'My Bills', elements: ['[1] button View'], truncated: false, frames: [], login: {} }),
  click: () => ({ kind: 'button', label: 'View', navigated: false, idle: { ok: true, ms: 1200 }, ...PAGE }),
  type: () => ({ kind: 'input:text', label: 'Find', navigated: false, idle: { ok: true, ms: 900 }, ...PAGE }),
  select: () => ({ value: '2026-08', text: 'August 2026', navigated: false, idle: { ok: true, ms: 1000 }, ...PAGE }),
  key: () => ({ navigated: false, idle: { ok: true, ms: 400 }, ...PAGE }),
};

function harness(script = {}) {
  const calls = [];
  const notices = [];
  const client = {
    request(op, args, meta) {
      calls.push([op, args]);
      const fn = script[op] || DEFAULTS[op];
      return Promise.resolve().then(() => fn(args, meta));
    },
  };
  let stored = null;
  const storage = { get: () => stored, set: (v) => { stored = JSON.parse(JSON.stringify(v)); } };
  const sched = createScheduler({ client, storage, mirror: new Map(), now: () => 1000000, onRestricted: (n) => notices.push(n) });
  const out = [];
  const handle = { name: 'hand-a', type: 'claude', inject: (text) => out.push(text.replace(/ → @\S+ $/, ' → @FILE')) };
  const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
  const run = async (lines) => {
    for (const line of lines) sched.submit(handle, typeof line === 'string' ? toCommand(parseLine(line)) : line);
    await settle();
    return out.splice(0);
  };
  const restrict = (on) => storage.set({ ...(storage.get() || { v: 1, services: {} }), restricted: on ? { utility: true } : {} });
  return { sched, run, calls, notices, restrict, storage };
}

async function opened(script) {
  const h = harness(script);
  await h.run(['[agent:browser open utility] https://portal.example.com/bills', '[agent:browser read utility]']);
  h.calls.length = 0;
  return h;
}

const REFUSED = (action) => `[agent:browser] error: utility is set to restricted interaction by the operator: ${action} is refused (open, read, scroll and links work)`;

test('restricted: type, key and select are refused in the scheduler and no request reaches the child, --confirm included', async () => {
  const h = await opened();
  h.restrict(true);
  assert.deepStrictEqual(await h.run([
    '[agent:browser type utility 1] hello',
    '[agent:browser key utility] Enter',
    '[agent:browser select utility 1] August 2026',
    '[agent:browser type utility 1 --confirm] hello',
    '[agent:browser key utility --confirm] Enter',
    '[agent:browser click utility 1 --to=dl]',
  ]), [REFUSED('type'), REFUSED('key'), REFUSED('select'), REFUSED('type'), REFUSED('key'), REFUSED('click --to')]);
  assert.deepStrictEqual(h.calls, []);
  assert.deepStrictEqual(h.notices.map((n) => n.action), ['type', 'key', 'select', 'type', 'key', 'click --to']);
  assert.deepStrictEqual(h.notices[0], { seat: 'hand-a', service: 'utility', action: 'type' });
});

test('restricted: the allow list is checked verb by verb against SUBCOMMANDS, and a verb missing from it is refused', async () => {
  const ROWS = [
    ['open', true], ['read', true], ['click', true], ['type', false], ['key', false], ['scroll', true], ['back', true], ['forward', true],
    ['select', false], ['download', true], ['screenshot', true], ['inspect', true], ['wait', true], ['services', true], ['release', true],
    ['close', true], ['note', true],
  ];
  assert.deepStrictEqual(ROWS.map((r) => r[0]), SUBCOMMANDS);
  for (const [verb, allowed] of ROWS) assert.strictEqual(RESTRICTED_OK.has(verb), allowed, verb);
  const h = await opened();
  h.restrict(true);
  assert.deepStrictEqual(await h.run([{ sub: 'frob', service: 'utility' }]), [REFUSED('frob')]);
  assert.deepStrictEqual(h.calls, []);
});

test('restricted: a type queued before the switch went on is refused when it leaves the queue', async () => {
  let release = false;
  const page = { ...PAGE, contentType: 'text/html', text: 'x', elements: [], truncated: false, frames: [], login: {} };
  const h = await opened({ read: () => (release === false ? page : new Promise((r) => { release = () => r(page); })) });
  release = null;
  await h.run(['[agent:browser read utility]', '[agent:browser type utility 1] hello']);
  h.restrict(true);
  release();
  const out = await h.run([]);
  assert.strictEqual(out.length, 2);
  assert.strictEqual(out[1], REFUSED('type'));
  assert.deepStrictEqual(h.calls.map((c) => c[0]), ['read']);
});

test('restricted: a click goes to the child with --confirm intact; a followed link replies as an open does', async () => {
  const h = await opened({ click: () => ({ status: 200, url: 'https://x.test/a', title: 'A', doc: 2, idle: { ok: true, ms: 1000 }, login: {}, followed: 1 }) });
  h.restrict(true);
  assert.deepStrictEqual(await h.run(['[agent:browser click utility 1 --confirm]']), [
    '[agent:browser] opened utility · 200 · "A" · https://x.test/a · login: none · idle 1.0s · next: read · followed link 1 without clicking',
  ]);
  assert.deepStrictEqual(h.calls.map((c) => [c[0], c[1].confirm]), [['click', true]]);
});

test('restricted replies: a followed --text link that got a new number says (numbered now)', () => {
  const r = { status: 200, url: 'https://x.test/a', title: 'A', doc: 2, idle: { ok: true, ms: 1000 }, login: {}, followed: 9, fresh: true };
  assert.match(R.followedReply('utility', r), / · followed link 9 \(numbered now\) without clicking$/);
  assert.match(R.followedReply('utility', { ...r, fresh: undefined }), / · followed link 9 without clicking$/);
});

test('restricted: a refusal from the child reaches onRestricted with the command', async () => {
  const err = Object.assign(new Error(R.TEXT.restrictedClick('utility', 1, { kind: 'button', label: 'View' })), { code: 'RESTRICTED' });
  const h = await opened({ click: () => { throw err; } });
  h.restrict(true);
  assert.deepStrictEqual(await h.run(['[agent:browser click utility 1]']), [
    '[agent:browser] error: utility is set to restricted interaction by the operator: click on [1] button "View" is refused — only a link to an http(s) page is followed, without a click (open, read, scroll and links work)',
  ]);
  assert.deepStrictEqual(h.notices, [{ seat: 'hand-a', service: 'utility', action: 'click 1' }]);
});

test('restricted: an unrestricted service clicks exactly as before', async () => {
  const h = await opened();
  h.restrict(false);
  assert.deepStrictEqual(await h.run(['[agent:browser click utility 1]', '[agent:browser type utility 1] hi']), [
    '[agent:browser] clicked utility [1] button "View" · same page · idle 1.2s',
    '[agent:browser] typed utility [1] (2 chars) · same page · idle 0.9s',
  ]);
  assert.deepStrictEqual(h.notices, []);
});

test('restricted: the services reply marks a restricted service; the flag is keyed by profile and only true counts', async () => {
  const h = await opened();
  h.restrict(true);
  assert.deepStrictEqual(await h.run(['[agent:browser services]']), [
    '[agent:browser] services: utility — portal.example.com · unknown · window open · idle · restricted',
  ]);
  assert.strictEqual(isRestricted({ restricted: { utility: true } }, 'utility:riot'), true);
  assert.strictEqual(isRestricted({ restricted: { utility: 'yes' } }, 'utility'), false);
  assert.strictEqual(isRestricted({ restricted: { toString: true } }, 'constructor'), false);
  assert.strictEqual(isRestricted(null, 'utility'), false);
});

function fakeIo(el, { deny = null, text = null, page = 'https://x.test/page' } = {}) {
  const calls = [];
  const io = {
    mutating: async (svc, frame, what, body) => { calls.push(['mutating', what]); return body(); },
    textTarget: async (svc, t) => { calls.push(['textTarget', t]); return { n: text, fresh: true }; },
    resolve: async (svc, n) => { calls.push(['resolve', n]); return el; },
    policyDenies: (svc, url, by) => { calls.push(['policy', url, by]); return deny; },
    deniedError: (svc, url, hit, verb) => Object.assign(new Error(R.TEXT.denied(url, hit.pattern, null, verb)), { code: 'DENIED' }),
    describe: (svc, what) => calls.push(['describe', what]),
    load: async (svc, url) => { calls.push(['load', url]); return { status: 200, idle: { ok: true, ms: 5 } }; },
    pageUrl: () => page,
  };
  return { io, calls };
}

const SVC = { name: 'gdrive', restricted: true };
const LINK = { tag: 'a', kind: 'link', label: 'Report', href: 'https://x.test/a', consequential: null };

test('restricted child: a click on an http(s) link loads its href through load and dispatches no input event', async () => {
  const { io, calls } = fakeIo(LINK);
  const r = await followLink(SVC, { op: 'click' }, { n: 4 }, io);
  assert.deepStrictEqual(r, { status: 200, idle: { ok: true, ms: 5 }, followed: 4 });
  assert.deepStrictEqual(calls, [
    ['mutating', 'follow [4]'], ['resolve', 4], ['policy', 'https://x.test/a', 'agent'], ['describe', 'follow [4] "Report"'], ['load', 'https://x.test/a'],
  ]);
});

test('restricted child: a --text target resolves to its number and follows the same way', async () => {
  const { io, calls } = fakeIo(LINK, { text: 9 });
  const r = await followLink(SVC, { op: 'click' }, { byText: 'Report' }, io);
  assert.deepStrictEqual(r, { status: 200, idle: { ok: true, ms: 5 }, followed: 9, fresh: true });
  assert.deepStrictEqual(calls.map((c) => c[0]), ['mutating', 'textTarget', 'resolve', 'policy', 'describe', 'load']);
});

const REFUSE_ROWS = [
  ['a button', { tag: 'button', kind: 'button', label: 'Delete', href: '' }, '[4] button "Delete"'],
  ['an <a> without href', { tag: 'a', kind: 'clickable', label: 'Menu', href: '' }, '[4] clickable "Menu"'],
  ['a javascript: link', { tag: 'a', kind: 'link', label: 'Open', href: 'javascript:void(0)' }, '[4] link "Open"'],
  ['a role=button span', { tag: 'span', kind: 'button', label: 'Share', href: '' }, '[4] button "Share"'],
  ['a mailto: link', { tag: 'a', kind: 'link', label: 'Mail', href: 'mailto:a@x.test' }, '[4] link "Mail"'],
];

for (const [name, el, what] of REFUSE_ROWS) {
  test(`restricted child: ${name} is refused, --confirm or not, and nothing loads`, async () => {
    for (const args of [{ n: 4 }, { n: 4, confirm: true }]) {
      const { io, calls } = fakeIo(el);
      await assert.rejects(followLink(SVC, { op: 'click' }, args, io), (e) => e.code === 'RESTRICTED'
        && e.message === `gdrive is set to restricted interaction by the operator: click on ${what} is refused — only a link to an http(s) page is followed, without a click (open, read, scroll and links work)`);
      assert.deepStrictEqual(calls.map((c) => c[0]), ['mutating', 'resolve']);
    }
  });
}

test('restricted child: a consequential link is refused even with --confirm', async () => {
  const { io, calls } = fakeIo({ ...LINK, label: 'Sign out', consequential: 'sign-out' });
  await assert.rejects(followLink(SVC, { op: 'click' }, { n: 4, confirm: true }, io), (e) => e.code === 'RESTRICTED'
    && e.message === 'gdrive is set to restricted interaction by the operator: click on [4] "Sign out", which looks consequential (sign-out), is refused (open, read, scroll and links work)');
  assert.deepStrictEqual(calls.map((c) => c[0]), ['mutating', 'resolve']);
});

test('restricted child: a link the URL policy denies gets the policy refusal and does not load', async () => {
  const { io, calls } = fakeIo(LINK, { deny: { pattern: 'x.test', list: 'global' } });
  await assert.rejects(followLink(SVC, { op: 'click' }, { n: 4 }, io), (e) => e.code === 'DENIED'
    && e.message === 'click refused: https://x.test/a matches denylist pattern "x.test" (global) — ask the operator to change the browser pane denylist in Settings');
  assert.deepStrictEqual(calls.map((c) => c[0]), ['mutating', 'resolve', 'policy']);
});

test('restricted child: --to and every non-click op are refused before the gate', async () => {
  for (const [frame, args, action] of [[{ op: 'click' }, { n: 4, dir: '/w/dl' }, 'click --to'], [{ op: 'type' }, { n: 4, text: 'x' }, 'type'], [{ op: 'key' }, { key: 'Enter' }, 'key'], [{ op: 'select' }, { n: 4 }, 'select']]) {
    const { io, calls } = fakeIo(LINK);
    await assert.rejects(followLink(SVC, frame, args, io), (e) => e.code === 'RESTRICTED' && e.message === `gdrive is set to restricted interaction by the operator: ${action} is refused (open, read, scroll and links work)`);
    assert.deepStrictEqual(calls, []);
  }
});

test('restricted child: linkOf returns the href only for an <a> with an http or https href', () => {
  assert.strictEqual(linkOf('gdrive', 1, { tag: 'a', href: 'http://x.test/' }), 'http://x.test/');
  assert.strictEqual(linkOf('gdrive', 1, LINK), 'https://x.test/a');
  assert.throws(() => linkOf('gdrive', 1, { tag: 'a', href: 'ftp://x.test/' }), (e) => e.code === 'RESTRICTED');
  assert.throws(() => linkOf('gdrive', 1, { tag: 'a', href: 'not a url' }), (e) => e.code === 'RESTRICTED');
  assert.throws(() => linkOf('gdrive', 1, { tag: 'div', href: 'https://x.test/' }), (e) => e.code === 'RESTRICTED');
});

const SAME_PAGE_ROWS = [
  ['https://a.test/p?q=1#', 'refused'],
  ['https://a.test/p?q=1#x', 'refused'],
  ['https://a.test/p?q=2#x', 'followed'],
  ['https://a.test/other', 'followed'],
];

for (const [href, want] of SAME_PAGE_ROWS) {
  test(`restricted child: on https://a.test/p?q=1 a link to ${href} is ${want}`, async () => {
    const { io, calls } = fakeIo({ tag: 'a', kind: 'link', label: 'Top', href, consequential: null }, { page: 'https://a.test/p?q=1' });
    if (want === 'followed') {
      await followLink(SVC, { op: 'click' }, { n: 4 }, io);
      assert.deepStrictEqual(calls.pop(), ['load', href]);
      return;
    }
    await assert.rejects(followLink(SVC, { op: 'click' }, { n: 4 }, io), (e) => e.code === 'RESTRICTED'
      && e.message === 'gdrive is set to restricted interaction by the operator: click on [4] link "Top" is refused — it is a same-page link that needs a click, and following it would do nothing (open, read, scroll and links work)');
    assert.deepStrictEqual(calls.map((c) => c[0]), ['mutating', 'resolve']);
  });
}

test('restricted child: a window opened unrestricted takes the flag from the act frame — a button is refused, an http link is followed, no input is dispatched', async () => {
  const svc = { name: 'gdrive', restricted: false };
  const frameArgs = { n: 4, restricted: true };
  assert.strictEqual(restrictedAct(svc, frameArgs), true);
  assert.strictEqual(restrictedAct(svc, { n: 4, restricted: false }), false);
  assert.strictEqual(restrictedAct(svc, { n: 4, restricted: 'yes' }), false);
  assert.strictEqual(restrictedAct({ name: 'gdrive', restricted: true }, { n: 4 }), true);
  const button = fakeIo({ tag: 'button', kind: 'button', label: 'Delete', href: '' });
  await assert.rejects(followLink(svc, { op: 'click' }, frameArgs, button.io), (e) => e.code === 'RESTRICTED');
  assert.deepStrictEqual(button.calls.map((c) => c[0]), ['mutating', 'resolve']);
  const link = fakeIo(LINK);
  assert.deepStrictEqual(await followLink(svc, { op: 'click' }, frameArgs, link.io), { status: 200, idle: { ok: true, ms: 5 }, followed: 4 });
  assert.deepStrictEqual(link.calls.map((c) => c[0]), ['mutating', 'resolve', 'policy', 'describe', 'load']);
});

const CHILD_SRC = fs.readFileSync(require.resolve('../plugins/browser-pane/child'), 'utf8');

test('restricted child: opAct hands a restricted service to followLink before any focus, gate or input', () => {
  assert.match(CHILD_SRC, /async function opAct\(name, frame, args\) \{\n\s*const svc = need\(name\);\n\s*if \(restrictedAct\(svc, args\)\) return followLink\(svc, frame, args, followIo\);\n/);
  assert.match(CHILD_SRC, /const followIo = \{\n\s*mutating, textTarget, resolve, policyDenies, deniedError, load: loadIn,\n/);
  assert.match(CHILD_SRC, /const out = await mutating\(svc, frame, `open \$\{url\.slice\(0, 80\)\}`, \(\) => loadIn\(svc, url\)\);/);
});

test('restricted child: the flag arrives with every open, operator open and policy op, and a download by number needs a direct href', () => {
  assert.strictEqual(CHILD_SRC.split('svc.restricted = args.restricted === true;').length - 1, 3);
  assert.match(CHILD_SRC, /svc\.policy = urlpolicy\.compilePolicy\(args\.policy\);\n\s*svc\.restricted = args\.restricted === true;/);
  assert.match(CHILD_SRC, /const el = await resolve\(svc, n\);\n\s*if \(restrictedAct\(svc, args\) && !paths\.directHref\(el\.href, svc\.wc\.getURL\(\)\)\) throw codedError\('RESTRICTED'/);
});

test('restricted replies: the refusal classifies as refused', () => {
  const { classifyReply } = R;
  assert.strictEqual(classifyReply(R.errorReply(R.TEXT.restricted('gdrive', 'type'))), 'refused');
  assert.strictEqual(classifyReply(R.errorReply(R.TEXT.restrictedClick('gdrive', 3, { kind: 'button', label: 'Save' }))), 'refused');
});
