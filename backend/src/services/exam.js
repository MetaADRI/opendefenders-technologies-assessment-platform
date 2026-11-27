import { GRACE_MS } from '../lib/rules.js';

/** Expire overdue served questions, auto-submitting written drafts. */
export async function expireOverdue(db, attemptId) {
  const { rows } = await db.query(
    `with overdue as (
       update attempt_questions aq
          set status = 'expired'
         from questions q
         join sections s on s.id = q.section_id
        where aq.question_id = q.id
          and aq.attempt_id = $1
          and aq.status = 'served'
          and aq.deadline_at < now() - ($2::int * interval '1 millisecond')
         returning aq.question_id, s.type, coalesce(q.marks, s.marks_per_question) as max_marks
      )
     select * from overdue`,
    [attemptId, GRACE_MS],
  );
  if (!rows.length) return [];
  for (const row of rows) {
    if (row.type !== 'mcq') {
      await db.query(
        `insert into answers (attempt_id, question_id, text_answer, max_marks, submitted_at, auto_submitted)
         values ($1, $2, '', $3, now(), true)
         on conflict (attempt_id, question_id) do update
           set max_marks = coalesce(answers.max_marks, $3),
               submitted_at = coalesce(answers.submitted_at, now()),
               auto_submitted = answers.submitted_at is null or answers.auto_submitted`,
        [attemptId, row.question_id, row.max_marks],
      );
    }
    await db.query(
      `insert into proctor_events (attempt_id, type, meta) values ($1, 'question_expired', $2)`,
      [attemptId, JSON.stringify({ question_id: row.question_id })],
    );
  }
  return rows;
}

export async function expireAttempt(db, attemptId) {
  const { rows } = await db.query(
    `update attempt_questions aq set status = 'expired'
       from questions q join sections s on s.id = q.section_id
      where aq.question_id = q.id and aq.attempt_id = $1 and aq.status = 'served'
       returning aq.question_id, s.type, coalesce(q.marks, s.marks_per_question) as max_marks`, [attemptId],
  );
  for (const question of rows) {
    if (question.type !== 'mcq') {
      await db.query(
        `insert into answers (attempt_id, question_id, text_answer, max_marks, submitted_at, auto_submitted)
         values ($1, $2, coalesce((select text_answer from answers where attempt_id=$1 and question_id=$2), ''),
                 $3, now(), true)
         on conflict (attempt_id, question_id) do update
           set max_marks = coalesce(answers.max_marks, $3),
               submitted_at = coalesce(answers.submitted_at, now()), auto_submitted = true`,
        [attemptId, question.question_id, question.max_marks],
      );
    }
    await db.query(
      `insert into proctor_events (attempt_id, type, meta) values ($1, 'question_expired', $2)`,
      [attemptId, JSON.stringify({ question_id: question.question_id, reason: 'overall_deadline' })],
    );
  }
  await db.query(`update attempts set status = 'expired', finished_at = now()
    where id = $1 and status = 'in_progress'`, [attemptId]);
  return rows;
}

export async function expireAllOverdue(db) {
  const expiredAttempts = await db.query(
    `select id from attempts where status = 'in_progress' and overall_deadline_at <= now() limit 200`,
  );
  for (const attempt of expiredAttempts.rows) await expireAttempt(db, attempt.id);
  const { rows } = await db.query(
    `select distinct attempt_id from attempt_questions
      where status = 'served' and deadline_at < now() - ($1::int * interval '1 millisecond')
      limit 200`,
    [GRACE_MS],
  );
  for (const row of rows) {
    await expireOverdue(db, row.attempt_id);
  }
  return rows.length;
}

export async function getAttemptSections(db, attemptId) {
  const { rows } = await db.query(
    `select s.*,
            (select count(*)::int from questions q where q.section_id = s.id) as question_count,
            (select coalesce(sum(selected.mark), 0)::numeric
               from (select coalesce(q.marks, s.marks_per_question) as mark,
                            row_number() over (order by coalesce(q.marks, s.marks_per_question) desc, q.number) as rn
                       from questions q where q.section_id = s.id) selected
              where s.choose_n is null or selected.rn <= s.choose_n) as max_marks
       from sections s
      where s.test_id = (select test_id from attempts where id = $1)
      order by s.position, s.code`,
    [attemptId],
  );
  return rows;
}

export async function logEvent(db, attemptId, type, meta = {}, durationMs = null) {
  await db.query(
    `insert into proctor_events (attempt_id, type, duration_ms, meta) values ($1, $2, $3, $4)`,
    [attemptId, type, durationMs, JSON.stringify(meta)],
  );
}

