'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { createAccountAuto, countsText, droppedText } = require('../renderer/lib/account-auto');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const COUNTS = { decisions: 12, wouldDiffer: 3, noneEligible: 1, unknownCandidate: 2, error: 0, actualRefused: 1, wouldPickRefused: 4 };
const LINE = 'Shadow record: 12 decisions · 3 would differ · 1 with no eligible login · 2 with an unknown login · 0 errors · refused while the seat ran: its login 1, the other choice 4';

function fakeDoc() {
  return {
    createElement: (tag) => {
      let text = '';
      return {
        tag, className: '', children: [], on: {},
        get textContent() { return text; },
        set textContent(v) { text = v; this.children = []; },
        appendChild(c) { this.children.push(c); return c; },
        addEventListener(ev, fn) { this.on[ev] = fn; },
      };
    },
  };
}

function view({ reply = { ok: true } } = {}) {
  const doc = fakeDoc();
  const w = { el: doc.createElement('div'), saved: [], said: [], reloads: 0 };
  w.auto = createAccountAuto({
    doc, el: w.el, save: async (p) => { w.saved.push(p); return reply; },
    say: (...a) => w.said.push(a), reload: () => { w.reloads += 1; },
  });
  w.tick = (label, more = {}) => w.auto.addTick(doc.createElement('div'), { label, ...more });
  return w;
}

const ROWS = [{ label: 'default' }, { label: 'blue' }, { label: 'keyed', apiKey: true }];

test('the select offers off and shadow only, the counts are one line, and a change saves the mode alone', async () => {
  const w = view();
  w.auto.load({ mode: 'shadow', pool: [], counts: COUNTS }, ROWS);
  const [line, counts] = w.el.children;
  const [name, select] = line.children;
  assert.strictEqual(name.textContent, 'Choose the login for ticket seats:');
  assert.deepStrictEqual(select.children.map((o) => [o.value, o.textContent]), [['off', 'Off'], ['shadow', 'Shadow (record only)']]);
  assert.strictEqual(select.value, 'shadow');
  assert.strictEqual(counts.textContent, LINE);
  select.value = 'off';
  await select.on.change();
  assert.deepStrictEqual([w.saved, w.reloads], [[{ accountAuto: { mode: 'off' } }], 1]);
});

test('a tick per account without an API key; two quick ticks save both, in the order of the list', async () => {
  const w = view();
  w.auto.load({ mode: 'off', pool: ['blue'], counts: COUNTS }, ROWS);
  assert.strictEqual(w.tick('keyed', { apiKey: true }), null);
  const [blue, first] = [w.tick('blue'), w.tick('default')];
  assert.deepStrictEqual([blue.type, blue.checked, first.checked], ['checkbox', true, false]);
  first.checked = true;
  await first.on.change();
  blue.checked = false;
  await blue.on.change();
  assert.deepStrictEqual(w.saved, [{ accountAuto: { pool: ['default', 'blue'] } }, { accountAuto: { pool: ['default'] } }]);
});

test('a caller that got no choice from the host sees no select and no tick', () => {
  const w = view();
  w.auto.load(undefined, ROWS);
  assert.deepStrictEqual([w.el.children, w.tick('blue')], [[], null]);
});

test('a refusal and a dropped label are said', async () => {
  for (const [reply, text] of [
    [{ ok: false, error: 'fixed words' }, 'fixed words'],
    [{ accountAutoDropped: [{ label: 'keyed', why: 'has an API key' }] }, 'Not in the pool: keyed (has an API key).'],
    [null, 'The setting could not be saved.'],
  ]) {
    const w = view({ reply });
    w.auto.load({ mode: 'off', pool: [], counts: COUNTS }, ROWS);
    const box = w.tick('blue');
    box.checked = true;
    await box.on.change();
    assert.deepStrictEqual(w.said, [[text, 'error']]);
  }
  assert.strictEqual(droppedText([]), '');
  assert.match(countsText(undefined), /^Shadow record: 0 decisions/);
});

test('the renderer feeds the control from the accounts reply, above the subscriptions, and sets text as text', () => {
  const src = read('renderer/renderer.js');
  const i = src.indexOf('async function refreshPrefsAccounts()');
  assert.ok(i > 0, 'ENTER: refreshPrefsAccounts');
  const body = src.slice(i, src.indexOf('\n}\n', i));
  assert.match(body, /prefsAccountAuto\.load\(null\)[\s\S]*prefsAccountAuto\.load\(res\.auto, accounts\)[\s\S]*prefsAccountAuto\.addTick\(row, account\)/);
  assert.strictEqual(body.split('if (run !== prefsAccountsRun) return;').length - 1, 2);
  assert.match(read('renderer/index.html'), /id="prefs-account-auto"><\/div>\s*<div id="prefs-subscriptions-list"/);
  assert.doesNotMatch(read('renderer/lib/account-auto.js'), /innerHTML/);
});
