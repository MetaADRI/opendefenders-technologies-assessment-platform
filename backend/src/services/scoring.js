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
  await db.query(
    `update attempts set mcq_score = $2, written_score = $3, total_score = $4 where id = $1`,
    [attemptId, mcq, written, total],
  );
  return { mcq, written, total, marked: writtenRows[0].marked, totalWritten: writtenRows[0].total };
}
