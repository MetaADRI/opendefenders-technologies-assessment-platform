import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const BACKEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_ROOT = path.resolve(BACKEND_ROOT, '..');

const bool = (v, d = false) => (v === undefined ? d : ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase()));

export const config = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT || 4000),
  databaseUrl: process.env.DATABASE_URL || '',
  jwtSecret: process.env.JWT_SECRET || '',
  adminEmail: (process.env.ADMIN_EMAIL || 'admin@example.com').toLowerCase(),
  adminPasswordHash: process.env.ADMIN_PASSWORD_HASH || '',
  frontendOrigin: process.env.FRONTEND_ORIGIN || '*',
  trustProxy: bool(process.env.TRUST_PROXY, true),
  migrationsDir: path.join(REPO_ROOT, 'db'),
  demoMode: bool(process.env.DEMO_MODE, false),
  gradeBands: process.env.GRADE_BANDS || '',
  candidateSessionHours: Number(process.env.CANDIDATE_SESSION_HOURS || 12),
  recoveryTtlMinutes: Number(process.env.RECOVERY_TTL_MINUTES || 30),
  adminSessionHours: Number(process.env.ADMIN_SESSION_HOURS || 8),
  adminIdleMinutes: Number(process.env.ADMIN_IDLE_MINUTES || 20),
  adminMfaChallengeMinutes: Number(process.env.ADMIN_MFA_CHALLENGE_MINUTES || 5),
};

export function assertProductionConfig() {
  const missing = [];
  if (!config.databaseUrl) missing.push('DATABASE_URL');
  if (!config.jwtSecret) missing.push('JWT_SECRET');
  if (!config.adminPasswordHash) missing.push('ADMIN_PASSWORD_HASH');
  const origins = config.frontendOrigin.split(',').map((s) => s.trim()).filter(Boolean);
  if (!origins.length || origins.includes('*')) missing.push('FRONTEND_ORIGIN');
  if (missing.length) throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
}
