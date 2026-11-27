import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let db;
let dir;

before(async () => {
  process.env.NODE_ENV = 'test';
  db = new PGlite();
  const init = (await readFile(path.join(REPO, 'db/001_init.sql'), 'utf8'))
    .replace(/create extension[^;]+;/i, '');
  const accounts = await readFile(path.join(REPO, 'db/003_accounts_and_results.sql'), 'utf8');
  dir = await mkdtemp(path.join(tmpdir(), 'assesshub-scoring-'));
  await writeFile(path.join(dir, '001_init.sql'), init);
  await writeFile(path.join(dir, '003_accounts_and_results.sql'), accounts);

  const { config } = await import('../src/config.js');
  config.migrationsDir = dir;
  const { setPool } = await import('../src/db.js');
  const { runMigrations } = await import('../src/migrate.js');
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
});

after(async () => {
  await db?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('applicable maximum excludes unserved choice questions', async () => {
  const testRes = await db.query(`insert into tests (name) values ('Scoring Test') returning id`);
  const testId = testRes.rows[0].id;
  const sectionRes = await db.query(
    `insert into sections (test_id, code, title, type, time_per_question_sec, mandatory, choose_n, marks_per_question, position)
     values ($1,'A','MCQ','mcq',30,true,null,1,1),
            ($1,'B','Written','short',60,true,null,1,2),
            ($1,'C','Choice','essay',120,false,2,1,3)
     returning id, code`,
    [testId],
  );
  const sections = Object.fromEntries(sectionRes.rows.map((s) => [s.code, s.id]));

  const served = [];
  let number = 1;
  for (let i = 0; i < 40; i += 1) {
    const q = await db.query(
      `insert into questions (test_id, section_id, number, prompt, marks)
       values ($1,$2,$3,$4,1) returning id`,
      [testId, sections.A, number, `MCQ ${number}`],
    );
    const option = await db.query(
      `insert into options (question_id, label, text, is_correct, position)
       values ($1,'A','Correct',true,1) returning id`,
      [q.rows[0].id],
    );
    served.push({ id: q.rows[0].id, optionId: option.rows[0].id, type: 'mcq' });
    number += 1;
  }
  for (let i = 0; i < 15; i += 1) {
    const q = await db.query(
      `insert into questions (test_id, section_id, number, prompt, marks)
       values ($1,$2,$3,$4,1) returning id`,
      [testId, sections.B, number, `Written ${number}`],
    );
    served.push({ id: q.rows[0].id, type: 'written' });
    number += 1;
  }
  const essays = [];
  for (let i = 0; i < 5; i += 1) {
    const q = await db.query(
      `insert into questions (test_id, section_id, number, prompt, marks)
       values ($1,$2,$3,$4,1) returning id`,
      [testId, sections.C, number, `Essay ${number}`],
    );
    essays.push(q.rows[0].id);
    number += 1;
  }

  const { hashToken } = await import('../src/lib/crypto.js');
  const attempt = await db.query(
    `insert into attempts (test_id, token_hash, full_name, status, approved_at, finished_at)
     values ($1,$2,'Scoring Candidate','submitted',now(),now()) returning id`,
    [testId, hashToken('scoring-token')],
  );
  const attemptId = attempt.rows[0].id;

  for (const q of served) {
    await db.query(
      `insert into attempt_questions (attempt_id, question_id, served_at, deadline_at, status)
       values ($1,$2,now(),now() + interval '1 hour','answered')`,
      [attemptId, q.id],
    );
  }
  for (let i = 0; i < 2; i += 1) {
    await db.query(
      `insert into attempt_questions (attempt_id, question_id, served_at, deadline_at, status)
       values ($1,$2,now(),now() + interval '1 hour','answered')`,
      [attemptId, essays[i]],
    );
  }

  for (const q of served) {
    if (q.type === 'mcq') {
      await db.query(
        `insert into answers (attempt_id, question_id, option_id, max_marks, submitted_at)
         values ($1,$2,$3,1,now())`,
        [attemptId, q.id, q.optionId],
      );
    } else {
      await db.query(
        `insert into answers (attempt_id, question_id, text_answer, max_marks, score, submitted_at)
         values ($1,$2,'Answer',1,0.5,now())`,
        [attemptId, q.id],
      );
    }
  }
  for (const qid of essays.slice(0, 2)) {
    await db.query(
      `insert into answers (attempt_id, question_id, text_answer, max_marks, score, submitted_at)
       values ($1,$2,'Essay',1,0.5,now())`,
      [attemptId, qid],
    );
  }

  const { recomputeScores } = await import('../src/services/scoring.js');
  const result = await recomputeScores(db, attemptId);
  assert.equal(result.maxMarks, 57);
  assert.equal(result.total, 48.5);
  assert.equal(result.percentage, 85);
  assert.equal(result.grade, 'A+');

  await db.query('update attempts set grade = null where id = $1', [attemptId]);
  const { recomputeStoredGrades } = await import('../src/services/results.js');
  await recomputeStoredGrades(db);
  const stored = await db.query('select grade from attempts where id = $1', [attemptId]);
  assert.equal(stored.rows[0].grade, 'A+');
});
