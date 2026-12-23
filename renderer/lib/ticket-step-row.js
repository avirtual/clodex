'use strict';

const { stepText } = require('../../ticket-step');

const loopStateOf = (step) => {
  if (!step) return null;
  if (step.code === 'working' || step.code === 'rework') return 'working';
  if (step.code === 'stopped' || step.code === 'merge-unverified') return 'stopped';
  return 'waiting';
};

const LOOP_TIPS = {
  working: 'The seat has the ticket',
  waiting: 'The seat is waiting on the ticket loop, there is nothing for it to do',
  stopped: 'The ticket loop stopped: the lead has to act',
};

function paintTicketStep(item, step, now) {
  const line = item.querySelector('.session-loop');
  if (!line) return;
  const state = loopStateOf(step);
  if (!state) {
    delete item.dataset.loop;
    line.textContent = '';
    delete line.dataset.tip;
    return;
  }
  item.dataset.loop = state;
  const text = stepText(step, now);
  if (line.textContent !== text) line.textContent = text;
  line.dataset.tip = `${text}\n${LOOP_TIPS[state]}`;
}

module.exports = { paintTicketStep };
