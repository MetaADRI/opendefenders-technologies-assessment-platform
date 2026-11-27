import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export function generateToken() {
  return randomBytes(32).toString('hex');
}

export function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

export function tokensMatch(token, storedHash) {
  if (!token || !storedHash) return false;
  const candidate = Buffer.from(hashToken(token), 'hex');
  const expected = Buffer.from(String(storedHash), 'hex');
  if (candidate.length !== expected.length) return false;
  return timingSafeEqual(candidate, expected);
}
