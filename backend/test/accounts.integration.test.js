import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import bcrypt from 'bcryptjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PASSWORD = 'Str0ng!Passphrase';
let db;
let server;
let base;
let adminToken;
let testId;
let sections;
let questionIds;
let correctOptionId;
let candidate;
let candidateToken;
let claimedAttempt;

async function api(pathname, { method = 'GET', body, attempt, candidate: candidateHeader, admin } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (attempt) headers['X-Attempt-Token'] = attempt;
  if (candidateHeader) headers['X-Candidate-Token'] = candidateHeader;
  if (admin) headers.Authorization = `Bearer ${admin}`;
  const res = await fetch(base + pathname, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  return { status: res.status, data };
}

async function addQuestion({ section, number, prompt, marks, options, correct, model_answer }) {
  const res = await api(`/api/admin/tests/${testId}/questions`, {
    method: 'POST', admin: adminToken,
    body: {
      section_id: sections[section], number, prompt, marks,
      model_answer: model_answer || null,
      options: options ? Object.entries(options).map(([label, text]) => ({
        label, text, is_correct: label === correct,
      })) : [],
    },
  });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data.question;
}

async function issueClaimCode(email) {
  const res = await api('/api/admin/attempt-claim-code', {
    method: 'POST', admin: adminToken, body: { email },
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data.code;
}

async function submittedAttempt(email, { status = 'submitted', linkMethod = null } = {}) {
  const { generateToken, hashToken } = await import('../src/lib/crypto.js');
  const token = generateToken();
  const { rows } = await db.query(
    `insert into attempts
       (test_id, token_hash, full_name, email, organisation, country, phone, job_title,
        status, approved_at, finished_at, link_method)
     values ($1,$2,'Legacy Candidate',$3,'ACME','NA','','',$4,now(),case when $4 in ('submitted','expired') then now() end,$5)
     returning id`,
    [testId, hashToken(token), email, status, linkMethod],
  );
  const attemptId = rows[0].id;
  for (const qid of Object.values(questionIds)) {
    await db.query(
      `insert into attempt_questions (attempt_id, question_id, served_at, deadline_at, status)
       values ($1,$2,now(),now() + interval '10 minutes','answered')`,
      [attemptId, qid],
    );
  }
  await db.query(
    `insert into answers (attempt_id, question_id, option_id, max_marks, submitted_at)
     values ($1,$2,$3,1,now())`,
    [attemptId, questionIds.mcq, correctOptionId],
  );
  const written = await db.query(
    `insert into answers (attempt_id, question_id, text_answer, max_marks, submitted_at)
     values ($1,$2,'A written answer',1,now()) returning id`,
    [attemptId, questionIds.written],
  );
  return { id: attemptId, token, writtenAnswerId: written.rows[0].id };
}

before(async () => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'accounts-integration-secret';
  process.env.ADMIN_EMAIL = 'admin@test.local';
  process.env.ADMIN_PASSWORD_HASH = await bcrypt.hash('secret123', 8);
  process.env.FRONTEND_ORIGIN = '*';

  db = new PGlite();
  const init = (await readFile(path.join(REPO, 'db/001_init.sql'), 'utf8'))
    .replace(/create extension[^;]+;/i, '');
  const accounts = await readFile(path.join(REPO, 'db/003_accounts_and_results.sql'), 'utf8');
  const reviews = await readFile(path.join(REPO, 'db/004_claim_codes_and_reviews.sql'), 'utf8');
  const mfa = await readFile(path.join(REPO, 'db/005_admin_mfa.sql'), 'utf8');
  const dir = await mkdtemp(path.join(tmpdir(), 'assesshub-accounts-'));
  await writeFile(path.join(dir, '001_init.sql'), init);
  await writeFile(path.join(dir, '003_accounts_and_results.sql'), accounts);
  await writeFile(path.join(dir, '004_claim_codes_and_reviews.sql'), reviews);
  await writeFile(path.join(dir, '005_admin_mfa.sql'), mfa);

  const { config } = await import('../src/config.js');
  config.migrationsDir = dir;
  const { setPool } = await import('../src/db.js');
  const { runMigrations } = await import('../src/migrate.js');
  const { createApp } = await import('../src/app.js');
  const run = async (text, params) => {
    if (!params && text.split(';').filter((s) => s.trim()).length > 1) {
      await db.exec(text);
      return { rows: [] };
    }
    return db.query(text, params);
  };
  const adapter = {
    query: run,
    connect: async () => ({ query: run, release() {} }),
    end: async () => db.close(),
  };
  setPool(adapter);
  await runMigrations(adapter);
  globalThis.__accountsMigrationDir = dir;

  server = createApp(adapter).listen(0);
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;

  const { totpCode } = await import('../src/lib/totp.js');
  const login = await api('/api/admin/login', {
    method: 'POST', body: { email: 'admin@test.local', password: 'secret123' },
  });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  const enrollment = await api('/api/admin/totp/enroll/start', {
    method: 'POST', body: { challenge: login.data.mfa_token },
  });
  assert.equal(enrollment.status, 200, JSON.stringify(enrollment.data));
  const confirm = await api('/api/admin/totp/enroll/confirm', {
    method: 'POST',
    body: {
      challenge: login.data.mfa_token,
      code: totpCode(enrollment.data.secret, Math.floor(Date.now() / 30_000)),
    },
  });
  assert.equal(confirm.status, 200, JSON.stringify(confirm.data));
  adminToken = confirm.data.token;

  const created = await api('/api/admin/tests', {
    method: 'POST', admin: adminToken, body: { name: 'Accounts Test', description: 'integration' },
  });
  testId = created.data.test.id;
  const sectionRes = await api(`/api/admin/tests/${testId}/sections`, {
    method: 'PUT', admin: adminToken,
    body: { sections: [
      { code: 'A', title: 'MCQ', type: 'mcq', time_per_question_sec: 60, mandatory: true, choose_n: null, marks_per_question: 1, position: 1 },
      { code: 'B', title: 'Written', type: 'short', time_per_question_sec: 60, mandatory: true, choose_n: null, marks_per_question: 1, position: 2 },
    ] },
  });
  assert.equal(sectionRes.status, 200, JSON.stringify(sectionRes.data));
  sections = Object.fromEntries(sectionRes.data.sections.map((s) => [s.code, s.id]));

  const mcq = await addQuestion({
    section: 'A', number: 1, prompt: 'Pick the right answer.', marks: 1,
    options: { A: 'Wrong', B: 'Right' }, correct: 'B',
  });
  const written = await addQuestion({
    section: 'B', number: 2, prompt: 'Explain your answer.', marks: 1,
    model_answer: 'Administrator-only guidance.',
  });
  questionIds = { mcq: mcq.id, written: written.id };
  const option = await db.query(
    'select id from options where question_id = $1 and is_correct = true', [mcq.id],
  );
  correctOptionId = option.rows[0].id;
  await api(`/api/admin/tests/${testId}/publish`, {
    method: 'POST', admin: adminToken, body: { published: true },
  });
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await db?.close();
  if (globalThis.__accountsMigrationDir) {
    await rm(globalThis.__accountsMigrationDir, { recursive: true, force: true });
  }
});

test('registration enforces strong passwords and unique emails', async () => {
  const weak = await api('/api/accounts/register', {
    method: 'POST', body: {
      full_name: 'Weak Password', email: 'weak@example.com', password: 'short',
    },
  });
  assert.equal(weak.status, 422);

  const registered = await api('/api/accounts/register', {
    method: 'POST', body: {
      full_name: 'Test Candidate', email: 'Candidate@Example.com',
      organisation: 'ACME', country: 'Namibia', password: PASSWORD,
    },
  });
  assert.equal(registered.status, 201, JSON.stringify(registered.data));
  assert.ok(registered.data.token);
  candidate = registered.data.candidate;
  candidateToken = registered.data.token;
  assert.equal(candidate.email, 'candidate@example.com');

  const duplicate = await api('/api/accounts/register', {
    method: 'POST', body: {
      full_name: 'Duplicate', email: 'candidate@example.com', password: PASSWORD,
    },
  });
  assert.equal(duplicate.status, 409);
});

test('login rejects bad passwords and issues sessions for good ones', async () => {
  const wrong = await api('/api/accounts/login', {
    method: 'POST', body: { email: candidate.email, password: 'Wr0ng!Passphrase' },
  });
  assert.equal(wrong.status, 401);
  const ok = await api('/api/accounts/login', {
    method: 'POST', body: { email: candidate.email, password: PASSWORD },
  });
  assert.equal(ok.status, 200);
  assert.ok(ok.data.token);
});

test('account attempts are owned and results stay hidden until release', async () => {
  const created = await api('/api/accounts/attempts', {
    method: 'POST', candidate: candidateToken, body: { test_id: testId },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));

  const overview = await api('/api/accounts/overview', { candidate: candidateToken });
  assert.equal(overview.status, 200);
  assert.equal(overview.data.attempts.length, 1);
  assert.equal(overview.data.attempts[0].phase, 'in_progress');

  const hidden = await api(`/api/accounts/attempts/${created.data.attempt_id}/result`, {
    candidate: candidateToken,
  });
  assert.equal(hidden.status, 403);

  const other = await submittedAttempt('other@example.com');
  const foreign = await api(`/api/accounts/attempts/${other.id}/result`, { candidate: candidateToken });
  assert.equal(foreign.status, 404);
});

test('a submitted attempt can only be claimed by its own email', async () => {
  const attempt = await submittedAttempt('claim@example.com');
  const mismatch = await api('/api/accounts/claim', {
    method: 'POST', attempt: attempt.token,
    body: {
      attempt_id: attempt.id, full_name: 'Wrong Person', email: 'someone@example.com', password: PASSWORD,
    },
  });
  assert.equal(mismatch.status, 403);

  const claimed = await api('/api/accounts/claim', {
    method: 'POST', attempt: attempt.token,
    body: {
      attempt_id: attempt.id, full_name: 'Claim Candidate', email: 'claim@example.com', password: PASSWORD,
    },
  });
  assert.equal(claimed.status, 201, JSON.stringify(claimed.data));
  claimedAttempt = { ...attempt, token: claimed.data.token, candidate_id: claimed.data.candidate_id };

  const overview = await api('/api/accounts/overview', { candidate: claimedAttempt.token });
  const owned = overview.data.attempts.find((a) => a.id === attempt.id);
  assert.ok(owned);
  assert.equal(owned.score, null);
  assert.equal(owned.max_marks, null);
  assert.equal(owned.percentage, null);
  assert.equal(owned.grade, null);

  const again = await api('/api/accounts/claim', {
    method: 'POST', attempt: attempt.token,
    body: {
      attempt_id: attempt.id, full_name: 'Claim Candidate', email: 'claim@example.com', password: PASSWORD,
    },
  });
  assert.equal(again.status, 409);

  const live = await api(`/api/admin/attempts/${attempt.id}`, { admin: adminToken });
  assert.equal(live.status, 200);
  assert.equal(live.data.attempt.candidate_id, claimed.data.candidate_id);
  assert.equal(live.data.attempt.link_method, 'claim');
});

test('marking recalculates totals and release gates the printable report', async () => {
  const premature = await api(`/api/admin/attempts/${claimedAttempt.id}/release`, {
    method: 'POST', admin: adminToken, body: { released: true },
  });
  assert.equal(premature.status, 409);

  const marked = await api(`/api/admin/answers/${claimedAttempt.writtenAnswerId}/mark`, {
    method: 'PUT', admin: adminToken, body: { score: 0.5, comment: 'Good detail.' },
  });
  assert.equal(marked.status, 200, JSON.stringify(marked.data));
  assert.equal(marked.data.totals.total, 1.5);
  assert.equal(marked.data.totals.maxMarks, 2);
  assert.equal(marked.data.totals.percentage, 75);
  assert.equal(marked.data.totals.grade, 'A+');

  const released = await api(`/api/admin/attempts/${claimedAttempt.id}/release`, {
    method: 'POST', admin: adminToken,
    body: { released: true, remarks: 'Well done.' },
  });
  assert.equal(released.status, 200);

  const result = await api(`/api/accounts/attempts/${claimedAttempt.id}/result`, {
    candidate: claimedAttempt.token,
  });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.attempt.remarks, 'Well done.');
  assert.equal(result.data.attempt.percentage, 75);
  assert.equal(result.data.attempt.grade, 'A+');
  assert.equal(result.data.show_answer_keys, false);
  assert.ok(result.data.questions.every((q) => q.answer_key === null));

  await api(`/api/admin/tests/${testId}`, {
    method: 'PATCH', admin: adminToken,
    body: { settings: { show_answer_keys: true } },
  });
  const withKeys = await api(`/api/accounts/attempts/${claimedAttempt.id}/result`, {
    candidate: claimedAttempt.token,
  });
  assert.equal(withKeys.data.show_answer_keys, true);
  assert.ok(withKeys.data.questions.some((q) => q.answer_key?.text));

  const withdrawn = await api(`/api/admin/attempts/${claimedAttempt.id}/release`, {
    method: 'POST', admin: adminToken, body: { released: false, remarks: '' },
  });
  assert.equal(withdrawn.status, 200);
  const hidden = await api(`/api/accounts/attempts/${claimedAttempt.id}/result`, {
    candidate: claimedAttempt.token,
  });
  assert.equal(hidden.status, 403);
});

test('admin recovery codes reset passwords and revoke old sessions', async () => {
  const candidates = await api('/api/admin/candidates', { admin: adminToken });
  assert.equal(candidates.status, 200);
  const target = candidates.data.candidates.find((c) => c.email === candidate.email);
  assert.ok(target);

  const issued = await api(`/api/admin/candidates/${target.id}/recovery-code`, {
    method: 'POST', admin: adminToken,
  });
  assert.equal(issued.status, 200);
  assert.ok(issued.data.code.length >= 16);

  const reset = await api('/api/accounts/recovery/confirm', {
    method: 'POST', body: {
      email: candidate.email, code: issued.data.code, password: 'N3w!Passphrase',
    },
  });
  assert.equal(reset.status, 200, JSON.stringify(reset.data));

  const stale = await api('/api/accounts/me', { candidate: candidateToken });
  assert.equal(stale.status, 401);

  const login = await api('/api/accounts/login', {
    method: 'POST', body: { email: candidate.email, password: 'N3w!Passphrase' },
  });
  assert.equal(login.status, 200);
});

test('issuing a new recovery code invalidates earlier codes', async () => {
  const email = 'recoverycodes@example.com';
  const passwordHash = await bcrypt.hash(PASSWORD, 8);
  const inserted = await db.query(
    `insert into candidates (email, password_hash, full_name, organisation, country, phone, job_title)
     values ($1,$2,'Recovery Codes','ACME','NA','','')
     returning id, email`,
    [email, passwordHash],
  );
  const target = inserted.rows[0];

  const first = await api(`/api/admin/candidates/${target.id}/recovery-code`, {
    method: 'POST', admin: adminToken,
  });
  const second = await api(`/api/admin/candidates/${target.id}/recovery-code`, {
    method: 'POST', admin: adminToken,
  });
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);

  const stale = await api('/api/accounts/recovery/confirm', {
    method: 'POST', body: {
      email, code: first.data.code, password: 'N3w!Passphrase2',
    },
  });
  assert.equal(stale.status, 401);

  const fresh = await api('/api/accounts/recovery/confirm', {
    method: 'POST', body: {
      email, code: second.data.code, password: 'N3w!Passphrase3',
    },
  });
  assert.equal(fresh.status, 200, JSON.stringify(fresh.data));
});

test('admin can link a legacy attempt once and never by name', async () => {
  const attempt = await submittedAttempt('legacy@example.com');
  const candidates = await api('/api/admin/candidates', { admin: adminToken });
  const target = candidates.data.candidates.find((c) => c.email === candidate.email);
  const linked = await api(`/api/admin/attempts/${attempt.id}/link`, {
    method: 'POST', admin: adminToken, body: { candidate_id: target.id },
  });
  assert.equal(linked.status, 200, JSON.stringify(linked.data));

  const again = await api(`/api/admin/attempts/${attempt.id}/link`, {
    method: 'POST', admin: adminToken, body: { candidate_id: target.id },
  });
  assert.equal(again.status, 409);

  const live = await submittedAttempt('live@example.com', { status: 'in_progress' });
  const refused = await api(`/api/admin/attempts/${live.id}/link`, {
    method: 'POST', admin: adminToken, body: { candidate_id: target.id },
  });
  assert.equal(refused.status, 409);
});

test('attempt lookup reveals only whether an email has claimable attempts', async () => {
  const none = await api('/api/accounts/attempt-lookup', {
    method: 'POST', body: { email: 'nobody@example.com' },
  });
  assert.equal(none.status, 200, JSON.stringify(none.data));
  assert.equal(none.data.attempted, false);
  assert.ok(!('count' in none.data));
  assert.equal(none.data.message, 'No test attempted. Create an account.');
  assert.ok(!('full_name' in none.data));
  assert.ok(!('email' in none.data));

  const attempt = await submittedAttempt('lookup@example.com');
  const found = await api('/api/accounts/attempt-lookup', {
    method: 'POST', body: { email: 'LOOKUP@example.com' },
  });
  assert.equal(found.status, 200, JSON.stringify(found.data));
  assert.equal(found.data.attempted, true);
  assert.ok(!('count' in found.data));
  assert.ok(!('full_name' in found.data));
  assert.ok(!('email' in found.data));
  assert.ok(attempt.id);
});

test('claim codes ignore attempts that are not finished', async () => {
  const active = await submittedAttempt('active@example.com', { status: 'in_progress' });
  const lookup = await api('/api/accounts/attempt-lookup', {
    method: 'POST', body: { email: 'active@example.com' },
  });
  assert.equal(lookup.status, 200, JSON.stringify(lookup.data));
  assert.equal(lookup.data.attempted, false);
  assert.ok(!('count' in lookup.data));

  const code = await api('/api/admin/attempt-claim-code', {
    method: 'POST', admin: adminToken, body: { email: 'active@example.com' },
  });
  assert.equal(code.status, 404);
  assert.ok(active.id);
});

test('an admin code is required to claim old attempts by email', async () => {
  const attempt = await submittedAttempt('claimcode@example.com');
  const missing = await api('/api/accounts/register', {
    method: 'POST', body: {
      full_name: 'Claim Code Candidate', email: 'claimcode@example.com', password: PASSWORD,
    },
  });
  assert.equal(missing.status, 403);

  const noAttempts = await api('/api/admin/attempt-claim-code', {
    method: 'POST', admin: adminToken, body: { email: 'no-attempts@example.com' },
  });
  assert.equal(noAttempts.status, 404);

  const code = await issueClaimCode('claimcode@example.com');
  assert.ok(code.length >= 16);
  const wrong = await api('/api/accounts/register', {
    method: 'POST', body: {
      full_name: 'Claim Code Candidate', email: 'claimcode@example.com', password: PASSWORD,
      claim_code: '0'.repeat(32),
    },
  });
  assert.equal(wrong.status, 401);

  const created = await api('/api/accounts/register', {
    method: 'POST', body: {
      full_name: 'Claim Code Candidate', email: 'claimcode@example.com', password: PASSWORD,
      claim_code: code,
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));

  const overview = await api('/api/accounts/overview', { candidate: created.data.token });
  assert.ok(overview.data.attempts.some((a) => a.id === attempt.id));

  const detail = await api(`/api/admin/attempts/${attempt.id}`, { admin: adminToken });
  assert.equal(detail.data.attempt.link_method, 'claim_code');
});

test('leaderboard is anonymous and highlights the signed-in candidate', async () => {
  const released = await api(`/api/admin/attempts/${claimedAttempt.id}/release`, {
    method: 'POST', admin: adminToken, body: { released: true, remarks: 'Well done.' },
  });
  assert.equal(released.status, 200, JSON.stringify(released.data));

  const board = await api('/api/accounts/leaderboard', { candidate: claimedAttempt.token });
  assert.equal(board.status, 200, JSON.stringify(board.data));
  assert.ok(board.data.leaderboard.length >= 1);
  const own = board.data.leaderboard.find((row) => row.is_you);
  assert.ok(own);
  assert.equal(own.attempt_id, claimedAttempt.id);
  for (const row of board.data.leaderboard) {
    assert.match(row.alias, /^Candidate \d{3}$/);
    assert.ok(!('full_name' in row));
    assert.ok(!('email' in row));
    if (!row.is_you) assert.ok(!('attempt_id' in row));
  }
});

test('candidates can request a question review and admins can resolve it', async () => {
  const created = await api(`/api/accounts/attempts/${claimedAttempt.id}/review-requests`, {
    method: 'POST', candidate: claimedAttempt.token,
    body: { question_id: questionIds.written, message: 'Please review the written mark.' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));

  const list = await api(`/api/accounts/attempts/${claimedAttempt.id}/review-requests`, {
    candidate: claimedAttempt.token,
  });
  assert.equal(list.status, 200);
  assert.equal(list.data.requests.length, 1);
  assert.equal(list.data.requests[0].question_number, 2);
  assert.equal(list.data.requests[0].status, 'open');

  const adminList = await api('/api/admin/review-requests?status=open', { admin: adminToken });
  assert.equal(adminList.status, 200);
  assert.ok(adminList.data.requests.some((r) => r.id === created.data.request.id));

  const detail = await api(`/api/admin/attempts/${claimedAttempt.id}`, { admin: adminToken });
  assert.equal(detail.data.review_requests.length, 1);

  const resolved = await api(`/api/admin/review-requests/${created.data.request.id}/resolve`, {
    method: 'POST', admin: adminToken,
    body: { status: 'resolved', response: 'Rechecked; score stands.' },
  });
  assert.equal(resolved.status, 200, JSON.stringify(resolved.data));

  const repeated = await api(`/api/admin/review-requests/${created.data.request.id}/resolve`, {
    method: 'POST', admin: adminToken,
    body: { status: 'rejected', response: 'Already handled.' },
  });
  assert.equal(repeated.status, 409);

  const after = await api(`/api/accounts/attempts/${claimedAttempt.id}/review-requests`, {
    candidate: claimedAttempt.token,
  });
  assert.equal(after.data.requests[0].status, 'resolved');
  assert.equal(after.data.requests[0].response, 'Rechecked; score stands.');
});

test('result marks use correctness flags, not option labels', async () => {
  const { rows: options } = await db.query(
    'select id, label, is_correct from options where question_id = $1 order by position',
    [questionIds.mcq],
  );
  const correct = options.find((o) => o.id === correctOptionId);
  const wrong = options.find((o) => !o.is_correct);
  assert.ok(correct && wrong);
  await db.query('update options set label = $1 where id = $2', [correct.label, wrong.id]);
  await db.query('update answers set option_id = $1 where attempt_id = $2 and question_id = $3',
    [wrong.id, claimedAttempt.id, questionIds.mcq]);

  const result = await api(`/api/accounts/attempts/${claimedAttempt.id}/result`, {
    candidate: claimedAttempt.token,
  });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  const mcq = result.data.questions.find((q) => q.id === questionIds.mcq);
  assert.equal(mcq.earned_marks, 0);
});
