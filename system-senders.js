'use strict';

const SYSTEM_SENDER_GLYPHS = {
  reminder: '◷',
  reboot: '↻',
  'ticket-loop': '⇄',
  'ticket-watchdog': '◉',
  monitor: '▣',
  memory: '◈',
  exec: '▸',
  terminal: '▤',
  team: '⊞',
  'clodex-team': '⊞',
  wirescope: '∿',
  'deploy-fix': '⚙',
  permission: '⊩',
  'operator-assistant': '◇',
};

const SYSTEM_SENDERS = new Set([...Object.keys(SYSTEM_SENDER_GLYPHS), 'clodex', 'user']);

const RESERVED_SENDER_NAMES = new Set([...SYSTEM_SENDERS, 'relay', 'ctl-admin', 'peer', 'ext', 'scratch']);
const RESERVED_SENDER_SUFFIX_RE = /-(loop|watchdog)$/;

const HOST_NOTE_FROM = 'Clodex (app)';

const HUMAN_WORD_SENDERS = ['user', 'operator-assistant'];
const MACHINE_INPUT_RE = `\\[agent:(?!from (?:${HUMAN_WORD_SENDERS.join('|')})\\b)`;

function isReservedSenderName(name) {
  const n = String(name).toLowerCase();
  return RESERVED_SENDER_NAMES.has(n) || RESERVED_SENDER_SUFFIX_RE.test(n);
}

function reservedSenderError(name) {
  return `"${name}" is reserved for a system sender`;
}

module.exports = { HOST_NOTE_FROM, HUMAN_WORD_SENDERS, MACHINE_INPUT_RE, SYSTEM_SENDER_GLYPHS, SYSTEM_SENDERS, RESERVED_SENDER_NAMES, RESERVED_SENDER_SUFFIX_RE, isReservedSenderName, reservedSenderError };
