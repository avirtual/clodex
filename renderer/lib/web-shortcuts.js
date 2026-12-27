'use strict';
// web-shortcuts.js — pure map from a keydown event to a browser Alt-chord action
// (web-frontend Phase 5, Chunk 2). A browser tab reserves Cmd+T/W/1-9 for its own
// chrome, so the desktop's Cmd shortcuts (renderer.js) silently fail in-tab; the
// web frontend mirrors them onto Alt. renderer.js owns the DOM dispatch.
//
// Classification is by e.code, NOT e.key: on macOS the Option/Alt key composes
// characters (Option+T → "†", Option+1 → "¡"), so e.key is the composed glyph,
// not "t"/"1". e.code is the physical key ("KeyT", "Digit1", "BracketRight"),
// unaffected by composition or keyboard layout. e.key is read only on a Mac.

function pagePlatform() {
  return typeof navigator !== 'undefined' ? navigator.platform || '' : '';
}

const ASCII_PUNCTUATION = /^[!-/:-@[-`{-~]$/;

const MENU_CHORDS = new Set(['new-workspace', 'preferences', 'ipc-traffic', 'screen', 'new-agent', 'new-skill']);

const MAC_TYPED_LETTERS = new Map([
  ['KeyA', ['Ą', 'Ă']],
  ['KeyS', ['Ś', 'Ș', 'Ş']],
  ['KeyN', ['Ń']],
  ['KeyT', ['Ț', 'Ţ']],
]);

const WEB_CHORD_FOR = new Map([['Cmd+T', 'T'], ['⌘⇧T', '⇧T'], ['Cmd+B', '']]);

function altChordAction(e, platform = pagePlatform()) {
  if (!e || !e.altKey || e.metaKey || e.ctrlKey) return null;
  const code = e.code || '';
  if (e.shiftKey) {
    if (/Mac/i.test(platform) && (MAC_TYPED_LETTERS.get(code) || []).includes(e.key)) return null;
    if (code === 'BracketRight') return { type: 'cycle', dir: 'next' };
    if (code === 'BracketLeft') return { type: 'cycle', dir: 'prev' };
    if (code === 'Slash') return { type: 'help' };
    if (code === 'KeyF') return { type: 'find' };
    if (code === 'KeyN') return { type: 'new-workspace' };
    if (code === 'KeyB') return { type: 'ipc-traffic' };
    if (code === 'KeyT') return { type: 'screen' };
    if (code === 'KeyA') return { type: 'new-agent' };
    if (code === 'KeyS') return { type: 'new-skill' };
    return null;
  }
  if (code === 'KeyT') return { type: 'new' };
  if (code === 'KeyW') return { type: 'close' };
  if (code === 'Comma') return { type: 'preferences' };
  const m = /^Digit([1-9])$/.exec(code);
  if (!m) return null;
  if (/Mac/i.test(platform) && ASCII_PUNCTUATION.test(e.key || '')) return null;
  return { type: 'switch', index: parseInt(m[1], 10) - 1 };
}

function isMenuChord(type) {
  return MENU_CHORDS.has(type);
}

function altGlyph(platform = pagePlatform()) {
  return /Mac/i.test(platform) ? '⌥' : 'Alt+';
}

function pageIsWeb() {
  return typeof window !== 'undefined' && !!window.__CLODEX_WEB__;
}

function chordTip(desktopTip, { web = pageIsWeb(), platform = pagePlatform() } = {}) {
  if (!web) return desktopTip;
  return desktopTip.replace(/ \(([^()]+)\)$/, (whole, chord) => {
    if (!WEB_CHORD_FOR.has(chord)) return whole;
    const key = WEB_CHORD_FOR.get(chord);
    return key ? ` (${altGlyph(platform)}${key})` : '';
  });
}

module.exports = { altChordAction, isMenuChord, altGlyph, chordTip };
