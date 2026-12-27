'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const { createOfferDirectory, createDialerLog, setNotifying } = require('../offer-directory');
const { RemoteServer } = require('../remote');
const { offerCallbacks } = require('../remote-wiring');

const VALID = { scope: 'discovery', enabled: true, boxes: 2, availability: 'always', peers: [{ name: 'murmur' }] };
const FACTS = { os: 'linux', arch: 'x64', cpus: 8, memMb: 16384, runtime: null };

function ipcFixture({ initial = null, forced = false, envOffer = null, rawStored, peers = [], dialers = createDialerLog(), suiteRunnerState, suiteClaimStatus, getSuiteEngine, logs = [] } = {}) {
  const handlers = new Map();
  const store = { boxOffer: initial, peers, terminalReports: 'on' };
  const calls = { set: [], broadcast: [] };
  const offerDirectory = createOfferDirectory();
  const { registerIpcHandlers } = require('../ipc-handlers');
  const deps = {
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn),
    enableTestBoxes: true,
    uiSettings: {
      get: () => store,
      set: (patch) => { calls.set.push(patch); Object.assign(store, patch); return store; },
    },
    agentDefaults: { getDefaultDeny: () => [], getDefaultSkillDeny: () => [], getDefaultBuiltinDeny: () => [] },
    manager: { _broadcast: (ch) => calls.broadcast.push(ch) },
    getBoxOffer: () => (forced ? envOffer : store.boxOffer),
    boxOfferForced: forced,
    readStoredBoxOffer: () => (rawStored === undefined ? store.boxOffer : rawStored),
    getOfferFacts: () => FACTS,
    readOfferFacts: async () => FACTS,
    ...(suiteRunnerState ? { suiteRunnerState } : {}),
    ...(suiteClaimStatus ? { suiteClaimStatus } : {}),
    ...(getSuiteEngine ? { getSuiteEngine } : {}),
    offerDirectory,
    dialers,
    SELF_LABEL: 'workbox',
    wirescope: { autoStartWanted: () => false, stop() {} },
    log: { info: (...a) => logs.push(a), warn() {}, error() {} },
  };
  const stub = () => () => {};
  registerIpcHandlers(new Proxy(deps, {
    get(target, prop) {
      if (typeof prop === 'string' && prop.startsWith('enable')) return target[prop];
      return prop in target ? target[prop] : stub();
    },
    has(target, prop) { return prop in target; },
  }));
  return { handlers, store, calls, offerDirectory, dialers };
}

test('offer:set stores a valid record and broadcasts offers-changed', async () => {
  const { handlers, store, calls } = ipcFixture();
  const set = handlers.get('offer:set');
  assert.strictEqual(typeof set, 'function', 'ENTER: offer:set is registered on the desktop surface');
  const res = await set({}, VALID);
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(store.boxOffer, VALID);
  assert.deepStrictEqual(calls.broadcast, ['offers-changed']);
  assert.deepStrictEqual(res.state, { self: 'workbox', stored: VALID, effective: VALID, forced: false, warning: null, facts: FACTS, peers: [], runner: null, slots: null, claims: [] });
});

test('with a runner attached, offer:set stores the typed boxes, logs the slot total and no boxes figure, and offer:get carries the slots', async () => {
  const logs = [];
  const { handlers, store } = ipcFixture({ getSuiteEngine: () => ({ slotTotal: () => 2 }), logs });
  const res = await handlers.get('offer:set')({}, { ...VALID, boxes: 3 });
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(store.boxOffer, { ...VALID, boxes: 3 });
  assert.deepStrictEqual(logs, [['offers', 'box offer ON (2 slots, 1 peers)']]);
  assert.strictEqual(res.state.slots, 2);
  const plainLogs = [];
  const plain = ipcFixture({ logs: plainLogs });
  const plainRes = await plain.handlers.get('offer:set')({}, { ...VALID, boxes: 3 });
  assert.deepStrictEqual(plainLogs, [['offers', 'box offer ON (1 peers)']]);
  assert.strictEqual(plainRes.state.slots, null);
});

test('offer:set rejects an invalid record and leaves the stored one', async () => {
  const { handlers, store, calls } = ipcFixture({ initial: VALID });
  const before = structuredClone(store.boxOffer);
  const res = await handlers.get('offer:set')({}, { ...VALID, scope: 'build' });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.error, 'invalid box offer');
  assert.deepStrictEqual(store.boxOffer, before);
  assert.deepStrictEqual(calls.set, []);
  assert.deepStrictEqual(calls.broadcast, []);
});

test('offer:set refuses with the reason while CLODEX_BOX_OFFER forces the offer', async () => {
  const { handlers, store, calls } = ipcFixture({ initial: VALID, forced: true, envOffer: { ...VALID, boxes: 4 } });
  const res = await handlers.get('offer:set')({}, { ...VALID, boxes: 3 });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.error, 'the box offer is set by CLODEX_BOX_OFFER on this machine; change it there');
  assert.deepStrictEqual(store.boxOffer, VALID);
  assert.deepStrictEqual(calls.set, []);
  assert.strictEqual(res.state.forced, true);
  assert.deepStrictEqual(res.state.effective, { ...VALID, boxes: 4 });
});

test('offer:get reports an invalid stored offer as off', async () => {
  const { handlers } = ipcFixture({ initial: null, rawStored: { ...VALID, boxes: 99 }, peers: [{ label: 'murmur' }, { label: 'bad label' }] });
  const st = await handlers.get('offer:get')({});
  assert.deepStrictEqual(st, { self: 'workbox', stored: null, effective: null, forced: false, warning: 'stored offer invalid, treated as off', facts: FACTS, peers: [{ name: 'murmur', from: 'peer' }], runner: null, slots: null, claims: [] });
  const clean = ipcFixture({ initial: VALID });
  assert.strictEqual((await clean.handlers.get('offer:get')({})).warning, null);
});

test('offer:directory lists the own entry and the directory rows', () => {
  const { handlers, offerDirectory } = ipcFixture({ initial: VALID });
  const entry = { scope: 'discovery', boxes: 1, open: true, kinds: ['container'], facts: FACTS };
  offerDirectory.set({ provenance: 'hello', source: 'p1', name: 'murmur', offer: entry });
  const d = handlers.get('offer:directory')({});
  assert.deepStrictEqual(d.own, { scope: 'discovery', boxes: 2, open: true, kinds: ['container'], facts: FACTS });
  assert.deepStrictEqual(d.offers.map(({ route, at, ...r }) => r), [{ provenance: 'hello', name: 'murmur', offer: entry }]);
});

test('offer:directory own with a runner attached equals the listOffers own for the same inputs', () => {
  const CUSTOM = { fingerprint: '0123456789ab', label: 'gpu-box' };
  const getSuiteEngine = () => ({ slotTotal: () => 2, boxCustom: () => CUSTOM });
  const stored = { ...VALID, boxes: 3 };
  const { handlers, offerDirectory } = ipcFixture({ initial: stored, getSuiteEngine });
  const d = handlers.get('offer:directory')({});
  assert.deepStrictEqual(d.own, { scope: 'discovery', boxes: 2, slots: 2, custom: CUSTOM, open: true, kinds: ['container'], facts: FACTS });
  const listed = offerCallbacks({ getBoxOffer: () => stored, getOfferFacts: () => FACTS, offerDirectory, getSuiteEngine }).listOffers();
  assert.deepStrictEqual(d.own, listed.own);
});

test('settings:set drops a boxOffer key', () => {
  const { handlers, store, calls } = ipcFixture({ initial: null });
  const save = handlers.get('settings:set');
  assert.strictEqual(typeof save, 'function', 'ENTER: settings:set is registered');
  save({}, { boxOffer: VALID, theme: 'dark' });
  assert.deepStrictEqual(calls.set, [{ theme: 'dark' }]);
  assert.strictEqual(store.boxOffer, null);
});

test('the test-box handlers ride their own seam, not the drawer gate', () => {
  const capture = (enableTestBoxes) => {
    const registered = new Set();
    const target = { handle: (ch) => registered.add(ch), on: (ch) => registered.add(ch), enableDrawerServices: false, enableTestBoxes, enableLocalTerminal: true, enableCtl: true };
    require('../ipc-handlers').registerIpcHandlers(new Proxy(target, {
      get(t, prop) { return prop in t ? t[prop] : () => {}; },
      has(t, prop) { return prop in t; },
    }));
    return registered;
  };
  const off = capture(false);
  assert.ok(off.has('session:list'), 'ENTER: the registrar ran');
  assert.deepStrictEqual([...off].filter((ch) => ch.startsWith('offer:') || ch.startsWith('suiteRunner:')), []);
  const on = capture(true);
  assert.deepStrictEqual([...on].filter((ch) => ch.startsWith('offer:') || ch.startsWith('suiteRunner:')).sort(),
    ['offer:directory', 'offer:get', 'offer:set', 'suiteRunner:activity', 'suiteRunner:get', 'suiteRunner:output', 'suiteRunner:set']);
  assert.ok(!on.has('peer:wtermOpen'), 'the drawer gate stays shut');
});

test('the web host answers suiteRunner:get and offer:get and still refuses an unconfirmed run offer', async () => {
  const { createWebHost } = require('../web-host');
  const store = { boxOffer: null, suiteRunner: null, peers: [{ label: 'murmur' }], terminalReports: 'on' };
  const sets = [];
  const runner = { setting: null, forced: [], remoteEnabled: false, status: 'off', error: null };
  const handlers = new Map();
  const silent = { info() {}, warn() {}, error() {} };
  const host = createWebHost({
    engine: {
      stores: { uiSettings: { get: () => store, set: (patch) => { sets.push(patch); Object.assign(store, patch); return store; } } },
      enableTestBoxes: false,
      manager: { _broadcast() {} },
      getBoxOffer: () => store.boxOffer,
      boxOfferForced: false,
      readStoredBoxOffer: () => store.boxOffer,
      getOfferFacts: () => FACTS,
      readOfferFacts: async () => FACTS,
      suiteRunnerState: () => runner,
      offerDirectory: createOfferDirectory(),
      dialers: createDialerLog(),
      SELF_LABEL: 'workbox',
      wirescope: { autoStartWanted: () => false, stop() {} },
    },
    log: silent,
    port: 0,
    host: '127.0.0.1',
    userDataPath: os.tmpdir(),
    registerHandlers: (deps) => {
      const capture = { ...deps, handle: (ch, fn) => handlers.set(ch, fn), on: (ch, fn) => handlers.set(ch, fn) };
      require('../ipc-handlers').registerIpcHandlers(new Proxy(capture, {
        get(target, prop) {
          if (typeof prop === 'string' && prop.startsWith('enable')) return target[prop];
          return prop in target ? target[prop] : () => () => {};
        },
        has(target, prop) { return prop in target; },
      }));
    },
  });
  try {
    assert.ok(handlers.has('session:list'), "ENTER: the registrar ran against the web host's own deps");
    assert.ok(!handlers.has('peer:wtermOpen'), 'the drawer services stay off the web surface');
    assert.ok(handlers.has('drawer:armSelection'), 'the selection channels are on it');
    assert.deepStrictEqual(await handlers.get('suiteRunner:get')({}), { setting: null, forced: [], remoteEnabled: false, status: 'off', error: null });
    assert.deepStrictEqual(await handlers.get('offer:get')({}), {
      self: 'workbox', stored: null, effective: null, forced: false, warning: null, facts: FACTS,
      peers: [{ name: 'murmur', from: 'peer' }], runner: { status: 'off', isolation: null }, slots: null, claims: [],
    });
    const res = await handlers.get('offer:set')({}, { ...VALID, scope: 'run' });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.error, 'a run offer needs the confirmed list of the peers it authorises');
    assert.deepStrictEqual(sets, []);
    assert.strictEqual(store.boxOffer, null);
  } finally {
    host.close();
  }
});

test('no module but ipc-handlers writes the box offer setting', () => {
  const root = path.join(__dirname, '..');
  const writers = [];
  for (const d of ['.', 'cli', 'cli/src', 'renderer', 'renderer/lib']) {
    for (const f of fs.readdirSync(path.join(root, d))) {
      if (!f.endsWith('.js')) continue;
      const rel = path.join(d, f);
      if (/\.set\(\{\s*boxOffer\b/.test(fs.readFileSync(path.join(root, rel), 'utf8'))) writers.push(path.normalize(rel));
    }
  }
  assert.deepStrictEqual(writers, ['ipc-handlers.js']);
});

test('setNotifying calls back only when the listing changed', () => {
  const dir = createOfferDirectory();
  const entry = { scope: 'discovery', boxes: 1, open: true, kinds: ['container'], facts: FACTS };
  let n = 0;
  const onChange = () => { n += 1; };
  assert.strictEqual(setNotifying(dir, { provenance: 'hello', source: 'p1', name: 'murmur', offer: entry }, onChange), true);
  assert.strictEqual(n, 1);
  setNotifying(dir, { provenance: 'hello', source: 'p1', name: 'murmur', offer: entry }, onChange);
  assert.strictEqual(n, 1, 'a refresh of the same row is no change');
  setNotifying(dir, { provenance: 'hello', source: 'p1', name: 'murmur', offer: { ...entry, open: false } }, onChange);
  assert.strictEqual(n, 2);
  setNotifying(dir, { provenance: 'hello', source: 'p1', name: 'murmur', offer: null }, onChange);
  assert.strictEqual(n, 3);
});

function helloOrigin(port, origin) {
  const q = origin === undefined ? '' : `?origin=${encodeURIComponent(origin)}`;
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: `/api/peer/hello${q}` }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; });
      res.on('end', () => resolve(JSON.parse(text)));
    }).on('error', reject);
  });
}

async function startOfferNode(t, fx) {
  const server = new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: '/nonexistent', hostLabel: 'workbox', version: '9.9.9',
    getSessions: () => [], getTranscript: () => ({ ok: true, messages: [] }), send: () => ({ ok: true }),
    ...offerCallbacks({ getBoxOffer: () => fx.store.boxOffer, getOfferFacts: () => FACTS, offerDirectory: fx.offerDirectory, dialers: fx.dialers }),
  });
  await server.start();
  t.after(() => server.stop());
  return server.port;
}

test('a hello with a valid origin is listed by offer:get as dialed in; an invalid or missing origin is not', async (t) => {
  let clock = 1000;
  const fx = ipcFixture({ peers: [{ label: 'murmur' }], dialers: createDialerLog({ now: () => clock }) });
  const port = await startOfferNode(t, fx);
  await helloOrigin(port, 'laptop');
  clock = 2000;
  await helloOrigin(port, 'murmur');
  await helloOrigin(port, 'bad name');
  await helloOrigin(port, '..');
  await helloOrigin(port, '');
  await helloOrigin(port);
  const st = await fx.handlers.get('offer:get')({});
  assert.deepStrictEqual(st.peers, [
    { name: 'murmur', from: 'peer' },
    { name: 'laptop', from: 'dialed', seenAt: 1000 },
  ]);
});

test('the dialer log keeps the most recent 64 names and drops the oldest', () => {
  let clock = 0;
  const log = createDialerLog({ now: () => clock });
  for (let i = 0; i < 64; i += 1) { clock += 1; log.note(`node${i}`); }
  clock += 1;
  log.note('node0');
  clock += 1;
  assert.strictEqual(log.note('node64'), true);
  const names = log.list().map((d) => d.name);
  assert.strictEqual(names.length, 64);
  assert.deepStrictEqual(names.slice(0, 2), ['node64', 'node0']);
  assert.ok(!names.includes('node1'), 'node1 was the oldest and is dropped');
  assert.ok(names.includes('node2'));
  assert.strictEqual(log.note('bad name'), false);
});

test('a hand-added name round-trips through offer:set and is then served in hello to that origin', async (t) => {
  const { peerNameToAdd, offerRecordFromForm } = require('../renderer/lib/offer-view');
  const fx = ipcFixture({ peers: [{ label: 'murmur' }] });
  const add = peerNameToAdd('  laptop ', ['murmur']);
  assert.deepStrictEqual(add, { name: 'laptop' });
  const rec = offerRecordFromForm({ enabled: true, boxes: '2', availability: 'always', schedule: [], peers: [add.name] });
  const res = await fx.handlers.get('offer:set')({}, rec);
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(res.state.stored.peers, [{ name: 'laptop' }]);
  const port = await startOfferNode(t, fx);
  const hello = await helloOrigin(port, 'laptop');
  assert.deepStrictEqual(hello.offers, { own: { scope: 'discovery', boxes: 2, open: true, kinds: ['container'], facts: FACTS } });
  assert.ok(!('offers' in await helloOrigin(port, 'murmur')));
});

test('offer:set accepts a run record carrying the confirmed peer list, then refuses one without it', async () => {
  const { handlers, store, calls } = ipcFixture({ initial: VALID });
  const set = handlers.get('offer:set');
  const run = { ...VALID, scope: 'run', peers: [{ name: 'murmur' }, { name: 'laptop' }] };
  const ok = await set({}, run, { peers: ['laptop', 'murmur'] });
  assert.strictEqual(ok.ok, true, 'ENTER: the confirmed run write is accepted');
  assert.deepStrictEqual(store.boxOffer, run);
  const widened = { ...run, peers: [...run.peers, { name: 'studio' }] };
  for (const confirm of [undefined, {}, { peers: ['laptop', 'murmur'] }]) {
    const res = await set({}, widened, confirm);
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.error, 'a run offer needs the confirmed list of the peers it authorises');
  }
  assert.deepStrictEqual(store.boxOffer, run);
  assert.deepStrictEqual(calls.set, [{ boxOffer: run }]);
});

test('offer:get reports the test runner status and isolation the run scope would use', async () => {
  const suiteRunnerState = () => ({ setting: null, forced: [], effective: { isolation: 'none', work: '/w', boxImage: null }, status: 'running' });
  const { handlers } = ipcFixture({ initial: VALID, suiteRunnerState });
  assert.deepStrictEqual((await handlers.get('offer:get')({})).runner, { status: 'running', isolation: 'none' });
});

test('offer:get carries the claim status rows, and none when the status throws', async () => {
  const rows = [{ name: 'murmur', state: 'claiming', lastClaim: 1234 }, { name: 'desk', state: 'not-connected', lastClaim: null }];
  const { handlers } = ipcFixture({ initial: VALID, suiteClaimStatus: () => rows });
  assert.deepStrictEqual((await handlers.get('offer:get')({})).claims, rows);
  const broken = ipcFixture({ initial: VALID, suiteClaimStatus: () => { throw new Error('boom'); } });
  assert.deepStrictEqual((await broken.handlers.get('offer:get')({})).claims, []);
});

test('offer:set accepts a disabled run record without a confirmation', async () => {
  const { handlers, store } = ipcFixture({ initial: VALID });
  const off = { ...VALID, scope: 'run', enabled: false };
  const res = await handlers.get('offer:set')({}, off);
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(store.boxOffer, off);
});
