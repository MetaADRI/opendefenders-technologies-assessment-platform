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
let db;
let server;
let base;
let adminToken;
let testId;
let sections;
let attempt;
let lockAttempt;

async function api(pathname, { method = 'GET', body, token, admin } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['X-Attempt-Token'] = token;
  if (admin) headers.Authorization = `Bearer ${admin}`;
  const res = await fetch(base + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  return { status: res.status, data };
}

async function candidate(pathname, opts = {}) {
  return api(`/api/attempts/${attempt.id}${pathname}`, { ...opts, token: attempt.token });
}

async function addQuestion({ section, number, prompt, marks, options, correct, model_answer }) {
  const res = await api(`/api/admin/tests/${testId}/questions`, {
    method: 'POST',
    admin: adminToken,
    body: {
      section_id: sections[section],
      number,
      prompt,
      marks,
      model_answer: model_answer || null,
      options: options
        ? Object.entries(options).map(([label, text]) => ({ label, text, is_correct: label === correct }))
        : [],
    },
  });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data.question;
}

before(async () => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'integration-secret';
  process.env.ADMIN_EMAIL = 'admin@test.local';
  process.env.ADMIN_PASSWORD_HASH = await bcrypt.hash('secret123', 8);
  process.env.FRONTEND_ORIGIN = '*';

  db = new PGlite();
  const migration = (await readFile(path.join(REPO, 'db/001_init.sql'), 'utf8'))
    .replace(/create extension[^;]+;/i, '');
  const dir = await mkdtemp(path.join(tmpdir(), 'assesshub-migrations-'));
  await writeFile(path.join(dir, '001_init.sql'), migration);
  await writeFile(path.join(dir, '003_accounts_and_results.sql'),
    await readFile(path.join(REPO, 'db/003_accounts_and_results.sql'), 'utf8'));
  await writeFile(path.join(dir, '004_claim_codes_and_reviews.sql'),
    await readFile(path.join(REPO, 'db/004_claim_codes_and_reviews.sql'), 'utf8'));
  await writeFile(path.join(dir, '005_admin_mfa.sql'),
    await readFile(path.join(REPO, 'db/005_admin_mfa.sql'), 'utf8'));

  const { config } = await import('../src/config.js');
  config.migrationsDir = dir;
  const { setPool } = await import('../src/db.js');
  const { runMigrations } = await import('../src/migrate.js');
  const { createApp } = await import('../src/app.js');

  // PGlite executes multi-statement scripts through exec(); single queries stay parameterised.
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
  globalThis.__migrationDir = dir;

  const app = createApp(adapter);
  server = app.listen(0);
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
    method: 'POST', admin: adminToken, body: { name: 'Engine Test', description: 'integration' },
  });
  testId = created.data.test.id;

  const sectionsRes = await api(`/api/admin/tests/${testId}/sections`, {
    method: 'PUT',
    admin: adminToken,
    body: {
      sections: [
        { code: 'A', title: 'Multiple choice', type: 'mcq', time_per_question_sec: 180, mandatory: true, choose_n: null, marks_per_question: 1, position: 1 },
        { code: 'B', title: 'Short answer', type: 'short', time_per_question_sec: 600, mandatory: true, choose_n: null, marks_per_question: 2, position: 2 },
        { code: 'C', title: 'Essay', type: 'essay', time_per_question_sec: 900, mandatory: false, choose_n: 2, marks_per_question: 15, position: 3 },
      ],
    },
  });
  assert.equal(sectionsRes.status, 200, JSON.stringify(sectionsRes.data));
  sections = Object.fromEntries(sectionsRes.data.sections.map((s) => [s.code, s.id]));

  await addQuestion({
    section: 'A', number: 1, prompt: 'What does RPO measure?', marks: 1,
    options: { A: 'Time to restore', B: 'Acceptable data loss', C: 'Cost', D: 'Backups' }, correct: 'B',
  });
  await addQuestion({
    section: 'A', number: 2, prompt: 'Which control limits lateral movement?', marks: 1,
    options: { A: 'Flat network', B: 'Segmentation', C: 'Longer passwords', D: 'No logging' }, correct: 'B',
  });
  await addQuestion({ section: 'B', number: 3, prompt: 'Explain chain of custody.', marks: 2, model_answer: 'A record of handling.' });
  await addQuestion({ section: 'B', number: 4, prompt: 'Define recovery point objective.', marks: 2 });
  await addQuestion({ section: 'C', number: 5, prompt: 'Essay one prompt about containment.', marks: 15 });
  await addQuestion({ section: 'C', number: 6, prompt: 'Essay two prompt about communications.', marks: 15 });
  await addQuestion({ section: 'C', number: 7, prompt: 'Essay three prompt about backups.', marks: 15 });

  const publish = await api(`/api/admin/tests/${testId}/publish`, {
    method: 'POST', admin: adminToken, body: { published: true },
  });
  assert.equal(publish.status, 200);
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await db?.close();
  if (globalThis.__migrationDir) await rm(globalThis.__migrationDir, { recursive: true, force: true });
});

test('public list shows only the published test and counts questions', async () => {
  const res = await api('/api/tests');
  assert.equal(res.status, 200);
  const found = res.data.tests.find((t) => t.id === testId);
  assert.ok(found);
  assert.equal(found.question_count, 7);
  assert.equal(found.max_duration_minutes, 56); // 2x3 + 2x10 + 2x15 (choose_n caps Section C)
});

test('full candidate flow respects deadlines, locks and essay limits', async () => {
  const request = await api('/api/requests', {
    method: 'POST', body: { test_id: testId, full_name: 'Test Candidate' },
  });
  assert.equal(request.status, 201);
  attempt = { id: request.data.attempt_id, token: request.data.token };

  const status = await candidate('/status');
  assert.equal(status.data.status, 'requested');

  assert.equal((await api(`/api/admin/attempts/${attempt.id}/approve`, { method: 'POST', admin: adminToken })).status, 200);

  const details = await candidate('/details', {
    method: 'POST',
    body: { full_name: 'Test Candidate', email: 'candidate@test.local', organisation: 'OpenDefenders', country: 'Namibia' },
  });
  assert.equal(details.status, 200, JSON.stringify(details.data));

  assert.equal((await candidate('/accept-instructions', { method: 'POST' })).status, 200);
  assert.equal((await candidate('/start', { method: 'POST' })).status, 200);

  const connect = await candidate('/connect', { method: 'POST' });
  assert.equal(connect.status, 200);
  assert.equal(connect.data.ok, true);

  const first = await candidate('/mcq/current');
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.question.number, 1);
  assert.equal(first.data.total, 2);
  assert.equal(first.data.done_count, 0);
  assert.ok(first.data.options.length === 4);
  assert.equal(JSON.stringify(first.data).includes('is_correct'), false);
  assert.equal(JSON.stringify(first.data).includes('Acceptable data loss'), true);

  // Deadline enforcement with grace: one second late is still accepted.
  await db.query(`update attempt_questions set deadline_at = now() - interval '1 second'
                   where attempt_id = $1 and status = 'served'`, [attempt.id]);
  const correctOption = first.data.options.find((o) => o.text === 'Acceptable data loss');
  const graceAnswer = await candidate('/mcq/answer', {
    method: 'POST', body: { question_id: first.data.question.id, option_id: correctOption.id },
  });
  assert.equal(graceAnswer.status, 200, JSON.stringify(graceAnswer.data));

  const second = await candidate('/mcq/current');
  assert.equal(second.data.question.number, 2);
  assert.equal(second.data.done_count, 1);

  // Beyond the grace window the answer is refused and the question expires.
  await db.query(`update attempt_questions set deadline_at = now() - interval '5 seconds'
                   where attempt_id = $1 and status = 'served'`, [attempt.id]);
  const lateOption = second.data.options[0];
  const late = await candidate('/mcq/answer', {
    method: 'POST', body: { question_id: second.data.question.id, option_id: lateOption.id },
  });
  assert.equal(late.status, 409);
  assert.equal(late.data.expired, true);

  const finishedMcq = await candidate('/mcq/current');
  assert.equal(finishedMcq.data.done, true);

  const index = await candidate('/written/index');
  assert.equal(index.status, 200);
  assert.equal(index.data.sections.length, 2);
  const indexJson = JSON.stringify(index.data);
  assert.equal(indexJson.includes('Explain chain of custody'), false, 'question text must stay hidden');
  assert.equal(indexJson.includes('model_answer'), false);

  const short = index.data.sections.find((s) => s.code === 'B');
  const q3 = short.questions.find((q) => q.number === 3);
  const opened = await candidate(`/written/${q3.id}/open`, { method: 'POST' });
  assert.equal(opened.status, 200, JSON.stringify(opened.data));
  assert.equal(opened.data.question.prompt, 'Explain chain of custody.');
  assert.equal(JSON.stringify(opened.data).includes('A record of handling'), false, 'model answer must not leak');

  // Draft autosave then early submit.
  assert.equal((await candidate(`/written/${q3.id}/draft`, {
    method: 'PUT', body: { text_answer: 'Draft text' },
  })).status, 200);
  const submitted = await candidate(`/written/${q3.id}/submit`, {
    method: 'POST', body: { text_answer: 'Chain of custody is a written record.' },
  });
  assert.equal(submitted.status, 200);
  assert.equal(submitted.data.auto_submitted, false);

  const reopen = await candidate(`/written/${q3.id}/open`, { method: 'POST' });
  assert.equal(reopen.status, 409);
  assert.equal(reopen.data.reason, 'locked');

  const q4 = short.questions.find((q) => q.number === 4);
  const q4open = await candidate(`/written/${q4.id}/open`, { method: 'POST' });
  assert.equal(q4open.status, 200, JSON.stringify(q4open.data));
  assert.equal((await candidate(`/written/${q4.id}/submit`, {
    method: 'POST', body: { text_answer: 'RPO is acceptable data loss.' },
  })).status, 200);

  // Only two essays may be opened; the third is locked once the first two are used.
  const essay = index.data.sections.find((s) => s.code === 'C');
  const e5 = essay.questions.find((q) => q.number === 5).id;
  const e6 = essay.questions.find((q) => q.number === 6).id;
  const e7 = essay.questions.find((q) => q.number === 7).id;
  assert.equal((await candidate(`/written/${e5}/open`, { method: 'POST' })).status, 200);
  assert.equal((await candidate(`/written/${e5}/submit`, { method: 'POST', body: { text_answer: 'Essay five.' } })).status, 200);
  assert.equal((await candidate(`/written/${e6}/open`, { method: 'POST' })).status, 200);

  // A second open question is refused while one is still running.
  const busy = await candidate(`/written/${e7}/open`, { method: 'POST' });
  assert.equal(busy.status, 409);
  assert.equal(busy.data.reason, 'busy');

  assert.equal((await candidate(`/written/${e6}/submit`, { method: 'POST', body: { text_answer: 'Essay six.' } })).status, 200);

  const third = await candidate(`/written/${e7}/open`, { method: 'POST' });
  assert.equal(third.status, 409);
  assert.equal(third.data.reason, 'choose_limit');

  const finished = await candidate('/finish', { method: 'POST' });
  assert.equal(finished.status, 200);

  const finalStatus = await candidate('/status');
  assert.equal(finalStatus.data.status, 'submitted');
});

test('MCQ answers are auto-scored and written answers can be marked', async () => {
  const detail = await api(`/api/admin/attempts/${attempt.id}`, { admin: adminToken });
  assert.equal(detail.status, 200, JSON.stringify(detail.data));
  assert.equal(Number(detail.data.attempt.mcq_score), 1, 'one of two MCQs was correct');

  const q3 = detail.data.questions.find((q) => q.number === 3);
  assert.equal(q3.text_answer, 'Chain of custody is a written record.');
  assert.equal(q3.auto_submitted, false);

  const mark = await api(`/api/admin/answers/${q3.answer_id}/mark`, {
    method: 'PUT', admin: adminToken, body: { score: 2, comment: 'Good.' },
  });
  assert.equal(mark.status, 200, JSON.stringify(mark.data));
  assert.equal(mark.data.totals.written, 2);
  assert.equal(mark.data.totals.total, 3);

  const tooHigh = await api(`/api/admin/answers/${q3.answer_id}/mark`, {
    method: 'PUT', admin: adminToken, body: { score: 99 },
  });
  assert.equal(tooHigh.status, 422);

  const exported = await fetch(`${base}/api/admin/attempts/export.csv`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(exported.status, 200);
  const csv = await exported.text();
  assert.match(csv, /Test Candidate/);
  assert.match(csv, /submitted/);
});

test('refresh lock blocks a second connect and the admin can allow a rewrite', async () => {
  const request = await api('/api/requests', {
    method: 'POST', body: { test_id: testId, full_name: 'Refresh Candidate' },
  });
  lockAttempt = { id: request.data.attempt_id, token: request.data.token };
  await api(`/api/admin/attempts/${lockAttempt.id}/approve`, { method: 'POST', admin: adminToken });
  await api(`/api/attempts/${lockAttempt.id}/details`, {
    method: 'POST', token: lockAttempt.token,
    body: { full_name: 'Refresh Candidate', email: 'refresh@test.local', organisation: 'OD', country: 'Zambia' },
  });
  await api(`/api/attempts/${lockAttempt.id}/accept-instructions`, { method: 'POST', token: lockAttempt.token });
  await api(`/api/attempts/${lockAttempt.id}/start`, { method: 'POST', token: lockAttempt.token });

  const first = await api(`/api/attempts/${lockAttempt.id}/connect`, { method: 'POST', token: lockAttempt.token });
  assert.equal(first.data.ok, true);
  const second = await api(`/api/attempts/${lockAttempt.id}/connect`, { method: 'POST', token: lockAttempt.token });
  assert.equal(second.data.locked, true);
  assert.equal(second.data.reason, 'reload');

  const status = await api(`/api/attempts/${lockAttempt.id}/status`, { token: lockAttempt.token });
  assert.equal(status.data.status, 'blocked_refresh');

  const detail = await api(`/api/admin/attempts/${lockAttempt.id}`, { admin: adminToken });
  assert.ok(detail.data.events.some((e) => e.type === 'page_reload_detected'));

  const rewrite = await api(`/api/admin/attempts/${lockAttempt.id}/allow-rewrite`, { method: 'POST', admin: adminToken });
  assert.equal(rewrite.status, 201, JSON.stringify(rewrite.data));
  assert.notEqual(rewrite.data.attempt.id, lockAttempt.id);

  const oldStatus = await api(`/api/attempts/${lockAttempt.id}/status`, { token: lockAttempt.token });
  assert.equal(oldStatus.data.rewrite.attempt_id, rewrite.data.attempt.id);

  // The reused token authenticates the new approved attempt.
  const newStatus = await api(`/api/attempts/${rewrite.data.attempt.id}/status`, { token: lockAttempt.token });
  assert.equal(newStatus.data.status, 'approved');
});
