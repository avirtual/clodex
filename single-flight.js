'use strict';

function singleFlightByKey(run) {
  const inFlight = new Map();
  return (key) => {
    const pending = inFlight.get(key);
    if (pending) return pending;
    const p = Promise.resolve()
      .then(() => run(key))
      .finally(() => { if (inFlight.get(key) === p) inFlight.delete(key); });
    inFlight.set(key, p);
    return p;
  };
}

module.exports = { singleFlightByKey };
