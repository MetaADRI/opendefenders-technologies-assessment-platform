import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import QRCode from 'qrcode';
import { z } from 'zod';
import { config } from '../config.js';
import { ah, ApiError } from '../lib/http.js';
import { signAdminToken, requireAdmin, issueAdminSession } from '../middleware/auth.js';
import { generateToken, hashToken } from '../lib/crypto.js';
import {
  buildOtpAuthUri,
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpSecret,
  verifyTotpCode,
} from '../lib/totp.js';
import { parseImportData } from '../lib/import.js';
import { recomputeScores } from '../services/scoring.js';
import { computeMaxDuration } from '../lib/rules.js';
import { withTransaction } from '../db.js';

const sectionSchema = z.object({
  id: z.string().uuid().optional(),
  code: z.string().trim().min(1).max(8),
  title: z.string().trim().min(1).max(120),
  type: z.enum(['mcq', 'short', 'essay']),
  time_per_question_sec: z.coerce.number().int().min(10).max(24 * 3600),
  mandatory: z.coerce.boolean().default(true),
  choose_n: z.union([z.coerce.number().int().min(1).max(100), z.null()]).optional().default(null),
  marks_per_question: z.coerce.number().min(0).max(1000).default(1),
  position: z.coerce.number().int().min(0).max(100).optional(),
});

const settingsSchema = z.object({
  violation_policy: z.enum(['log_only', 'warn', 'terminate_after_n']).default('warn'),
  violation_limit: z.coerce.number().int().min(1).max(50).default(5),
  shuffle_options: z.coerce.boolean().default(false),
  max_words: z.object({
    short: z.coerce.number().int().min(1).max(500).optional(),
    essay: z.coerce.number().int().min(1).max(2000).optional(),
  }).optional(),
  overall_duration_minutes: z.coerce.number().int().min(1).max(24 * 60).optional(),
  show_answer_keys: z.boolean().optional(),
});

const claimCodeSchema = z.object({ email: z.string().trim().email().max(200) });
const resolveReviewSchema = z.object({
  status: z.enum(['resolved', 'rejected']),
  response: z.string().trim().max(4000).default(''),
});

function audit(db, action, attemptId = null, meta = {}) {
  return db.query(`insert into admin_audit (action, attempt_id, meta) values ($1, $2, $3)`,
    [action, attemptId, JSON.stringify(meta)]);
}

const challengeSchema = z.object({ challenge: z.string().min(20).max(200) });
const totpSchema = challengeSchema.extend({ code: z.string().regex(/^\d{6}$/) });

function idleMinutes() {
  return Number.isFinite(config.adminIdleMinutes) && config.adminIdleMinutes > 0
    ? config.adminIdleMinutes : 20;
}

function mfaChallengeMinutes() {
  return Number.isFinite(config.adminMfaChallengeMinutes) && config.adminMfaChallengeMinutes > 0
    ? config.adminMfaChallengeMinutes : 5;
}

async function createMfaChallenge(db, email, purpose, secret = null) {
  const challenge = generateToken();
  const ciphertext = secret ? encryptTotpSecret(secret) : null;
  if (purpose === 'enroll') {
    await db.query(
      `update admin_mfa_challenges
          set used_at = now()
        where email = $1 and purpose = 'enroll' and used_at is null`,
      [email],
    );
  }
  await db.query(
    `insert into admin_mfa_challenges (token_hash, email, purpose, secret_ciphertext, expires_at)
     values ($1, $2, $3, $4, now() + ($5::numeric * interval '1 minute'))`,
    [hashToken(challenge), email, purpose, ciphertext, mfaChallengeMinutes()],
  );
  return challenge;
}

async function loadMfaChallenge(db, challenge, purpose) {
  const { rows } = await db.query(
    `select email, purpose, secret_ciphertext
       from admin_mfa_challenges
      where token_hash = $1 and purpose = $2 and used_at is null and expires_at > now()`,
    [hashToken(challenge), purpose],
  );
  return rows[0] || null;
}

async function consumeMfaChallenge(db, challenge, purpose) {
  const { rows } = await db.query(
    `update admin_mfa_challenges
        set used_at = now()
      where token_hash = $1 and purpose = $2 and used_at is null and expires_at > now()
      returning email`,
    [hashToken(challenge), purpose],
  );
  return rows[0] || null;
}

async function qrDataUrl(uri) {
  const svg = await QRCode.toString(uri, {
    type: 'svg',
    margin: 2,
    width: 260,
    errorCorrectionLevel: 'M',
    color: { dark: '#14283d', light: '#ffffff' },
  });
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

async function finishAdminLogin(db, res, email) {
  const token = signAdminToken(email);
  await issueAdminSession(db, email, token);
  await audit(db, 'admin_session_issued', null, { email, mfa: true });
  return res.json({
    token,
    email,
    expires_in: (Number.isFinite(config.adminSessionHours) && config.adminSessionHours > 0
      ? config.adminSessionHours : 8) * 3600,
    idle_timeout_seconds: idleMinutes() * 60,
  });
}

const csvCell = (v) => {
  let s = v == null ? '' : String(v);
  // Prevent spreadsheet formula injection from candidate-supplied text.
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

export function adminRouter(db) {
  const router = Router();

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many login attempts. Try again later.' },
  });

  const mfaLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 12,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many verification attempts. Try again later.' },
  });

  router.post('/admin/login', loginLimiter, ah(async (req, res) => {
    const body = z.object({ email: z.string().email(), password: z.string().min(1).max(200) }).parse(req.body);
    const emailOk = body.email.toLowerCase() === config.adminEmail;
    const passOk = config.adminPasswordHash ? await bcrypt.compare(body.password, config.adminPasswordHash) : false;
    if (!emailOk || !passOk) {
      await audit(db, 'admin_login_failed', null, { email: body.email.toLowerCase() });
      throw new ApiError(401, 'Incorrect email or password.');
    }
    await audit(db, 'admin_password_verified', null, { email: config.adminEmail });

    const existing = await db.query('select email from admin_mfa where email = $1', [config.adminEmail]);
    if (existing.rows[0]) {
      const challenge = await createMfaChallenge(db, config.adminEmail, 'verify');
      return res.json({
        mfa_required: true,
        mfa_token: challenge,
        email: config.adminEmail,
        idle_timeout_seconds: idleMinutes() * 60,
      });
    }

    const secret = generateTotpSecret();
    const challenge = await createMfaChallenge(db, config.adminEmail, 'enroll', secret);
    return res.json({
      enrollment_required: true,
      mfa_token: challenge,
      email: config.adminEmail,
      idle_timeout_seconds: idleMinutes() * 60,
    });
  }));

  router.post('/admin/totp/enroll/start', mfaLimiter, ah(async (req, res) => {
    const body = challengeSchema.parse(req.body);
    const challenge = await loadMfaChallenge(db, body.challenge, 'enroll');
    if (!challenge) throw new ApiError(401, 'Enrollment session expired. Sign in again.');
    const secret = decryptTotpSecret(challenge.secret_ciphertext);
    const otpauthUri = buildOtpAuthUri(secret, challenge.email);
    return res.json({
      email: challenge.email,
      secret,
      otpauth_uri: otpauthUri,
      qr_data_url: await qrDataUrl(otpauthUri),
      period_seconds: 30,
    });
  }));

  router.post('/admin/totp/enroll/confirm', mfaLimiter, ah(async (req, res) => {
    const body = totpSchema.parse(req.body);
    const challenge = await loadMfaChallenge(db, body.challenge, 'enroll');
    if (!challenge) throw new ApiError(401, 'Enrollment session expired. Sign in again.');
    const enrolled = await db.query('select 1 from admin_mfa where email = $1', [challenge.email]);
    if (enrolled.rows[0]) throw new ApiError(409, 'Authenticator already configured. Sign in again.');
    const secret = decryptTotpSecret(challenge.secret_ciphertext);
    const counter = verifyTotpCode(body.code, secret, 0);
    if (counter === null) {
      await audit(db, 'admin_totp_failed', null, { email: challenge.email, stage: 'enroll' });
      throw new ApiError(401, 'Invalid authenticator code.');
    }
    const consumed = await consumeMfaChallenge(db, body.challenge, 'enroll');
    if (!consumed) throw new ApiError(409, 'Enrollment already completed. Sign in again.');
    await db.query(
      `update admin_mfa_challenges
          set used_at = now()
        where email = $1 and purpose = 'enroll' and used_at is null and token_hash <> $2`,
      [consumed.email, hashToken(body.challenge)],
    );
    const inserted = await db.query(
      `insert into admin_mfa (email, secret_ciphertext, last_counter, confirmed_at, updated_at)
       values ($1, $2, $3, now(), now())
       on conflict (email) do nothing
       returning email`,
      [consumed.email, encryptTotpSecret(secret), counter],
    );
    if (!inserted.rows[0]) throw new ApiError(409, 'Authenticator already configured. Sign in again.');
    await audit(db, 'admin_totp_enrolled', null, { email: consumed.email });
    return finishAdminLogin(db, res, consumed.email);
  }));

  router.post('/admin/totp/verify', mfaLimiter, ah(async (req, res) => {
    const body = totpSchema.parse(req.body);
    const challenge = await loadMfaChallenge(db, body.challenge, 'verify');
    if (!challenge) throw new ApiError(401, 'Verification session expired. Sign in again.');
    const { rows } = await db.query(
      'select secret_ciphertext, last_counter from admin_mfa where email = $1',
      [challenge.email],
    );
    if (!rows[0]) throw new ApiError(401, 'Authenticator not configured. Sign in again.');
    const counter = verifyTotpCode(body.code, decryptTotpSecret(rows[0].secret_ciphertext), rows[0].last_counter);
    if (counter === null) {
      await audit(db, 'admin_totp_failed', null, { email: challenge.email, stage: 'verify' });
      throw new ApiError(401, 'Invalid authenticator code.');
    }
    const consumed = await consumeMfaChallenge(db, body.challenge, 'verify');
    if (!consumed) throw new ApiError(409, 'Verification already completed. Sign in again.');
    const updated = await db.query(
      `update admin_mfa set last_counter = $2, updated_at = now()
        where email = $1 and last_counter < $2
        returning email`,
      [consumed.email, counter],
    );
    if (!updated.rows[0]) throw new ApiError(401, 'Invalid authenticator code.');
    await audit(db, 'admin_totp_verified', null, { email: consumed.email });
    return finishAdminLogin(db, res, consumed.email);
  }));

  router.use('/admin', requireAdmin(db));

  router.get('/admin/me', (req, res) => res.json({
    email: req.admin.sub,
    idle_timeout_seconds: idleMinutes() * 60,
  }));

  router.post('/admin/activity', ah(async (req, res) => {
    await db.query(
      `update admin_sessions
          set last_activity_at = now()
        where token_hash = $1 and revoked_at is null and expires_at > now()`,
      [hashToken(req.adminToken)],
    );
    return res.json({ ok: true, idle_timeout_seconds: idleMinutes() * 60 });
  }));

  router.post('/admin/logout', ah(async (req, res) => {
    await db.query(
      'update admin_sessions set revoked_at = now() where token_hash = $1 and revoked_at is null',
      [hashToken(req.adminToken)],
    );
    await audit(db, 'admin_logout', null, { email: req.admin.sub });
    return res.json({ ok: true });
  }));

  // ---------------- overview ----------------
  router.get('/admin/overview', ah(async (_req, res) => {
    const counts = await db.query(
      `select
         count(*) filter (where status = 'requested')::int as pending,
         count(*) filter (where status in ('in_progress','blocked_refresh'))::int as active,
         count(*) filter (where status = 'submitted')::int as submitted,
          count(*) filter (where status = 'submitted' and finished_at::date = current_date)::int as submitted_today,
          count(*)::int as total_attempts,
          count(*) filter (where results_released)::int as released,
          count(*) filter (where status in ('submitted','expired') and exists (
            select 1 from answers an
             join questions q on q.id = an.question_id
             join sections s on s.id = q.section_id
            where an.attempt_id = attempts.id and s.type <> 'mcq'
              and an.submitted_at is not null and an.score is null
          ))::int as pending_grading
        from attempts`,
    );
    const candidateCounts = await db.query(
      `select count(*)::int as candidates from candidates`,
    );
    const tests = await db.query(
      `select count(*) filter (where status = 'published')::int as published, count(*)::int as total from tests`,
    );
    const pending = await db.query(
      `select a.id, a.full_name, a.status, a.requested_at, a.country, t.name as test_name
         from attempts a join tests t on t.id = a.test_id
        where a.status = 'requested' order by a.requested_at asc limit 100`,
    );
    const live = await db.query(
      `select a.id, a.full_name, a.status, a.started_at, a.last_heartbeat_at, t.name as test_name,
              (select max(q.number) from attempt_questions aq join questions q on q.id = aq.question_id
                where aq.attempt_id = a.id and aq.status = 'served') as current_question,
              (select count(*)::int from proctor_events pe
                where pe.attempt_id = a.id and pe.type in ('tab_hidden','window_blur','fullscreen_exit','paste_attempt','copy_attempt','blocked_shortcut','print_screen_key')) as violations
         from attempts a join tests t on t.id = a.test_id
        where a.status in ('approved','details_done','ready','in_progress','blocked_refresh')
        order by a.requested_at desc limit 100`,
    );
    res.json({
      counts: { ...counts.rows[0], ...tests.rows[0], ...candidateCounts.rows[0] },
      pending: pending.rows,
      live: live.rows,
      server_now: Date.now(),
    });
  }));

  // ---------------- tests ----------------
  router.get('/admin/tests', ah(async (_req, res) => {
    const tests = await db.query(
      `select t.*,
              (select count(*)::int from questions q where q.test_id = t.id) as question_count,
              (select count(*)::int from attempts a where a.test_id = t.id) as attempt_count
         from tests t order by t.created_at desc`,
    );
    const sections = await db.query(
      `select s.*, (select count(*)::int from questions q where q.section_id = s.id) as question_count
         from sections s order by s.position`,
    );
    const byTest = new Map();
    for (const s of sections.rows) {
      if (!byTest.has(s.test_id)) byTest.set(s.test_id, []);
      byTest.get(s.test_id).push({ ...s, time_per_question_sec: Number(s.time_per_question_sec), marks_per_question: Number(s.marks_per_question) });
    }
    res.json({
      tests: tests.rows.map((t) => ({
        ...t,
        sections: byTest.get(t.id) || [],
        max_duration_minutes: computeMaxDuration(byTest.get(t.id) || [], t.settings?.overall_duration_minutes),
      })),
    });
  }));

  router.post('/admin/tests', ah(async (req, res) => {
    const body = z.object({
      name: z.string().trim().min(2).max(160),
      description: z.string().max(2000).optional().default(''),
    }).parse(req.body);
    const { rows } = await db.query(
      `insert into tests (name, description, status) values ($1, $2, 'draft') returning *`,
      [body.name, body.description],
    );
    await audit(db, 'test_created', null, { test_id: rows[0].id });
    res.status(201).json({ test: rows[0] });
  }));

  router.get('/admin/tests/:id', ah(async (req, res) => {
    const test = await db.query(`select * from tests where id = $1`, [req.params.id]);
    if (!test.rows[0]) throw new ApiError(404, 'Test not found.');
    const sections = await db.query(
      `select s.*, (select count(*)::int from questions q where q.section_id = s.id) as question_count
         from sections s where s.test_id = $1 order by s.position, s.code`,
      [req.params.id],
    );
    res.json({
      test: test.rows[0],
      sections: sections.rows.map((s) => ({
        ...s,
        time_per_question_sec: Number(s.time_per_question_sec),
        marks_per_question: Number(s.marks_per_question),
      })),
      max_duration_minutes: computeMaxDuration(sections.rows, test.rows[0].settings?.overall_duration_minutes),
    });
  }));

  router.patch('/admin/tests/:id', ah(async (req, res) => {
    const body = z.object({
      name: z.string().trim().min(2).max(160).optional(),
      description: z.string().max(2000).optional(),
      instructions_md: z.string().max(20_000).optional(),
      settings: settingsSchema.optional(),
    }).parse(req.body);
    const sets = [];
    const params = [];
    const map = { name: 'name', description: 'description', instructions_md: 'instructions_md', settings: 'settings' };
    if (body.settings !== undefined) {
      const current = await db.query('select settings from tests where id = $1', [req.params.id]);
      if (!current.rows[0]) throw new ApiError(404, 'Test not found.');
      body.settings = { ...current.rows[0].settings, ...body.settings,
        max_words: { ...(current.rows[0].settings?.max_words || {}), ...(body.settings.max_words || {}) } };
    }
    for (const [key, col] of Object.entries(map)) {
      if (body[key] === undefined) continue;
      params.push(key === 'settings' ? JSON.stringify(body[key]) : body[key]);
      sets.push(`${col} = $${params.length}`);
    }
    if (!sets.length) throw new ApiError(422, 'Nothing to update.');
    params.push(req.params.id);
    const { rows } = await db.query(
      `update tests set ${sets.join(', ')}, updated_at = now() where id = $${params.length} returning *`,
      params,
    );
    if (!rows[0]) throw new ApiError(404, 'Test not found.');
    res.json({ test: rows[0] });
  }));

  router.post('/admin/tests/:id/publish', ah(async (req, res) => {
    const published = z.boolean().parse(req.body?.published);
    const { rows } = await db.query(
      `update tests set status = $2, updated_at = now() where id = $1 and status <> 'archived' returning id, status`,
      [req.params.id, published ? 'published' : 'draft'],
    );
    if (!rows[0]) throw new ApiError(404, 'Test not found or archived.');
    await audit(db, published ? 'test_published' : 'test_unpublished', null, { test_id: req.params.id });
    res.json({ ok: true, ...rows[0] });
  }));

  router.post('/admin/tests/:id/archive', ah(async (req, res) => {
    const active = await db.query(
      `select count(*)::int as n from attempts where test_id = $1 and status in ('approved','details_done','ready','in_progress','blocked_refresh')`,
      [req.params.id],
    );
    if (active.rows[0].n > 0) throw new ApiError(409, 'Finish or cancel live attempts before archiving this test.');
    const { rows } = await db.query(
      `update tests set status = 'archived', updated_at = now() where id = $1 returning id, status`,
      [req.params.id],
    );
    if (!rows[0]) throw new ApiError(404, 'Test not found.');
    await audit(db, 'test_archived', null, { test_id: req.params.id });
    res.json({ ok: true, ...rows[0] });
  }));

  router.post('/admin/tests/:id/duplicate', ah(async (req, res) => {
    const result = await withTransaction(async (client) => {
      const t = (await client.query(`select * from tests where id = $1`, [req.params.id])).rows[0];
      if (!t) throw new ApiError(404, 'Test not found.');
      const copy = (await client.query(
        `insert into tests (name, description, instructions_md, status, settings)
         values ($1, $2, $3, 'draft', $4) returning *`,
        [`${t.name} (copy)`, t.description, t.instructions_md, t.settings],
      )).rows[0];
      const sections = (await client.query(`select * from sections where test_id = $1`, [t.id])).rows;
      for (const s of sections) {
        const ns = (await client.query(
          `insert into sections (test_id, code, title, type, time_per_question_sec, mandatory, choose_n, marks_per_question, position)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
          [copy.id, s.code, s.title, s.type, s.time_per_question_sec, s.mandatory, s.choose_n, s.marks_per_question, s.position],
        )).rows[0];
        const questions = (await client.query(`select * from questions where section_id = $1 order by number`, [s.id])).rows;
        for (const q of questions) {
          const nq = (await client.query(
            `insert into questions (test_id, section_id, number, prompt, marks, model_answer)
             values ($1,$2,$3,$4,$5,$6) returning id`,
            [copy.id, ns.id, q.number, q.prompt, q.marks, q.model_answer],
          )).rows[0];
          const options = (await client.query(`select * from options where question_id = $1 order by position`, [q.id])).rows;
          for (const o of options) {
            await client.query(
              `insert into options (question_id, label, text, is_correct, position) values ($1,$2,$3,$4,$5)`,
              [nq.id, o.label, o.text, o.is_correct, o.position],
            );
          }
        }
      }
      return copy;
    });
    res.status(201).json({ test: result });
  }));

  // ---------------- sections ----------------
  router.put('/admin/tests/:id/sections', ah(async (req, res) => {
    const body = z.object({ sections: z.array(sectionSchema).min(1).max(20) }).parse(req.body);
    const codes = new Set();
    for (const s of body.sections) {
      const code = s.code.toUpperCase();
      if (codes.has(code)) throw new ApiError(422, `Section code ${code} is used twice.`);
      codes.add(code);
    }
    const result = await withTransaction(async (client) => {
      const test = await client.query(`select id from tests where id = $1`, [req.params.id]);
      if (!test.rows[0]) throw new ApiError(404, 'Test not found.');
      const existing = await client.query(`select * from sections where test_id = $1`, [req.params.id]);
      const keptIds = [];
      for (const [i, s] of body.sections.entries()) {
        const position = s.position ?? i + 1;
        const match = existing.rows.find((e) => e.id === s.id || e.code.toUpperCase() === s.code.toUpperCase());
        if (match) {
          if (match.type !== s.type) {
            const used = await client.query(`select count(*)::int as n from questions where section_id = $1`, [match.id]);
            if (used.rows[0].n > 0) {
              throw new ApiError(409, `Section ${match.code} already has questions; its type cannot change.`);
            }
          }
          await client.query(
            `update sections set code=$2, title=$3, type=$4, time_per_question_sec=$5, mandatory=$6,
                    choose_n=$7, marks_per_question=$8, position=$9 where id=$1`,
            [match.id, s.code.toUpperCase(), s.title, s.type, s.time_per_question_sec, s.mandatory,
              s.type === 'essay' ? s.choose_n : null, s.marks_per_question, position],
          );
          keptIds.push(match.id);
        } else {
          const inserted = await client.query(
            `insert into sections (test_id, code, title, type, time_per_question_sec, mandatory, choose_n, marks_per_question, position)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
            [req.params.id, s.code.toUpperCase(), s.title, s.type, s.time_per_question_sec, s.mandatory,
              s.type === 'essay' ? s.choose_n : null, s.marks_per_question, position],
          );
          keptIds.push(inserted.rows[0].id);
        }
      }
      for (const old of existing.rows) {
        if (keptIds.includes(old.id)) continue;
        const used = await client.query(`select count(*)::int as n from questions where section_id = $1`, [old.id]);
        if (used.rows[0].n > 0) throw new ApiError(409, `Section ${old.code} still has questions. Delete them before removing the section.`);
        await client.query(`delete from sections where id = $1`, [old.id]);
      }
      const sections = await client.query(
        `select s.*, (select count(*)::int from questions q where q.section_id = s.id) as question_count
           from sections s where s.test_id = $1 order by s.position, s.code`,
        [req.params.id],
      );
      return sections.rows;
    });
    const { rows: testSettings } = await db.query('select settings from tests where id = $1', [req.params.id]);
    res.json({ ok: true, sections: result,
      max_duration_minutes: computeMaxDuration(result, testSettings[0]?.settings?.overall_duration_minutes) });
  }));

  // ---------------- questions ----------------
  const optionSchema = z.object({
    label: z.string().trim().toUpperCase().min(1).max(1),
    text: z.string().trim().min(1).max(2000),
    is_correct: z.coerce.boolean().default(false),
  });

  const questionSchema = z.object({
    section_id: z.string().uuid(),
    number: z.coerce.number().int().min(1).max(100_000),
    prompt: z.string().trim().min(1).max(20_000),
    marks: z.union([z.coerce.number().min(0).max(1000), z.null()]).optional(),
    model_answer: z.string().max(20_000).optional().nullable(),
    options: z.array(optionSchema).max(10).optional(),
  });

  router.get('/admin/tests/:id/questions', ah(async (req, res) => {
    const questions = await db.query(
      `select q.*, s.code as section_code, s.type, s.marks_per_question
         from questions q join sections s on s.id = q.section_id
        where q.test_id = $1 order by q.number`,
      [req.params.id],
    );
    const { rows: options } = await db.query(
      `select o.* from options o join questions q on q.id = o.question_id where q.test_id = $1 order by o.position, o.label`,
      [req.params.id],
    );
    const byQuestion = new Map();
    for (const o of options) {
      if (!byQuestion.has(o.question_id)) byQuestion.set(o.question_id, []);
      byQuestion.get(o.question_id).push(o);
    }
    res.json({
      questions: questions.rows.map((q) => ({
        ...q,
        marks: q.marks == null ? null : Number(q.marks),
        effective_marks: Number(q.marks ?? q.marks_per_question),
        options: byQuestion.get(q.id) || [],
      })),
    });
  }));

  async function writeOptions(client, questionId, options, type) {
    await client.query(`delete from options where question_id = $1`, [questionId]);
    if (type !== 'mcq') return;
    for (const [i, o] of options.entries()) {
      await client.query(
        `insert into options (question_id, label, text, is_correct, position) values ($1,$2,$3,$4,$5)`,
        [questionId, o.label, o.text, o.is_correct, i + 1],
      );
    }
  }

  router.post('/admin/tests/:id/questions', ah(async (req, res) => {
    const body = questionSchema.parse(req.body);
    const question = await withTransaction(async (client) => {
      const section = await client.query(`select * from sections where id = $1 and test_id = $2`, [body.section_id, req.params.id]);
      if (!section.rows[0]) throw new ApiError(422, 'Section does not belong to this test.');
      const options = body.options || [];
      if (section.rows[0].type === 'mcq') {
        if (options.length < 2) throw new ApiError(422, 'MCQ questions need at least two options.');
        if (options.filter((o) => o.is_correct).length !== 1) throw new ApiError(422, 'Mark exactly one option correct.');
      }
      const q = await client.query(
        `insert into questions (test_id, section_id, number, prompt, marks, model_answer)
         values ($1,$2,$3,$4,$5,$6) returning *`,
        [req.params.id, body.section_id, body.number, body.prompt, body.marks ?? null, body.model_answer || null],
      );
      await writeOptions(client, q.rows[0].id, options, section.rows[0].type);
      return q.rows[0];
    });
    res.status(201).json({ question });
  }));

  router.patch('/admin/questions/:id', ah(async (req, res) => {
    const body = questionSchema.partial().parse(req.body);
    const question = await withTransaction(async (client) => {
      const current = await client.query(
        `select q.*, s.type from questions q join sections s on s.id = q.section_id where q.id = $1`, [req.params.id],
      );
      if (!current.rows[0]) throw new ApiError(404, 'Question not found.');
      const cur = current.rows[0];
      if (body.section_id && body.section_id !== cur.section_id) {
        throw new ApiError(422, 'A question cannot be moved to another section. Delete it and add it to the new section.');
      }
      if (body.options) {
        const served = await client.query(`select count(*)::int as n from attempt_questions where question_id = $1`, [cur.id]);
        if (served.rows[0].n > 0) {
          throw new ApiError(409, 'This question has already been served; its options can no longer be changed.');
        }
      }
      if (body.options) {
        if (cur.type === 'mcq' && (body.options.length < 2 || body.options.filter((o) => o.is_correct).length !== 1)) {
          throw new ApiError(422, 'MCQ questions need at least two options and exactly one correct.');
        }
      }
      const updated = await client.query(
        `update questions set number = $2, prompt = $3, marks = $4, model_answer = $5 where id = $1 returning *`,
        [cur.id, body.number ?? cur.number, body.prompt ?? cur.prompt, body.marks === undefined ? cur.marks : body.marks,
          body.model_answer === undefined ? cur.model_answer : body.model_answer],
      );
      if (body.options) await writeOptions(client, cur.id, body.options, cur.type);
      return updated.rows[0];
    });
    res.json({ question });
  }));

  router.delete('/admin/questions/:id', ah(async (req, res) => {
    const used = await db.query(`select count(*)::int as n from attempt_questions where question_id = $1`, [req.params.id]);
    if (used.rows[0].n > 0) throw new ApiError(409, 'This question has been served to candidates and cannot be deleted.');
    const { rowCount } = await db.query(`delete from questions where id = $1`, [req.params.id]);
    if (!rowCount) throw new ApiError(404, 'Question not found.');
    res.json({ ok: true });
  }));

  router.post('/admin/tests/:id/reorder', ah(async (req, res) => {
    const body = z.object({ ids: z.array(z.string().uuid()).min(1) }).parse(req.body);
    await withTransaction(async (client) => {
      const owned = await client.query(`select id from questions where test_id = $1`, [req.params.id]);
      const ownedIds = new Set(owned.rows.map((r) => r.id));
      if (body.ids.some((id) => !ownedIds.has(id))) throw new ApiError(422, 'A question does not belong to this test.');
      await client.query(`update questions set number = number + 500000 where test_id = $1`, [req.params.id]);
      for (const [i, id] of body.ids.entries()) {
        await client.query(`update questions set number = $2 where id = $1`, [id, i + 1]);
      }
    });
    res.json({ ok: true });
  }));

  // ---------------- import ----------------
  router.post('/admin/tests/:id/import', ah(async (req, res) => {
    const body = z.object({
      format: z.enum(['csv', 'json']),
      data: z.any(),
      confirm: z.boolean().default(false),
    }).parse(req.body);
    const { rows: sections } = await db.query(`select * from sections where test_id = $1 order by position`, [req.params.id]);
    if (!sections.length) throw new ApiError(422, 'Add at least one section before importing questions.');
    const { items, errors } = parseImportData({ format: body.format, data: body.data, sections });

    const { rows: existing } = await db.query(`select number from questions where test_id = $1`, [req.params.id]);
    const existingNumbers = new Set(existing.map((r) => r.number));
    const withConflicts = items.map((item) => ({
      ...item,
      conflict: existingNumbers.has(item.number),
    }));
    const blocking = withConflicts.filter((i) => i.conflict).map((i) => ({
      row: i.index, message: `Question number ${i.number} already exists.`,
    }));

    if (!body.confirm) {
      return res.json({ preview: withConflicts, errors: [...errors, ...blocking], valid: withConflicts.length - blocking.length });
    }
    if (errors.some((e) => !String(e.message).startsWith('Ignoring'))) {
      throw new ApiError(422, 'Fix the import errors before saving.', { errors });
    }
    if (blocking.length) throw new ApiError(422, 'Some question numbers already exist.', { errors: blocking });
    if (!withConflicts.length) throw new ApiError(422, 'There is nothing to import.');

    await withTransaction(async (client) => {
      for (const item of withConflicts) {
        const q = await client.query(
          `insert into questions (test_id, section_id, number, prompt, marks, model_answer)
           values ($1,$2,$3,$4,$5,$6) returning id`,
          [req.params.id, item.section_id, item.number, item.prompt, item.marks, item.model_answer],
        );
        for (const [letter, text] of Object.entries(item.options)) {
          await client.query(
            `insert into options (question_id, label, text, is_correct, position)
             values ($1,$2,$3,$4,$5)`,
            [q.rows[0].id, letter, text, letter === item.correct, Object.keys(item.options).indexOf(letter) + 1],
          );
        }
      }
    });
    res.json({ ok: true, imported: withConflicts.length });
  }));

  // ---------------- access requests / attempts ----------------
  router.get('/admin/requests', ah(async (req, res) => {
    const status = req.query.status === undefined ? 'requested' : String(req.query.status);
    const { rows } = await db.query(
      `select a.id, a.full_name, a.status, a.requested_at, a.country, a.email, t.name as test_name
         from attempts a join tests t on t.id = a.test_id
        where ($1 = 'all' or a.status = $1) order by a.requested_at desc limit 200`,
      [status],
    );
    res.json({ requests: rows });
  }));

  router.post('/admin/attempts/:id/approve', ah(async (req, res) => {
    const { rows } = await db.query(
      `update attempts set status = 'approved', approved_at = now()
        where id = $1 and status = 'requested' returning id, status`,
      [req.params.id],
    );
    if (!rows[0]) throw new ApiError(409, 'That request is no longer pending.');
    await audit(db, 'attempt_approved', req.params.id);
    res.json({ ok: true, ...rows[0] });
  }));

  router.post('/admin/attempts/:id/deny', ah(async (req, res) => {
    const { rows } = await db.query(
      `update attempts set status = 'denied', finished_at = now()
        where id = $1 and status = 'requested' returning id, status`,
      [req.params.id],
    );
    if (!rows[0]) throw new ApiError(409, 'That request is no longer pending.');
    await audit(db, 'attempt_denied', req.params.id);
    res.json({ ok: true, ...rows[0] });
  }));

  router.get('/admin/attempts', ah(async (req, res) => {
    const filters = [];
    const params = [];
    const add = (sql, value) => { params.push(value); filters.push(sql.replace('?', `$${params.length}`)); };
    if (req.query.test_id) add('a.test_id = ?', req.query.test_id);
    if (req.query.status && req.query.status !== 'all') add('a.status = ?', req.query.status);
    if (req.query.country) add('a.country ilike ?', `%${req.query.country}%`);
    if (req.query.q) {
      params.push(`%${req.query.q}%`, `%${req.query.q}%`);
      filters.push(`(a.full_name ilike $${params.length - 1} or a.email ilike $${params.length})`);
    }
    const { rows } = await db.query(
      `select a.id, a.full_name, a.email, a.organisation, a.country, a.status, a.requested_at,
              a.started_at, a.finished_at, a.mcq_score, a.written_score, a.total_score, a.results_released,
              t.name as test_name,
              (select count(*)::int from proctor_events pe where pe.attempt_id = a.id
                and pe.type in ('tab_hidden','window_blur','fullscreen_exit','paste_attempt','copy_attempt','blocked_shortcut','print_screen_key')) as violations
         from attempts a join tests t on t.id = a.test_id
        ${filters.length ? `where ${filters.join(' and ')}` : ''}
        order by a.requested_at desc limit 500`,
      params,
    );
    res.json({ attempts: rows });
  }));

  router.get('/admin/attempts/export.csv', ah(async (_req, res) => {
    const { rows } = await db.query(
      `select a.*, t.name as test_name,
              (select count(*)::int from proctor_events pe where pe.attempt_id = a.id
                and pe.type in ('tab_hidden','window_blur','fullscreen_exit','paste_attempt','copy_attempt','blocked_shortcut','print_screen_key')) as violations,
              (select string_agg(ss.code || ':' || ss.score || '/' || ss.max_marks, ' | ' order by ss.position)
                 from (
                   select s.code, s.position,
                          coalesce(sum(case when s.type = 'mcq'
                            then case when o.is_correct then coalesce(q.marks, s.marks_per_question) else 0 end
                            else coalesce(an.score, 0) end), 0) as score,
                          coalesce(sum(coalesce(q.marks, s.marks_per_question)), 0) as raw_max_marks,
                          least(count(q.id), coalesce(s.choose_n, count(q.id))) * s.marks_per_question as max_marks
                     from sections s
                     left join questions q on q.section_id = s.id
                     left join answers an on an.question_id = q.id and an.attempt_id = a.id
                     left join options o on o.id = an.option_id
                    where s.test_id = a.test_id
                    group by s.id, s.code, s.position
                 ) ss) as section_scores
         from attempts a join tests t on t.id = a.test_id order by a.requested_at desc`,
    );
    const header = ['attempt_id', 'test', 'full_name', 'email', 'organisation', 'country', 'phone', 'job_title',
      'status', 'requested_at', 'started_at', 'finished_at', 'duration_minutes',
      'mcq_score', 'written_score', 'total_score', 'section_scores', 'violations', 'results_released'];
    const lines = [header.join(',')];
    for (const r of rows) {
      const duration = r.started_at && r.finished_at
        ? Math.round((new Date(r.finished_at) - new Date(r.started_at)) / 60000) : '';
      lines.push([
        r.id, r.test_name, r.full_name, r.email, r.organisation, r.country, r.phone, r.job_title,
        r.status, r.requested_at?.toISOString(), r.started_at?.toISOString(), r.finished_at?.toISOString(),
        duration, r.mcq_score, r.written_score, r.total_score, r.section_scores, r.violations, r.results_released,
      ].map(csvCell).join(','));
    }
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="assesshub-attempts.csv"');
    res.send(lines.join('\n'));
  }));

  router.get('/admin/attempts/:id', ah(async (req, res) => {
    const attempt = await db.query(
      `select a.*, t.name as test_name, t.instructions_md, t.settings,
              c.email as candidate_email
          from attempts a
          join tests t on t.id = a.test_id
          left join candidates c on c.id = a.candidate_id
         where a.id = $1`,
      [req.params.id],
    );
    if (!attempt.rows[0]) throw new ApiError(404, 'Attempt not found.');
    const a = attempt.rows[0];
    const sections = await db.query(
      `select s.*, (select count(*)::int from questions q where q.section_id = s.id) as question_count
         from sections s where s.test_id = $1 order by s.position`,
      [a.test_id],
    );
    const questions = await db.query(
      `select q.id, q.number, q.prompt, q.marks, q.model_answer, s.code as section_code, s.type,
              s.marks_per_question, s.choose_n,
              an.id as answer_id, an.text_answer, an.submitted_at, an.auto_submitted, an.score,
              an.marker_comment, an.marked_at, an.option_id,
              o.label as chosen_label, o.text as chosen_text,
              aq.status as attempt_question_status, aq.served_at, aq.deadline_at
         from questions q
         join sections s on s.id = q.section_id
         left join answers an on an.question_id = q.id and an.attempt_id = $2
         left join options o on o.id = an.option_id
         left join attempt_questions aq on aq.question_id = q.id and aq.attempt_id = $2
        where q.test_id = $1 order by q.number`,
      [a.test_id, a.id],
    );
    const { rows: options } = await db.query(
      `select o.id, o.question_id, o.label, o.text, o.is_correct
         from options o join questions q on q.id = o.question_id where q.test_id = $1 order by o.label`,
      [a.test_id],
    );
    const byQ = new Map();
    for (const o of options) {
      if (!byQ.has(o.question_id)) byQ.set(o.question_id, []);
      byQ.get(o.question_id).push(o);
    }
    const events = await db.query(
      `select id, type, occurred_at, duration_ms, meta from proctor_events
        where attempt_id = $1 order by occurred_at asc limit 2000`, [a.id],
    );
    const rewrite = await db.query(
      `select id, status, requested_at from attempts where supersedes_attempt_id = $1 order by requested_at desc limit 1`,
      [a.id],
    );
    const reviewRequests = await db.query(
      `select rr.id, rr.question_id, q.number as question_number,
              left(q.prompt, 200) as question_prompt, rr.message, rr.status,
              rr.response, rr.resolved_at, rr.created_at
         from grade_review_requests rr
         left join questions q on q.id = rr.question_id
        where rr.attempt_id = $1
        order by rr.created_at desc limit 100`,
      [a.id],
    );
    const optionCorrect = new Map(options.map((o) => [o.id, o.is_correct]));
    const section_scores = sections.rows.map((s) => {
      const owned = questions.rows.filter((q) => q.section_code === s.code);
      let score = 0;
      let max = 0;
      for (const q of owned) {
        const marks = Number(q.marks ?? q.marks_per_question) || 0;
        max += marks;
        if (q.type === 'mcq') {
          if (q.option_id && optionCorrect.get(q.option_id)) score += marks;
        } else {
          score += Number(q.score) || 0;
        }
      }
      if (s.choose_n != null) max = Math.min(max, Number(s.choose_n) * Number(s.marks_per_question));
      return { code: s.code, title: s.title, type: s.type, score, max };
    });
    res.json({
      attempt: a,
      section_scores,
      sections: sections.rows,
      questions: questions.rows.map((q) => ({
        ...q,
        marks: q.marks == null ? null : Number(q.marks),
        effective_marks: Number(q.marks ?? q.marks_per_question),
        score: q.score == null ? null : Number(q.score),
        options: byQ.get(q.id) || [],
      })),
      events: events.rows,
      rewrite: rewrite.rows[0] || null,
      review_requests: reviewRequests.rows,
    });
  }));

  router.get('/admin/attempts/:id/events', ah(async (req, res) => {
    const { rows } = await db.query(
      `select id, type, occurred_at, duration_ms, meta from proctor_events
        where attempt_id = $1 order by occurred_at asc limit 2000`, [req.params.id],
    );
    res.json({ events: rows });
  }));

  router.put('/admin/answers/:id/mark', ah(async (req, res) => {
    const body = z.object({
      score: z.coerce.number().min(0),
      comment: z.string().max(4000).optional().default(''),
    }).parse(req.body);
    const { rows } = await db.query(
      `select an.id, an.attempt_id, coalesce(q.marks, s.marks_per_question) as max_marks, s.type,
              a.results_released
         from answers an
         join questions q on q.id = an.question_id
         join sections s on s.id = q.section_id
         join attempts a on a.id = an.attempt_id
        where an.id = $1`,
      [req.params.id],
    );
    const answer = rows[0];
    if (!answer) throw new ApiError(404, 'Answer not found.');
    if (answer.type === 'mcq') throw new ApiError(422, 'Multiple-choice answers are scored automatically.');
    if (body.score > Number(answer.max_marks)) throw new ApiError(422, `Score cannot exceed ${answer.max_marks}.`);
    const totals = await withTransaction(async (client) => {
      const previous = await client.query(
        'select score, marker_comment from answers where id = $1', [req.params.id],
      );
      await client.query(
        `update answers set score = $2, marker_comment = $3, max_marks = coalesce(max_marks, $4), marked_at = now()
          where id = $1`,
        [req.params.id, body.score, body.comment, answer.max_marks],
      );
      const updated = await recomputeScores(client, answer.attempt_id);
      await audit(client, 'answer_marked', answer.attempt_id, {
        answer_id: answer.id,
        from: previous.rows[0]?.score ?? null,
        to: body.score,
        comment_changed: (previous.rows[0]?.marker_comment || '') !== body.comment,
        released: answer.results_released === true,
      });
      return updated;
    });
    res.json({ ok: true, totals });
  }));

  router.post('/admin/attempts/:id/release', ah(async (req, res) => {
    const body = z.object({
      released: z.boolean(),
      remarks: z.string().max(4000).optional().default(''),
    }).parse(req.body);
    const result = await withTransaction(async (client) => {
      const before = await client.query(
        'select status, results_released, release_remarks from attempts where id = $1 for update', [req.params.id],
      );
      if (!before.rows[0]) throw new ApiError(404, 'Attempt not found.');
      if (body.released) {
        if (!['submitted', 'expired'].includes(before.rows[0].status)) {
          throw new ApiError(409, 'Only a submitted attempt can be released.');
        }
        const pending = await client.query(
          `select count(*)::int as total from answers a
             join questions q on q.id = a.question_id
             join sections s on s.id = q.section_id
            where a.attempt_id = $1 and s.type <> 'mcq'
              and a.submitted_at is not null and a.score is null`,
          [req.params.id],
        );
        if (pending.rows[0].total > 0) {
          throw new ApiError(409, 'Mark all submitted written answers before releasing results.');
        }
        await recomputeScores(client, req.params.id);
      }
      const { rows } = await client.query(
        `update attempts
            set results_released = $2, release_remarks = $3,
                released_at = case when $2 then coalesce(released_at, now()) else null end
          where id = $1
          returning id, results_released, release_remarks, released_at`,
        [req.params.id, body.released, body.remarks],
      );
      await audit(client, body.released ? 'result_released' : 'result_withdrawn', req.params.id, {
        remarks_changed: (before.rows[0].release_remarks || '') !== body.remarks,
        released_at: rows[0].released_at,
      });
      return rows[0];
    });
    res.json({ ok: true, ...result });
  }));

  router.post('/admin/attempts/:id/cancel', ah(async (req, res) => {
    const { rows } = await db.query(
      `update attempts set status = 'cancelled', finished_at = now()
        where id = $1 and status in ('requested','approved','details_done','ready','in_progress','blocked_refresh')
        returning id, status`,
      [req.params.id],
    );
    if (!rows[0]) throw new ApiError(409, 'That attempt cannot be cancelled now.');
    await audit(db, 'attempt_cancelled', req.params.id);
    res.json({ ok: true, ...rows[0] });
  }));

  router.post('/admin/attempts/:id/allow-rewrite', ah(async (req, res) => {
    const result = await withTransaction(async (client) => {
      const old = (await client.query(`select * from attempts where id = $1 for update`, [req.params.id])).rows[0];
      if (!old) throw new ApiError(404, 'Attempt not found.');
      if (!['blocked_refresh', 'cancelled', 'expired', 'submitted'].includes(old.status)) {
        throw new ApiError(409, 'A rewrite can only be allowed after an attempt is locked, cancelled, expired or submitted.');
      }
      const active = await client.query(
        `select id from attempts where supersedes_attempt_id = $1 and status not in ('cancelled','denied','submitted')`,
        [old.id],
      );
      if (active.rows[0]) throw new ApiError(409, 'A rewrite for this attempt is already open.');
      const created = await client.query(
        `insert into attempts (test_id, token_hash, full_name, email, organisation, country, phone, job_title,
                               status, supersedes_attempt_id, approved_at, ip, user_agent)
         values ($1,$2,$3,$4,$5,$6,$7,$8,'approved', $9, now(), $10, $11)
         returning id, status, requested_at`,
        [old.test_id, old.token_hash, old.full_name, old.email, old.organisation, old.country, old.phone,
          old.job_title, old.id, old.ip, old.user_agent],
      );
      await audit(client, 'rewrite_allowed', old.id, { new_attempt_id: created.rows[0].id });
      return created.rows[0];
    });
    res.status(201).json({ ok: true, attempt: result });
  }));

  router.delete('/admin/attempts/:id', ah(async (req, res) => {
    const deleted = await withTransaction(async (client) => {
      const found = await client.query(`select id from attempts where id = $1`, [req.params.id]);
      if (!found.rows[0]) throw new ApiError(404, 'Attempt not found.');
      await client.query(`update attempts set supersedes_attempt_id = null where supersedes_attempt_id = $1`, [req.params.id]);
      await client.query(`delete from attempts where id = $1`, [req.params.id]);
      await audit(client, 'attempt_deleted', null, { attempt_id: req.params.id });
      return true;
    });
    res.json({ ok: deleted });
  }));

  // ---------------- candidate accounts and secure linking ----------------
  router.get('/admin/candidates', ah(async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 120);
    const { rows } = await db.query(
      `select c.id, c.email, c.full_name, c.organisation, c.country, c.status,
              c.created_at, c.last_login_at,
              (select count(*)::int from attempts a where a.candidate_id = c.id) as attempts,
              (select count(*)::int from candidate_tokens t
                where t.candidate_id = c.id and t.type = 'password_reset'
                  and t.used_at is null and t.expires_at > now()) as pending_recovery
         from candidates c
        where $1 = '' or c.full_name ilike '%' || $1 || '%' or c.email ilike '%' || $1 || '%'
        order by c.created_at desc limit 100`,
      [q],
    );
    res.json({ candidates: rows });
  }));

  router.post('/admin/attempts/:id/link', ah(async (req, res) => {
    const body = z.object({ candidate_id: z.string().uuid() }).parse(req.body);
    const linked = await withTransaction(async (client) => {
      const attempt = (await client.query(
        'select id, status, candidate_id from attempts where id = $1 for update', [req.params.id],
      )).rows[0];
      if (!attempt) throw new ApiError(404, 'Attempt not found.');
      if (!['submitted', 'expired'].includes(attempt.status)) {
        throw new ApiError(409, 'Only a submitted or expired attempt can be linked.');
      }
      if (attempt.candidate_id) throw new ApiError(409, 'This attempt is already linked.');
      const candidate = (await client.query('select id, email from candidates where id = $1', [body.candidate_id])).rows[0];
      if (!candidate) throw new ApiError(404, 'Candidate not found.');
      await client.query(
        `update attempts set candidate_id = $2, linked_at = now(), link_method = 'admin'
          where id = $1 and candidate_id is null`,
        [attempt.id, candidate.id],
      );
      await audit(client, 'attempt_linked', attempt.id,
        { candidate_id: candidate.id, method: 'admin', by: req.admin.sub });
      return { attempt_id: attempt.id, candidate_id: candidate.id, candidate_email: candidate.email };
    });
    res.json({ ok: true, ...linked });
  }));

  router.post('/admin/candidates/:id/recovery-code', ah(async (req, res) => {
    const candidate = (await db.query('select id, email from candidates where id = $1', [req.params.id])).rows[0];
    if (!candidate) throw new ApiError(404, 'Candidate not found.');
    const code = generateToken();
    const minutes = Number.isFinite(config.recoveryTtlMinutes) && config.recoveryTtlMinutes > 0
      ? config.recoveryTtlMinutes : 30;
    await withTransaction(async (client) => {
      const inserted = await client.query(
        `insert into candidate_tokens (candidate_id, token_hash, type, expires_at, request_ip)
         values ($1,$2,'password_reset', now() + ($3::numeric * interval '1 minute'), $4)
         returning id`,
        [candidate.id, hashToken(code), minutes, req.ip || null],
      );
      await client.query(
        `update candidate_tokens set used_at = now()
          where candidate_id = $1 and type = 'password_reset' and used_at is null and id <> $2`,
        [candidate.id, inserted.rows[0].id],
      );
      await audit(client, 'recovery_code_issued', null,
        { candidate_id: candidate.id, by: req.admin.sub, expires_in_minutes: minutes });
    });
    res.json({ ok: true, code, email: candidate.email, expires_in_minutes: minutes });
  }));

  router.post('/admin/attempt-claim-code', ah(async (req, res) => {
    const body = claimCodeSchema.parse(req.body);
    const email = body.email.trim().toLowerCase();
    const attempts = await db.query(
      `select count(*)::int as total from attempts
        where candidate_id is null and status in ('submitted','expired') and lower(email) = $1`,
      [email],
    );
    if (!Number(attempts.rows[0]?.total)) {
      throw new ApiError(404, 'No unlinked attempts were found for that email.');
    }
    const existing = await db.query('select id from candidates where lower(email) = $1', [email]);
    if (existing.rows[0]) {
      throw new ApiError(409, 'An account already uses that email. Use a recovery code or link the attempt by ID.');
    }
    const code = generateToken();
    const minutes = Number.isFinite(config.recoveryTtlMinutes) && config.recoveryTtlMinutes > 0
      ? config.recoveryTtlMinutes : 30;
    await db.query(
      `insert into account_claim_codes (email, token_hash, created_by, expires_at)
       values ($1,$2,$3, now() + ($4::numeric * interval '1 minute'))`,
      [email, hashToken(code), req.admin.sub, minutes],
    );
    await audit(db, 'attempt_claim_code_issued', null,
      { email, by: req.admin.sub, attempts: attempts.rows[0].total, expires_in_minutes: minutes });
    res.json({ ok: true, code, email, expires_in_minutes: minutes });
  }));

  router.get('/admin/review-requests', ah(async (req, res) => {
    const status = req.query.status === undefined ? 'open' : String(req.query.status);
    const { rows } = await db.query(
      `select rr.id, rr.attempt_id, rr.question_id, rr.message, rr.status, rr.response,
              rr.created_at, rr.resolved_at,
              q.number as question_number, left(q.prompt, 200) as question_prompt,
              a.full_name, a.email, a.results_released, t.name as test_name,
              c.email as candidate_email
         from grade_review_requests rr
         join attempts a on a.id = rr.attempt_id
         join tests t on t.id = a.test_id
         left join questions q on q.id = rr.question_id
         left join candidates c on c.id = rr.candidate_id
        where $1 = 'all' or rr.status = $1
        order by rr.created_at asc limit 200`,
      [status],
    );
    res.json({ requests: rows });
  }));

  router.post('/admin/review-requests/:id/resolve', ah(async (req, res) => {
    const body = resolveReviewSchema.parse(req.body);
    const updated = await withTransaction(async (client) => {
      const { rows } = await client.query(
        `update grade_review_requests
            set status = $2, response = $3, resolved_at = now(),
                resolved_by = $4, updated_at = now()
          where id = $1 and status = 'open'
          returning id, attempt_id, status, response, resolved_at`,
         [req.params.id, body.status, body.response, req.admin.sub],
       );
      if (!rows[0]) {
        const current = await client.query('select id from grade_review_requests where id = $1', [req.params.id]);
        if (!current.rows[0]) throw new ApiError(404, 'Review request not found.');
        throw new ApiError(409, 'This review request has already been resolved.');
      }

      await audit(client, 'review_request_resolved', rows[0].attempt_id,
        { request_id: rows[0].id, status: rows[0].status, by: req.admin.sub });
      return rows[0];
    });
    res.json({ ok: true, request: updated });
  }));

  return router;
}
