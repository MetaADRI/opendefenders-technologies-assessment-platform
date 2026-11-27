import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { tokensMatch } from '../lib/crypto.js';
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
