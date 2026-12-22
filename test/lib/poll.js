'use strict';

async function turns(n) {
  for (let i = 0; i < n; i++) await new Promise((resolve) => { setImmediate(resolve); });
}

async function until(check, ms = 2000) {
  const end = performance.now() + ms;
  while (!check()) {
    if (performance.now() > end) return false;
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
  return true;
}

module.exports = { until, turns };
