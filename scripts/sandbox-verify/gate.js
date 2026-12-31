'use strict';
const BLOCK_TEXT = 'cv-gate: blocked, this call is not on the allow file';
const FIELDS = {
  Bash: { compared: ['command', 'dangerouslyDisableSandbox', 'run_in_background'], ignored: ['description', 'timeout'] },
  Write: { compared: ['file_path', 'content'], ignored: [] },
  Edit: { compared: ['file_path', 'old_string', 'new_string', 'replace_all'], ignored: [] },
  Read: { compared: ['file_path'], ignored: ['offset', 'limit', 'pages'] },
};
const OFF_BY_DEFAULT = ['dangerouslyDisableSandbox', 'run_in_background', 'replace_all'];
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const value = (input, k) => (own(input, k) ? input[k] : OFF_BY_DEFAULT.includes(k) ? false : undefined);
function sameCall(tool, a, b) {
  if (!own(FIELDS, tool) || !a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const f = FIELDS[tool];
  if (Object.keys(a).some((k) => !f.compared.includes(k) && !f.ignored.includes(k))) return false;
  return f.compared.every((k) => value(a, k) === value(b, k) && value(a, k) !== undefined);
}
function decide(allow, used, text) {
  let j; try { j = JSON.parse(text); } catch { return { ok: false, why: 'parse error', tool: null, id: null, lengths: {} }; }
  const input = j && j.tool_input, tool = j && j.tool_name;
  const out = { ok: false, why: 'not on the allow file', tool: typeof tool === 'string' ? tool : null, id: (j && j.tool_use_id) || null, lengths: {} };
  if (input && typeof input === 'object') for (const [k, v] of Object.entries(input)) out.lengths[k] = typeof v === 'string' ? v.length : typeof v;
  if (!j || j.hook_event_name !== 'PreToolUse' || !Array.isArray(allow)) return out;
  const at = allow.findIndex((e) => e.tool === tool && sameCall(tool, input, e.input));
  if (at < 0) return out;
  if ((used[at] || 0) >= allow[at].count) return { ...out, why: 'count used up' };
  used[at] = (used[at] || 0) + 1;
  return { ...out, ok: true, why: 'on the allow file' };
}
module.exports = { decide, sameCall, FIELDS, BLOCK_TEXT };
if (require.main === module) {
  const block = () => { process.stderr.write(BLOCK_TEXT + '\n'); process.exit(2); };
  process.on('uncaughtException', block);
  setTimeout(block, 8000);
  const s = require('net').connect({ path: process.argv[2], allowHalfOpen: true }); let answer = '';
  s.on('error', block); process.stdin.on('error', block);
  s.on('data', (d) => { answer += d; }); s.on('end', () => (answer === 'let through\n' ? process.exit(0) : block()));
  process.stdin.pipe(s);
}
