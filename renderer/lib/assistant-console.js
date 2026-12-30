'use strict';

const { OPERATOR_GLYPH } = require('./sender-class');
const { dayClock } = require('../../day-clock');

const REQUIRED_METHODS = ['opAssistantState', 'opAssistantLog', 'opAssistantSend'];
const ACTIVITY_KINDS = ['job', 'act', 'held', 'left', 'throttled', 'route', 'review'];
const LOG_PAGE = 200;
const SPEND_BY = [['role', 'By role'], ['kind', 'By kind'], ['rev', 'By prompt revision']];

const ACTING = [
  { value: 'on', label: 'On', tip: 'Acts as its table allows.' },
  { value: 'dry', label: 'Dry', tip: 'Logs every act as it would be done; delivers nothing.' },
  { value: 'off', label: 'Off', tip: 'Prevents new Assistant actions and stops every running answer.' },
];

const STRONG_COST = 'costs more per answer';
const OPERATOR_MODELS = [
  { value: 'claude-sonnet-5-6', label: 'Lighter', tip: 'Answers your own questions on the lighter model (default).' },
  { value: 'claude-fable-5-2', label: 'Stronger', tip: `Answers your own questions on the stronger model; ${STRONG_COST}.` },
];

const BACKENDS = [
  { value: 'api', label: 'API account', tip: 'Answers are paid by the api account (default).' },
  { value: 'plan', label: 'Claude plan', tip: 'Answers use your Claude subscription login; scheduled checks are off.' },
];

const ASKING = [
  { value: 'off', label: 'Off', tip: 'Never puts a question of its own to a lead (default).' },
  { value: 'dry', label: 'Dry', tip: 'Writes the question it would put into its log; sends nothing.' },
  { value: 'on', label: 'On', tip: "Puts a short question of its own to the leads ticked below, marked as the Assistant's, never as yours." },
];
const ASKING_WHY = {
  acting: 'On, but not sending: Acting is not On',
  'no-team': 'On, but no team is ticked',
  disabled: 'On, but not sending: the Assistant is disabled',
  'read-only': 'On, but not sending: read only',
  floor: 'Held back by the first-20 rule; nothing is sent',
  unstamped: 'On, but not sending: the settings file could not be written',
};
const ASKING_NOTES = [
  'Passing that count proves little: quick "I don\'t know" answers pass it too. Read the answers yourself.',
  'One wrong attribution, unauthorized action or duplicate: switch it off.',
  'Changing this restarts the Assistant and stops an answer that is running.',
];
const TEAMS_UNREAD = 'The teams of this Clodex could not be read';

function unloadedText(names) {
  if (!names.length) return '';
  return names.length === 1
    ? `The team ${names[0]} could not be read. Repair or remove its folder, or remove it from this list.`
    : `The teams ${names.join(', ')} could not be read. Repair or remove their folders, or remove them from this list.`;
}

const PHONE_LABEL = 'Reachable from the phone';
const PHONE_TIP = 'Shows the Assistant on the phone page.';
const OFF_CONFIRM = 'Turn it off? Running answers stop, and the scheduled checks stop too, until you press Enable. Your conversations and settings are kept.';
const FRONT = 'front';
const ASKED_MAX = 200;

const REFUSALS = {
  'no-thread': 'no thread: start with @scope',
  'unknown-thread': 'unknown thread',
  'too-many': 'too many addresses',
  busy: 'a turn is running',
  'read-only': 'read only',
  'no-lead': 'that scope has no lead',
  'peer-offline': 'the peer is offline',
  'too-long': 'too long',
};

const LOCAL_LINES = {
  pending: 'sending',
};

const NEEDS = {
  clodent: 'clodent is not on PATH',
  'clodent-version': 'clodent is too old',
  account: 'the api account is missing',
  key: 'the api account has no key',
  'socket-path': 'its tool socket path is too long',
  error: 'it could not start; see the log',
};

function hasAssistantApi(api) {
  return !!api && REQUIRED_METHODS.every((k) => typeof api[k] === 'function');
}

function ageText(fromIso, toIso) {
  const a = Date.parse(fromIso);
  const b = Date.parse(toIso);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return '';
  const m = Math.round(Math.max(0, b - a) / 60000);
  if (m < 1) return 'now';
  if (m < 60) return `${m} m`;
  const h = Math.floor(m / 60);
  if (h >= 48) return `${Math.floor(h / 24)} d`;
  return m % 60 ? `${h} h ${m % 60} m` : `${h} h`;
}

function usdText(usd) {
  return `${Number(usd).toFixed(usd < 0.1 ? 4 : 2)} USD`;
}

function usd2(usd) {
  return Number(usd || 0).toFixed(2);
}

const BASIS_LABEL = { api: 'API, billed', plan: 'plan, estimate', 'plan-credits': 'usage credits, estimate' };

function pricedText({ usd, basis }) {
  return !basis || basis === 'api' ? usdText(usd) : `≈ ${usdText(usd)} at list price`;
}

function secText(ms) {
  return `${(ms / 1000).toFixed(1)} s`;
}

function kbText(bytes) {
  return `${Math.round((bytes || 0) / 1024)} KB`;
}

function refusalText(r) {
  const code = r && r.code;
  const head = REFUSALS[code] || code || 'refused';
  return r && r.detail ? `${head}: ${r.detail}` : head;
}

function toolLabel(t, at) {
  const args = t && t.args && typeof t.args === 'object' ? t.args : {};
  const scalar = Object.values(args).find((v) => typeof v === 'string' || typeof v === 'number');
  if (scalar !== undefined) return `${t.tool} ${scalar}`;
  const age = ageText(t.at, at);
  return age ? `${t.tool} ${age}` : String(t.tool);
}

function evidenceLine(e) {
  const parts = [];
  if (e.thread) parts.push(e.thread);
  if (Number.isFinite(e.usd)) parts.push(pricedText(e));
  if (Number.isFinite(e.ms)) parts.push(secText(e.ms));
  const ev = e.evidence || {};
  const r = ev.records;
  if (r) {
    const age = r.newestAt ? ageText(r.newestAt, e.at) : '';
    parts.push(`${r.loaded} of ${r.of} records${age ? `, newest ${age === 'now' ? 'now' : `${age} old`}` : ''}`);
  }
  const b = ev.board;
  if (b) {
    const age = ageText(b.readAt, e.at);
    parts.push(`board read ${age === 'now' ? 'now' : `${age} ago`}${b.newer ? ` (${b.newer} events newer)` : ''}`);
  }
  const j = ev.journal;
  if (j && j.newestAt) parts.push(`journal ${ageText(j.newestAt, e.at)}`);
  const mi = ev.mirror;
  if (mi) {
    const age = ageText(mi.at, e.at);
    parts.push(mi.offline ? `mirror ${age} old, ${mi.node} offline` : `mirror of ${mi.node} ${age} old`);
  }
  if (ev.behind) parts.push('records behind');
  if (Array.isArray(e.tools) && e.tools.length) parts.push(`read: ${e.tools.map((t) => toolLabel(t, e.at)).join(', ')}`);
  return parts.join(' · ');
}

function stripAddresses(text) {
  return String(text || '').replace(/^(\s*@\S+)+\s*/, '');
}

function causeText(e, ctx) {
  if (typeof e.trigger !== 'string') return '';
  const op = ctx.byId && ctx.byId.get(e.trigger);
  const asked = e.asked || (op && op.kind === 'operator' && op.text) || '';
  if (!asked) return e.trigger;
  return `you: "${asked.length > ASKED_MAX ? `${asked.slice(0, ASKED_MAX)}…` : asked}"`;
}

function destinationText(to) {
  if (!to || !to.team) return '';
  return `${to.seat ? `${to.seat} on team ${to.team}` : `the lead of team ${to.team}`}, ${to.peer || to.node || 'this machine'}`;
}

function outcomeText(e) {
  const s = e.state || 'unknown';
  const tail = [];
  if (s === 'refused' && e.gate) tail.push(`by ${e.gate}`);
  if (e.delivered) tail.push(e.delivered);
  if (e.reply) tail.push(`reply ${e.reply}`);
  if (s === 'would') return 'would do (dry)';
  return tail.length ? `${s} (${tail.join(', ')})` : s;
}

function jobCost(job) {
  if (!job) return null;
  const parts = [];
  if (Number.isFinite(job.usd)) parts.push(pricedText(job));
  if (Number.isFinite(job.ms)) parts.push(secText(job.ms));
  if (job.tag && job.tag.rev) parts.push(`rev ${job.tag.rev}`);
  return parts.length ? parts.join(' · ') : null;
}

function line(cls, text) {
  return { cls, text };
}

function citedText(e) {
  const parts = [];
  if (Array.isArray(e.unread) && e.unread.length) parts.push(`cited without reading: ${e.unread.join(', ')}`);
  if (Array.isArray(e.mentioned) && e.mentioned.length) parts.push(`cited from a mention, not read: ${e.mentioned.join(', ')}`);
  return parts.join('; ');
}

function base(e, ctx, extra) {
  return {
    id: e.id || null,
    kind: e.kind,
    time: e.at ? (ctx.timeOf || localTime)(e.at) : '',
    chip: '',
    text: '',
    lines: [],
    actions: [],
    dim: false,
    ...extra,
  };
}

function actRow(e, ctx) {
  const job = e.job && ctx.jobs ? ctx.jobs.get(e.job) : null;
  const lines = [];
  if (e.twin) lines.push(line('twin', e.twin));
  const cause = causeText(e, ctx);
  if (cause) lines.push(line('cause', `cause: ${cause}`));
  const ev = e.evidence || {};
  const evParts = [];
  if (Array.isArray(ev.records) && ev.records.length) evParts.push(`records ${ev.records.join(', ')}`);
  if (Array.isArray(ev.reads) && ev.reads.length) evParts.push(`read ${ev.reads.join(', ')}`);
  if (ev.newestRecordAt) evParts.push(`newest record ${ageText(ev.newestRecordAt, e.at)} old`);
  if (evParts.length) lines.push(line('evidence', `evidence: ${evParts.join(' · ')}`));
  const mode = e.disposition === 'on' || e.disposition === 'dry';
  const why = [e.reason, mode ? '' : e.disposition, job && job.decision].filter(Boolean).join(' · ');
  if (why) lines.push(line('reason', why));
  lines.push(line('outcome', outcomeText(e)));
  const cost = jobCost(job);
  if (cost) lines.push(line('cost', cost));
  const to = destinationText(e.to);
  return base(e, ctx, {
    chip: (e.to && e.to.team) || '',
    head: to ? `${e.verb} → ${to}` : e.verb,
    text: e.payload || '',
    lines,
    cls: e.state === 'refused' ? 'refused' : (e.state === 'would' ? 'would' : ''),
  });
}

function heldRow(e, ctx) {
  const lines = [];
  if (e.recommend) lines.push(line('recommend', `recommend: ${e.recommend}`));
  if (e.about) lines.push(line('about', `about ${e.about}`));
  const open = !e.state || e.state === 'open';
  if (!open) lines.push(line('outcome', e.state));
  const actions = open ? [
    { label: 'Answer myself', do: 'compose', text: `@${e.team} ` },
    { label: 'Do as recommended', do: 'resolve', id: e.id, how: 'recommended' },
  ] : [];
  return base(e, ctx, { chip: e.team || '', head: 'held', text: e.question || '', lines, actions });
}

function holdRow(e, ctx) {
  const lines = [
    line('host', `seat ${e.seat || '?'} on team ${e.team || '?'} (${e.machine || '?'}) · tool ${e.tool || '?'}${e.title ? ` · ${e.title}` : ''}`),
    line('host', 'quoted by the host from the seat\'s request; not the Assistant\'s words'),
  ];
  if (e.truncated) lines.push(line('cut', `(cut; full text: ask for #${e.handle})`));
  return base(e, ctx, { chip: 'host', head: `waiting for permission #${e.handle}`, text: e.detail || '', lines, cls: 'host-quote' });
}

function rowOf(e, ctx = {}) {
  if (!e || typeof e !== 'object') return base({}, ctx, { kind: 'unknown', text: 'unknown entry', dim: true });
  switch (e.kind) {
    case 'operator':
      return base(e, ctx, { chip: (e.target || []).map((t) => `@${t}`).join(' ') || 'you', text: e.text || '' });
    case 'answer':
      return base(e, ctx, { chip: whoOf(e), text: e.text || '', lines: [...(e.followUp ? [line('followup', 'answers your earlier question')] : []), ...(e.automation ? [line('automation', 'automation: written without a new message from you')] : []),line('evidence', evidenceLine(e)), ...(citedText(e) ? [line('unread', citedText(e))] : [])] });
    case 'command':
      return base(e, ctx, { chip: `/${e.name || '?'}`, text: e.text || '' });
    case 'handover':
      return base(e, ctx, { chip: e.thread || '', text: `handed over to @${e.handedTo || '?'}`, dim: true });
    case 'decline': {
      const op = e.replyTo && ctx.byId ? ctx.byId.get(e.replyTo) : null;
      const actions = e.needs
        ? [{ label: `Ask @${e.needs}`, do: 'compose', text: `@${e.needs} ${stripAddresses(op && op.text)}`.trimEnd() + ' ' }]
        : [];
      return base(e, ctx, { chip: e.thread || '', text: e.text || '', lines: [line('decline', `${e.thread} says this is not its topic`)], actions });
    }
    case 'refused':
      return base(e, ctx, { chip: e.thread || '', text: `Refused: ${e.text || refusalText(e)}`, cls: 'refused' });
    case 'error':
      return base(e, ctx, { chip: e.thread || '', text: `Error: ${e.text || e.detail || e.message || ''}`, cls: 'refused' });
    case 'aborted':
      return base(e, ctx, { chip: e.thread || '', text: stoppedText(e.sent), dim: true });
    case 'stop':
      return base(e, ctx, { chip: e.surface || '', text: `Stop for request ${e.requestId}: ${e.status}`, dim: true });
    case 'lead-reply':
      return base(e, ctx, {
        chip: e.lead || e.thread || '',
        text: e.text || '',
        lines: [line('evidence', [e.replyTo && `reply to ${e.replyTo}`, e.proof && `proof: ${e.proof}`].filter(Boolean).join(' · '))],
      });
    case 'note':
    case 'board':
      return base(e, ctx, { chip: e.thread || e.team || e.kind, text: e.text || '' });
    case 'act':
      return actRow(e, ctx);
    case 'hold':
      return holdRow(e, ctx);
    case 'held':
      return heldRow(e, ctx);
    case 'left': {
      const n = Array.isArray(e.cause) ? e.cause.length : 0;
      return base(e, ctx, { chip: e.team || '', text: `nothing needed: ${e.why || ''}${n ? ` (${n} event${n === 1 ? '' : 's'})` : ''}`, dim: true });
    }
    case 'job': {
      const lines = [];
      const cost = jobCost(e);
      if (cost) lines.push(line('cost', cost));
      if (Array.isArray(e.tools) && e.tools.length) lines.push(line('evidence', `read: ${e.tools.map((t) => toolLabel(t, e.at)).join(', ')}`));
      return base(e, ctx, { chip: e.team || '', head: `job ${e.role || ''}`.trim(), text: e.decision || '', lines, dim: true });
    }
    case 'throttled':
      return base(e, ctx, { chip: e.team || '', text: `throttled${e.why ? `: ${e.why}` : ''}`, dim: true });
    case 'review':
      return base(e, ctx, { chip: e.thread || '', text: `scheduled review: ${e.outcome === 'nothing' || e.outcome === 'deferred' ? REVIEW_WORDS[e.outcome] : `failed${e.text ? `: ${e.text}` : ''}`}`, dim: true });
    case 'route':
      return base(e, ctx, { chip: e.proc || '', text: routeText(e), dim: true });
    default:
      return base(e, ctx, { text: `unknown entry: ${e.kind || '?'}`, dim: true });
  }
}

function stoppedText(sent) {
  const teams = Array.isArray(sent) ? sent.filter((t) => typeof t === 'string' && t) : [];
  if (!teams.length) return 'Stopped.';
  return `Stopped. It had already sent a message to the lead of ${teams.join(', ')}; that message stays sent.`;
}

function routeText(e) {
  if (e.via === 'wirescope') return `started through wirescope${e.route ? ` (${e.route})` : ''}`;
  if (e.via === 'direct') return 'started direct';
  if (e.via === 'restart') return e.retried ? 'lost wirescope mid-turn; restarted and retried the turn once' : 'lost wirescope mid-turn; stopped, turn not retried';
  return `route: ${e.via || '?'}`;
}

function whoOf(e) {
  const via = Array.isArray(e.via) ? e.via.filter(Boolean) : [];
  return via.length ? `${e.thread || ''} via ${via.join(', ')}` : (e.thread || '');
}

function spendTable(r) {
  if (r && r.ok === false) return { refusal: refusalText(r), rows: [], totals: [] };
  const groups = r && typeof r === 'object' ? Object.entries(r).filter(([, g]) => g && typeof g === 'object') : [];
  const rows = groups.flatMap(([group, g]) => Object.keys(BASIS_LABEL).filter((basis) => g[basis])
    .map((basis) => ({ group, basis, turns: g[basis].turns || 0, requests: g[basis].medianRequests || 0, usd: Number(g[basis].usd) || 0 })));
  if (!rows.length) return { empty: 'No spend is recorded yet.', rows: [], totals: [] };
  const totals = Object.keys(BASIS_LABEL).map((basis) => ({ basis, of: rows.filter((x) => x.basis === basis) })).filter((t) => t.of.length)
    .map(({ basis, of }) => ({ basis, turns: of.reduce((a, x) => a + x.turns, 0), usd: of.reduce((a, x) => a + x.usd, 0) }));
  return { rows, totals };
}

function contextOf(entries) {
  const byId = new Map();
  const jobs = new Map();
  for (const e of entries) {
    if (!e || !e.id) continue;
    byId.set(e.id, e);
    if (e.kind === 'job' && e.job) jobs.set(e.job, e);
  }
  return { byId, jobs };
}

function rowsOf(entries, ctx = {}) {
  const c = { ...contextOf(entries), ...ctx };
  return entries.map((e) => rowOf(e, c));
}

function countsTowardBadge(e) {
  return !!e && (e.kind === 'held' || (e.kind === 'act' && e.disposition === 'reports'));
}

function costLine(state) {
  const s = (state && state.spend) || null;
  const n = (state && state.next) || null;
  const parts = [];
  const estimates = (s && s.estimates) || [];
  const figures = (x, about) => [
    `today ${about}${usd2(x.usd)} USD`,
    `${x.turns || 0} turn${x.turns === 1 ? '' : 's'}`,
    ...(x.unsettled ? [`unsettled ${x.unsettled} (${about}${usd2(x.unsettledUsd)} USD)`] : []),
    ...(Number.isFinite(x.monthUsd) ? [`this month ${about}${usd2(x.monthUsd)} USD`] : []),
    `all time ${about}${usd2(x.allUsd)} USD`,
  ].join(' · ');
  if (s) parts.push([
    `${estimates.length ? `${BASIS_LABEL.api}: ` : ''}${figures(s, '')}`,
    ...estimates.map((x) => `${BASIS_LABEL[x.basis]} at list price: ${figures(x, '≈ ')}`),
  ].join(' | '));
  if (n) parts.push(n.warm ? `next: warm, about ${usd2(n.usd)}` : `next: cold, loads ${kbText(n.bytes)}, about ${usd2(n.usd)}`);
  return parts.join(' · ');
}

function actingView(acting) {
  return ACTING.map((a) => ({ ...a, on: a.value === acting }));
}

function operatorModelView(models) {
  const m = models || {};
  const strong = !!m.note || (!!m.operator && m.operator !== m.other && !/^claude-sonnet-/.test(m.operator));
  const options = OPERATOR_MODELS.map((o, i) => ({ ...o, on: m.operator ? (i === 1) === strong : false }));
  return { options, line: m.note || `Stronger: ${STRONG_COST}` };
}

function backendView(state) {
  const b = (state && state.backend) || null;
  const id = b ? b.id : null;
  const parts = [];
  if (id === 'plan') {
    parts.push(b.failed ? 'stopped' : 'ready');
    parts.push('scheduled checks are off');
    if (b.credits) parts.push('the last answer was paid from usage credits');
  }
  return { options: BACKENDS.map((o) => ({ ...o, on: o.value === id })), line: parts.join(' · '), switchTo: (b && b.failed && b.failed.switchTo) || null };
}

function tookText(ms) {
  return ms < 60000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 6000) / 10} min`;
}

function outcomesText(c) {
  const why = Object.entries(c.unanswered || {});
  const unanswered = why.reduce((n, [, x]) => n + x, 0);
  return [
    `${c.asked} asked`, `${c.inTime} answered in time`, `${c.late} answered late`,
    `${unanswered} unanswered${why.length ? ` (${why.map(([k, n]) => `${k} ${n}`).join(', ')})` : ''}`,
    `${c.withdrawn} withdrawn`, `${c.unknown} unknown outcome`, `${c.open} still open`,
    ...(Number.isFinite(c.medianMs) ? [`median time to an answer ${tookText(c.medianMs)}`] : []),
  ].join(' · ');
}

function questionLines(questions) {
  return [['Last 24 hours', 'day'], ['Last 7 days', 'week']].flatMap(([label, key]) => {
    const span = questions && questions[key];
    return span ? [`${label}: ${outcomesText(span.all)}`, ...Object.entries(span.teams || {}).map(([team, c]) => `${label}, ${team}: ${outcomesText(c)}`)] : [];
  });
}

function floorLines(f, dateOf) {
  if (!f) return [];
  const within = `answered within ${f.withinMs / 60000} minutes`;
  const count = (c) => `${c.dispatched} sent · ${c.settled} settled · ${c.timely} ${within}`;
  return [
    `First ${f.of}: ${count(f)} (${f.inTurn} in turn, ${f.late} late)`,
    ...Object.entries(f.teams || {}).map(([team, c]) => `First ${f.of}, ${team}: ${count(c)}`),
    ...(f.steppedDown ? [`Set back to Dry on ${dateOf(f.steppedDown.at)}: ${f.steppedDown.timely} of ${f.of} ${within}.`] : []),
  ];
}

function fullDate(iso) {
  return dayClock(iso, new Date(0));
}

function askingView(state, { dateOf = fullDate } = {}) {
  const a = (state && state.asking) || null;
  if (!a) return { hidden: true, options: [], teams: [], teamsLine: '', status: '', counts: [], floor: [], fixed: [] };
  const { limits, mode, why } = a;
  const listed = [...new Set(a.teams || [])];
  const known = a.localKnown === true;
  const local = known ? a.local : [];
  const unloaded = known ? listed.filter((name) => (a.unloaded || []).includes(name)) : [];
  const rule = a.floor || a.floorRule;
  const unread = why === 'no-team' && listed.length > 0 && (!known || unloaded.length > 0);
  return {
    hidden: state.enabled !== true,
    options: ASKING.map((o) => ({ ...o, tip: o.value === 'on' && limits ? `${o.tip} At most ${limits.perTeam} in 24 hours to the lead of one team and ${limits.perDay} in all.` : o.tip, on: o.value === mode })),
    teams: known
      ? [...local.map((name) => ({ name, on: listed.includes(name), stale: false, disabled: false })), ...listed.filter((name) => !local.includes(name)).map((name) => ({ name, on: false, stale: true, disabled: false, ...(unloaded.includes(name) ? { unread: true } : {}) }))]
      : listed.map((name) => ({ name, on: true, stale: false, disabled: true })),
    teamsLine: known ? unloadedText(unloaded) : TEAMS_UNREAD,
    status: mode !== 'on' ? '' : unread ? `On, but not sending: ${known ? 'no ticked team could be read' : 'the teams could not be read'}` : why === null ? 'Sending' : ASKING_WHY[why] || `On, but not sending: ${why}`,
    counts: mode === 'off' ? [] : questionLines(state.questions),
    floor: mode === 'off' ? [] : floorLines(a.floor, dateOf),
    fixed: [
      ...(rule ? [`If fewer than ${rule.need} of the first ${rule.of} questions are answered within ${rule.withinMs / 60000} minutes, Clodex sets this back to Dry by itself and tells you in your inbox.`] : []),
      ...ASKING_NOTES,
    ],
  };
}

function askingTeamsWith(state, name, on) {
  const a = (state && state.asking) || null;
  if (!a || a.localKnown !== true) return null;
  const kept = [...new Set(a.teams)].filter((t) => (a.local.includes(t) || (a.unloaded || []).includes(t)) && t !== name);
  return on && a.local.includes(name) ? [...kept, name] : kept;
}

function settingsSummary(state, { web = false } = {}) {
  const s = state || {};
  const chosen = (view) => (view.find((o) => o.on) || {}).label;
  const acting = chosen(actingView(s.acting));
  return [
    acting && `Acting ${acting.toLowerCase()}`,
    !web && s.asking && (s.asking.mode === 'on' || s.asking.mode === 'dry') && `Asking ${s.asking.mode}`,
    s.models && chosen(operatorModelView(s.models).options),
    !web && s.backend && chosen(backendView(s).options),
  ].filter(Boolean).join(' · ');
}

function threadOptions(state) {
  const out = [{ value: FRONT, label: 'General assistant' }];
  for (const s of (state && Array.isArray(state.scopes) ? state.scopes : [])) {
    if (s.scope.toLowerCase() === FRONT) continue;
    out.push({ value: s.scope, label: `@${s.scope}` });
    for (const slug of (Array.isArray(s.slugs) ? s.slugs : [])) out.push({ value: `${s.scope}/${slug}`, label: `@${s.scope}/${slug}` });
  }
  for (const id of (state && Array.isArray(state.members) ? state.members : [])) {
    if (id.toLowerCase() !== FRONT && !out.some((o) => o.value === id)) out.push({ value: id, label: `@${id}` });
  }
  const current = state && state.current;
  if (current && !out.some((o) => o.value === current)) out.push({ value: current, label: `@${current}` });
  return out;
}

function workingMembers(state) {
  const pool = state && Array.isArray(state.pool) ? state.pool : [];
  return pool.filter((r) => r && r.state === 'working').map((r) => r.member);
}

function workingMarks(state, sending = false) {
  const names = workingMembers(state);
  if (names.length) return names.map((m) => `@${m} working…`);
  return sending ? ['Working…'] : [];
}

function needsText(state) {
  if (!state) return '';
  if (state.enabled === false) return state.configFault ? `The Assistant is off: ${state.configFault}` : 'The Assistant is disabled.';
  if (state.backend && state.backend.failed && state.needs !== 'socket-path') return state.backend.failed.text;
  if (state.needs) return `The Assistant needs: ${NEEDS[state.needs] || state.needs}`;
  return '';
}

function digestCard(digest, activity, ctx = {}) {
  const teams = digest && Array.isArray(digest.teams) ? digest.teams : [];
  const since = digest && digest.since;
  const lines = teams.map((t) => `${t.team}${t.node ? `@${t.node}` : ''}: ${t.open || 0} open · ${t.waiting || 0} waiting on you · ${t.events || 0} events · ${t.acted || 0} acted · ${t.held || 0} held`);
  const recent = (activity || []).filter((e) => !since || !e.at || e.at >= since);
  const c = { ...contextOf(activity || []), ...ctx };
  const reported = recent.filter((e) => e.kind === 'act' && e.disposition === 'reports').map((e) => rowOf(e, c));
  const held = recent.filter((e) => e.kind === 'held' && (!e.state || e.state === 'open')).map((e) => rowOf(e, c));
  return { hidden: !lines.length && !reported.length && !held.length, lines, reported, held };
}

function applyPatch(list, p) {
  const i = list.findIndex((e) => e && e.id === p.patch);
  if (i < 0) return false;
  const { patch, ...fields } = p;
  list[i] = { ...list[i], ...fields };
  return true;
}

function settleClaim(list, e) {
  const i = list.findIndex((x) => x && x.kind === 'act' && x.op === e.op && x.state === 'pending');
  if (i < 0) return false;
  list[i] = { ...list[i], ...e, ...(list[i].id ? { id: list[i].id } : {}) };
  return true;
}

function proposalText(p) {
  return p.from ? `Proposal: move team ${p.team} from ${p.from} to ${p.to}` : `Proposal: add team ${p.team} to ${p.to}`;
}

const REVIEW_WORDS = { nothing: 'nothing for you', posted: 'wrote to you', deferred: 'put off, you were talking to it', failed: 'failed' };

function reviewText(rv, timeOf) {
  return rv && rv.at ? `last review ${timeOf(rv.at)}: ${REVIEW_WORDS[rv.outcome] || rv.outcome}` : 'no review yet';
}

const ACT_WORDS = { message_lead: 'can message the lead', request_status: 'can ask for status', answer_permission: 'can answer permission requests' };
const OLDER_TEXT = 'read only: that machine runs an older Clodex';
const REFUSED_TEXT = 'read only: that machine refused this connection\'s token (for example a connection set up for test runs only). Updating it will not help.';
const MISFIT_TEXT = 'not used: the client token does not fit this connection';

function allowsText(s, timeOf) {
  if (!s.client) return s.misfit ? MISFIT_TEXT : s.refused ? REFUSED_TEXT : s.older ? OLDER_TEXT : 'access not read yet';
  const link = s.unencrypted ? ' · the link is not encrypted' : '';
  if (!Array.isArray(s.allows)) return `access not read yet${link}`;
  const seen = s.observedAt ? timeOf(s.observedAt) : '';
  if (s.revoked) return `that machine no longer accepts the Assistant${seen ? ` (as of ${seen})` : ''}${link}`;
  if (!s.allows.length) return `not allowed by that machine${seen ? ` (as of ${seen})` : ''}${link}`;
  const acts = s.allows.filter((v) => ACT_WORDS[v]).map((v) => ACT_WORDS[v]);
  return `${acts.length ? acts.join(', ') : 'read only on that machine'}${seen ? ` (as of ${seen})` : ''}${link}`;
}

function peerTeamText(s, timeOf) {
  const state = s.stale ? 'this peer changed: remove and assign it again' : s.replaced ? 'the team was replaced on that machine by a new team of the same name: remove it and add the team again' : s.online ? 'connected' : 'not connected';
  return `${s.team} on ${s.peer} · ${state} · ${allowsText(s, timeOf)}`;
}

function peerText(p) {
  const state = p.online ? 'connected' : 'not connected';
  const access = p.client ? (p.revoked ? ' · that machine no longer accepts the Assistant' : p.misfit ? ` · ${MISFIT_TEXT}` : ' · limited by a client token')
    : p.unscoped ? ' · the Assistant acts over this connection' : p.refused ? ` · ${REFUSED_TEXT}` : p.older ? ` · ${OLDER_TEXT}` : '';
  return `${p.label}: ${state}${access}${p.unencrypted ? ' · the link is not encrypted' : ''}`;
}

function membersModel(r, reviews = {}, timeOf = localTime) {
  if (!r || r.ok === false) return { refusal: refusalText(r || { code: 'error' }), members: [], unassigned: [], proposals: [] };
  return {
    rev: r.rev,
    front: (r.peers || []).length ? 'The general assistant reads every team, assigned or not, and every team on a peer that is assigned to a member.' : 'The general assistant reads every team, assigned or not.',
    frontReview: `General assistant: ${reviewText(reviews.front, timeOf)}`,
    members: (r.members || []).map((m) => ({
      id: m.id,
      title: `${m.label}${m.label !== m.id ? ` (${m.id})` : ''} · ${m.state}`,
      teams: m.sources.filter((s) => !s.peer).map((s) => ({ key: s.key, text: s.live ? s.team : `${s.team} (gone)` })),
      peerTeams: m.sources.filter((s) => s.peer).map((s) => ({ key: s.key, text: peerTeamText(s, timeOf) })),
      none: m.sources.length ? '' : 'no team: records only',
      review: reviewText(reviews[m.id], timeOf),
    })),
    unassigned: (r.unassigned || []).map((u) => u.team),
    peers: (r.peers || []).map((p) => ({ id: p.id, label: p.label, client: p.client, text: peerText(p) })),
    peerUnassigned: (r.peerUnassigned || []).map((u) => ({ key: u.key, node: u.node, team: u.team, peer: u.peer, text: `${u.team} on ${u.peer}${u.client ? ` (${allowsText(u, timeOf)})` : ''}`, access: allowsText(u, timeOf) })),
    proposals: (r.proposals || []).map((p) => ({ id: p.id, rev: p.rev, change: p.change, text: proposalText(p), stale: !!p.stale })),
  };
}

function localTime(iso, now = new Date()) {
  return dayClock(iso, now);
}

function entriesOf(r) {
  return r && Array.isArray(r.entries) ? r.entries : [];
}

function mountAssistantConsole({ api, doc, timeOf = localTime, onShow = () => {}, onHide = () => {}, web = false } = {}) {
  if (!hasAssistantApi(api) || !doc) return null;
  const entryEl = doc.getElementById('assistant-entry');
  const root = doc.getElementById('assistant-console');
  const workRow = doc.getElementById('work-row');
  const term = doc.getElementById('terminal-container');
  if (!entryEl || !root || !workRow) return null;

  const call = (name, ...args) => (typeof api[name] === 'function'
    ? Promise.resolve().then(() => api[name](...args)).catch((err) => ({ ok: false, code: 'error', detail: String(err && err.message || err) }))
    : Promise.resolve(null));

  const el = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const button = (cls, text, onClick, tip) => {
    const b = el('button', cls, text);
    b.type = 'button';
    if (tip) b.title = tip;
    b.addEventListener('click', onClick);
    return b;
  };

  let up = false;
  let loaded = false;
  let view = 'log';
  let st = null;
  let entries = [];
  let more = false;
  let activity = [];
  let activityMore = false;
  let cardActivity = [];
  let local = [];
  const inFlight = new Set();
  let team = '';
  let digest = null;
  let unseen = 0;
  let spendBy = SPEND_BY[0][0];

  entryEl.replaceChildren();
  const entryLabel = el('span', 'assistant-entry-label', 'Assistant');
  const entryDot = el('span', 'assistant-entry-dot');
  const entryCount = el('span', 'assistant-entry-count');
  entryEl.append(entryLabel, entryDot, entryCount);
  entryEl.addEventListener('click', () => show());
  entryEl.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); show(); }
  });

  const head = el('div', 'assistant-head');
  const tabLog = button('assistant-tab', 'Conversation', () => setView('log'));
  const tabAct = button('assistant-tab', 'Activity', () => setView('activity'));
  const tabSpend = button('assistant-tab', 'Spend', () => setView('spend'));
  const tabMembers = button('assistant-tab', 'Members', () => setView('members'));
  const summary = el('span', 'assistant-summary');
  const stop = button('assistant-stop', 'Stop', () => stopShown());
  const settingsBtn = button('assistant-settings-btn', 'Settings', () => (settingsOpen ? closeSettings({ refocus: true }) : openSettings()));
  settingsBtn.ariaHasPopup = 'dialog';
  settingsBtn.ariaExpanded = 'false';
  head.append(tabLog, tabAct, tabSpend, tabMembers, summary, stop, settingsBtn);

  let settingsOpen = false;
  const rowRefusals = {};
  const settingRow = (key, cls, label, choices, below) => {
    const row = el('div', `assistant-setting ${cls}`);
    const bar = el('div', 'assistant-setting-choices');
    bar.append(...choices);
    const body = el('div', 'assistant-setting-body');
    rowRefusals[key] = el('div', 'assistant-refusal assistant-setting-refusal');
    body.append(bar, ...below, rowRefusals[key]);
    row.append(el('span', 'assistant-setting-label', label), body);
    return row;
  };
  const tipLines = (options) => options.map((o) => el('div', 'assistant-setting-desc', `${o.label}: ${o.tip}`));

  const actingButtons = ACTING.map((a) => {
    const b = button('assistant-acting-opt', a.label, () => setActing(a.value), a.tip);
    b.dataset.value = a.value;
    return b;
  });
  const acting = settingRow('acting', 'assistant-acting', 'Acting', actingButtons, tipLines(ACTING));
  const opModelButtons = OPERATOR_MODELS.map((o) => {
    const b = button('assistant-acting-opt', o.label, () => setOperatorModel(o.value), o.tip);
    b.dataset.model = o.value;
    return b;
  });
  const opModelLine = el('div', 'assistant-setting-desc assistant-opmodel-line');
  const opModel = settingRow('model', 'assistant-opmodel', 'Model for your questions', opModelButtons, [opModelLine]);
  const backendButtons = BACKENDS.map((o) => {
    const b = button('assistant-acting-opt', o.label, () => setBackend(o.value), o.tip);
    b.dataset.backend = o.value;
    return b;
  });
  const backendLine = el('div', 'assistant-setting-status assistant-backend-line');
  const backend = settingRow('backend', 'assistant-backend', 'Backend', backendButtons, [...tipLines(BACKENDS), backendLine]);
  const askingButtons = ASKING.map((o) => {
    const b = button('assistant-acting-opt', o.label, () => setAsking(o.value), o.tip);
    b.dataset.asking = o.value;
    return b;
  });
  const askingTips = el('div', 'assistant-asking-tips');
  const askingLine = el('div', 'assistant-setting-status assistant-asking-line');
  const askingTeams = el('div', 'assistant-asking-teams');
  const askingTeamsLine = el('div', 'assistant-setting-status assistant-asking-teams-line');
  const askingCounts = el('div', 'assistant-asking-counts');
  const askingFixed = el('div', 'assistant-asking-fixed');
  const asking = settingRow('asking', 'assistant-asking', 'Ask leads by itself', askingButtons, [askingTips, askingLine, askingTeams, askingTeamsLine, askingCounts, askingFixed]);
  const phoneBox = el('input', 'assistant-phone-box');
  phoneBox.type = 'checkbox';
  phoneBox.ariaLabel = PHONE_LABEL;
  phoneBox.addEventListener('change', () => setPhone(phoneBox.checked === true));
  const phoneState = el('span', 'assistant-phone-state');
  const phoneChoice = el('label', 'assistant-phone-choice');
  phoneChoice.append(phoneBox, phoneState);
  const phone = settingRow('phone', 'assistant-phone', PHONE_LABEL, [phoneChoice], [el('div', 'assistant-setting-desc', PHONE_TIP)]);
  const settings = el('div', 'assistant-settings');
  settings.role = 'dialog';
  settings.ariaLabel = 'Assistant settings';
  settings.tabIndex = -1;
  settings.hidden = true;
  const offAsk = button('assistant-action assistant-off-ask', 'Turn off the Assistant', () => askOff(true));
  const offYes = button('assistant-action assistant-off-yes', 'Turn off', () => turnOff());
  const offNo = button('assistant-action assistant-off-no', 'Keep it on', () => askOff(false));
  const offText = el('div', 'assistant-setting-status assistant-off-text', OFF_CONFIRM);
  const offRow = settingRow('off', 'assistant-off', 'Turn off', [offAsk, offYes, offNo], [offText]);
  settings.append(acting, ...(web ? [] : [asking]), opModel, ...(web ? [] : [backend]), phone, ...(web ? [] : [offRow]));

  const needs = el('div', 'assistant-needs');
  const needsMsg = el('span', 'assistant-needs-text');
  const enable = button('assistant-enable', 'Enable', () => call('opAssistantSetConfig', { enabled: true }).then(() => Promise.all([refreshState(), loadLog()])));
  const toApi = button('assistant-enable assistant-switch', 'Switch to API account', () => setBackend(backendView(st).switchTo));
  toApi.hidden = true;
  needs.append(needsMsg, enable, ...(web ? [] : [toApi]));

  const card = el('div', 'assistant-card');
  const logView = el('div', 'assistant-log');
  const earlier = button('assistant-more', 'Earlier', () => loadEarlier());
  const logList = el('div', 'assistant-list');
  logView.append(earlier, logList);

  const actView = el('div', 'assistant-activity');
  const teamSel = el('select', 'assistant-team');
  teamSel.addEventListener('change', () => { team = teamSel.value; loadActivity(false); });
  const actList = el('div', 'assistant-list');
  const older = button('assistant-more', 'Older', () => loadActivity(true));
  actView.append(teamSel, actList, older);

  const spendView = el('div', 'assistant-spend');
  const bySel = el('select', 'assistant-spend-by');
  bySel.replaceChildren(...SPEND_BY.map(([v, label]) => {
    const op = el('option', '', label);
    op.value = v;
    return op;
  }));
  bySel.value = spendBy;
  bySel.addEventListener('change', () => { spendBy = bySel.value; loadSpend(); });
  const spendBody = el('div', 'assistant-spend-body');
  spendView.append(bySel, spendBody);

  const membersView = el('div', 'assistant-spend assistant-members');
  let membersData = null;

  const composer = el('div', 'assistant-composer');
  const threadSel = el('select', 'assistant-thread');
  threadSel.addEventListener('change', () => chooseTopic(threadSel.value));
  const input = el('textarea', 'assistant-input');
  input.placeholder = 'Ask the Assistant';
  const refusal = el('div', 'assistant-refusal');
  composer.append(threadSel, input, refusal);
  input.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' || ev.shiftKey || ev.isComposing) return;
    ev.preventDefault();
    send();
  });

  const cost = el('div', 'assistant-cost');
  root.replaceChildren(head, settings, needs,card, logView, actView, spendView, membersView, composer, cost);

  function send() {
    const text = input.value.trim();
    if (!text) return Promise.resolve(null);
    input.value = '';
    refusal.textContent = '';
    local = local.filter((p) => p.state !== 'error');
    const row = { text, state: 'pending', at: new Date().toISOString(), id: null };
    local.push(row);
    const out = dispatch(row);
    paintLog();
    scrollToEnd();
    return out;
  }

  function dispatch(row) {
    inFlight.add(row);
    return call('opAssistantSend', { text: row.text }).then((r) => {
      inFlight.delete(row);
      if (r && r.ok) settle(row, r.id);
      else fail(row, r);
      paintLog();
      return r;
    });
  }

  function settle(row, id) {
    if (!local.includes(row)) return;
    if (id && !entries.some((x) => x && x.id === id)) row.id = id;
    else local = local.filter((p) => p !== row);
  }

  function fail(row, r) {
    row.state = 'error';
    row.reason = refusalText(r);
    refusal.textContent = row.reason;
    if (!input.value.trim()) input.value = row.text;
  }

  function stopShown() {
    const shown = threadSel.value || (st && st.current) || null;
    const working = workingMembers(st);
    return stopMember(working.includes(shown) ? shown : null);
  }

  function stopMember(member) {
    return call('opAssistantAbort', { member }).then(refreshState);
  }

  function scrollToEnd() {
    if (Number.isFinite(logView.scrollHeight)) logView.scrollTop = logView.scrollHeight;
  }

  function matchLocal(e) {
    if (!e || e.kind !== 'operator') return;
    const i = local.findIndex((p) => p.state === 'pending' && (p.id ? p.id === e.id : p.text === e.text));
    if (i >= 0) local.splice(i, 1);
  }

  function clearRowRefusals() {
    for (const line of Object.values(rowRefusals)) line.textContent = '';
  }

  function applySetting(key, name, patch) {
    return call('opAssistantSetConfig', patch).then((r) => {
      const why = r && r.ok === false ? (r.problems || []).join('; ') || refusalText(r) : '';
      const text = !why ? '' : r.code === 'off-unsaved' ? `${name}: ${r.detail}` : `${name} not changed: ${why}`;
      clearRowRefusals();
      refusal.textContent = settingsOpen ? '' : text;
      if (settingsOpen) rowRefusals[key].textContent = text;
      return refreshState();
    });
  }

  const setActing = (value) => applySetting('acting', 'Acting', { acting: value });
  const setPhone = (on) => applySetting('phone', 'Phone setting', { phone: on });
  const setOperatorModel = (value) => applySetting('model', 'Model', { operatorModel: value });
  const setBackend = (value) => applySetting('backend', 'Backend', { backend: value });
  const setAsking = (value) => applySetting('asking', 'Asking leads', { asking: value });

  let teamWrites = Promise.resolve();
  function setAskingTeam(name, on) {
    const run = teamWrites.then(() => {
      const teams = askingTeamsWith(st, name, on);
      return teams ? applySetting('asking', 'Teams', { askingTeams: teams }) : paintState();
    });
    teamWrites = run.catch(() => {});
    return run;
  }

  function chooseTopic(topic) {
    return call('opAssistantSetCurrent', topic).then((r) => {
      refusal.textContent = r && r.ok === false ? `Topic not changed: ${r.detail || refusalText(r)}` : '';
      return refreshState();
    });
  }

  function paintOff(asking) {
    offAsk.hidden = asking;
    for (const n of [offText, offYes, offNo]) n.hidden = !asking;
  }

  function askOff(asking) {
    paintOff(asking);
    (asking ? offNo : offAsk).focus();
  }

  function turnOff() {
    paintOff(false);
    return applySetting('off', 'Assistant', { enabled: false });
  }

  function paintSettings() {
    paintOff(false);
    settings.hidden = !settingsOpen;
    settingsBtn.ariaExpanded = String(settingsOpen);
    settingsBtn.classList.toggle('on', settingsOpen);
  }

  function openSettings() {
    show();
    if (!settingsOpen) clearRowRefusals();
    settingsOpen = !(st && st.enabled === false);
    paintSettings();
    if (settingsOpen) settings.focus();
  }

  function closeSettings({ refocus = false } = {}) {
    if (!settingsOpen) return;
    settingsOpen = false;
    paintSettings();
    if (refocus) settingsBtn.focus();
  }

  doc.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') closeSettings({ refocus: true });
  });
  doc.addEventListener('mousedown', (ev) => {
    if (!settingsOpen || settings.contains(ev.target) || settingsBtn.contains(ev.target)) return;
    closeSettings({ refocus: true });
    doc.addEventListener('mouseup', () => {
      if (up && doc.activeElement === doc.body) settingsBtn.focus();
    }, { once: true });
  });

  function compose(text) {
    input.value = text;
    setView('log');
    if (typeof input.focus === 'function') input.focus();
  }

  function runAction(a) {
    if (a.do === 'compose') return compose(a.text);
    if (a.do === 'resolve') {
      return call('opAssistantResolveHeld', a.id, { how: a.how }).then((r) => {
        if (r && r.ok === false) refusal.textContent = refusalText(r);
        return loadActivity(false);
      });
    }
    return null;
  }

  function renderRow(row) {
    const n = el('div', `assistant-row kind-${row.kind}${row.cls ? ` ${row.cls}` : ''}${row.dim ? ' dim' : ''}`);
    const body = row.kind === 'operator' ? el('div', 'assistant-row-body') : n;
    if (body !== n) n.append(operatorBadge(), body);
    const h = el('div', 'assistant-row-head');
    h.append(el('span', 'assistant-time', row.time), el('span', 'assistant-chip', row.chip));
    if (row.head) h.append(el('span', 'assistant-row-what', row.head));
    body.append(h, el('div', 'assistant-row-text', row.text));
    for (const l of row.lines) body.append(el('div', `assistant-line ${l.cls}`, l.text));
    if (row.actions.length) {
      const bar = el('div', 'assistant-actions');
      for (const a of row.actions) bar.append(button('assistant-action', a.label, () => runAction(a)));
      body.append(bar);
    }
    return n;
  }

  function operatorBadge() {
    const badge = el('span', 'tr-sender tr-sender-operator');
    badge.title = 'You';
    badge.append(el('span', 'tr-sender-glyph', OPERATOR_GLYPH));
    return badge;
  }

  function localRow(p) {
    const text = p.state === 'error' ? `not sent: ${p.reason}` : LOCAL_LINES[p.state];
    return renderRow({
      id: null, kind: 'operator', time: timeOf(p.at), chip: 'you', text: p.text,
      lines: [line(p.state, text)], actions: [], dim: false, cls: p.state === 'error' ? 'local refused' : `local ${p.state}`,
    });
  }

  function paintEntry() {
    entryCount.textContent = unseen ? String(unseen) : '';
    entryCount.hidden = !unseen;
    entryDot.hidden = !(st && st.proc === 'busy');
    entryEl.hidden = !!st && typeof st.enabled !== 'boolean';
    entryEl.classList.toggle('active', up);
  }

  function paintViews() {
    const off = !!st && st.enabled === false;
    head.hidden = off;
    composer.hidden = off;
    cost.hidden = off;
    if (off) {
      card.hidden = true;
      closeSettings();
    }
    logView.hidden = off || view !== 'log';
    actView.hidden = off || view !== 'activity';
    spendView.hidden = off || view !== 'spend';
    membersView.hidden = off || view !== 'members';
  }

  let askingRows = '';
  const askingBoxes = new Map();
  function askingTeamRow(t) {
    if (t.stale) {
      const row = el('div', 'assistant-asking-team assistant-asking-stale');
      row.append(el('span', '', `${t.name}: ${t.unread ? 'could not be read' : 'no longer a team on this Clodex'}`), button('assistant-action', 'Remove', () => setAskingTeam(t.name, false)));
      return row;
    }
    const row = el('label', 'assistant-asking-team');
    const box = el('input', 'assistant-asking-box');
    box.type = 'checkbox';
    box.addEventListener('change', () => setAskingTeam(t.name, box.checked === true));
    askingBoxes.set(t.name, box);
    row.append(box, el('span', '', t.name));
    return row;
  }

  function paintAsking(s) {
    const v = askingView(s);
    const lines = (cls, texts) => texts.map((t) => el('div', cls, t));
    asking.hidden = v.hidden;
    for (const b of askingButtons) b.classList.toggle('on', v.options.some((o) => o.on && o.value === b.dataset.asking));
    askingTips.replaceChildren(...lines('assistant-setting-desc', v.options.map((o) => `${o.label}: ${o.tip}`)));
    askingLine.textContent = v.status;
    askingTeamsLine.textContent = v.teamsLine;
    askingCounts.replaceChildren(...lines('assistant-setting-status', [...v.counts, ...v.floor]));
    askingFixed.replaceChildren(...lines('assistant-setting-desc', v.fixed));
    const rows = JSON.stringify(v.teams.map((t) => [t.name, t.stale, t.unread]));
    if (rows !== askingRows) {
      askingRows = rows;
      askingBoxes.clear();
      askingTeams.replaceChildren(...v.teams.map(askingTeamRow));
    }
    for (const t of v.teams) if (!t.stale) Object.assign(askingBoxes.get(t.name), { checked: t.on, disabled: t.disabled });
  }

  function paintState() {
    const s = st || {};
    paintViews();
    const msg = needsText(s);
    needsMsg.textContent = msg;
    needs.hidden = !msg;
    enable.hidden = s.enabled !== false;
    for (const b of actingButtons) b.classList.toggle('on', b.dataset.value === s.acting);
    summary.textContent = settingsSummary(s, { web });
    summary.title = summary.textContent;
    phoneBox.checked = s.phone === true;
    phoneState.textContent = s.phone === true ? 'On' : 'Off';
    phone.hidden = s.enabled !== true;
    offRow.hidden = s.enabled !== true;
    const mv = operatorModelView(s.models);
    for (const b of opModelButtons) b.classList.toggle('on', mv.options.some((o) => o.on && o.value === b.dataset.model));
    opModelLine.textContent = mv.line;
    opModel.hidden = s.enabled !== true || !s.models;
    const bv = backendView(s);
    for (const b of backendButtons) b.classList.toggle('on', bv.options.some((o) => o.on && o.value === b.dataset.backend));
    backendLine.textContent = [bv.line, s.backend && s.backend.failed && s.backend.failed.text].filter(Boolean).join(' · ');
    backend.hidden = s.enabled !== true || !s.backend;
    paintAsking(s);
    toApi.hidden = s.enabled !== true || !bv.switchTo;
    stop.hidden = s.proc !== 'busy';
    const opts = threadOptions(s);
    threadSel.replaceChildren(...opts.map((o) => {
      const op = el('option', '', o.label);
      op.value = o.value;
      return op;
    }));
    threadSel.value = s.current || '';
    cost.textContent = costLine(s);
    paintEntry();
  }

  function paintLog() {
    earlier.hidden = !more;
    const marks = workingMarks(st, inFlight.size > 0);
    const working = workingMembers(st);
    const tail = marks.map((t, i) => {
      if (!working[i]) return el('div', 'assistant-row assistant-working', t);
      const row = el('div', 'assistant-row assistant-working');
      row.append(el('span', 'assistant-working-text', t), button('assistant-stop-member', 'Stop', () => stopMember(working[i])));
      return row;
    });
    logList.replaceChildren(...rowsOf(entries.filter((e) => !e || e.kind !== 'review'), { timeOf }).map(renderRow), ...local.map(localRow), ...tail);
  }

  function paintActivity() {
    older.hidden = !activityMore;
    const teams = new Set();
    for (const s of (st && st.scopes) || []) teams.add(s.scope);
    for (const t of (digest && digest.teams) || []) teams.add(t.team);
    const opts = [['', 'All teams'], ...[...teams].sort().map((t) => [t, t])];
    teamSel.replaceChildren(...opts.map(([v, label]) => {
      const op = el('option', '', label);
      op.value = v;
      return op;
    }));
    teamSel.value = team;
    actList.replaceChildren(...rowsOf(activity, { timeOf }).map(renderRow));
  }

  function paintCard() {
    const c = digestCard(digest, cardActivity, { timeOf });
    card.hidden = c.hidden || (!!st && st.enabled === false);
    if (c.hidden) { card.replaceChildren(); return; }
    card.replaceChildren(
      el('div', 'assistant-card-title', 'While you were away'),
      ...c.lines.map((t) => el('div', 'assistant-line', t)),
      ...c.reported.map(renderRow),
      ...c.held.map(renderRow),
    );
  }

  function setView(v) {
    view = v;
    paintViews();
    tabLog.classList.toggle('on', v === 'log');
    tabAct.classList.toggle('on', v === 'activity');
    tabSpend.classList.toggle('on', v === 'spend');
    tabMembers.classList.toggle('on', v === 'members');
    if (v === 'activity') loadActivity(false);
    if (v === 'spend') loadSpend();
    if (v === 'members') loadMembers();
  }

  function refreshState() {
    return call('opAssistantState').then((s) => { st = s || {}; paintState(); paintLog(); });
  }

  function loadLog() {
    return call('opAssistantLog', { limit: LOG_PAGE }).then((r) => { entries = entriesOf(r); more = !!(r && r.more); paintLog(); });
  }

  function loadEarlier() {
    const first = entries.find((e) => e && e.id);
    if (!first) return Promise.resolve();
    return call('opAssistantLog', { before: first.id, limit: LOG_PAGE }).then((r) => {
      entries = [...entriesOf(r), ...entries];
      more = !!(r && r.more);
      paintLog();
    });
  }

  function loadActivity(page) {
    const last = page ? activity[activity.length - 1] : null;
    const q = { limit: LOG_PAGE };
    if (last && last.id) q.before = last.id;
    if (team) q.team = team;
    return call('opAssistantActivity', q).then((r) => {
      activity = page ? [...activity, ...entriesOf(r)] : entriesOf(r);
      activityMore = !!(r && r.more);
      paintActivity();
      if (team && !page) return loadCardActivity();
      if (!page) cardActivity = activity;
      paintCard();
      return null;
    });
  }

  function paintSpend(r) {
    const t = spendTable(r);
    if (!t.rows.length) { spendBody.replaceChildren(el('div', 'assistant-line', t.refusal || t.empty)); return; }
    const tr = (cls, cells, tag = 'td') => {
      const n = el('tr', cls);
      n.append(...cells.map((c) => el(tag, '', c)));
      return n;
    };
    const table = el('table', 'assistant-spend-table');
    table.append(
      tr('', ['Group', 'Basis', 'Turns', 'Median requests', 'USD'], 'th'),
      ...t.rows.map((x) => tr('', [x.group, BASIS_LABEL[x.basis], String(x.turns), String(x.requests), pricedText(x)])),
      ...t.totals.map((x) => tr('total', ['Total', BASIS_LABEL[x.basis], String(x.turns), '', pricedText(x)])),
    );
    spendBody.replaceChildren(table);
  }

  function loadSpend() {
    const by = spendBy;
    return call('opAssistantCompare', { by }).then((r) => { if (by === spendBy) paintSpend(r); });
  }

  function loadMembers() {
    return call('opAssistantMembers').then((r) => { membersData = membersModel(r, (st && st.reviews) || {}, timeOf); paintMembers(); });
  }

  function applyMember(change, proposal) {
    const m = membersData || {};
    const q = proposal ? { rev: proposal.rev, change: proposal.change, proposal: proposal.id } : { rev: m.rev, change };
    return call('opAssistantMembersApply', q).then((r) => {
      if (r && r.ok === false && proposal) proposal.stale = r.code === 'stale' || proposal.stale;
      return loadMembers().then(() => {
        if (r && r.ok === false) membersView.append(el('div', 'assistant-line assistant-refusal', r.code === 'stale' ? 'The table changed: refresh and try again.' : refusalText(r)));
        return r;
      });
    });
  }

  function picker(values, first) {
    const s = el('select', 'assistant-team');
    s.replaceChildren(...[first, ...values].filter((v) => v !== null).map((v) => { const op = el('option', '', v); op.value = v; return op; }));
    if (values.length) s.value = values[0];
    return s;
  }

  function memberBlock(m, all) {
    const box = el('div', 'assistant-row');
    box.append(el('div', 'assistant-row-text', m.title), el('div', 'assistant-line', m.review));
    if (m.none) box.append(el('div', 'assistant-line', m.none));
    for (const t of m.teams) {
      const line = el('div', 'assistant-line', t.text);
      const to = picker(all.filter((id) => id !== m.id), null);
      line.append(
        button('assistant-more', 'Remove', () => applyMember({ kind: 'remove-source', id: m.id, key: t.key })),
        to,
        button('assistant-more', 'Move', () => (to.value ? applyMember({ kind: 'move-source', key: t.key, from: m.id, to: to.value }) : null)),
      );
      box.append(line);
    }
    for (const t of m.peerTeams) {
      const line = el('div', 'assistant-line assistant-peer-team', t.text);
      line.append(button('assistant-more', 'Remove', () => applyMember({ kind: 'remove-source', id: m.id, key: t.key })));
      box.append(line);
    }
    const choices = [
      ...membersData.unassigned.map((team) => ({ value: `local:${team}`, text: team, change: { kind: 'add-source', id: m.id, team } })),
      ...membersData.peerUnassigned.map((u) => ({ value: `peer:${u.key}`, text: `${u.team} on ${u.peer}, ${u.access}`, change: { kind: 'add-source', id: m.id, team: u.team, peer: u.node } })),
    ];
    const add = el('select', 'assistant-team');
    add.replaceChildren(...choices.map((c) => { const op = el('option', '', c.text); op.value = c.value; return op; }));
    if (choices.length) add.value = choices[0].value;
    const label = el('input', 'assistant-team');
    label.placeholder = 'label';
    box.append(
      add,
      button('assistant-more', 'Add team', () => {
        const c = choices.find((x) => x.value === add.value);
        return c ? applyMember(c.change) : null;
      }),
      label,
      button('assistant-more', 'Rename', () => (label.value.trim() ? applyMember({ kind: 'rename-label', id: m.id, label: label.value.trim() }) : null)),
      button('assistant-more', 'Remove member', () => applyMember({ kind: 'remove-member', id: m.id })),
    );
    return box;
  }

  function afterNodeCall(r) {
    return loadMembers().then(() => {
      if (r && r.ok === false) membersView.append(el('div', 'assistant-line assistant-refusal', refusalText(r)));
      return r;
    });
  }

  function nodeAccess(p) {
    const line = el('div', 'assistant-line assistant-node-access', `${p.label}: `);
    if (p.client) {
      line.append(button('assistant-more', 'Remove client token', () => call('opAssistantNodeDisconnect', { node: p.id }).then(afterNodeCall)));
      return line;
    }
    const box = el('span', 'assistant-node-limit');
    box.append(button('assistant-more', 'Limit with a client token…', () => {
      const input = el('input', 'assistant-team assistant-node-token');
      input.type = 'password';
      input.placeholder = 'client token from that machine';
      box.replaceChildren(input, button('assistant-more', 'Connect…', () => {
        const token = String(input.value || '').trim();
        input.value = '';
        return token ? call('opAssistantNodeConnect', { node: p.id, token }).then(afterNodeCall) : null;
      }));
    }));
    line.append(box);
    return line;
  }

  function paintMembers() {
    const m = membersData;
    if (!m || m.refusal) { membersView.replaceChildren(el('div', 'assistant-line', m ? m.refusal : '')); return; }
    const all = m.members.map((x) => x.id);
    const proposals = m.proposals.map((p) => {
      const row = el('div', 'assistant-row');
      row.append(el('div', 'assistant-row-text', p.text));
      if (p.stale) row.append(el('div', 'assistant-line', 'The table changed since this was proposed: refresh.'), button('assistant-more', 'Refresh', () => loadMembers()));
      else row.append(button('assistant-more', 'Confirm', () => applyMember(null, p)));
      row.append(button('assistant-more', 'Dismiss', () => call('opAssistantMembersDismiss', p.id).then(loadMembers)));
      return row;
    });
    const newId = el('input', 'assistant-team');
    newId.placeholder = 'new member id';
    membersView.replaceChildren(
      el('div', 'assistant-line', m.front),
      el('div', 'assistant-line', m.frontReview),
      ...proposals,
      ...m.members.map((x) => memberBlock(x, all)),
      el('div', 'assistant-line', m.unassigned.length ? `Unassigned teams: ${m.unassigned.join(', ')}` : 'Every team is assigned.'),
      ...(m.peers.length ? [
        el('div', 'assistant-line', `Peers: ${m.peers.map((p) => p.text).join('; ')}`),
        ...m.peers.filter((p) => typeof p.client === 'boolean' && p.id).map(nodeAccess),
        el('div', 'assistant-line', m.peerUnassigned.length ? `Teams on peers, assigned to no one and read by no one: ${m.peerUnassigned.map((u) => u.text).join(', ')}` : 'No unassigned team on a peer.'),
      ] : []),
      newId,
      button('assistant-more', 'Add member', () => (newId.value.trim() ? applyMember({ kind: 'add-member', id: newId.value.trim() }) : null)),
    );
  }

  function loadCardActivity() {
    return call('opAssistantActivity', { limit: LOG_PAGE }).then((r) => { cardActivity = entriesOf(r); paintCard(); });
  }

  function loadDigest() {
    return call('opAssistantDigest').then((d) => { digest = d; paintCard(); });
  }

  function onChanged(payload) {
    const list = entriesOf(payload);
    let activityTouched = false;
    for (const e of list) {
      if (!e || typeof e !== 'object') continue;
      if (e.patch) {
        applyPatch(entries, e);
        if (applyPatch(activity, e)) activityTouched = true;
        if (applyPatch(cardActivity, e)) activityTouched = true;
        continue;
      }
      if (e.id && entries.some((x) => x && x.id === e.id)) continue;
      matchLocal(e);
      if (!e.id && e.kind === 'act' && typeof e.op === 'string' && e.state !== 'pending') {
        const lists = [entries, activity, cardActivity].filter((l) => settleClaim(l, e));
        if (lists.length) {
          if (lists.some((l) => l !== entries)) activityTouched = true;
          continue;
        }
      }
      entries.push(e);
      if (ACTIVITY_KINDS.includes(e.kind)) activityTouched = true;
      if (!up && countsTowardBadge(e)) unseen += 1;
    }
    if (up) {
      paintLog();
      if (activityTouched) {
        loadActivity(false);
        loadDigest();
      }
    }
    paintEntry();
    const members = () => { if (up && view === 'members') return loadMembers(); };
    if (payload && payload.state) refreshState().then(members, members);
    else members();
  }

  function syncWidth() {
    if (term && Number.isFinite(term.offsetWidth)) root.style.width = `${term.offsetWidth}px`;
  }

  function show() {
    if (up) return;
    up = true;
    unseen = 0;
    syncWidth();
    workRow.classList.add('assistant-up');
    paintEntry();
    if (!loaded) {
      loaded = true;
      setView('log');
      loadLog();
    } else paintLog();
    loadActivity(false);
    loadDigest();
    refreshState();
    if (typeof input.focus === 'function') input.focus();
    onShow();
  }

  function hide() {
    if (!up) return;
    up = false;
    closeSettings();
    workRow.classList.remove('assistant-up');
    paintEntry();
    onHide();
  }

  if (term && typeof globalThis.ResizeObserver === 'function') new globalThis.ResizeObserver(syncWidth).observe(term);
  if (typeof api.onOpAssistantChanged === 'function') api.onOpAssistantChanged(onChanged);
  entryEl.hidden = false;
  paintEntry();
  refreshState();

  return { show, hide, isUp: () => up, isAvailable: () => !entryEl.hidden, openSettings, onChanged, send, setActing };
}

module.exports = {
  ACTING,
  ACTIVITY_KINDS,
  hasAssistantApi,
  ageText,
  evidenceLine,
  rowOf,
  rowsOf,
  spendTable,
  countsTowardBadge,
  costLine,
  actingView,
  operatorModelView,
  backendView,
  askingTeamsWith, askingView,
  settingsSummary,
  threadOptions,
  needsText,
  workingMarks,
  digestCard,
  membersModel,
  mountAssistantConsole,
  localTime,
};
