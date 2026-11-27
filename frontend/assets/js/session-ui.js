import {
  accountApi,
  adminSession,
  api,
  candidateAccountSession,
  clearAdminSession,
  clearCandidateSession,
  escapeHtml,
  pixelAvatarDataUrl,
} from './api.js';

function avatarImage(seed, className = 'pixel-avatar') {
  return `<img class="${className}" src="${pixelAvatarDataUrl(seed)}" alt="">`;
}

function sessionChip(kind, seed, label) {
  return `<span class="session-chip ${kind}-chip" title="${escapeHtml(label)}">
    ${avatarImage(seed)}
    <span class="session-chip-label">${escapeHtml(label)}</span>
    <button class="session-chip-exit" type="button" data-session-exit="${kind}" aria-label="Sign out ${escapeHtml(label)}">Sign out</button>
  </span>`;
}

function activeSessions() {
  const sessions = [];
  const candidate = candidateAccountSession();
  if (candidate.token) {
    const label = candidate.name || candidate.email || 'Candidate';
    sessions.push({ kind: 'candidate', seed: candidate.id || candidate.email || candidate.token, label });
  }
  const admin = adminSession();
  if (admin.token) {
    const label = admin.email || 'Administrator';
    sessions.push({ kind: 'admin', seed: admin.email || admin.token, label });
  }
  return sessions;
}

async function signOut(kind) {
  if (kind === 'candidate') {
    try { await accountApi('/logout', { method: 'POST', keepalive: true }); } catch {}
    clearCandidateSession();
    return;
  }
  if (kind === 'admin') {
    const token = adminSession().token;
    try { await api('/api/admin/logout', { method: 'POST', admin: token }); } catch {}
    clearAdminSession();
  }
}

export function initSessionPanel(host = document.getElementById('session-panel')) {
  if (!host) return;

  const loginLink = document.getElementById('login-link');

  const render = () => {
    const sessions = activeSessions();
    host.innerHTML = sessions.map((session) => sessionChip(session.kind, session.seed, session.label)).join('');
    if (loginLink) loginLink.classList.toggle('hide', sessions.length > 0);
    for (const button of host.querySelectorAll('[data-session-exit]')) {
      button.addEventListener('click', async () => {
        button.disabled = true;
        await signOut(button.dataset.sessionExit);
        render();
      });
    }
  };

  render();
  window.addEventListener('storage', (event) => {
    if (event.key && event.key.startsWith('assesshub_')) render();
  });
}

export function showOrbitLoader(message = 'Loading…') {
  const host = document.createElement('div');
  host.className = 'orbit-loader orbit-overlay open';
  host.setAttribute('role', 'status');
  host.setAttribute('aria-live', 'polite');
  host.innerHTML = `<span class="orbit-stage" aria-hidden="true">
    <span class="orbit-circle orbit-a"></span>
    <span class="orbit-circle orbit-b"></span>
    <span class="orbit-core"></span>
  </span>
  <span class="orbit-message"></span>`;
  const label = host.querySelector('.orbit-message');
  if (label) label.textContent = message;
  document.body.appendChild(host);

  return () => {
    host.classList.remove('open');
    setTimeout(() => host.remove(), 240);
  };
}

export { avatarImage };

initSessionPanel();
