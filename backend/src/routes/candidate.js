import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { ah, ApiError } from '../lib/http.js';
import { requireCandidate } from '../middleware/auth.js';
import { expireOverdue, getAttemptSections, logEvent } from '../services/exam.js';
import { recomputeScores } from '../services/scoring.js';
import { connectDecision, EVENT_TYPES, isLate, VIOLATION_EVENTS, writtenOpenDecision } from '../lib/rules.js';

const detailsSchema = z.object({
  full_name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(200),
  organisation: z.string().trim().min(1).max(200),
  country: z.string().trim().min(2).max(100),
  phone: z.string().trim().max(40).optional().default(''),
  job_title: z.string().trim().max(120).optional().default(''),
});

const eventsSchema = z.object({
  events: z.array(z.object({
    type: z.string(),
    occurred_at: z.string().datetime().optional(),
    duration_ms: z.number().int().min(0).max(86_400_000).optional(),
    meta: z.record(z.any()).optional(),
  })).max(200),
});

function assertStatus(attempt, ...allowed) {
  if (!allowed.includes(attempt.status)) {
    throw new ApiError(409, `This attempt is ${attempt.status.replaceAll('_', ' ')}, not ${allowed.join(' / ')}.`, {
      status: attempt.status,
    });
  }
}

async function serverNow(db) {
  const { rows } = await db.query('select now() as now');
  return rows[0].now;
}

function answerText(body) {
  return String(body?.text_answer ?? '').slice(0, 20_000);
}

function answerWordCount(text) {
  return String(text).trim() ? String(text).trim().split(/\s+/u).length : 0;
}

export function candidateRouter(db) {
  const router = Router();
  const auth = requireCandidate(db);

  const eventsLimiter = rateLimit({ windowMs: 10_000, limit: 30, standardHeaders: true, legacyHeaders: false });

  router.get('/attempts/:id/status', auth, ah(async (req, res) => {
    const a = req.attempt;
    const { rows } = await db.query(
      `select id, status from attempts where supersedes_attempt_id = $1 order by requested_at desc limit 1`,
      [a.id],
    );
    res.json({
      attempt_id: a.id,
      status: a.status,
      full_name: a.full_name,
      test_name: a.test_name,
      started_at: a.started_at,
      finished_at: a.finished_at,
      submitted_at: a.finished_at,
      rewrite: rows[0] ? { attempt_id: rows[0].id, status: rows[0].status } : null,
      server_now: Date.now(),
    });
  }));

  router.get('/attempts/:id/instructions', auth, ah(async (req, res) => {
    const a = req.attempt;
    const sections = await getAttemptSections(db, a.id);
    const totalMarks = sections.reduce((sum, s) => {
      const count = Number(s.question_count) || 0;
      const selected = s.choose_n == null ? count : Math.min(count, Number(s.choose_n) || 0);
      return sum + Number(s.marks_per_question) * selected;
    }, 0);
    const maxSeconds = sections.reduce((sum, s) => {
      const count = Number(s.question_count) || 0;
      const selected = s.choose_n == null ? count : Math.min(count, Number(s.choose_n) || 0);
      return sum + Number(s.time_per_question_sec) * selected;
    }, 0);
    res.json({
      test_name: a.test_name,
      instructions: a.instructions_md || '',
      sections: sections.map((s) => ({
        code: s.code, title: s.title, type: s.type, questions: Number(s.question_count),
        time_per_question_sec: Number(s.time_per_question_sec), choose_n: s.choose_n,
        mandatory: s.mandatory, marks_per_question: Number(s.marks_per_question),
        max_words: a.settings?.max_words?.[s.type] ?? null,
      })),
      total_marks: totalMarks,
      max_duration_minutes: Number(a.settings?.overall_duration_minutes) || Math.round(maxSeconds / 60),
      violation_policy: a.settings?.violation_policy || 'warn',
    });
  }));

  router.post('/attempts/:id/details', auth, ah(async (req, res) => {
    const a = req.attempt;
    assertStatus(a, 'approved', 'details_done');
    const body = detailsSchema.parse(req.body);
    const { rows } = await db.query(
      `update attempts
          set full_name = $2, email = $3, organisation = $4, country = $5, phone = $6,
              job_title = $7, status = 'details_done', details_at = now()
        where id = $1
        returning id, status`,
      [a.id, body.full_name, body.email, body.organisation, body.country, body.phone, body.job_title],
    );
    res.json({ ok: true, ...rows[0] });
  }));

  router.post('/attempts/:id/accept-instructions', auth, ah(async (req, res) => {
    const a = req.attempt;
    assertStatus(a, 'details_done', 'ready');
    const { rows } = await db.query(
      `update attempts set consent_at = now(), status = 'ready' where id = $1 returning id, status`,
      [a.id],
    );
    res.json({ ok: true, ...rows[0] });
  }));

  router.post('/attempts/:id/start', auth, ah(async (req, res) => {
    const a = req.attempt;
    assertStatus(a, 'ready');
    const { rows } = await db.query(
      `update attempts
          set status = 'in_progress', started_at = now(), connect_count = 0, last_heartbeat_at = now(),
              overall_deadline_at = now() + coalesce(
                (select (t.settings->>'overall_duration_minutes')::int * 60
                   from tests t where t.id = attempts.test_id),
                (
                select sum(s.time_per_question_sec * least(
                  (select count(*) from questions q where q.section_id = s.id),
                  coalesce(s.choose_n, (select count(*) from questions q where q.section_id = s.id))))
                  from sections s where s.test_id = attempts.test_id
                ), 0) * interval '1 second'
        where id = $1 and status = 'ready'
        returning id, status, started_at, overall_deadline_at`,
      [a.id],
    );
    if (!rows[0]) throw new ApiError(409, 'The test could not be started.');
    res.json({ ok: true, ...rows[0] });
  }));

  router.post('/attempts/:id/connect', auth, ah(async (req, res) => {
    const a = req.attempt;
    const decision = connectDecision({ status: a.status, connectCount: a.connect_count });
    if (decision.closed) return res.json({ closed: true, status: a.status });

    if (decision.locked && decision.reason !== 'reload') {
      return res.json({ locked: true, reason: decision.reason, status: a.status });
    }

    if (decision.reason === 'reload') {
      // Already locked: do not log the same reload twice.
      if (a.status === 'in_progress') {
        await db.query(`update attempts set status = 'blocked_refresh' where id = $1 and status = 'in_progress'`, [a.id]);
        await logEvent(db, a.id, 'page_reload_detected', {});
        await db.query(`insert into admin_audit (action, attempt_id, meta) values ('refresh_locked', $1, '{}')`, [a.id]);
      }
      return res.json({ locked: true, reason: 'reload', status: 'blocked_refresh' });
    }

    if (!decision.ok) throw new ApiError(409, 'The exam is not active for this attempt.', { status: a.status });

    const { rows } = await db.query(
      `update attempts
          set connect_count = connect_count + 1
        where id = $1 and status = 'in_progress' and connect_count = 0
        returning connect_count`,
      [a.id],
    );
    if (!rows[0]) {
      // Lost a race with another connection: treat it as a reload.
      await db.query(`update attempts set status = 'blocked_refresh' where id = $1 and status = 'in_progress'`, [a.id]);
      await logEvent(db, a.id, 'page_reload_detected', {});
      await db.query(`insert into admin_audit (action, attempt_id, meta) values ('refresh_locked', $1, '{}')`, [a.id]);
      return res.json({ locked: true, reason: 'reload', status: 'blocked_refresh' });
    }
    res.json({ ok: true, server_now: Date.now(), status: a.status });
  }));

  router.post('/attempts/:id/heartbeat', auth, ah(async (req, res) => {
    const a = req.attempt;
    if (a.status !== 'in_progress') return res.json({ ok: false, status: a.status });
    const now = await serverNow(db);
    if (a.last_heartbeat_at && now.getTime() - new Date(a.last_heartbeat_at).getTime() > 30_000) {
      await logEvent(db, a.id, 'heartbeat_gap', {
        gap_ms: now.getTime() - new Date(a.last_heartbeat_at).getTime(),
      });
    }
    await db.query(`update attempts set last_heartbeat_at = now() where id = $1`, [a.id]);
    res.json({ ok: true, status: a.status, server_now: now.getTime() });
  }));

  router.post('/attempts/:id/events', eventsLimiter, auth, ah(async (req, res) => {
    const a = req.attempt;
    if (!['in_progress', 'submitted'].includes(a.status)) return res.json({ ok: true, accepted: 0 });
    const { events } = eventsSchema.parse(req.body);
    const accepted = events.filter((e) => EVENT_TYPES.has(e.type));
    if (accepted.length) {
      const values = [];
      const params = [];
      accepted.forEach((e, i) => {
        const b = i * 5;
        values.push(`($${b + 1}, $${b + 2}, coalesce($${b + 3}::timestamptz, now()), $${b + 4}, $${b + 5})`);
        params.push(a.id, e.type, e.occurred_at || null, e.duration_ms ?? null, JSON.stringify(e.meta || {}));
      });
      await db.query(
        `insert into proctor_events (attempt_id, type, occurred_at, duration_ms, meta) values ${values.join(',')}`,
        params,
      );
    }

    const settings = a.settings || {};
    let terminated = false;
    if (settings.violation_policy === 'terminate_after_n' && accepted.some((e) => VIOLATION_EVENTS.has(e.type))) {
      const { rows } = await db.query(
        `select count(*)::int as n from proctor_events
          where attempt_id = $1 and type in ('tab_hidden','window_blur')`,
        [a.id],
      );
      const limit = Number(settings.violation_limit) || 5;
      if (rows[0].n >= limit) {
        await db.query(
          `update attempts set status = 'cancelled', finished_at = now(), admin_note = coalesce(admin_note,'') || ' [auto-terminated: violation limit]'
            where id = $1 and status = 'in_progress'`,
          [a.id],
        );
        await db.query(`insert into admin_audit (action, attempt_id, meta) values ('auto_terminated', $1, $2)`,
          [a.id, JSON.stringify({ violations: rows[0].n })]);
        terminated = true;
      }
    }
    res.json({
      ok: true,
      accepted: accepted.length,
      warned: accepted.some((e) => VIOLATION_EVENTS.has(e.type)) && settings.violation_policy !== 'log_only',
      terminated,
    });
  }));

  // ---------- Section A: multiple choice ----------
  router.get('/attempts/:id/mcq/current', auth, ah(async (req, res) => {
    const a = req.attempt;
    if (a.status === 'blocked_refresh' || a.status === 'cancelled') {
      return res.status(409).json({ error: 'This attempt is locked.', status: a.status });
    }
    assertStatus(a, 'in_progress');
    await expireOverdue(db, a.id);

    const { rows: totals } = await db.query(
      `select count(*)::int as total,
              (select count(*)::int from attempt_questions aq join questions q on q.id = aq.question_id
                join sections s on s.id = q.section_id
               where aq.attempt_id = $1 and s.type = 'mcq' and aq.status in ('answered','expired')) as done
         from questions q join sections s on s.id = q.section_id
        where q.test_id = $2 and s.type = 'mcq'`,
      [a.id, a.test_id],
    );

    const baseSelect = `
      select aq.id as atq_id, aq.deadline_at, aq.served_at, q.id, q.number, q.prompt, q.marks,
             s.marks_per_question, s.time_per_question_sec
        from attempt_questions aq
        join questions q on q.id = aq.question_id
        join sections s on s.id = q.section_id
       where aq.attempt_id = $1 and s.type = 'mcq'`;

    const { rows: served } = await db.query(
      `${baseSelect} and aq.status = 'served' order by q.number limit 1`, [a.id],
    );

    let current = served[0];
    if (!current) {
      const { rows: next } = await db.query(
        `select q.id, q.number, q.prompt, q.marks, s.marks_per_question, s.time_per_question_sec, s.id as section_id
           from questions q
           join sections s on s.id = q.section_id
          where q.test_id = $1 and s.type = 'mcq'
            and not exists (select 1 from attempt_questions aq where aq.attempt_id = $2 and aq.question_id = q.id)
          order by q.number limit 1`,
        [a.test_id, a.id],
      );
      if (!next[0]) {
        return res.json({ done: true, done_count: totals[0].total, total: totals[0].total });
      }
      const { rows: created } = await db.query(
        `insert into attempt_questions (attempt_id, question_id, served_at, deadline_at)
         values ($1, $2, now(), now() + ($3::int * interval '1 second'))
         returning id as atq_id, deadline_at, served_at`,
        [a.id, next[0].id, next[0].time_per_question_sec],
      );
      current = { ...next[0], ...created[0] };
      await logEvent(db, a.id, 'question_served', { question_id: next[0].id, number: next[0].number });
    }

    const { rows: options } = await db.query(
      `select id, label, text from options where question_id = $1 order by position, label`,
      [current.id],
    );
    const shuffle = !!a.settings?.shuffle_options;
    const list = shuffle ? [...options].sort(() => Math.random() - 0.5) : options;

    res.set('Cache-Control', 'no-store');
    res.json({
      question: {
        id: current.id,
        number: current.number,
        prompt: current.prompt,
        marks: Number(current.marks ?? current.marks_per_question),
      },
      options: list,
      deadline_at: current.deadline_at,
      time_per_question_sec: current.time_per_question_sec,
      overall_deadline_at: a.overall_deadline_at,
      done_count: totals[0].done,
      total: totals[0].total,
      server_now: Date.now(),
      shuffle,
    });
  }));

  router.post('/attempts/:id/mcq/answer', auth, ah(async (req, res) => {
    const a = req.attempt;
    assertStatus(a, 'in_progress');
    const body = z.object({ question_id: z.string().uuid(), option_id: z.string().uuid() }).parse(req.body);

    const { rows } = await db.query(
      `select aq.*, q.test_id, s.type, s.id as section_id,
              coalesce(q.marks, s.marks_per_question) as max_marks
         from attempt_questions aq
         join questions q on q.id = aq.question_id
         join sections s on s.id = q.section_id
        where aq.attempt_id = $1 and aq.question_id = $2`,
      [a.id, body.question_id],
    );
    const atq = rows[0];
    if (!atq || atq.type !== 'mcq') throw new ApiError(409, 'That question is not available.');
    if (atq.status !== 'served') throw new ApiError(409, 'That question is already closed.', { closed: true });

    const now = await serverNow(db);
    if (isLate(now, atq.deadline_at)) {
      await db.query(`update attempt_questions set status = 'expired' where id = $1`, [atq.id]);
      await logEvent(db, a.id, 'question_expired', { question_id: body.question_id, late: true });
      throw new ApiError(409, 'Time ran out for that question.', { expired: true });
    }

    const { rows: opt } = await db.query(
      `select id from options where id = $1 and question_id = $2`,
      [body.option_id, body.question_id],
    );
    if (!opt[0]) throw new ApiError(422, 'That option does not belong to this question.');

    await db.query(
      `insert into answers (attempt_id, question_id, option_id, max_marks, submitted_at)
       values ($1, $2, $3, $4, now())`,
      [a.id, body.question_id, body.option_id, atq.max_marks],
    );
    await db.query(`update attempt_questions set status = 'answered' where id = $1`, [atq.id]);
    await logEvent(db, a.id, 'question_answered', { question_id: body.question_id });
    res.json({ ok: true });
  }));

  // ---------- Sections B & C: written ----------
  router.get('/attempts/:id/written/index', auth, ah(async (req, res) => {
    const a = req.attempt;
    assertStatus(a, 'in_progress');
    await expireOverdue(db, a.id);
    const sections = (await getAttemptSections(db, a.id)).filter((s) => s.type !== 'mcq');

    const { rows: atqs } = await db.query(
      `select aq.question_id, aq.status, aq.deadline_at,
              (select submitted_at from answers an where an.attempt_id = aq.attempt_id and an.question_id = aq.question_id) as submitted_at
         from attempt_questions aq where aq.attempt_id = $1`,
      [a.id],
    );
    const byQuestion = new Map(atqs.map((r) => [r.question_id, r]));
    const { rows: questions } = await db.query(
      `select q.id, q.number, q.marks, q.section_id, s.marks_per_question
         from questions q join sections s on s.id = q.section_id
        where q.test_id = $1 and s.type <> 'mcq' order by q.number`,
      [a.test_id],
    );

    let openServed = atqs.find((r) => r.status === 'served') || null;

    const payload = sections.map((s) => {
      const qs = questions.filter((q) => q.section_id === s.id);
      let opened = 0;
      const limit = s.choose_n == null ? null : Number(s.choose_n);
      const mapped = qs.map((q) => {
        const atq = byQuestion.get(q.id);
        if (atq) opened += 1;
        let state = 'available';
        if (atq?.status === 'served') state = 'in_progress';
        else if (atq && (atq.status === 'answered' || atq.submitted_at)) state = 'submitted';
        else if (atq?.status === 'expired') state = 'expired';
        else if (atq?.status === 'locked') state = 'locked';
        else if (limit != null && opened >= limit) state = 'locked';
        return { id: q.id, number: q.number, marks: Number(q.marks ?? q.marks_per_question), state };
      });
      return {
        id: s.id,
        code: s.code,
        title: s.title,
        type: s.type,
        time_per_question_sec: s.time_per_question_sec,
        marks_per_question: Number(s.marks_per_question),
        mandatory: s.mandatory,
        choose_n: limit,
        opened_count: opened,
        submitted_count: mapped.filter((m) => m.state === 'submitted' || m.state === 'expired').length,
        questions: mapped,
      };
    });

    const mcqLeft = await db.query(
      `select count(*)::int as n from questions q join sections s on s.id = q.section_id
        where q.test_id = $1 and s.type = 'mcq'
          and not exists (select 1 from attempt_questions aq where aq.attempt_id = $2 and aq.question_id = q.id)`,
      [a.test_id, a.id],
    );

    res.set('Cache-Control', 'no-store');
    res.json({
      sections: payload,
      mcq_remaining: mcqLeft.rows[0].n,
      open_question_id: openServed?.question_id || null,
      overall_deadline_at: a.overall_deadline_at,
      server_now: Date.now(),
    });
  }));

  router.post('/attempts/:id/written/:qid/open', auth, ah(async (req, res) => {
    const a = req.attempt;
    assertStatus(a, 'in_progress');
    await expireOverdue(db, a.id);

    const { rows } = await db.query(
      `select q.id, q.number, q.prompt, q.marks, s.id as section_id, s.type, s.time_per_question_sec,
              s.choose_n, s.marks_per_question, s.code as section_code
         from questions q join sections s on s.id = q.section_id
        where q.id = $1 and q.test_id = $2`,
      [req.params.qid, a.test_id],
    );
    const q = rows[0];
    if (!q || q.type === 'mcq') throw new ApiError(404, 'Question not found.');

    const { rows: existingRows } = await db.query(
      `select * from attempt_questions where attempt_id = $1 and question_id = $2`,
      [a.id, q.id],
    );
    const existing = existingRows[0] || null;
    const { rows: atqs } = await db.query(
      `select aq.question_id, aq.status from attempt_questions aq
         join questions qq on qq.id = aq.question_id
        where aq.attempt_id = $1 and qq.section_id = $2`,
      [a.id, q.section_id],
    );
    const openServed = (await db.query(
      `select question_id from attempt_questions where attempt_id = $1 and status = 'served' and question_id <> $2 limit 1`,
      [a.id, q.id],
    )).rows[0] || null;

    const now = await serverNow(db);
    const decision = writtenOpenDecision({
      section: q,
      existing,
      openedCount: atqs.length,
      openServed,
      now,
    });
    if (!decision.ok) {
      const messages = {
        locked: 'That question is already closed and cannot be reopened.',
        busy: 'Finish or submit the question you have open first.',
        choose_limit: 'You have already used all the questions allowed in this section.',
        expired: 'Time ran out for that question.',
      };
      throw new ApiError(409, messages[decision.reason], { reason: decision.reason });
    }

    let atq = existing;
    if (!decision.resume) {
      const created = await db.query(
        `insert into attempt_questions (attempt_id, question_id, served_at, deadline_at)
         values ($1, $2, now(), now() + ($3::int * interval '1 second'))
         returning *`,
        [a.id, q.id, q.time_per_question_sec],
      );
      atq = created.rows[0];
      await logEvent(db, a.id, 'question_served', { question_id: q.id, number: q.number, section: q.section_code });
    }

    const draft = await db.query(
      `select text_answer from answers where attempt_id = $1 and question_id = $2`,
      [a.id, q.id],
    );

    res.set('Cache-Control', 'no-store');
    res.json({
      question: {
        id: q.id,
        number: q.number,
        prompt: q.prompt,
        marks: Number(q.marks ?? q.marks_per_question),
        section_code: q.section_code,
      },
      deadline_at: atq.deadline_at,
      time_per_question_sec: q.time_per_question_sec,
      max_words: a.settings?.max_words?.[q.type] ?? null,
      draft: draft.rows[0]?.text_answer || '',
      server_now: Date.now(),
      resumed: decision.resume,
    });
  }));

  router.put('/attempts/:id/written/:qid/draft', auth, ah(async (req, res) => {
    const a = req.attempt;
    assertStatus(a, 'in_progress');
    await expireOverdue(db, a.id);
    const { rows } = await db.query(
      `select aq.*, s.type, coalesce(q.marks, s.marks_per_question) as max_marks
         from attempt_questions aq join questions q on q.id = aq.question_id
         join sections s on s.id = q.section_id
        where aq.attempt_id = $1 and aq.question_id = $2 and s.type <> 'mcq'`,
      [a.id, req.params.qid],
    );
    const atq = rows[0];
    if (!atq || atq.status !== 'served') throw new ApiError(409, 'That question is not open.', { closed: true });
    const now = await serverNow(db);
    if (isLate(now, atq.deadline_at)) throw new ApiError(409, 'Time ran out for that question.', { expired: true });

    const text = answerText(req.body);
    const maxWords = a.settings?.max_words?.[atq.type];
    if (maxWords && answerWordCount(text) > Number(maxWords)) {
      throw new ApiError(422, `Keep your answer to ${maxWords} words or fewer.`, { max_words: Number(maxWords) });
    }
    await db.query(
      `insert into answers (attempt_id, question_id, text_answer, max_marks)
       values ($1, $2, $3, $4)
       on conflict (attempt_id, question_id) do update
         set text_answer = excluded.text_answer, max_marks = coalesce(answers.max_marks, $4)`,
      [a.id, req.params.qid, text, atq.max_marks],
    );
    res.json({ ok: true, saved_at: now.toISOString(), chars: text.length, words: answerWordCount(text) });
  }));

  router.post('/attempts/:id/written/:qid/submit', auth, ah(async (req, res) => {
    const a = req.attempt;
    assertStatus(a, 'in_progress');
    const { rows } = await db.query(
      `select aq.*, s.type, coalesce(q.marks, s.marks_per_question) as max_marks
         from attempt_questions aq join questions q on q.id = aq.question_id
         join sections s on s.id = q.section_id
        where aq.attempt_id = $1 and aq.question_id = $2`,
      [a.id, req.params.qid],
    );
    const atq = rows[0];
    if (!atq) throw new ApiError(409, 'That question was never opened.', { closed: true });
    if (atq.status !== 'served') throw new ApiError(409, 'That question is already closed.', { closed: true });

    const now = await serverNow(db);
    const late = isLate(now, atq.deadline_at);
    const submittedText = late ? null : answerText(req.body);
    const maxWords = a.settings?.max_words?.[atq.type];
    if (!late && maxWords && answerWordCount(submittedText) > Number(maxWords)) {
      throw new ApiError(422, `Keep your answer to ${maxWords} words or fewer.`, { max_words: Number(maxWords) });
    }
    const draft = await db.query(
      `select text_answer from answers where attempt_id = $1 and question_id = $2`,
      [a.id, req.params.qid],
    );
    const text = late ? String(draft.rows[0]?.text_answer || '') : submittedText;

    await db.query(
      `insert into answers (attempt_id, question_id, text_answer, max_marks, submitted_at, auto_submitted)
       values ($1, $2, $3, $4, now(), $5)
       on conflict (attempt_id, question_id) do update
         set text_answer = excluded.text_answer,
             max_marks = coalesce(answers.max_marks, $4),
             submitted_at = now(),
             auto_submitted = excluded.auto_submitted`,
      [a.id, req.params.qid, text, atq.max_marks, late],
    );
    await db.query(
      `update attempt_questions set status = $2 where id = $1`,
      [atq.id, late ? 'expired' : 'answered'],
    );
    await logEvent(db, a.id, late ? 'question_expired' : 'question_answered', { question_id: req.params.qid });
    res.json({ ok: true, auto_submitted: late });
  }));

  router.post('/attempts/:id/finish', auth, ah(async (req, res) => {
    const a = req.attempt;
    if (a.status === 'submitted') return res.json({ ok: true, status: 'submitted' });
    assertStatus(a, 'in_progress');
    await expireOverdue(db, a.id);

    const { rows: openRows } = await db.query(
      `select count(*)::int as n from attempt_questions where attempt_id = $1 and status = 'served'`,
      [a.id],
    );
    if (openRows[0].n > 0) {
      throw new ApiError(409, 'You still have a question open. Submit it or let its timer run out first.', { open_questions: openRows[0].n });
    }

    const sections = await getAttemptSections(db, a.id);
    for (const s of sections) {
      if (!s.mandatory) continue;
      const { rows } = await db.query(
        `select count(*)::int as total,
                (select count(*)::int from attempt_questions aq join questions q on q.id = aq.question_id
                  where aq.attempt_id = $2 and q.section_id = $1) as opened
           from questions where section_id = $1`,
        [s.id, a.id],
      );
      if (rows[0].total > 0 && rows[0].opened < rows[0].total) {
        throw new ApiError(409, `Section ${s.code} is not finished yet.`, { section: s.code });
      }
    }

    const { rows } = await db.query(
      `update attempts set status = 'submitted', finished_at = now() where id = $1 and status = 'in_progress'
       returning id, status, finished_at`,
      [a.id],
    );
    if (!rows[0]) throw new ApiError(409, 'The attempt could not be submitted.');
    await recomputeScores(db, a.id);
    res.json({ ok: true, ...rows[0] });
  }));

  return router;
}
