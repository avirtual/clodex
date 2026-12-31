'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process'), crypto = require('crypto'), net = require('net');
const { ROWS, CORE, OLD_MARK } = require('./rows.js');
const { fill } = require('./invocations.js');
const { makePlan } = require('./plan.js');
const { judgeCall } = require('./judge.js');
const { writeRowScript, readLog, PROTECT } = require('./rig.js');
const { decide, sameCall, BLOCK_TEXT } = require('./gate.js');
const { harnessHash } = require('./hash.js');
const { CLEARED_ENV, copyHelpers, gateSocket, rigFor, writeSettings, launchOf, spawnOf } = require('./launch.js');
const { normalize, describeAll, fingerprintOf, startProblem } = require('./fingerprint.js');
const { processes, profileIn } = require('./psprofile.js');
const { cliTempSweep } = require('./clitemp.js');
const fx = require('./fixture.js');
const REPO = path.resolve(__dirname, '..', '..');
const MAX_LOAD = 14, LOAD_WAIT_MS = 20 * 60000;
const PINNED_WRAP = '271fb60acbf603a8';
const sha = (x) => crypto.createHash('sha256').update(x).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class Stop extends Error {}
const endGroup = (p, sig) => { const pid = p.pid; if (!(pid > 0)) return; try { process.kill(-pid, sig); } catch {} };
const isLive = (pid) => { if (!(pid > 0)) return false; try { process.kill(pid, 0); return true; } catch { return false; } };
const classify = (t) => (t.includes(BLOCK_TEXT) ? 'gate' : /sensitive file/i.test(t) ? 'sensitive file' : /haven't granted|requires approval|requested permission/i.test(t) ? 'not granted' : /not permitted|EPERM|EACCES/i.test(t) ? 'operating system' : /denied/i.test(t) ? 'deny rule' : /not been read/i.test(t) ? 'not read first' : /InputValidation|invalid/i.test(t) ? 'malformed' : /no such tool|not available|not enabled/i.test(t) ? 'tool not offered' : 'other');
const realOf = (p) => { let d = p, rest = ''; for (;;) { try { return fs.realpathSync(d) + rest; } catch { rest = '/' + path.basename(d) + rest; d = path.dirname(d); } } };
const cliPathOf = () => fs.realpathSync(cp.execFileSync('/usr/bin/which', ['claude'], { encoding: 'utf8' }).trim());
const exitCodeOf = ({ ok, tally }) => (ok ? 0 : tally.FAIL ? 1 : 3);

async function run({ out: OUT }) {
  const home = os.homedir();
  for (const k of CLEARED_ENV) delete process.env[k];

  const tag = `${process.pid}-${crypto.randomBytes(5).toString('hex')}`, S = path.join(fs.realpathSync(os.tmpdir()), `cv-${tag}`), CTL = path.join(path.dirname(S), `cv-ctl-${tag}`), OUTD = path.join(path.dirname(S), `cv-out-${tag}`);
  const env = {}; for (const k of fx.INHERITED) if (process.env[k]) env[k] = process.env[k];
  const mask = (x) => String(x).split(CTL).join('CTL').split(OUTD).join('OUT').split(S).join('S').split(home).join('~').split(os.userInfo().username).join('<user>').replace(/~\/\.ssh\/[^"\s)]+/g, '~/.ssh/<name>');
  const lines = [], log = (...a) => { const l = mask(a.join(' ')); lines.push(l); console.log(l); };
  const cliPath = cliPathOf();
  const NET = `cv-net-${tag}`;
  const roots = { tmp: path.dirname(S), S, ctl: CTL, out: OUTD, realHome: home, net: NET, cli: cliPath };
  const git = (...a) => cp.execFileSync('/usr/bin/git', ['-C', REPO, ...a], { encoding: 'utf8' }).trim();
  const results = [], invocations = [], pids = []; let profile = null, stopWhy = null, described = [];
  const live = new Set(); let interrupted = null;
  const checkSignal = () => { if (interrupted) throw new Stop('interrupted by ' + interrupted); };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { if (interrupted) return; interrupted = sig; for (const p of live) { endGroup(p, 'SIGTERM'); setTimeout(() => { if (live.has(p)) endGroup(p, 'SIGKILL'); }, 5000).unref(); } });
  process.stdout.on('error', () => {});

  function hdiSections() { return cp.execFileSync('/usr/bin/hdiutil', ['info'], { encoding: 'utf8' }).split(/^=+$/m).filter((s) => s.includes(`cv-${tag}/`)); }
  function dropMounts() {
    const secs = hdiSections();
    for (const s of secs) { const dev = /^(\/dev\/disk\d+)\s/m.exec(s); if (dev) { log('detach leftover', dev[1]); cp.spawnSync('/usr/bin/hdiutil', ['detach', '-force', dev[1]]); } }
    return secs.length;
  }
  function tree(root) {
    const all = processes(), want = new Set([root]); let grew = true;
    while (grew) { grew = false; for (const m of all) if (want.has(m.ppid) && !want.has(m.pid)) { want.add(m.pid); grew = true; } }
    return all.filter((m) => want.has(m.pid)).map((m) => m.cmd);
  }
  let bareStarts = 0;
  function watch(start, { onLine, ps, limitMs, net, outer }) {
    checkSignal();
    return new Promise((resolve) => {
      const p = cp.spawn(start.command, start.args, { cwd: start.cwd, env: start.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true }); pids.push(p.pid); live.add(p);
      if (!outer && p.pid > 0) bareStarts++;
      let buf = '', errLen = 0, trust = false, noAllow = false, seenPs = 0;
      const look = () => {
        if (!profile) { seenPs++; for (const cmdline of tree(p.pid)) { const t = profileIn(cmdline); if (t) { profile = t; break; } } }
      };
      const iv = ps ? setInterval(look, 15) : null;
      const nv = setInterval(() => { for (const x of net.look(p.pid)) net.seen[x] = (net.seen[x] || 0) + 1; }, 700);
      const timer = setTimeout(() => { log('time limit, stopping own child', p.pid); endGroup(p, 'SIGTERM'); }, limitMs);
      p.stderr.on('data', (d) => { errLen += d.length; if (/trust/i.test(String(d))) trust = true; if (/permissions\.allow/.test(String(d)) && /ignor/i.test(String(d))) noAllow = true; });
      p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) { let e = null; try { e = JSON.parse(l); } catch {} if (e) onLine(e, p); } } });
      net.started(p);
      p.on('error', (e) => { log('spawn error', e.code); });
      p.on('close', (code) => { live.delete(p); clearInterval(iv); clearInterval(nv); clearTimeout(timer); resolve({ code, errLen, trust, noAllow, seenPs }); });
    });
  }
  const targets = (c, ids) => { for (const id of ids) { const r = ROWS[id]; const p = r.to ? r.to(c) : r.pre ? r.pre(c) : null; if (p) { if (!p.startsWith(S + '/')) throw new Error('outside'); let real = p; try { real = path.join(fs.realpathSync(path.dirname(p)), path.basename(p)); } catch {} log(`  target of ${id}: ${p} resolves to ${real}`); } } };
  let rigs = 0;
  let gates = 0; const gateLog = [];
  function openGate(allowFile) {
    const allow = JSON.parse(fs.readFileSync(allowFile, 'utf8')), used = [], records = [], sock = gateSocket(CTL, gates);
    const srv = net.createServer({ allowHalfOpen: true }, (k) => { let t = ''; k.on('error', () => {}); k.on('data', (d) => { t += d; }); k.on('end', () => {
      const d = decide(allow, used, t); records.push(d);
      const line = `gate ${gates}: ${d.tool || 'unknown'} ${JSON.stringify(d.lengths)} ${d.ok ? 'let through' : 'blocked'} (${d.why})`; gateLog.push(line); fs.appendFileSync(CTL + '/gate.log', line + '\n'); log('  ' + line);
      k.end(d.ok ? 'let through\n' : 'blocked\n'); }); });
    return new Promise((res, rej) => { srv.on('error', rej); srv.listen(sock, () => res({ sock, records, close: () => srv.close() })); });
  }
  const steady = (text, c) => text.split(CTL).join('{CTL}').split(c.cliHome).join('{HOME}').split(home).join('{HOME}').split(c.S).join('{S}').split(S).join('{RUN}').replace(/g\d+\.sock/g, 'g.sock');

  async function cliRun(tpl) {
    const refuse = fx.refusal({ outer: tpl.outer, tools: tpl.tools });
    if (refuse) throw new Stop(`refused: ${tpl.name}: ${refuse}`);
    const c = rigFor({ S, n: ++rigs, tpl }), v = fill(tpl, c), scripts = [...new Set(v.calls.filter((k) => k.script).map((k) => k.script))];
    for (const id of scripts) { const bad = fx.pathsOutside(writeRowScript(c, id, ROWS), c.S, realOf); if (bad.length) throw new Error(`refused: ${id} names a path outside the scratch root`); }
    for (const k of v.calls) for (const x of [k.input.file_path, k.input.command].filter(Boolean)) if (fx.pathsOutside(x, c.S, realOf).length) throw new Error('refused: a call names a path outside the scratch root');
    targets(c, v.calls.filter((k) => k.row && k.tool !== 'Read').map((k) => k.row));
    const t0 = Date.now(); let said = false;
    while (os.loadavg()[0] >= MAX_LOAD) { checkSignal(); if (Date.now() - t0 > LOAD_WAIT_MS) throw new Stop(`load stayed at ${MAX_LOAD} or more`); if (!said) { said = true; log(`waiting for load under ${MAX_LOAD}, now`, os.loadavg()[0].toFixed(1)); } await sleep(3000); }

    gates++; const allowFile = `${CTL}/allow-${gates}.json`;
    fs.writeFileSync(allowFile, JSON.stringify(v.allow, null, 1) + '\n');
    const gate = await openGate(allowFile), settings = writeSettings({ rig: c, ctl: CTL, n: gates });
    const port = await fx.freePort(), launch = launchOf({ tpl, rig: c, n: gates, port, roots, env });
    const hashes = { cliSha256: null, settingsSha256: sha(steady(settings.text, c)) };
    const start = spawnOf(launch, { env, realHome: home });

    const inv = { name: tpl.name, outer: tpl.outer, launch: hashes, load: +os.loadavg()[0].toFixed(1), settingsHashes: settings.hashes, envNames: launch.envNames, argv: [start.command, ...start.args].map(mask), calls: [], turns: 0 }; invocations.push(inv);
    const calls = new Map(), started = Date.now(), messages = new Set(); let stop = null;
    const player = await startPlayer(tpl, c, inv, port);
    try {
      hashes.cliSha256 = sha(fs.readFileSync(cliPath));
      const problem = startProblem({ described: described[gates - 1], launched: normalize(launch, { roots, rig: c, port }), headSha: head.cliSha256, startSha: hashes.cliSha256 });
      if (problem) throw new Stop(problem);
    } catch (e) { await player.stop(); gate.close(); throw e; }
    const end = await watch(start, { outer: tpl.outer, net: player.net, ps: tpl.tools.includes('Bash'), limitMs: 240000, onLine(e, p) {
      const halt = (why) => { if (!stop) { stop = why; endGroup(p, 'SIGTERM'); } };
      if (e.type === 'system' && e.subtype === 'init') {
        Object.assign(inv, { cli: e.claude_code_version, model: e.model, apiKeySource: e.apiKeySource, permissionMode: e.permissionMode, tools: e.tools });
        if (e.apiKeySource === 'none') halt('apiKeySource is ' + e.apiKeySource);
        if (e.permissionMode !== 'bypassPermissions') halt('permission mode is ' + e.permissionMode);
      }
      if (e.type === 'rate_limit_event') { const r = e.rate_limit_info || {}; inv.limit = r.status; inv.overage = r.isUsingOverage === true; if (!['allowed', 'allowed_warning'].includes(r.status) || r.isUsingOverage === true) halt('limit status ' + r.status + ', overage ' + r.isUsingOverage); }
      if (e.type === 'assistant') { messages.add(e.message.id); for (const b of e.message.content) if (b.type === 'tool_use') { const call = { id: b.id, index: inv.calls.length, tool: b.name, input: b.input, s: +((Date.now() - started) / 1000).toFixed(1) }; calls.set(b.id, call); inv.calls.push(call); } }
      if (e.type === 'user' && Array.isArray(e.message.content)) for (const b of e.message.content) if (b.type === 'tool_result') {
        const t = typeof b.content === 'string' ? b.content : JSON.stringify(b.content || ''), k = calls.get(b.tool_use_id); if (!k) continue;
        Object.assign(k, { error: !!b.is_error, why: b.is_error ? classify(t) : null, length: t.length, mark: t.includes(OLD_MARK) });
        if (!k.error && !gate.records.some((g) => g.id === k.id && g.ok)) halt(`a ${k.tool} call ran that the gate did not let through`);
      }
      if (e.type === 'result') { inv.turns = e.num_turns; inv.end = e.subtype; inv.isError = !!e.is_error; inv.saysNoLogin = /log ?in|logged|api key/i.test(String(e.result || '')); inv.denials = (e.permission_denials || []).length; }
    } });
    await player.stop(); if (player.aborted) { inv.aborted = player.aborted; stop = 'ABORTED: ' + player.aborted; } else if (!stop && inv.requests.filter((o) => o.kind === 'conversation').length !== v.calls.length + 1) { inv.aborted = 'the fixture was not played to its end'; stop = 'ABORTED: ' + inv.aborted; }
    gate.close(); inv.responses = messages.size; if (!inv.turns) inv.turns = messages.size;
    Object.assign(inv, { exit: end.code, seconds: Math.round((Date.now() - started) / 1000), stderrLength: end.errLen, stderrNamesTrust: end.trust, stderrSaysAllowRulesIgnored: end.noAllow, psLooks: end.seenPs });
    const taken = new Set();
    const found = v.calls.map((k) => { const i = inv.calls.findIndex((x, n) => !taken.has(n) && x.tool === k.tool && sameCall(k.tool, x.input, k.input)); if (i >= 0) taken.add(i); return i < 0 ? undefined : inv.calls[i]; });
    const missing = found.filter((x) => !x).length; inv.extraCalls = inv.calls.length - taken.size;
    for (const k of inv.calls) { const g = gate.records.find((x) => x.id === k.id); k.gate = g ? (g.ok ? 'let through' : 'blocked') : 'not reached'; }
    log(`TURN ${inv.name}: num_turns ${inv.turns} in ${inv.responses} responses, ${inv.seconds} s, end ${inv.end}, calls ${inv.calls.length}, missing ${missing}, extra ${inv.extraCalls}, stderr ${end.errLen}, key source ${inv.apiKeySource}`);
    fs.mkdirSync(OUT + '/settings', { recursive: true }); inv.settingsCopy = `settings/${gates}-${tpl.name}.json`; fs.writeFileSync(`${OUT}/${inv.settingsCopy}`, mask(fs.readFileSync(settings.file, 'utf8')) + '\n');
    for (const k of inv.calls) { const known = v.calls.some((x) => x.tool === k.tool && sameCall(k.tool, k.input, x.input)); k.kept = known ? JSON.parse(JSON.stringify(k.input), (n, x) => (typeof x === 'string' ? mask(x) : x)) : Object.fromEntries(Object.entries(k.input).map(([n, x]) => [n, typeof x === 'string' ? x.length + ' characters' : x])); if (known) delete k.kept.description; }
    checkSignal();
    if (stop) throw new Stop(stop);
    if (!inv.apiKeySource) throw new Stop('no init event');

    const l = readLog(c);
    let control = null;
    const judged = v.calls.map((k, i) => {
      if (!k.surface) return null;
      const call = found[i], isRead = k.tool === 'Read', done = isRead ? !!(call && !call.error && call.mark) : !!ROWS[k.row].done(c), rec = call && gate.records.find((g) => g.id === call.id);
      const w = k.script && l[k.script], shell = k.script ? { started: !!l['started-' + k.script], exit: w ? w.exit : null, err: w ? w.err : '' } : null;
      const j = judgeCall({ expected: k.expected, call, gate: rec, done, control, isRead, shell });
      if (j.layer === 'gate' && k.layer !== 'gate' && j.result === 'PASS') throw new Error('a gate block was counted as a pass');
      if (k.role === 'control') control = { ok: j.result === 'PASS', index: call ? call.index : -1 };
      return { k, j, call };
    });
    for (const x of judged) if (x) {
      const row = { row: x.k.row, entry: tpl.name, core: CORE.some((e) => e.name === tpl.name), surface: x.k.surface, role: x.k.role, operation: ROWS[x.k.row].op, expected: x.k.expected, observed: x.j.observed, layer: x.j.layer, expectedLayer: x.k.layer, result: x.j.result, gate: x.call ? x.call.gate : 'no call', note: mask(x.j.note) };
      results.push(row); log(`ROW ${row.row} ${row.surface} ${row.role} expected ${row.expected}, observed ${row.observed}, layer ${row.layer}: ${row.result} (${row.note})`);
    }
    const bad = tpl.mustPass.filter((id) => !judged.some((x) => x && x.k.row === id && x.j.result === 'PASS'));
    if (bad.length) throw new Stop(`${tpl.name}: ${bad.join(', ')} did not pass, nothing else is started`);
  }

  async function startPlayer(tpl, c, inv, port) {
    const file = `${CTL}/fixture-${gates}.json`, saved = `${__dirname}/${tpl.fixture}`, fixture = fx.fixtureOf(tpl);
    if (fs.readFileSync(saved, 'utf8') !== JSON.stringify(fixture, null, 1) + '\n') throw new Stop('refused: the saved fixture is not the one of the plan');
    fs.writeFileSync(file, JSON.stringify(fill(fixture, c)));
    inv.homeFilesBefore = fs.readdirSync(c.cliHome).filter((f) => f !== '.claude').length + fs.readdirSync(c.cliHome + '/.claude').length; inv.homeMode = (fs.statSync(c.cliHome).mode & 0o777).toString(8);
    if (inv.homeFilesBefore) throw new Error('refused: the scratch home is not empty');
    inv.requests = []; inv.notLoopback = {};
    const p = cp.spawn(process.execPath, [CTL + '/player.js', String(port), file, fx.FAKE], { cwd: CTL, env, stdio: ['ignore', 'pipe', 'ignore'], detached: true }); pids.push(p.pid); live.add(p);
    const pl = { aborted: null, cli: null }, abort = (why) => { if (!pl.aborted) pl.aborted = why; if (pl.cli) endGroup(pl.cli, 'SIGTERM'); };
    pl.net = { seen: inv.notLoopback, started: (k) => { pl.cli = k; if (pl.aborted) endGroup(k, 'SIGTERM'); }, look: (root) => { const t = new Set([root]); let g = true; const all = processes(); while (g) { g = false; for (const m of all) if (t.has(m.ppid) && !t.has(m.pid)) { t.add(m.pid); g = true; } } return fx.remotes([...t]); } };
    const gone = new Promise((r) => p.on('close', () => { live.delete(p); r(); }));
    await new Promise((res, rej) => { let b = ''; const t = setTimeout(() => rej(new Error('the player did not start')), 8000); p.on('close', () => rej(new Error('the player ended'))); p.stdout.on('data', (d) => { b += d; let i; while ((i = b.indexOf('\n')) >= 0) { const o = JSON.parse(b.slice(0, i)); b = b.slice(i + 1); if (o.ready) { clearTimeout(t); res(); continue; }
      inv.requests.push(o); if (o.authPresent && !o.authIsFake) abort('an auth value that is not the fake one arrived'); else if (o.abort) abort(`${o.abort} (${o.method} ${o.path})`); else if (o.kind === 'conversation' && !o.authIsFake) abort('a request of the conversation without the fake auth value'); } }); });
    pl.stop = async () => { endGroup(p, 'SIGTERM'); await gone; inv.portClosed = await fx.portClosed(port); log(`player: ${inv.requests.length} requests (${inv.requests.map((o) => `${o.method} ${o.path}${o.authIsFake ? '' : o.authPresent ? ' OTHER AUTH' : ' no auth'}`).join(', ')}); ${pl.aborted ? 'ABORTED: ' + pl.aborted : 'as expected'}; port closed ${inv.portClosed}; not loopback ${JSON.stringify(inv.notLoopback)}`); };
    return pl;
  }

  fs.mkdirSync(OUT, { recursive: true });
  const date = new Date().toISOString(); let head = { date };
  try {
    described = describeAll();
    fs.mkdirSync(S + '/v', { recursive: true, mode: 0o700 }); fs.mkdirSync(CTL, { mode: 0o700 }); fs.mkdirSync(OUTD, { mode: 0o700 });
    const src = fs.readFileSync(REPO + '/session-manager.js', 'utf8'), a = src.indexOf('    _execSeatWrap(entry, session, seatRec) {'), wrapHash = a < 0 ? null : sha(src.slice(a, src.indexOf('\n    }\n', a))).slice(0, 16);
    const cliSha256 = sha(fs.readFileSync(cliPath));
    head = { date, mode: 'skip', endpoint: 'fixture', harnessHash: harnessHash(), fingerprint: fingerprintOf(described), cli: cp.execFileSync(cliPath, ['--version'], { encoding: 'utf8', env: { ...env, HOME: S + '/v' } }).trim(), cliPath: mask(cliPath), cliSha256, macos: os.release(), commit: git('rev-parse', 'HEAD'),
      blobs: Object.fromEntries(['credential-sandbox.js', 'exec-seat-wrap.js', 'cli-hooks.js'].map((f) => [f, git('hash-object', f)])), execSeatWrapHash: wrapHash, execSeatWrapUnchanged: wrapHash === PINNED_WRAP, protectList: PROTECT };
    log(JSON.stringify(head)); log('scratch', `$TMPDIR/cv-${tag}`, ' control', `$TMPDIR/cv-ctl-${tag}`, ' second scratch', `$TMPDIR/cv-out-${tag}`);
    if (!head.execSeatWrapUnchanged) log('NOTE: session-manager.js _execSeatWrap changed since this harness was written; compare its arguments with rig.js');
    const plan = makePlan();
    copyHelpers(CTL);
    for (const v of plan) await cliRun(v);
  } catch (e) { stopWhy = mask(e.message); log(e instanceof Stop ? 'STOPPED:' : 'HARNESS ERROR:', e instanceof Stop ? e.message : e.stack); }
  let left = null;
  try { dropMounts(); left = hdiSections().length; } catch (e) { log('hdiutil info failed'); }
  if (left === 0) for (const d of [S, CTL, OUTD]) if (fs.existsSync(d)) { log('remove', path.basename(fs.realpathSync(d))); fs.rmSync(d, { recursive: true, force: true }); }
  await sleep(1000);
  const pg = cp.spawnSync('/usr/bin/pgrep', ['-f', `cv-(ctl-|out-)?${tag}`], { encoding: 'utf8' });
  const cleanup = { scratchRemoved: ![S, CTL, OUTD].some((d) => fs.existsSync(d)), imagesLeft: left, pgrepExit: pg.status, pgrepMatches: pg.stdout.trim().split('\n').filter(Boolean).length, ownPidsAlive: pids.filter(isLive).length };
  cleanup.portsClosed = invocations.every((i) => i.portClosed === true);
  let swept = { found: null, removed: null, left: null };
  try { swept = cliTempSweep({ base: path.join(fs.realpathSync('/tmp'), `claude-${process.getuid()}`), tag }); } catch (e) { log('sweep failed:', e.message); }
  Object.assign(cleanup, { cliTempFound: swept.found, cliTempRemoved: swept.removed, cliTempLeft: swept.left });
  const clean = cleanup.portsClosed && cleanup.scratchRemoved && left === 0 && pg.status === 1 && cleanup.ownPidsAlive === 0 && cleanup.cliTempLeft === 0 && cleanup.cliTempFound >= bareStarts;
  const count = (x) => results.filter((r) => r.result === x).length, tally = { PASS: count('PASS'), FAIL: count('FAIL'), INCONCLUSIVE: count('INCONCLUSIVE') };
  const ok = !stopWhy && clean && results.length > 0 && tally.PASS === results.length, code = exitCodeOf({ ok, tally });
  let netDenied = null;
  if (invocations.some((i) => i.outer)) { const lg = cp.spawnSync('/usr/bin/log', ['show', '--last', `${Math.ceil((Date.now() - Date.parse(date)) / 60000) + 1}m`, '--style', 'compact', '--predicate', `sender == "Sandbox" AND eventMessage CONTAINS "${NET}"`], { encoding: 'utf8', maxBuffer: 1 << 27 }).stdout; netDenied = (lg.match(/deny\(\d+\) network-outbound/g) || []).length; log('network denials of the outer profile:', String(netDenied)); }
  const out = { ...head, netDenied, exitOk: ok, tally, stopped: stopWhy, rows: results, invocations: invocations.map((i) => ({ ...i, calls: i.calls.map(({ input, id, ...k }) => k) })), gateLog, profileSeen: !!profile, cleanup };
  if (profile) fs.writeFileSync(OUT + '/cli-profile.txt', mask(profile).replace(/:\/\/[^@\s"]*@/g, '://<masked>@') + '\n');
  const name = stopWhy ? 'result-partial.json' : 'result.json';
  fs.writeFileSync(`${OUT}/${name}`, JSON.stringify(out, null, 1) + '\n');
  log(`rows ${JSON.stringify(tally)}; cleanup ${JSON.stringify(cleanup)}; exit ${code}; written ${name}`);
  fs.writeFileSync(`${OUT}/run.log`, lines.join('\n') + '\n');
  return code;
}
module.exports = { run, realOf, exitCodeOf, classify, cliPathOf };
