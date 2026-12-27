'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { openSeatTerminal, openNodeFile } = require('../renderer/lib/web-seat-actions');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');

function seatRig(known, shells = []) {
  const calls = [];
  const deps = {
    hasSession: (n) => known.includes(n),
    switchSession: (n) => calls.push(['switch', n]),
    hasTerminalTab: (n) => !shells.includes(n),
    openTerm: () => calls.push(['term']),
  };
  return { calls, deps };
}

test('openSeatTerminal selects the named session before opening the Terminal tab', () => {
  const r = seatRig(['a']);
  assert.strictEqual(openSeatTerminal('a', r.deps), true);
  assert.deepStrictEqual(r.calls, [['switch', 'a'], ['term']]);
});

test('openSeatTerminal only selects a bash session, whose own pane is the shell', () => {
  const r = seatRig(['sh'], ['sh']);
  assert.strictEqual(openSeatTerminal('sh', r.deps), true);
  assert.deepStrictEqual(r.calls, [['switch', 'sh']]);
});

test('openSeatTerminal opens nothing for a session that is gone', () => {
  const r = seatRig(['a']);
  assert.strictEqual(openSeatTerminal('gone', r.deps), false);
  assert.deepStrictEqual(r.calls, []);
});

function fileRig(activeSession, local, opts) {
  const opened = [];
  const toasts = [];
  const ok = openNodeFile('/p/agents/x.md', {
    activeSession, isLocalSession: () => local,
    openFilePeek: (...a) => opened.push(a), showToast: (m) => toasts.push(m),
  }, opts);
  return { ok, opened, toasts };
}

test('openNodeFile opens the path in the selected local session side panel', () => {
  const r = fileRig('a', true);
  assert.deepStrictEqual([r.ok, r.opened, r.toasts], [true, [['a', '/p/agents/x.md', 'file']], []]);
});

test('openNodeFile hands tail on to the viewer', () => {
  const r = fileRig('a', true, { tail: true });
  assert.deepStrictEqual([r.ok, r.opened, r.toasts], [true, [['a', '/p/agents/x.md', 'file', null, false, null, { tail: true }]], []]);
});

for (const [why, active, local] of [['no session is selected', null, true], ['the selected session is a peer', 'box:a', false]]) {
  test(`openNodeFile says so and opens nothing when ${why}`, () => {
    const r = fileRig(active, local);
    assert.deepStrictEqual([r.ok, r.opened, r.toasts.length], [false, [], 1]);
  });
}

test('renderer.js routes openTerminal to openSeatTerminal with the held Terminal opener', () => {
  assert.match(SRC, /const termTab = createTermTab\(\{/);
  assert.match(SRC, /case 'openTerminal':\s+openSeatTerminal\(name, \{ hasSession: \(n\) => sessions\.has\(n\), switchSession, hasTerminalTab: \(n\) => sessionTypeOf\(n\) !== 'bash', openTerm: termTab\.open \}\);\s+break;/);
});

test('renderer.js hands the drawers an openFile that goes through openNodeFile and openFilePeek', () => {
  const at = SRC.indexOf('initLibraryDrawers({');
  assert.ok(at > 0, 'ENTER: the drawers are constructed here');
  const block = SRC.slice(at, SRC.indexOf('\n}));', at));
  assert.match(block, /openFile: openNodeFileBeside,/);
  assert.match(SRC, /function openNodeFileBeside\(filePath, opts\) \{\n  return openNodeFile\(filePath, \{[\s\S]{0,200}openFilePeek, showToast,\n  \}, opts\);/);
});

test('renderer.js gives the web menu bar the same opener', () => {
  assert.match(SRC, /if \(window\.__CLODEX_WEB__\) window\.__CLODEX_OPEN_NODE_FILE__ = openNodeFileBeside;/);
});

for (const [where, web, asks, text, titlePart] of [
  ['the web page', true, ['btn-plugins-reveal'], 'Show Plugins Folder', "a browser cannot open the host's file manager"],
  ['the desktop', false, [], 'Open Plugins Folder', 'desktop title'],
]) {
  test(`the plugins folder button on ${where} reads ${text}`, () => {
    const m = /\nif \(window\.__CLODEX_WEB__\) \{\n  const revealBtn[\s\S]*?\n\}\n/.exec(SRC);
    assert.ok(m, 'ENTER: the block that wires the button was found');
    const btn = { hidden: false, textContent: 'Open Plugins Folder', title: 'desktop title' };
    const asked = [];
    new Function('window', 'document', m[0])({ __CLODEX_WEB__: web }, { getElementById: (id) => { asked.push(id); return btn; } });
    assert.deepStrictEqual(asked, asks);
    assert.strictEqual(btn.hidden, false);
    assert.strictEqual(btn.textContent, text);
    assert.ok(btn.title.includes(titlePart), btn.title);
  });
}
