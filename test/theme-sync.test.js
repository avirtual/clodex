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

async function load({ web, storage = {}, settings = async () => ({ theme: 'light' }), during }) {
  const map = new Map(Object.entries(storage));
  const reported = [];
  const saved = { window: global.window, document: global.document, localStorage: global.localStorage };
  global.localStorage = { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)) };
  global.document = { documentElement: { dataset: {} }, getElementById: () => null };
  global.window = {
    __CLODEX_WEB__: web,
    api: {
      onSetTheme() {},
      setTheme: async (n) => { reported.push(n); },
      getSettings: async () => { if (during) during(map); return settings(); },
    },
  };
  try {
    initThemes({ sessions: new Map() });
    await new Promise((r) => setImmediate(r));
  } finally {
    Object.assign(global, saved);
  }
  return { reported, theme: map.get('clodex-theme') || null, mark: map.has(THEME_MARK) };
}

test('themes.js carries the decision out on the web page and reports on the desktop', async () => {
  assert.strictEqual(THEME_MARK, 'clodex-theme-node');
  assert.deepStrictEqual(await load({ web: false, storage: { 'clodex-theme': 'paper' } }),
    { reported: ['paper'], theme: 'paper', mark: false }, 'desktop');
  assert.deepStrictEqual(await load({ web: true, storage: { 'clodex-theme': 'paper' } }),
    { reported: ['paper'], theme: 'paper', mark: true }, 'upgrade hands the theme over');
  assert.deepStrictEqual(await load({ web: true }),
    { reported: [], theme: 'light', mark: true }, 'new browser takes the node theme');
  assert.deepStrictEqual(await load({ web: true, settings: async () => { throw new Error('down'); } }),
    { reported: [], theme: null, mark: false }, 'failed read');
  assert.deepStrictEqual(await load({ web: true, during: (m) => m.set('clodex-theme', 'claude') }),
    { reported: [], theme: 'claude', mark: true }, 'a pick during the read is kept');
});
