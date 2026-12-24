'use strict';

const acorn = require('acorn');

const SYNC = new Set(['spawnSync', 'execFileSync', 'execSync']);
const SPAWNERS = new Set([...SYNC, 'spawn', 'execFile', 'exec', 'fork', 'spawnText']);
const SHELLS = new Set(['exec', 'execSync']);
const HELPER = 'scratchNodeEnv';
const IMPORTED_LIMITS = new Set(['HOOK_SPAWN']);

function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const key of Object.keys(node)) {
    const v = node[key];
    if (Array.isArray(v)) for (const c of v) walk(c, visit);
    else if (v && typeof v.type === 'string') walk(v, visit);
  }
}

const calleeName = (c) => {
  if (c.type === 'Identifier') return c.name;
  if (c.type === 'MemberExpression' && !c.computed) return c.property.name;
  return '';
};

const isMember = (n, object, property) => n.type === 'MemberExpression' && !n.computed
  && n.object.name === object && n.property.name === property;

const keyName = (p) => p.key && (p.key.name || p.key.value);

const limits = (v) => !(v.type === 'Literal' && !v.value) && !(v.type === 'Identifier' && v.name === 'undefined');
const kills = (v) => limits(v) && !(v.type === 'Literal' && v.value !== 'SIGKILL' && v.value !== 9);

function fallbacksOf(pattern) {
  const out = new Map();
  walk(pattern, (n) => {
    if (n.type !== 'ObjectPattern') return;
    for (const p of n.properties) {
      if (p.type !== 'Property') continue;
      const defaulted = p.value.type === 'AssignmentPattern';
      const bound = defaulted ? p.value.left : p.value;
      if (SYNC.has(keyName(p))) out.set(bound.name, p.key);
      else if (defaulted) out.set(bound.name, p.value.right);
    }
  });
  return out;
}

function returnsOf(fn) {
  if (fn.body.type !== 'BlockStatement') return [fn.body];
  const out = [];
  const visit = (n) => {
    if (!n || typeof n.type !== 'string' || /Function/.test(n.type)) return;
    if (n.type === 'ReturnStatement' && n.argument) out.push(n.argument);
    for (const v of Object.values(n)) {
      if (Array.isArray(v)) v.forEach(visit);
      else visit(v);
    }
  };
  fn.body.body.forEach(visit);
  return out;
}

function scanChildren(source) {
  const ast = acorn.parse(source, {
    ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true, locations: true,
  });
  const decls = [];
  const scopes = [ast];
  const declare = (name, value, scope, fallback) => decls.push({ name, value, scope, fallback, at: value ? value.start : scope.start });
  const collect = (n) => {
    if (!n || typeof n.type !== 'string') return;
    const isFunction = /Function/.test(n.type);
    if (n.type === 'FunctionDeclaration') declare(n.id.name, n, scopes[scopes.length - 1]);
    const opens = isFunction || n.type === 'BlockStatement' || n.type === 'ForStatement' || n.type === 'ForOfStatement';
    if (opens) scopes.push(n);
    if (isFunction) {
      for (const p of n.params) {
        const bound = p.type === 'AssignmentPattern' ? p.left : p;
        const fallback = p.type === 'AssignmentPattern' && bound.type === 'Identifier' ? p.right : undefined;
        const each = fallbacksOf(bound);
        walk(bound, (x) => { if (x.type === 'Identifier') declare(x.name, null, n, each.get(x.name) || fallback); });
      }
    }
    if (n.type === 'VariableDeclarator') {
      if (n.id.type === 'Identifier') declare(n.id.name, n.init, scopes[scopes.length - 1]);
      else {
        const rest = n.id.type === 'ObjectPattern' ? n.id.properties.find((x) => x.type === 'RestElement') : null;
        const each = fallbacksOf(n.id);
        walk(n.id, (x) => {
          if (x.type === 'Identifier') declare(x.name, rest && x === rest.argument ? n.init : null, scopes[scopes.length - 1], each.get(x.name));
        });
      }
    }
    for (const v of Object.values(n)) {
      if (Array.isArray(v)) v.forEach(collect);
      else collect(v);
    }
    if (opens) scopes.pop();
  };
  collect(ast);

  const size = (d) => d.scope.end - d.scope.start;
  const lookup = (id) => decls
    .filter((d) => d.name === id.name && d.scope.start <= id.start && id.end <= d.scope.end)
    .sort((x, y) => size(x) - size(y) || y.at - x.at)[0];

  const follow = (id, seen, test) => {
    const d = lookup(id);
    return Boolean(d && d.value && !seen.has(d)) && test(d.value, new Set([...seen, d]));
  };

  function sets(key, ok, n, seen = new Set()) {
    if (n.type === 'Identifier') return IMPORTED_LIMITS.has(n.name) || follow(n, seen, (v, next) => sets(key, ok, v, next));
    if (n.type !== 'ObjectExpression') return false;
    return n.properties.reduce((set, p) => {
      if (p.type === 'SpreadElement') return set || sets(key, ok, p.argument, seen);
      return keyName(p) === key ? ok(p.value) : set;
    }, false);
  }

  function keepsNode(n, seen = new Set()) {
    if (isMember(n, 'process', 'env')) return true;
    if (n.type === 'Identifier') return follow(n, seen, keepsNode);
    if (/Function/.test(n.type)) return false;
    if (n.type === 'ObjectExpression') return n.properties.some((p) => p.type === 'SpreadElement' && keepsNode(p.argument, seen));
    if (n.type === 'ConditionalExpression') return keepsNode(n.consequent, seen) && keepsNode(n.alternate, seen);
    if (n.type !== 'CallExpression') return false;
    const name = calleeName(n.callee);
    if (name === HELPER) return true;
    if (name === 'assign') return n.arguments.some((a) => keepsNode(a, seen));
    return n.callee.type === 'Identifier' && follow(n.callee, seen, (fn, next) => {
      if (!/Function/.test(fn.type)) return false;
      const out = returnsOf(fn);
      return out.length > 0 && out.every((r) => keepsNode(r, next));
    });
  }

  function mentionsExecPath(node, seen = new Set()) {
    let found = false;
    walk(node, (n) => {
      if (isMember(n, 'process', 'execPath')) found = true;
      if (n.type !== 'Identifier') return;
      const d = lookup(n);
      if (d && d.value && !seen.has(d) && isMember(d.value, 'process', 'execPath')) found = true;
      seen.add(d);
    });
    return found;
  }

  function envsOf(n, seen = new Set()) {
    if (n.type === 'Identifier') {
      const d = lookup(n);
      return d && d.value && !seen.has(d) ? envsOf(d.value, new Set([...seen, d])) : [];
    }
    if (n.type === 'ConditionalExpression') return [...envsOf(n.consequent, seen), ...envsOf(n.alternate, seen)];
    if (n.type === 'LogicalExpression') return [...envsOf(n.left, seen), ...envsOf(n.right, seen)];
    if (n.type !== 'ObjectExpression') return [];
    return n.properties.flatMap((p) => {
      if (p.type === 'SpreadElement') return envsOf(p.argument, seen);
      return keyName(p) === 'env' ? [p.value] : [];
    });
  }

  function opaque(n, seen = new Set()) {
    if (n.type === 'ObjectExpression') {
      return n.properties.reduce((hidden, p) => {
        if (p.type === 'SpreadElement') return hidden || opaque(p.argument, seen);
        return keyName(p) === 'env' ? false : hidden;
      }, false);
    }
    if (n.type === 'ConditionalExpression') return opaque(n.consequent, seen) || opaque(n.alternate, seen);
    if (n.type === 'LogicalExpression') return (n.operator !== '&&' && opaque(n.left, seen)) || opaque(n.right, seen);
    if (n.type === 'Literal' || /Function/.test(n.type)) return false;
    if (n.type !== 'Identifier') return true;
    if (n.name === 'undefined' || IMPORTED_LIMITS.has(n.name)) return false;
    const d = lookup(n);
    if (d && d.value && /Function/.test(d.value.type)) return false;
    return !follow(n, seen, (v, next) => !opaque(v, next));
  }

  const isList = (n, seen = new Set()) => n.type === 'ArrayExpression'
    || (n.type === 'Identifier' && follow(n, seen, isList));

  const isCallback = (n, seen = new Set()) => /Function/.test(n.type)
    || (n.type === 'Identifier' && follow(n, seen, isCallback));

  const optionsOf = (name, args) => {
    const given = args.length && isCallback(args[args.length - 1]) ? args.slice(0, -1) : args;
    return given.slice(1).filter((a, i) => SHELLS.has(name) || i > 0 || (given.length < 3 && !isList(a)));
  };

  const aliasesSync = (callee) => {
    if (callee.type !== 'Identifier') return false;
    const d = lookup(callee);
    const target = d && (d.value || d.fallback);
    return Boolean(target) && SYNC.has(calleeName(target));
  };

  const noTimeout = [];
  const exits = [];
  const noKill = [];
  const bareEnv = [];
  walk(ast, (n) => {
    if (isMember(n, 'process', 'exit') || isMember(n, 'process', 'reallyExit')) exits.push({ line: n.loc.start.line });
    if (n.type !== 'CallExpression') return;
    const name = calleeName(n.callee);
    const sync = SYNC.has(name) || aliasesSync(n.callee);
    if (!sync && !SPAWNERS.has(name)) return;
    const rest = n.arguments.slice(1);
    const hit = { line: n.loc.start.line, call: n };
    if (sync) {
      if (!rest.some((a) => sets('timeout', limits, a))) noTimeout.push(hit);
      else if (!rest.some((a) => sets('killSignal', kills, a))) noKill.push(hit);
    }
    if (name !== 'fork' && !n.arguments.some((a) => mentionsExecPath(a))) return;
    const hidden = optionsOf(name, n.arguments).some((a) => opaque(a));
    if (hidden || rest.flatMap((a) => envsOf(a)).some((env) => !keepsNode(env))) bareEnv.push(hit);
  });
  return { noTimeout, noKill, bareEnv, exits };
}

module.exports = { scanChildren };
