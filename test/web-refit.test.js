'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { refitOnReturn } = require('../renderer/lib/web-refit');

const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');

function page({ web = true } = {}) {
  const refit = /function refitActiveTerminal\(\) \{[\s\S]*?\n\}\n/.exec(src);
  const wiring = /refitOnReturn\(\{[\s\S]*?\n\}\);/.exec(src);
  assert.ok(refit && wiring, 'ENTER: the refit function and its wiring are found');

  const log = [];
  const frames = [];
  const listeners = {};
  const on = (target) => (type, fn) => { listeners[`${target}:${type}`] = fn; };
  const window = {
    __CLODEX_WEB__: web,
    addEventListener: on('window'),
    api: { resizeSession: (...args) => log.push(['resizeSession', ...args]) },
  };
  const document = { hidden: false, addEventListener: on('document') };
  const session = { terminal: { cols: 132, rows: 43 }, fitAddon: { fit() {} } };
  const env = {
    window,
    document,
    refitOnReturn,
    requestAnimationFrame: (fn) => { frames.push(fn); },
    activeSession: 'alpha',
    sessions: new Map([['alpha', session]]),
    drawerHost: { resizeVisible: () => log.push(['drawerResize']) },
  };
  new Function(...Object.keys(env), `${refit[0]}\n${wiring[0]}`)(...Object.values(env));

  return {
    log,
    document,
    fire: (name) => { if (listeners[name]) listeners[name](); },
    frame: () => { for (const fn of frames.splice(0)) fn(); },
  };
}

const ONE_REFIT = [['resizeSession', 'alpha', 132, 43], ['drawerResize']];

test('a web page that gets the focus sends the terminal size and resizes the bottom tab', () => {
  const p = page();
  p.fire('window:focus');
  p.frame();
  assert.deepStrictEqual(p.log, ONE_REFIT);
});

test('a web page that becomes visible does the same, and a hidden one does nothing', () => {
  const p = page();
  p.fire('document:visibilitychange');
  p.frame();
  assert.deepStrictEqual(p.log, ONE_REFIT);

  p.log.length = 0;
  p.document.hidden = true;
  p.fire('document:visibilitychange');
  p.fire('window:focus');
  p.frame();
  assert.deepStrictEqual(p.log, []);
});

test('focus and visibility in one frame give one refit, and a later event gives another', () => {
  const p = page();
  p.fire('window:focus');
  p.fire('document:visibilitychange');
  p.frame();
  assert.deepStrictEqual(p.log, ONE_REFIT);

  p.fire('window:focus');
  p.frame();
  assert.deepStrictEqual(p.log, [...ONE_REFIT, ...ONE_REFIT]);
});

test('the desktop sends no size on focus or visibility', () => {
  const p = page({ web: false });
  p.fire('window:focus');
  p.fire('document:visibilitychange');
  p.frame();
  assert.deepStrictEqual(p.log, []);
});
