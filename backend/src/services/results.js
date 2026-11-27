import { gradeFor } from '../lib/grades.js';

export function answerKeyEnabled(settings) {
  return settings?.show_answer_keys === true || settings?.show_answer_keys === 'true';
}

/** Recalculate stored grades from percentages using the currently configured bands. */
export async function recomputeStoredGrades(db) {
  const { rows } = await db.query(
    `select id, percentage, grade from attempts where percentage is not null`,
  );
  for (const attempt of rows) {
    const grade = gradeFor(Number(attempt.percentage));
    if (grade !== attempt.grade) {
      await db.query('update attempts set grade = $2 where id = $1', [attempt.id, grade]);
    }
  }
  return rows.length;
}

/** Build the candidate-safe result payload. Never includes model answers unless enabled. */
export async function buildResult(db, attemptId) {
  const { rows } = await db.query(
    `select a.*, t.name as test_name, t.description as test_description,
            t.settings as test_settings
       from attempts a join tests t on t.id = a.test_id
      where a.id = $1`,
    [attemptId],
  );
  const attempt = rows[0];
  if (!attempt) return null;

  const { rows: questionRows } = await db.query(
    `select q.id, q.number, q.prompt,
            coalesce(q.marks, s.marks_per_question) as effective_marks,
            s.code as section_code, s.title as section_title, s.type as section_type,
             an.option_id, an.text_answer, an.score as answer_score,
             an.marker_comment, an.submitted_at,
             chosen.is_correct as chosen_correct,
             chosen.label as chosen_label, chosen.text as chosen_text,
             correct.label as correct_label, correct.text as correct_text
        from questions q
        join sections s on s.id = q.section_id
        left join answers an on an.question_id = q.id and an.attempt_id = $1
        left join options chosen on chosen.id = an.option_id
        left join options correct on correct.id = (
          select o.id from options o
           where o.question_id = q.id and o.is_correct = true
           order by o.position limit 1
        )

      where q.test_id = $2
      order by q.number`,
    [attemptId, attempt.test_id],
  );

  const { rows: servedRows } = await db.query(
    `select aq.question_id from attempt_questions aq where aq.attempt_id = $1`,
    [attemptId],
  );
  const served = new Set(servedRows.map((row) => row.question_id));
  const showKeys = answerKeyEnabled(attempt.test_settings);
  const questions = questionRows
    .filter((q) => served.has(q.id))
    .map((q) => {
      const maxMarks = Number(q.effective_marks) || 0;
      const earned = q.section_type === 'mcq'
        ? (q.chosen_correct ? maxMarks : 0)
        : (Number(q.answer_score) || 0);
      return {
        id: q.id,
        number: q.number,
        section_code: q.section_code,
        section_title: q.section_title,
        type: q.section_type,
        prompt: q.prompt,
        submitted_answer: q.section_type === 'mcq' ? (q.chosen_text || 'No answer submitted') : (q.text_answer || ''),
        max_marks: maxMarks,
        earned_marks: Math.min(earned, maxMarks),
        feedback: q.marker_comment || '',
        answered: Boolean(q.submitted_at),
        answer_key: showKeys
          ? { label: q.correct_label || null, text: q.correct_text || null }
          : null,
      };
    });

  const percentage = attempt.percentage !== null && attempt.percentage !== undefined
    ? Number(attempt.percentage)
    : (Number(attempt.max_marks) > 0 && attempt.total_score !== null
      ? Math.min(100, Math.max(0, Math.round((Number(attempt.total_score) / Number(attempt.max_marks)) * 100)))
      : null);

  return {
    attempt: {
      id: attempt.id,
      test_id: attempt.test_id,
      test_name: attempt.test_name,
      test_description: attempt.test_description || '',
      candidate_name: attempt.full_name,
      started_at: attempt.started_at,
      finished_at: attempt.finished_at,
      released_at: attempt.released_at,
      total_score: attempt.total_score === null ? null : Number(attempt.total_score),
      max_marks: attempt.max_marks === null ? null : Number(attempt.max_marks),
      percentage,
      grade: attempt.grade || gradeFor(percentage),
      remarks: attempt.release_remarks || '',
      results_released: attempt.results_released,
    },
    topics: attempt.test_description || '',
    show_answer_keys: showKeys,
    questions,
  };
}
