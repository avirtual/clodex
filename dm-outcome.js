'use strict';

function dmsOutcomeLabel(outcome) {
  if (outcome === 'sent') return 'accepted by peer';
  if (outcome == null || outcome === 'parked' || outcome === 'held' || outcome === 'unknown') return `${outcome || 'unknown'} (last known)`;
  return outcome;
}

module.exports = { dmsOutcomeLabel };
