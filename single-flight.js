'use strict';

function singleFlightByKey(run, afterQuiet = null) {
  const inFlight = new Map();
  return (key, { quiet = false } = {}) => {
    const pending = inFlight.get(key);
    if (pending) {
      if (quiet || !pending.quiet || !afterQuiet) return pending.result;
      if (!pending.shown) pending.shown = pending.result.then((value) => afterQuiet(key, value));
      return pending.shown;
    }
    const flight = { quiet, result: null, shown: null };
    flight.result = Promise.resolve()
      .then(() => run(key, { quiet }))
      .finally(() => { if (inFlight.get(key) === flight) inFlight.delete(key); });
    inFlight.set(key, flight);
    return flight.result;
  };
}

module.exports = { singleFlightByKey };
