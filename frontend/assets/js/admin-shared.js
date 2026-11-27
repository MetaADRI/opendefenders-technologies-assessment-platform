import { adminApi, clearAdminSession, requireAdmin, adminSession, escapeHtml } from './api.js';
import { refreshTheme } from './theme.js';
import { refreshEffects } from './effects.js';
import { refreshAudioButtons } from './audio.js';

const NAV = [
  ['dashboard.html', 'Dashboard', 'dashboard'],
  ['tests.html', 'Tests', 'tests'],
  ['attempts.html', 'Attempts', 'attempts'],
  ['candidates.html', 'Candidates', 'candidates'],
];

export async function initAdminPage(active) {
  requireAdmin();
  const host = document.getElementById('admin-header');
  if (host) {
    const name = adminSession().email || '';
    host.outerHTML = adminHeader(active);
    const header = document.querySelector('.admin-header');
    header.querySelector('#admin-nav').innerHTML = NAV.map(([href, label, key]) =>
      `<a href="${href}" class="${key === active ? 'active' : ''}" ${key === active ? 'aria-current="page"' : ''}>${label}</a>`).join('');
    header.querySelector('#admin-email').textContent = name;
    header.querySelector('#logout').addEventListener('click', () => {
      clearAdminSession();
      location.replace('login.html');
    });
    refreshTheme();
    refreshEffects();
    refreshAudioButtons();
  }
  try {
    await adminApi('/admin/me');
  } catch (err) {
    if (err.status === 401) {
      clearAdminSession();
      location.replace('login.html');
      throw err;
    }
  }
}

export function adminHeader() {
  return `
  <header class="site-header admin-header">
    <div class="container header-inner">
      <a class="brand" href="dashboard.html"><img class="brand-mark" src="../assets/img/brand-mark.png" alt=""><span class="brand-copy"><strong>OpenDefenders</strong><span>Assessment platform</span></span></a>
      <nav class="admin-nav" id="admin-nav" aria-label="Admin sections"></nav>
      <div class="header-actions">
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
