'use strict';
// web-shortcuts.test.js — the pure Alt-chord classifier for the browser frontend
// (web-frontend Phase 5, Chunk 2). It mirrors the desktop's Cmd shortcuts onto
// Alt because a browser tab reserves Cmd+T/W/1-9. The classifier keys off e.code
// (not e.key) so macOS Option-composition (Option+T → "†") can't defeat it; these
// tests pin that, plus the full chord set and the guard rails.

const test = require('node:test');
const assert = require('node:assert');
const { altChordAction, isMenuChord, chordTip } = require('../renderer/lib/web-shortcuts');

// A keydown-like event. code is the physical key; key defaults to a composed
// glyph so a mistaken e.key classifier would fail these.
const ev = (code, { shift = false, alt = true, meta = false, ctrl = false, key = '†' } = {}) =>
  ({ code, key, shiftKey: shift, altKey: alt, metaKey: meta, ctrlKey: ctrl });

test('the Alt chord set maps to the five actions', () => {
  assert.deepEqual(altChordAction(ev('KeyT')), { type: 'new' });
  assert.deepEqual(altChordAction(ev('KeyW')), { type: 'close' });
  assert.deepEqual(altChordAction(ev('BracketRight', { shift: true })), { type: 'cycle', dir: 'next' });
  assert.deepEqual(altChordAction(ev('BracketLeft', { shift: true })), { type: 'cycle', dir: 'prev' });
  assert.deepEqual(altChordAction(ev('Slash', { shift: true })), { type: 'help' });
  assert.equal(altChordAction(ev('Slash')), null, 'Alt+/ without Shift is not bound');
});

test('Alt+1..9 switch to a 0-based session index', () => {
  assert.deepEqual(altChordAction(ev('Digit1')), { type: 'switch', index: 0 });
  assert.deepEqual(altChordAction(ev('Digit9')), { type: 'switch', index: 8 });
  assert.equal(altChordAction(ev('Digit0')), null, 'Digit0 is not bound');
});

test('classification is by e.code, immune to Option-composed e.key', () => {
  // macOS: Option+T yields key "†" but code stays "KeyT" — must still classify.
  assert.deepEqual(altChordAction(ev('KeyT', { key: '†' })), { type: 'new' });
  assert.deepEqual(altChordAction(ev('Digit1', { key: '¡' })), { type: 'switch', index: 0 });
});

test('cycle chords require Shift; plain Alt+bracket is unbound', () => {
  assert.equal(altChordAction(ev('BracketRight')), null);
  assert.equal(altChordAction(ev('BracketLeft')), null);
});

test('missing Alt, or a competing modifier, classifies as nothing', () => {
  assert.equal(altChordAction(ev('KeyT', { alt: false })), null, 'no Alt → not ours');
  assert.equal(altChordAction(ev('KeyT', { meta: true })), null, 'Cmd+Alt is the desktop realm');
  assert.equal(altChordAction(ev('KeyT', { ctrl: true })), null, 'Ctrl+Alt is not a chord');
  assert.equal(altChordAction(ev('KeyG')), null, 'unbound letters classify as nothing');
  assert.equal(altChordAction(null), null, 'a null event is safe');
});

test('a Mac Option+digit that types ASCII punctuation passes through to the terminal', () => {
  assert.equal(altChordAction(ev('Digit5', { key: '[' }), 'MacIntel'), null);
  assert.equal(altChordAction(ev('Digit8', { key: '{' }), 'MacIntel'), null);
  assert.deepEqual(altChordAction(ev('Digit5', { key: '∞' }), 'MacIntel'), { type: 'switch', index: 4 });
});

test('with no platform argument the page\'s navigator.platform decides', () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { platform: 'MacIntel' }, configurable: true });
  try {
    assert.equal(altChordAction(ev('Digit5', { key: '[' })), null);
  } finally {
    if (old) Object.defineProperty(globalThis, 'navigator', old);
    else delete globalThis.navigator;
  }
});

test('off a Mac, Alt+digit switches whatever e.key says', () => {
  assert.deepEqual(altChordAction(ev('Digit5', { key: '5' }), 'Win32'), { type: 'switch', index: 4 });
  assert.deepEqual(altChordAction(ev('Digit1', { key: '&' }), 'Win32'), { type: 'switch', index: 0 });
});

test('Alt+Shift+F finds; Alt+F is left to the shell', () => {
  assert.equal(altChordAction(ev('KeyF')), null);
  assert.deepEqual(altChordAction(ev('KeyF', { shift: true })), { type: 'find' });
});

const MENU_CHORD_ROWS = [
  ['Alt+Shift+N', 'KeyN', true, 'new-workspace'],
  ['Alt+,', 'Comma', false, 'preferences'],
  ['Alt+Shift+B', 'KeyB', true, 'ipc-traffic'],
  ['Alt+Shift+T', 'KeyT', true, 'screen'],
  ['Alt+Shift+A', 'KeyA', true, 'new-agent'],
  ['Alt+Shift+S', 'KeyS', true, 'new-skill'],
];

for (const [name, code, shift, type] of MENU_CHORD_ROWS) {
  test(`${name} is the ${type} menu chord, and nothing with Ctrl or Meta held`, () => {
    assert.deepEqual(altChordAction(ev(code, { shift })), { type });
    assert.equal(isMenuChord(type), true);
    assert.equal(altChordAction(ev(code, { shift, ctrl: true })), null);
    assert.equal(altChordAction(ev(code, { shift, meta: true })), null);
  });
}

test('Alt+B without Shift is the shell\'s word-back key and stays with the terminal', () => {
  assert.equal(altChordAction(ev('KeyB')), null);
});

test('the letters of the menu chords are unbound without Shift, the comma with it, and Alt+Shift+G is unbound', () => {
  for (const code of ['KeyN', 'KeyA', 'KeyS']) assert.equal(altChordAction(ev(code)), null, code);
  assert.equal(altChordAction(ev('Comma', { shift: true })), null);
  assert.equal(altChordAction(ev('KeyG', { shift: true })), null);
});

test('the chords that act in the page itself are not menu chords', () => {
  for (const type of ['new', 'close', 'switch', 'cycle', 'help', 'find']) assert.equal(isMenuChord(type), false, type);
});

test('chordTip: the web page names its own chord or none, the desktop keeps its text', () => {
  const rows = [
    ['New session (Cmd+T)', 'New session (Alt+T)', 'New session (⌥T)'],
    ['Fold sidebar (Cmd+B)', 'Fold sidebar', 'Fold sidebar'],
    ['Unfold sidebar (Cmd+B)', 'Unfold sidebar', 'Unfold sidebar'],
    ['Show the CLI\'s own screen (⌘⇧T)', 'Show the CLI\'s own screen (Alt+⇧T)', 'Show the CLI\'s own screen (⌥⇧T)'],
    ['Agents (3)', 'Agents (3)', 'Agents (3)'],
  ];
  for (const [desktop, pc, mac] of rows) {
    assert.equal(chordTip(desktop, { web: true, platform: 'Win32' }), pc);
    assert.equal(chordTip(desktop, { web: true, platform: 'MacIntel' }), mac);
    assert.equal(chordTip(desktop, { web: false, platform: 'MacIntel' }), desktop);
  }
});

test('a Mac Option+Shift chord that types a letter of the user\'s language is left to the page', () => {
  const rows = [
    ['KeyA', 'Ą', 'new-agent'],
    ['KeyA', 'Ă', 'new-agent'],
    ['KeyS', 'Ś', 'new-skill'],
    ['KeyS', 'Ș', 'new-skill'],
    ['KeyS', 'Ş', 'new-skill'],
    ['KeyN', 'Ń', 'new-workspace'],
    ['KeyT', 'Ț', 'screen'],
    ['KeyT', 'Ţ', 'screen'],
  ];
  for (const [code, key, type] of rows) {
    assert.equal(altChordAction(ev(code, { shift: true, key }), 'MacIntel'), null, `${code} ${key} on a Mac`);
    assert.deepEqual(altChordAction(ev(code, { shift: true, key }), 'Win32'), { type }, `${code} ${key} off a Mac`);
  }
  assert.deepEqual(altChordAction(ev('KeyA', { shift: true, key: 'Å' }), 'MacIntel'), { type: 'new-agent' });
});
