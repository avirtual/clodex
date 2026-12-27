'use strict';

const acorn = require('acorn');

const WRITES = new Set(['save', 'restore', 'archiveOldTickets']);

function boardMethods(source, { store = 'ticketsStore' } = {}) {
  const ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true });
  const methods = new Map();
  const visit = (n, cur) => {
    if (!n || typeof n.type !== 'string') return;
    let at = cur;
    if (!at && n.type === 'Property' && n.value.type === 'FunctionExpression') {
      at = { params: n.value.params.map((p) => (p.type === 'AssignmentPattern' ? p.left : p).name), store: new Set(), calls: new Set() };
      methods.set(n.key.name || n.key.value, at);
    }
    if (at && n.type === 'MemberExpression' && !n.computed) {
      if (n.object.type === 'Identifier' && n.object.name === store) at.store.add(n.property.name);
      if (n.object.type === 'ThisExpression') at.calls.add(n.property.name);
    }
    for (const k of Object.keys(n)) {
      const v = n[k];
      if (Array.isArray(v)) v.forEach((x) => visit(x, at)); else if (v && typeof v === 'object') visit(v, at);
    }
  };
  visit(ast, null);
  return methods;
}

function boardSavers(methods) {
  const writes = (m) => [...m.store].some((x) => WRITES.has(x));
  const takers = new Set();
  for (let grew = true; grew;) {
    grew = false;
    for (const [name, m] of methods) {
      if (takers.has(name) || !m.params.includes('tickets')) continue;
      if (writes(m) || [...m.calls].some((c) => takers.has(c))) { takers.add(name); grew = true; }
    }
  }
  const savers = [...methods].filter(([, m]) => writes(m) || [...m.calls].some((c) => takers.has(c))).map(([name]) => name);
  return { takers: [...takers].sort(), savers: savers.sort() };
}

module.exports = { boardMethods, boardSavers };
