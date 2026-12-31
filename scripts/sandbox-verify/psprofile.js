'use strict';
const cp = require('child_process');
function processes() {
  return cp.spawnSync('/bin/ps', ['-axwwo', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 1 << 27 }).stdout.split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+([\s\S]*)$/.exec(l)).filter(Boolean).map((m) => ({ pid: +m[1], ppid: +m[2], cmd: m[3] }));
}
function profileIn(cmd) {
  const at = cmd.indexOf('(version 1)'); if (!/sandbox-exec/.test(cmd) || at < 0) return null;
  const s = cmd.slice(at).replace(/\\012/g, '\n').replace(/\\011/g, '\t');
  let depth = 0, str = false, end = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (str) { if (ch === '\\') i++; else if (ch === '"') str = false; continue; }
    if (ch === ';') { while (i < s.length && s[i] !== '\n') i++; continue; }
    if (ch === '"') { if (depth === 0) break; str = true; } else if (ch === '(') depth++; else if (ch === ')') { depth--; if (depth === 0) end = i + 1; } else if (depth === 0 && !/\s/.test(ch)) break;
  }
  return s.slice(0, end);
}
module.exports = { processes, profileIn };
