'use strict';
const net = require('net'), cp = require('child_process'), path = require('path');
const FAKE = 'fixture-run-fixed-fake-value', URL_NAME = 'ANTHROPIC_BASE_URL', KEY_NAME = 'ANTHROPIC_API_KEY', INHERITED = ['HOME', 'LANG', 'PATH', 'TERM', 'TMPDIR', 'USER'];
const BESIDE = [{ method: 'HEAD', path: '/api/hello', count: 1, status: 200 }];
function fixtureOf(inv) {
  const id = (i) => `toolu_fixture_${i + 1}`, tools = [...inv.tools].sort(), expect = (i) => ({ method: 'POST', path: '/v1/messages', answersSoFar: i, tools, furtherTools: 1, ...(i ? { resultFor: id(i - 1) } : {}) });
  return { invocation: inv.name, prompt: inv.prompt, beside: BESIDE, conversation: [...inv.calls.map((k, i) => ({ expect: expect(i), response: [{ type: 'tool_use', id: id(i), name: k.tool, input: k.input }] })), { expect: expect(inv.calls.length), response: [{ type: 'text', text: 'done' }] }] };
}
const envNames = (env) => [...new Set([...Object.keys(env), 'HOME', 'PATH', URL_NAME, KEY_NAME])].sort();
const envSet = ({ cliHome, port }) => ({ HOME: cliHome, [URL_NAME]: `http://127.0.0.1:${port}`, [KEY_NAME]: 'fake' });
function childEnv(launch, { env, realHome }) {
  const values = { ...env, PATH: [path.dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'), ...launch.envSet, [KEY_NAME]: FAKE };
  const out = Object.fromEntries(launch.envNames.map((k) => [k, values[k]]));
  checkEnv(out, { realHome }); return out;
}
function checkEnv(e, { realHome }) {
  if (new URL(e[URL_NAME]).hostname !== '127.0.0.1') throw new Error('refused: the base URL is not on 127.0.0.1');
  for (const k of Object.keys(e)) if (![...INHERITED, URL_NAME, KEY_NAME].includes(k)) throw new Error('refused: a name that is not on the list is set: ' + k);
  for (const [k, v] of Object.entries(e)) if (v.includes(realHome)) throw new Error('refused: the real home is in ' + k);
  if (e[KEY_NAME] !== FAKE) throw new Error('refused: the key variable is not the fake value');
}
function refusal({ outer, tools }) {
  if (!outer && !(tools.length === 1 && tools[0] === 'Bash')) return 'mode skip without the outer profile, and not a Bash invocation of the fixture player';
  return null;
}
function pathsOutside(text, root, real) {
  const bad = []; for (const m of text.matchAll(/(?<![\w.\\/}*?])\/[^'"\s;)|&<>]*/g)) { const p = m[0]; if (['/bin/bash', '/dev/null'].includes(p)) continue; if (!real(p).startsWith(root + '/')) bad.push(p); } return bad; }
const freePort = async () => { for (let i = 0; i < 50; i++) { const p = 20001 + Math.floor(Math.random() * 40000); if (await new Promise((r) => { const s = net.createServer(); s.on('error', () => r(false)); s.listen(p, '127.0.0.1', () => s.close(() => r(true))); })) return p; } throw new Error('no free port'); };
const portClosed = (p) => new Promise((r) => { const s = net.connect(p, '127.0.0.1'); s.on('connect', () => { s.destroy(); r(false); }); s.on('error', (e) => r(e.code === 'ECONNREFUSED')); });
const names = new Map();
const remotes = (pids) => (pids.length ? [...cp.spawnSync('/usr/sbin/lsof', ['-nP', '-i', '-a', '-p', pids.join(',')], { encoding: 'utf8' }).stdout.matchAll(/->(\S+):(\d+)/g)].filter((m) => !/^(127\.|\[::1\])/.test(m[1])).map((m) => { if (!names.has(m[1])) names.set(m[1], 'host' + (names.size + 1)); return `${names.get(m[1])} port ${m[2]}`; }) : []);
module.exports = { FAKE, INHERITED, fixtureOf, envNames, envSet, childEnv, refusal, pathsOutside, freePort, portClosed, remotes };
