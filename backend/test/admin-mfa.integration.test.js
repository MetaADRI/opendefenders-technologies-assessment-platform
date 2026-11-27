import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import bcrypt from 'bcryptjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ADMIN_EMAIL = 'admin@mfa.test';
const PASSWORD = 'secret123';
let db;
let server;
let base;
let secret;
let usedCounter;

async function api(pathname, { method = 'GET', body, admin } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (admin) headers.Authorization = `Bearer ${admin}`;
  const res = await fetch(base + pathname, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  return { status: res.status, data };
}

function counterCode(totpCode, counter) {
  return totpCode(secret, counter);
}

before(async () => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'admin-mfa-integration-secret';
  process.env.ADMIN_EMAIL = ADMIN_EMAIL;
  process.env.ADMIN_PASSWORD_HASH = await bcrypt.hash(PASSWORD, 8);
  process.env.FRONTEND_ORIGIN = '*';

  db = new PGlite();
  const init = (await readFile(path.join(REPO, 'db/001_init.sql'), 'utf8'))
    .replace(/create extension[^;]+;/i, '');
  const mfa = await readFile(path.join(REPO, 'db/005_admin_mfa.sql'), 'utf8');
  const dir = await mkdtemp(path.join(tmpdir(), 'assesshub-mfa-'));
  await writeFile(path.join(dir, '001_init.sql'), init);
  await writeFile(path.join(dir, '005_admin_mfa.sql'), mfa);

  const { config } = await import('../src/config.js');
  config.migrationsDir = dir;
  const { setPool } = await import('../src/db.js');
  const { runMigrations } = await import('../src/migrate.js');
  const { createApp } = await import('../src/app.js');
  const run = async (text, params) => {
    if (!params && text.split(';').filter((s) => s.trim()).length > 1) {
      await db.exec(text);
      return { rows: [] };
    }
    return db.query(text, params);
  };
  const adapter = {
    query: run,
    connect: async () => ({ query: run, release() {} }),
    end: async () => db.close(),
  };
  setPool(adapter);
  await runMigrations(adapter);
  globalThis.__adminMfaMigrationDir = dir;

  server = createApp(adapter).listen(0);
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await db?.close();
  if (globalThis.__adminMfaMigrationDir) {
    await rm(globalThis.__adminMfaMigrationDir, { recursive: true, force: true });
  }
});

test('password login requires TOTP enrollment before issuing an admin session', async () => {
  const { totpCode } = await import('../src/lib/totp.js');
  const firstLogin = await api('/api/admin/login', {
    method: 'POST', body: { email: ADMIN_EMAIL, password: PASSWORD },
  });
  assert.equal(firstLogin.status, 200, JSON.stringify(firstLogin.data));
  assert.equal(firstLogin.data.enrollment_required, true);
  assert.ok(firstLogin.data.mfa_token);
  assert.equal(firstLogin.data.token, undefined);

  const login = await api('/api/admin/login', {
    method: 'POST', body: { email: ADMIN_EMAIL, password: PASSWORD },
  });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  assert.equal(login.data.enrollment_required, true);
  const stale = await api('/api/admin/totp/enroll/start', {
    method: 'POST', body: { challenge: firstLogin.data.mfa_token },
  });
  assert.equal(stale.status, 401, JSON.stringify(stale.data));

  const start = await api('/api/admin/totp/enroll/start', {
    method: 'POST', body: { challenge: login.data.mfa_token },
  });
  assert.equal(start.status, 200, JSON.stringify(start.data));
  assert.match(start.data.qr_data_url, /^data:image\/svg\+xml;base64,/);
  assert.equal(start.data.period_seconds, 30);
  secret = start.data.secret;
  assert.match(secret, /^[A-Z2-7]{32}$/);

  usedCounter = Math.floor(Date.now() / 30_000);
  const wrong = await api('/api/admin/totp/enroll/confirm', {
    method: 'POST',
    body: { challenge: login.data.mfa_token, code: counterCode(totpCode, usedCounter - 10) },
  });
  assert.equal(wrong.status, 401, JSON.stringify(wrong.data));

  const confirm = await api('/api/admin/totp/enroll/confirm', {
    method: 'POST',
    body: { challenge: login.data.mfa_token, code: counterCode(totpCode, usedCounter) },
  });
  assert.equal(confirm.status, 200, JSON.stringify(confirm.data));
  assert.ok(confirm.data.token);
  assert.equal(confirm.data.idle_timeout_seconds, 1200);

  const me = await api('/api/admin/me', { admin: confirm.data.token });
  assert.equal(me.status, 200, JSON.stringify(me.data));
  const activity = await api('/api/admin/activity', { method: 'POST', admin: confirm.data.token });
  assert.equal(activity.status, 200, JSON.stringify(activity.data));
  assert.equal(activity.data.idle_timeout_seconds, 1200);
  const fresh = await db.query(
    `select extract(epoch from now() - last_activity_at)::int as seconds
       from admin_sessions where token_hash = $1`,
    [(await import('../src/lib/crypto.js')).hashToken(confirm.data.token)],
  );
  assert.ok(fresh.rows[0].seconds < 60);

  const stored = await db.query('select secret_ciphertext from admin_mfa where email = $1', [ADMIN_EMAIL]);
  assert.equal(stored.rows.length, 1);
  assert.ok(!stored.rows[0].secret_ciphertext.includes(secret));
});

test('TOTP verification is single-use and logout revokes the admin session', async () => {
  const { totpCode } = await import('../src/lib/totp.js');
  const login = await api('/api/admin/login', {
    method: 'POST', body: { email: ADMIN_EMAIL, password: PASSWORD },
  });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  assert.equal(login.data.mfa_required, true);
  assert.ok(login.data.mfa_token);

  const wrong = await api('/api/admin/totp/verify', {
    method: 'POST',
    body: { challenge: login.data.mfa_token, code: counterCode(totpCode, usedCounter - 10) },
  });
  assert.equal(wrong.status, 401, JSON.stringify(wrong.data));

  let verifyCounter = Math.floor(Date.now() / 30_000);
  if (verifyCounter <= usedCounter) verifyCounter = usedCounter + 1;
  const code = counterCode(totpCode, verifyCounter);
  const verify = await api('/api/admin/totp/verify', {
    method: 'POST', body: { challenge: login.data.mfa_token, code },
  });
  assert.equal(verify.status, 200, JSON.stringify(verify.data));
  assert.ok(verify.data.token);

  const replayLogin = await api('/api/admin/login', {
    method: 'POST', body: { email: ADMIN_EMAIL, password: PASSWORD },
  });
  const replay = await api('/api/admin/totp/verify', {
    method: 'POST', body: { challenge: replayLogin.data.mfa_token, code },
  });
  assert.equal(replay.status, 401, JSON.stringify(replay.data));

  const logout = await api('/api/admin/logout', { method: 'POST', admin: verify.data.token });
  assert.equal(logout.status, 200, JSON.stringify(logout.data));
  const me = await api('/api/admin/me', { admin: verify.data.token });
  assert.equal(me.status, 401);
});

test('admin sessions expire after 20 minutes of inactivity', async () => {
  const { totpCode } = await import('../src/lib/totp.js');
  const { hashToken } = await import('../src/lib/crypto.js');
  await db.query('update admin_mfa set last_counter = 0 where email = $1', [ADMIN_EMAIL]);
  const login = await api('/api/admin/login', {
    method: 'POST', body: { email: ADMIN_EMAIL, password: PASSWORD },
  });
  const counter = Math.floor(Date.now() / 30_000);
  const verify = await api('/api/admin/totp/verify', {
    method: 'POST', body: { challenge: login.data.mfa_token, code: counterCode(totpCode, counter) },
  });
  assert.equal(verify.status, 200, JSON.stringify(verify.data));

  await db.query(
    `update admin_sessions
        set last_activity_at = now() - ($2::numeric * interval '1 minute')
      where token_hash = $1`,
    [hashToken(verify.data.token), 19],
  );
  const polling = await api('/api/admin/me', { admin: verify.data.token });
  assert.equal(polling.status, 200, JSON.stringify(polling.data));
  const refreshed = await api('/api/admin/activity', { method: 'POST', admin: verify.data.token });
  assert.equal(refreshed.status, 200, JSON.stringify(refreshed.data));
  const fresh = await db.query(
    `select extract(epoch from now() - last_activity_at)::int as seconds
       from admin_sessions where token_hash = $1`,
    [hashToken(verify.data.token)],
  );
  assert.ok(fresh.rows[0].seconds < 60);

  await db.query(
    `update admin_sessions
        set last_activity_at = now() - ($2::numeric * interval '1 minute')
      where token_hash = $1`,
    [hashToken(verify.data.token), 21],
  );
  const me = await api('/api/admin/me', { admin: verify.data.token });
  assert.equal(me.status, 401);
});
