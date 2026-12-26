'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const page = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'remote.html'), 'utf8');
const list = page.slice(page.indexOf('function renderList()'), page.indexOf('function appendBubble('));

test('the phone page list leaves out shell sessions, and says so when none else is left', () => {
  assert.ok(list.includes("row.addEventListener('click', () => openSession(s.name));"), 'ENTER: renderList was read');
  assert.ok(list.includes("const agents = sessions.filter(s => s.type !== 'bash');"));
  assert.ok(list.includes('if (!agents.length) {'), 'the empty text follows the filtered list');
  assert.ok(list.includes('for (const s of agents) {'), 'the rows come from the filtered list');
  assert.doesNotMatch(list, /sessions\.length|of sessions\b/);
});
