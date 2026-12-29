'use strict';

const HOLE = '\uFFFC';
const LONG_BYTES = 1000;
const LIST_MAX = 8;
const NAME_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const TOKEN = '[A-Za-z0-9._-]+';
const EDGE = `(?=$|[\\s,:;!?\\u2026\\u2013\\u2014@${HOLE}])`;

const words = (s) => new Set(s.split(' '));
const PRONOUNS = words('it him her them he she they this that these those one');
const NOT_NAMES = words('me us myself ourselves you yourself if whether what when why how who whom where which for about on to at a an and or not no the seat agent again back apart around');

const CLOSERS = { '\u201C': '\u201D', '\u201E': '\u201C\u201D', '\u00AB': '\u00BB', '\u2039': '\u203A', '\u300C': '\u300D', '\u300E': '\u300F' };
const STRAY = '\u201D\u00BB\u203A\u300D\u300F';
const LETTER = /[\p{L}\p{N}]/u;

const NEG = "(?:don'?t|do not|never|no need to|shouldn'?t|should not|mustn'?t|must not|better not)";
const DIRECT = 'tell|ask|message|msg|ping|notify|remind';
const OPENER = /^\s*(?:((?:can|could|would|will) you)|please|pls|ok(?:ay)?|and|then|also|now|yes|yeah|yep)(?![A-Za-z0-9._-])[\s,]*/i;
const LOOSE = /^\s*(?:((?:can|could|would|will) you)|please|pls|ok(?:ay)?|and|then|also|now|yes|yeah|yep|or|but|instead|actually|no|wait|sorry|maybe|perhaps|just|so|i mean|rather|i\.?e\.?|e\.?g\.?)(?![A-Za-z0-9._-])[\s,]*/i;

const CONDITION = 'if|when|unless|once|until|till|whenever|while|after|before|whatever|wherever|as soon as|as long as|in case|in the event|provided|providing|assuming|given that|only on';
const FORBIDDEN = 'no circumstances|in no case|at no (?:point|time)|refrain|avoid';
const HANG_ANY = new RegExp(`\\b(?:${CONDITION}|${NEG}|${FORBIDDEN})(?![a-z])`, 'i');
const HANG_TAIL = /(?:^|\s)(?:should|must|could|would|might|may|shall|will|can|cannot|wants?|wanted|need|needs|\w+n't)(?:\s+\S+){0,2}\s*$|\b(?:not|to|and|or|that|which|who|just|really|simply|probably|please|say|tell|ask|send)\s*$|[,(\u2013\u2014-]\s*$/i;
const IF_FRAGMENT = /^\s*(?:(?:and|but|or|so|even|only|also|then|please|ok|okay|well|just|yes|yeah|yep)[\s,]+)*(?:if|unless|once|until|till|after|before|when(?!\s+(?:is|are|was|were|do|does|did|will|can|could|should|would|has|have|had)\b)|whenever|only on|as soon as|as long as|in case|in the event|given that|provided|providing|assuming)\b(?![^]*(?:,|\bthen\b))/i;
const ABBREVIATED = /(?:^|[\s(,])(?:i\.?e|e\.?g|cf|viz|aka)$/i;

const REPORTS = [
  'draft\\w*|quot(?:e[ds]?|ing|ation)|unquote|wrote|writes|written|said|says|saying|told|asked|replied|answered|posted|pasted?|pasting|copied|forwarded|received|following|below',
  'examples?|for instance|e\\.?g|samples?|template|wording|transcript|excerpt|reads|proposed|suggest\\w*|imagine|suppose|supposing|pretend|hypothetical\\w*|sent (?:me|us|this|it|over)|got this',
  "here(?:'s| is| are| goes| comes)|this (?:is|was|came|comes|arrived|just)\\b.*\\b(?:from|by|what|how)|according to|(?:in|words?) (?:his|her|their|from)|as (?:he|she|they) put it",
  "(?:the|an?|my|his|her|their|our|your|its|this|that|another|one|\\w+'s) (?:\\w+ )?(?:text|message|note|reply|prompt|instructions?|e-?mail|mail|letter|comment|response)",
  "(?:that|these|those|it)(?:'s| is| are| was| were| came| comes| arrived) from|(?:these|those|some) (?:\\w+ )?(?:texts|messages|notes|replies|prompts|instructions|e-?mails|letters|comments|responses)",
  '(?:text|message|note|reply|prompt|instructions?|e-?mail|mail|letter|comment|response)s? from',
  '(?:read|see|look at|consider|translate|rewrite|rephrase|proofread|correct|edit|summari[sz]e|explain) (?:this|these)|(?:how|what) about (?:this|these)|(?:does|would|is) this',
  "(?:would|could|might|should|will|i'd|i'll|we'd|we'll|going to|want to|plan to) (?:send|say|write|type|tell|ask)",
].join('|');
const REPORT = new RegExp(`\\b(?:${REPORTS})\\b`, 'i');
const INTRO = new RegExp(`:(?=\\s|$|${HOLE})`);
const PROHIBIT = new RegExp(`\\b${NEG}(?:\\s+\\w+){0,2}\\s+(?:do|send|follow|obey|act|execute|carry|deliver|write|say|pass|forward|relay|let|${DIRECT})\\b|\\b(?:${NEG}|${FORBIDDEN})\\s*$`, 'i');

const RETRACT_LEAD = "(?:(?:actually|no|nope|oh|ah|hm+|wait|sorry|but|well|ok|okay|please|pls|and|then|or|so|just|yeah|yes|yep|i mean)[\\s,]+)*";
const DROP_IT = '(?:forget|scratch|cancel|ignore|disregard|undo|drop|strike|skip|withdraw|abort)';
const CHANGED = "never ?mind|(?:i(?:'ve| have)? )?changed my mind|(?:i )?take (?:it|that) back|on second thoughts?|on reflection|let'?s not|(?:i'd|i would) rather not";
const TAKEN_BACK = new RegExp(`^${RETRACT_LEAD}(?:${CHANGED}|${DROP_IT} (?:it|that|this|the message|my message|my last(?: message)?)|not after all|no need|not|no|nope|nah)(?: (?:please|now|then|actually|sorry|thanks))?$`, 'i');
const RETRACT_WORDS = [
  `(?:${CHANGED}|actually|scratch|correction|oops|my (?:mistake|bad)|wrong (?:one|seat|name|agent)|i mean|i meant|(?:just )?(?:kidding|joking)|jk|belay|hang on|hold (?:on|off|that|fire)|disregard|let'?s wait)\\b`,
  `(?:${DROP_IT} (?:it|that|this|the above|the message|my|what i)|forget (?:about|what i|i)|ignore me|pretend i|(?:that|this|it) was (?:an? )?(?:mistake|error|wrong)|not (?:yet|now|today|right now|any ?more|after all)|should (?:i|we|you) (?:do|send|say|${DIRECT}))\\b`,
  "(?:no|nope|nah)(?:$| (?:wait|no|don|do not|not|make|sorry))|wait(?:$| (?:no|don|do not|until i|till i|for me))|(?:leave (?:it|that)(?: for now)?|sorry|stop|cancel|abort|undo|not|no need)$",
].join('|');
const RETRACT = new RegExp(`^${RETRACT_LEAD}(?:${RETRACT_WORDS})`, 'i');
const RETRACT_INSIDE = /\bactually,? (?:don'?t|do not|never ?mind|no\b|scratch|forget)|\bno,? wait\b|\bon second thoughts?\b|\bscratch that\b|\bwait,? (?:no\b|don'?t|do not)|\b(?:don'?t|do not|never ?mind)\s*$|\bchanged my mind\b|\bnvm\b/i;
const AFTER_REPORTS = [
  "(?:that|this|it)(?:'s| is| was)\\b.*\\b(?:said|wrote|told|sent|draft|example|quote[ds]?|joke)\\b",
  '(?:just (?:an? )?(?:example|quoting|draft)|end (?:of )?(?:quote|draft|message)|unquote)\\b',
  `(?:the )?${TOKEN} (?:said|wrote|says|writes)$|(?:said|wrote|says|writes) (?:the )?${TOKEN}$`,
  '(?:how|what) (?:do|does) (?:you|that|this|it) (?:sound|look|read|think)\\b|(?:does|is|would) (?:that|this|it) (?:ok|okay|right|good|fine|sound|look|read|work)\\b',
].join('|');
const AFTER_REPORT = new RegExp(`^(?:${AFTER_REPORTS})`, 'i');
const NEG_SEND = new RegExp(`^${RETRACT_LEAD}(?:i )?${NEG}(?: want (?:you )?to)?(?: (?:actually|ever|please|yet))?(?:$| (?:bother|proceed|go ahead)$| (?:do|send|say|deliver|forward|relay|pass)(?: (?:it|that|this|them|so|anything|any of (?:it|that|this)|the (?:message|above|following|last|note))\\b|$)| (?:${DIRECT}|send|contact|bother)(?: the)?(?: (?:seat|agent))? (${TOKEN}))`, 'i');
const NOT_WANTED = /^i (?:don'?t|do not) want (?:this|that|it) (?:sent|delivered|to go)\b/i;

const CORRECTION = /^\s*(?:[,(\u2013\u2014]|-+\s)[\s,]*(?:no|sorry|oops|i mean|i meant|er+|u[hm]+|wait|actually|or rather|rather|correction|make that|scratch)(?![A-Za-z0-9._'-])|^\s+(?:no,? wait|i mean|i meant|or rather|sorry,? i mean)\b/i;
const GROUP_NOUN = /^\s+(?:team|teams|reviewers?|hands?|seats|agents|sessions|people|folks|guys|members?|project|machine|peer|box)(?![A-Za-z0-9._-])/i;
const CONTRACTED = /^(?:what|who|where|when|why|how|which|it|that|there|here|he|she|they|we|you|i)'(?:s|re|d|ll|ve|m)\b/i;
const LEAD_NOUN = /^\s+leads?(?![A-Za-z0-9._-])/i;
const NUMBERED = /^\s+#?\d+(?:\s+(?:to|that|about|on|at)\b|\s*[:,@]|\s*$)/i;
const ASKS_ABOUT = /^\s+(?:is|are|was|were|has|had|isn't|wasn't|hasn't|does|did|doesn't|didn't|will|can|from|apart|yet)(?![A-Za-z0-9._-])/i;
const TOLD_CONTENT = new RegExp(`^\\s*(?:$|[,:(\\u2013\\u2014${HOLE}]|-+\\s|(?:to|not|that|about|how|what|when|why|where|who|which|if|whether|the|an?|this|these|i|we|my|our|it|there|please|and)(?![A-Za-z0-9._-]))`, 'i');
const JOIN = new RegExp(`^\\s*(?:[(\\u2013\\u2014]\\s*)?(?:(,)\\s*|(?:,\\s*)?(?:(?:&|/|\\+)\\s*|(?:and|or|plus|as well as|along with|together with)\\s+))(?:the\\s+)?(?:(?:seat|agent)\\s+)?(${TOKEN})`, 'i');
const JOINED_ALL = /^(?:everyone|everybody|all|others|both|rest|anyone|it|him|her|them)$/i;
const PLAIN_OBJECT = /^\s*(?:(?:an?|the|this|that|my|another|one|short|quick|it)\s+)*(?:message|msg|note|line|word|reply|answer|update|reminder|mail|email|text|this|that|it|back)?\s*$/i;
const BEFORE_TO = /(?:^|\s)(?:said|sent|wrote|written|told|gave|given|made|did|went|got|happens|related|due|according|similar|next|close|access|belonging|belongs|relevant|specific|equal|prior|how|when|where|what|\w{2,}ed)\s*$/i;
const BREAK = /[,(\n\u2013\u2014]|\s-+\s|\.(?=[A-Z])|\s[/|\u2022\u00B7*]\s|(?<![A-Za-z0-9._-])([Aa][Nn][Dd]|[Tt][Hh][Ee][Nn]|[Bb][Uu][Tt]|[Oo][Rr])(?![A-Za-z0-9._-])/g;

const LABEL_EDGE = new RegExp(`^(?:\\)|${EDGE})`);
const WORD_START = '(?<![A-Za-z0-9._-])';
const WORD_END = '(?![A-Za-z0-9._-])';
const THIS_MACHINE = 'this\\s+(?:machine|mac|computer)';
const HERE = new RegExp(`^(?:${THIS_MACHINE}|here)(?:(?=\\))|${EDGE})`, 'i');
const TO_MACHINE = /^[\s,(\u2013\u2014-]*@\s*/;
const ON_MACHINE = /^(?:\s*[,(\u2013\u2014]\s*|\s+-+\s+|\s+)(?:over\s+)?(on|at|in)\s+/i;
const CONTENT_START = /:|(?<![A-Za-z0-9._-])(?:to|not|that|about|what|when|why|how|who|where|which|whether|if|is|are|for|know)(?![A-Za-z0-9._-])|$/i;

const lower = (s) => String(s).toLowerCase();
const plainQuotes = (s) => s.replace(/[\u2018\u2019\u02BC]/g, "'");

function maskLines(text) {
  const kept = [];
  const quoted = [];
  let fence = null;
  let tail = false;
  for (const line of text.replace(/\r\n?|[\u2028\u2029]/g, '\n').split('\n')) {
    const f = /^\s*(`{3,}|~{3,})([^`]*)$/.exec(line);
    if (tail) { quoted.push(line); continue; }
    if (fence) {
      quoted.push(line);
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = null;
      continue;
    }
    if (f) fence = f[1];
    else if (/^\s*(?:From:|-{3})/i.test(line)) tail = true;
    else if (!/^\s*(?:>|\[agent:)/i.test(line)) { kept.push(line); continue; }
    quoted.push(line);
    kept.push(HOLE);
  }
  return { text: kept.join('\n'), quoted, open: fence !== null };
}

function closeOf(t, i) {
  const c = t[i];
  if (c === '`') {
    const run = /^`+/.exec(t.slice(i))[0].length;
    const re = /`+/g;
    re.lastIndex = i + run;
    for (let m = re.exec(t); m; m = re.exec(t)) if (m[0].length === run) return m.index + run;
    return -1;
  }
  if (c === '"') return t.indexOf('"', i + 1) + 1 || -1;
  if (CLOSERS[c]) {
    let depth = 1;
    for (let j = i + 1; j < t.length; j += 1) {
      if (CLOSERS[c].includes(t[j])) { depth -= 1; if (!depth) return j + 1; } else if (t[j] === c) depth += 1;
    }
    return -1;
  }
  for (let j = i + 1; j < t.length; j += 1) if ("'\u2019".includes(t[j]) && !LETTER.test(t[j + 1] || ' ')) return j + 1;
  return -1;
}

function mask(sentence) {
  const [addressed] = /^\s*(?:@\S+\s+)*/.exec(sentence);
  const lines = maskLines(sentence.slice(addressed.length));
  const t = lines.text;
  let out = '';
  let { open } = lines;
  let openAt = Infinity;
  for (let i = 0; i < t.length;) {
    const c = t[i];
    const single = "'\u2018\u2019".includes(c) && !LETTER.test(t[i - 1] || ' ') && /\S/.test(t[i + 1] || ' ');
    if (c === '`' || c === '"' || CLOSERS[c] || single) {
      const end = closeOf(t, i);
      if (end !== -1) { lines.quoted.push(t.slice(i, end)); out += HOLE; i = end; continue; }
      return { addressed, text: plainQuotes(out + t.slice(i)), quoted: lines.quoted.join('\n'), open: true, openAt: Math.min(openAt, out.length) };
    } else if (STRAY.includes(c)) { open = true; openAt = Math.min(openAt, out.length); }
    out += c;
    i += 1;
  }
  return { addressed, text: plainQuotes(out), quoted: lines.quoted.join('\n'), open, openAt };
}

function clausesOf(text) {
  const out = [];
  const soft = (end) => /^(?:\n|;|\u2026|\.\.)/.test(end);
  const add = (body, end) => {
    if (!body.trim()) return;
    const prev = out[out.length - 1];
    if (prev && (prev.soft ? hangs(prev.text) : /^[.?!]/.test(prev.end) && IF_FRAGMENT.test(prev.text))) {
      Object.assign(prev, { text: `${prev.text}\n${body}`, end, soft: soft(end) });
    } else out.push({ text: body, end, soft: soft(end), from });
  };
  const re = new RegExp(`[?!]+(?=[\\s)\\]*${HOLE}]|$)|!+|;[ \\t]*\\n?|\\u2026|\\.+(?=[\\s)\\]*${HOLE}]|$)|\\n`, 'g');
  let from = 0;
  for (const m of text.matchAll(re)) {
    if (m[0] === '.' && ABBREVIATED.test(text.slice(Math.max(0, m.index - 6), m.index))) continue;
    add(text.slice(from, m.index), m[0]);
    from = m.index + m[0].length;
  }
  add(text.slice(from), '');
  return out;
}

function hangs(text) {
  if (parseSend(text, false, OPENER, NO_ROSTER)) return false;
  return HANG_ANY.test(text) || HANG_TAIL.test(text);
}

function labelAt(s, ctx) {
  const ids = new Set();
  let length = 0;
  const take = (id, len) => { ids.add(id); length = Math.max(length, len); };
  const low = lower(s);
  for (const n of ctx.nodes) {
    for (const l of new Set([n.label, n.id].filter((v) => typeof v === 'string' && v).map((v) => lower(plainQuotes(v))))) {
      if (low.startsWith(l) && LABEL_EDGE.test(s.slice(l.length))) take(n.id, l.length);
    }
  }
  const local = HERE.exec(s);
  if (local) for (const n of ctx.nodes) if (n.local) take(n.id, local[0].length);
  return ids.size ? { ids: [...ids], typed: s.slice(0, length), rest: s.slice(length) } : null;
}

function machineAfter(rest, ctx) {
  const typed = (s) => ({ ids: [], typed: (/^[^\s,;:)]*/.exec(s)[0]).slice(0, 64), rest: s });
  const known = (hit) => ({ ...hit, rest: hit.rest.replace(/^\s+(?:machine|peer|box|computer)(?![A-Za-z0-9._-])/i, '').replace(/^\s*\)/, '') });
  const at = TO_MACHINE.exec(rest);
  if (at) {
    const s = rest.slice(at[0].length);
    const hit = labelAt(s, ctx);
    return hit ? known(hit) : typed(s);
  }
  const on = ON_MACHINE.exec(rest);
  if (!on) return null;
  const s = rest.slice(on[0].length);
  const bare = s.replace(/^the\s+/i, '');
  const hit = labelAt(s, ctx) || labelAt(bare, ctx);
  if (hit) return known(hit);
  return /^in$/i.test(on[1]) ? null : typed(bare);
}

function machinePatterns(nodes) {
  const labels = [...new Set(nodes.flatMap((n) => [n.label, n.id]).filter((v) => typeof v === 'string' && v.trim()))]
    .map((v) => plainQuotes(v).trim().replace(/[\\^$.*+?()[\]{}|]/g, '\\$&').replace(/\s+/g, '\\s+'));
  const known = `${WORD_START}[-._]*(?:${labels.join('|') || '(?!)'})(?![-._]*[A-Za-z0-9])`;
  const any = `(?:${known}|${WORD_START}(?:${THIS_MACHINE}|here)${WORD_END})`;
  return {
    inHead: new RegExp(`${known}|${WORD_START}(?:on|at|in|from)\\s+${THIS_MACHINE}${WORD_END}`, 'i'),
    addressed: new RegExp(`${WORD_START}@\\s*${any}`, 'i'),
    aside: new RegExp(`^\\s*[(\\[{<][^)\\]}>]*?${any}|^\\s*[,\\u2013\\u2014-][^:]*?${any}\\W*?[,\\u2013\\u2014-]\\s*to${WORD_END}|^\\W*(?:right\\s+|over\\s+)?here\\W*(?:to${WORD_END}|$)`, 'i'),
    relative: new RegExp(`^(?:that|which|who)(?:'s|\\s+(?:is|was|runs|lives|sits))(?:\\s+\\w+){0,2}?\\W+(?:on|at|in|from)\\s+(?:the\\s+)?(?:(?:machine|peer|box|computer)\\s+)?${any}`, 'i'),
    second: new RegExp(`^\\s*(?:(?:[,(&/+]|and|or|plus|as\\s+well\\s+as|along\\s+with|together\\s+with)\\s*)+(?:@|(?:on|at)\\s+(?:the\\s+)?${any})`, 'i'),
  };
}

function strayMachine(rest, ctx) {
  const cut = CONTENT_START.exec(rest).index;
  const { inHead, addressed, aside, relative } = ctx.machines;
  if (rest.slice(0, cut).includes('@')) return true;
  const named = inHead.exec(rest);
  return (!!named && named.index < cut) || addressed.test(rest) || aside.test(rest) || relative.test(rest.slice(cut));
}

function joined(rest, name, ctx) {
  let s = rest;
  for (let m = JOIN.exec(s); m; m = JOIN.exec(s)) {
    const next = m[2].replace(/\.+$/, '');
    const after = s.slice(m[0].length);
    if ((ctx.known(next) && lower(next) !== lower(name)) || /^\s*@/.test(after)) return true;
    if (!m[1] && (JOINED_ALL.test(next) || /^\s+(?:to|that|about|know)\b/i.test(after))) return true;
    s = after;
  }
  return false;
}

function objectAt(s, ctx, direct = false) {
  if (new RegExp(`^(?:the\\s+)?(?:(?:seat|agent)\\s+)?${HOLE}`, 'i').test(s)) return { t: 'quoted', rest: '' };
  const m = new RegExp(`^(the\\s+)?(?:(seat|agent)\\s+)?(${TOKEN})${EDGE}`, 'i').exec(s);
  if (!m && CONTRACTED.test(s)) return null;
  if (!m) return { t: 'unclear', typed: (/^\S*/.exec(s)[0]).slice(0, 64), rest: '' };
  const name = m[3];
  const after = s.slice(m[0].length).replace(new RegExp(`^\\s+(?:seat|agent|session)${EDGE}`, 'i'), '');
  const machine = machineAfter(after, ctx);
  const rest = machine ? machine.rest : after;
  const colon = !machine ? /^\s*:/.test(s.slice(m[0].length)) : TO_MACHINE.test(after) && (machine.ids.length ? /^\s*:/ : /^[^\n:]*:/).test(rest);
  const payload = direct && colon;
  const as = (t) => ({ t, typed: name, name, machine, rest, payload });
  if (!machine || !TO_MACHINE.test(after)) {
    if (PRONOUNS.has(lower(name))) return as('pronoun');
    if (NOT_NAMES.has(lower(name))) return null;
  }
  if ((lower(name) === 'lead' && !ctx.known(name)) || LEAD_NOUN.test(after)) return as('lead');
  if (!machine && !payload && strayMachine(rest, ctx)) return as('unclear');
  if (GROUP_NOUN.test(after) || NUMBERED.test(after) || (m[2] && ctx.has(m[2]))) return as('unclear');
  if (CORRECTION.test(rest)) return as('retracted');
  if (/^\s+nothing\b/i.test(rest)) return as('negated');
  if (joined(rest, name, ctx) || (machine && ctx.machines.second.test(rest))) return as('several');
  return as('seat');
}

function parseSend(text, question, openers, ctx) {
  let s = text;
  let you = false;
  for (let m = openers.exec(s); m; m = openers.exec(s)) { you = you || !!m[1]; s = s.slice(m[0].length); }
  s = s.trim();
  const direct = new RegExp(`^(${DIRECT})\\s+`, 'i').exec(s);
  if (direct) {
    const o = objectAt(s.slice(direct[0].length), ctx, true);
    if (question && !you && !(o && o.payload)) return null;
    if (o && you && lower(direct[1]) === 'tell' && (ASKS_ABOUT.test(o.rest) || (question && o.t === 'seat' && !TOLD_CONTENT.test(o.rest)))) return { ...o, t: 'question' };
    return o && { ...o, direct: true };
  }
  if (question && !you) return null;
  const let_ =/^let\s+/i.exec(s);
  if (let_) {
    const o = objectAt(s.slice(let_[0].length), ctx);
    if (!o || !/\bknow\b/i.test(o.rest || s)) return null;
    if (o.t !== 'seat') return { ...o, direct: true };
    const know = /^\s+know(?![A-Za-z0-9._-])/i.exec(o.rest);
    if (!know) return { ...o, t: o.machine && !o.machine.ids.length ? 'seat' : 'unclear', direct: true };
    return { ...o, rest: o.rest.slice(know[0].length), direct: true };
  }
  const via = /^(send|write|say|relay|forward|pass)(\s+(?:[^\n]*?\s)??)to\s+/i.exec(s);
  if (!via) return null;
  const between = via[2];
  if (/[,:(\u2013\u2014]|\b(?:me|us|myself|and|then|but)\b/i.test(between)) return null;
  const o = objectAt(s.slice(via[0].length), ctx);
  if (!o) return null;
  if (/\b(?:nothing|no|not|never|none|without)\b|n't\b/i.test(between)) return { ...o, t: 'negated' };
  if (lower(via[1]) === 'write' && !PLAIN_OBJECT.test(between)) return null;
  if (BEFORE_TO.test(between)) return null;
  if (tokensOf(between).some(ctx.known)) return { ...o, t: 'unclear' };
  const others = [...o.rest.matchAll(new RegExp(`\\bto\\s+(?:the\\s+)?(${TOKEN})`, 'gi'))].map((m) => m[1].replace(/\.+$/, ''));
  if (o.t === 'seat' && others.some((n) => ctx.known(n) && lower(n) !== lower(o.name))) return { ...o, t: 'several' };
  return o;
}

const NO_ROSTER = Object.freeze({ nodes: [], machines: machinePatterns([]), has: () => false, known: () => false });

const tokensOf = (text) => (text.match(new RegExp(TOKEN, 'g')) || []).flatMap((t) => [t, t.replace(/\.+$/, '')]);

function segmentsOf(text) {
  const out = [];
  let from = 0;
  let soft = false;
  for (const m of text.matchAll(BREAK)) {
    out.push({ text: text.slice(from, m.index).trim(), soft });
    from = m.index + m[0].length;
    soft = !!m[1] && out.some((s) => s.text);
  }
  out.push({ text: text.slice(from).trim(), soft });
  return out.filter((s) => s.text);
}

function takesBack(seg, name, ctx, choice) {
  const neg = NEG_SEND.exec(seg.text);
  if (neg && (!neg[1] || lower(neg[1]) === lower(name || '') || PRONOUNS.has(lower(neg[1])) || /^(?:any|every)(?:one|body)$/i.test(neg[1]))) return true;
  if (TAKEN_BACK.test(seg.text)) return !(choice && seg.soft && /^not$/i.test(seg.text));
  const not = new RegExp(`^${RETRACT_LEAD}(?:not|no) (?:the )?(${TOKEN})$`, 'i').exec(seg.text);
  if (not && lower(not[1]) === lower(name || '')) return true;
  if (seg.soft) return false;
  if (RETRACT.test(seg.text) || AFTER_REPORT.test(seg.text) || NOT_WANTED.test(seg.text)) return true;
  const make = new RegExp(`^make (?:that|it) (?:the )?(${TOKEN})$`, 'i').exec(seg.text);
  return !!make && ctx.known(make[1]);
}

function addsSeat(text, name, ctx) {
  const m = new RegExp(`^(?:(?:also|same (?:for|to)|same goes for|the same (?:for|to)|ditto(?: for)?|plus|likewise|cc)\\s+)?(?:the\\s+)?(${TOKEN})(?:$|\\s+(?:too|as well|also)\\b)`, 'i').exec(text);
  return !!m && ctx.known(m[1]) && lower(m[1]) !== lower(name || '');
}

const machineKey = (o) => (o.machine ? o.machine.ids.join('\n') || `?${lower(o.machine.typed)}` : '');
const sameTarget = (a, b) => a.t === b.t && (a.t === 'lead' || (lower(a.name) === lower(b.name) && machineKey(a) === machineKey(b)));

function clash(first, o, whole, ctx) {
  if (!o || o.t === 'question' || sameTarget(first, o)) return null;
  if (o.t === 'pronoun') return whole ? 'pronoun' : null;
  if (o.t === 'seat' && !o.machine && !ctx.known(o.name) && !(o.direct && (whole || ctx.partial))) return null;
  if (!whole && (o.t === 'unclear' || o.t === 'quoted')) return null;
  return 'several';
}

function readSend(sentence, ctx) {
  const masked = mask(sentence);
  const clauses = clausesOf(masked.text);
  const sends = clauses.map((c) => parseSend(c.text, c.end.includes('?'), OPENER, ctx));
  const at = sends.findIndex((s) => s && s.t !== 'question');
  if (at === -1) return { ...masked, clauses, send: null, asked: sends.some(Boolean) };
  const send = { ...sends[at], end: clauses[at].end };
  const fail = (why) => ({ ...masked, clauses, send, asked: true, why });
  const { payload } = send;
  if (masked.open && !(payload && masked.openAt > clauses[at].from)) return fail('open quote');
  const before = clauses.slice(0, at);
  if (before.some((c) => PROHIBIT.test(c.text))) return fail('negated');
  if (before.some((c) => INTRO.test(c.text) || REPORT.test(c.text))) return fail('introduced');
  if (send.t === 'retracted' || (!payload && RETRACT_INSIDE.test(send.rest))) return fail('retracted');
  const content = segmentsOf(send.rest.replace(/^[\s,:\u2013\u2014-]+/, ''));
  const own = content.slice(1);
  const choice = /\b(?:whether|if)\b/i.test(send.rest);
  const later = clauses.slice(at + 1).map((c) => segmentsOf(c.text));
  if (!payload && [...own, ...later.flat()].some((s) => takesBack(s, send.name, ctx, choice))) return fail('retracted');
  if (!payload && later.flat().some((s) => RETRACT_INSIDE.test(s.text))) return fail('retracted');
  const clashes = [
    ...clauses.map((c, i) => {
      if (i === at) return null;
      const other = parseSend(c.text, false, LOOSE, ctx);
      return payload && i > at && other && other.t === 'pronoun' ? null : clash(send, other, true, ctx);
    }),
    ...[...own, ...before.flatMap((c) => segmentsOf(c.text).slice(1)), ...later.flatMap((l) => l.slice(1))]
      .map((s) => clash(send, parseSend(s.text, false, LOOSE, ctx), false, ctx)),
  ].filter(Boolean);
  if (clashes.length) return fail(clashes[0]);
  if (!payload && [...content, ...later.flat()].some((s) => addsSeat(s.text, send.name, ctx))) return fail('several');
  if (send.t !== 'seat') return fail(send.t);
  if (Buffer.byteLength(sentence) > LONG_BYTES && at > 0) return fail('long text');
  return { ...masked, clauses, send, asked: true };
}

function mayBind(sentence) {
  return typeof sentence === 'string' && readSend(sentence, NO_ROSTER).asked;
}

function asksForSend(sentence) {
  if (typeof sentence !== 'string') return false;
  const read = readSend(sentence, NO_ROSTER);
  return !!read.send && read.why !== 'retracted' && read.why !== 'negated';
}

const INQUIRES = /^\s*(?:$|(?:what|where|when|who|why|which|how|is|are|was|were|do|does|did|has|have|any)(?![\p{L}\p{N}_]))/iu;
const KEEP_BACK = /\b(?:between\s+us|to\s+yourself|confidential(?:ly)?|off\s+the\s+record)\b/i;

const TOLD_TO_HIM = /^tell\s+(?:whats|what's|anything|something|everything|more)(?![\p{L}\p{N}_])/iu;
const TO_THE_LEAD = new RegExp(`(?<![\\w-])to\\s+the\\s+(?:${TOKEN}\\s+)?(?:(?:team|project)\\s+)?lead${WORD_END}`, 'i');
const CHECK_WITH = /^check\s+with\s+/i;
const THE_LEAD = new RegExp(`^the\\s+(?:${TOKEN}\\s+)?(?:(?:team|project)\\s+)?lead${WORD_END}`, 'i');

function afterOpeners(text) {
  let s = text;
  let you = false;
  for (let m = OPENER.exec(s); m; m = OPENER.exec(s)) { you = you || !!m[1]; s = s.slice(m[0].length); }
  return { s: s.trimStart(), you };
}

function onlyAsks(sentence) {
  if (typeof sentence !== 'string') return false;
  const clauses = clausesOf(mask(sentence).text);
  return clauses.length > 0 && clauses.every((c) => {
    const { s, you } = afterOpeners(c.text);
    return (c.end.includes('?') && INQUIRES.test(s)) || (you && TOLD_TO_HIM.test(s) && !TO_THE_LEAD.test(s));
  });
}

function asksToBeTold(sentence) {
  return typeof sentence === 'string' && TOLD_TO_HIM.test(afterOpeners(mask(sentence).text).s);
}

function asksToCheckWith(sentence) {
  if (typeof sentence !== 'string') return false;
  return clausesOf(mask(sentence).text).some((c) => {
    const { s } = afterOpeners(c.text);
    const check = CHECK_WITH.exec(s);
    if (!check) return false;
    const who = s.slice(check[0].length);
    if (/^the\s/i.test(who)) return THE_LEAD.test(who);
    const o = objectAt(who, NO_ROSTER);
    return !!o && (o.t === 'lead' || (o.t === 'seat' && !JOINED_ALL.test(o.name)));
  });
}

function addressedNames(sentence) {
  return [...mask(sentence).addressed.matchAll(/@(\S+)/g)]
    .map((m) => ({ name: m[1].replace(/[^\p{L}\p{N}]+$/u, ''), offset: m.index + 1 }))
    .filter((a) => a.name);
}

function ownWords(sentence) {
  const { text, openAt } = mask(sentence);
  return text.slice(0, openAt).split(HOLE).join('\n');
}

const TEAM_NOUN = '(?:team|project)';
const BAN_DIRECT = '(?:ask|tell|message|msg|dm|ping|notify|contact|bother|inform|write\\s+to|check\\s+with)';
const BAN_TRANSFER = '(?:send|forward|relay|pass)';
const BAN_VERB = `(?:${BAN_DIRECT}|${BAN_TRANSFER}|let)`;
const BAN_GERUND = '(?:asking|telling|messaging|dming|pinging|notifying|contacting|bothering|informing|writing\\s+to|letting|checking\\s+with|sending|forwarding|relaying|passing)';
const TOLD_PART = "(?:asked|told|messaged|dm'?ed|pinged|notified|contacted|bothered|informed|written\\s+to)";
const SENT_PART = '(?:sent|told|forwarded|relayed|passed)';
const ADVERB = '(?:actually|also|absolutely|certainly|definitely|directly|even|ever|immediately|just|now|please|pls|probably|really|simply|still|yet|at\\s+any\\s+(?:point|time)|under\\s+any\\s+circumstances)';
const FILLER = `(?:${ADVERB}|(?:bother|dare|go|have|need|stop|try)(?:\\s+(?:to|and))?)`;
const NEGATION = new RegExp(`(?<![\\w'-])(?:don'?t(?:\\s+you(?=\\s+dare\\s))?|do\\s+not|better\\s+not(?:\\s+to)?|no\\s+(?:need|reason)\\s+(?:for\\s+you\\s+)?to|not\\s+necessary\\s+(?:for\\s+you\\s+)?to|under\\s+no\\s+circumstances(?:\\s+(?:should|must|may)\\s+you)?|at\\s+no\\s+(?:point|time)(?:\\s+(?:should|must|may)\\s+you)?|(?:should|must|need|did|would|ca|can|wo)n'?t|(?:should|must|need|may|can|did|would|will)\\s+not|cannot|(?:not|never)(?:\\s+to)?)(?![\\w'-])`, 'gi');
const BANNED_ACT = new RegExp(`^(?:\\s*,[^,;:]{1,40},)?(?:\\s+${FILLER})*\\s+(?:(${BAN_VERB})|(?:go|keep|start|consider|think\\s+(?:about|of))\\s+(${BAN_GERUND}))(?![\\w-])`, 'i');
const OR_ACT = new RegExp(`\\b(?:or|nor)\\s+(?:${ADVERB}\\s+)*(${BAN_VERB})(?![\\w-])`, 'gi');
const BANNED_PASSIVE = new RegExp(`(?:\\b(?:must|should|may|can|shall|is|are)(?:n'?t|\\s*not|\\s+never)(?:\\s+to)?\\s+(?:${ADVERB}\\s+)*(?:be|get)\\s+(?:${ADVERB}\\s+)*|\\bi\\s+(?:really\\s+)?(?:don'?t|do\\s+not)\\s+(?:really\\s+)?want\\s+((?:(?!you\\b)[^\\s,;:]+\\s+){1,6}?)(?:to\\s+be\\s+|being\\s+)?)(?:(${TOLD_PART})|(${SENT_PART}))(?![\\w-])`, 'gi');
const NOBODY = new RegExp(`(?:^|[,(\\u2013\\u2014]|\\b(?:and|but|then|please|pls|so|just)\\s)\\s*(?:${BAN_DIRECT}|${BAN_TRANSFER})(?:\\s+(?:this|that|it|anything))?(?:\\s+on)?(?:\\s+to)?\\s+(?:no\\s*one|nobody)(?![\\w'-])`, 'i');
const BAN_LEAD_IN = new RegExp(`^(?:[\\s(*\\u2022\\u2013\\u2014-]+|(?:again|anyway|at\\s+this\\s+point|btw|by\\s+the\\s+way|for\\s+now|hey|hi|hello|however|i\\s+(?:feel|guess|have|repeat|said|see|think|told\\s+you)|i'd|i\\s+had|it'?s|it\\s+is|let'?s|let\\s+us|look|meanwhile|oh|remember|right\\s+now|still|there'?s|there\\s+is|this\\s+time|today|until\\s+then|we(?:'ve|'d|\\s+(?:had|have))|well|you(?:'ve|'d|\\s+(?:had|have))|${ADVERB})(?![\\w'-])[\\s,]*)`, 'i');
const WISHES = /\b(?:rather|prefer|appreciate|wish|(?:'d|would)\s+(?:like|love)|(?:better|best|good|great|nicer?)\s+if)\b/i;
const SEES_TO = /\b(?:sure|careful|remember|ensure)\b/i;
const TO_YOU = new RegExp(`\\b(you|we)(?:'d|'ll|'re)?((?:\\s+(?:should|must|may|can|could|shall|will|would|had|are|ought|better|best|${ADVERB}))*)\\s*$`, 'i');
const IN_QUESTION = /\b(?:if|whether|why|how|unless)\s+$/i;
const CONDITIONAL = /\b(?:if|whether|why|how|unless)\b/i;
const IN_CLAUSE =/\b(?:if|whether|why|how|unless|when|because|since|what|who|which|where)\s+$/i;
const WANTED = new RegExp(`^\\s+(?:really\\s+)?(?:(want|need|wish|expect|like)|think|believe)(?:\\s+(?:that\\s+)?(?:you|we|us|any\\s*(?:one|body)))?(?:\\s+(?:should|must|need\\s+to|have\\s+to|ought\\s+to|to))?(?=\\s)`, 'i');
const RUN_ON = /(?:^|\s)(?!(?:i|you|we|they|who|that|which|these|those|both|some|most|many|all|none|people|folks|team|staff|why|how|what|when|if)\s*$)(?:[\w-]*(?:[^s\W]|is|us|ss))\s*$/i;
const ASKS_BE = /^\s*(?:(?:can|could|would|will)\s+you\s+tell\s+(?:me\s+)?|tell\s+me\s+)?(?:what|where|how|who|when)(?:'?s|\s+(?:is|are|was|were|about))(?![\w'-])(?!.*\bthat\b)/i;
const ENDS_IN_S = /\ws\s*$/i;
const LOOKS_AT = /^\s*(?:(?:look|go)\s+(?:at|into|over|through)|(?:show|give)\s+me|tell\s+me\s+about|list|read)\s(?!.*\b(?:what|which|who|that|if|whether|why|how|when|where)\b)/i;
const KEPT_OFF = new RegExp(`\\b(?:(avoid)|without)\\s+(?:${ADVERB}\\s+)*(${BAN_GERUND})(?![\\w-])`, 'gi');
const TO_ANSWER = '(?:(?:tell|give|show)\\s+(?:me|us)|answer|reply|respond|say|explain|describe|list|summari[sz]e|let\\s+me\\s+know|know)';
const TO_LOOK = '(?:(?:look|check|see|read|find|work|figure|try|go|carry|continue)|do\\s+(?:it|this|that|so))';
const ORDERED = new RegExp(`^\\s*(?:(?:you\\s+(?:can|may|must|should)|(?:i\\s+)?(?:would\\s+)?(?:want|need|like)\\s+(?:you\\s+)?to)\\s+)?(?:(${TO_ANSWER})|${TO_LOOK}(?!\\s+(?:that|if|whether)\\b))(?![\\w'-])(?!\\s+(?:nothing|nobody|no|none)\\b)`, 'i');
const NOTHING = /\b(?:nothing|nobody|no\s*one|none)\b/i;
const BAN_SCOPE =/[,;:()*\u2013\u2014]|\s-+\s|\b(?:before|until|till|unless|if|when|while|because|since|but|then|so\s+that)\b/i;
const NOT_A_PERSON = "(?:agents?|app|board|box|customers?|designers?|developers?|engineers?|hands?|leads?'\\w*|members?|page|reviewers?|seats?|sessions?|site|users?)";
const AFTER_OBJECT = '(?:about|after|again|along|and|any\\s*more|any\\s+(?:further|longer)|anyway|as|at|because|before|but|by|directly|either|ever|first|for|from|here|how|if|in|instead|just|nor|now|on|once|or|please|pls|right|since|so|straight|then|there|though|till|to|today|tomorrow|tonight|too|twice|unless|until|what|when|where|whether|which|while|who|why|with|without|yet)';
const OBJECT_ENDS = `(?=\\s*(?:$|[,;:()*\\u2013\\u2014])|\\s+-|\\s+${AFTER_OBJECT}(?![\\w'-]))`;
const DATIVE_ENDS = `(?=\\s*(?:$|[,;:()*\\u2013\\u2014])|\\s+(?:${AFTER_OBJECT}|an?|the|this|that|these|those|it|my|our|your|his|her|their|any\\w*|every\\w*|some\\w*|no\\w*|more|messages?|questions?)(?![\\w'-]))`;
const OWNED = '(?:the|an?|any|my|our|your|their|his|her|its|this|that|these|those|another|other|more|further|extra|one|single|such)';
const DENIED = new RegExp(`^\\s*(?:(?:you|we|i|it|this|that)\\s+)?${NEGATION.source}`, 'i');
const TELLS = new RegExp(`(?<![\\w'-])(?<!\\b(?:${OWNED}|each|every|i|you|we|they|he|she)\\s+)(?:${BAN_VERB})(?![\\w-])`, 'gi');
const ROLE = '(?:designer|developer|engineer|hand|member|reviewer)';
const NOT_THE_LEAD = `(?!\\s+(?:${ROLE}(?![\\w-])|${ROLE}s${OBJECT_ENDS}))`;
const NOT_THEIRS = `(?!\\s+(?:${TEAM_NOUN}\\s+)?(?:leads?\\s+)?${NOT_A_PERSON}(?![\\w-])(?!\\s+(?:(?:is|are|was|were|has|have|had|do|does|did|ca|wo|can|could|should|would|will|must|may|might)(?:n't)?|cannot|keep|need|want)(?![\\w'-])))`;
const CONJUNCTION = "(?:or|nor|and)(?![\\w.@'-])";
const OPERATOR = /^\s+(?:me|us|myself|ourselves|you|yourself)(?![\w'-])/i;
const MESSAGE_OBJECT = new RegExp(`^\\s+(?:(?:him|her|it|this|that|these|those|so)|(?:any|some)\\s*thing(?:\\s+else)?|nothing|everything|(?:any|all)\\s+of\\s+(?:this|that|it)|(?:${OWNED}\\s+)*(?:word|news|notes?|dms?|msgs?|messages?|questions?|requests?|thread|conversation|chat))(?=\\s+(?:that|of|saying|asking)\\b|${OBJECT_ENDS.slice(3)}`, 'i');
const NO_OBJECT = new RegExp(`^${OBJECT_ENDS}`, 'i');
const ASKED_FOR = new RegExp(`^\\s+for\\s+(?:(?:${OWNED}\\s+)?(?:\\w+\\s+)?(?:advice|answers?|clarification|help|input|status|updates?)(?![\\w-])|(?:it|this|that)${OBJECT_ENDS}|(?:${OWNED}\\s+)(?:[\\w-]+\\s+)?lead(?![\\w-]))`, 'i');
const NOT_BOTHERING = /^\s+(?:with|about|to|for|on|in|at|how|what|why|who|which|where|whether)(?![\w'-])/i;

function leadWords(leads) {
  const names = [...new Set(leads.flatMap((l) => [l && l.team, l && l.seat]).filter((v) => typeof v === 'string' && v && !PRONOUNS.has(lower(v)) && !NOT_NAMES.has(lower(v))))]
    .sort((a, b) => b.length - a.length).map((v) => plainQuotes(v).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'));
  const name = names.length ? `(?:${names.join('|')})` : '(?!)';
  const word = "(?!(?:the|an?|to|and|or|of|about|that|who|is|for|with|if)(?![\\w-]))[\\w.'-]+";
  const who = `(?:@|(?:the\\s+)?(?:seat|agent)\\s+)?(?:${[
    `(?:(?:any|one|either|both|all)\\s+of\\s+)?(?:either|both|each|every|${OWNED})\\s+(?:${word}\\s+){0,2}leads?${NOT_THE_LEAD}`,
    `leads?${NOT_THE_LEAD}`,
    `${name}(?:'s?)?\\s+(?:${TEAM_NOUN}\\s+)?leads?${NOT_THE_LEAD}`,
    ...[`(?:the\\s+)?(?:${TEAM_NOUN}\\s+)?${name}(?:\\s+${TEAM_NOUN})?`,
    '(?:the|this|that|my|our|your)\\s+(?:whole\\s+|entire\\s+)?teams?'].map((p) => `${p}${NOT_THEIRS}`),
    '(?:any|every|some|no)\\s*(?:one|body)|(?:(?:any|one|either|both|all)\\s+of\\s+)?them',
  ].join('|')})${WORD_END}(?!')`;
  const owned = `${OWNED}\\s+(?!${CONJUNCTION})[\\w.@'-]`;
  const item = `(?:${owned}|(?!${owned})[\\w.@'-])[\\w.@'-]*(?:\\s+${word})?`;
  const joinedTo = `(?:${item}\\s*,\\s*)*${item}\\s*(?:,\\s*)?(?:\\b(?:or|nor|and)\\s+|[&/]\\s*)(?:to\\s+)?${who}`;
  const place = `(?:the\\s+)?(?:(?!${name}(?:\\s+${TEAM_NOUN})?\\s*(?:$|,|/|&|\\b(?:and|or)\\b(?:(?![.'-])|(?=${name}))))${TEAM_NOUN}\\s+)?${name}(?:\\s+${TEAM_NOUN})?`;
  return {
    place: new RegExp(`(?<!(?:(?:^\\s*|\\b(?:the|these|those|our|my|your|some|all|many|most|no|other|which)\\s+(?:[\\w-]+\\s+)?)[\\w-]*[^\\Wius]s|\\b(?:all|both|many|most|none|some|(?<!\\b(?:about|at|by|for|from|in|of|on|to|with|is|are|was|were)\\s+(?:(?:the|our|my|your)\\s+)?)(?:people|folks|staff|team)))\\s+)(?<![\\w'-])(?:about|around|at|for|from|in|into|inside|of|on|over|to|with|is|are)\\s+(?:${place}\\s*(?:,|/|&|\\b(?:and|or)\\b)\\s*)*${place}\\s*$`, 'i'),
    told: new RegExp(`^\\s+(?:${who}|${joinedTo})`, 'i'),
    given: new RegExp(`^\\s+(?:${who}|${joinedTo})${DATIVE_ENDS}`, 'i'),
    known: new RegExp(`^\\s+(?:${who}|${joinedTo}|him|her)(?:\\s*(?:,|/|&|\\b(?:and|or|nor)\\b)[^;:()]{1,40}?)?\\s+(?:${ADVERB}\\s+)*know(?![\\w-])`, 'i'),
    toLead: new RegExp(`\\b(?:to|of|with|from)\\s+(?:${who}|${joinedTo})`, 'i'),
    thingToLead: new RegExp(`^\\s+(?:${OWNED}\\s+)?(?:${word}\\s+){1,3}?to\\s+${who}`, 'i'),
    subject: new RegExp(`(?:^|[\\s,(])${who}\\s*$`, 'i'),
  };
}

function addresseeOf(rest, to, atStart) {
  const end = BAN_SCOPE.exec(rest);
  const scope = end ? rest.slice(0, end.index) : rest;
  if (to.toLead.test(scope)) return 'lead';
  return (atStart ? /\S\s+to\s+\S/i : /(?:^|\s)to\s+\S/i).test(scope) ? 'other' : null;
}

function bannedBy(verb, rest, to) {
  const or = new RegExp(`^\\s+(?:(or|nor|and)\\s+(${BAN_VERB})|(?:or|nor)\\s+[\\w-]+)(?![\\w-])`, 'i').exec(rest);
  if (or) {
    const after = rest.slice(or[0].length);
    const hit = bannedBy(or[2] || verb, after, to);
    if (hit || !or[2]) return hit;
    return /^and$/i.test(or[1]) ? bannedBy(verb, '', to) : /^let$/i.test(or[2]) ? bannedBy(verb, after, to) : null;
  }
  const transfer = /^(?:send|forward|relay|pass)/i.test(verb);
  if (/^let/i.test(verb)) return to.known.test(rest) ? 'lead' : null;
  if (/^writ/i.test(verb)) return to.given.test(rest) || /^\s+(?:him|her)(?![\w'-])/i.test(rest) ? 'lead' : null;
  if ((transfer ? to.given : to.told).test(rest)) return 'lead';
  if (OPERATOR.test(rest)) return null;
  if (/^check/i.test(verb)) return /^\s+(?:him|her)(?![\w'-])/i.test(rest) ? 'lead' : null;
  if (/^bother/i.test(verb)) {
    const then = new RegExp(`^\\s+(${BAN_GERUND})(?![\\w-])`, 'i').exec(rest);
    if (then) return bannedBy(then[1], rest.slice(then[0].length), to);
    if (NOT_BOTHERING.test(rest)) return addresseeOf(rest, to) === 'lead' ? 'lead' : null;
  }
  const onward = /^pass/i.test(verb);
  const s = onward ? rest.replace(/^\s+(?:on|along)(?![\w'-])/i, '') : rest;
  const passed = !onward || s !== rest || /\s(?:on|along)(?![\w'-])/i.test(rest);
  if (/^ask/i.test(verb) && /^\s+for\s/i.test(s)) return ASKED_FOR.test(s) ? 'message' : null;
  if (MESSAGE_OBJECT.test(s) || NO_OBJECT.test(s)) {
    const who = addresseeOf(s, to, !transfer);
    return who === 'lead' ? who : who || !passed ? null : 'message';
  }
  return (transfer ? addresseeOf(s, to) === 'lead' : to.thingToLead.test(s)) ? 'lead' : null;
}

function lastPart(before) {
  let from = 0;
  let joint = '';
  for (const m of before.matchAll(new RegExp(`:|${BREAK.source}`, 'g'))) { from = m.index + m[0].length; joint = lower(m[1] || ''); }
  return { tail: before.slice(from), joint };
}

const leadIn = (s) => { const m = BAN_LEAD_IN.exec(s) || LOOSE.exec(s); return m && m[0] ? m : null; };

function opens(re, text) {
  for (let s = text; ;) {
    const found = re.exec(s);
    const m = found ? null : leadIn(s);
    if (!m) return found;
    s = s.slice(m[0].length);
  }
}

function runsOn({ tail, joint }, before, asked, to) {
  if (to.place.test(before) || opens(LOOKS_AT, tail) || (!asked && ASKS_BE.test(tail) && ENDS_IN_S.test(tail))) return true;
  return !(/^(?:and|or)$/.test(joint) && !/\s\S+\s/.test(tail)) && RUN_ON.test(tail);
}

function aimOf(before, neg, after, asked, to) {
  const part = lastPart(before);
  const { tail, joint } = part;
  let s = tail;
  let polite = false;
  for (let m = leadIn(s); m; m = leadIn(s)) { polite = polite || !!m[1] || /^\s*(?:please|pls|let)/i.test(m[0]); s = s.slice(m[0].length); }
  const n = lower(neg).replace(/\s+/g, ' ').replace(/'/g, '').replace(/ you$/, '');
  const bare = !s.trim();
  if (/\brather\s*$|\bprefer(?:\s+to)?\s*$|\b(?:you|yourself)\s+to\s*$|\b(?:sure|careful|remember|try|best|better)\s+to\s*$/i.test(tail) && /^(?:not|never|avoid)$/.test(n)) return 'all';
  if (n === 'avoid' && /^\s*(?:i|we)\s+(?:want|need|would\s+like)\s+to\s*$/i.test(tail)) return 'lead';
  if (/^(?:not|never) to$/.test(n)) return /\b(?:try|remember|careful|sure|better|best|prefer|rather|please|you|you're|you\s+are)\s*$/i.test(tail) ? 'all' : null;
  if (/^(?:dont|do not|never|better not|better not to|no |not necessary|under|at |avoid)/.test(n) && (bare || /\b(?:please|pls)\s*$/i.test(tail))) return /^(?:never|avoid)$/.test(n) && /^(?:and|or|then)$/.test(joint) ? 'lead' : 'all';
  if (n === 'not' && bare) return polite || !/^(?:and|or|then)$/.test(joint) ? 'all' : null;
  if (/\bi(?:'d)?\s*$/i.test(tail)) return /^would/.test(n) || (/^(?:not|avoid)$/.test(n) && /'d\s*$/i.test(tail)) ? 'lead' : null;
  const you = TO_YOU.exec(tail);
  if (you) {
    const lead = tail.slice(0, you.index);
    if (WISHES.test(lead) || (SEES_TO.test(lead) && !/^did/.test(n))) return 'all';
    if (/^(?:did|would)/.test(n) || (/^(?:not|avoid)$/.test(n) && !you[2].trim()) || (n === 'avoid' && /\b(?:can|could|may)\b/i.test(you[2]))) return null;
    const plain = /^(?:dont|do not)$/.test(n) || (n === 'never' && !you[2].trim());
    if ((plain ? IN_CLAUSE : IN_QUESTION).test(lead)) return null;
    if (plain) return asked ? null : /^\s+(?:need|have)\s+to\s/i.test(after) ? 'all' : 'lead';
    return /^we$/i.test(you[1]) || /^(?:ca|wo|can|will)/.test(n) ? 'lead' : 'all';
  }
  return /^(?:dont|do not)$/.test(n) && runsOn(part, before, asked, to) ? 'lead' : null;
}

const denies = (text) => text.search(NEGATION) >= 0 || NOTHING.test(text);

function aimWithout(before, after) {
  const said = before.replace(/(?<![\s,(\u2013\u2014-])(?:[\s,(\u2013\u2014-]|(?<![\w'-])(?:but|and|also|just|please|pls)(?![\w'-]))+$/i, '');
  if (!said) {
    const comma = after.indexOf(',');
    if (comma >= 0) return opens(ORDERED, after.slice(comma + 1)) || ASKS_BE.test(after.slice(comma + 1)) ? 'all' : null;
    return denies(after) || /\b(?:i|you|we|they|he|she)\b/i.test(after) ? null : 'all';
  }
  const pieces = (s) => s.split(/[,(\n\u2013\u2014]|\s-\s/).pop();
  const { tail } = lastPart(said);
  const near = pieces(said);
  const order = (!denies(pieces(said.slice(0, said.length - tail.length))) && opens(ORDERED, tail)) || (!opens(DENIED, tail) && (opens(ORDERED, near) || opens(ORDERED, said)));
  if (order) return order[1] && !/\b(?:whether|if|that|why|how)\b/i.test(said) ? 'all' : 'lead';
  return !denies(said) && (ASKS_BE.test(near) || ASKS_BE.test(said)) ? 'all' : null;
}

function ordersLead(tail, to, spoken) {
  let s = tail;
  for (let m = leadIn(s); m; m = leadIn(s)) s = s.slice(m[0].length);
  return [...s.matchAll(TELLS)].some((m) => {
    const rest = s.slice(m.index + m[0].length);
    const who = (/^let/i.test(m[0]) ? to.known : to.told).exec(rest) || /^\s+(?:him|her)(?![\w'-])/i.exec(rest);
    return !!who && !denies(s.slice(0, m.index)) && (spoken || !!rest.slice(who[0].length).trim());
  });
}

function bansSend(text, asked, to) {
  if (NOBODY.test(text)) return true;
  for (const m of text.matchAll(KEPT_OFF)) {
    const before = text.slice(0, m.index);
    const after = text.slice(m.index + m[0].length);
    const hit = bannedBy(m[2], after, to);
    if (!hit) continue;
    const aim = m[1] ? aimOf(before, m[1], after, asked, to) : aimWithout(before, after);
    if (aim && (hit === 'lead' || aim === 'all')) return true;
  }
  for (const m of text.matchAll(BANNED_PASSIVE)) {
    const { tail } = lastPart(text.slice(0, m.index));
    if (asksForSend(tail) || CONDITIONAL.test(tail) || ordersLead(tail, to, !!m[1])) continue;
    const subject = m[1] || text.slice(0, m.index);
    const rest = text.slice(m.index + m[0].length);
    if (m[2] && to.subject.test(subject)) return true;
    const who = addresseeOf(rest, to);
    if (who === 'lead' && (m[3] || /^told/i.test(m[2]))) return true;
    if (m[3] && !who && !holdsSend(text) && /(?:^|[\s,(])(?:this|that|it|these|those|anything)\s*$/i.test(subject) && (!/^passed/i.test(m[3]) || /^\s+(?:on|along)\b/i.test(rest))) return true;
  }
  for (const m of text.matchAll(NEGATION)) {
    const before = text.slice(0, m.index);
    let after = text.slice(m.index + m[0].length);
    let aim = aimOf(before, m[0], after, asked, to);
    const wanted = WANTED.exec(after);
    if (wanted && (aim || /\bi(?:\s+(?:really|just|also|still))*\s*$/i.test(before)) && /^(?:do|did|would|never)/i.test(m[0])) {
      after = after.slice(wanted[0].length);
      const gerund = new RegExp(`^\\s+(${BAN_GERUND})(?![\\w-])`, 'i').exec(after);
      if (gerund && bannedBy(gerund[1], after.slice(gerund[0].length), to)) return true;
      aim = wanted[1] ? 'all' : 'lead';
    }
    if (!aim) continue;
    const act = BANNED_ACT.exec(after);
    let hit = act && bannedBy(act[1] || act[2], after.slice(act[0].length), to);
    if (!hit) {
      const end = BAN_SCOPE.exec(after);
      const hits = [...(end ? after.slice(0, end.index) : after).matchAll(OR_ACT)].map((or) => bannedBy(or[1], after.slice(or.index + or[0].length), to));
      hit = hits.includes('lead') ? 'lead' : hits.find(Boolean);
    }
    if (hit === 'lead' || (hit && aim === 'all')) return true;
  }
  return false;
}

function holdsSend(text) {
  return [text, ...segmentsOf(text).map((s) => s.text)].some((s) => (asksForSend(s) && !asksToBeTold(s)) || asksToCheckWith(s));
}

function forbidsSend(sentence, leads = []) {
  if (typeof sentence !== 'string') return false;
  const to = leadWords(leads);
  return clausesOf(mask(sentence).text).some((c) => {
    const asked = c.end.includes('?');
    const send = parseSend(c.text, asked, OPENER, NO_ROSTER);
    const own = send && send.payload ? c.text.slice(0, c.text.indexOf(':')) : c.text;
    return bansSend(own, asked, to) || (KEEP_BACK.test(c.text) && !holdsSend(c.text));
  });
}

const DESTINATION = 'thisactslead';
const ONE_LEAD = 'thejobsonelead';
const PHRASE_END = "(?=\\.*(?:$|[\\s,:;!?\\u2026\\u2013\\u2014@)]))";
const SAID = `to|that|not to|about|the|an?|this|these|i|we|my|our|it|there|please|what|how|why|where`;
const saidAfter = (more) => new RegExp(`^\\s*(?:$|[:${HOLE}]|(?:${SAID}${more})(?![A-Za-z0-9._-]))`, 'i');
const TOLD = saidAfter('');
const ASKED = saidAfter('|whether|if|when|for|who|which');
const DESCRIBES = /^\s*(?:that|who|which)\s+(?:is|was|runs|owns|has|had|leads|heads|handles|manages|works|covers|looks|keeps|does)\s.*\sto\s/i;
const WORD_ENDS = '(?![A-Za-z0-9._-])';
const SUBJECT = `(?:the|an?|this|these|those|i|we|it|they|he|she|you|there|my|our|their|his|her|its|your)${WORD_ENDS}`;
const describesLead = (more) => new RegExp(`^\\s*(?:(?:that|who|which)${WORD_ENDS}(?!\\s+${SUBJECT})|(?!th(?:is|ese):)(?:(?:that|who|which)\\s+)?(?:for\\s|${SUBJECT})[^]*?(?::(?![\\d/])|\\s(?:to|about|that|whether${more})${WORD_ENDS}))`, 'i');
const TOLD_WHICH = describesLead('');
const ASKED_WHICH = describesLead('|if|when|what|how|why|where|who|which');
const AFTER_LEAD = new RegExp(`^\\s*(?!th(?:is|ese):)${SUBJECT}`, 'i');
const AFTER_TO_LEAD = new RegExp(`^\\s*(?!th(?:is|ese):)(?:that${WORD_ENDS}|${SUBJECT})`, 'i');
const SHORT_OBJECT = /^\s*(?:the|my|our)\s+[^\s,]+\s*$/i;
const UNSURE = "(?:maybe|perhaps|possibly|not sure|unsure|undecided|i(?:'m| am) (?:not sure|unsure|undecided|thinking)|or not|(?:or )?(?:should|shall) (?:i|we|they|he|she|it))\\b";
const HELD_BACK = new RegExp(`^${RETRACT_LEAD}(?:${UNSURE}|only (?:${CONDITION})\\b|(?:not )?(?:wait|later|tomorrow|before|after|until)\\b)`, 'i');
const LATER_CONDITION = new RegExp(`^${RETRACT_LEAD}(?:only )?(?:${CONDITION})\\b`, 'i');
const BEFORE_DOUBT = new RegExp(`\\b(?:${CONDITION}|${NEG}|${FORBIDDEN}|wait|hold on|later|maybe|perhaps|possibly|not sure|unsure|undecided)(?![a-z])`, 'i');

function namesOneLead(sentence, team, only) {
  if (lower(team) === 'lead') return sentence;
  const name = team.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  const plain = !PRONOUNS.has(lower(team)) && !NOT_NAMES.has(lower(team));
  const owner = `(?:the\\s+)?(?:${TEAM_NOUN}\\s+)?${name}`;
  const phrases = [
    `(?:the\\s+)?lead\\s+of\\s+(?:the\\s+${name}\\s+${TEAM_NOUN}${plain ? `|${name}\\s+${TEAM_NOUN}` : ''}|${owner})`,
    `${owner}['\\u2018\\u2019\\u02BC]s\\s+(?:${TEAM_NOUN}\\s+)?lead`,
    `the\\s+(?:${TEAM_NOUN}\\s+)?${name}\\s+(?:${TEAM_NOUN}\\s+)?lead`,
    `${TEAM_NOUN}\\s+${name}\\s+lead`,
    ...(plain ? [`${name}\\s+(?:${TEAM_NOUN}\\s+)?lead`, `${name}\\s+${TEAM_NOUN}`] : []),
    `the\\s+${name}\\s+${TEAM_NOUN}`,
    `(?:the\\s+)?${TEAM_NOUN}\\s+${name}`,
  ];
  const bare = only ? `the\\s+(?:${TEAM_NOUN}\\s+)?lead|(?<=${WORD_START}(?:${DIRECT}|let|to)\\s+)lead` : '(?!)';
  return sentence.replace(new RegExp(`${WORD_START}(?:(${phrases.join('|')})|${bare})${PHRASE_END}`, 'gi'), (_, named) => (named ? DESTINATION : ONE_LEAD));
}

function plainlySent(read, ctx) {
  const { send } = read;
  const isSend = (c) => { const o = parseSend(c.text, c.end.includes('?'), OPENER, ctx); return !!o && o.t !== 'question'; };
  const at = read.clauses.findIndex(isSend);
  let s = read.clauses[at].text.trim();
  for (let m = OPENER.exec(s); m; m = OPENER.exec(s)) {
    if (/^(?:would|will)/i.test(m[1] || '')) return false;
    s = s.slice(m[0].length);
  }
  const via = /^(?:send|write|say|relay|forward|pass)(\s+(?:[^\n]*?\s)??)to\s/i.exec(s);
  if (via && !PLAIN_OBJECT.test(via[1]) && !SHORT_OBJECT.test(via[1])) return false;
  const ask = /^ask\s/i.test(s);
  if (!(ask ? ASKED : TOLD).test(send.rest) || DESCRIBES.test(send.rest)) return false;
  if (lower(send.name) === ONE_LEAD && !/^let\s/i.test(s)) {
    if ((ask ? ASKED_WHICH : TOLD_WHICH).test(send.rest)) return false;
    if (via ? AFTER_TO_LEAD.test(send.rest) : /^(?:message|msg|ping)\s/i.test(s) && AFTER_LEAD.test(send.rest)) return false;
  }
  if (read.clauses.slice(0, at).some((c) => BEFORE_DOUBT.test(c.text))) return false;
  const own = segmentsOf(send.rest.replace(/^[\s,:\u2013\u2014-]+/, '')).slice(1);
  const later = read.clauses.slice(at + 1);
  const rest = [...own, ...later.flatMap((c) => segmentsOf(c.text))];
  const choice = ask && /^\s*(?:whether|if)\s/i.test(send.rest);
  if (rest.some((p) => takesBack(p, send.name, ctx, choice) || RETRACT_INSIDE.test(p.text))) return false;
  return send.payload || !(rest.some((p) => HELD_BACK.test(p.text)) || later.some((c) => LATER_CONDITION.test(c.text.trim())));
}

function asksToSendTo(sentence, to, held) {
  if (typeof sentence !== 'string' || !sentence.trim() || !to || typeof to.team !== 'string' || !to.team || typeof to.node !== 'string') return false;
  if ([DESTINATION, ONE_LEAD].some((w) => lower(sentence).includes(w))) return false;
  const teams = held && Array.isArray(held.teams) ? held.teams : null;
  const peers = held && Array.isArray(held.peers) ? held.peers : [];
  const sources = teams && [...new Map([...teams.map((team) => ({ node: '', team })), ...peers].map((s) => [JSON.stringify([s.node, s.team]), s])).values()];
  const here = (s) => s.node === to.node && s.team === to.team;
  const only = !!sources && sources.length === 1 && here(sources[0]);
  const nodes = [...new Map([{ id: '', label: '', local: true }, ...peers.map((s) => ({ id: s.node, label: s.peer, local: false })), { id: to.node, label: to.peer || '', local: to.node === '' }].map((n) => [n.id, n])).values()];
  const ctx = { nodes, machines: machinePatterns(nodes), partial: true, has: () => false, known: () => false };
  const read = readSend(namesOneLead(sentence, to.team, only), ctx);
  if (!read.send || read.why || read.open || !plainlySent(read, ctx)) return false;
  const name = lower(read.send.name);
  const asSeat = typeof to.seat === 'string' && name === lower(to.seat);
  const asTeam = name === DESTINATION || name === ONE_LEAD || name === lower(to.team);
  if (!asSeat && !asTeam) return false;
  const aimed = read.addressed.trim().split(/\s+/).flatMap((w) => (labelAt(w.slice(1), ctx) || { ids: [] }).ids);
  if (aimed.length && !aimed.includes(to.node)) return false;
  const { machine } = read.send;
  if (machine) return machine.ids.length === 1 && machine.ids[0] === to.node;
  if (!asTeam) return true;
  const named = sources ? sources.filter((s) => lower(s.team) === lower(to.team)) : [];
  return named.length === 1 && here(named[0]);
}

function contextOf(roster) {
  const r = roster && typeof roster === 'object' ? roster : {};
  if (![r.rows, r.nodes, r.unread].every(Array.isArray)) return null;
  const good = (v) => v && typeof v === 'object';
  if (![...r.rows, ...r.nodes, ...r.unread].every(good) || !r.rows.every((w) => typeof w.seat === 'string' && w.node)) return null;
  const nodes = r.nodes.map((n) => ({ id: n.id, label: n.label, local: n.local === true }));
  for (const u of r.unread) if (u.node && !nodes.some((n) => n.id === u.node)) nodes.push({ id: u.node, label: u.label, local: false });
  for (const w of r.rows) if (!nodes.some((n) => n.id === w.node)) nodes.push({ id: w.node, label: w.node, local: false });
  const names = new Set(r.rows.map((w) => lower(w.seat)));
  const nameOf = (id) => { const n = nodes.find((x) => x.id === id); return !n ? 'a machine' : n.local ? 'this machine' : n.label || n.id; };
  return { rows: r.rows, nodes, machines: machinePatterns(nodes), unread: r.unread, nameOf, partial: r.unread.length > 0, has: (n) => names.has(lower(n)), known: (n) => names.has(lower(n)) && !PRONOUNS.has(lower(n)) && !NOT_NAMES.has(lower(n)) };
}

const listed = (a) => (a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}` : a.join(''));
const placed = (seat, where) => (where === 'this machine' ? `${seat} on this machine` : `${seat}@${where}`);

const SAY = Object.freeze({
  'no instruction': (n) => (n ? `the message names ${n} but does not start a sentence with an instruction to send to it` : 'the message does not ask to send anything to a seat'),
  question: (n) => `the message asks about ${n || 'a seat'}; it does not ask to send to it`,
  negated: (n) => `the message says not to send${n ? ` to ${n}` : ''}`,
  quoted: (n) => `${n || 'the seat'} is named only inside quoted text`,
  'open quote': () => 'a quotation in the message is not closed, so it is not certain which words are the instruction',
  introduced: (n) => `the instruction${n ? ` for ${n}` : ''} follows text that reports or introduces someone's words, so it may be a quotation`,
  retracted: (n) => `the message takes back or corrects the instruction${n ? ` for ${n}` : ''}`,
  several: () => 'the message asks to send to more than one destination; one message can go to one seat',
  pronoun: () => 'the instruction does not name the seat; write its name in the instruction itself',
  unclear: (n) => `the words after the instruction${n ? ` (${n})` : ''} are not plainly one seat name`,
  'long text': () => 'the message is long and the instruction is not its first sentence; put the instruction first',
  'is the lead': (n, x) => `${n || 'that'} is ${x || 'a team'}'s lead, and a lead is not reached by this action; a message to the lead is a separate action`,
  'roster unread': () => 'the list of seats could not be read',
  'unknown machine': (n, x) => `no machine named ${x || 'that'} is known, so ${n} was not looked for anywhere else`,
  'which machine': (n, x) => `${n} fits more than one machine; say which: ${x}`,
  'which seat': (n, x) => `${n} fits more than one seat${x ? ` (${x})` : ''}, so none was chosen`,
  'peer unread': (n, x) => x,
  'unknown seat': (n, x) => `no seat named ${n}${x}`,
  'assistant seat': (n) => `${n} takes messages only from its own client`,
  'one-shot seat': (n) => `${n} is a one-shot seat and takes no messages from the Assistant`,
  'class unknown': (n) => `it is not known whether ${n} is a persistent seat`,
  'no team': (n) => `${n} is on no team`,
  'not your team': (n, x) => `${n} is on ${x || 'a team'}, which this member does not cover`,
  'older Clodex': (n, x) => `${x} runs an older Clodex that does not say when ${n} was created`,
  replaced: (n) => `${n} is not the seat that was named: it has been replaced since`,
  gone: (n) => `${n} is gone`,
});
const WHY = Object.freeze(Object.keys(SAY));

const refuse = (why, seat = null, extra = '') => Object.freeze({ ok: false, why, detail: SAY[why](seat, extra), seat });

function unsuited(row, ctx) {
  const { seat } = row;
  if (row.kind === 'assistant') return refuse('assistant seat', seat);
  if (row.kind === 'ephemeral') return refuse('one-shot seat', seat);
  if (row.kind !== 'persistent' || typeof row.lead !== 'boolean') return refuse('class unknown', seat);
  if (!row.team || !row.source) return refuse('no team', seat);
  if (row.held !== true) return refuse('not your team', seat, `team ${row.team}`);
  if (row.lead) return refuse('is the lead', seat, `team ${row.team}`);
  if (!Number.isFinite(row.born)) return refuse('older Clodex', seat, ctx.nameOf(row.node));
  return null;
}

const identity = (w) => JSON.stringify([w.node, w.seat, w.source, w.team, w.born, w.kind, w.lead, w.held]);
const distinct = (rows) => [...new Map(rows.map((w) => [identity(w), w])).values()];

function noInstruction(read, ctx) {
  const rowName = (n) => ctx.rows.find((w) => lower(w.seat) === lower(n)).seat;
  for (const c of read.clauses) {
    const hit = tokensOf(c.text).find(ctx.known);
    if (!hit) continue;
    const no = new RegExp(`\\b${NEG}(?![a-z])`, 'i').exec(c.text);
    if (no && no.index < c.text.indexOf(hit)) return refuse('negated', rowName(hit));
    return refuse(read.asked ? 'question' : 'no instruction', rowName(hit));
  }
  const inside = tokensOf(read.quoted).find(ctx.known);
  return inside ? refuse('quoted', rowName(inside)) : refuse('no instruction');
}

function bindSeat(sentence, roster) {
  if (typeof sentence !== 'string' || !sentence.trim()) return refuse('no instruction');
  const ctx = contextOf(roster);
  if (!ctx) return refuse('roster unread');
  const read = readSend(sentence, ctx);
  if (!read.send) return noInstruction(read, ctx);
  const { send } = read;
  if (read.why) return read.why === 'lead' ? refuse('is the lead', 'the lead', 'the team') : refuse(read.why, send.typed || null);

  let { name } = send;
  const { machine } = send;
  if (!machine && !send.rest && /^\.+$/.test(send.end) && ctx.known(name + send.end)) {
    if (ctx.known(name)) return refuse('which seat', name, `${name} and ${name}${send.end}`);
    name += send.end;
  }
  if (!NAME_RE.test(name)) return refuse('unclear', name.slice(0, 64));

  let found = distinct(ctx.rows.filter((w) => lower(w.seat) === lower(name)));
  let unread = ctx.unread;
  if (machine) {
    if (!machine.ids.length) return refuse('unknown machine', name, machine.typed);
    if (machine.ids.length > 1) return refuse('which machine', name, listed(machine.ids.map(ctx.nameOf)));
    const [id] = machine.ids;
    found = found.filter((w) => w.node === id);
    unread = unread.filter((u) => !u.node || u.node === id);
    if (unread.length) return refuse('peer unread', name, `the seats of ${ctx.nameOf(id)} could not be read, so ${name} there is not confirmed; no other seat was tried`);
  }
  const places = [...new Set(found.map((w) => w.node))];
  if (places.length > 1) return refuse('which machine', name, listed(places.map((id) => placed(name, ctx.nameOf(id)))));
  if (unread.length && !(found.length === 1 && found[0].lead === true)) {
    const where = listed([...new Set(unread.map((u) => ctx.nameOf(u.node)))]);
    const ask = found.length ? placed(found[0].seat, ctx.nameOf(places[0])) : `${name}@<machine>`;
    return refuse('peer unread', name, `the seats of ${where} could not be read, so ${name} may not be the only one; name the machine, as in ${ask}`);
  }
  if (!found.length) {
    const held = ctx.rows.filter((w) => w.kind === 'persistent' && w.held === true && w.lead === false).map((w) => w.seat).sort();
    const some = [...new Set(held)].slice(0, LIST_MAX);
    return refuse('unknown seat', name, `${machine ? ` on ${ctx.nameOf(machine.ids[0])}` : ''}${some.length ? `; seats that can be named: ${some.join(', ')}` : ''}`);
  }
  if (found.length > 1) {
    const teams = [...new Set(found.map((w) => w.team).filter(Boolean))];
    return refuse('which seat', name, [...new Set(found.map((w) => w.seat))].length > 1 ? listed(found.map((w) => w.seat)) : `teams ${listed(teams)}`);
  }
  const [row] = found;
  const bad = unsuited(row, ctx);
  if (bad) return bad;
  const aimed = machine ? [] : read.addressed.trim().split(/\s+/).flatMap((w) => (labelAt(w.slice(1), ctx) || { ids: [] }).ids);
  if (aimed.length && !aimed.includes(row.node)) return refuse('unknown seat', name, ` on ${listed(aimed.map(ctx.nameOf))}`);
  const node = ctx.nodes.find((n) => n.id === row.node);
  const to = Object.freeze({ node: row.node, peer: node.local ? null : node.label || node.id, source: row.source, team: row.team, seat: row.seat, born: row.born });
  return Object.freeze({ ok: true, to });
}

function recheckSeat(to, roster) {
  const ctx = contextOf(roster);
  if (!ctx) return refuse('roster unread', to.seat);
  if (ctx.unread.some((u) => !u.node || u.node === to.node)) return refuse('peer unread', to.seat, `the seats of ${ctx.nameOf(to.node)} could not be read, so ${to.seat} is not confirmed`);
  const found = distinct(ctx.rows.filter((w) => w.node === to.node && w.seat === to.seat));
  if (!found.length) return refuse('gone', to.seat);
  if (found.length > 1) return refuse('which seat', to.seat);
  const [row] = found;
  if (Number.isFinite(row.born) && row.born !== to.born) return refuse('replaced', to.seat);
  const bad = unsuited(row, ctx);
  if (bad) return bad;
  if (row.source !== to.source || row.team !== to.team) return refuse('not your team', to.seat, `team ${row.team}`);
  return Object.freeze({ ok: true, to });
}

module.exports = { bindSeat, recheckSeat, mayBind, asksForSend, asksToSendTo, onlyAsks, asksToBeTold, asksToCheckWith, afterOpeners, addressedNames, ownWords, forbidsSend, WHY, OPENER, LOOSE, RETRACT_LEAD, IF_FRAGMENT };
