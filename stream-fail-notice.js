'use strict';

const STREAM_FAIL_NOTICE_AFTER = 3;

const CLASS_OF = new Map([
  [401, 'auth'], [403, 'auth'],
  [429, 'limit'],
  [400, 'invalid request'], [413, 'invalid request'], [422, 'invalid request'],
]);

function failClassOf(status) {
  if (CLASS_OF.has(status)) return CLASS_OF.get(status);
  return status >= 500 && status <= 599 ? 'overloaded' : 'other';
}

function nextFailStreak(prev, conversation, now) {
  if (!prev || prev.conversation !== conversation) return { conversation, count: 1, firstAt: now };
  return { ...prev, count: prev.count + 1 };
}

function failNoticeText({ team, seat, count, firstAt, now, status = null }) {
  const at = new Date(firstAt).toISOString().slice(11, 16);
  const minutes = Math.max(0, Math.floor((now - firstAt) / 60000));
  const http = Number.isInteger(status) ? `, HTTP ${status}` : '';
  return `[team ${team}] seat ${seat}: ${count} turns in a row failed, the first at ${at}Z (${minutes} min ago). `
    + `Error class: ${failClassOf(status)}${http}. No action was taken.`;
}

module.exports = { STREAM_FAIL_NOTICE_AFTER, failClassOf, nextFailStreak, failNoticeText };
