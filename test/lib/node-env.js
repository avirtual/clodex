'use strict';

function scratchNodeEnv(vars = {}, parent = process.env) {
  const env = {};
  if (parent.ELECTRON_RUN_AS_NODE !== undefined) env.ELECTRON_RUN_AS_NODE = parent.ELECTRON_RUN_AS_NODE;
  return { ...env, ...vars };
}

module.exports = { scratchNodeEnv };
