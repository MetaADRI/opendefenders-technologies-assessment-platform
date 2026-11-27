import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { ah, ApiError } from '../lib/http.js';
import { generateToken, hashToken } from '../lib/crypto.js';
import { config } from '../config.js';

export function publicRouter(db) {
  const router = Router();

  router.get('/health', ah(async (_req, res) => {
    let database = 'down';
    try {
      await db.query('select 1');
      database = 'up';
    } catch {
      database = 'down';
    }
    res.status(database === 'up' ? 200 : 503).json({ ok: database === 'up', database, time: new Date().toISOString() });
  }));

  router.get('/time', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ now: Date.now(), iso: new Date().toISOString() });
  });

  router.get('/tests', ah(async (_req, res) => {
    const { rows } = await db.query(
      `select t.id, t.name, t.description, t.settings,
              (select count(*)::int from questions q where q.test_id = t.id) as question_count,
              coalesce((select sum(s.time_per_question_sec * least(
                            (select count(*) from questions q where q.section_id = s.id),
                            coalesce(s.choose_n, (select count(*) from questions q where q.section_id = s.id))))
                          from sections s where s.test_id = t.id), 0) as total_seconds,
              coalesce((select json_agg(json_build_object(
                          'code', s.code, 'title', s.title, 'type', s.type,
                          'questions', (select count(*) from questions q where q.section_id = s.id),
                          'time_per_question_sec', s.time_per_question_sec,
                          'choose_n', s.choose_n, 'mandatory', s.mandatory,
                          'max_words', case when s.type = 'short' then 50 when s.type = 'essay' then 100 else null end) order by s.position)
                          from sections s where s.test_id = t.id), '[]'::json) as sections
         from tests t
        where t.status = 'published'
        order by t.created_at desc`,
    );
    res.json({
      tests: rows.map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        question_count: t.question_count,
        max_duration_minutes: Number(t.settings?.overall_duration_minutes) || Math.round((Number(t.total_seconds) || 0) / 60),
        sections: t.sections,
      })),
    });
  }));

  const requestLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many access requests. Please wait a few minutes.' },
  });

  const requestSchema = z.object({
    test_id: z.string().uuid(),
    full_name: z.string().trim().min(2).max(120),
  });

  router.post('/requests', requestLimiter, ah(async (req, res) => {
    const body = requestSchema.parse(req.body);
    const { rows } = await db.query(`select id from tests where id = $1 and status = 'published'`, [body.test_id]);
    if (!rows[0]) throw new ApiError(404, 'That test is not available.');

    const token = generateToken();
    const { rows: created } = await db.query(
      `insert into attempts (test_id, token_hash, full_name, status, ip, user_agent)
       values ($1, $2, $3, 'requested', $4, $5)
       returning id, requested_at`,
      [body.test_id, hashToken(token), body.full_name, req.ip, (req.get('user-agent') || '').slice(0, 500)],
    );
    if (config.demoMode) console.log(`[demo] access request ${created[0].id} for ${body.full_name}`);
    res.status(201).json({ attempt_id: created[0].id, token, requested_at: created[0].requested_at });
  }));

  return router;
}
