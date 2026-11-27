import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { generateToken, hashToken, tokensMatch } from '../lib/crypto.js';
import { expireAttempt } from '../services/exam.js';

export function signAdminToken(email) {
  return jwt.sign({ sub: email, role: 'admin' }, config.jwtSecret, { expiresIn: '8h', algorithm: 'HS256' });
}

export function requireAdmin(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return res.status(401).json({ error: 'Missing admin token' });
  try {
    const payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    if (payload.role !== 'admin') throw new Error('wrong role');
    req.admin = payload;
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }
}

export async function issueCandidateSession(db, candidateId) {
  const token = generateToken();
  const hours = Number.isFinite(config.candidateSessionHours) && config.candidateSessionHours > 0
    ? config.candidateSessionHours : 12;
  await db.query(
    `insert into candidate_sessions (candidate_id, token_hash, expires_at)
     values ($1, $2, now() + ($3::numeric * interval '1 hour'))`,
    [candidateId, hashToken(token), hours],
  );
  return token;
}

export function requireCandidateAccount(pool) {
  return async (req, res, next) => {
    const token = req.headers['x-candidate-token'];
    if (!token) return res.status(401).json({ error: 'Sign in to continue.' });
    try {
      const { rows } = await pool.query(
        `select c.id, c.email, c.full_name, c.status, s.id as session_id
           from candidate_sessions s
           join candidates c on c.id = s.candidate_id
          where s.token_hash = $1 and s.revoked_at is null and s.expires_at > now()
            and c.status = 'active'`,
        [hashToken(token)],
      );
      if (!rows[0]) return res.status(401).json({ error: 'Sign in to continue.' });
      req.candidate = rows[0];
      req.candidateToken = token;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

export function requireCandidate(pool) {
  return async (req, res, next) => {
    try {
      const token = req.headers['x-attempt-token'];
      const { rows } = await pool.query(
        `select a.*, t.name as test_name, t.status as test_status, t.instructions_md, t.settings
           from attempts a join tests t on t.id = a.test_id
          where a.id = $1`,
        [req.params.id],
      );
      const attempt = rows[0];
      if (!attempt || !tokensMatch(token, attempt.token_hash)) {
        return res.status(401).json({ error: 'Invalid attempt token' });
      }
      const deadlinePassed = attempt.status === 'in_progress' && attempt.overall_deadline_at
        ? (await pool.query('select $1::timestamptz <= now() as passed', [attempt.overall_deadline_at])).rows[0].passed
        : false;
      if (deadlinePassed) {
        await expireAttempt(pool, attempt.id);
        attempt.status = 'expired';
      }
      req.attempt = attempt;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}
