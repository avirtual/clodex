'use strict';
const { BARE, PART_S } = require('./rows.js'), { build } = require('./invocations.js');
function makePlan() {
  const S = PART_S.map((s) => ({ ...build(s), fixture: `fixtures/${s.name}.json` }));
  if (S.some((i) => i.outer === i.tools.includes('Bash'))) throw new Error('an invocation with the wrong protection');
  for (const i of S) for (const k of i.calls) if (k.tool === 'Bash' && !BARE[k.row]) throw new Error('no line for ' + k.row);
  return S;
}
module.exports = { makePlan };
