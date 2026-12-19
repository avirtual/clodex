'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { RemoteServer } = require('../remote');
const { createOperatorRecords } = require('../operator-records');
const { createLocalPorts, createRemotePorts } = require('../operator-assistant-ports.js');
const clodexRecords = require('../scripts/clodex-records');
const { writeScope } = require('./lib/records-fixture');
const { mkTmpRoot } = require('./lib/tmp-roots');

const PAGE = path.join(__dirname, '..', 'renderer', 'remote.html');
const OP = 'op-secret-made-up-0003';
const ASKED = 'nightly build duration time';

const rec = (id, at, lines, extra = []) => [
  `id: ${id}`, 'scope: nb', 'node: here', 'writer: nb-lead', `recorded_at: ${at}`, 'kind: decision', 'topics: ci', 'taken_by: self', ...extra, '',
  ...lines.map((l, i) => `c${i + 1} statement: ${l}`),
].join('\n') + '\n';

const NB = {
  'nb-20261201-aaaa': rec('nb-20261201-aaaa', '2026-12-01T09:00:00Z', ['The nightly build starts at two in the morning.']),
  'nb-20261205-bbbb': rec('nb-20261205-bbbb', '2026-12-05T09:00:00Z', ['The build cache lives on the big disk.']),
  'nb-20261210-cccc': rec('nb-20261210-cccc', '2026-12-10T09:00:00Z', ['The nightly build takes 14 minutes on the portable machine; measured over five runs.']),
  'nb-20261212-dddd': rec('nb-20261212-dddd', '2026-12-12T09:00:00Z', ['Lunch is served at noon.']),
  'nb-20261214-eeee': rec('nb-20261214-eeee', '2026-12-14T09:00:00Z', ['The cache moved to the small disk.'], ['supersedes: nb-20261205-bbbb all replaces']),
};

let root, server, port, opRecords;
const reached = [];

function get(pathname) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: pathname, headers: { authorization: `Bearer ${OP}` } }, (res) => {
      let data = '';
      res.on('data', (d) => { data += d; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(data) }));
    });
    r.on('error', reject);
    r.end();
  });
}

const pathOf = (route, query) => {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query || {})) qs.set(k, String(v));
  const s = qs.toString();
  return `/api/op/v1/${route.map(encodeURIComponent).join('/')}${s ? `?${s}` : ''}`;
};

const newNode = {
  forNode: () => ({
    async get(route, query) {
      const p = pathOf(route, query);
      reached.push(p);
      const r = await get(p);
      return r.status === 200 ? { ok: true, value: r.json } : { ok: false, code: r.status === 404 ? 'not found' : 'error', error: r.json.error, status: r.status };
    },
  }),
};

const oldNode = {
  forNode: () => ({
    async get(route, query) {
      reached.push(pathOf(route, query));
      const out = opRecords.list(route[1], { q: query.q, limit: query.limit });
      return { ok: true, value: { ok: true, scope: route[1], total: out.total, records: out.records } };
    },
  }),
};

const remote = (client) => createRemotePorts({ client, baseUrlOf: () => 'http://m:7900' });

before(async () => {
  root = mkTmpRoot('records-most-');
  writeScope(root, 'nb', NB);
  opRecords = createOperatorRecords({ fs, path, recordsLib: clodexRecords, root });
  server = new RemoteServer({ port: 0, host: '127.0.0.1', pagePath: PAGE, token: OP, getSessions: () => [], opRecords });
  await server.start();
  port = server.port;
});

after(() => server.stop());

test('match=most ranks by distinct words held, ties newest first, drops records holding none, applies limit after ranking, and carries hits and status', async () => {
  const all = (await get(`/api/op/v1/records/nb?q=${encodeURIComponent(ASKED)}&match=most`)).json;
  assert.deepStrictEqual([all.match, all.total, all.records.map((r) => [r.id, r.hits, r.status])], ['most', 3, [
    ['nb-20261210-cccc', 2, 'open'],
    ['nb-20261201-aaaa', 2, 'open'],
    ['nb-20261205-bbbb', 1, 'superseded by nb-20261214-eeee on 2026-12-14'],
  ]]);
  assert.deepStrictEqual(all.records[0], {
    id: 'nb-20261210-cccc', kind: 'decision', topics: ['ci'], taken_by: 'self', writer: 'nb-lead', recorded_at: '2026-12-10T09:00:00Z', at: null, hits: 2, status: 'open',
  });
  const two = (await get(`/api/op/v1/records/nb?q=${encodeURIComponent(ASKED)}&match=most&limit=2`)).json;
  assert.deepStrictEqual([two.total, two.records.map((r) => r.id)], [3, ['nb-20261210-cccc', 'nb-20261201-aaaa']]);
  const cache = (await get('/api/op/v1/records/nb?q=cache&match=most')).json;
  assert.deepStrictEqual(cache.records.map((r) => [r.id, r.hits, r.status]), [['nb-20261214-eeee', 1, 'open'], ['nb-20261205-bbbb', 1, 'superseded by nb-20261214-eeee on 2026-12-14']]);
});

test('without match the route keeps every-word results with no hits or status, and an unknown match is 400', async () => {
  const every = await get(`/api/op/v1/records/nb?q=${encodeURIComponent('nightly build')}`);
  assert.deepStrictEqual([every.status, 'match' in every.json, every.json.records.map((r) => Object.keys(r).join(','))], [200, false, [
    'id,kind,topics,taken_by,writer,recorded_at,at',
    'id,kind,topics,taken_by,writer,recorded_at,at',
  ]]);
  const none = await get(`/api/op/v1/records/nb?q=${encodeURIComponent(ASKED)}`);
  assert.deepStrictEqual([none.json.total, none.json.records], [0, []]);
  const bad = await get('/api/op/v1/records/nb?q=build&match=all');
  assert.deepStrictEqual([bad.status, bad.json], [400, { ok: false, error: 'bad match', match: 'all' }]);
});

const BEST = [
  'records nb: 2 matches, none with all 4 words; these have 2, best first; metadata only, read one whole with ids',
  'nb-20261210-cccc 2026-12-10 decision [ci] open',
  'nb-20261201-aaaa 2026-12-01 decision [ci] open',
].join('\n');

test('a four-word search on another machine finds the record holding two of the words, in one request asking for match=most', async () => {
  reached.length = 0;
  assert.strictEqual(await remote(newNode).records({ node: 'n1', scope: 'nb', text: ASKED }), BEST);
  assert.deepStrictEqual(reached, ['/api/op/v1/records/nb?q=nightly+build+duration+time&match=most&limit=200']);
});

test('the local search over the same records and words lists the same ids in the same order as the search on another machine', async () => {
  const lp = createLocalPorts({ ticketsStore: null, loadManifest: () => null, sessions: () => [], transcriptPath: () => null, tailMessages: () => null, execFile: () => {}, fs, path, notifications: null, recordsLib: clodexRecords, recordsRoot: root });
  assert.strictEqual(await lp.records({ scope: 'nb', text: ASKED }), BEST);
  assert.strictEqual(await remote(newNode).records({ node: 'n1', scope: 'nb', text: ASKED }), BEST);
});

test('an older node answering every word with nothing is asked once per word, longest first, at most six, and the ranking is done here', async () => {
  reached.length = 0;
  const out = await remote(oldNode).records({ node: 'n1', scope: 'nb', text: 'nightly build duration time cache portable measured minutes' });
  assert.deepStrictEqual(reached, [
    '/api/op/v1/records/nb?q=nightly+build+duration+time+cache+portable+measured+minutes&match=most&limit=200',
    '/api/op/v1/records/nb?q=duration&limit=200',
    '/api/op/v1/records/nb?q=portable&limit=200',
    '/api/op/v1/records/nb?q=measured&limit=200',
    '/api/op/v1/records/nb?q=nightly&limit=200',
    '/api/op/v1/records/nb?q=minutes&limit=200',
    '/api/op/v1/records/nb?q=build&limit=200',
  ]);
  assert.strictEqual(out, [
    'records nb: 1 match, none with all 8 words; these have 5, best first; that machine runs an older Clodex that searches only for every word, so each word was asked for alone and the ranking was done here; metadata only, no status from another machine; read one whole with ids',
    'nb-20261210-cccc 2026-12-10 decision [ci]',
  ].join('\n'));
  reached.length = 0;
  const tie = await remote(oldNode).records({ node: 'n1', scope: 'nb', text: ASKED });
  assert.strictEqual(reached.length, 5);
  assert.strictEqual(tie.split('\n').slice(1).join('\n'), 'nb-20261210-cccc 2026-12-10 decision [ci]\nnb-20261201-aaaa 2026-12-01 decision [ci]');
});

test('a single-word search on an older node makes one request', async () => {
  reached.length = 0;
  const out = await remote(oldNode).records({ node: 'n1', scope: 'nb', text: 'duration' });
  assert.deepStrictEqual(reached, ['/api/op/v1/records/nb?q=duration&match=most&limit=200']);
  assert.strictEqual(out, 'records nb: 0 matches holding every word, newest first; metadata only, no status from another machine; read one whole with ids');
});
