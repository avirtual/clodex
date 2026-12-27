'use strict';

const test = require('node:test');
const assert = require('node:assert');

function el() {
  const listeners = {};
  const classes = new Set();
  const e = {
    className: '', style: {}, value: '', children: [], dataset: {},
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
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
      onRequestOpenAgentsDrawer: (cb) => { opens.agents = cb; },
      onRequestOpenPromptsDrawer: (cb) => { opens.prompts = cb; },
      onRequestOpenTemplatesDrawer: (cb) => { opens.templates = cb; },
      onRequestOpenExecDrawer() {}, onRequestOpenMcpDrawer() {},
      listAgents: async () => [], listPrompts: async () => [], listTeamPrompts: async () => [],
      listTemplates: async () => [], listPluginTemplates: async () => [], listTeamTemplates: async () => [],
      ...apiOver,
    },
  };
  delete require.cache[require.resolve('../renderer/library-drawers')];
  const { initLibraryDrawers } = require('../renderer/library-drawers');
  const sec = { id: 'p', name: 'p', dir: '/p', editable: false, names: ['alpha'] };
  initLibraryDrawers({
    getActiveSession: () => null, setAgentLibCache() {}, setSkillLibCache() {},
    openTemplateEditor() {}, bundleSectionsOf: () => [apiOver.sec || sec],
    refreshPluginCatalog: async () => {}, openFile: (p) => viewed.push(p),
  });
  const restore = () => { global.document = had.d; global.window = had.w; global.alert = had.a; };
  return { byId, opens, alerts, revealed, viewed, restore };
}

const HOSTS = [
  { where: 'the web page', web: true, label: 'View file', viewed: ['/p/skills/alpha/SKILL.md'], revealed: [], closed: true },
  { where: 'the desktop', web: false, label: 'Reveal plugin folder', viewed: [], revealed: ['/p'], closed: false },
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
      assert.strictEqual(r.byId('skills-drawer').classList.contains('hidden'), false, 'ENTER: the drawer is open');
      await row.q['[data-action="reveal"]'].fire('click');
      assert.deepStrictEqual([r.viewed, r.revealed], [h.viewed, h.revealed]);
      assert.strictEqual(r.byId('skills-drawer').classList.contains('hidden'), h.closed);
    } finally { r.restore(); }
  });

  test(`opening a read-only bundle entry by name on ${h.where}`, async () => {
    const r = await rig(h.web);
    try {
      r.opens.skills({ plugin: 'p', name: 'alpha' });
      await flush();
      assert.deepStrictEqual([r.viewed, r.revealed], [h.viewed, h.revealed]);
      assert.strictEqual(r.byId('skills-drawer').classList.contains('hidden'), h.closed);
    } finally { r.restore(); }
  });
}

for (const [kind, arg, drawer, file] of [
  ['agents', { plugin: 'p', name: 'alpha' }, 'agents-drawer', '/p/agents/alpha.md'],
  ['prompts', { plugin: 'p', name: 'alpha', kind: 'system' }, 'prompts-drawer', '/p/prompts/system/alpha.md'],
  ['prompts', { plugin: 'p', name: 'alpha', kind: 'append' }, 'prompts-drawer', '/p/prompts/append/alpha.md'],
  ['templates', { plugin: 'p', name: 'alpha' }, 'templates-drawer', '/p/templates/alpha.json'],
]) {
  test(`View file for ${file} closes ${drawer}`, async () => {
    const r = await rig(true);
    try {
      r.opens[kind](arg);
      await flush();
      assert.deepStrictEqual(r.viewed, [file]);
      assert.strictEqual(r.byId(drawer).classList.contains('hidden'), true);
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

for (const [where, web] of [['the web page', true], ['the desktop', false]]) {
  test(`an editable bundle row on ${where} offers Edit, and the save goes to the plugin`, async () => {
    const writes = [];
    const sec = { id: 'p', name: 'p', dir: '/p', editable: true, names: ['alpha'] };
    const r = await rig(web, {
      sec,
      filePeek: async (p) => ({ ok: true, content: `body of ${p}` }),
      writePluginBundleFile: async (...a) => { writes.push(a); return { ok: true }; },
    });
    try {
      r.opens.skills();
      await flush();
      const row = r.byId('skills-list').children.find((c) => c.className === 'prompt-item bundle-item');
      assert.ok(row, 'ENTER: the bundle row was drawn');
      assert.match(row.innerHTML, /<button data-action="edit">Edit<\/button>/);
      assert.doesNotMatch(row.innerHTML, /data-action="reveal"/);
      await row.q['[data-action="edit"]'].fire('click');
      await flush();
      assert.strictEqual(r.byId('skill-content').value, 'body of /p/skills/alpha/SKILL.md');
      await r.byId('skill-save').fire('click');
      await flush();
      assert.deepStrictEqual(writes, [['p', 'skills', 'alpha', 'body of /p/skills/alpha/SKILL.md']]);
      assert.deepStrictEqual([r.alerts, r.viewed, r.revealed], [[], [], []]);
    } finally { r.restore(); }
  });
}
