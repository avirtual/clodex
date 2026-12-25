'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { createOperatorClients, READ_VERBS, ACT_VERBS, FILE_NAME } = require('../operator-clients');
const { registerIpcHandlers } = require('../ipc-handlers');
const { buildMenus } = require('../renderer/web/menubar');
const { recordingCtx } = require('./lib/menubar-ctx');
const { mkTmpRoot } = require('./lib/tmp-roots');
const {
  createOperatorClientsDialog, grantTable, grantsOf, parseScopes, VERB_GROUPS,
} = require('../renderer/lib/operator-clients-dialog');

class FakeEl {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.parent = null;
    this.ownText = '';
    this.className = '';
    this.dataset = {};
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.listeners = {};
    const self = this;
    const classes = () => new Set(self.className.split(/\s+/).filter(Boolean));
    this.classList = {
      add: (c) => { const s = classes(); s.add(c); self.className = [...s].join(' '); },
      remove: (c) => { const s = classes(); s.delete(c); self.className = [...s].join(' '); },
      contains: (c) => classes().has(c),
    };
  }

  set textContent(t) { this.ownText = String(t); this.children = []; }

  get textContent() { return this.ownText + this.children.map((c) => c.textContent).join(''); }

  append(...kids) {
    for (const k of kids) {
      if (k.parent) k.parent.children = k.parent.children.filter((c) => c !== k);
      k.parent = this;
      this.children.push(k);
    }
  }

  replaceChildren(...kids) {
    for (const c of this.children) c.parent = null;
    this.children = [];
    this.ownText = '';
    this.append(...kids);
  }

  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }

  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }

  fire(type, ev = {}) { return Promise.all((this.listeners[type] || []).map((fn) => fn({ target: this, ...ev }))); }

  focus() {}
}

function walk(node, out = []) {
  out.push(node);
  for (const c of node.children) walk(c, out);
  return out;
}

const find = (root, pred) => walk(root).filter(pred);
const byAct = (root, act) => find(root, (n) => n.dataset.act === act);
const textAndValues = (root) => walk(root).map((n) => `${n.ownText}\u0000${n.value}`).join('\n');
const settle = () => new Promise((r) => setImmediate(r));

function fakeDoc() {
  const body = new FakeEl('body');
  return { body, createElement: (tag) => new FakeEl(tag) };
}

function ipcStore(surface) {
  const dir = mkTmpRoot('opc-dialog-');
  let clock = 5000;
  const clients = createOperatorClients({ dir, fs, crypto, now: () => clock++ });
  const handlers = new Map();
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn),
    log: { info() {}, warn() {}, error() {} },
    notifications: { list: () => [], onChange() {} },
    operatorClients: clients,
    surfaceOfSender: () => surface,
  });
  const call = (ch, ...a) => handlers.get(ch)({ id: 'sender' }, ...a);
  return { clients, file: path.join(dir, FILE_NAME), call };
}

function harness({ surface = 'desktop', teams = ['alpha'] } = {}) {
  const s = ipcStore(surface);
  const calls = [];
  const copied = [];
  const nodeTeams = teams.slice();
  const api = {
    opClientsList: async (...a) => { calls.push(['opClientsList', a]); return s.call('opClients:list', ...a); },
    opClientsCreate: async (...a) => { calls.push(['opClientsCreate', a]); return s.call('opClients:create', ...a); },
    opClientsRevoke: async (...a) => { calls.push(['opClientsRevoke', a]); return s.call('opClients:revoke', ...a); },
    opClientsRemove: async (...a) => { calls.push(['opClientsRemove', a]); return s.call('opClients:remove', ...a); },
    opClientsSetGrants: async (...a) => { calls.push(['opClientsSetGrants', a]); return s.call('opClients:setGrants', ...a); },
    teamNames: async () => { calls.push(['teamNames', []]); return { ok: true, names: nodeTeams.slice() }; },
  };
  const doc = fakeDoc();
  const dialog = createOperatorClientsDialog({
    api, doc, clipboard: { writeText: async (t) => { copied.push(t); } }, fmtTime: (ms) => `t${ms}`,
  });
  return { ...s, api, calls, copied, doc, dialog, nodeTeams };
}

async function openAndCreate(h, label) {
  h.dialog.open();
  await settle();
  const overlay = h.doc.body.children[0];
  const input = find(overlay, (n) => n.dataset.f === 'label')[0];
  input.value = label;
  await byAct(overlay, 'create')[0].fire('click');
  await settle();
  return overlay;
}

test('the verb columns are exactly the verbs the store accepts, acts last and under their own heading', () => {
  assert.deepStrictEqual(VERB_GROUPS.flatMap((g) => g.verbs).slice().sort(), [...READ_VERBS, ...ACT_VERBS].sort());
  assert.deepStrictEqual(VERB_GROUPS.map((g) => g.title), ['Read', 'Events', 'Can message the lead as you', 'Can answer for you']);
  assert.deepStrictEqual(VERB_GROUPS[3].verbs, ['answer_permission']);
  assert.deepStrictEqual(VERB_GROUPS[2].verbs, ['message_lead', 'request_status']);
});

test('a team on this node with no grant shows unticked; a granted team gone from the node is still listed', () => {
  const rows = grantTable(['beta', 'alpha'], { grants: [{ team: 'alpha', verbs: ['message_lead', 'board'] }, { team: 'gone', verbs: ['events'] }] });
  assert.deepStrictEqual(rows, [
    { team: 'alpha', onNode: true, gone: false, verbs: ['board', 'message_lead'] },
    { team: 'beta', onNode: true, gone: false, verbs: [] },
    { team: 'gone', onNode: false, gone: false, verbs: ['events'] },
  ]);
  assert.deepStrictEqual(grantsOf(rows), [{ team: 'alpha', verbs: ['board', 'message_lead'] }, { team: 'gone', verbs: ['events'] }]);
  assert.deepStrictEqual(parseScopes(' notes, alpha  notes,,'), ['notes', 'alpha']);
});

test('a grant for a replaced team is its own row; it is kept unless the new team is ticked, which rebinds the name', () => {
  const rows = grantTable(['alpha'], { grants: [{ team: 'alpha', verbs: ['board'], gone: true }] });
  assert.deepStrictEqual(rows, [
    { team: 'alpha', onNode: true, gone: false, verbs: [] },
    { team: 'alpha', onNode: false, gone: true, verbs: ['board'] },
  ]);
  assert.deepStrictEqual(grantsOf(rows), [{ team: 'alpha', verbs: ['board'] }]);
  rows[0].verbs = ['team'];
  assert.deepStrictEqual(grantsOf(rows), [{ team: 'alpha', verbs: ['team'], rebind: true }]);
  rows[1].verbs = [];
  assert.deepStrictEqual(grantsOf(rows), [{ team: 'alpha', verbs: ['team'], rebind: true }]);
  rows[0].verbs = [];
  assert.deepStrictEqual(grantsOf(rows), []);
});

test('the key is on screen after create and gone from the dialog, the store and every call once it closes', async () => {
  const h = harness();
  const overlay = await openAndCreate(h, 'assistant');
  const created = h.calls.find((c) => c[0] === 'opClientsCreate');
  assert.deepStrictEqual(created, ['opClientsCreate', [{ label: 'assistant' }]]);
  const shownToken = find(overlay, (n) => n.className === 'opclients-token-value')[0];
  assert.ok(shownToken && /^opc_[0-9a-f]{64}$/.test(shownToken.value), 'ENTER: the created key is on screen');
  const token = shownToken.value;
  assert.ok(textAndValues(overlay).includes('This is shown once.'));
  const copy = byAct(overlay, 'copy')[0];
  await copy.fire('click');
  assert.deepStrictEqual(h.copied, [token]);

  h.dialog.close();
  assert.strictEqual(h.dialog.isOpen(), false);
  assert.deepStrictEqual(h.doc.body.children, []);
  assert.ok(!textAndValues(overlay).includes(token), 'the closed dialog tree holds no key');
  assert.ok(!fs.readFileSync(h.file, 'utf8').includes(token), 'the store holds only its hash');
  assert.ok(!JSON.stringify(h.calls).includes(token), 'no call carried the key back out');
  await copy.fire('click');
  assert.deepStrictEqual(h.copied, [token], 'a stale copy control has nothing left to copy');
});

test('Done drops the key while the dialog stays open', async () => {
  const h = harness();
  const overlay = await openAndCreate(h, 'assistant');
  const token = find(overlay, (n) => n.className === 'opclients-token-value')[0].value;
  assert.match(token, /^opc_/, 'ENTER: the key was shown');
  await byAct(overlay, 'token-done')[0].fire('click');
  assert.ok(h.dialog.isOpen());
  assert.ok(!textAndValues(overlay).includes(token));
});

test('the grant table round-trips through the store, and a team added later shows unticked', async () => {
  const h = harness({ teams: ['alpha'] });
  const overlay = await openAndCreate(h, 'assistant');
  const [row] = find(overlay, (n) => n.className === 'opclients-row');
  assert.ok(row, 'ENTER: the new client is listed');
  await byAct(row, 'perms')[0].fire('click');
  const box = (verb) => find(row, (n) => n.dataset.team === 'alpha' && n.dataset.verb === verb)[0];
  assert.strictEqual(box('message_lead').checked, false, 'acts start unticked');
  for (const verb of ['board', 'events', 'message_lead']) {
    box(verb).checked = true;
    await box(verb).fire('change');
  }
  find(row, (n) => n.dataset.f === 'records')[0].value = 'notes, alpha';
  find(row, (n) => n.dataset.f === 'inbox')[0].checked = true;
  await byAct(row, 'save')[0].fire('click');
  await settle();

  const [stored] = h.clients.list();
  assert.deepStrictEqual({ grants: stored.grants, records: stored.records, inbox: stored.inbox }, {
    grants: [{ team: 'alpha', verbs: ['board', 'events', 'message_lead'], teamId: null, gone: false }], records: ['notes', 'alpha'], inbox: true,
  });

  h.nodeTeams.push('beta');
  h.dialog.close();
  h.dialog.open();
  await settle();
  const again = h.doc.body.children[0];
  const [row2] = find(again, (n) => n.className === 'opclients-row');
  await byAct(row2, 'perms')[0].fire('click');
  const ticked = find(row2, (n) => n.dataset.verb && n.checked).map((n) => `${n.dataset.team}:${n.dataset.verb}`);
  assert.deepStrictEqual(ticked, ['alpha:board', 'alpha:events', 'alpha:message_lead']);
  assert.strictEqual(find(row2, (n) => n.dataset.team === 'beta').length, VERB_GROUPS.flatMap((g) => g.verbs).length);
  assert.strictEqual(find(row2, (n) => n.dataset.f === 'records')[0].value, 'notes, alpha');
  assert.strictEqual(find(row2, (n) => n.dataset.f === 'inbox')[0].checked, true);
});

test('revoke asks once, then the row reads revoked with no permissions or revoke control', async () => {
  const h = harness();
  const overlay = await openAndCreate(h, 'assistant');
  const [row] = find(overlay, (n) => n.className === 'opclients-row');
  await byAct(row, 'revoke')[0].fire('click');
  assert.strictEqual(h.clients.list()[0].revoked, null, 'asking writes nothing');
  await byAct(row, 'revoke-confirm')[0].fire('click');
  await settle();
  assert.strictEqual(h.clients.list()[0].revoked, 5001);
  const [after] = find(h.doc.body.children[0], (n) => n.className.startsWith('opclients-row '));
  assert.ok(after && after.textContent.includes('Revoked t5001'));
  assert.deepStrictEqual(byAct(after, 'perms').concat(byAct(after, 'revoke')), []);
});

test('only a revoked row offers Remove, which asks once and then drops the row', async () => {
  const h = harness();
  const overlay = await openAndCreate(h, 'assistant');
  const [row] = find(overlay, (n) => n.className === 'opclients-row');
  assert.ok(byAct(row, 'revoke').length === 1, 'ENTER: the live row has its controls');
  assert.deepStrictEqual(byAct(row, 'remove'), []);
  await byAct(row, 'revoke')[0].fire('click');
  await byAct(row, 'revoke-confirm')[0].fire('click');
  await settle();
  const [revoked] = find(overlay, (n) => n.className.startsWith('opclients-row '));
  await byAct(revoked, 'remove')[0].fire('click');
  await byAct(revoked, 'remove-cancel')[0].fire('click');
  assert.deepStrictEqual(byAct(revoked, 'remove-confirm'), []);
  await byAct(revoked, 'remove')[0].fire('click');
  assert.strictEqual(h.clients.list().length, 1, 'asking writes nothing');
  await byAct(revoked, 'remove-confirm')[0].fire('click');
  await settle();
  assert.deepStrictEqual(h.clients.list(), []);
  assert.ok(overlay.textContent.includes('assistant is removed.'));
  assert.ok(overlay.textContent.includes('No operator clients yet.'));
});

test('over a non-desktop surface the dialog shows the refusal, gets no key and writes nothing', async () => {
  const h = harness({ surface: 'web' });
  const before = fs.existsSync(h.file) ? fs.readFileSync(h.file, 'utf8') : null;
  const overlay = await openAndCreate(h, 'web client');
  assert.ok(h.calls.some((c) => c[0] === 'opClientsCreate'), 'ENTER: the create call was made');
  assert.ok(textAndValues(overlay).includes('operator clients are managed from the desktop app only'));
  assert.deepStrictEqual(find(overlay, (n) => n.className === 'opclients-token-value'), []);
  assert.strictEqual(fs.existsSync(h.file) ? fs.readFileSync(h.file, 'utf8') : null, before);
});

test('the browser menu bar has no route to the operator clients dialog', async () => {
  const { ctx, rec } = recordingCtx();
  const walkRows = async (rows) => {
    for (const r of rows) {
      if (r.run) r.run();
      if (r.submenu) await walkRows(await Promise.resolve(r.submenu()));
    }
  };
  for (const menu of buildMenus(ctx)) await walkRows(await Promise.resolve(menu.items()));
  const chans = rec.emits.map((e) => e[0]);
  assert.ok(chans.includes('request-open-peers-dialog'), 'ENTER: the walk reached the Window menu');
  assert.ok(!chans.includes('request-open-operator-clients'));
});
