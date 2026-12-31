'use strict';

const crypto = require('crypto');

const PIN_ALIAS = 'clodex-pin';
const KEY_TYPES = ['ssh-ed25519', 'ssh-rsa', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521'];
const CERT_SUFFIX = '-cert-v01@openssh.com';
const HOST_KEY_PREFIX = 'debug1: Server host key: ';
const HOST_CERT_PREFIX = 'debug1: Server host certificate: ';
const PIN_PATH = /^\/[A-Za-z0-9._+/-]+$/;
const SETTINGS_LINE = /^([^ \t\r]+)(?: ([^]*))?$/;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;
const READ_KEYS = [
  'hostname', 'user', 'port', 'hostkeyalias', 'stricthostkeychecking', 'userknownhostsfile', 'globalknownhostsfile',
  'knownhostscommand', 'verifyhostkeydns', 'proxyjump', 'proxycommand', 'revokedhostkeys', 'controlpath',
];

const refuse = (reason) => ({ ok: false, reason });
const refused = (value) => !!value && value.ok === false;
const fieldsOf = (value) => (value && typeof value === 'object' ? value : {});
const isText = (value) => typeof value === 'string' && value !== '';
const isSet = (value) => value != null && value !== 'none';
const linesOf = (text) => (typeof text === 'string' ? text.split(/\r?\n/) : []);
const isStringList = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string');
const isPlainArgument = (value) => typeof value === 'string' && !CONTROL_CHARACTER.test(value);

function decodeBlob(blob) {
  if (!isText(blob)) return null;
  const bytes = Buffer.from(blob, 'base64');
  return bytes.length > 0 && bytes.toString('base64') === blob ? bytes : null;
}

function parseEffective(text) {
  const values = new Map();
  for (const line of typeof text === 'string' ? text.split('\n') : []) {
    if (line === '') continue;
    const match = SETTINGS_LINE.exec(line);
    if (!match) return refuse('settings-unreadable');
    const key = match[1].toLowerCase();
    if (values.has(key) && READ_KEYS.includes(key)) return refuse('settings-unreadable');
    values.set(key, match[2] || '');
  }
  const one = (key) => (values.has(key) ? values.get(key) : null);
  const list = (key) => (values.has(key) ? values.get(key).split(/[ \t]+/).filter(Boolean) : []);
  const port = /^\d{1,5}$/.test(one('port') || '') ? Number(one('port')) : 0;
  if (!one('hostname') || !one('user') || port < 1 || port > 65535) return refuse('settings-unreadable');
  return {
    hostname: one('hostname'),
    user: one('user'),
    port,
    hostkeyalias: one('hostkeyalias'),
    stricthostkeychecking: one('stricthostkeychecking'),
    userknownhostsfile: list('userknownhostsfile'),
    globalknownhostsfile: list('globalknownhostsfile'),
    knownhostscommand: one('knownhostscommand'),
    verifyhostkeydns: one('verifyhostkeydns'),
    proxyjump: one('proxyjump'),
    proxycommand: one('proxycommand'),
    revokedhostkeys: one('revokedhostkeys'),
    controlpath: one('controlpath'),
  };
}

function unsupportedReason(effective) {
  const settings = fieldsOf(effective);
  if (settings !== effective || refused(settings)) return 'settings-unreadable';
  const isOneOf = (value, words) => words.includes(String(value).toLowerCase());
  if (isOneOf(settings.stricthostkeychecking, ['false', 'no', 'off'])) return 'checking-off';
  if (isSet(settings.knownhostscommand)) return 'known-hosts-command';
  if (isOneOf(settings.verifyhostkeydns, ['true', 'yes', 'ask'])) return 'dns-trust';
  if (isSet(settings.proxyjump)) return 'jump-host';
  if (isSet(settings.proxycommand)) return 'proxy-command';
  return null;
}

function lookupNameOf(effective) {
  const { hostkeyalias, hostname, port } = fieldsOf(effective);
  if (isText(hostkeyalias)) return hostkeyalias.toLowerCase();
  if (!isText(hostname) || !Number.isInteger(port)) return refuse('settings-unreadable');
  return (port === 22 ? hostname : `[${hostname}]:${port}`).toLowerCase();
}

function parseDiscovery(result) {
  const { code, stderr } = fieldsOf(result);
  if (code !== 0) return refuse('discovery-failed');
  const lines = linesOf(stderr);
  if (lines.some((line) => line.startsWith(HOST_CERT_PREFIX))) return refuse('host-certificate');
  const found = lines.filter((line) => line.startsWith(HOST_KEY_PREFIX));
  if (found.length > 1) return refuse('several-host-key-lines');
  const match = /^(\S+) SHA256:([A-Za-z0-9+/]{43})$/.exec((found[0] || '').slice(HOST_KEY_PREFIX.length));
  if (!match) return refuse('no-host-key-line');
  if (match[1].endsWith(CERT_SUFFIX)) return refuse('host-certificate');
  if (!KEY_TYPES.includes(match[1])) return refuse('key-type');
  return { keyType: match[1], fingerprint: match[2] };
}

function fingerprintOf(blob) {
  const bytes = decodeBlob(blob);
  if (!bytes) return refuse('blob');
  return crypto.createHash('sha256').update(bytes).digest('base64').replace(/=+$/, '');
}

function parseKnownHosts(texts) {
  const entries = [];
  for (const text of Array.isArray(texts) ? texts : []) {
    for (const raw of linesOf(text)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const fields = line.split(/[ \t]+/);
      const marker = fields[0].startsWith('@') ? fields.shift() : null;
      const [hosts = '', keyType = '', blob = ''] = fields;
      entries.push({ marker, items: hosts.split(','), keyType, blob });
    }
  }
  return entries;
}

function itemNames(item, name) {
  if (!item.startsWith('|')) return item.toLowerCase() === name;
  const match = /^\|1\|([^|]+)\|([^|]+)$/.exec(item);
  if (!match) return false;
  const mac = crypto.createHmac('sha1', Buffer.from(match[1], 'base64')).update(name).digest('base64');
  return mac === match[2];
}

function patternMatches(pattern, name) {
  const glob = pattern.toLowerCase();
  let at = 0;
  let star = -1;
  let resume = 0;
  for (let i = 0; i < name.length;) {
    if (glob[at] === '*') {
      star = at;
      at += 1;
      resume = i;
    } else if (at < glob.length && (glob[at] === '?' || glob[at] === name[i])) {
      at += 1;
      i += 1;
    } else if (star >= 0) {
      at = star + 1;
      resume += 1;
      i = resume;
    } else {
      return false;
    }
  }
  while (glob[at] === '*') at += 1;
  return at === glob.length;
}

function negatedFor(items, name) {
  return items.some((item) => item.startsWith('!') && patternMatches(item.slice(1), name));
}

function plainLineNames(items, name) {
  if (negatedFor(items, name)) return false;
  return items.some((item) => !/^!|[*?]/.test(item) && itemNames(item, name));
}

function revokedBlob(input) {
  const { texts, blob } = fieldsOf(input);
  const bytes = decodeBlob(blob);
  if (!bytes) return false;
  return parseKnownHosts(texts).some((entry) => entry.marker === '@revoked'
    && Buffer.from(entry.blob, 'base64').equals(bytes));
}

function findPinnedEntry(input) {
  const { texts, lookupName, keyType, fingerprint } = fieldsOf(input);
  if (!isText(lookupName)) return refuse('no-known-hosts-entry');
  const name = lookupName.toLowerCase();
  const entries = parseKnownHosts(texts);
  const candidate = entries.find((entry) => entry.marker === null
    && plainLineNames(entry.items, name)
    && entry.keyType === keyType
    && checkPin(entry).ok
    && fingerprintOf(entry.blob) === fingerprint);
  if (candidate && revokedBlob({ texts, blob: candidate.blob })) return refuse('revoked');
  if (entries.some((entry) => entry.marker === '@cert-authority'
    && !negatedFor(entry.items, name)
    && entry.items.some((item) => itemNames(item, name) || patternMatches(item, name)))) {
    return refuse('cert-authority');
  }
  if (!candidate) return refuse('no-known-hosts-entry');
  return { keyType: candidate.keyType, blob: candidate.blob };
}

function checkPin(pin) {
  const { keyType, blob } = fieldsOf(pin);
  if (!KEY_TYPES.includes(keyType)) return refuse('key-type');
  const bytes = decodeBlob(blob);
  if (!bytes || bytes.length < 4) return refuse('blob');
  if (bytes.subarray(4, 4 + bytes.readUInt32BE(0)).toString('latin1') !== keyType) return refuse('blob');
  return { ok: true };
}

function pinFileText(pin) {
  const checked = checkPin(pin);
  return refused(checked) ? checked : `${PIN_ALIAS} ${pin.keyType} ${pin.blob}\n`;
}

function pinOptions(pinFilePath) {
  if (typeof pinFilePath !== 'string' || !PIN_PATH.test(pinFilePath)) return refuse('pin-path');
  return [
    '-o', `UserKnownHostsFile=${pinFilePath}`,
    '-o', 'GlobalKnownHostsFile=/dev/null',
    '-o', 'StrictHostKeyChecking=yes',
    '-o', `HostKeyAlias=${PIN_ALIAS}`,
    '-o', 'KnownHostsCommand=none',
    '-o', 'VerifyHostKeyDNS=no',
    '-o', 'ControlPath=none',
    '-o', 'UpdateHostKeys=no',
  ];
}

function pinnedArgv(pinFilePath, rest) {
  const options = pinOptions(pinFilePath);
  return refused(options) ? options : [...options, ...(Array.isArray(rest) ? rest : [])];
}

function startsWithPin(argv, pinFilePath) {
  const options = pinOptions(pinFilePath);
  if (refused(options) || !Array.isArray(argv)) return false;
  return options.every((item, i) => argv[i] === item);
}

function pinnedCallReason(effective, destination) {
  const settings = fieldsOf(effective);
  const { pinFilePath, host, user, sshPort } = fieldsOf(destination);
  const isOnly = (list, file) => Array.isArray(list) && list.length === 1 && list[0] === file;
  if (!isText(pinFilePath) || !isOnly(settings.userknownhostsfile, pinFilePath)) return 'pin-file';
  if (!isOnly(settings.globalknownhostsfile, '/dev/null')) return 'global-file';
  if (!['true', 'yes'].includes(settings.stricthostkeychecking)) return 'checking';
  if (settings.hostkeyalias !== PIN_ALIAS) return 'alias';
  if (isSet(settings.knownhostscommand)) return 'known-hosts-command';
  if (!['false', 'no'].includes(settings.verifyhostkeydns)) return 'dns-trust';
  if (isSet(settings.controlpath)) return 'control-path';
  if (isSet(settings.proxyjump)) return 'jump-host';
  if (isSet(settings.proxycommand)) return 'proxy-command';
  if (!isText(host) || !isText(settings.hostname) || settings.hostname.toLowerCase() !== host.toLowerCase()
    || !isText(user) || settings.user !== user
    || !Number.isInteger(sshPort) || settings.port !== sshPort) return 'destination';
  return null;
}

async function checkPinnedCall(input) {
  const { run, pinFilePath, argv, destination } = fieldsOf(input);
  if (!startsWithPin(argv, pinFilePath)) return refuse('not-pinned');
  if (![...argv].every(isPlainArgument)) return refuse('argv-control');
  let settings;
  try {
    settings = fieldsOf(await run(['-G', ...argv]));
  } catch {
    return refuse('settings-unreadable');
  }
  if (settings.code !== 0) return refuse('settings-unreadable');
  const effective = parseEffective(settings.stdout);
  if (refused(effective)) return effective;
  const reason = pinnedCallReason(effective, { ...fieldsOf(destination), pinFilePath });
  return reason ? refuse(reason) : { ok: true };
}

function sameDestination(a, b) {
  const left = fieldsOf(a);
  const right = fieldsOf(b);
  const complete = (d) => isText(d.host) && isText(d.user)
    && Number.isInteger(d.sshPort) && Number.isInteger(d.wirePort);
  return complete(left) && complete(right)
    && left.host.toLowerCase() === right.host.toLowerCase()
    && left.user === right.user
    && left.sshPort === right.sshPort
    && left.wirePort === right.wirePort;
}

function settingsArgv(sshArgs, dest) {
  return ['-G', ...(Array.isArray(sshArgs) ? sshArgs : []), dest];
}

function discoveryArgv(sshArgs, dest) {
  return ['-v', '-o', 'ControlPath=none', '-o', 'BatchMode=yes', ...(Array.isArray(sshArgs) ? sshArgs : []), dest, 'true'];
}

async function readKnownHosts(readFile, paths) {
  const texts = [];
  for (const file of paths) {
    let text;
    try {
      text = await readFile(file);
    } catch {
      return refuse('known-hosts-unreadable');
    }
    if (text === null) continue;
    if (typeof text !== 'string') return refuse('known-hosts-unreadable');
    texts.push(text);
  }
  return texts;
}

function contactOf({ texts, lookupName, keyType, fingerprint, blob }) {
  const entry = findPinnedEntry({ texts, lookupName, keyType, fingerprint });
  if (!refused(entry)) return { firstContact: false };
  if (entry.reason !== 'no-known-hosts-entry') return entry;
  if (revokedBlob({ texts, blob })) return refuse('revoked');
  const known = parseKnownHosts(texts).some((line) => line.marker === null && plainLineNames(line.items, lookupName));
  return known ? refuse('known-host-other-key') : { firstContact: true };
}

async function capture(input) {
  const { run, readFile, sshArgs, dest } = fieldsOf(input);
  if (typeof run !== 'function' || typeof readFile !== 'function') return refuse('settings-unreadable');
  if (!isStringList(sshArgs) || !isText(dest) || dest.startsWith('-')) return refuse('settings-unreadable');
  if (![...sshArgs, dest].every(isPlainArgument)) return refuse('argv-control');

  let settings;
  try {
    settings = fieldsOf(await run(settingsArgv(sshArgs, dest)));
  } catch {
    return refuse('settings-unreadable');
  }
  if (settings.code !== 0) return refuse('settings-unreadable');
  const effective = parseEffective(settings.stdout);
  if (refused(effective)) return effective;
  const unsupported = unsupportedReason(effective);
  if (unsupported) return refuse(unsupported);
  const paths = [...effective.userknownhostsfile, ...effective.globalknownhostsfile];
  if (!paths.every((file) => file.startsWith('/'))) return refuse('known-hosts-path');
  const before = await readKnownHosts(readFile, paths);
  if (refused(before)) return before;

  let discovery;
  try {
    discovery = parseDiscovery(await run(discoveryArgv(sshArgs, dest)));
  } catch {
    return refuse('discovery-failed');
  }
  if (refused(discovery)) return discovery;

  const texts = await readKnownHosts(readFile, paths);
  if (refused(texts)) return texts;
  const lookupName = lookupNameOf(effective);
  const entry = findPinnedEntry({ texts, lookupName, ...discovery });
  if (refused(entry)) return entry;
  const contact = contactOf({ texts: before, lookupName, ...discovery, blob: entry.blob });
  if (refused(contact)) return contact;
  return {
    ok: true,
    pin: { alias: PIN_ALIAS, keyType: entry.keyType, blob: entry.blob, fingerprint: discovery.fingerprint },
    effective: { host: effective.hostname, user: effective.user, sshPort: effective.port },
    lookupName,
    firstContact: contact.firstContact,
  };
}

module.exports = {
  PIN_ALIAS,
  parseEffective,
  unsupportedReason,
  lookupNameOf,
  parseDiscovery,
  fingerprintOf,
  findPinnedEntry,
  revokedBlob,
  checkPin,
  pinFileText,
  pinOptions,
  pinnedArgv,
  startsWithPin,
  pinnedCallReason,
  checkPinnedCall,
  sameDestination,
  settingsArgv,
  discoveryArgv,
  capture,
};
