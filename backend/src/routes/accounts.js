import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { ah, ApiError } from '../lib/http.js';
import { config } from '../config.js';
import { generateToken, hashToken, tokensMatch } from '../lib/crypto.js';
import { issueCandidateSession, requireCandidateAccount } from '../middleware/auth.js';
import { SALT_ROUNDS, hashPassword, passwordSchema, verifyPassword } from '../lib/passwords.js';
import { withTransaction } from '../db.js';
import { buildResult } from '../services/results.js';

const limiter = (limit, windowMs, message) => rateLimit({
  windowMs, limit, standardHeaders: true, legacyHeaders: false, message: { error: message },
});

const detailsSchema = z.object({
  full_name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(200),
  organisation: z.string().trim().max(160).default(''),
  country: z.string().trim().max(80).default(''),
  phone: z.string().trim().max(40).default(''),
  job_title: z.string().trim().max(120).default(''),
});
const registerSchema = detailsSchema.extend({
  password: passwordSchema,
  claim_code: z.string().min(16).max(200).optional(),
});
const claimSchema = registerSchema.extend({ attempt_id: z.string().uuid() });
const emailSchema = z.object({ email: z.string().trim().email().max(200) });
const reviewRequestSchema = z.object({
  question_id: z.string().uuid().optional(),
  message: z.string().trim().min(3).max(2000),
});

const GENERIC_RECOVERY = 'If an account exists, recovery instructions have been provided to the administrator.';
const GENERIC_RECOVERY_ERROR = 'That recovery code is invalid or has expired.';
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('not-a-real-password', SALT_ROUNDS);

const normalizeEmail = (value) => String(value).trim().toLowerCase();

async function candidateByEmail(db, email) {
  const { rows } = await db.query('select * from candidates where lower(email) = $1', [normalizeEmail(email)]);
  return rows[0] || null;
}

async function unlinkedAttemptCount(db, email) {
  const { rows } = await db.query(
    `select count(*)::int as total from attempts
      where candidate_id is null and status in ('submitted','expired') and lower(email) = $1`,
    [normalizeEmail(email)],
  );
  return Number(rows[0]?.total) || 0;
}

async function validClaimCode(db, email, code) {
  const { rows } = await db.query(
    `select id from account_claim_codes
      where lower(email) = $1 and token_hash = $2
        and used_at is null and expires_at > now()
      order by created_at desc limit 1`,
    [normalizeEmail(email), hashToken(code)],
  );
  return rows[0] || null;
}

async function ownedAttempt(db, candidateId, attemptId) {
  const { rows } = await db.query(
    `select a.id, a.status, a.test_id, a.results_released, a.candidate_id
       from attempts a
      where a.id = $1 and a.candidate_id = $2`,
    [attemptId, candidateId],
  );
  if (!rows[0]) throw new ApiError(404, 'Attempt not found.');
  return rows[0];
}

async function authenticateAttemptToken(db, attemptId, token) {
  const { rows } = await db.query(
    'select id, email, status, candidate_id, token_hash from attempts where id = $1',
    [attemptId],
  );
  const attempt = rows[0];
  if (!attempt || !tokensMatch(token, attempt.token_hash)) throw new ApiError(401, 'Invalid attempt token.');
  return attempt;
}

function assertLinkable(attempt) {
  if (!['submitted', 'expired'].includes(attempt.status)) {
    throw new ApiError(409, 'An attempt can only be linked after it has been submitted.');
  }
  if (attempt.candidate_id) throw new ApiError(409, 'This attempt is already linked to an account.');
}

export function accountsRouter(db) {
  const router = Router();

  router.post('/accounts/register', limiter(10, 10 * 60 * 1000, 'Too many registrations. Try again later.'),
    ah(async (req, res) => {
      const body = registerSchema.parse(req.body);
      const email = normalizeEmail(body.email);
      if (await candidateByEmail(db, email)) throw new ApiError(409, 'Unable to create an account with those details.');
      const claimable = await unlinkedAttemptCount(db, email);
      if (claimable > 0 && !body.claim_code) {
        throw new ApiError(403, 'This email has previous attempts. Enter the admin code to claim them.');
      }
      const claimCode = body.claim_code ? await validClaimCode(db, email, body.claim_code) : null;
      if (body.claim_code && !claimCode) throw new ApiError(401, GENERIC_RECOVERY_ERROR);
      const passwordHash = await hashPassword(body.password);
      const created = await withTransaction(async (client) => {
        const candidateRow = await client.query(
          `insert into candidates (email, password_hash, full_name, organisation, country, phone, job_title)
           values ($1,$2,$3,$4,$5,$6,$7)
           returning id, email, full_name, organisation, country, phone, job_title, created_at`,
          [email, passwordHash, body.full_name, body.organisation, body.country, body.phone, body.job_title],
        );
        if (claimCode) {
          const consumed = await client.query(
            'update account_claim_codes set used_at = now() where id = $1 and used_at is null returning id',
            [claimCode.id],
          );
          if (!consumed.rows[0]) throw new ApiError(401, GENERIC_RECOVERY_ERROR);
          const linked = await client.query(
            `update attempts
                set candidate_id = $2, linked_at = now(), link_method = 'claim_code'
              where candidate_id is null and status in ('submitted','expired') and lower(email) = $1
              returning id`,
            [email, candidateRow.rows[0].id],
          );
          if (!linked.rowCount) throw new ApiError(409, 'No claimable attempts remain for this email.');
          await client.query(`insert into admin_audit (action, attempt_id, meta) values ('attempts_claimed', null, $1)`,
            [JSON.stringify({
              candidate_id: candidateRow.rows[0].id,
              count: linked.rowCount,
              attempt_ids: linked.rows.map((row) => row.id),
              method: 'claim_code',
            })]);
        }
        await client.query(`insert into admin_audit (action, meta) values ('candidate_registered', $1)`,
          [JSON.stringify({ candidate_id: candidateRow.rows[0].id })]);
        return candidateRow.rows[0];
      });
      const token = await issueCandidateSession(db, created.id);
      res.status(201).json({ token, candidate: created });
    }));

  router.post('/accounts/attempt-lookup', limiter(10, 15 * 60 * 1000, 'Too many lookup attempts. Try again later.'),
    ah(async (req, res) => {
      const body = emailSchema.parse(req.body);
      const attempted = await unlinkedAttemptCount(db, body.email) > 0;
      res.json({
        attempted,
        message: attempted
          ? 'Previous attempts were found. Enter your admin code to claim them.'
          : 'No test attempted. Create an account.',
      });
    }));

  router.post('/accounts/login', limiter(10, 15 * 60 * 1000, 'Too many sign-in attempts. Try again later.'),
    ah(async (req, res) => {
      const body = emailSchema.extend({ password: z.string().min(1).max(200) }).parse(req.body);
      const candidate = await candidateByEmail(db, body.email);
      const ok = await verifyPassword(body.password, candidate?.password_hash || DUMMY_PASSWORD_HASH);
      if (!candidate || !ok) throw new ApiError(401, 'Incorrect email or password.');
      const token = await issueCandidateSession(db, candidate.id);
      await db.query('update candidates set last_login_at = now() where id = $1', [candidate.id]);
      res.json({
        token,
        candidate: {
          id: candidate.id, email: candidate.email, full_name: candidate.full_name,
          organisation: candidate.organisation, country: candidate.country,
        },
      });
    }));

  router.post('/accounts/recovery/request', limiter(5, 10 * 60 * 1000, 'Too many recovery requests. Try again later.'),
    ah(async (req, res) => {
      const body = emailSchema.parse(req.body);
      const candidate = await candidateByEmail(db, body.email);
      if (candidate) {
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
          await client.query(`insert into admin_audit (action, meta) values ('candidate_recovery_requested', $1)`,
            [JSON.stringify({ candidate_id: candidate.id })]);
        });
      }
      res.json({ ok: true, message: GENERIC_RECOVERY });
    }));

  router.post('/accounts/recovery/confirm', limiter(10, 15 * 60 * 1000, 'Too many recovery attempts. Try again later.'),
    ah(async (req, res) => {
      const body = emailSchema.extend({ code: z.string().min(16).max(200), password: passwordSchema }).parse(req.body);
      const candidate = await candidateByEmail(db, body.email);
      if (!candidate) throw new ApiError(401, GENERIC_RECOVERY_ERROR);
      const { rows } = await db.query(
        `select id from candidate_tokens
          where candidate_id = $1 and type = 'password_reset' and token_hash = $2
            and used_at is null and expires_at > now()`,
        [candidate.id, hashToken(body.code)],
      );
      if (!rows[0]) throw new ApiError(401, GENERIC_RECOVERY_ERROR);
      const passwordHash = await hashPassword(body.password);
      await withTransaction(async (client) => {
        const claimed = await client.query(
          `update candidate_tokens set used_at = now() where id = $1 and used_at is null returning id`,
          [rows[0].id],
        );
        if (!claimed.rows[0]) throw new ApiError(401, GENERIC_RECOVERY_ERROR);
        await client.query(
          `update candidate_tokens set used_at = now()
            where candidate_id = $1 and type = 'password_reset' and used_at is null and id <> $2`,
          [candidate.id, rows[0].id],
        );
        await client.query('update candidates set password_hash = $2, updated_at = now() where id = $1',
          [candidate.id, passwordHash]);
        await client.query('update candidate_sessions set revoked_at = now() where candidate_id = $1 and revoked_at is null',
          [candidate.id]);
        await client.query(
          `insert into admin_audit (action, meta) values ('candidate_password_reset', $1)`,
          [JSON.stringify({ candidate_id: candidate.id })],
        );
      });
      res.json({ ok: true, message: 'Password updated. Please sign in.' });
    }));

  router.post('/accounts/claim', limiter(10, 15 * 60 * 1000, 'Too many attempts. Try again later.'),
    ah(async (req, res) => {
      const body = claimSchema.parse(req.body);
      const attempt = await authenticateAttemptToken(db, body.attempt_id, req.headers['x-attempt-token']);
      assertLinkable(attempt);
      if (!attempt.email || normalizeEmail(attempt.email) !== normalizeEmail(body.email)) {
        throw new ApiError(403, 'The email must match the one used for this assessment.');
      }
      if (await candidateByEmail(db, body.email)) {
        throw new ApiError(409, 'An account already uses that email. Sign in and link the attempt instead.');
      }
      const passwordHash = await hashPassword(body.password);
      const candidateId = await withTransaction(async (client) => {
        const fresh = await client.query(
          'select id, email, candidate_id, status from attempts where id = $1 for update',
          [body.attempt_id],
        );
        const current = fresh.rows[0];
        assertLinkable(current);
        if (!current.email || normalizeEmail(current.email) !== normalizeEmail(body.email)) {
          throw new ApiError(403, 'The email must match the one used for this assessment.');
        }
        const created = await client.query(
          `insert into candidates (email, password_hash, full_name, organisation, country, phone, job_title)
           values ($1,$2,$3,$4,$5,$6,$7) returning id`,
          [normalizeEmail(body.email), passwordHash, body.full_name, body.organisation,
            body.country, body.phone, body.job_title],
        );
        await client.query(
          `update attempts set candidate_id = $2, linked_at = now(), link_method = 'claim'
            where id = $1 and candidate_id is null`,
          [current.id, created.rows[0].id],
        );
        await client.query(`insert into admin_audit (action, attempt_id, meta) values ('attempt_linked', $1, $2)`,
          [current.id, JSON.stringify({ candidate_id: created.rows[0].id, method: 'claim' })]);
        return created.rows[0].id;
      });
      const token = await issueCandidateSession(db, candidateId);
      res.status(201).json({ token, candidate_id: candidateId, attempt_id: body.attempt_id });
    }));

  router.use('/accounts', requireCandidateAccount(db));

  router.get('/accounts/me', (req, res) => res.json({ candidate: req.candidate }));

  router.post('/accounts/logout', ah(async (req, res) => {
    await db.query('update candidate_sessions set revoked_at = now() where token_hash = $1',
      [hashToken(req.candidateToken)]);
    res.json({ ok: true });
  }));

  router.get('/accounts/overview', ah(async (req, res) => {
    const tests = await db.query(
      `select t.id, t.name, t.description,
              (select count(*)::int from questions q where q.test_id = t.id) as question_count
         from tests t where t.status = 'published' order by t.created_at desc`,
    );
    const attempts = await db.query(
      `select a.id, a.test_id, t.name as test_name, a.status, a.requested_at, a.started_at, a.finished_at,
              a.total_score, a.max_marks, a.percentage, a.grade, a.results_released, a.release_remarks,
              exists (select 1 from answers an
                       join questions q on q.id = an.question_id
                       join sections s on s.id = q.section_id
                      where an.attempt_id = a.id and s.type <> 'mcq'
                        and an.submitted_at is not null and an.score is null) as pending_grading
         from attempts a join tests t on t.id = a.test_id
        where a.candidate_id = $1
        order by a.requested_at desc limit 100`,
      [req.candidate.id],
    );
    res.json({
      candidate: req.candidate,
      tests: tests.rows,
      attempts: attempts.rows.map((a) => {
        let phase = 'in_progress';
        if (['submitted', 'expired'].includes(a.status)) {
          if (a.results_released) phase = 'released';
          else if (a.pending_grading) phase = 'grading_pending';
          else phase = 'submitted';
        }
        const released = a.results_released === true;
        return {
          id: a.id, test_id: a.test_id, test_name: a.test_name, status: a.status,
          requested_at: a.requested_at, started_at: a.started_at, finished_at: a.finished_at,
          phase,
          score: released && a.total_score !== null ? Number(a.total_score) : null,
          max_marks: released && a.max_marks !== null ? Number(a.max_marks) : null,
          percentage: released && a.percentage !== null ? Number(a.percentage) : null,
          grade: released ? a.grade : null,
          remarks: released ? (a.release_remarks || '') : '',
          results_released: released,
        };
      }),
    });
  }));

  router.post('/accounts/attempts', limiter(10, 10 * 60 * 1000, 'Too many assessments started. Try again later.'),
    ah(async (req, res) => {
      const body = z.object({ test_id: z.string().uuid() }).parse(req.body);
      const { rows: tests } = await db.query(`select id from tests where id = $1 and status = 'published'`, [body.test_id]);
      if (!tests[0]) throw new ApiError(404, 'That assessment is not available.');
      const token = generateToken();
      const { rows } = await db.query(
        `insert into attempts
           (test_id, token_hash, full_name, email, organisation, country, phone, job_title,
            status, candidate_id, link_method, approved_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,'approved',$9,'account',now())
         returning id, status`,
        [body.test_id, hashToken(token), req.candidate.full_name, req.candidate.email,
          req.candidate.organisation, req.candidate.country, req.candidate.phone,
          req.candidate.job_title, req.candidate.id],
      );
      await db.query(`insert into admin_audit (action, attempt_id, meta) values ('account_attempt_created', $1, $2)`,
        [rows[0].id, JSON.stringify({ candidate_id: req.candidate.id })]);
      res.status(201).json({ attempt_id: rows[0].id, status: rows[0].status, token });
    }));

  router.post('/accounts/attempts/:id/link',
    limiter(10, 15 * 60 * 1000, 'Too many linking attempts. Try again later.'),
    ah(async (req, res) => {
      const attempt = await authenticateAttemptToken(db, req.params.id, req.headers['x-attempt-token']);
      assertLinkable(attempt);
      if (!attempt.email || normalizeEmail(attempt.email) !== normalizeEmail(req.candidate.email)) {
        throw new ApiError(403, 'This attempt belongs to a different email address. Ask the administrator to link it.');
      }
      await withTransaction(async (client) => {
        const fresh = await client.query('select candidate_id, status from attempts where id = $1 for update', [req.params.id]);
        assertLinkable(fresh.rows[0]);
        await client.query(
          `update attempts set candidate_id = $2, linked_at = now(), link_method = 'account'
            where id = $1 and candidate_id is null`,
          [req.params.id, req.candidate.id],
        );
        await client.query(`insert into admin_audit (action, attempt_id, meta) values ('attempt_linked', $1, $2)`,
          [req.params.id, JSON.stringify({ candidate_id: req.candidate.id, method: 'account' })]);
      });
      res.json({ ok: true });
    }));

  router.get('/accounts/leaderboard', ah(async (req, res) => {
    const { rows } = await db.query(
      `select a.id, a.candidate_id, t.name as test_name, a.percentage, a.grade, a.finished_at
         from attempts a join tests t on t.id = a.test_id
        where a.results_released = true and a.candidate_id is not null and a.percentage is not null
        order by a.percentage desc, a.finished_at asc nulls last`,
    );
    const bestByCandidate = new Map();
    for (const row of rows) {
      if (!bestByCandidate.has(row.candidate_id)) bestByCandidate.set(row.candidate_id, row);
    }
    const leaderboard = [...bestByCandidate.values()]
      .sort((a, b) => Number(b.percentage) - Number(a.percentage)
        || String(a.finished_at || '').localeCompare(String(b.finished_at || '')))
      .slice(0, 20)
      .map((row, index) => {
        const aliasNumber = parseInt(hashToken(String(row.candidate_id)).slice(0, 4), 16) % 1000;
        const isYou = row.candidate_id === req.candidate.id;
        return {
          rank: index + 1,
          alias: `Candidate ${String(aliasNumber).padStart(3, '0')}`,
          ...(isYou ? { attempt_id: row.id } : {}),
          test_name: row.test_name,
          percentage: Number(row.percentage),
          grade: row.grade,
          finished_at: row.finished_at,
          is_you: isYou,
        };
      });
    res.json({ leaderboard });
  }));

  router.post('/accounts/attempts/:id/review-requests',
    limiter(10, 60 * 60 * 1000, 'Too many review requests. Try again later.'),
    ah(async (req, res) => {
      const body = reviewRequestSchema.parse(req.body);
      const attempt = await ownedAttempt(db, req.candidate.id, req.params.id);
      if (!attempt.results_released) throw new ApiError(403, 'Review requests can only be made for released results.');
      if (body.question_id) {
        const served = await db.query(
          `select 1 from attempt_questions aq
            where aq.attempt_id = $1 and aq.question_id = $2`,
          [req.params.id, body.question_id],
        );
        if (!served.rows[0]) throw new ApiError(422, 'That question was not served in this attempt.');
      }
      const { rows } = await db.query(
        `insert into grade_review_requests (attempt_id, candidate_id, question_id, message)
         values ($1,$2,$3,$4)
         returning id, question_id, message, status, response, created_at,
                   (select number from questions where id = $3) as question_number`,
        [req.params.id, req.candidate.id, body.question_id || null, body.message],
      );
      await db.query(`insert into admin_audit (action, attempt_id, meta) values ('review_requested', $1, $2)`,
        [req.params.id, JSON.stringify({ request_id: rows[0].id, candidate_id: req.candidate.id })]);
      res.status(201).json({ request: rows[0] });
    }));

  router.get('/accounts/attempts/:id/review-requests', ah(async (req, res) => {
    await ownedAttempt(db, req.candidate.id, req.params.id);
    const { rows } = await db.query(
      `select rr.id, rr.question_id, q.number as question_number,
              left(q.prompt, 160) as question_prompt, rr.message, rr.status,
              rr.response, rr.created_at, rr.resolved_at
         from grade_review_requests rr
         left join questions q on q.id = rr.question_id
        where rr.attempt_id = $1 and rr.candidate_id = $2
        order by rr.created_at desc limit 100`,
      [req.params.id, req.candidate.id],
    );
    res.json({ requests: rows });
  }));

  router.get('/accounts/attempts/:id/result', ah(async (req, res) => {
    const attempt = await ownedAttempt(db, req.candidate.id, req.params.id);
    if (!attempt.results_released) throw new ApiError(403, 'Result not released yet.');
    const result = await buildResult(db, req.params.id);
    res.json(result);
  }));

  return router;
}
