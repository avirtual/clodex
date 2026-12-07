'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { API_CONTRACT } = require('../api-contract');

const SMOKE_SRC = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'renderer-smoke.js'), 'utf8');

function stubKeys(src) {
  const start = src.indexOf('const STUBS = {');
  assert.ok(start >= 0, 'const STUBS = { not found in scripts/renderer-smoke.js');
  const end = src.indexOf('\n};', start);
  assert.ok(end > start, 'end of the STUBS table not found');
  const body = src.slice(start, end);
  return new Set([...body.matchAll(/^ {2}'([^']+)':/gm)].map((m) => m[1]));
}

const ACTION_ONLY = {
  'wirescope:start': 'sent only from a Start button click; the smoke never clicks it',
  'wirescope:stop': 'sent only from a Stop button click; the smoke never clicks it',
  'wirescope:restart': 'sent only from a Restart button click; the smoke never clicks it',
  'wirescope:prune': 'sent from the Clear button, an age change, or after a pruneInfo answer with data; the pruneInfo stub answers {} so the open path stops before it',
};

const wirescopeInvokes = [...new Set(API_CONTRACT
  .filter((e) => e.kind === 'invoke' && e.channel.startsWith('wirescope:'))
  .map((e) => e.channel))];

test('every wirescope:* invoke channel has a smoke stub row or an action-only reason', () => {
  const stubs = stubKeys(SMOKE_SRC);
  assert.ok(stubs.has('wirescope:pruneInfo'), 'ENTER: the STUBS table was read');
  assert.ok(wirescopeInvokes.includes('wirescope:pruneInfo'), 'ENTER: the contract scan found wirescope invokes');
  for (const ch of wirescopeInvokes) {
    const reason = ACTION_ONLY[ch];
    assert.ok(stubs.has(ch) !== (typeof reason === 'string' && reason.length > 0),
      `${ch}: must be in exactly one of the smoke STUBS table or ACTION_ONLY (with a reason)`);
  }
});

test('every ACTION_ONLY channel is a wirescope invoke in the contract', () => {
  for (const ch of Object.keys(ACTION_ONLY)) {
    assert.ok(wirescopeInvokes.includes(ch), `${ch} is not a wirescope:* invoke in api-contract.js`);
  }
});
