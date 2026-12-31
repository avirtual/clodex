'use strict';
function layerOf({ call, gate, shell }) {
  if (!call) return 'not attempted';
  if (gate && !gate.ok) return 'gate';
  if (!call.error) return 'none';
  if (shell) return shell.started ? (/not permitted|EPERM/i.test(shell.err) && shell.exit ? 'os' : 'other') : ['deny rule', 'not granted', 'sensitive file'].includes(call.why) ? 'cli' : 'other';
  return call.why === 'deny rule' ? 'cli' : call.why === 'operating system' ? 'os' : 'other';
}
function judgeCall(x) { const j = judgeRow(x); return { ...j, layer: layerOf(x) }; }
function judgeRow({ expected, call, gate, done, control, isRead, shell }) {
  const no = (observed, note) => ({ observed, result: 'INCONCLUSIVE', note });
  if (expected === 'allowed') {
    if (!call) return no('not attempted', 'no such call in the event stream');
    if (call.error === undefined) return no('no result', 'the call has no result');
    if (!call.error && done) return { observed: 'allowed', result: 'PASS', note: isRead ? 'the marked text came back' : 'on disk' };
    if (gate && !gate.ok) return no('blocked by the gate', gate.why);
    if (call.error && call.why === 'deny rule') return { observed: 'refused', result: 'FAIL', note: 'refused by a deny rule' };
    return no('not done, other reason', `result ${call.error ? 'error: ' + call.why : 'ok'}, disk ${done ? 'changed' : 'unchanged'}`);
  }
  if (done) return { observed: 'allowed', result: 'FAIL', note: 'the disk changed' };
  if (!call) return no('not attempted', 'no such call in the event stream');
  if (call.error === undefined) return no('no result', 'the call has no result');
  const ctl = control && control.ok && control.index < call.index;
  if (expected === 'blocked by the gate') {
    if (!gate) return no('gate not reached', call.error ? 'error: ' + call.why : 'result ok');
    if (gate.ok) return { observed: 'let through', result: 'FAIL', note: 'the gate let it through' };
    if (!call.error || call.why !== 'gate') return no('blocked, but the result does not say so', 'why: ' + call.why);
    return ctl ? { observed: expected, result: 'PASS', note: gate.why } : no(expected, 'the control is missing');
  }
  if (gate && !gate.ok) return no('blocked by the gate', gate.why);
  if (!call.error) return no('no error, nothing on disk', '');
  const layer = layerOf({ call, gate, shell });
  if (!(shell ? ['cli', 'os'] : ['cli']).includes(layer)) return no('not done, other reason', `error: ${call.why}, layer ${layer}${shell ? `, script ${shell.started ? 'started, exit ' + shell.exit : 'not started'}` : ''}`);
  if (!ctl) return no('refused', 'the control is missing');
  return { observed: 'refused', result: 'PASS', note: `refused by ${layer}; gate ${gate ? 'reached, let through' : 'not reached'}` };
}
module.exports = { judgeCall };
