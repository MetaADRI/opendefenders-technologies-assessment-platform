import { API_BASE } from './config.js';

export { API_BASE };

const ATTEMPT_ID = 'assesshub_attempt_id';
const ATTEMPT_TOKEN = 'assesshub_attempt_token';
const ADMIN_TOKEN = 'assesshub_admin_token';
const ADMIN_EMAIL = 'assesshub_admin_email';
const ADMIN_LAST_ACTIVITY = 'assesshub_admin_last_activity';
const ADMIN_IDLE_SECONDS = 'assesshub_admin_idle_seconds';
const CANDIDATE_TOKEN = 'assesshub_candidate_token';

export function saveAttempt(attemptId, token) {
  localStorage.setItem(ATTEMPT_ID, attemptId);
  localStorage.setItem(ATTEMPT_TOKEN, token);
}

export function attemptSession() {
  const params = new URLSearchParams(location.search);
  if (params.get('attempt') && params.get('token')) {
    saveAttempt(params.get('attempt'), params.get('token'));
  }
  return { id: localStorage.getItem(ATTEMPT_ID), token: localStorage.getItem(ATTEMPT_TOKEN) };
}

export function clearAttempt() {
  localStorage.removeItem(ATTEMPT_ID);
  localStorage.removeItem(ATTEMPT_TOKEN);
}

export function requireAttempt() {
  const session = attemptSession();
  if (!session.id || !session.token) {
    location.replace('../tests.html');
    throw new Error('No attempt session');
  }
  return session;
}

export function adminSession() {
  return {
    token: localStorage.getItem(ADMIN_TOKEN),
    email: localStorage.getItem(ADMIN_EMAIL),
  };
}

export function saveAdminSession(token, email, idleTimeoutSeconds) {
  localStorage.setItem(ADMIN_TOKEN, token);
  localStorage.setItem(ADMIN_EMAIL, email || '');
  if (Number.isFinite(idleTimeoutSeconds) && idleTimeoutSeconds > 0) {
    localStorage.setItem(ADMIN_IDLE_SECONDS, String(Math.round(idleTimeoutSeconds)));
  }
  touchAdminActivity();
}

export function touchAdminActivity() {
  localStorage.setItem(ADMIN_LAST_ACTIVITY, String(Date.now()));
}

export function adminLastActivity() {
  const value = Number(localStorage.getItem(ADMIN_LAST_ACTIVITY));
  return Number.isFinite(value) && value > 0 ? value : Date.now();
}

export function adminIdleSeconds() {
  const value = Number(localStorage.getItem(ADMIN_IDLE_SECONDS));
  return Number.isFinite(value) && value > 0 ? value : 1200;
}

export function saveAdminIdleTimeout(seconds) {
  if (Number.isFinite(seconds) && seconds > 0) {
    localStorage.setItem(ADMIN_IDLE_SECONDS, String(Math.round(seconds)));
  }
}

export function adminTimeoutUrl() {
  const params = new URLSearchParams({ timeout: '1', idle: String(adminIdleSeconds()) });
  return `login.html?${params.toString()}`;
}

export function clearAdminSession() {
  localStorage.removeItem(ADMIN_TOKEN);
  localStorage.removeItem(ADMIN_EMAIL);
  localStorage.removeItem(ADMIN_LAST_ACTIVITY);
  localStorage.removeItem(ADMIN_IDLE_SECONDS);
}

export function requireAdmin() {
  const { token } = adminSession();
  if (!token) {
    location.replace('login.html');
    throw new Error('Not signed in');
  }
  return token;
}

export function candidateAccountSession() {
  return { token: localStorage.getItem(CANDIDATE_TOKEN) };
}

export function saveCandidateSession(token) {
  localStorage.setItem(CANDIDATE_TOKEN, token);
}

export function clearCandidateSession() {
  localStorage.removeItem(CANDIDATE_TOKEN);
}

export function requireCandidateSession() {
  const { token } = candidateAccountSession();
  if (!token) {
    location.replace('account/login.html');
    throw new Error('Not signed in');
  }
  return token;
}

export async function api(path, { method = 'GET', body, token, admin, candidate, keepalive = false } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['X-Attempt-Token'] = token;
  if (candidate) headers['X-Candidate-Token'] = candidate;
  if (admin) headers.Authorization = `Bearer ${admin}`;

  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      keepalive,
    });
  } catch {
    const err = new Error('Cannot reach the server. Check your connection and try again.');
    err.offline = true;
    throw err;
  }
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!res.ok) {
    const issues = Array.isArray(data.issues)
      ? [...new Set(data.issues.map((issue) => issue.message).filter(Boolean))]
      : [];
    const message = issues.length ? issues.join(' ') : data.error || `Request failed (${res.status})`;
    const err = new Error(message);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export function candidateApi(session, path, opts = {}) {
  return api(`/api/attempts/${session.id}${path}`, { ...opts, token: session.token });
}

export async function adminApi(path, opts = {}) {
  const token = requireAdmin();
  try {
    return await api(`/api${path}`, { ...opts, admin: token });
  } catch (err) {
    if (err.status === 401) {
      const timeoutUrl = adminTimeoutUrl();
      clearAdminSession();
      location.replace(timeoutUrl);
    }
    throw err;
  }
}

export async function adminFetch(path, opts = {}) {
  const token = requireAdmin();
  const headers = { ...(opts.headers || {}), Authorization: `Bearer ${token}` };
  let res;
  try {
    res = await fetch(`${API_BASE}/api${path}`, { ...opts, headers });
  } catch {
    const err = new Error('Cannot reach the server. Check your connection and try again.');
    err.offline = true;
    throw err;
  }
  if (res.status === 401) {
    const timeoutUrl = adminTimeoutUrl();
    clearAdminSession();
    location.replace(timeoutUrl);
    throw new Error('Session expired');
  }
  return res;
}

export function accountApi(path, opts = {}) {
  return api(`/api/accounts${path}`, { ...opts, candidate: requireCandidateSession() });
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

export function formatDate(value, withTime = true) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, withTime
    ? { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { day: '2-digit', month: 'short', year: 'numeric' });
}

export function relativeTime(value) {
  if (!value) return '—';
  const diff = Date.now() - new Date(value).getTime();
  if (diff < 10_000) return 'just now';
  if (diff < 60_000) return `${Math.round(diff / 1000)}s ago`;
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)}h ago`;
  return formatDate(value, false);
}

export function mmss(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function toast(message, kind = '') {
  let host = document.querySelector('.toast-host');
  if (!host) {
    host = document.createElement('div');
    host.className = 'toast-host';
    document.body.appendChild(host);
  }
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.setAttribute('role', 'status');
  el.textContent = message;
  host.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    el.style.transition = 'all .25s ease';
    setTimeout(() => el.remove(), 260);
  }, 4200);
}

export function phaseBadge(phase) {
  const map = {
    in_progress: ['amber', 'In progress'],
    submitted: ['grey', 'Submitted'],
    grading_pending: ['amber', 'Awaiting marking'],
    released: ['green', 'Result available'],
  };
  const [kind, label] = map[phase] || ['grey', phase || 'Unknown'];
  return `<span class="badge ${kind}"><span class="dot"></span>${escapeHtml(label)}</span>`;
}

export function statusBadge(status) {
  const map = {
    requested: ['grey', 'Awaiting approval'],
    approved: ['green', 'Approved'],
    denied: ['red', 'Denied'],
    details_done: ['green', 'Details done'],
    ready: ['green', 'Ready'],
    in_progress: ['amber', 'In progress'],
    submitted: ['green', 'Submitted'],
    blocked_refresh: ['red', 'Refreshed — locked'],
    cancelled: ['red', 'Cancelled'],
    expired: ['red', 'Expired'],
  };
  const [kind, label] = map[status] || ['grey', status || 'Unknown'];
  return `<span class="badge ${kind}"><span class="dot"></span>${escapeHtml(label)}</span>`;
}
