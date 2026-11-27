import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let db;
let seedDatabase;

before(async () => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'seed-secret';
  process.env.ADMIN_PASSWORD_HASH = 'unused';
  db = new PGlite();
  const migration = (await readFile(path.join(REPO, 'db/001_init.sql'), 'utf8'))
    .replace(/create extension[^;]+;/i, '');
  await db.exec(migration);

  const run = async (text, params) => {
    if (!params && text.split(';').filter((s) => s.trim()).length > 1) {
      await db.exec(text);
      return { rows: [] };
    }
    return db.query(text, params);
  };
  const { setPool } = await import('../src/db.js');
  setPool({ query: run, connect: async () => ({ query: run, release() {} }), end: async () => db.close() });
  ({ seedDatabase } = await import('../src/scripts/seed.js'));
});

after(async () => {
  await db?.close();
});

test('seed creates the main assessment and demo test only once', async () => {
  await seedDatabase();
  await seedDatabase();

  const tests = await db.query('select id, name, status from tests order by name');
  assert.equal(tests.rows.length, 2);
  const main = tests.rows.find((t) => t.name === 'Ransomware Defence Practitioner Assessment');
  const demo = tests.rows.find((t) => t.name === 'Demo Test');
  assert.ok(main);
  assert.ok(demo);
  assert.equal(main.status, 'draft');
  assert.equal(demo.status, 'draft');

  const sections = await db.query(
    `select code, type, time_per_question_sec, choose_n, mandatory, marks_per_question
       from sections where test_id = $1 order by position`, [main.id],
  );
  assert.deepEqual(sections.rows.map((s) => s.code), ['A', 'B', 'C']);
  assert.deepEqual(sections.rows.map((s) => s.time_per_question_sec), [30, 105, 300]);
  assert.equal(sections.rows[1].mandatory, true);
  assert.equal(sections.rows[2].choose_n, 2);

  const mainQuestions = await db.query('select count(*)::int as n from questions where test_id = $1', [main.id]);
  assert.equal(mainQuestions.rows[0].n, 60, 'the first assessment is seeded with its complete question set');

  const demoQuestions = await db.query('select count(*)::int as n from questions where test_id = $1', [demo.id]);
  assert.equal(demoQuestions.rows[0].n, 7);
  const demoOptions = await db.query(
    `select count(*)::int as n from options o join questions q on q.id = o.question_id
      where q.test_id = $1 and o.is_correct = true`, [demo.id],
  );
  assert.equal(demoOptions.rows[0].n, 5, 'each demo MCQ has exactly one correct option');
  const mainMcqCorrect = await db.query(
    `select count(*)::int as n from options o join questions q on q.id = o.question_id
      join sections s on s.id = q.section_id where q.test_id = $1 and s.type = 'mcq' and o.is_correct = true`,
    [main.id],
  );
  assert.equal(mainMcqCorrect.rows[0].n, 40);

  const instructions = await db.query('select instructions_md from tests where id = $1', [main.id]);
  assert.match(instructions.rows[0].instructions_md, /This test is monitored/);
});
