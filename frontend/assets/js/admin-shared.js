import {
  adminApi,
  api,
  clearAdminSession,
  requireAdmin,
  adminSession,
  adminLastActivity,
  adminIdleSeconds,
  saveAdminIdleTimeout,
  adminTimeoutUrl,
  touchAdminActivity,
  escapeHtml,
  pixelAvatarDataUrl,
} from './api.js';
import { refreshTheme } from './theme.js';
import { refreshEffects } from './effects.js';
import { refreshAudioButtons } from './audio.js';

const NAV = [
  ['dashboard.html', 'Dashboard', 'dashboard'],
  ['tests.html', 'Tests', 'tests'],
  ['attempts.html', 'Attempts', 'attempts'],
  ['candidates.html', 'Candidates', 'candidates'],
];

let idleMs = adminIdleSeconds() * 1000;
let idleTimer = null;
let watchersInstalled = false;
let lastActivityPingAt = 0;

function stopIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
}

async function performLogout(timedOut = false) {
  stopIdleTimer();
  const token = adminSession().token;
  if (token) {
    try {
      await api('/api/admin/logout', { method: 'POST', admin: token });
    } catch {}
  }
  const timeoutUrl = timedOut ? adminTimeoutUrl() : 'login.html';
  clearAdminSession();
  location.replace(timeoutUrl);
}

function resetIdleTimer() {
  stopIdleTimer();
  idleTimer = setTimeout(() => performLogout(true), idleMs);
}

async function pingServerActivity(force = false) {
  if (!force && Date.now() - lastActivityPingAt < 30_000) return;
  lastActivityPingAt = Date.now();
  try {
    await adminApi('/admin/activity', { method: 'POST' });
  } catch {}
}

function markActivity(force = false) {
  touchAdminActivity();
  resetIdleTimer();
  void pingServerActivity(force);
}

function installIdleWatcher() {
  if (watchersInstalled) return;
  watchersInstalled = true;
  const events = ['pointerdown', 'keydown', 'scroll', 'wheel', 'touchstart', 'focusin'];
  for (const event of events) document.addEventListener(event, () => markActivity(), { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) markActivity();
  });
  window.addEventListener('storage', (event) => {
    if (event.key === 'assesshub_admin_idle_seconds' && event.newValue) {
      const seconds = Number(event.newValue);
      if (Number.isFinite(seconds) && seconds > 0) idleMs = seconds * 1000;
      resetIdleTimer();
      return;
    }
    if (event.key !== 'assesshub_admin_last_activity' || !event.newValue) return;
    const elapsed = Date.now() - Number(event.newValue);
    if (elapsed >= idleMs) performLogout(true);
    else resetIdleTimer();
  });
}

export async function initAdminPage(active) {
  requireAdmin();
  if (Date.now() - adminLastActivity() >= idleMs) {
    await performLogout(true);
    throw new Error('Session expired');
  }
  installIdleWatcher();
  resetIdleTimer();

  const host = document.getElementById('admin-header');
  if (host) {
    const name = adminSession().email || '';
    host.outerHTML = adminHeader(active);
    const header = document.querySelector('.admin-header');
    header.querySelector('#admin-nav').innerHTML = NAV.map(([href, label, key]) =>
      `<a href="${href}" class="${key === active ? 'active' : ''}" ${key === active ? 'aria-current="page"' : ''}>${label}</a>`).join('');
    header.querySelector('#admin-email').textContent = name;
    const avatarSlot = header.querySelector('#admin-avatar-slot');
    if (avatarSlot) {
      avatarSlot.title = name || 'Administrator';
      avatarSlot.innerHTML = `<img class="pixel-avatar" src="${pixelAvatarDataUrl(adminSession().email || adminSession().token || 'administrator')}" alt="">`;
    }
    header.querySelector('#logout').addEventListener('click', () => performLogout(false));
    refreshTheme();
    refreshEffects();
    refreshAudioButtons();
  }

  try {
    const me = await adminApi('/admin/me');
    if (me.idle_timeout_seconds > 0) {
      idleMs = me.idle_timeout_seconds * 1000;
      saveAdminIdleTimeout(me.idle_timeout_seconds);
    }
  } catch (err) {
    if (err.status === 401) throw err;
  }
  markActivity(true);
}

export function adminHeader() {
  return `
  <header class="site-header admin-header">
    <div class="container header-inner">
      <a class="brand" href="dashboard.html"><img class="brand-mark" src="../assets/img/brand-mark.png" alt=""><span class="brand-copy"><strong>OpenDefenders</strong><span>Assessment platform</span></span></a>
      <nav class="admin-nav" id="admin-nav" aria-label="Admin sections"></nav>
      <div class="header-actions">
        <span class="session-avatar-slot" id="admin-avatar-slot"></span>
        <span class="small muted label-md" id="admin-email"></span>
        <button class="icon-btn" type="button" data-theme-toggle aria-label="Toggle theme"></button>
        <button class="icon-btn" type="button" data-sound-toggle aria-pressed="true"></button>
        <button class="icon-btn" type="button" data-effects-toggle aria-pressed="true"></button>
        <button class="icon-btn" type="button" id="logout" title="Sign out">Sign out</button>
      </div>
    </div>
  </header>`;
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

export { escapeHtml };
