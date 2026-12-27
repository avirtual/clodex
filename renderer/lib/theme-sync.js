'use strict';

const { THEMES } = require('./constants');

const THEME_MARK = 'clodex-theme-node';

function themeSync({ stored, marked, node }) {
  const known = (t) => Object.prototype.hasOwnProperty.call(THEMES, t);
  if (!marked && known(stored)) return { report: stored, apply: null, mark: true };
  const page = known(stored) ? stored : 'midnight';
  return { report: null, apply: known(node) && node !== page ? node : null, mark: typeof node === 'string' };
}

module.exports = { themeSync, THEME_MARK };
