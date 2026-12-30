'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const {
  PEER_NOTE, ownFactsLine, peerOfferLine, peerChoices, peerNameToAdd, selfLabelLine, offerFormProblem, storedBoxes, offerRecordFromForm, offerStatusText,
  runIsolationLine, runConsentText, offerRunnerFrom, RUN_PEER_NOTE, claimLines,
} = require('../renderer/lib/offer-view');
const { sanitizeBoxOffer } = require('../box-offer');

const MURMUR_ROW = {
  route: 'r1', provenance: 'hello', name: 'murmur', at: 1,
  offer: { scope: 'discovery', boxes: 2, open: true, kinds: ['container'], facts: { os: 'linux', arch: 'x64', cpus: 16, memMb: 65536, runtime: { platforms: ['linux/amd64'] } } },
};

test('the popover line for a peer names its slot count when it has one, never its boxes figure', () => {
  assert.strictEqual(peerOfferLine([MURMUR_ROW], 'murmur'), 'open now · linux/x64 · runtime linux/amd64');
  const slotted = { ...MURMUR_ROW, offer: { ...MURMUR_ROW.offer, boxes: 3, slots: 2 } };
  assert.strictEqual(peerOfferLine([slotted], 'murmur'), '2 slots · open now · linux/x64 · runtime linux/amd64');
  const closed = { ...MURMUR_ROW, offer: { ...MURMUR_ROW.offer, boxes: 3, slots: 1, open: false, facts: { ...MURMUR_ROW.offer.facts, runtime: null } } };
  assert.strictEqual(peerOfferLine([closed], 'murmur'), '1 slot · closed now · linux/x64 · no container runtime');
});

test('no popover line for a peer without an offer row, or with only an announce row', () => {
  assert.strictEqual(peerOfferLine([MURMUR_ROW], 'laptop'), null);
  assert.strictEqual(peerOfferLine([], 'murmur'), null);
  assert.strictEqual(peerOfferLine([{ ...MURMUR_ROW, provenance: 'announce' }], 'murmur'), null);
});

test('the facts line shows os/arch, cores, memory and the runtime or none found', () => {
  assert.strictEqual(
    ownFactsLine({ os: 'darwin', arch: 'arm64', cpus: 10, memMb: 32768, runtime: { platforms: ['linux/arm64'] } }),
    'darwin/arm64 · 10 cores · 32 GB memory · container runtime linux/arm64',
  );
  assert.strictEqual(
    ownFactsLine({ os: 'linux', arch: 'x64', cpus: 2, memMb: 512, runtime: null }),
    'linux/x64 · 2 cores · 512 MB memory · container runtime: none found',
  );
});

test('the facts line shows the runtime capacity its boxes share, with the host beside it only when it differs', () => {
  assert.strictEqual(
    ownFactsLine({ os: 'darwin', arch: 'arm64', cpus: 14, memMb: 49152, runtime: { platforms: ['linux/arm64'], cpus: 8, memMb: 21094 } }),
    'darwin/arm64 · linux/arm64 boxes · 8 cores · 21 GB (host: 14 cores, 48 GB)',
  );
  assert.strictEqual(
    ownFactsLine({ os: 'linux', arch: 'x64', cpus: 16, memMb: 65536, runtime: { platforms: ['linux/amd64'], cpus: 16, memMb: 65400 } }),
    'linux/x64 · linux/amd64 boxes · 16 cores · 64 GB',
  );
  const rich = { ...MURMUR_ROW, offer: { ...MURMUR_ROW.offer, facts: { ...MURMUR_ROW.offer.facts, runtime: { platforms: ['linux/amd64'], cpus: 8, memMb: 21094 } } } };
  assert.strictEqual(peerOfferLine([rich], 'murmur'), 'open now · linux/x64 · linux/amd64 boxes · 8 cores · 21 GB (host: 16 cores, 64 GB)');
});

test('the peer note says the list is not an access control and how a dialing node is named', () => {
  assert.strictEqual(PEER_NOTE, 'This list decides which peers are shown this offer. It is not an access control. Nothing runs on this machine because of it yet. A node that dials this machine is named by its own label, which is its wire label (CLODEX_LABEL, or a name taken from the host).');
  assert.ok(!/can use/.test(PEER_NOTE));
  assert.strictEqual(selfLabelLine('laptop'), "This machine's label is laptop: a node it dials sees it by that name.");
  assert.strictEqual(selfLabelLine(null), '');
});

test('peer choices list configured peers, then dialed-in nodes with when they were seen, then stored names', () => {
  const rows = [
    { name: 'murmur', from: 'peer' }, { name: 'has space', from: 'peer' }, { name: 'laptop', from: 'peer' }, { name: 'murmur', from: 'peer' },
    { name: 'studio', from: 'dialed', seenAt: 1000 }, { name: 'attic', from: 'dialed', seenAt: 3 * 3600000 },
  ];
  const now = 3 * 3600000 + 120000;
  assert.deepStrictEqual(
    peerChoices(rows, { peers: [{ name: 'laptop' }, { name: 'gone' }, { name: 'studio' }] }, now),
    [
      { name: 'murmur', note: null, ticked: false },
      { name: 'laptop', note: null, ticked: true },
      { name: 'studio', note: 'dials this machine, seen 3h ago', ticked: true },
      { name: 'attic', note: 'dials this machine, seen 2m ago', ticked: false },
      { name: 'gone', note: null, ticked: true },
    ],
  );
});

test('a stored ticked name that is neither configured nor seen is still listed and ticked', () => {
  assert.deepStrictEqual(peerChoices([], { peers: [{ name: 'gone' }] }, 0), [{ name: 'gone', note: null, ticked: true }]);
});

test('a typed name is trimmed and validated, and a duplicate is ignored', () => {
  assert.deepStrictEqual(peerNameToAdd(' laptop ', ['murmur']), { name: 'laptop' });
  assert.deepStrictEqual(peerNameToAdd('murmur', ['murmur']), { name: 'murmur', duplicate: true });
  for (const bad of ['', 'has space', '..', 'x'.repeat(65)]) {
    assert.deepStrictEqual(peerNameToAdd(bad, []), { error: 'a name is 1-64 letters, digits, dot, dash or underscore' }, bad);
  }
});

test('the form problem names the cause the sanitiser would refuse', () => {
  const base = { availability: 'schedule', peers: [] };
  assert.strictEqual(offerFormProblem({ ...base, boxes: '0', schedule: [] }), null);
  assert.strictEqual(offerFormProblem({ ...base, schedule: [{ days: [], from: '09:00', to: '17:00' }] }), 'a schedule window has no day ticked');
  assert.strictEqual(offerFormProblem({ ...base, schedule: [{ days: [1], from: '', to: '17:00' }] }), 'a schedule window has an empty time');
  assert.strictEqual(offerFormProblem({ ...base, schedule: [{ days: [1], from: '09:00', to: '09:00' }] }), 'a schedule window starts and ends at the same time');
  assert.strictEqual(offerFormProblem({ availability: 'always', schedule: [{ days: [] }], peers: Array.from({ length: 33 }, (_, i) => `n${i}`) }), 'more than 32 peers ticked');
  assert.strictEqual(offerFormProblem({ ...base, schedule: [{ days: [1], from: '22:00', to: '07:00' }] }), null);
});

test('the form record passes the sanitiser for always and schedule, scope discovery', () => {
  const always = offerRecordFromForm({ enabled: true, boxes: '3', availability: 'always', schedule: [{ days: [1], from: '09:00', to: '17:00' }], peers: ['murmur'] });
  assert.deepStrictEqual(always, { scope: 'discovery', enabled: true, boxes: 3, availability: 'always', peers: [{ name: 'murmur' }] });
  assert.deepStrictEqual(sanitizeBoxOffer(always), always);
  const sched = offerRecordFromForm({ enabled: false, boxes: '1', availability: 'schedule', schedule: [{ days: [5, 1], from: '22:00', to: '07:00' }], peers: [] });
  assert.deepStrictEqual(sched.schedule, [{ days: [1, 5], from: '22:00', to: '07:00' }]);
  assert.deepStrictEqual(sanitizeBoxOffer(sched), sched);
});

test('status text: forced, invalid stored, off, on', () => {
  assert.strictEqual(offerStatusText({ forced: true, warning: null, effective: null }), 'Set by environment (CLODEX_BOX_OFFER); change it there.');
  assert.strictEqual(offerStatusText({ forced: false, warning: 'stored offer invalid, treated as off', effective: null }), 'Stored offer invalid, treated as off.');
  assert.strictEqual(offerStatusText({ forced: false, warning: null, effective: null }), 'Off.');
  assert.strictEqual(offerStatusText({ forced: false, warning: null, effective: { enabled: true } }), 'Announced to the ticked peers at the next hello.');
});

test('the form record carries scope run only when run is chosen', () => {
  const run = offerRecordFromForm({ scope: 'run', enabled: true, boxes: '1', availability: 'always', schedule: [], peers: ['murmur'] });
  assert.deepStrictEqual(run, { scope: 'run', enabled: true, boxes: 1, availability: 'always', peers: [{ name: 'murmur' }] });
  assert.deepStrictEqual(sanitizeBoxOffer(run), run);
  assert.strictEqual(offerRecordFromForm({ scope: 'other', enabled: true, boxes: '1', availability: 'always', peers: [] }).scope, 'discovery');
});

test('the run line states the isolation in force, or that the runner is off', () => {
  assert.strictEqual(runIsolationLine({ status: 'running', isolation: 'none' }), "Jobs run through this machine's test runner, isolation none: suites run as this user, unisolated.");
  assert.strictEqual(runIsolationLine({ status: 'starting', isolation: 'user' }), "Jobs run through this machine's test runner, isolation user: suites run as a separate user account.");
  assert.strictEqual(runIsolationLine({ status: 'off', isolation: 'none' }), 'Test runner is off: nothing runs until it is turned on above.');
  assert.strictEqual(runIsolationLine(null), 'Test runner is off: nothing runs until it is turned on above.');
});

test('the run confirmation lists every peer being authorised and the isolation', () => {
  assert.strictEqual(
    runConsentText(['murmur', 'laptop'], { status: 'running', isolation: 'none' }),
    "These peers may run their teams' test jobs on this machine:\n  murmur\n  laptop\n\nJobs run through this machine's test runner, isolation none: suites run as this user, unisolated.\n\nAllow?",
  );
  assert.strictEqual(
    runConsentText([], { status: 'off', isolation: 'user' }),
    'No peer is ticked: no one may run test jobs here until one is.\n\nTest runner is off: nothing runs until it is turned on above.\n\nAllow?',
  );
});

const RUNNER_ROWS = [
  ['running with isolation none', { setting: null, forced: [], effective: { isolation: 'none', work: '/w' }, status: 'running' }, { status: 'running', isolation: 'none' }],
  ['starting with isolation user', { setting: null, forced: [], effective: { isolation: 'user', work: '/w' }, status: 'starting' }, { status: 'starting', isolation: 'user' }],
  ['off', { setting: null, forced: [], effective: { isolation: 'user', work: '/w' }, status: 'off' }, { status: 'off', isolation: 'user' }],
  ['no state', null, null],
];

for (const [label, st, want] of RUNNER_ROWS) {
  test(`offerRunnerFrom: ${label}`, () => {
    assert.deepStrictEqual(offerRunnerFrom(st), want);
  });
}

test('the run line gives the isolation and names the pull-only reach when phone access is off', () => {
  assert.strictEqual(runIsolationLine({ status: 'pull-only', isolation: 'none' }), "Jobs run through this machine's test runner, isolation none: suites run as this user, unisolated. Phone access is off: only leads this machine dials can reach the runner.");
  assert.strictEqual(runIsolationLine({ status: 'pull-only', isolation: 'user' }), "Jobs run through this machine's test runner, isolation user: suites run as a separate user account. Phone access is off: only leads this machine dials can reach the runner.");
});

test('the run peer note does not claim the list is exclusive', () => {
  assert.strictEqual(RUN_PEER_NOTE, 'The ticked peers may run test jobs here while the offer is on and open. A node that dials this machine is named by its own label, which is its wire label (CLODEX_LABEL, or a name taken from the host).');
});

test('claimLines gives one status line per claim row', () => {
  const now = 10 * 60000;
  assert.deepStrictEqual(claimLines([
    { name: 'murmur', state: 'claiming', lastClaim: now - 5000 },
    { name: 'desk', state: 'claiming', lastClaim: now - 3 * 60000 },
    { name: 'fresh', state: 'claiming', lastClaim: null },
    { name: 'far', state: 'not-connected', lastClaim: null },
    { name: 'off', state: 'runner-off', lastClaim: null },
  ], now), [
    'murmur: claiming, last claim just now',
    'desk: claiming, last claim 3m ago',
    'fresh: claiming, last claim not yet',
    'far: not connected',
    'off: runner mode off',
  ]);
  assert.deepStrictEqual(claimLines(null), []);
});

test('storedBoxes keeps the stored record boxes 3, and is 1 with no stored record or an out-of-range figure', () => {
  assert.strictEqual(storedBoxes({ stored: { boxes: 3 }, slots: 2 }), 3);
  assert.strictEqual(storedBoxes({ stored: null, slots: 2 }), 1);
  assert.strictEqual(storedBoxes(null), 1);
  assert.strictEqual(storedBoxes({ stored: { boxes: 17 } }), 1);
});
