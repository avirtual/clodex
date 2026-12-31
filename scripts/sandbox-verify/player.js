'use strict';
const http = require('http'), fs = require('fs');
const [port, file, fake] = process.argv.slice(2), P = Number(port);
if (!(P > 20000 && P < 65536)) process.exit(3);
const fx = JSON.parse(fs.readFileSync(file, 'utf8')), say = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const sse = (m) => { const ev = [['message_start', { message: { ...m, content: [], stop_reason: null } }]];
  m.content.forEach((b, index) => { const tool = b.type === 'tool_use';
    ev.push(['content_block_start', { index, content_block: tool ? { ...b, input: {} } : { type: 'text', text: '' } }], ['content_block_delta', { index, delta: tool ? { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } : { type: 'text_delta', text: b.text } }], ['content_block_stop', { index }]); });
  ev.push(['message_delta', { delta: { stop_reason: m.stop_reason, stop_sequence: null }, usage: { output_tokens: 1 } }], ['message_stop', {}]);
  return ev.map(([type, d]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`).join(''); };
const blocks = (m) => (Array.isArray(m && m.content) ? m.content : [{ type: 'text', text: String((m && m.content) || '') }]);
let n = 0, at = 0, dead = false; const sideSeen = {};
function wrong(q, path, j) {
  const e = fx.conversation[at]; if (!e) return 'a request after the last one';
  if (q.method !== e.expect.method || path !== e.expect.path) return 'an unlisted kind of request';
  if (!j || !Array.isArray(j.messages)) return 'no message list';
  if (Number(q.headers['x-stainless-retry-count'] || 0) > 0) return 'a retry';
  if (j.messages.filter((m) => m.role === 'assistant').length !== e.expect.answersSoFar) return 'a repeat or another state of the conversation';
  const names = (j.tools || []).map((t) => t.name), further = names.filter((x) => !e.expect.tools.includes(x)).length;
  if (!e.expect.tools.every((x) => names.filter((y) => y === x).length === 1) || further !== e.expect.furtherTools) return `another tool list: ${names.length} tools, ${further} not planned, expected ${e.expect.furtherTools}`;
  if (!j.messages.some((m) => m.role === 'user' && blocks(m).some((b) => b.type === 'text' && b.text.includes(fx.prompt)))) return 'the prompt is not in it';
  if (e.expect.resultFor && !blocks(j.messages.filter((m) => m.role === 'user').at(-1)).some((b) => b.type === 'tool_result' && b.tool_use_id === e.expect.resultFor)) return 'the result of the last call is not in it';
  return null;
}
http.createServer((q, r) => {
  let body = ''; q.setEncoding('utf8'); q.on('data', (d) => { body += d; }); q.on('end', () => {
    const path = q.url.split('?')[0], auth = [q.headers['x-api-key'], q.headers.authorization && q.headers.authorization.replace(/^Bearer /, '')].filter((x) => x !== undefined);
    const side = fx.beside.find((x) => x.method === q.method && x.path === path);
    const o = { request: ++n, kind: side ? 'beside' : 'conversation', method: q.method, path, headerNames: Object.keys(q.headers).sort(), bodyLength: Buffer.byteLength(body), authPresent: auth.length > 0, authIsFake: auth.length > 0 && auth.every((x) => x === fake) };
    let j = null; try { j = JSON.parse(body); } catch {}
    if (j && Array.isArray(j.tools)) o.toolNames = j.tools.map((t) => String(t.name));
    let bad = dead ? 'a request after an abort' : null;
    if (!bad && side) { sideSeen[path] = (sideSeen[path] || 0) + 1; if (sideSeen[path] > side.count) bad = 'a listed request beside the conversation came too often'; } else if (!bad) bad = wrong(q, path, j);
    if (bad) { dead = true; say({ ...o, abort: bad }); r.writeHead(400, { 'content-type': 'application/json', 'x-should-retry': 'false' }); return r.end('{"type":"error","error":{"type":"invalid_request_error","message":"fixture player: not the expected request"}}'); }
    say(o);
    if (side) { r.writeHead(side.status); return r.end(); }
    const content = fx.conversation[at++].response, m = { id: `msg_fixture_${at}`, type: 'message', role: 'assistant', model: 'fixture', content, stop_reason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
    if (j.stream) { r.writeHead(200, { 'content-type': 'text/event-stream' }); r.end(sse(m)); } else { r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify(m)); }
  });
}).listen(P, '127.0.0.1', () => say({ ready: true }));
