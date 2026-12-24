'use strict';

const assert = require('node:assert');

function assertBefore(src, a, b, message) {
  const at = src.indexOf(a);
  const bt = src.indexOf(b);
  assert.ok(at > -1, `marker missing: ${a}`);
  assert.ok(bt > -1, `marker missing: ${b}`);
  assert.ok(at < bt, message || `expected ${a} before ${b}`);
}

module.exports = { assertBefore };
