'use strict';
// plugin-template-spawn.test.js — t679: starting a plugin's template spawns a
// seat that HOLDS the plugin, and the app's write-back channel reaches the
// loader's refusals rather than a store that would fork the file.
//
// The grant is the load-bearing half. A plugin template names its own plugin's
// prompts, and a namespaced ref is REFUSED at create() for a seat that does not
// hold the plugin — so if the template's `plugins` did not carry the plugin, the
// only thing picking it could produce is a spawn failure. The loader merges the
// id at read time; this asserts the merge survives every hop between the file on
// disk and the create() call.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { createPluginLoader } = require('../plugin-loader');
const { createPluginHostEngine } = require('../plugin-host-engine');
const { pluginTemplateRows } = require('../plugin-prompt-refs');
const { HOST_API_VERSION } = require('../plugin-api');
const { registerIpcHandlers } = require('../ipc-handlers');
const { createPluginTemplateView } = require('../plugin-template-view');
const { initStores } = require('../stores');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { openPluginTemplate, templateDeps, formBody } = require('./lib/plugin-template-editor');

const SYS = 'You review.\n';
const APP = 'And you cite.\n';

function mkPluginRoot(prefix, { templateBody } = {}) {
  const root = mkTmpRoot(prefix);
  const dir = path.join(root, 'rev');
  fs.mkdirSync(path.join(dir, 'prompts', 'system'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'prompts', 'append'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'templates'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    id: 'rev', name: 'Reviewer', version: '1.0.0', hostApi: HOST_API_VERSION, entry: {},
  }));
  fs.writeFileSync(path.join(dir, 'prompts', 'system', 'strict.md'), SYS);
  fs.writeFileSync(path.join(dir, 'prompts', 'append', 'rules.md'), APP);
  fs.writeFileSync(path.join(dir, 'templates', 'audit.json'), JSON.stringify(templateBody || {
    // As an AUTHOR writes it: bare stems, and no `plugins` at all.
    type: 'claude', systemPromptFile: 'strict', appendPromptFiles: ['rules'],
  }));
  return { root, dir };
}

function mkLoaded(prefix, opts) {
  const { root, dir } = mkPluginRoot(prefix, opts);
  let state = {};
  const loader = createPluginLoader({
    fs, path,
    roots: [{ id: 'user', dir: root, label: 'Yours' }],
    getUiSettings: () => ({ get: () => state, set: (p) => { state = { ...state, ...p }; } }),
    log: { info: () => {} },
    requireModule: (p) => require(p),
  });
  const engine = createPluginHostEngine({
    manager: { sessions: new Map(), list: () => [] },
    getUiSettings: () => ({ get: () => ({}), set: () => {} }),
    log: { info: () => {}, warn: () => {}, error: () => {} },
    userDataPath: '/tmp',
    fs, path,
    getLoader: () => loader,
  });
  loader.loadAll(engine);
  return { loader, engine, root, dir };
}

test('t679: an authored template with NO plugins list arrives at the picker holding the plugin', () => {
  const { engine } = mkLoaded('clodex-t679-spawn-a-');

  // The whole hop chain, one row: file -> readBundle -> register -> bundles() ->
  // pluginTemplateRows. Asserted as a WHOLE object, because a partial match
  // reads around exactly the field a dropped merge would remove.
  const rows = pluginTemplateRows(engine.bundles());
  assert.deepStrictEqual(rows, [{
    type: 'claude',
    systemPromptFile: 'rev:strict',
    appendPromptFiles: ['rev:rules'],
    plugins: ['rev'],
    name: 'rev:audit',
    id: 'rev:audit',
    plugin: 'rev',
    pluginName: 'Reviewer',
  }], 'the author wrote neither the namespace nor the plugins list; both are the read\'s doing');
});

test('t679: the template\'s plugins reach create() as the ARGUMENT the refusal is keyed on', () => {
  // The renderer applies a picked template's `plugins` through the same plugin
  // checklist every other spawn uses, so what is asserted here is that the value
  // it applies makes the seat a HOLDER — because a namespaced prompt ref on a
  // non-holder is refused at create(), which would make picking the template
  // fail rather than work.
  const { engine } = mkLoaded('clodex-t679-spawn-b-');
  const tpl = pluginTemplateRows(engine.bundles())[0];
  assert.ok(tpl, 'ENTER: the plugin template is on offer');

  const { resolvePluginSystemPromptFile, splitPluginPromptRef } = require('../plugin-prompt-refs');
  const ref = splitPluginPromptRef(tpl.systemPromptFile);
  assert.ok(ref, 'ENTER: the template\'s system ref really is namespaced');

  const deps = { fs, path, bundles: engine.bundles() };
  assert.ok(resolvePluginSystemPromptFile(deps, ref, tpl.plugins),
    'spawning WITH the template\'s own plugins resolves the prompt it names');

  // CONTROL, and the reason the merge is load-bearing: drop the plugin the read
  // added and the identical spawn is refused outright.
  assert.throws(() => resolvePluginSystemPromptFile(deps, ref, []),
    /does not hold/,
    'without the merged plugin, picking this template could only ever produce a failed spawn');
});

test('t679: a template that already lists plugins keeps them AND gains its own', () => {
  const { engine } = mkLoaded('clodex-t679-spawn-c-', {
    templateBody: { type: 'claude', plugins: ['other'], systemPromptFile: 'strict' },
  });
  const tpl = pluginTemplateRows(engine.bundles())[0];
  assert.deepStrictEqual(tpl.plugins, ['other', 'rev'],
    'a template asking for another plugin must not lose it to the merge');
});

// ── The form path, all the way to create() ─────────────────────────────────

test('t679: a plugin template\'s appendPromptFiles reach create() ALONGSIDE its plugins', () => {
  // Forwarding pin. This drives the REAL `session:create` handler and reads the
  // create() call it makes, because that argument list is the only place the two
  // halves are observable together: the seat holds the plugin (position 21) and
  // names its prompt (position 15).
  const { registerIpcHandlers } = require('../ipc-handlers');

  const calls = [];
  const handlers = new Map();
  const stub = () => () => {};
  const base = {
    handle: (ch, fn) => handlers.set(ch, fn),
    on: () => {},
    manager: {
      sessions: new Map(),
      create: async (...args) => { calls.push(args); return { name: args[0] }; },
    },
    persistence: { list: () => [], get: () => null, setStripLevel: () => {} },
    agentDefaults: { getDefaultDeny: () => [], getStrip: () => 0 },
    workspaceOfSender: () => 'ws-1',
  };
  const deps = new Proxy(base, {
    get(t, k) { return k in t ? t[k] : stub(); },
  });
  registerIpcHandlers(deps);

  const create = handlers.get('session:create');
  assert.strictEqual(typeof create, 'function', 'ENTER: the real session:create handler registered');

  // Positional, in renderer.js:2440's exact order — that call site is the one
  // this is standing in for, and an object payload would silently arrive as
  // `name` and leave every field below undefined.
  return create({},
    'seat', 'claude', '/tmp', [], null, null, false, null,
    [], [], [], [], [],           // agents..injectSkills
    0,                            // stripLevel
    'rev:strict',                 // systemPromptFile
    ['lib-a', 'rev:rules'],       // appendPromptFiles
    [], null, null, false,        // execCommands, intents, env, noWire
    ['rev'],                      // plugins
  ).then(() => {
    assert.strictEqual(calls.length, 1, 'ENTER: create() was called exactly once');
    const args = calls[0];

    // The whole tail, not a spot check: a partial match reads around exactly the
    // argument a dropped collector would have emptied. Positions are
    // create()'s own (session-manager.js:1196), from systemPromptFile onward.
    assert.deepStrictEqual(args.slice(14), [
      'rev:strict',                 // systemPromptFile
      ['lib-a', 'rev:rules'],       // appendPromptFiles
      [],                           // execCommands
      null,                         // intents
      null,                         // sessionEnv
      true,                         // mint
      false,                        // noWire
      ['rev'],                      // plugins — what makes both namespaced refs resolvable
      null,
      null,
      'pty',
      null,
      null,
      [],
    ], 'the namespaced append stem must arrive with the plugin that can resolve it');
  });
});

// ── The write-back channel ─────────────────────────────────────────────────

test('t679: plugins:writeBundleFile routes to the LOADER, whose refusals are the gate', () => {
  // The handler is three lines, but which object it reaches is the whole
  // security property: routed to a store instead, every refusal in
  // writeBundleFile — the root check and the containment check — would be
  // bypassed, and the write would fork the file into the user's library.
  const src = fs.readFileSync(path.join(__dirname, '..', 'ipc-handlers.js'), 'utf8');
  const at = src.indexOf("handle('plugins:writeBundleFile'");
  assert.ok(at > 0, 'ENTER: the channel is registered in ipc-handlers');
  const body = src.slice(at, src.indexOf('}));', at));

  assert.match(body, /getPluginLoader && getPluginLoader\(\)/,
    'the loader is the only object that knows which root a plugin came from');
  assert.match(body, /loader\.writeBundleFile\(/, 'and its refusals are what the handler returns');
  assert.doesNotMatch(body, /promptLibrary|templates\.|agentLibrary|skillLibrary/,
    'nothing here may fall back to a library store, which would fork the plugin\'s file');
});

test('t679: writeBundleFile round-trips through the loader and the rescan the drawer runs', () => {
  // End to end, because the drawer's save is only useful if a re-scan then makes
  // the new bytes what a seat would get — the two halves are what the editor is.
  const { loader, engine, dir } = mkLoaded('clodex-t679-spawn-d-');
  const bodyOf = () => {
    const b = engine.bundles().find((x) => x.id === 'rev');
    const p = b && (b.prompts || []).find((x) => x.kind === 'system' && x.name === 'strict');
    return p && p.body;
  };
  assert.strictEqual(bodyOf(), SYS, 'ENTER: the seat-visible read is populated at load');

  const r = loader.writeBundleFile('rev', 'prompts/system', 'strict', 'EDITED BY THE DRAWER\n');
  assert.strictEqual(r.ok, true, `the write succeeded: ${r.error || ''}`);
  assert.strictEqual(r.file, path.join(dir, 'prompts', 'system', 'strict.md'),
    'and it names the file inside the plugin folder, not a library path');

  loader.rescan(engine);
  assert.strictEqual(bodyOf(), 'EDITED BY THE DRAWER\n',
    'after the re-scan the edited bytes are what a seat would get');
});

test('t679: the drawers read a bundle body through file:peek against the catalog dir', () => {
  // The catalog row carries no BODY (pinned in plugin-prompt-bundles.test.js),
  // so an editor opened on a bundle row must fetch the file — and it must build
  // that path from the SAME table the write uses, or it opens one file and saves
  // another under the same name.
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'library-drawers.js'), 'utf8');

  const tableAt = src.indexOf('const bundleRelPath =');
  assert.ok(tableAt > 0, 'ENTER: the drawers keep one path table');
  const table = src.slice(tableAt, src.indexOf('});', tableAt));
  for (const kind of ['skills', 'agents', 'prompts/system', 'prompts/append', 'templates']) {
    assert.ok(table.includes(kind), `the table covers ${kind}`);
  }

  const readAt = src.indexOf('const readBundle =');
  assert.ok(readAt > 0, 'ENTER: and one reader');
  const read = src.slice(readAt, src.indexOf('\n  };', readAt));
  assert.match(read, /await window\.api\.filePeek\(file\)/,
    'the read goes through file:peek');
  assert.match(read, /`\$\{sec\.dir\}\/\$\{bundleRelPath\(kind, stem\)\}`/,
    'and composes the catalog dir with the SHARED path table');
  // r1 nit: returning a body for an unreadable, binary or TRUNCATED peek makes
  // the subsequent save write that placeholder into the plugin folder. All three
  // must refuse to open, so `truncated` is named explicitly — it is the one that
  // is `ok: true` with real content and would pass an ok-only check.
  assert.match(read, /!r \|\| !r\.ok \|\| r\.binary \|\| r\.truncated \|\| r\.content == null/,
    'a partial or unreadable peek must refuse to open, or saving overwrites the file with it');
  assert.match(read, /return null;/, 'and the refusal is a null the openers bail on');

  // The null is only a refusal if every caller honours it: an opener that passed
  // it straight through would open an editor on `null` and save that.
  const opens = [...src.matchAll(/const body = await readBundle\([^\n]*\);\n\s*([^\n]*)/g)]
    .map((m) => m[1]);
  assert.strictEqual(opens.length, 5, 'ENTER: all five bundle openers read through readBundle');
  for (const line of opens) {
    assert.match(line, /^if \(body != null\)/,
      `each opener must bail on the refusal, got: ${line}`);
  }
});

test('a plugin template saved from the editor keeps every key the editor does not own', () => {
  const kept = { class: 'assistant', sleep: { idleMs: 1000 }, idleClear: { afterMs: 600000 }, env: { CLODEX_SPAWNER_HINT: 'off' } };
  const { loader, dir } = mkLoaded('clodex-t3276-', { templateBody: { type: 'claude', effort: 'high', ...kept } });
  const root = mkTmpRoot('clodex-t3276-ud-');
  const { templates } = initStores(path.join(root, 'ud'), { registryDir: path.join(root, 'reg') });
  const handlers = {};
  registerIpcHandlers(new Proxy({
    handle: (ch, fn) => { handlers[ch] = fn; }, on: () => {},
    fs, path, templates, enablePluginAdmin: true, surfaceOfSender: () => 'desktop', getPluginLoader: () => loader,
    log: { info() {}, warn() {}, error() {} },
  }, { get: (t, k) => (k in t ? t[k] : () => () => {}) }));
  const save = (stem, body, kind = 'templates') => handlers['plugins:writeBundleFile']({}, 'rev', kind, stem, body);
  const read = (stem) => fs.readFileSync(path.join(dir, 'templates', `${stem}.json`), 'utf8');
  assert.strictEqual(save('audit', JSON.stringify({ type: 'codex', name: 'audit' })).ok, true);
  assert.deepStrictEqual(JSON.parse(read('audit')), { ...kept, type: 'codex', name: 'audit' });
  assert.strictEqual(save('fresh', '{"type":"claude"}').ok, true);
  assert.strictEqual(read('fresh'), '{"type":"claude"}');
  fs.writeFileSync(path.join(dir, 'templates', 'torn.json'), '{"class":');
  const refused = save('torn', '{"type":"claude"}');
  assert.strictEqual(refused.ok, false);
  assert.match(refused.error, /^templates\/torn\.json cannot be read as a template/);
  assert.strictEqual(read('torn'), '{"class":', 'a file that cannot be read is not saved over');
  const listed = save('audit', '{"type":"claude"}', ['templates']);
  assert.strictEqual(listed.ok, false, 'a kind that only turns into the word "templates" would skip the merge');
  assert.deepStrictEqual(JSON.parse(read('audit')), { ...kept, type: 'codex', name: 'audit' });
  assert.strictEqual(save('strict', '{"type":"claude"}', 'prompts/system').ok, true);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'prompts', 'system', 'strict.md'), 'utf8'), '{"type":"claude"}');
});

const FIRST = 'http://u1:p1@127.0.0.1:9/';
const SECOND = 'http://u2:p2@127.0.0.1:9/';
const SHOWN = 'http://127.0.0.1:9/';

function mkEditor(prefix, templateBody, over = {}) {
  const { loader, engine, dir } = mkLoaded(prefix, { templateBody });
  const root = mkTmpRoot(`${prefix}ud-`);
  const { templates } = initStores(path.join(root, 'ud'), { registryDir: path.join(root, 'reg') });
  const handlers = {};
  const diffs = [];
  const base = {
    handle: (ch, fn) => { handlers[ch] = fn; }, on: () => {},
    ...templateDeps({ fs, path, templates, bundles: () => engine.bundles(), isTemplateFile: loader.isTemplateFile }),
    uiSettings: { get: () => ({}) },
    writeFilePeek: (_name, file, content) => { fs.writeFileSync(file, content); return { ok: true }; },
    fetchFileDiff: async (_name, file) => createPluginTemplateView({ fs, isTemplateFile: loader.isTemplateFile }).diff(file, { ok: true, diff: diffs[0] }),
    enablePluginAdmin: true, surfaceOfSender: () => 'desktop', getPluginLoader: () => loader,
    isHiddenTemplate: loader.isTemplateFile,
    log: { info() {}, warn() {}, error() {} },
    ...over,
  };
  registerIpcHandlers(new Proxy(base, { get: (t, k) => (k in t ? t[k] : () => () => {}) }));
  const call = (channel, ...args) => handlers[channel]({}, ...args);
  const file = path.join(dir, 'templates', 'audit.json');
  return {
    call, dir, file, diffs, templates, engine,
    open: () => openPluginTemplate(call, { id: 'rev', dir, name: 'audit' }),
    save: (body) => call('plugins:writeBundleFile', 'rev', 'templates', 'audit', body),
    onDisk: () => JSON.parse(fs.readFileSync(file, 'utf8')),
  };
}

test('a second edit of a plugin template with no Re-scan keeps the first', async () => {
  const e = mkEditor('clodex-t3449-a-', { type: 'claude', extraArgs: ['--model', 'one'], effort: 'low', systemPromptFile: 'strict', appendPromptFiles: ['rules', 'other:x'], class: 'assistant' });
  const first = await e.open();
  assert.deepStrictEqual(first.tpl, {
    type: 'claude', extraArgs: ['--model', 'one'], effort: 'low', systemPromptFile: 'rev:strict',
    appendPromptFiles: ['rev:rules', 'other:x'], class: 'assistant', plugins: ['rev'], name: 'audit', id: 'rev:audit',
  });
  assert.strictEqual(e.save(formBody(first.tpl, { extraArgs: ['--model', 'two'] })).ok, true);
  const second = await e.open();
  assert.deepStrictEqual(second.tpl.extraArgs, ['--model', 'two']);
  assert.strictEqual(e.save(formBody(second.tpl, { effort: 'high' })).ok, true);
  const now = e.onDisk();
  assert.deepStrictEqual([now.extraArgs, now.effort, now.class], [['--model', 'two'], 'high', 'assistant']);
});

test('a plugin template file with no credentials, or one that does not parse, reaches the page unchanged', async () => {
  const e = mkEditor('clodex-t3449-plain-', { type: 'claude', proxy: SHOWN });
  for (const text of ['{ "type":"claude",\n "proxy":"http://127.0.0.1:9/"}\n', '{ "proxy": false }', '{"type":', '[1]']) {
    fs.writeFileSync(e.file, text);
    assert.strictEqual((await e.call('file:peek', e.file)).content, text);
    const raw = await e.call('file:peek', e.file, { raw: true, offset: 0, length: 4096 });
    assert.strictEqual(Buffer.from(raw.content, 'base64').toString('utf8'), text);
  }
  fs.writeFileSync(e.file, '{"type":');
  const { opened, alerts } = await e.open();
  assert.deepStrictEqual(opened, []);
  assert.strictEqual(alerts.length, 1);
  fs.writeFileSync(e.file, '{\r\n"type":"codex"\r\n}');
  assert.strictEqual((await e.open()).tpl.type, 'codex', 'CRLF is no reason to refuse a template: the save writes JSON anew');
});

test('a plugin template proxy reaches the page without its password, and an untouched save keeps it', async () => {
  const e = mkEditor('clodex-t3449-b-', { type: 'claude', proxy: FIRST });
  const first = await e.open();
  assert.deepStrictEqual([first.tpl.proxy, first.tpl.proxyHasCredentials], [SHOWN, true]);
  assert.ok(first.seen.includes('127.0.0.1:9'), 'ENTER: the address reached the page');
  assert.ok(!/:p1|u1:/.test(first.seen));
  assert.strictEqual(e.save(formBody(first.tpl)).ok, true);
  assert.strictEqual(e.onDisk().proxy, FIRST);
  assert.strictEqual(e.save(formBody(first.tpl, { proxy: SECOND })).ok, true);
  assert.strictEqual(e.onDisk().proxy, SECOND, 'an address typed anew is written as typed');
  const second = await e.open();
  assert.strictEqual(second.tpl.proxy, SHOWN);
  assert.ok(!/:p[12]|u[12]:/.test(second.seen));
  assert.strictEqual(e.save(formBody(second.tpl)).ok, true);
  assert.strictEqual(e.onDisk().proxy, SECOND, 'the present file wins over the row read at load');
  assert.ok(!('proxyHasCredentials' in e.onDisk()));
  assert.strictEqual(e.save(formBody(second.tpl, { proxy: 'http://127.0.0.1:10/' })).ok, true);
  assert.strictEqual(e.onDisk().proxy, 'http://127.0.0.1:10/', 'another address takes no old password');
});

test('the raw read, the link and the diff of a plugin template hold no password', async () => {
  const e = mkEditor('clodex-t3449-raw-', { type: 'claude', proxy: FIRST });
  const parts = [];
  for (let offset = 0, more = true; more;) {
    const r = await e.call('file:peek', e.file, { raw: true, offset, length: 10 });
    parts.push(Buffer.from(r.content, 'base64'));
    offset += r.length;
    more = r.truncated;
  }
  assert.ok(parts.length > 2, 'ENTER: several chunks');
  assert.deepStrictEqual(JSON.parse(Buffer.concat(parts)), { type: 'claude', proxy: SHOWN, proxyHasCredentials: true });
  const moved = path.join(e.dir, 'moved.json');
  fs.renameSync(e.file, moved);
  fs.symlinkSync(moved, e.file);
  assert.strictEqual(JSON.parse((await e.call('file:peek', e.file)).content).proxy, SHOWN);
  e.diffs.push(`-  "proxy": "${FIRST}",\n+  "proxy": "${SECOND}",\n`);
  assert.strictEqual((await e.call('file:diff', 'seat', e.file)).diff, `-  "proxy": "${SHOWN}",\n+  "proxy": "${SHOWN}",\n`);
  for (const [written, shown] of [
    ['http://u1:p\\"1@127.0.0.1:9/', SHOWN], ['http://u1:p1\\u0040127.0.0.1:9/', SHOWN], ['http://u1:p1\\q@127.0.0.1:9/', ''],
    ['http:\\/\\/127.0.0.1:9\\/', 'http:\\/\\/127.0.0.1:9\\/'],
  ]) {
    e.diffs[0] = `+  "proxy": "${written}",\n`;
    assert.strictEqual((await e.call('file:diff', 'seat', e.file)).diff, `+  "proxy": "${shown}",\n`);
  }
  const asUrl = { href: `file://${e.file}`, protocol: 'file:', hostname: '', pathname: e.file };
  assert.strictEqual(JSON.parse(fs.readFileSync(asUrl, 'utf8')).proxy, FIRST, 'ENTER: Node reads a file through such an object');
  assert.strictEqual((await e.call('file:peek', asUrl)).ok, false);
  const elsewhere = path.join(e.dir, 'notes.json');
  fs.writeFileSync(elsewhere, JSON.stringify({ proxy: FIRST }));
  assert.strictEqual((await e.call('file:peek', elsewhere)).content, JSON.stringify({ proxy: FIRST }), 'no other file is touched');
});

test('a plugin template past the size of one peek is refused when it holds a password', async () => {
  const e = mkEditor('clodex-t3449-big-', { type: 'claude' });
  fs.writeFileSync(e.file, JSON.stringify({ proxy: FIRST, pad: 'x'.repeat(600 * 1024) }));
  for (const opts of [undefined, { tail: true }]) {
    assert.deepStrictEqual(await e.call('file:peek', e.file, opts), { ok: false, code: 'unreadable', error: 'this template is too large to show here' });
  }
  fs.writeFileSync(e.file, JSON.stringify({ proxy: FIRST }));
  const ranged = createPluginTemplateView({ fs, isTemplateFile: () => true }).peek(e.file, { offset: 1 });
  assert.deepStrictEqual(ranged, { ok: false, code: 'unreadable', error: 'this template can only be shown whole' });
});

test('the file tab saves a plugin template with the password it was not shown', async () => {
  const e = mkEditor('clodex-t3449-tab-', { type: 'claude', proxy: FIRST });
  const { content } = await e.call('file:peek', e.file);
  await e.call('file:write', 'seat', e.file, content.replace('claude', 'codex'), 1);
  assert.deepStrictEqual(e.onDisk(), { type: 'codex', proxy: FIRST });
  const typed = `{ "type":"claude", "proxy":"${SECOND}" }\n`;
  await e.call('file:write', 'seat', e.file, typed, 1);
  assert.strictEqual(fs.readFileSync(e.file, 'utf8'), typed);
});

test('a bare proxy address saved into a plugin template takes no password from the settings, a session or another template', async () => {
  const other = 'http://u9:p9@127.0.0.1:9/';
  let listed;
  const e = mkEditor('clodex-t3449-new-', { type: 'claude' }, {
    listAllTemplates: () => listed(),
    uiSettings: { get: () => ({ lastCustomProxyUrl: other, proxyUrl: other }) },
    persistence: { list: () => [{ name: 'seat', proxy: other }], get: () => null },
  });
  listed = () => [...e.templates.list(), ...pluginTemplateRows(e.engine.bundles())];
  const library = e.call('templates:save', { id: 'lib', name: 'lib', type: 'claude', proxy: SHOWN });
  assert.strictEqual(library.templates.find((t) => t.id === 'lib').proxyHasCredentials, true, 'ENTER: a library save does look there');
  const { tpl } = await e.open();
  assert.strictEqual(e.save(formBody(tpl, { proxy: SHOWN })).ok, true);
  assert.strictEqual(e.onDisk().proxy, SHOWN);
  for (const was of ['{"type":"claude"}', `{"type":"claude","proxy":"${SHOWN}"}`]) {
    fs.writeFileSync(e.file, was);
    const typed = `{ "type":"codex", "proxy":"${SHOWN}" }\n`;
    await e.call('file:write', 'seat', e.file, typed, 1);
    assert.strictEqual(fs.readFileSync(e.file, 'utf8'), typed);
  }
});

test('a trailing slash removed from a bare proxy address is written as removed', async () => {
  const slash = 'http://127.0.0.1:9/';
  const bare = 'http://127.0.0.1:9';
  const e = mkEditor('clodex-t3452-a-', { type: 'claude', proxy: slash });
  const { tpl } = await e.open();
  assert.strictEqual(e.save(formBody(tpl, { proxy: bare })).ok, true);
  assert.strictEqual(e.onDisk().proxy, bare);
  fs.writeFileSync(e.file, `{ "type":"claude", "proxy":"${slash}" }\n`);
  const typed = `{ "type":"claude", "proxy":"${bare}" }\n`;
  await e.call('file:write', 'seat', e.file, typed, 1);
  assert.strictEqual(fs.readFileSync(e.file, 'utf8'), typed);
});
