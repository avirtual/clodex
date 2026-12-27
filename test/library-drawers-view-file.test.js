'use strict';

const test = require('node:test');
const assert = require('node:assert');

function el() {
  const listeners = {};
  const e = {
    className: '', style: {}, value: '', children: [], dataset: {},
    classList: { add() {}, remove() {}, contains: () => false },
    appendChild(c) { e.children.push(c); return c; },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    fire(type) { return Promise.all((listeners[type] || []).map((fn) => fn({ stopPropagation() {} }))); },
    focus() {},
    querySelector: (sel) => (e.q[sel] = e.q[sel] || el()),
    q: {},
    querySelectorAll: () => [],
    innerHTML: '', textContent: '',
  };
  return e;
}

const flush = () => new Promise((r) => setImmediate(r));

async function rig(web, apiOver = {}) {
  const nodes = new Map();
  const byId = (id) => { if (!nodes.has(id)) nodes.set(id, el()); return nodes.get(id); };
  const opens = {};
  const alerts = [];
  const revealed = [];
  const viewed = [];
  const had = { d: global.document, w: global.window, a: global.alert };
  global.document = { getElementById: byId, createElement: el, addEventListener() {} };
  global.alert = (m) => alerts.push(String(m));
  global.window = {
    __CLODEX_WEB__: web,
    api: {
      listSkillLib: async () => [],
      fileReveal: (p) => revealed.push(p),
      onRequestOpenSkillsDrawer: (cb) => { opens.skills = cb; },
      onRequestOpenAgentsDrawer() {}, onRequestOpenExecDrawer() {}, onRequestOpenMcpDrawer() {},
      onRequestOpenPromptsDrawer() {}, onRequestOpenTemplatesDrawer() {},
      ...apiOver,
    },
  };
  delete require.cache[require.resolve('../renderer/library-drawers')];
  const { initLibraryDrawers } = require('../renderer/library-drawers');
  const sec = { id: 'p', name: 'p', dir: '/p', editable: false, names: ['alpha'] };
  initLibraryDrawers({
    getActiveSession: () => null, setAgentLibCache() {}, setSkillLibCache() {},
    openTemplateEditor() {}, bundleSectionsOf: (k) => (k === 'skills' ? [apiOver.sec || sec] : []),
    refreshPluginCatalog: async () => {}, openFile: (p) => viewed.push(p),
  });
  const restore = () => { global.document = had.d; global.window = had.w; global.alert = had.a; };
  return { byId, opens, alerts, revealed, viewed, restore };
}

const HOSTS = [
  { where: 'the web page', web: true, label: 'View file', viewed: ['/p/skills/alpha/SKILL.md'], revealed: [] },
  { where: 'the desktop', web: false, label: 'Reveal plugin folder', viewed: [], revealed: ['/p'] },
];

for (const h of HOSTS) {
  test(`a read-only bundle row on ${h.where} reads ${h.label}`, async () => {
    const r = await rig(h.web);
    try {
      r.opens.skills();
      await flush();
      const row = r.byId('skills-list').children.find((c) => c.className === 'prompt-item bundle-item');
      assert.ok(row, 'ENTER: the bundle row was drawn');
      assert.strictEqual(/<button data-action="reveal">([^<]*)<\/button>/.exec(row.innerHTML)[1], h.label);
      await row.q['[data-action="reveal"]'].fire('click');
      assert.deepStrictEqual([r.viewed, r.revealed], [h.viewed, h.revealed]);
    } finally { r.restore(); }
  });

  test(`opening a read-only bundle entry by name on ${h.where}`, async () => {
    const r = await rig(h.web);
    try {
      r.opens.skills({ plugin: 'p', name: 'alpha' });
      await flush();
      assert.deepStrictEqual([r.viewed, r.revealed], [h.viewed, h.revealed]);
    } finally { r.restore(); }
  });
}

for (const [where, web, tail] of [
  ['the web page', true, 'so edit the file on the node itself.'],
  ['the desktop', false, 'so use Reveal plugin folder and edit it in place.'],
]) {
  test(`the unreadable-file alert on ${where} ends "${tail}"`, async () => {
    const sec = { id: 'p', name: 'p', dir: '/p', editable: true, names: ['alpha'] };
    const r = await rig(web, { sec, filePeek: async () => ({ ok: true, binary: true }) });
    try {
      r.opens.skills({ plugin: 'p', name: 'alpha' });
      await flush();
      assert.strictEqual(r.alerts.length, 1, 'ENTER: the alert was raised');
      assert.ok(r.alerts[0].endsWith(tail), r.alerts[0]);
    } finally { r.restore(); }
  });
}
