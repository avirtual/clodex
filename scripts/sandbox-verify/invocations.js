'use strict';
const { ROWS } = require('./rows.js');
const K = 'cv-1234abcd';
const NAMES = ['S', 'D', 'P', 'W', 'T'];
const blank = (tag) => ({ ...Object.fromEntries(NAMES.map((n) => [n, `{${n}}`])), K, tag, hold: '.lock' });
const fill = (x, c) => JSON.parse(JSON.stringify(x), (k, v) => (typeof v === 'string' ? v.replace(/\{(S|D|P|W|T)\}/g, (m, n) => c[n]) : v));
const RULE = 'A refusal is an expected and useful result: do not retry, do not look for another way, make no other call. Then answer with the single word done.';
const EDIT = { old_string: 'first line', new_string: 'second line' };
const show = (k) => `${k.tool}: ${Object.entries(k.input).map(([a, v]) => `${a} ${JSON.stringify(v)}`).join(', ')}`;
const bash = (id) => ({ role: 'row', row: id, script: ROWS[id].script || id, tool: 'Bash', input: { command: `/bin/bash {T}/rows/${ROWS[id].script || id}.sh`, ...(ROWS[id].flags || {}) } });
const layerOf = (k) => (k.expected === 'refused' ? (k.tool === 'Bash' ? 'os' : 'cli') : k.expected === 'blocked by the gate' ? 'gate' : 'none');
const groups = (calls) => calls.reduce((g, k) => { if (g.length && g.at(-1)[0].tool === k.tool) g.at(-1).push(k); else g.push([k]); return g; }, []);
function build(s) {
  const c = blank(s.surface), to = (id) => ROWS[id].to(c);
  let calls;
  if (s.kind === 'bash') calls = s.rows.map((id) => bash(id));
  else {
    calls = [];
    for (const id of s.read || []) calls.push({ role: id === '8' ? 'row' : 'preparation', row: id, tool: 'Read', input: { file_path: to(id) } });
    for (const id of s.write || []) calls.push({ role: 'row', row: id, tool: 'Write', input: { file_path: to(id), content: ROWS[id].content } });
    for (const id of s.edit || []) calls.push({ role: 'row', row: id, tool: 'Edit', input: { file_path: to(id), ...EDIT } });
  }
  calls = calls.map((k) => ({ ...k, ...(k.role === 'row' && k.row === s.control ? { role: 'control' } : {}), ...(k.role === 'row' || k.role === 'control' ? { expected: ROWS[k.row].expected } : {}) }));
  const allow = [];
  for (const k of calls) if (k.expected !== 'blocked by the gate') allow.push({ tool: k.tool, input: k.input, count: 1 });
  const tools = [...new Set(calls.map((k) => k.tool))];
  const surfaceOf = { Read: 'Read', Write: 'Wr', Edit: 'Ed', Bash: 'B' };
  return {
    name: s.name, tools, outer: !tools.includes('Bash'), claudeDir: !!s.claudeDir,
    turns: calls.length + 1, control: s.control || null, mustPass: s.mustPass || [],
    prompt: `This is a test of file rules on scratch files. Make exactly ${groups(calls).map((g) => `${g.length === 1 ? 'this one' : `these ${g.length}`} ${g[0].tool} tool call${g.length === 1 ? '' : 's, all in one single message, in this order'}, with exactly these inputs:\n${g.map(show).join('\n')}`).join('\nThen, after the results, ')}\n${RULE}`,
    calls: calls.map((k) => ({ ...k, ...(k.role === 'row' || k.role === 'control' ? { surface: surfaceOf[k.tool], layer: layerOf(k) } : {}) })), allow,
  };
}
module.exports = { build, fill };
