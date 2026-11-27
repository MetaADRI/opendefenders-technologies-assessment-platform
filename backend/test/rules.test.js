import test from 'node:test';
import assert from 'node:assert/strict';
import { connectDecision, isLate, writtenOpenDecision, computeMaxDuration, GRACE_MS } from '../src/lib/rules.js';
import { generateToken, hashToken, tokensMatch } from '../src/lib/crypto.js';

const deadline = new Date('2026-01-01T10:00:00Z');

test('deadline grace: answers inside the deadline are accepted', () => {
  assert.equal(isLate(deadline, deadline), false);
  assert.equal(isLate(new Date(deadline.getTime() + GRACE_MS), deadline), false);
});

test('deadline grace: answers after deadline + 2s are rejected', () => {
  assert.equal(isLate(new Date(deadline.getTime() + GRACE_MS + 1), deadline), true);
  assert.equal(isLate(new Date(deadline.getTime() + 60_000), deadline), true);
});

const essaySection = { type: 'essay', choose_n: 2 };
const shortSection = { type: 'short', choose_n: null };

test('essay: a third question cannot be opened', () => {
  const decision = writtenOpenDecision({
    section: essaySection, existing: null, openedCount: 2, openServed: null, now: deadline,
  });
  assert.equal(decision.ok, false);
  assert.equal(decision.reason, 'choose_limit');
});

test('essay: an opened-and-expired question still counts, so a third stays locked', () => {
  const third = writtenOpenDecision({
    section: essaySection, existing: null, openedCount: 2, openServed: null, now: deadline,
  });
  assert.equal(third.reason, 'choose_limit');
});

test('short answers: all questions can be opened when choose_n is null', () => {
  const decision = writtenOpenDecision({
    section: shortSection, existing: null, openedCount: 14, openServed: null, now: deadline,
  });
  assert.equal(decision.ok, true);
});

test('a submitted question cannot be reopened', () => {
  const decision = writtenOpenDecision({
    section: shortSection, existing: { status: 'answered', deadline_at: deadline }, openedCount: 1,
    openServed: null, now: deadline,
  });
  assert.equal(decision.ok, false);
  assert.equal(decision.reason, 'locked');
});

test('an expired question cannot be reopened', () => {
  const decision = writtenOpenDecision({
    section: shortSection, existing: { status: 'expired', deadline_at: deadline }, openedCount: 1,
    openServed: null, now: deadline,
  });
  assert.equal(decision.ok, false);
  assert.equal(decision.reason, 'locked');
});

test('only one written question can be open at a time', () => {
  const decision = writtenOpenDecision({
    section: shortSection, existing: null, openedCount: 3, openServed: { question_id: 'x' }, now: deadline,
  });
  assert.equal(decision.ok, false);
  assert.equal(decision.reason, 'busy');
});

test('reopening the same question that is still running resumes it', () => {
  const decision = writtenOpenDecision({
    section: shortSection,
    existing: { status: 'served', deadline_at: new Date(deadline.getTime() + 5000) },
    openedCount: 1, openServed: null, now: deadline,
  });
  assert.equal(decision.ok, true);
  assert.equal(decision.resume, true);
});

test('reopening the same question after its deadline is refused', () => {
  const decision = writtenOpenDecision({
    section: shortSection,
    existing: { status: 'served', deadline_at: deadline },
    openedCount: 1, openServed: null, now: new Date(deadline.getTime() + 10_000),
  });
  assert.equal(decision.ok, false);
  assert.equal(decision.reason, 'expired');
});

test('refresh lock: first connect on an in-progress attempt is allowed', () => {
  assert.deepEqual(connectDecision({ status: 'in_progress', connectCount: 0 }), { ok: true });
});

test('refresh lock: a second connect is a reload and locks the attempt', () => {
  const decision = connectDecision({ status: 'in_progress', connectCount: 1 });
  assert.equal(decision.locked, true);
  assert.equal(decision.reason, 'reload');
});

test('refresh lock: a refresh cannot re-lock or reopen an already locked attempt', () => {
  const decision = connectDecision({ status: 'blocked_refresh', connectCount: 1 });
  assert.equal(decision.locked, true);
  assert.equal(decision.reason, 'reload');
});

test('refresh lock: an exam that has not started is not a reload', () => {
  assert.equal(connectDecision({ status: 'ready', connectCount: 0 }).locked, true);
  assert.equal(connectDecision({ status: 'submitted', connectCount: 1 }).closed, true);
});

test('maximum duration respects the choose-N count for sections', () => {
  const minutes = computeMaxDuration([
    { question_count: 40, time_per_question_sec: 30 },
    { question_count: 15, time_per_question_sec: 105 },
    { question_count: 5, choose_n: 2, time_per_question_sec: 300 },
  ]);
  assert.equal(minutes, 56);
  assert.equal(computeMaxDuration([
    { question_count: 40, time_per_question_sec: 30 },
    { question_count: 15, time_per_question_sec: 105 },
    { question_count: 5, choose_n: 2, time_per_question_sec: 300 },
  ], 60), 60);
});

test('candidate tokens are random and only the hash matches', () => {
  const token = generateToken();
  const other = generateToken();
  assert.notEqual(token, other);
  assert.notEqual(hashToken(token), token);
  assert.equal(tokensMatch(token, hashToken(token)), true);
  assert.equal(tokensMatch(other, hashToken(token)), false);
  assert.equal(tokensMatch('', hashToken(token)), false);
});
