// Transcript rendering off the CLI's on-disk JSONL. Two renderers: a full
// markdown export (jsonlToMarkdown, tool traffic included) and the chat-message
// list served to both the phone page and the `clodex` CLI
// (jsonlToMessages, user/assistant only). Both read the JSONL the CLI
// writes regardless of which observation path is live, so the remote view
// never depends on the intent machinery. Role and text per entry come from the
// platform reader in transcript-readers.js, sniffed per record.
// Seam: plain functions over a path/string/object; only Node `fs` for the two
// file readers — no main.js state, no Electron.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { once } = require('events');
const { RECORD_CAP_BYTES, CHUNK_BYTES, recordsIn, alignedStart, openSnapshot, replacedSince } = require('./transcript-read');
const {
  sniffReader, promptContent, extractText, isTurnEndEntry, isInterruptEntry, isCodexReply,
} = require('./transcript-readers');
const { imagesOf, clientTagOf } = require('./transcript-records');

// Panel/phone sends carry the operator delivery label; every consumer of
// jsonlToMessages renders the operator's own chat, so drop it (peer labels like
// [agent:from reviewer] stay visible). Injected input can be recorded with the
// leading Ctrl-U (\x15) that _injectText uses to clear the line — control chars
// go first. Applied to every user text whatever entry shape produced it.
function cleanUserText(text) {
  const bare = text.replace(/^[\x00-\x1f]+/, '');
  const label = /^\[agent:from user\]\s*/.exec(bare);
  return label ? clientTagOf(bare.slice(label[0].length)) : { client: null, text: bare };
}

function markdownHead(jsonlPath, agentType, sessionName) {
  return [
    `# ${sessionName} — conversation transcript`,
    `*Agent: ${agentType} · Exported: ${new Date().toISOString()}*`,
    `*Source: \`${jsonlPath}\`*`,
    '---',
  ];
}

function markdownRenderer() {
  let lastRole = null;
  return (line) => {
    const parts = [];
    let obj;
    try { obj = JSON.parse(line); } catch { return parts; }
    if (!obj || typeof obj !== 'object') return parts;
    for (const rec of sniffReader(obj).expand(obj)) {
      const reader = sniffReader(rec);
      const c = reader.classify(rec);
      const full = reader.id === 'claude' ? extractClaudeBlocks((rec.message || {}).content) : '';
      let role = null, text = '';
      if (c.isReply) { role = 'assistant'; text = full || c.text; }
      else if (c.prompt || full) { role = 'user'; text = full || c.prompt; }
      if (!role || !text.trim()) continue;
      if (lastRole !== role) parts.push(role === 'assistant' ? '\n## 🤖 Assistant\n' : '\n## 👤 User\n');
      parts.push(text.trim());
      lastRole = role;
    }
    return parts;
  };
}

function skippedLine(count, cap) {
  return `*${count} record(s) over the ${cap}-byte record cap were left out of this export.*`;
}

function failed(reason, e) {
  return { ok: false, reason, code: (e && e.code) || 'EIO' };
}

function jsonlToMarkdown(jsonlPath, agentType, sessionName, { files = fs, cap = RECORD_CAP_BYTES } = {}) {
  const snap = openSnapshot(files, jsonlPath);
  if (!snap.ok) throw Object.assign(new Error(`transcript ${snap.reason}`), { code: snap.code });
  const parts = markdownHead(jsonlPath, agentType, sessionName);
  const render = markdownRenderer();
  let skipped = 0;
  try {
    for (const r of recordsIn({ files, fd: snap.fd, end: snap.size, cap })) {
      if (r.kind === 'truncated') throw Object.assign(new Error('transcript truncated'), { code: 'ETRUNC' });
      if (r.kind === 'skipped') skipped++;
      else parts.push(...render(r.text));
    }
  } finally { try { files.closeSync(snap.fd); } catch {} }
  if (skipped) parts.push(skippedLine(skipped, cap));
  return parts.join('\n') + '\n';
}

async function exportMarkdown(jsonlPath, dest, { agentType, sessionName, files = fs, cap = RECORD_CAP_BYTES, chunk = CHUNK_BYTES } = {}) {
  const snap = openSnapshot(files, jsonlPath);
  if (!snap.ok) return snap;
  const tmp = path.join(path.dirname(dest), `.${path.basename(dest)}.${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`);
  let out = null;
  let foreign = false;
  let failure = null;
  let skipped = 0;
  const write = async (s) => {
    try {
      if (out.errored) throw out.errored;
      if (!out.write(s)) await once(out, 'drain');
    } catch (e) { throw { failure: failed('unwritable', e) }; }
  };
  try {
    out = files.createWriteStream(tmp, { flags: 'wx' });
    out.on('error', (e) => { if (e && e.code === 'EEXIST') foreign = true; });
    await write(markdownHead(jsonlPath, agentType, sessionName).join('\n'));
    const render = markdownRenderer();
    for (const r of recordsIn({ files, fd: snap.fd, end: snap.size, cap, chunk })) {
      if (r.kind === 'truncated') { failure = { ok: false, reason: 'truncated' }; break; }
      if (r.kind === 'skipped') { skipped++; continue; }
      for (const part of render(r.text)) await write('\n' + part);
    }
    if (!failure && replacedSince(files, jsonlPath, snap)) failure = { ok: false, reason: 'replaced' };
    if (!failure) {
      if (skipped) await write('\n' + skippedLine(skipped, cap));
      await write('\n');
      if (out.errored) throw { failure: failed('unwritable', out.errored) };
      out.end();
      try { await once(out, 'close'); } catch (e) { throw { failure: failed('unwritable', e) }; }
      try { files.renameSync(tmp, dest); } catch (e) { throw { failure: failed('unwritable', e) }; }
      return { ok: true, path: dest, skipped };
    }
  } catch (e) {
    failure = e && e.failure ? e.failure : failed('unreadable', e);
  } finally {
    try { files.closeSync(snap.fd); } catch {}
  }
  if (out && !out.closed) {
    const closed = once(out, 'close').catch(() => {});
    out.destroy();
    await closed;
  }
  if (out && !foreign) { try { files.unlinkSync(tmp); } catch {} }
  return failure;
}

function extractClaudeBlocks(content) {
  if (!Array.isArray(content)) return typeof content === 'string' ? content : '';
  const out = [];
  for (const block of content) {
    if (!block) continue;
    if (block.type === 'text' && block.text) {
      out.push(block.text);
    } else if (block.type === 'tool_use') {
      out.push(`\n\n> 🔧 *Used tool: \`${block.name}\`*`);
    } else if (block.type === 'tool_result') {
      const txt = typeof block.content === 'string'
        ? block.content
        : Array.isArray(block.content)
          ? block.content.filter(c => c?.type === 'text').map(c => c.text).join('\n')
          : '';
      if (txt.trim()) {
        const truncated = txt.length > 500 ? txt.slice(0, 500) + '\n…[truncated]' : txt;
        out.push(`\n\n> 📥 *Tool result:*\n> \`\`\`\n> ${truncated.split('\n').join('\n> ')}\n> \`\`\``);
      }
    }
  }
  return out.join('\n');
}

function maxImageMark(text, images) {
  const marks = [...text.matchAll(/\[Image #(\d+)\]/g)].map((m) => Number(m[1]));
  return Math.max(0, ...marks, ...(images || []).map((img) => img.n));
}

// Transcript → chat messages for every transcript reader: user/assistant
// only, no tool traffic. Reads the on-disk JSONL, which is written by the CLI
// regardless of which observation path (wire vs JsonlWatcher) is live — so the
// remote view never depends on the intent machinery.
function rowsOf(line, at, records) {
  if (!line.trim()) return;
  let obj;
  try { obj = JSON.parse(line); } catch { return; }
  if (!obj || typeof obj !== 'object') return;
  if (obj.isSidechain || obj.isMeta) return;
  for (const rec of sniffReader(obj).expand(obj)) {
    const c = sniffReader(rec).classify(rec);
    let role = null, text = '', images = [], client = null;
    if (c.isReply) { role = 'assistant'; text = c.text; }
    else if (c.prompt) {
      role = 'user';
      images = imagesOf(promptContent(rec), c.prompt);
      // local slash-command echoes and injected context aren't conversation
      text = c.prompt.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
        .replace(/<task-notification>[\s\S]*?<\/task-notification>/g, '').trim();
      if (text.startsWith('<command-name>') || text.startsWith('<local-command-stdout>')) text = '';
      ({ text, client } = cleanUserText(text));
    }
    if (!role || !text.trim()) {
      if (c.turnEnd) records.push({ role: null, text: '', ts: null, turnEnd: true, at });
      continue;
    }
    const row = { role, text: text.trim(), ts: rec.timestamp || null, turnEnd: c.turnEnd, at };
    if (images.length) row.images = images;
    if (client) row.client = client;
    records.push(row);
  }
}

function jsonlToMessages(jsonlPath, limit = 100) {
  const raw = fs.readFileSync(jsonlPath, 'utf-8');
  const records = [];
  for (const line of raw.split('\n')) rowsOf(line, null, records);
  const { messages } = foldMessages(records);
  for (let i = 0; i < messages.length; i++) messages[i].seq = i;
  return messages.slice(-limit);
}

function foldMessages(records) {
  const turns = [];
  let turn = [];
  for (const r of records) {
    if (r.role === 'user' && turn.length) { turns.push(turn); turn = []; }
    turn.push(r);
  }
  if (turn.length) turns.push(turn);

  const messages = [];
  const firsts = [];
  const markMax = new Map();
  for (let t = 0; t < turns.length; t++) {
    const entries = turns[t];
    let lastAssistant = -1;
    for (let i = 0; i < entries.length; i++) if (entries[i].role === 'assistant') lastAssistant = i;
    let tailFinal = t < turns.length - 1;
    if (!tailFinal && lastAssistant >= 0) {
      for (let i = lastAssistant; i < entries.length; i++) if (entries[i].turnEnd) tailFinal = true;
    }
    for (let i = 0; i < entries.length; i++) {
      const r = entries[i];
      if (!r.role) continue;
      const interim = r.role === 'assistant' && !(i === lastAssistant && tailFinal);
      const prev = messages[messages.length - 1];
      if (prev && prev.role === r.role && prev.interim === interim) {
        if (r.role === 'user') {
          const offset = markMax.has(prev) ? markMax.get(prev) : maxImageMark(prev.text, prev.images);
          markMax.set(prev, offset + maxImageMark(r.text, r.images));
          prev.text += '\n\n' + r.text.replace(/\[Image #(\d+)\]/g, (m, n) => `[Image #${Number(n) + offset}]`);
          if (r.images) prev.images = (prev.images || []).concat(r.images.map((img) => ({ ...img, n: img.n + offset })));
        } else prev.text += '\n\n' + r.text;
      } else {
        const m = { role: r.role, text: r.text, ts: r.ts, interim };
        if (r.images) m.images = r.images;
        if (r.client) m.client = r.client;
        messages.push(m);
        firsts.push(r.at);
      }
    }
  }
  return { messages, firsts };
}

const FETCH_TAIL_BYTES = 16 * 1024 * 1024;

function tailMessages(paths, { capBytes = FETCH_TAIL_BYTES, cap = RECORD_CAP_BYTES, chunk = CHUNK_BYTES, files = fs, skipUnopened = false } = {}) {
  const snaps = [];
  try {
    for (const file of Array.isArray(paths) ? paths : [paths]) {
      const snap = openSnapshot(files, file);
      if (!snap.ok && skipUnopened) continue;
      if (!snap.ok) return snap;
      snaps.push({ file, ...snap });
    }
    let base = 0;
    for (const s of snaps) { s.base = base; base += s.size; }
    const fileBytes = base;
    let room = capBytes;
    let first = snaps.length;
    while (first > 0 && room > 0) {
      const s = snaps[--first];
      s.from = Math.max(0, s.size - room);
      room -= s.size - s.from;
    }
    const records = [];
    let skipped = 0;
    let returnedFrom = fileBytes;
    for (let k = first; k < snaps.length; k++) {
      const s = snaps[k];
      const { start, partial } = alignedStart(files, s.fd, s.from);
      for (const r of recordsIn({ files, fd: s.fd, start, end: s.size, partial, cap, chunk })) {
        if (r.kind === 'truncated') return { ok: false, reason: 'truncated' };
        returnedFrom = Math.min(returnedFrom, s.base + r.offset);
        if (r.kind === 'skipped') skipped++;
        else rowsOf(r.text, s.base + r.offset, records);
      }
      if (replacedSince(files, s.file, s)) return { ok: false, reason: 'replaced' };
    }
    const { messages, firsts } = foldMessages(records);
    for (let i = 0; i < messages.length; i++) messages[i].seq = firsts[i];
    return { ok: true, messages, olderOmitted: returnedFrom > 0, fileBytes, bytesReturned: fileBytes - returnedFrom, skipped };
  } catch (e) {
    return failed('unreadable', e);
  } finally {
    for (const s of snaps) { try { files.closeSync(s.fd); } catch {} }
  }
}

let tailCache = null;
function cachedTail(jsonlPath) {
  let st;
  try { st = fs.statSync(jsonlPath); } catch (e) { return failed(e && e.code === 'ENOENT' ? 'missing' : 'unreadable', e); }
  const key = `${jsonlPath}\0${st.ino}\0${st.size}\0${st.mtimeMs}`;
  if (tailCache && tailCache.key === key) return tailCache.tail;
  const tail = tailMessages(jsonlPath);
  if (tail.ok) tailCache = { key, tail };
  return tail;
}

function tailMeta(tail) {
  return { olderOmitted: tail.olderOmitted, fileBytes: tail.fileBytes, bytesReturned: tail.bytesReturned, skipped: tail.skipped };
}

let messageCache = null;
function cachedMessages(jsonlPath) {
  const st = fs.statSync(jsonlPath);
  const key = `${jsonlPath}\0${st.size}\0${st.mtimeMs}`;
  if (messageCache && messageCache.key === key) return messageCache.messages;
  const messages = jsonlToMessages(jsonlPath, Infinity);
  messageCache = { key, messages };
  return messages;
}

function turnStart(all) {
  for (let i = all.length - 1; i >= 0; i--) if (all[i].role === 'user') return all[i].seq;
  return 0;
}

function keepAfter(m, floor) {
  if (m.ts == null) return true;
  const t = Date.parse(m.ts);
  return !Number.isFinite(t) || t >= floor;
}

function sliceSince(all, since, limit, after = null) {
  const cursor = turnStart(all);
  let rows = since == null ? all : all.filter((m) => m.seq >= since);
  const floor = after == null ? NaN : Date.parse(after);
  if (Number.isFinite(floor)) rows = rows.filter((m) => keepAfter(m, floor));
  const page = rows.slice(-limit);
  return { messages: page, cursor, complete: true };
}

module.exports = { FETCH_TAIL_BYTES, jsonlToMarkdown, exportMarkdown, extractClaudeBlocks, jsonlToMessages, tailMessages, cachedTail, tailMeta, cachedMessages, sliceSince, extractText, isTurnEndEntry, isInterruptEntry, isCodexReply };
