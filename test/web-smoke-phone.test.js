'use strict';

const { test, mock } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {
  PHONE, PHONE_SIZE, PHONE_TITLE, PHONE_EMPTY_LIST, PHONE_ALLOWED_ERRORS, pageFailure, within,
} = require('../scripts/web-smoke.js');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const SRC = read('scripts/web-smoke.js');

test('the phone check has the steps written here, in this order', () => {
  assert.deepStrictEqual(PHONE.map((s) => s.name), [
    'load the page and read its title', 'the connection dot turns on', 'the session list is empty',
  ]);
  for (const s of PHONE) assert.strictEqual(typeof s.run, 'function', s.name);
  assert.deepStrictEqual(PHONE_SIZE, { width: 390, height: 844 });
});

test('the texts the phone steps wait for are the ones the phone page holds', () => {
  assert.deepStrictEqual([PHONE_TITLE, PHONE_EMPTY_LIST], ['Clodex', 'No agent sessions running']);
  const page = read('renderer/remote.html');
  assert.ok(page.includes('<h1 id="title">Clodex</h1>'));
  assert.ok(page.includes("d.textContent = 'No agent sessions running';"));
});

test('a phone step passes on the wanted page state and names what it saw otherwise', async () => {
  const [title, dot, list] = PHONE.map((s) => s.run);
  const loads = [];
  const page = (value) => ({ load: async (ms) => { loads.push(ms); }, inPage: async () => value });
  await title(page('Clodex'));
  assert.deepStrictEqual(loads, [10000], 'the title step loads the page');
  await dot(page(true));
  await list(page('No agent sessions running'));
  await assert.rejects(title(page('Clodent')), { message: '#title reads "Clodent", not "Clodex"' });
  await assert.rejects(title(page(null)), { message: '#title reads null, not "Clodex"' });
  mock.timers.enable({ apis: ['Date'] });
  try {
    const late = (value) => ({ inPage: async () => { mock.timers.tick(6000); return value; } });
    await assert.rejects(dot(late(false)), { message: '#conn-dot is not on after 5000ms' });
    await assert.rejects(list(late('web-smoke')), { message: '#list reads "web-smoke", not "No agent sessions running", after 5000ms' });
  } finally { mock.timers.reset(); }
});

test('the script only reads the phone page: no restart, no send, no POST', () => {
  assert.ok(SRC.includes("inPage(textOf, '#title')") && SRC.includes('http://127.0.0.1:${wirePort}/'), 'ENTER: the script reads the phone page');
  assert.doesNotMatch(SRC, /api\/restart|#restart|#send/);
  assert.doesNotMatch(SRC, /method:\s*['"`]POST|['"`]POST['"`]/i);
  assert.deepStrictEqual(SRC.match(/^.*runSteps\('phone'.*$/gm).map((l) => l.trim()), [
    "await runSteps('phone', PHONE, { load: phone.load, inPage: phone.inPage });",
  ], 'a phone step gets no way to press or type');
});

test('the one allowed error of the phone page is the 404 for the Assistant, as expected', () => {
  const missing = 'Failed to load resource: the server responded with a status of 404 (Not Found)';
  const seen = (text, url, allowed = PHONE_ALLOWED_ERRORS) => pageFailure('Log.entryAdded', { entry: { level: 'error', source: 'network', text, url } }, allowed);
  assert.deepStrictEqual(PHONE_ALLOWED_ERRORS.map((a) => a.reason.split(' ')[0]), ['expected:']);
  assert.strictEqual(seen(missing, 'http://127.0.0.1:41003/api/assistant/snapshot'), null);
  assert.strictEqual(seen(missing, 'http://127.0.0.1:41003/api/assistant/snapshot', []).what, 'resource failed to load');
  assert.strictEqual(seen(missing, 'http://127.0.0.1:41003/api/sessions').what, 'resource failed to load');
  assert.strictEqual(seen(missing.replace('404 (Not Found)', '500 (Internal Server Error)'), 'http://127.0.0.1:41003/api/assistant/snapshot').what, 'resource failed to load');
});

test('a wait on a page that never answers ends at its bound, longer than a wait inside the page', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const hung = within(10000, 'the page does not answer', new Promise(() => {}));
    mock.timers.tick(10000);
    await assert.rejects(hung, { message: 'the page does not answer after 10000ms' });
    assert.strictEqual(await within(10000, 'late', Promise.resolve('seen')), 'seen');
  } finally { mock.timers.reset(); }
  const ms = (name) => Number(SRC.match(new RegExp(`^const ${name} = (\\d+);$`, 'm'))[1]);
  assert.ok(ms('ANSWER_BOUND_MS') > ms('SURFACE_BOUND_MS'));
  assert.ok(SRC.includes("const inPage = (fn, ...args) => within(ANSWER_BOUND_MS, 'the page does not answer', evaluate(fn, ...args));"));
});
