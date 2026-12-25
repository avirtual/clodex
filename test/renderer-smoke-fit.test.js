'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('node:child_process');

const fit = require('../scripts/renderer-smoke-fit');
const { fakeDocument } = require('./lib/fake-dom');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { rowsOf } = require('../renderer/lib/assistant-console');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const NOW = new Date(2026, 11, 25, 14, 5).getTime();
const box = (left, right, top = 0, bottom = 14) => ({ left, right, top, bottom, width: right - left, height: bottom - top });

const target = { label: 'x', marker: 'x', ts: NOW - 4 * 86400000, row: '.row', time: '.time', part: '^(.*)$' };
const fits = { found: true, text: '21 Dec 14:05', time: box(200, 260), row: box(0, 300), near: { name: 'near', box: box(0, 200) }, lineHeight: 14, lineTops: [0], clamped: null };

test('fitProblems passes a time that fits and names each way it does not', () => {
  assert.deepStrictEqual(fit.fitProblems(target, fits, NOW), []);
  const rows = [
    ['no date', { text: '14:05' }, ['text "14:05" does not carry the D Mon HH:MM form']],
    ['a year it should not have', { text: '21 Dec 2026 14:05' }, ['text "21 Dec 2026 14:05" does not carry the D Mon HH:MM form']],
    ['past the right edge', { row: box(0, 250) }, ['runs 10px past the right edge of its row']],
    ['inside the tolerance', { row: box(0, 259.6) }, []],
    ['left of the row', { row: box(210, 300) }, ['starts 10px left of its row']],
    ['inside its row and past the pane', { row: box(0, 900), surface: box(0, 250) }, ['runs 10px past the right edge of its pane']],
    ['inside its row and left of the pane', { surface: box(210, 900) }, ['starts 10px left of its pane']],
    ['inside its row and its pane', { surface: box(0, 300) }, []],
    ['inside the pane tolerance', { surface: box(200.4, 259.6) }, []],
    ['a 30.8px box, one text line', { time: { left: 200, right: 260, top: 82, bottom: 112.8, width: 60, height: 30.8 }, lineHeight: 15.4, lineTops: [82] }, []],
    ['a 30.8px box, two text lines', { time: { left: 200, right: 260, top: 82, bottom: 112.8, width: 60, height: 30.8 }, lineHeight: 15.4, lineTops: [82, 97.4] }, ['is not on one line: its text wraps onto 2 lines']],
    ['a 15.4px box, one text line', { time: { left: 200, right: 260, top: 82, bottom: 97.4, width: 60, height: 15.4 }, lineHeight: 15.4, lineTops: [82] }, []],
    ['no overflow in its box', { overflow: 0 }, []],
    ['1px over its box', { overflow: 1 }, []],
    ['12px over its box', { overflow: 12 }, ['is cut off by 12px inside its own box']],
    ['no text rectangle', { lineTops: [] }, ['has no text on screen: no text rectangle in its box (x 200..260 y 0..14), text "21 Dec 14:05"']],
    ['over its neighbour', { near: { name: 'tr-head-text', box: box(0, 230) } }, ['overlaps its neighbour tr-head-text by 30x14px']],
    ['neighbour on the line above', { near: { name: 'from', box: box(0, 230, -14, 0) } }, []],
    ['first in its row', { near: null }, []],
    ['zero box', { time: box(0, 0, 0, 0) }, ['has a zero-size box (x 0..0 y 0..0), text "21 Dec 14:05"']],
  ];
  assert.deepStrictEqual(rows.map(([name, m]) => [name, fit.fitProblems(target, { ...fits, ...m }, NOW)]), rows.map(([name, , want]) => [name, want]));
  assert.deepStrictEqual(fit.fitProblems(target, { found: false, rowFound: false }, NOW), ['not found (no .row holds "x")']);
  assert.deepStrictEqual(fit.fitProblems(target, { found: false, rowFound: true }, NOW), ['not found (its row has no .time)']);
  assert.deepStrictEqual(fit.fitProblems({ ...target, clamps: '.text' }, { ...fits, clamped: false }, NOW), ['its row does not clamp .text, so the case does not test a clamped head']);
  assert.deepStrictEqual(fit.fitProblems({ ...target, clamps: '.text' }, { ...fits, clamped: true }, NOW), []);
});

test('the expected form follows the two dates: four days ago is in another year on 2 January', () => {
  const jan = new Date(2027, 0, 2, 14, 5).getTime();
  const old = { ...target, ts: jan - 4 * 86400000 };
  assert.strictEqual(fit.timeForm(target.ts, NOW), 'day');
  assert.strictEqual(fit.timeForm(old.ts, jan), 'year');
  assert.deepStrictEqual(fit.fitProblems(old, { ...fits, text: '29 Dec 2026 14:05' }, jan), []);
  assert.deepStrictEqual(fit.fitProblems(old, { ...fits, text: '29 Dec 14:05' }, jan), ['text "29 Dec 14:05" does not carry the D Mon YYYY HH:MM form']);
});

test('fitDetail carries the text and every measured box', () => {
  assert.strictEqual(fit.fitDetail(fits), 'text "21 Dec 14:05"; time x 200..260 y 0..14; row x 0..300 y 0..14; neighbour near x 0..200 y 0..14; time 14px high; text line tops 0; line height 14px');
  assert.match(fit.fitDetail({ ...fits, lineTops: [82, 97.4] }), /; text line tops 82, 97\.4; /);
  assert.strictEqual(fit.fitDetail({ ...fits, surface: box(0, 250, 5, 90) }), 'text "21 Dec 14:05"; time x 200..260 y 0..14; row x 0..300 y 0..14; pane x 0..250 y 5..90; neighbour near x 0..200 y 0..14; time 14px high; text line tops 0; line height 14px');
});

test('measureFit counts the lines of the text, not the height of its box', () => {
  const at = (top, left = 0, width = 30, height = 13) => ({ left, top, width, height });
  const rows = [
    ['one rectangle', [at(82)], [82], true],
    ['two pieces on one line', [at(82), at(84, 30)], [82], true],
    ['two lines', [at(82), at(97.4)], [82, 97.4], true],
    ['two lines, the last first', [at(97.4), at(82)], [82, 97.4], true],
    ['three lines', [at(82), at(97.4), at(112.8)], [82, 97.4, 112.8], true],
    ['an empty rectangle', [at(82), at(97.4, 0, 0)], [82], true],
    ['none', [], [], false],
  ];
  const got = rows.map(([name, rects]) => {
    const time = { textContent: '21 Dec 15:19', className: 'time', getBoundingClientRect: () => box(242, 308.4, 82, 112.8) };
    const row = { textContent: 'x 21 Dec 15:19', querySelector: () => time, getBoundingClientRect: () => box(242, 578, 82, 112.8) };
    let picked = null;
    const createRange = () => ({ selectNodeContents: (n) => { picked = n; }, getClientRects: () => (picked === time ? rects : []) });
    const doc = { querySelector: () => row, querySelectorAll: () => [row], createRange };
    const m = fit.measureFit(doc, () => ({ lineHeight: '15.4px', fontSize: '11px' }), '.surface', [target]);
    return [name, rects, m.targets[0].lineTops, fit.measuredAll(m)];
  });
  assert.deepStrictEqual(got, rows);
});

test('measureFit reports how far the content of a time overflows its own box', () => {
  const time = { textContent: '21 Dec 14:05', className: 'time', scrollWidth: 72, clientWidth: 60, getBoundingClientRect: () => box(200, 260) };
  const row = { textContent: 'x 21 Dec 14:05', querySelector: () => time, getBoundingClientRect: () => box(0, 300) };
  const pane = { getBoundingClientRect: () => box(0, 250) };
  const doc = { querySelector: () => pane, querySelectorAll: () => [row], createRange: () => ({ selectNodeContents() {}, getClientRects: () => [box(200, 260)] }) };
  const m = fit.measureFit(doc, () => ({ lineHeight: '14px', fontSize: '11px' }), '.surface', [target]);
  assert.strictEqual(m.targets[0].overflow, 12);
  assert.deepStrictEqual(m.targets[0].surface, box(0, 250));
});

test('a target that needs a cut title reports a title that is not cut', () => {
  const rows = [
    ['wider than its box', 1250, 900, true, []],
    ['as wide as its box', 900, 900, false, ['its row does not cut .title, so the case does not test a cut title']],
  ];
  const cutting = { ...target, cuts: '.title' };
  const got = rows.map(([name, scrollWidth, clientWidth]) => {
    const title = { scrollWidth, clientWidth };
    const time = { textContent: '21 Dec 14:05', className: 'time', getBoundingClientRect: () => box(200, 260) };
    const row = { textContent: 'x 21 Dec 14:05', querySelector: (s) => ({ '.time': time, '.title': title })[s] || null, getBoundingClientRect: () => box(0, 300) };
    const doc = { querySelector: () => row, querySelectorAll: () => [row], createRange: () => ({ selectNodeContents() {}, getClientRects: () => [box(200, 260)] }) };
    const m = fit.measureFit(doc, () => ({ lineHeight: '14px', fontSize: '11px' }), '.surface', [cutting]).targets[0];
    return [name, scrollWidth, clientWidth, m.cut, fit.fitProblems(cutting, m, NOW)];
  });
  assert.deepStrictEqual(got, rows);
  assert.deepStrictEqual(fit.fitCases(NOW).cases.flatMap((c) => c.targets).filter((x) => x.cuts).map((x) => [x.label, x.cuts]), [['ticket 4d', '.tr-box-preview'], ['ticket 400d', '.tr-box-preview']]);
});

function select(root, selector) {
  const parts = selector.split(' ');
  const has = (n, part) => (part.startsWith('#') ? n.id === part.slice(1) : String(n.className).split(' ').includes(part.slice(1)));
  const out = [];
  const walk = (n, depth) => {
    if (n.nodeType !== 1) return;
    const hit = has(n, parts[depth]);
    if (hit && depth === parts.length - 1) out.push(n);
    for (const k of n.childNodes) walk(k, hit && depth < parts.length - 1 ? depth + 1 : depth);
  };
  walk(root, 0);
  return out;
}

function measure(root, c) {
  const arm = (n) => {
    if (n.nodeType !== 1) return;
    const kids = n.childNodes.filter((k) => k.nodeType === 1);
    Object.assign(n, { getBoundingClientRect: () => box(0, 10), querySelector: (s) => select(n, s)[0] || null, scrollHeight: 60, clientHeight: 40 });
    if (String(n.className).split(' ').includes('tr-box-preview')) Object.assign(n, { scrollWidth: 60, clientWidth: 40 });
    kids.forEach((k, i) => { k.previousElementSibling = kids[i - 1] || null; k.nextElementSibling = kids[i + 1] || null; arm(k); });
  };
  arm(root);
  const doc = { querySelector: (s) => select(root, s)[0] || null, querySelectorAll: (s) => select(root, s), createRange: () => ({ selectNodeContents() {}, getClientRects: () => [box(0, 10)] }) };
  return fit.measureFit(doc, () => ({ lineHeight: 'normal', fontSize: '10px' }), c.surface, c.targets);
}

function assertCase(root, c, now, texts, near) {
  const m = measure(root, c);
  assert.ok(fit.measuredAll(m), `ENTER: ${c.name}: ${JSON.stringify(m)}`);
  assert.deepStrictEqual(m.targets.map((t) => [t.text, t.near.name, t.lineHeight]), texts.map((t) => [t, near, 12]));
  assert.deepStrictEqual(c.targets.map((t, i) => fit.fitProblems(t, { ...m.targets[i], near: null }, now)), texts.map(() => []));
}

test('the transcript cases find their times in the rows the real builder makes', () => {
  const now = Date.now();
  const { cases } = fit.fitCases(now);
  const transcript = cases.filter((c) => c.open === 'transcript');
  assert.deepStrictEqual(transcript.map((c) => c.name), ['Dated transcript head', 'Dated transcript card', 'Dated ticket row'], 'ENTER: the three transcript cases');
  const { createTranscriptRows } = require('../renderer/transcript-rows');
  const { dayClock } = require('../day-clock');
  for (const c of transcript) {
    const doc = fakeDocument();
    const root = doc.createElement('div');
    const host = root.appendChild(doc.createElement('div'));
    const pane = (host.appendChild(doc.createElement('div')), host.childNodes[0]);
    root.childNodes[0].id = 'smoke-transcript';
    pane.className = 'transcript-pane transcript-pane-full';
    createTranscriptRows(doc, pane, { mode: 'internals' }).render(c.records);
    const near = { 'Dated transcript head': 'tr-head-text', 'Dated transcript card': 'intent-card-inline', 'Dated ticket row': 'tr-box-preview' }[c.name];
    assertCase(root, c, now, c.targets.map((t) => dayClock(t.ts)), near);
  }
});

test('the inbox case finds its times in the rows the real drawer makes', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: NOW });
  const f = fit.fitCases(NOW);
  const c = f.cases.find((x) => x.open === 'inbox');
  const fake = fakeDocument();
  const root = fake.createElement('div');
  root.id = 'inbox-drawer';
  const ids = { 'inbox-drawer': root };
  for (const id of ['inbox-list', 'inbox-empty', 'inbox-coverage', 'inbox-mark-all', 'inbox-close', 'inbox-open', 'inbox-count', 'inbox-filter']) {
    ids[id] = fake.createElement('div');
    ids[id].id = id;
    root.childNodes.push(ids[id]);
    ids[id].parentNode = root;
  }
  for (const n of Object.values(ids)) {
    n.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
    Object.defineProperty(n, 'innerHTML', { set: () => n.replaceChildren() });
  }
  const saved = { document: globalThis.document, window: globalThis.window };
  t.after(() => Object.assign(globalThis, saved));
  globalThis.document = { ...fake, getElementById: (id) => ids[id], activeElement: null };
  globalThis.window = {
    addEventListener() {},
    api: { openRequests: async () => f.snapshot, openRequestCount: async () => ({ open: 2 }), listWorkspaces: async () => f.workspaces, onIpcMessage() {}, onNotificationsChanged() {}, onAttentionChanged() {}, onRequestOpenInboxDrawer() {} },
  };
  const drawer = require('../renderer/inbox-drawer').createInboxDrawer({ openFilePeek() {}, showToast() {}, focusSeat: () => false });
  drawer.openDrawer();
  await new Promise((r) => setImmediate(r));
  drawer.closeDrawer();
  assert.deepStrictEqual(select(root, '.inbox-ws').map((n) => n.textContent), Array(4).fill('Release workspace'));
  assertCase(root, c, NOW, ['since 21 Dec 14:05 · 4d ago', 'since 20 Nov 2025 14:05 · 400d ago', '4d ago · read 21 Dec 14:05', '400d ago · read 20 Nov 2025 14:05'], 'inbox-ws');
});

test('the assistant case names rows the real console draws with a dated time', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const f = fit.fitCases(NOW);
  const c = f.cases.find((x) => x.open === 'assistant');
  const rows = rowsOf(f.activity);
  assert.deepStrictEqual(rows.map((r) => r.time), ['21 Dec 14:05', '20 Nov 2025 14:05']);
  assert.deepStrictEqual(c.targets.map((x, i) => rows[i].head.includes(x.marker)), [true, true]);
});

test("the narrow widths follow the drawer's minimum and the window minimum less the default sidebar", () => {
  assert.strictEqual(fit.WINDOW_MIN_PX, 600);
  assert.strictEqual(fit.NARROW_PX, 380);
  assert.deepStrictEqual([...new Set([...read('main.js').matchAll(/minWidth: (\d+)/g)].map((m) => m[1]))], ['600']);
  assert.match(read('renderer/styles.css'), /#inbox-drawer \{ width: min\(70vw, 720px\); min-width: 360px;/);
});

test('the smoke runs the dated-time checks after its surfaces, and the release calls it without a flag', () => {
  const smoke = read('scripts/renderer-smoke.js');
  assert.ok(smoke.includes('    await openSurfaces(win);\n    if (!failures.length) await checkDatedTimes(win);\n'));
  assert.ok(read('scripts/release.sh').includes('\nrun node scripts/renderer-smoke.js || die '));
});

test('--shots takes a directory and a missing one stops the run', () => {
  const rows = [
    [[], { dir: null }],
    [['--shots', 'out'], { dir: 'out' }],
    [['--shots=out/a'], { dir: 'out/a' }],
    [['--shots'], { dir: null, error: '--shots needs a directory: --shots DIR' }],
    [['--shots='], { dir: null, error: '--shots needs a directory: --shots DIR' }],
    [['--shots', '--x'], { dir: null, error: '--shots needs a directory: --shots DIR' }],
  ];
  assert.deepStrictEqual(rows.map(([argv]) => [argv, fit.shotsArg(argv)]), rows);
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'renderer-smoke.js'), '--shots'], { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
  assert.deepStrictEqual([r.status, r.stderr], [1, 'renderer-smoke: --shots needs a directory: --shots DIR\n']);
});

test('every surface and case has its own safe file name', () => {
  const { SURFACES } = require('../scripts/renderer-smoke.js');
  const names = [...SURFACES.map((s) => s.name), ...fit.fitCases(NOW).cases.flatMap((c) => [`${c.name} default`, `${c.name} narrow`])];
  const files = names.map(fit.shotFile);
  assert.strictEqual(files.length, 23);
  assert.strictEqual(new Set(files).size, files.length);
  for (const f of files) assert.match(f, /^[a-z0-9-]+\.png$/);
  assert.strictEqual(fit.shotFile('../../Etc/x y'), 'etc-x-y.png');
  assert.throws(() => fit.shotFile('../'), /no file name/);
});

test('writeShot overwrites a file, never writes through a link out of the directory, and refuses an empty capture', () => {
  const base = mkTmpRoot('smoke-shots-');
  const dir = path.join(base, 'out');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(base, 'outside'), 'keep');
  fs.symlinkSync(path.join(base, 'outside'), path.join(dir, 'help.png'));
  assert.strictEqual(fit.writeShot(dir, 'Help', Buffer.from('one')), path.join(dir, 'help.png'));
  fit.writeShot(dir, 'Help', Buffer.from('two'));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'help.png'), 'utf8'), 'two');
  assert.strictEqual(fs.readFileSync(path.join(base, 'outside'), 'utf8'), 'keep');
  assert.throws(() => fit.writeShot(dir, 'Peers', Buffer.alloc(0)), /capture is empty/);
  assert.deepStrictEqual(fs.readdirSync(dir), ['help.png']);
});
