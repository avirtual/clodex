'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

test('fixtures: no .js, .cjs or .mjs file under test/fixtures (node --test would load it as a test)', () => {
  const found = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(c|m)?js$/.test(e.name)) found.push(p); } };
  walk(path.join(__dirname, 'fixtures'));
  assert.deepStrictEqual(found, []);
});
