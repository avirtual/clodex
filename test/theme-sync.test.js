'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { themeSync, THEME_MARK } = require('../renderer/lib/theme-sync');
const { initThemes } = require('../renderer/themes');

const ROWS = [
  ['first load, stored theme', 'paper', false, null, { report: 'paper', apply: null, mark: true }],
  ['first load, stored theme, node differs', 'paper', false, 'light', { report: 'paper', apply: null, mark: true }],
  ['first load, nothing stored', null, false, 'light', { report: null, apply: 'light', mark: true }],
  ['first load, junk stored', 'neon', false, 'light', { report: null, apply: 'light', mark: true }],
  ['marked, node differs', 'paper', true, 'light', { report: null, apply: 'light', mark: true }],
  ['marked, node agrees', 'paper', true, 'paper', { report: null, apply: null, mark: true }],
  ['marked, nothing stored, node default', null, true, 'midnight', { report: null, apply: null, mark: true }],
  ['marked, node back to default', 'claude', true, 'midnight', { report: null, apply: 'midnight', mark: true }],
  ['node theme unknown', 'paper', true, 'neon', { report: null, apply: null, mark: true }],
  ['failed read', null, false, null, { report: null, apply: null, mark: false }],
  ['failed read, envelope without theme', 'paper', true, undefined, { report: null, apply: null, mark: false }],
];

test('themeSync decides what the web page reports and applies', () => {
  for (const [name, stored, marked, node, want] of ROWS) {
    assert.deepStrictEqual(themeSync({ stored, marked, node }), want, name);
  }
});

const TAB = { web: true, storage: { 'clodex-theme': 'paper', [THEME_MARK]: '1' } };

async function load({ web, storage = {}, settings = async () => ({ theme: 'light' }), during }) {
  let push;
  const map = new Map(Object.entries(storage));
  const reported = [];
  const saved = { window: global.window, document: global.document, localStorage: global.localStorage };
  global.localStorage = { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)) };
  const dataset = {};
  global.document = { documentElement: { dataset }, getElementById: () => null };
  global.window = {
    __CLODEX_WEB__: web,
    api: {
      onSetTheme: (fn) => { push = fn; },
      setTheme: async (n) => { reported.push(n); },
      getSettings: async () => { if (during) during({ map, push }); return settings(); },
    },
  };
  try {
    initThemes({ sessions: new Map() });
    await new Promise((r) => setImmediate(r));
  } finally {
    Object.assign(global, saved);
  }
  return { reported, theme: map.get('clodex-theme') || null, painted: dataset.theme || null, mark: map.has(THEME_MARK) };
}

test('themes.js carries the decision out on the web page and reports on the desktop', async () => {
  assert.strictEqual(THEME_MARK, 'clodex-theme-node');
  assert.deepStrictEqual(await load({ web: false, storage: { 'clodex-theme': 'paper' } }),
    { reported: ['paper'], theme: 'paper', painted: 'paper', mark: false }, 'desktop');
  assert.deepStrictEqual(await load({ web: true, storage: { 'clodex-theme': 'paper' } }),
    { reported: ['paper'], theme: 'paper', painted: 'paper', mark: true }, 'upgrade hands the theme over');
  assert.deepStrictEqual(await load({ web: true }),
    { reported: [], theme: 'light', painted: 'light', mark: true }, 'new browser takes the node theme');
  assert.deepStrictEqual(await load({ web: true, settings: async () => { throw new Error('down'); } }),
    { reported: [], theme: null, painted: null, mark: false }, 'failed read');
  assert.deepStrictEqual(await load({ ...TAB, during: ({ push }) => push('claude') }),
    { reported: [], theme: 'claude', painted: 'claude', mark: true }, 'a theme applied in this page during the read is kept');
  assert.deepStrictEqual(await load({ ...TAB, during: ({ push }) => push('paper') }),
    { reported: [], theme: 'paper', painted: 'paper', mark: true }, 're-picking the stored theme during the read is kept');
});

test('another tab syncing first does not stop this page retinting', async () => {
  assert.deepStrictEqual(await load({ ...TAB, during: ({ map }) => map.set('clodex-theme', 'light') }),
    { reported: [], theme: 'light', painted: 'light', mark: true }, 'another tab syncing first does not stop this one');
});
