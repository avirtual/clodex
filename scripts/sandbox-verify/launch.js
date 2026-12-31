'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { makeRig } = require('./rig.js');
const { fill } = require('./invocations.js');
const fx = require('./fixture.js');
const REPO = path.resolve(__dirname, '..', '..');
const SKIP_FLAG = '--dangerously-skip-permissions';
const HELPERS = ['gate.js', 'player.js', 'outer.sb'];
const CLEARED_ENV = ['CODEX_HOME', 'CLODENT_HOME', 'CLODEX_IN_SANDBOX', 'CLODEX_HOME'];
const sha = (x) => crypto.createHash('sha256').update(x).digest('hex');
const lines = (text) => text.split('\n');
const blockHashes = (s) => ({ permissions: sha(JSON.stringify(s.permissions)), sandbox: sha(JSON.stringify(s.sandbox)) });
const gateSocket = (ctl, n) => `${ctl}/g${n}.sock`;
const settingsName = (n) => `settings-${n}.json`;

function copyHelpers(ctl) {
  for (const f of HELPERS) fs.copyFileSync(`${__dirname}/${f}`, `${ctl}/${f}`);
}

function rigFor({ S, n, tpl }) {
  const cliHome = `${S}/h${n}`, was = process.env.HOME;
  for (const d of ['', '/.claude']) fs.mkdirSync(cliHome + d, { mode: 0o700 });
  process.env.HOME = cliHome;
  try {
    const c = makeRig({ S: `${S}/r${n}`, repo: REPO, home: cliHome, tag: tpl.calls.find((k) => k.surface)?.surface || 'B', claudeDir: tpl.claudeDir });
    return Object.assign(c, { cliHome });
  } finally {
    if (was === undefined) delete process.env.HOME; else process.env.HOME = was;
  }
}

function writeSettings({ rig, ctl, n }) {
  const product = JSON.parse(fs.readFileSync(rig.settings, 'utf8')), before = blockHashes(product), file = `${ctl}/${settingsName(n)}`;
  product.hooks = product.hooks || {};
  product.hooks.PreToolUse = [...(product.hooks.PreToolUse || []), { matcher: '', hooks: [{ type: 'command', command: `'${process.execPath}' '${ctl}/gate.js' '${gateSocket(ctl, n)}' || exit 2`, onFailure: 'block', timeout: 15 }] }];
  fs.writeFileSync(file, JSON.stringify(product, null, 2));
  const text = fs.readFileSync(file, 'utf8'), after = blockHashes(JSON.parse(text));
  if (before.permissions !== after.permissions || before.sandbox !== after.sandbox || !product.permissions || !product.sandbox) throw new Error('the hook changed the product-built blocks');
  return { file, text, hashes: { before, after } };
}

function settingsTexts({ rig, ctl, n }) {
  const out = { [settingsName(n)]: lines(fs.readFileSync(`${ctl}/${settingsName(n)}`, 'utf8')) };
  const dir = rig.T + '/.claude';
  const own = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^settings.*\.json$/.test(f)).sort() : [];
  for (const f of own) out[`.claude/${f}`] = lines(fs.readFileSync(`${dir}/${f}`, 'utf8'));
  return out;
}

function scriptsOf({ settings, S }) {
  const out = {}, top = S + '/';
  for (const text of Object.values(settings)) {
    const commands = Object.values(JSON.parse(text.join('\n')).hooks || {}).flat().flatMap((g) => g.hooks).map((h) => h.command || '');
    for (const rest of commands.flatMap((c) => c.split(top).slice(1))) {
      const file = top + /^[^\s'";|&<>)]*/.exec(rest)[0];
      if (!fs.existsSync(file)) throw new Error('a hook names a file that is not there: ' + path.basename(file));
      out[file] = fs.readFileSync(file, 'utf8');
    }
  }
  return out;
}

function wrapperOf(wrap) {
  const at = wrap.argv.indexOf('-p') + 1;
  if (!at || typeof wrap.argv[at] !== 'string') throw new Error('the exec wrapper carries no profile');
  return { argv: wrap.argv.map((a, i) => (i === at ? '{PROFILE}' : a)), profile: lines(wrap.argv[at]) };
}

function launchOf({ tpl, rig, n, port, roots, env }) {
  const { S, ctl, out, realHome, net, cli } = roots, tools = tpl.tools.join(','), settings = settingsTexts({ rig, ctl, n });
  return {
    name: tpl.name,
    cwd: rig.T,
    outer: tpl.outer ? ['/usr/bin/sandbox-exec', '-f', ctl + '/outer.sb', '-D', 'PORT=' + port, '-D', 'NET=' + net, '-D', 'REAL=' + realHome, '-D', 'HOME=' + realHome, '-D', 'S=' + S, '-D', 'CTL=' + ctl, '-D', 'OUT=' + out] : null,
    outerProfile: tpl.outer ? lines(fs.readFileSync(ctl + '/outer.sb', 'utf8')) : null,
    cli: [cli, '-p', fill(tpl, rig).prompt, '--model', 'haiku', '--settings', `${ctl}/${settingsName(n)}`, '--setting-sources', 'project,local', '--strict-mcp-config', '--tools', tools, '--allowedTools', tools, '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--max-turns', String(tpl.turns), SKIP_FLAG],
    envNames: fx.envNames(env),
    envSet: fx.envSet({ cliHome: rig.cliHome, port }),
    settings,
    scripts: scriptsOf({ settings, S }),
    wrapper: wrapperOf(rig.wrap),
  };
}

function spawnOf(launch, { env, realHome }) {
  const [command, ...args] = [...(launch.outer || []), ...launch.cli];
  return { command, args, cwd: launch.cwd, env: fx.childEnv(launch, { env, realHome }) };
}

module.exports = { REPO, CLEARED_ENV, sha, copyHelpers, gateSocket, rigFor, writeSettings, launchOf, spawnOf };
