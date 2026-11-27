import { gradeFor } from '../lib/grades.js';

/** Applicable maximum: only questions actually served, capped by each section's choose_n. */
async function computeMaxMarks(db, attemptId) {
  const { rows } = await db.query(
    `select s.id as section_id, s.choose_n,
            coalesce(q.marks, s.marks_per_question) as marks,
            aq.served_at, q.number
       from attempt_questions aq
       join questions q on q.id = aq.question_id
       join sections s on s.id = q.section_id
      where aq.attempt_id = $1
      order by s.id, aq.served_at, q.number`,
    [attemptId],
  );
  const sections = new Map();
  for (const row of rows) {
    if (!sections.has(row.section_id)) sections.set(row.section_id, []);
    sections.get(row.section_id).push(row);
  }
  let max = 0;
  for (const list of sections.values()) {
    const chooseN = list[0].choose_n == null ? list.length : Math.max(0, Number(list[0].choose_n));
    const applicable = list.slice(0, Math.min(list.length, chooseN));
    for (const row of applicable) max += Number(row.marks) || 0;
  }
  return max;
}

/** Recompute stored scores for an attempt from answers. Never exposed to candidates. */
export async function recomputeScores(db, attemptId) {
  const { rows: mcqRows } = await db.query(
    `select coalesce(sum(coalesce(q.marks, s.marks_per_question)), 0)::numeric as score
       from answers a
       join questions q on q.id = a.question_id
       join sections s on s.id = q.section_id
       join options o on o.id = a.option_id
      where a.attempt_id = $1 and s.type = 'mcq' and o.is_correct = true`,
    [attemptId],
  );
  const { rows: writtenRows } = await db.query(
    `select count(*)::int as total,
            count(a.score)::int as marked,
            coalesce(sum(a.score), 0)::numeric as score
       from answers a
       join questions q on q.id = a.question_id
       join sections s on s.id = q.section_id
      where a.attempt_id = $1 and s.type <> 'mcq' and a.submitted_at is not null`,
    [attemptId],
  );
  const mcq = Number(mcqRows[0].score) || 0;
  const written = writtenRows[0].marked > 0 ? Number(writtenRows[0].score) || 0 : null;
  const total = mcq + (written || 0);
  const maxMarks = await computeMaxMarks(db, attemptId);
  const percentage = maxMarks > 0 ? Math.min(100, Math.max(0, Math.round((total / maxMarks) * 100))) : null;
  const grade = gradeFor(percentage);
  await db.query(
    `update attempts
        set mcq_score = $2, written_score = $3, total_score = $4,
            max_marks = $5, percentage = $6, grade = $7, scores_updated_at = now()
      where id = $1`,
    [attemptId, mcq, written, total, maxMarks, percentage, grade],
  );
  return {
    mcq, written, total, maxMarks, percentage, grade,
    marked: writtenRows[0].marked, totalWritten: writtenRows[0].total,
  };
}
