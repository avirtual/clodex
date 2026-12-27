'use strict';

const { createPluginTemplateView } = require('../../plugin-template-view');
const { pluginTemplateRows } = require('../../plugin-prompt-refs');

const el = () => ({
  className: '', innerHTML: '', style: {}, value: '', children: [], dataset: {},
  classList: { add() {}, remove() {}, contains: () => false },
  appendChild() {}, addEventListener() {}, focus() {}, querySelector: () => el(), querySelectorAll: () => [],
});

async function openPluginTemplate(call, { id, dir, name, web = false }) {
  const had = { d: global.document, w: global.window, a: global.alert };
  const nodes = new Map();
  const opened = [];
  const alerts = [];
  const reads = [];
  let open;
  global.document = {
    getElementById: (k) => { if (!nodes.has(k)) nodes.set(k, el()); return nodes.get(k); }, createElement: el, addEventListener() {},
  };
  global.alert = (m) => alerts.push(String(m));
  const read = (channel) => async (...args) => { const got = await call(channel, ...args); reads.push(got); return got; };
  const noop = () => {};
  global.window = {
    __CLODEX_WEB__: web,
    api: {
      filePeek: read('file:peek'), listTemplates: read('templates:list'),
      onRequestOpenTemplatesDrawer: (cb) => { open = cb; },
      onRequestOpenSkillsDrawer: noop, onRequestOpenAgentsDrawer: noop, onRequestOpenPromptsDrawer: noop,
      onRequestOpenExecDrawer: noop, onRequestOpenMcpDrawer: noop,
    },
  };
  try {
    delete require.cache[require.resolve('../../renderer/library-drawers')];
    require('../../renderer/library-drawers').initLibraryDrawers({
      getActiveSession: () => null, setAgentLibCache: noop, setSkillLibCache: noop,
      openTemplateEditor: (...args) => opened.push(args),
      bundleSectionsOf: () => [{ id, name: id, dir, editable: true, names: [name] }],
      refreshPluginCatalog: async () => {}, openFile: noop,
    });
    await open({ plugin: id, name });
  } finally { global.document = had.d; global.window = had.w; global.alert = had.a; }
  return { tpl: opened.length === 1 ? opened[0][0] : null, opened, alerts, seen: JSON.stringify(reads) };
}

const templateDeps = ({ fs, path, templates, bundles, isTemplateFile = () => false }) => ({
  fs, path, templates,
  listAllTemplates: () => pluginTemplateRows(bundles()),
  fetchFilePeek: createPluginTemplateView({ fs, isTemplateFile }).peek,
  persistence: { list: () => [], get: () => null },
});

const formBody = (tpl, over = {}) => {
  const { id: _id, plugin: _plugin, pluginName: _pluginName, proxyHasCredentials: _shown, ...cfg } = tpl;
  return JSON.stringify({ ...cfg, ...over }, null, 2);
};

module.exports = { openPluginTemplate, templateDeps, formBody };
