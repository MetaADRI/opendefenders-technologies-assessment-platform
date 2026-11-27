import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { config } from '../config.js';
import { getPool, closePool, withTransaction } from '../db.js';
import { runMigrations } from '../migrate.js';

const INSTRUCTIONS = `Before you start, please read carefully.

1. This test is monitored. Your activity on this page is recorded, including switching tabs or windows, leaving fullscreen, and attempts to copy or paste. The administrator can see this log.
2. Do not switch to another tab, window or application during the test.
3. Copying and pasting are disabled. Type your own answers.
4. Do not refresh, reload or close the page. If you do, your test is locked and only the administrator can allow you to write again.
5. Section A (40 multiple-choice questions): you have 30 seconds per question. You see one question at a time, cannot go back, and must answer before continuing. If time expires, the next question appears automatically.
6. Section B (15 short-answer questions): all are compulsory and may be answered in any order. Each answer is limited to 50 words. Its 1-minute-45-second timer starts when you open it; at zero, the answer is submitted and locked.
7. Section C (5 essay questions): choose any 2. Each answer is limited to 100 words and has a 5-minute timer that starts when opened.
8. Timers are controlled by the server. Your device clock does not matter.
9. Make sure you have a stable internet connection, a charged device, and a quiet place.
10. The overall session limit is 60 minutes. Question timers total 56 minutes 15 seconds, leaving time for question changes and the server's timeout grace.
11. By ticking the box below you confirm that you understand these rules and agree to the monitoring.`;

const DEMO_INSTRUCTIONS = `This is a demonstration assessment. Read the section labels and timers shown on this page, answer the questions in order, and use the question picker for written questions. Activity is monitored as described above. This demo is not the Advanced Ransomware Training assessment.`;

const MAIN_SECTIONS = [
  { code: 'A', title: 'Multiple choice', type: 'mcq', time_per_question_sec: 30, mandatory: true, choose_n: null, marks_per_question: 1, position: 1 },
  { code: 'B', title: 'Short answer', type: 'short', time_per_question_sec: 105, mandatory: true, choose_n: null, marks_per_question: 1, position: 2 },
  { code: 'C', title: 'Essay', type: 'essay', time_per_question_sec: 300, mandatory: false, choose_n: 2, marks_per_question: 1, position: 3 },
];

const MAIN_QUESTIONS_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data/ransomware-assessment.json');

async function insertMainQuestions(client, testId, sectionIds) {
  const questions = JSON.parse(await readFile(MAIN_QUESTIONS_PATH, 'utf8'));
  for (const q of questions) {
    await insertQuestion(client, testId, sectionIds.get(q.section), q.number, q.prompt, q.marks,
      q.options || null, q.correct || null, q.model_answer || null);
  }
}

const DEMO_MCQ = [
  {
    prompt: 'What does RPO measure?',
    options: { A: 'Time to restore', B: 'Acceptable data loss', C: 'Cost of recovery', D: 'Number of backups' },
    correct: 'B',
  },
  {
    prompt: 'Which control best limits the spread of ransomware between network segments?',
    options: { A: 'Flat internal routing', B: 'Segmentation and least-privilege access', C: 'Longer password expiry', D: 'Disabling logging' },
    correct: 'B',
  },
  {
    prompt: 'An immutable backup means:',
    options: { A: 'The backup is stored off-site', B: 'The backup is encrypted', C: 'The backup cannot be altered or deleted during its retention period', D: 'The backup is taken once a year' },
    correct: 'C',
  },
  {
    prompt: 'Which practice gives the best evidence that a restore will actually work?',
    options: { A: 'Reading the backup log', B: 'Testing restores on a schedule', C: 'Buying more storage', D: 'Backing up the backup server' },
    correct: 'B',
  },
  {
    prompt: 'The first priority after a ransomware detonation is usually:',
    options: { A: 'Paying the ransom', B: 'Containing the spread and preserving evidence', C: 'Restarting all servers', D: 'Emailing all staff' },
    correct: 'B',
  },
];

const DEMO_SHORT = [
  { prompt: 'Explain what a chain of custody is and why it matters during a ransomware incident.', model_answer: 'A written record of who handled evidence, when and how. It keeps evidence admissible and supports a defensible timeline.' },
  { prompt: 'Name two controls that reduce the impact of a compromised administrator account.', model_answer: 'Tiered admin accounts / just-in-time elevation, MFA, separated backup admin credentials, monitoring.' },
];

async function insertSections(client, testId, sections) {
  const map = new Map();
  for (const s of sections) {
    const { rows } = await client.query(
      `insert into sections (test_id, code, title, type, time_per_question_sec, mandatory, choose_n, marks_per_question, position)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [testId, s.code, s.title, s.type, s.time_per_question_sec, s.mandatory, s.choose_n, s.marks_per_question, s.position],
    );
    map.set(s.code, rows[0].id);
  }
  return map;
}

async function insertQuestion(client, testId, sectionId, number, prompt, marks, options, correct, modelAnswer) {
  const { rows } = await client.query(
    `insert into questions (test_id, section_id, number, prompt, marks, model_answer)
     values ($1,$2,$3,$4,$5,$6) returning id`,
    [testId, sectionId, number, prompt, marks, modelAnswer || null],
  );
  const qid = rows[0].id;
  if (options) {
    let i = 0;
    for (const [label, text] of Object.entries(options)) {
      i += 1;
      await client.query(
        `insert into options (question_id, label, text, is_correct, position) values ($1,$2,$3,$4,$5)`,
        [qid, label, text, label === correct, i],
      );
    }
  }
  return qid;
}

export async function seedDatabase() {
  await withTransaction(async (client) => {
    const existing = await client.query(`select id from tests where name = $1`, ['Ransomware Defence Practitioner Assessment']);
    if (!existing.rows[0]) {
      const test = await client.query(
        `insert into tests (name, description, instructions_md, status, settings)
         values ($1,$2,$3,'draft',$4) returning id`,
        [
          'Ransomware Defence Practitioner Assessment',
          'Advanced Ransomware Training - Windhoek, Hotel Thuringerhof - 23-27 November 2026. Topics: ransomware threats; detection and monitoring; incident response; digital forensics; recovery. Includes three weeks of free online follow-up training.',
          INSTRUCTIONS,
          JSON.stringify({ violation_policy: 'warn', violation_limit: 5, shuffle_options: false,
            max_words: { short: 50, essay: 100 }, overall_duration_minutes: 60, show_answer_keys: false }),
        ],
      );
      const sectionIds = await insertSections(client, test.rows[0].id, MAIN_SECTIONS);
      await insertMainQuestions(client, test.rows[0].id, sectionIds);
      console.log('[seed] created "Ransomware Defence Practitioner Assessment" with 60 questions');
    } else {
      const testId = existing.rows[0].id;
      const count = await client.query('select count(*)::int as n from questions where test_id = $1', [testId]);
      if (count.rows[0].n === 0) {
        await client.query(`update tests set description = $3, instructions_md = $2,
          settings = settings || $4::jsonb, updated_at = now() where id = $1`, [testId, INSTRUCTIONS,
          'Advanced Ransomware Training - Windhoek, Hotel Thuringerhof - 23-27 November 2026. Topics: ransomware threats; detection and monitoring; incident response; digital forensics; recovery. Includes three weeks of free online follow-up training.',
          JSON.stringify({ max_words: { short: 50, essay: 100 }, overall_duration_minutes: 60 })]);
        const ids = new Map();
        for (const section of MAIN_SECTIONS) {
          const updated = await client.query(
            `update sections set title=$3, type=$4, time_per_question_sec=$5, mandatory=$6,
               choose_n=$7, marks_per_question=$8, position=$9
              where test_id=$1 and code=$2 returning id`,
            [testId, section.code, section.title, section.type, section.time_per_question_sec,
              section.mandatory, section.choose_n, section.marks_per_question, section.position],
          );
          if (updated.rows[0]) ids.set(section.code, updated.rows[0].id);
        }
        if (ids.size !== MAIN_SECTIONS.length) throw new Error('Main assessment sections are incomplete; refusing to add questions.');
        await insertMainQuestions(client, testId, ids);
        console.log('[seed] populated the existing empty main assessment with 60 questions');
      } else {
        console.log('[seed] main assessment already contains questions, leaving it unchanged');
      }
    }

    const demo = await client.query(`select id from tests where name = $1`, ['Demo Test']);
    if (!demo.rows[0]) {
      const test = await client.query(
        `insert into tests (name, description, instructions_md, status, settings)
         values ($1,$2,$3,'draft',$4) returning id`,
        [
          'Demo Test',
          'A short practice test with a handful of questions so the flow can be tried end to end.',
          DEMO_INSTRUCTIONS,
          JSON.stringify({ violation_policy: 'warn', violation_limit: 5, shuffle_options: false }),
        ],
      );
      const ids = await insertSections(client, test.rows[0].id, [
        { code: 'A', title: 'Multiple choice', type: 'mcq', time_per_question_sec: 180, mandatory: true, choose_n: null, marks_per_question: 1, position: 1 },
        { code: 'B', title: 'Short answer', type: 'short', time_per_question_sec: 600, mandatory: true, choose_n: null, marks_per_question: 2, position: 2 },
      ]);
      let number = 1;
      for (const q of DEMO_MCQ) {
        await insertQuestion(client, test.rows[0].id, ids.get('A'), number, q.prompt, 1, q.options, q.correct, null);
        number += 1;
      }
      for (const q of DEMO_SHORT) {
        await insertQuestion(client, test.rows[0].id, ids.get('B'), number, q.prompt, 2, null, null, q.model_answer);
        number += 1;
      }
      console.log('[seed] created "Demo Test" with 5 MCQs and 2 short questions (draft — publish it to try the flow)');
    } else {
      console.log('[seed] demo test already exists, skipping');
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const pool = getPool();
    await runMigrations(pool);
    console.log(`[seed] database ready (${config.nodeEnv})`);
    await seedDatabase();
    console.log('[seed] done');
  } catch (err) {
    console.error('[seed] failed:', err.message);
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}
