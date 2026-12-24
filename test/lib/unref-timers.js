'use strict';

const { after } = require('node:test');

function unrefTimersAtEnd() {
  const live = new Set();
  let ended = false;
  for (const name of ['setTimeout', 'setInterval']) {
    const real = globalThis[name];
    const wrapped = (...args) => {
      const timer = real(...args);
      if (ended) timer.unref();
      else live.add(new WeakRef(timer));
      return timer;
    };
    globalThis[name] = Object.defineProperties(wrapped, Object.getOwnPropertyDescriptors(real));
  }
  after(() => {
    ended = true;
    for (const ref of live) ref.deref()?.unref();
  });
}

module.exports = { unrefTimersAtEnd };
