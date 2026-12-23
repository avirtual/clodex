'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

const { API_CONTRACT } = require('../api-contract');
const { SURFACES, OPEN_EXCLUSIONS } = require(path.join(__dirname, '..', 'scripts', 'renderer-smoke.js'));

const openChannels = [...new Set(API_CONTRACT
  .filter((e) => e.kind === 'on' && e.channel.startsWith('request-open-'))
  .map((e) => e.channel))];

test('the smoke opens the eleven menu dialogs by their contract channel', () => {
  assert.deepStrictEqual(SURFACES.filter((s) => !s.clicks).map((s) => [s.name, s.channel]), [
    ['New Session', 'request-open-new-dialog'],
    ['Sandbox', 'request-open-sandbox-dialog'],
    ['Peers', 'request-open-peers-dialog'],
    ['Operator Clients', 'request-open-operator-clients'],
    ['Discovery', 'request-open-discovery'],
    ['Plugins', 'request-open-plugins-dialog'],
    ['Create Team', 'request-open-team-create'],
    ['Test Box Activity', 'request-open-test-activity'],
    ['Preferences', 'request-open-preferences'],
    ['Help', 'request-open-help'],
    ['Messages', 'request-open-messages'],
  ]);
});

test('two more surfaces open the Assistant settings panel, from the console header and from Preferences', () => {
  assert.deepStrictEqual(SURFACES.filter((s) => s.clicks), [
    { name: 'Assistant Settings', clicks: ['#assistant-entry', '.assistant-settings-btn'], root: '.assistant-settings', close: '.assistant-settings-btn', alsoVisible: '#assistant-console' },
    { name: 'Assistant Settings from Preferences', channel: 'request-open-preferences', clicks: ['#prefs-assistant-open'], root: '.assistant-settings', close: '.assistant-settings-btn', alsoVisible: '#assistant-console' },
  ]);
});

test('every request-open-* channel is either smoked or excluded with a reason', () => {
  assert.ok(openChannels.includes('request-open-test-activity'), 'ENTER: the contract scan found the open channels');
  const smoked = new Set(SURFACES.map((s) => s.channel));
  for (const ch of openChannels) {
    const reason = OPEN_EXCLUSIONS[ch];
    assert.ok(smoked.has(ch) !== (typeof reason === 'string' && reason.length > 0),
      `${ch}: must be in exactly one of SURFACES or OPEN_EXCLUSIONS (with a reason)`);
  }
});

test('no smoked or excluded channel is missing from the contract', () => {
  const known = new Set(openChannels);
  for (const ch of [...SURFACES.filter((s) => s.channel || !s.clicks).map((s) => s.channel), ...Object.keys(OPEN_EXCLUSIONS)]) {
    assert.ok(known.has(ch), `${ch} is not a request-open-* channel in api-contract.js`);
  }
});

test('every surface names a root to wait on and a close control to click', () => {
  for (const s of SURFACES) {
    assert.ok(typeof s.root === 'string' && s.root, `${s.name}: root`);
    assert.ok(typeof s.close === 'string' && s.close, `${s.name}: close`);
  }
});
