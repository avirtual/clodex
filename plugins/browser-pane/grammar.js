'use strict';

const SERVICE_RE = /^[a-z][a-z0-9-]{0,31}$/;
const NAME_PATTERN = '^[a-z][a-z0-9-]{0,31}(?::[a-z0-9][a-z0-9-]{0,15})?$';
const NAME_RE = new RegExp(NAME_PATTERN);
const profileOf = (n) => String(n).split(':')[0];
const tabOf = (n) => { const i = String(n).indexOf(':'); return i < 0 ? '' : String(n).slice(i + 1); };
const LINE_RE = /^\[agent:browser\s+([^\]]*)\](.*)$/s;
const SUBCOMMANDS = ['open', 'read', 'click', 'type', 'key', 'scroll', 'back', 'forward', 'select', 'download', 'screenshot', 'inspect', 'wait', 'services', 'release', 'close', 'note'];
const KEY_NAMES = ['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', 'Space'];
const SCROLL_DIRS = ['down', 'up', 'top', 'bottom'];
const SCROLL_PAGES_MAX = 20;
const WAIT_MS_MAX = 1800000;
const NET_MS_MAX = 100000;
const NET_MATCH_MIN = 3;
const N_MAX = 1000000;
const URL_MAX = 4096;
const MAX_MIN = 500;
const MAX_MAX = 8000;
const DEFAULT_MAX = 2500;

const FLAGS = {
  open: { show: 'bool' },
  read: { text: 'bool', links: 'bool', compact: 'bool', main: 'bool', all: 'bool', notes: 'bool', filter: 'value', page: 'value', max: 'value', attach: 'bool', 'path-only': 'bool' },
  click: { text: 'value', to: 'value', confirm: 'bool' },
  type: { enter: 'bool', confirm: 'bool' },
  key: { confirm: 'bool' },
  scroll: { pages: 'value' },
  back: {},
  forward: {},
  select: { confirm: 'bool' },
  download: { to: 'value', as: 'value' },
  screenshot: { numbers: 'bool', attach: 'bool', 'path-only': 'bool' },
  inspect: { text: 'value' },
  wait: { ms: 'value', for: 'value', idle: 'bool', net: 'value' },
  services: {},
  release: {},
  close: {},
  note: { list: 'bool', forget: 'value' },
};

function parseLine(line) {
  const m = LINE_RE.exec(String(line == null ? '' : line));
  if (!m) return null;
  const inner = m[1].trim();
  if (!inner) return null;
  return { raw: inner, body: m[2].trim() };
}

function tokenizeQ(inner) {
  const out = [];
  let cur = '';
  let has = false;
  let quoted = false;
  let q = false;
  for (const ch of inner) {
    if (ch === '"') { quoted = !quoted; has = true; q = true; continue; }
    if (!quoted && /\s/.test(ch)) {
      if (has) out.push({ t: cur, q });
      cur = '';
      has = false;
      q = false;
      continue;
    }
    cur += ch;
    has = true;
  }
  if (quoted) throw new Error('unbalanced double quote in the bracket');
  if (has) out.push({ t: cur, q });
  return out;
}

function tokenize(inner) {
  return tokenizeQ(inner).map((x) => x.t);
}

function joinText(sub, toks) {
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].q || !toks[i].t.startsWith('--text=')) { out.push(toks[i].t); continue; }
    let text = toks[i].t;
    let j = i + 1;
    for (; j < toks.length && !toks[j].t.startsWith('--'); j++) text += ' ' + toks[j].t;
    out.push(text);
    for (; j < toks.length; j++) {
      if (!toks[j].t.startsWith('--')) throw new Error(`unexpected '${toks[j].t}' for ${sub} — quote the text or put it last`);
      out.push(toks[j].t);
    }
    return out;
  }
  return out;
}

function validFlagList(sub) {
  const names = Object.keys(FLAGS[sub]);
  return names.length ? names.map((n) => `--${n}`).join(' ') : 'none';
}

function splitArgs(sub, toks) {
  const flags = {};
  const positional = [];
  for (const t of toks) {
    if (!t.startsWith('--')) { positional.push(t); continue; }
    const eq = t.indexOf('=');
    const name = eq < 0 ? t.slice(2) : t.slice(2, eq);
    const kind = FLAGS[sub][name];
    if (!kind) throw new Error(`unknown flag --${name} for ${sub} — valid: ${validFlagList(sub)}`);
    if (kind === 'bool' && eq >= 0) throw new Error(`--${name} takes no value`);
    if (kind === 'value' && eq < 0) throw new Error(`--${name} needs a value, e.g. --${name}=…`);
    flags[name] = kind === 'bool' ? true : t.slice(eq + 1);
  }
  return { flags, positional };
}

function serviceArg(sub, positional, required) {
  if (positional.length > 1 && sub === 'open' && /^https?:\/\//i.test(positional[1])) {
    throw new Error(`unexpected '${positional[1]}' for open — the URL goes after the closing bracket: [agent:browser open ${positional[0]}] ${positional[1]}`);
  }
  if (positional.length > 1) throw new Error(`unexpected '${positional[1]}' for ${sub}`);
  const s = positional[0];
  if (s == null) {
    if (required) throw new Error(`${sub} needs a service — [agent:browser open <service>] <url>`);
    return null;
  }
  if (!NAME_RE.test(s)) {
    if (/^[0-9]+$/.test(s)) throw new Error(`unexpected '${s}' for ${sub}`);
    throw new Error(`bad service name '${s}' — use a-z, 0-9 and -, starting with a letter, at most 32 chars, optionally :<tab> (a-z, 0-9 and -, at most 16)`);
  }
  return s;
}

function serviceAndN(sub, positional) {
  const usage = sub === 'type' ? '[agent:browser type [service] <n> [--enter] [--confirm]] <text>'
    : sub === 'select' ? '[agent:browser select [service] <n>] <option>'
      : sub === 'inspect' ? '[agent:browser inspect [service] <n>]' : '[agent:browser click [service] <n>]';
  if (positional.length > 2) throw new Error(`unexpected '${positional[2]}' for ${sub}`);
  const nTok = positional[positional.length - 1];
  if (nTok == null || !/^[0-9]+$/.test(nTok)) throw new Error(`${sub} needs an element number from your read — ${usage}`);
  const n = Number(nTok);
  if (n < 1 || n > N_MAX) throw new Error(`element number out of range: ${nTok}`);
  const service = positional.length === 2 ? serviceArg(sub, positional.slice(0, 1), false) : null;
  return { service, n };
}

function byText(sub, positional, text) {
  if (!text.trim()) throw new Error('--text needs the visible text, e.g. --text="Lista de plată"');
  const last = positional[positional.length - 1];
  if (last != null && /^[0-9]+$/.test(last)) throw new Error(`${sub} takes an element number or --text, not both`);
  if (positional.length > 1) throw new Error(`unexpected '${positional[1]}' for ${sub} — quote the text or put it last`);
  return { sub, service: serviceArg(sub, positional, false), n: null, text };
}

function clickCommand(positional, flags) {
  if (flags.to === '') throw new Error('--to needs a folder, e.g. --to=bills');
  const cmd = flags.text == null ? { sub: 'click', ...serviceAndN('click', positional) } : byText('click', positional, flags.text);
  const out = flags.to == null ? cmd : { ...cmd, to: flags.to };
  return flags.confirm ? { ...out, confirm: true } : out;
}

function checkUrl(text) {
  if (!text) throw new Error('open needs a URL after the bracket — [agent:browser open <service>] <url>');
  if (text.length > URL_MAX) throw new Error('URL too long (max 4,096 chars)');
  let u;
  try { u = new URL(text); } catch { throw new Error(`not a URL: ${text}`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(`only http: and https: URLs can be opened, not ${u.protocol}`);
  }
  if (u.username || u.password) {
    throw new Error('a URL with user:pass@ is refused — credentials never pass through an agent; the operator signs in in the window');
  }
  return text;
}

function downloadCommand(positional, flags, body) {
  if (positional.length > 2) throw new Error(`unexpected '${positional[2]}' for download`);
  let service = null;
  let n = null;
  const last = positional[positional.length - 1];
  if (last != null && /^[0-9]+$/.test(last)) {
    n = Number(last);
    if (n < 1 || n > N_MAX) throw new Error(`element number out of range: ${last}`);
    if (positional.length === 2) service = serviceArg('download', positional.slice(0, 1), false);
  } else {
    if (positional.length === 2) throw new Error(`unexpected '${positional[1]}' for download`);
    service = serviceArg('download', positional, false);
  }
  if (flags.to === '') throw new Error('--to needs a folder, e.g. --to=bills');
  if (flags.as === '') throw new Error('--as needs a file name, e.g. --as=2026-08.pdf');
  if (body.length > URL_MAX) throw new Error('URL too long (max 4,096 chars)');
  if (n != null && body) throw new Error('download takes an element number or a URL, not both');
  return { sub: 'download', service, n, url: body || null, to: flags.to == null ? null : flags.to, as: flags.as == null ? null : flags.as };
}

function attachArg(flags) {
  if (flags.attach && flags['path-only']) throw new Error('--attach and --path-only cannot be combined');
  if (flags.attach) return { attach: true };
  return flags['path-only'] ? { attach: false } : {};
}

function intArg(name, v, min) {
  if (!/^[0-9]+$/.test(v) || Number(v) < min) throw new Error(`--${name} must be an integer ≥ ${min}`);
  return Number(v);
}

function scrollCommand(positional, flags, body) {
  if (body) throw new Error('scroll takes no text after the bracket');
  const last = positional[positional.length - 1];
  const dir = SCROLL_DIRS.includes(last) ? last : null;
  const rest = dir ? positional.slice(0, -1) : positional;
  if (dir && rest.some((t) => SCROLL_DIRS.includes(t))) throw new Error('scroll takes one direction: down, up, top or bottom');
  if (!dir && positional.length > 1) {
    const stray = positional.find((t) => SCROLL_DIRS.includes(t));
    if (stray) throw new Error(`unexpected '${positional[positional.length - 1]}' for scroll`);
    throw new Error(`scroll direction must be one of ${SCROLL_DIRS.join(' ')}`);
  }
  const service = serviceArg('scroll', rest, false);
  const d = dir || 'down';
  if (d === 'top' || d === 'bottom') {
    if (flags.pages != null) throw new Error('--pages only applies to up or down');
    return { sub: 'scroll', service, dir: d };
  }
  const pages = flags.pages == null ? 1 : intArg('pages', flags.pages, 1);
  if (pages > SCROLL_PAGES_MAX) throw new Error(`--pages must be at most ${SCROLL_PAGES_MAX}`);
  return { sub: 'scroll', service, dir: d, pages };
}

function historyCommand(sub, positional, body) {
  if (body) throw new Error(`${sub} takes no text after the bracket`);
  if (positional.some((t) => /^[0-9]+$/.test(t))) throw new Error(`${sub} takes no count`);
  return { sub, service: serviceArg(sub, positional, false) };
}

const NOTE_USAGE = 'note needs "@<anchor> <kind>: <text>" — anchor * or a path (a ?key=value query is allowed), kind path|quirk|caution';

function noteCommand(toks, body) {
  const args = [];
  for (let i = 0; i < toks.length; i++) {
    if (toks[i] === '--forget' && i + 1 < toks.length && !toks[i + 1].startsWith('--')) { args.push(`--forget=${toks[i + 1]}`); i++; continue; }
    args.push(toks[i]);
  }
  const { flags, positional } = splitArgs('note', args);
  const service = serviceArg('note', positional, false);
  if (flags.list && flags.forget != null) throw new Error('--list and --forget cannot be combined');
  if (flags.list || flags.forget != null) {
    if (body) throw new Error(`note --${flags.list ? 'list' : 'forget'} takes no text after the bracket`);
    if (flags.list) return { sub: 'note', service, list: true };
    const id = flags.forget.toLowerCase();
    if (!/^[a-z2-7]{4}$/.test(id)) throw new Error(`--forget needs a note id from note --list, e.g. --forget ab3k`);
    return { sub: 'note', service, forget: id };
  }
  if (!body) throw new Error(NOTE_USAGE);
  return { sub: 'note', service, text: body };
}

function toCommand(intent) {
  const qt = tokenizeQ(String((intent && intent.raw) || ''));
  const sub = qt.length ? qt[0].t : undefined;
  const toks = sub === 'click' || sub === 'inspect' ? joinText(sub, qt.slice(1)) : qt.slice(1).map((x) => x.t);
  if (!SUBCOMMANDS.includes(sub)) {
    throw new Error(`unknown subcommand '${sub}' — use ${SUBCOMMANDS.join(', ')}`);
  }
  if (sub === 'note') return noteCommand(toks, String((intent && intent.body) || '').trim());
  if (sub !== 'click' && sub !== 'inspect') {
    const at = qt.findIndex((x, i) => i > 0 && !x.q && /^--(for|filter|as|to|net)=./.test(x.t) && FLAGS[sub] && FLAGS[sub][x.t.slice(2, x.t.indexOf('='))] === 'value' && qt[i + 1] && !qt[i + 1].t.startsWith('--') && !/^\d+$/.test(qt[i + 1].t));
    if (at > 0) {
      const prev = qt[at].t;
      const bad = qt[at + 1].t;
      if (NAME_RE.test(bad) && !qt.slice(1, at).some(x => !x.q && NAME_RE.test(x.t) && !x.t.startsWith('--'))) throw new Error(`unexpected '${bad}' for ${sub} — put the service first: ${sub} ${bad} ${qt.slice(1).filter((x, i) => i + 1 !== at + 1).map(x => x.q ? `"${x.t}"` : x.t).join(' ')}`);
      throw new Error(`unexpected '${bad}' for ${sub} — quote multi-word text: ${prev.split('=')[0]}="${prev.split('=').slice(1).join('=')} ${bad}"`);
    }
  }
  const { flags, positional } = splitArgs(sub, toks);
  if (sub === 'open') {
    const service = serviceArg(sub, positional, true);
    return { sub, service, url: checkUrl(String((intent && intent.body) || '').trim()), ...(flags.show ? { show: true } : {}) };
  }
  if (sub === 'read') {
    const service = serviceArg(sub, positional, false);
    if (flags.text && flags.links) throw new Error('--text and --links cannot be combined');
    if (flags.compact && (flags.text || flags.links)) throw new Error('--compact is a mode of the default read; drop --text/--links');
    if (flags.filter === '') throw new Error('--filter needs a value, e.g. --filter="pdf"');
    const max = flags.max == null ? DEFAULT_MAX
      : Math.min(MAX_MAX, Math.max(MAX_MIN, intArg('max', flags.max, 1)));
    return {
      sub,
      service,
      mode: flags.text ? 'text' : flags.links ? 'links' : 'default',
      main: !!flags.main,
      all: !!flags.all,
      compact: !!flags.compact,
      filter: flags.filter == null ? null : flags.filter,
      page: flags.page == null ? 1 : intArg('page', flags.page, 1),
      max,
      ...(flags.notes ? { notes: true } : {}),
      ...attachArg(flags),
    };
  }
  const body = String((intent && intent.body) || '').trim();
  if (sub === 'click') return clickCommand(positional, flags);
  if (sub === 'inspect') return flags.text == null ? { sub, ...serviceAndN(sub, positional) } : byText(sub, positional, flags.text);
  if (sub === 'type') {
    const sn = serviceAndN(sub, positional);
    if (!body && !flags.enter) throw new Error('type needs text after the bracket — [agent:browser type [service] <n> [--enter] [--confirm]] <text>');
    return { sub, ...sn, text: body, enter: !!flags.enter, ...(flags.confirm ? { confirm: true } : {}) };
  }
  if (sub === 'select') {
    const sn = serviceAndN(sub, positional);
    if (!body) throw new Error('select needs the option after the bracket — [agent:browser select [service] <n>] <option>');
    return { sub, ...sn, option: body, ...(flags.confirm ? { confirm: true } : {}) };
  }
  if (sub === 'key') {
    const inside = positional.find((t) => KEY_NAMES.includes(t));
    if (inside) throw new Error(`the key goes after the bracket: [agent:browser key [service]] ${inside}`);
    const service = serviceArg(sub, positional, false);
    if (!KEY_NAMES.includes(body)) throw new Error(`key needs one of ${KEY_NAMES.join(' ')} after the bracket`);
    return { sub, service, key: body, ...(flags.confirm ? { confirm: true } : {}) };
  }
  if (sub === 'scroll') return scrollCommand(positional, flags, body);
  if (sub === 'back' || sub === 'forward') return historyCommand(sub, positional, body);
  if (sub === 'download') return downloadCommand(positional, flags, body);
  if (sub === 'screenshot') return { sub, service: serviceArg(sub, positional, false), ...(flags.numbers ? { numbers: true } : {}), ...attachArg(flags) };
  if (sub === 'wait') {
    const service = serviceArg(sub, positional, false);
    if (flags.for === '') throw new Error('--for needs a value, e.g. --for="Showing 1"');
    if (flags.net != null) {
      if (flags.net.trim().length < NET_MATCH_MIN) throw new Error(`--net needs at least ${NET_MATCH_MIN} characters of the request path, e.g. --net=channel`);
      if (flags.for != null || flags.idle) throw new Error('--net watches the network and cannot be combined with --for or --idle');
      return { sub, service, ms: flags.ms == null ? null : Math.min(NET_MS_MAX, intArg('ms', flags.ms, 1)), net: flags.net };
    }
    return {
      sub,
      service,
      ms: flags.ms == null ? null : Math.min(WAIT_MS_MAX, intArg('ms', flags.ms, 1)),
      forText: flags.for == null ? null : flags.for,
      ...(flags.ms != null && flags.for == null && !flags.idle ? { sleep: true } : {}),
    };
  }
  if (sub === 'services') {
    if (positional.length) throw new Error(`unexpected '${positional[0]}' for services`);
    return { sub };
  }
  return { sub, service: serviceArg(sub, positional, false) };
}

module.exports = { parseLine, toCommand, tokenize, SERVICE_RE, NAME_PATTERN, NAME_RE, profileOf, tabOf, SUBCOMMANDS, KEY_NAMES, SCROLL_DIRS, DEFAULT_MAX, WAIT_MS_MAX };
