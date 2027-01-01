// main.js — argv → verb dispatch. Owns the orchestration every wire verb
// shares: resolve the context, open its transport, build a WireClient, run the
// verb, and ALWAYS close the transport (reap the tunnel child).
//
// run(argv, io) returns an exit code (never calls process.exit itself) so it is
// fully testable; bin/clodexctl.js is the thin process shim around it.
'use strict';

const path = require('path');
const contexts = require('./contexts');
const { WireClient } = require('./client');
const { openTransport } = require('./transport');
const { makePrinter } = require('./output');
const { CliError, EXIT } = require('./errors');
const V = require('./verbs');
const R = require('./resources');
const D = require('./deploy');
const U = require('./undeploy');
const UP = require('./upgrade');
const { attach } = require('./attach');
const { portForward } = require('./port-forward');
const { web } = require('./web');
const { help, VERSION } = require('./help');
const { parse } = require('./args');

// Parser option spec shared by all verbs (a verb ignores flags it doesn't use).
const PARSE_OPTS = {
  booleans: ['force', 'cut-jobs', 'fresh', 'fork', 'restart', 'detail', 'verbose', 'dry-run', 'no-enter', 'raw', 'wait', 'pty', 'no-ctx', 'keep-ctx', 'keep-data', 'drop-unmounted', 'no-wirescope', 'wirescope', 'use-bedrock', 'follow', 'read-only', 'no-open', 'probe-http', 'force-conflicts', 'all-workspaces', 'docker', 'helm', 'fargate', 'current', 'import', 'test', 'versions', 'help', 'version', 'timestamps', 'replace', 'stderr', 'no-box-args', 'read-wire-token'],
  multi: ['arg', 'ssh-opt', 'volume', 'env', 'set', 'values', 'param', 'box-arg'],
  greedy: ['tunnel'],
  aliases: { h: 'help', V: 'version', f: 'follow', o: 'output', n: 'workspace', A: 'all-workspaces', q: 'query', 'remote-port': 'remotePort' },
};

const NONBLANK_FLAGS = [
  'ctx', 'namespace', 'kube-context', 'chart', 'src', 'region', 'profile', 'cluster', 'host',
  'env-file', 'claude-token-file', 'token-file', 'subnets', 'security-group', 'assign-public-ip', 'target',
];

const PATCH_PARSE_OPTS = { ...PARSE_OPTS, aliases: { ...PARSE_OPTS.aliases, f: 'filename' } };
const DEPLOY_PARSE_OPTS = { ...PARSE_OPTS, multi: [...PARSE_OPTS.multi, 'wire-gate'] };

// Wire verbs and their handler.
const WIRE_VERBS = {
  info: V.info, get: V.get, describe: V.describe, 'api-resources': V.apiResources,
  version: V.version, logs: V.logs, query: V.query,
  create: V.create, delete: V.delete, patch: V.patch, dm: V.dm, input: V.input,
  exec: V.exec, attach: attach, restart: V.restart,
};

const RENAMED_VERBS = {
  sessions: 'get sessions',
  run: 'exec',
  spawn: 'create session',
  kill: 'delete session',
  'restart-app': 'restart node',
  skills: 'get session <name> --subresource skills',
  args: 'get session … --subresource args / patch session',
  send: 'dm',
};

const RENAMED_SECOND = {
  deploy: {
    ssh: () => 'deploy node <name> --ssh user@host',
    ssm: () => 'deploy node <name> --ssm i-INSTANCE',
    docker: () => 'deploy node <name> --docker',
    helm: () => 'deploy node <name> --helm',
    fargate: () => 'deploy node <name> --fargate',
    '*': (tok, flags) => {
      const flavor = DEPLOY_FLAVOR_NAMES.find((f) => flags && flags[f]);
      if (!flavor) return `deploy node <name> --ssh ${tok}`;
      const value = flags[flavor];
      return `deploy node ${tok} --${flavor}${typeof value === 'string' ? ` ${value}` : ''}`;
    },
  },
  undeploy: {
    fargate: () => 'undeploy node <name>',
    helm: () => 'undeploy node <name>',
    docker: () => 'undeploy node <name>',
    ssh: () => 'undeploy node <name>',
    ssm: () => 'undeploy node <name>',
    '*': (tok) => `undeploy node ${tok}`,
  },
  upgrade: {
    '*': (tok) => `upgrade node ${tok}`,
  },
  ctx: {
    add: () => 'create node <name> --url URL (or --ssh/--ssm/--ssm-ecs/--kubectl/--gcloud-iap/--az-bastion/--tunnel)',
    use: () => 'use node <name>',
    current: () => 'get nodes --current',
    list: () => 'get nodes',
    ls: () => 'get nodes',
    show: () => 'describe node [name]',
    rm: () => 'delete node <name>',
    remove: () => 'delete node <name>',
    import: () => 'create node --import',
    test: () => 'describe node [name] --test',
    '*': () => 'get nodes',
  },
};

const RENAMED_HELP_EXIT = 1;

function renamedLine(old) {
  return `clodexctl ${old} was renamed: use clodexctl ${RENAMED_VERBS[old]}`;
}

const DELETED_FAMILIES = new Set(['ctx']);

function renamedSecondLine(verb, tok, flags = {}) {
  const table = RENAMED_SECOND[verb];
  if (!table) return null;
  if (DELETED_FAMILIES.has(verb)) {
    const sub = tok || '';
    const to = table[sub] || table['*'];
    return `clodexctl ${verb}${sub ? ` ${sub}` : ''} was renamed: use clodexctl ${to(sub, flags)}`;
  }
  if (!tok || tok === 'node') return null;
  const to = table[tok] || (R.resolveResource(tok) ? null : table['*']);
  if (!to) return null;
  return `clodexctl ${verb} ${tok} was renamed: use clodexctl ${to(tok, flags)}`;
}

function renamedPointer(flags) {
  const askedHelp = !!flags.help || flags._[0] === 'help';
  const pointed = flags._[0] === 'help' ? flags._[1] : flags._[0];
  if (!pointed || !Object.prototype.hasOwnProperty.call(RENAMED_VERBS, pointed)) return null;
  return { line: renamedLine(pointed), askedHelp, code: askedHelp ? RENAMED_HELP_EXIT : EXIT.USAGE };
}

const PASSTHROUGH_FLAGS = new Set(PARSE_OPTS.multi.map((n) => `--${n}`));

function findDeletedJsonFlag(argv) {
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === '--') return false;
    if (typeof tok !== 'string') continue;
    if (tok === '--tunnel') return false;
    if (PASSTHROUGH_FLAGS.has(tok)) { i++; continue; }
    if (tok === '--json' || tok.startsWith('--json=')) return true;
  }
  return false;
}

const OUTPUT_FORMATS = ['json', 'yaml', 'wide', 'name'];
const GET_ONLY_FORMATS = ['wide', 'name'];

function describesSession(rest) {
  const token = String((rest && rest[0]) || '').split('/')[0];
  const entry = token ? R.resolveResource(token) : null;
  return !!(entry && entry.plural === 'sessions');
}

function applyOutput(flags, verb, rest) {
  if (flags.output == null) return;
  const fmt = String(flags.output);
  if (!OUTPUT_FORMATS.includes(fmt)) {
    throw new CliError(EXIT.USAGE, `unknown output format: ${fmt} (${OUTPUT_FORMATS.join('|')})`);
  }
  if (GET_ONLY_FORMATS.includes(fmt) && verb !== 'get') {
    throw new CliError(EXIT.USAGE, `-o ${fmt} is only valid on get`);
  }
  if (verb === 'describe' && !(fmt === 'json' && describesSession(rest))) {
    throw new CliError(EXIT.USAGE, `describe has no -o ${fmt} (it is a composed human view; use get)`);
  }
  if (fmt === 'json' || fmt === 'yaml') flags.json = true;
}

// Verbs handled OUTSIDE WIRE_VERBS (their own dispatch above). Together with
// WIRE_VERBS' keys this is the canonical set of top-level verbs users type —
// help.js's registry is pinned complete against it (help.test.js), so a new
// verb can't ship without a help entry.
const SPECIAL_VERBS = ['use', 'deploy', 'undeploy', 'upgrade', 'port-forward', 'web'];
const TOP_VERBS = [...Object.keys(WIRE_VERBS), ...SPECIAL_VERBS];

function refuseBlankFlags(flags) {
  const blank = NONBLANK_FLAGS.find((f) => flags[f] != null && !String(flags[f]).trim());
  if (blank) throw new CliError(EXIT.USAGE, `--${blank} needs a value — "${flags[blank]}" is empty`);
}

async function run(argv, io = {}) {
  const printer = makePrinter(io.stdout || ((s) => process.stdout.write(s)));
  const writeErr = io.stderr || ((s) => process.stderr.write(s));
  if (findDeletedJsonFlag(argv)) {
    writeErr('clodexctl: --json was replaced by -o json\n');
    return EXIT.USAGE;
  }
  let flags;
  try {
    flags = parse(argv, PARSE_OPTS);
    if (flags._[0] === 'patch') flags = parse(argv, PATCH_PARSE_OPTS);
    if (flags._[0] === 'deploy') flags = parse(argv, DEPLOY_PARSE_OPTS);
    refuseBlankFlags(flags);
  } catch (e) {
    writeErr(`clodexctl: ${e.message}\n`);
    return e instanceof CliError ? e.exitCode : EXIT.USAGE;
  }

  const pointer = renamedPointer(flags);
  if (pointer) {
    if (pointer.askedHelp) { printer.line(pointer.line); return pointer.code; }
    writeErr(`clodexctl: ${pointer.line}\n`);
    return pointer.code;
  }

  // Help routing — CONTEXTUAL (T43). All three of these short-circuit BEFORE any
  // context resolution or wire open, so `<verb> --help` never constructs a
  // WireClient or needs a ctx:
  //   bare `clodexctl` / `--help`         → the grouped index
  //   `clodexctl help [verb…]`            → the index, or a verb's full entry
  //   `clodexctl <verb> --help`           → that verb's full entry
  if (flags.help && flags._.length > 0) {
    const { text, code } = help(flags._);   // route --help THROUGH the present verb
    printer.line(text);
    return code;
  }
  if (flags.help || flags._.length === 0) { printer.line(help([]).text); return EXIT.OK; }
  if (flags._[0] === 'help') { const { text, code } = help(flags._.slice(1)); printer.line(text); return code; }
  if (flags.version) { printer.line(VERSION); return EXIT.OK; }

  const verb = flags._[0];
  const rest = flags._.slice(1); // positionals after the top verb

  try {
    applyOutput(flags, verb, rest);
    printer.format = flags.output === 'yaml' ? 'yaml' : 'json';
    const secondLine = renamedSecondLine(verb, rest[0], flags);
    if (secondLine) throw new CliError(RENAMED_HELP_EXIT, secondLine);
    if (verb === 'use') return await dispatchNode(verb, rest, flags, printer, io);
    if (NODE_VERBS[verb] && isNodeTarget(verb, rest)) {
      return await dispatchNode(verb, rest, flags, printer, io);
    }
    if (verb === 'deploy') return await dispatchDeploy(rest, flags, printer, io);
    if (verb === 'undeploy') {
      const { rest: after } = V.takeResourceWord(rest, 'undeploy', V.DEPLOYABLE);
      return await U.undeployVerb({ printer, flags, args: after, io });
    }
    // upgrade routes on the context's STORED deploy flavor and delegates to
    // that flavor's deploy verb, so like deploy it owns no WireClient (its own
    // version probe opens and closes a transport itself).
    if (verb === 'upgrade') {
      const { rest: after } = V.takeResourceWord(rest, 'upgrade', V.DEPLOYABLE);
      return await UP.upgradeVerb({ printer, flags, args: after, io });
    }
    // port-forward holds a tunnel in the FOREGROUND and owns no WireClient, so it
    // resolves the ctx + opens the transport itself rather than routing through
    // withWire (which would open a wire-port tunnel and reap it immediately).
    if (verb === 'port-forward') { await portForward({ flags, args: rest, printer, io }); return EXIT.OK; }
    // `web` is the headline browser-GUI verb — a friendly wrapper over the same
    // foreground tunnel machinery (it delegates to portForward), so it routes
    // OUTSIDE withWire for the identical reason.
    if (verb === 'web') { await web({ flags, args: rest, printer, io }); return EXIT.OK; }
    const handler = WIRE_VERBS[verb];
    if (!handler) throw new CliError(EXIT.USAGE, `unknown verb: ${verb} (try --help)`);
    V.checkResourceWord(verb, rest, { terminal: true });
    preflightResourceWord(verb, rest);
    if (verb === 'version') {
      const dial = async (fn) => {
        let out;
        let opened = false;
        try {
          await withWire(flags, io, async (client) => { opened = true; out = await fn(client); });
        } catch (e) {
          if (opened) throw e;
          throw new CliError(EXIT.CONNECT, (e && e.message) || String(e));
        }
        return out;
      };
      await V.version({ printer, flags, dial });
      return EXIT.OK;
    }
    // io.prompt is an injectable confirm seam (tests pass a canned answerer);
    // absent → the verb falls back to its readline-over-stderr default. attach
    // needs the resolved ctx (for its banner) + io (its TTY seam), so withWire
    // threads both — other verbs ignore the extras.
    return await withWire(flags, io, (client, ctx) => handler({ client, ctx, printer, flags, args: rest, prompt: io.prompt, stderr: writeErr, io }));
  } catch (e) {
    if (e instanceof CliError) { writeErr(`clodexctl: ${e.message}\n`); return e.exitCode; }
    writeErr(`clodexctl: unexpected error: ${e.message}\n`);
    return EXIT.SERVER;
  }
}

function preflightResourceWord(verb, rest) {
  if (verb !== 'get' && verb !== 'describe') return;
  const first = rest[0];
  if (typeof first !== 'string' || first === '') return;
  const token = first.indexOf('/') > 0 ? first.slice(0, first.indexOf('/')) : first;
  if (R.resolveResource(token)) return;
  R.parseTarget(rest, verb);
}

const NODE_VERBS = {
  get: V.nodeList,
  describe: V.nodeDescribe,
  create: V.nodeCreate,
  delete: V.nodeDelete,
  patch: V.nodePatch,
  use: V.nodeUse,
};

function isNodeTarget(verb, rest) {
  const first = rest[0];
  if (typeof first !== 'string') return false;
  const token = first.indexOf('/') > 0 ? first.slice(0, first.indexOf('/')) : first;
  const entry = R.resolveResource(token);
  return !!entry && entry.singular === 'node';
}

async function dispatchNode(verb, args, flags, printer, io) {
  const store = contexts.load(io.contextsFile, { warn: (m) => (io.stderr || ((s) => process.stderr.write(s)))(`clodexctl: warning: ${m}\n`) });
  const saveStore = (s) => contexts.save(s, io.contextsFile);
  if (verb === 'describe' && flags.versions) throw new CliError(EXIT.USAGE, 'describe node always shows the version');
  if (verb === 'describe' && flags.test) return await nodeTest(store, args, flags, printer, io);
  const handler = NODE_VERBS[verb];
  if (!handler) throw new CliError(EXIT.USAGE, `${verb} node is not supported`);
  return await handler({
    store, saveStore, printer, flags, args,
    env: io.env || process.env, prompt: io.prompt, readStdin: io.readStdin,
    reloadStore: () => contexts.load(io.contextsFile, { warn: () => {} }), execFn: io.execFn,
    ssh: { run: io.sshRunFn, runBytes: io.sshBytesFn, readFile: io.sshReadFile, spawnFn: io.spawnFn, open: io.openTransport, pinDir: pinsDir(io) },
    dialHello: (name) => dialNodeHello(() => (verb === 'describe'
      ? describeCtx(store, name, flags, io)
      : contexts.resolve(store, { ctxName: name, env: {}, flags: {} })), io),
  }) ?? EXIT.OK;
}

function pinsDir(io) {
  return path.join(path.dirname(io.contextsFile || contexts.contextsPath()), 'pins');
}

function stderrNote(io) {
  return (m) => (io.stderr || ((s) => process.stderr.write(s)))(`clodexctl: ${m}\n`);
}

function nodeShell(io) {
  if (io.home) return { home: io.home, nodeTokenFile: true };
  return { nodeTokenFile: !io.env };
}

function describeCtx(store, ctxName, flags, io) {
  const env = { ...(io.env || process.env) };
  if (!flags.ctx && (ctxName || store.current)) delete env.CLODEX_URL;
  return contexts.resolve(store, { ctxName, env, flags, ...nodeShell(io), warn: stderrNote(io) });
}

const NODE_DIAL_TIMEOUT_MS = 10000;

function oneLine(msg, token) {
  const lines = String(msg || 'unknown error').split('\n').map((l) => l.trim()).filter(Boolean);
  const first = lines[0] || 'unknown error';
  const joined = first.endsWith(':') && lines[1] ? `${first} ${lines[1]}` : first;
  return token ? joined.split(token).join('***') : joined;
}

async function dialNodeHello(resolveCtx, io) {
  let ctx;
  try {
    ctx = resolveCtx();
  } catch (e) {
    return { hello: null, error: oneLine(e && e.message) };
  }
  const pinDir = pinsDir(io);
  const ms = io.dialTimeoutMs || NODE_DIAL_TIMEOUT_MS;
  const ac = new AbortController();
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => { ac.abort(); reject(new Error(`timed out after ${ms / 1000}s`)); }, ms);
    if (timer.unref) timer.unref();
  });
  expired.catch(() => {});
  const opening = Promise.resolve().then(() => (io.openTransport ? io.openTransport(ctx) : openTransport(ctx, { spawnFn: io.spawnFn, sshRunFn: io.sshRunFn, pinDir })));
  let t = null;
  try {
    t = await Promise.race([opening, expired]);
    const client = new WireClient(t, ctx.token);
    const hello = await Promise.race([client.get('/api/peer/hello', 'describe node', { signal: ac.signal }), expired]);
    return { hello: hello || {}, error: null };
  } catch (e) {
    return { hello: null, error: oneLine(e && e.message, ctx.token) };
  } finally {
    clearTimeout(timer);
    if (t) { try { t.close(); } catch {} }
    else opening.then((late) => { try { late.close(); } catch {} }, () => {});
  }
}

const DEPLOY_FLAVORS = [
  { flag: 'ssh', verb: (D2) => D2.deployVerb },
  { flag: 'ssm', verb: (D2) => D2.deploySsmVerb },
  { flag: 'docker', verb: (D2) => D2.deployDockerVerb },
  { flag: 'helm', verb: (D2) => D2.deployHelmVerb },
  { flag: 'fargate', verb: (D2) => D2.deployFargateVerb },
];

const DEPLOY_FLAVOR_USAGE = DEPLOY_FLAVORS.map((f) => `--${f.flag}`).join(' | ');
const DEPLOY_FLAVOR_NAMES = DEPLOY_FLAVORS.map((f) => f.flag);

async function dispatchDeploy(rest, flags, printer, io) {
  V.takeResourceWord(rest, 'deploy', V.DEPLOYABLE);
  const name = rest[1];
  if (!name) throw new CliError(EXIT.USAGE, 'deploy node needs a name (e.g. deploy node mybox --docker)');
  const chosen = DEPLOY_FLAVORS.filter((f) => flags[f.flag]);
  if (chosen.length === 0) throw new CliError(EXIT.USAGE, `deploy node ${name} needs exactly one flavor (${DEPLOY_FLAVOR_USAGE})`);
  if (chosen.length > 1) throw new CliError(EXIT.USAGE, `deploy node ${name}: ${chosen.map((f) => `--${f.flag}`).join(' and ')} are mutually exclusive — pass exactly one (${DEPLOY_FLAVOR_USAGE})`);
  D.readWebPage(flags, chosen[0].flag);
  D.readWirescope(flags);
  const wireGate = D.readWireGate(flags, chosen[0].flag);
  const noEnroll = D.noEnroll(io);
  if (noEnroll && wireGate === 'enroll') throw new CliError(EXIT.USAGE, "--wire-gate enroll is refused: CLODEX_DEPLOY_NO_ENROLL is set, so this run may not read a node's wire token into a context; nothing was run");
  await chosen[0].verb(D)({ printer, flags, args: [name], io, wireGate, enrollFirst: !noEnroll && chosen[0].flag === 'ssh' && wireGate === null });
  return EXIT.OK;
}

async function nodeTest(store, args, flags, printer, io) {
  const target = R.parseTarget(args, 'describe');
  const ctx = describeCtx(store, target.name || flags.ctx || null, flags, io);
  const pinDir = pinsDir(io);
  if (flags.verbose) {
    printer.line(`transport: ${V.entryKind(ctx)} ${V.entryTarget(ctx)}`);
  }
  let t;
  try {
    t = io.openTransport ? await io.openTransport(ctx) : await openTransport(ctx, { spawnFn: io.spawnFn, sshRunFn: io.sshRunFn, pinDir });
  } catch (e) {
    // openTransport already embeds the child's stderr in the message.
    printer.line(`FAIL — could not open transport`);
    throw e;
  }
  try {
    if (flags.verbose) printer.line(`base: ${t.baseUrl || 'a private socket file'}`);
    const client = new WireClient(t, ctx.token);
    const hello = await client.get('/api/peer/hello', 'describe node --test');
    printer.line(`OK — ${hello.app || 'clodex'} host=${hello.host || '?'} version=${hello.version || '?'} caps=[${(hello.caps || []).join(' ')}]`);
    printer.line(V.helloLines({ hello, error: null }).join('\n'));
    return EXIT.OK;
  } catch (e) {
    throw tokenlessLocalEngineError(ctx, e);
  } finally {
    try { t.close(); } catch {}
  }
}

function tokenlessLocalEngineError(ctx, e) {
  if (!(e instanceof CliError) || !ctx || ctx.name !== '(local engine)' || ctx.token) return e;
  const unreached = e.exitCode === EXIT.CONNECT && e.message.startsWith('cannot reach the engine');
  if (!unreached && !(e.exitCode === EXIT.AUTH && e.status === 401)) return e;
  if (!unreached && ctx.tokenFileReason) {
    e.message = `${e.message} — ${ctx.tokenFileReason === 'seat'
      ? "clodexctl inside a seat or a Clodex terminal tab does not read the node's wire token; use a context that holds one"
      : `the node's wire token file was not used (${ctx.tokenFileReason}); pass a context that holds a token, or fix the file`}`;
    return e;
  }
  if (ctx.storeReason) {
    e.message = `${e.message} — the contexts file could not be used (${ctx.storeReason}), so this call went to the local engine at ${ctx.url} with no token; fix the file, or pass --token (or CLODEX_TOKEN)`;
    return e;
  }
  e.message = `${e.message} — no context is selected, so this call went to the local engine at ${ctx.url} with no token; pass --token (or CLODEX_TOKEN), or add the node with \`clodexctl create node …\``;
  return e;
}

// Shared wire-verb wrapper: resolve → open transport → client → run → close.
async function withWire(flags, io, fn) {
  const store = contexts.loadOrEmpty(io.contextsFile, { readOnly: true });
  const ctx = contexts.resolve(store, { ctxName: flags.ctx || null, env: io.env || process.env, flags, ...nodeShell(io), warn: stderrNote(io) });
  const pinDir = pinsDir(io);
  const t = await openTransport(ctx, { spawnFn: io.spawnFn, sshRunFn: io.sshRunFn, pinDir });
  try {
    const client = new WireClient(t, ctx.token);
    await fn(client, ctx);
    return EXIT.OK;
  } catch (e) {
    throw tokenlessLocalEngineError(ctx, e);
  } finally {
    try { t.close(); } catch {}
  }
}

// PARSE_OPTS is exported for the in-process REPL (ctl-service.js), which parses
// the same lines this dispatcher does. A second copy of the flag table there
// would drift silently, and the failure mode is invisible: a flag the terminal
// CLI honours parsed as a positional in the REPL.
module.exports = { run, TOP_VERBS, SPECIAL_VERBS, PARSE_OPTS, tokenlessLocalEngineError, RENAMED_VERBS, RENAMED_SECOND, renamedLine, renamedSecondLine, renamedPointer, findDeletedJsonFlag, applyOutput, OUTPUT_FORMATS, dispatchNode, preflightResourceWord, DELETED_FAMILIES, refuseBlankFlags };
