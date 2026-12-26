'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { copyText } = require('../renderer/lib/copy-text');

function fakeDoc(execResult) {
  const log = [];
  const focused = { focus: () => log.push('focus:back') };
  const range = { id: 'range' };
  const selection = {
    rangeCount: 1,
    getRangeAt: () => range,
    removeAllRanges: () => log.push('ranges:cleared'),
    addRange: (r) => log.push(`ranges:added:${r.id}`),
  };
  const doc = {
    activeElement: focused,
    getSelection: () => selection,
    createElement: (tag) => {
      log.push(`create:${tag}`);
      const attrs = {};
      return {
        style: {},
        attrs,
        setAttribute: (k, v) => { attrs[k] = v; },
        focus: () => log.push('area:focus'),
        select: () => log.push('area:select'),
      };
    },
    body: {
      appendChild: (a) => log.push(`append:${a.value}:${'readonly' in a.attrs}:${a.style.left}:${a.style.display || 'shown'}`),
      removeChild: () => log.push('remove'),
    },
    execCommand: (cmd) => { log.push(`exec:${cmd}`); return execResult; },
  };
  return { doc, log };
}

const FALLBACK_LOG = [
  'create:textarea',
  'append:hello:true:-9999px:shown',
  'area:focus',
  'area:select',
  'exec:copy',
  'remove',
  'focus:back',
  'ranges:cleared',
  'ranges:added:range',
];

test('a resolving clipboard is used and no textarea is made', async () => {
  const written = [];
  const { doc, log } = fakeDoc(true);
  await copyText('hello', { nav: { clipboard: { writeText: async (t) => { written.push(t); } } }, doc });
  assert.deepStrictEqual(written, ['hello']);
  assert.deepStrictEqual(log, []);
});

test('with no clipboard the textarea is added, selected, removed, and focus and selection return', async () => {
  const { doc, log } = fakeDoc(true);
  await copyText('hello', { nav: {}, doc });
  assert.deepStrictEqual(log, FALLBACK_LOG);
});

test('with no clipboard and a refused copy command it rejects', async () => {
  const { doc, log } = fakeDoc(false);
  await assert.rejects(copyText('hello', { nav: {}, doc }), { name: 'Error', message: 'the browser gave no clipboard' });
  assert.deepStrictEqual(log, FALLBACK_LOG);
});

test('a rejecting clipboard falls back to the copy command', async () => {
  const { doc, log } = fakeDoc(true);
  const nav = { clipboard: { writeText: () => Promise.reject(new Error('NotAllowedError')) } };
  await copyText('hello', { nav, doc });
  assert.deepStrictEqual(log, FALLBACK_LOG);
});
