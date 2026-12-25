'use strict';

const fs = require('fs');
const path = require('path');
const { SIDEBAR_WIDTH_DEFAULT } = require('../sidebar-width');
const { segmentsOf } = require('../transcript-records');
const { SIDE_PANE_MIN_PX } = require('../renderer/lib/side-pane-tabs');

const DAY_MS = 24 * 60 * 60 * 1000;
const AGES = [['4d', 4], ['400d', 400]];
const WINDOW_MIN_PX = 600;
const NARROW_PX = WINDOW_MIN_PX - SIDEBAR_WIDTH_DEFAULT;
const TOLERANCE_PX = 0.5;
const TIME_FORMS = {
  day: /^\d{1,2} [A-Z][a-z]{2} \d{2}:\d{2}$/,
  year: /^\d{1,2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}$/,
};
const LONG_TEXT = 'check the release notes against the merged branches and list every one that changed a displayed time '.repeat(6).trim();
const TICKET_TITLE_CHARS = 120;
const NAME_CHARS = 64;
const LONG_SEAT = 'smoke-seat-'.padEnd(NAME_CHARS, 'W');
const LONG_HINT = 'smokehint'.padEnd(NAME_CHARS, 'm');
const ROLE_CHARS = 32;
const LONG_ROLE = 'smoke-role-'.padEnd(ROLE_CHARS, 'W');
const LONG_ACCOUNT = 'smoke-account-'.padEnd(ROLE_CHARS, 'w');
const ROLE_NARROW_PX = 500;

function timeForm(ts, now) {
  return new Date(ts).getFullYear() === new Date(now).getFullYear() ? 'day' : 'year';
}

function fitCases(now) {
  const at = AGES.map(([tag, days]) => ({ tag, ts: now - days * DAY_MS }));
  const requests = at.map(({ tag, ts }) => ({
    name: `clodex-hand-release-review-long-name-request-${tag}`, workspaceId: 'smoke-ws', kind: 'permission', ts, pending: 1,
    message: 'Bash: npm run build:web && git status --short',
  }));
  const notes = at.map(({ tag, ts }) => ({
    id: `smoke-note-${tag}`, kind: 'shout', author: 'assistant', from: `clodex-hand-release-review-long-name-note-${tag}`, workspaceId: 'smoke-ws',
    createdAt: ts, readAt: ts, replyable: true, body: 'The release is held until the smoke test is green.',
  }));
  const heads = [
    ...at.map(({ tag, ts }, i) => ({ id: `smoke-command-${tag}`, kind: 'command', ts, turn: i + 1, name: `/smoke-command-${tag}`, args: LONG_TEXT })),
    ...at.map(({ tag, ts }, i) => ({ id: `smoke-prompt-${tag}`, kind: 'prompt', ts, turn: i + 3, source: 'typed', text: `smoke-prompt-${tag} ${LONG_TEXT}` })),
  ];
  const cards = at.map(({ tag, ts }, i) => {
    const text = `[agent:task done t3216] smoke-card-${tag} the branch is green on the full suite and waits for your word on the merge\n[agent:end]`;
    return { id: `smoke-card-${tag}`, kind: 'assistant', ts, turn: i + 1, text, segments: segmentsOf(text) };
  });
  const tickets = at.map(({ tag, ts }, i) => ({
    id: `smoke-ticket-${tag}`, kind: 'inbound', ts, turn: i + 1, from: 'clodex-team', ticket: { id: 't3216', tag: null },
    text: `[ticket t3216] ${`smoke-ticket-${tag} `.padEnd(TICKET_TITLE_CHARS, 'W')}`,
  }));
  const activity = at.map(({ tag, ts }) => ({
    id: `smoke-act-${tag}`, kind: 'act', at: new Date(ts).toISOString(), verb: 'message_lead', to: { node: '', team: 'clodex', seat: `clodex-lead-smoke-act-${tag}` },
    payload: 'The merge gate is red; which branch goes first?', state: 'delivered', disposition: 'on',
  }));
  const headTarget = (kind, extra) => at.map(({ tag, ts }) => ({ label: `${kind} ${tag}`, marker: `smoke-${kind}-${tag}`, ts, row: '#smoke-transcript .tr-head', time: '.tr-time', part: '^(.*)$', ...extra }));
  const inboxTarget = (kind, part) => at.map(({ tag, ts }) => ({ label: `${kind} ${tag}`, marker: `long-name-${kind}-${tag}`, ts, row: '#inbox-list .inbox-item-head', time: '.inbox-ago', part }));
  return {
    snapshot: { open: requests.length, at: now, blindSeats: [], requests, shouts: [], other: [], resolved: { items: notes, hasMore: false }, totals: { asksOpen: 0, asksClosedForYou: 0, resolved: notes.length } },
    workspaces: [{ id: 'smoke-ws', name: 'Release workspace' }],
    activity,
    peek: { ok: true, content: 'smoke', size: 5, mtime: 1 },
    diff: { ok: true, untracked: true, diff: '' },
    selection: {
      enabled: true, queued: [], local: { peek: null, pending: [] },
      proxy: { routed: true, hints: [{ id: LONG_HINT, text: 'The merge gate is red.', ttlS: 120, ageS: 0, turnStartOnly: true }] },
    },
    team: {
      name: 'smoke-team', root: '/smoke', lead: 'smoke-lead',
      roles: { lead: {}, [LONG_ROLE]: { dispatch: 'worktree', account: LONG_ACCOUNT } },
    },
    cases: [
      {
        name: 'Dated inbox row', open: 'inbox', surface: '#inbox-drawer', resize: '#inbox-drawer', narrow: '1px',
        targets: [...inboxTarget('request', '^since (.*) · [^·]*$'), ...inboxTarget('note', '^[^·]* · read (.*)$')],
      },
      {
        name: 'Dated transcript head', open: 'transcript', records: heads, surface: '#smoke-transcript .transcript-pane', resize: '#smoke-transcript', narrow: `${NARROW_PX}px`,
        targets: [...headTarget('command', { clamps: '.tr-head-text' }), ...headTarget('prompt')],
      },
      {
        name: 'Dated transcript card', open: 'transcript', records: cards, surface: '#smoke-transcript .transcript-pane', resize: '#smoke-transcript', narrow: `${NARROW_PX}px`,
        targets: headTarget('card', { row: '#smoke-transcript .intent-card-head' }),
      },
      {
        name: 'Dated ticket row', open: 'transcript', records: tickets, surface: '#smoke-transcript .transcript-pane', resize: '#smoke-transcript', narrow: `${NARROW_PX}px`,
        targets: headTarget('ticket', { row: '#smoke-transcript .tr-box-head', cuts: '.tr-box-preview' }),
      },
      {
        name: 'Side pane head', open: 'sidePane', seat: LONG_SEAT, surface: '#side-pane', resize: '#dock', narrow: `${SIDE_PANE_MIN_PX}px`,
        targets: [{ label: 'side pane', marker: LONG_SEAT, row: '#side-pane-head', control: '#side-pane-close', cuts: '#side-pane-seat' }],
      },
      {
        name: 'Pushed file row', open: 'sidePane', seat: 'smoke-seat', file: '/smoke/pushed.md', pushedBy: LONG_SEAT, surface: '#side-pane', resize: '#dock', narrow: `${SIDE_PANE_MIN_PX}px`,
        targets: [{ label: 'pushed file', marker: LONG_SEAT, row: '.side-file-bar', control: '.file-peek-open[title="Open in the default editor"]', cuts: '.side-file-by' }],
      },
      {
        name: 'Selection popover head', open: 'selection', surface: '#selection-popover', resize: '#selection-popover', narrow: `${NARROW_PX}px`,
        targets: [{ label: 'selection popover', marker: LONG_HINT, row: '#selection-popover .sel-head', control: '.sel-meta', cuts: '.sel-title' }],
      },
      {
        name: 'Team role row', open: 'teamRoles', surface: '#team-roles-popover', resize: '#team-roles-popover', narrow: `${ROLE_NARROW_PX}px`,
        targets: [{ label: 'team role', marker: LONG_ROLE, row: '#team-roles-list .team-role-summary', control: '.team-role-disclose', cuts: '.team-role-key' }],
      },
      {
        name: 'Dated assistant row', open: 'assistant', surface: '#assistant-console', resize: '#assistant-console', narrow: `${NARROW_PX}px`,
        targets: at.map(({ tag, ts }) => ({ label: `activity ${tag}`, marker: `smoke-act-${tag}`, ts, row: '#assistant-console .assistant-activity .assistant-row-head', time: '.assistant-time', part: '^(.*)$' })),
      },
    ],
  };
}

function measureFit(doc, styleOf, surface, targets) {
  const boxOf = (node) => {
    const { left, right, top, bottom, width, height } = node.getBoundingClientRect();
    return { left, right, top, bottom, width, height };
  };
  const textLineTops = (node, lineHeight) => {
    const range = doc.createRange();
    range.selectNodeContents(node);
    const tops = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0).map((r) => r.top).sort((a, b) => a - b);
    return tops.reduce((lines, top) => (lines.length && top - lines[lines.length - 1] <= lineHeight / 2 ? lines : [...lines, top]), []);
  };
  const root = doc.querySelector(surface);
  return {
    width: root ? boxOf(root).width : 0,
    targets: targets.map((t) => {
      const row = Array.from(doc.querySelectorAll(t.row)).find((n) => n.textContent.includes(t.marker));
      const time = row ? row.querySelector(t.control || t.time) : null;
      if (!time) return { found: false, rowFound: Boolean(row) };
      const near = time.previousElementSibling || time.nextElementSibling;
      const style = styleOf(time);
      const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2;
      const clamp = t.clamps ? row.querySelector(t.clamps) : null;
      const cut = t.cuts ? row.querySelector(t.cuts) : null;
      return {
        found: true,
        text: time.textContent,
        time: boxOf(time),
        row: boxOf(row),
        surface: root ? boxOf(root) : null,
        near: near ? { name: near.className || near.tagName, box: boxOf(near) } : null,
        lineHeight,
        lineTops: textLineTops(time, lineHeight),
        overflow: time.scrollWidth - time.clientWidth,
        clamped: clamp ? clamp.scrollHeight > clamp.clientHeight : null,
        cut: cut ? cut.scrollWidth > cut.clientWidth : null,
      };
    }),
  };
}

function measuredAll(m) {
  return m.width > 0 && m.targets.length > 0 && m.targets.every((t) => t.found && t.time.width > 0 && t.time.height > 0 && t.lineTops.length > 0);
}

const px = (n) => String(Math.round(n * 10) / 10);
const boxText = (b) => `x ${px(b.left)}..${px(b.right)} y ${px(b.top)}..${px(b.bottom)}`;

function fitProblems(target, m, now) {
  if (!m.found) return [`not found (${m.rowFound ? `its row has no ${target.control || target.time}` : `no ${target.row} holds "${target.marker}"`})`];
  if (!(m.time.width > 0 && m.time.height > 0)) return [`has a zero-size box (${boxText(m.time)}), text "${m.text}"`];
  if (!m.lineTops.length) return [`has no text on screen: no text rectangle in its box (${boxText(m.time)}), text "${m.text}"`];
  const out = [];
  const form = timeForm(target.ts, now);
  const dated = target.control ? null : new RegExp(target.part).exec(m.text);
  if (!target.control && (!dated || !TIME_FORMS[form].test(dated[1]))) out.push(`text "${m.text}" does not carry the ${form === 'year' ? 'D Mon YYYY HH:MM' : 'D Mon HH:MM'} form`);
  if (m.time.right > m.row.right + TOLERANCE_PX) out.push(`runs ${px(m.time.right - m.row.right)}px past the right edge of its row`);
  if (m.time.left < m.row.left - TOLERANCE_PX) out.push(`starts ${px(m.row.left - m.time.left)}px left of its row`);
  if (m.surface && m.time.right > m.surface.right + TOLERANCE_PX) out.push(`runs ${px(m.time.right - m.surface.right)}px past the right edge of its pane`);
  if (m.surface && m.time.left < m.surface.left - TOLERANCE_PX) out.push(`starts ${px(m.surface.left - m.time.left)}px left of its pane`);
  if (target.control && m.surface && m.time.bottom > m.surface.bottom + TOLERANCE_PX) out.push(`runs ${px(m.time.bottom - m.surface.bottom)}px below its pane`);
  if (target.control && m.surface && m.time.top < m.surface.top - TOLERANCE_PX) out.push(`starts ${px(m.surface.top - m.time.top)}px above its pane`);
  if (!target.control && m.lineTops.length !== 1) out.push(`is not on one line: its text wraps onto ${m.lineTops.length} lines`);
  if (m.overflow > 1) out.push(`is cut off by ${px(m.overflow)}px inside its own box`);
  if (m.near) {
    const over = Math.min(m.time.right, m.near.box.right) - Math.max(m.time.left, m.near.box.left);
    const down = Math.min(m.time.bottom, m.near.box.bottom) - Math.max(m.time.top, m.near.box.top);
    if (over > TOLERANCE_PX && down > TOLERANCE_PX) out.push(`overlaps its neighbour ${m.near.name} by ${px(over)}x${px(down)}px`);
  }
  if (target.clamps && !m.clamped) out.push(`its row does not clamp ${target.clamps}, so the case does not test a clamped head`);
  if (target.cuts && !m.cut && !(target.control && out.length)) out.push(`its row does not cut ${target.cuts}, so the case does not test a cut title`);
  return out;
}

function targetNoun(target) {
  return target.control ? `last control ${target.control}` : 'time';
}

function fitDetail(m, noun = 'time') {
  if (!m.found) return '';
  return `text "${m.text}"; ${noun} ${boxText(m.time)}; row ${boxText(m.row)}; ${m.surface ? `pane ${boxText(m.surface)}; ` : ''}${m.near ? `neighbour ${m.near.name} ${boxText(m.near.box)}` : 'no neighbour'}; ${noun} ${px(m.time.height)}px high; text line tops ${m.lineTops.map(px).join(', ') || 'none'}; line height ${px(m.lineHeight)}px`;
}

function shotsArg(argv) {
  const i = argv.findIndex((a) => a === '--shots' || a.startsWith('--shots='));
  if (i < 0) return { dir: null };
  const dir = argv[i] === '--shots' ? argv[i + 1] : argv[i].slice('--shots='.length);
  return dir && !dir.startsWith('--') ? { dir } : { dir: null, error: '--shots needs a directory: --shots DIR' };
}

function shotFile(name) {
  const stem = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!stem) throw new Error(`no file name in "${name}"`);
  return `${stem}.png`;
}

function writeShot(dir, name, png) {
  if (!png || !png.length) throw new Error('the page capture is empty');
  const file = path.join(dir, shotFile(name));
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, png, { flag: 'wx' });
  return file;
}

module.exports = { WINDOW_MIN_PX, NARROW_PX, timeForm, fitCases, measureFit, measuredAll, fitProblems, targetNoun, fitDetail, shotsArg, shotFile, writeShot };
