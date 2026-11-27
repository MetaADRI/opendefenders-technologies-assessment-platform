import { adminApi, escapeHtml, formatDate, relativeTime, toast } from '../api.js';
import { initAdminPage, statusBadge } from '../admin-shared.js';
import { chime } from '../audio.js';

await initAdminPage('dashboard');

const statsEl = document.getElementById('stats');
const pendingEl = document.getElementById('pending');
const liveEl = document.getElementById('live');
const connEl = document.getElementById('conn');
const pendingCountEl = document.getElementById('pending-count');
const liveCountEl = document.getElementById('live-count');
const banner = document.getElementById('new-banner');
const bannerText = document.getElementById('banner-text');

let lastPendingIds = null;
let lastPendingSignature = '';
let lastLiveSignature = '';
let busy = false;

function renderStats(counts) {
  statsEl.innerHTML = [
    ['Awaiting approval', counts.pending, counts.pending ? 'amber' : 'grey'],
    ['In progress', counts.active, counts.active ? 'green' : 'grey'],
    ['Submitted', counts.submitted, 'grey'],
    ['Submitted today', counts.submitted_today, 'grey'],
    ['Awaiting marking', counts.pending_grading, counts.pending_grading ? 'amber' : 'grey'],
    ['Results released', counts.released, 'grey'],
    ['Candidate accounts', counts.candidates, 'grey'],
    ['Published tests', counts.published, 'grey'],
  ].map(([label, value, kind]) => `
    <div class="stat">
      <div class="stat-value">${Number(value) || 0}</div>
      <div class="stat-label">${escapeHtml(label)}</div>
      <span class="badge ${kind}" style="margin-top:.5rem">${Number(value) || 0} now</span>
    </div>`).join('');
}

function renderPending(rows) {
  pendingCountEl.textContent = String(rows.length);
  if (!rows.length) {
    pendingEl.innerHTML = '<div class="empty-sm">No one is waiting. New requests appear here automatically.</div>';
    return;
  }
  pendingEl.innerHTML = `
    <div class="table-wrap">
      <table>
        <thead><tr><th>Candidate</th><th>Assessment</th><th>Requested</th><th style="text-align:right">Decision</th></tr></thead>
        <tbody>${rows.map((r) => `
          <tr data-id="${r.id}">
            <td><div class="row-main">${escapeHtml(r.full_name)}</div><div class="row-sub">${escapeHtml(r.id.slice(0, 8))}…</div></td>
            <td>${escapeHtml(r.test_name)}</td>
            <td class="small muted">${relativeTime(r.requested_at)}</td>
            <td>
              <div class="table-actions">
                <button class="btn sm success" type="button" data-action="approve" data-id="${r.id}">Approve</button>
                <button class="btn sm ghost" type="button" data-action="deny" data-id="${r.id}">Deny</button>
              </div>
            </td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

function renderLive(rows) {
  liveCountEl.textContent = String(rows.length);
  if (!rows.length) {
    liveEl.innerHTML = '<div class="empty-sm">No live attempts right now.</div>';
    return;
  }
  liveEl.innerHTML = `
    <div class="table-wrap">
      <table>
        <thead><tr><th>Candidate</th><th>Assessment</th><th>Status</th><th>Current Q</th><th>Violations</th><th>Last heartbeat</th><th></th></tr></thead>
        <tbody>${rows.map((r) => {
          const stale = r.last_heartbeat_at && Date.now() - new Date(r.last_heartbeat_at).getTime() > 45_000;
          const flagged = r.status === 'blocked_refresh' || Number(r.violations) > 0;
          return `<tr class="${flagged ? 'flagged' : ''}">
            <td><div class="row-main">${escapeHtml(r.full_name)}</div><div class="row-sub">${escapeHtml(r.id.slice(0, 8))}…</div></td>
            <td class="small">${escapeHtml(r.test_name)}</td>
            <td>${statusBadge(r.status)}</td>
            <td>${r.current_question ? `Q${r.current_question}` : '—'}</td>
            <td>${Number(r.violations) ? `<span class="badge red">${Number(r.violations)}</span>` : '<span class="badge grey">0</span>'}</td>
            <td class="small ${stale ? 'field-error' : 'muted'}">${relativeTime(r.last_heartbeat_at) || '—'}</td>
            <td><a class="btn sm secondary" href="attempt-detail.html?id=${r.id}">Open</a></td>
          </tr>`;
        }).join('')}
        </tbody>
      </table>
    </div>`;
}

async function decide(id, action) {
  try {
    await adminApi(`/admin/attempts/${id}/${action}`, { method: 'POST' });
    toast(action === 'approve' ? 'Candidate approved.' : 'Request denied.', 'success');
    await poll();
  } catch (err) {
    toast(err.message, 'error');
  }
}

pendingEl.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const action = btn.dataset.action === 'approve' ? 'approve' : 'deny';
  btn.disabled = true;
  decide(btn.dataset.id, action);
});

async function poll() {
  if (busy) return;
  busy = true;
  try {
    const data = await adminApi('/admin/overview');
    connEl.className = 'badge green';
    connEl.innerHTML = '<span class="dot"></span>Live';
    renderStats(data.counts);

    const pendingSignature = JSON.stringify(data.pending);
    if (pendingSignature !== lastPendingSignature) {
      renderPending(data.pending);
      lastPendingSignature = pendingSignature;
    } else {
      pendingCountEl.textContent = String(data.pending.length);
    }

    if (lastPendingIds) {
      const newOnes = data.pending.filter((r) => !lastPendingIds.has(r.id));
      if (newOnes.length) {
        banner.classList.remove('hide');
        bannerText.textContent = `${newOnes.map((r) => r.full_name).join(', ')} requested access.`;
        banner.classList.remove('pulse');
        void banner.offsetWidth;
        banner.classList.add('pulse');
        chime();
      }
    }
    lastPendingIds = new Set(data.pending.map((r) => r.id));
    if (!data.pending.length) banner.classList.add('hide');

    const liveSignature = JSON.stringify(data.live);
    if (liveSignature !== lastLiveSignature) {
      renderLive(data.live);
      lastLiveSignature = liveSignature;
    } else {
      liveCountEl.textContent = String(data.live.length);
    }
  } catch (err) {
    connEl.className = 'badge red';
    connEl.innerHTML = '<span class="dot"></span>Offline';
    if (err.status === 401) return;
  } finally {
    busy = false;
  }
}

poll();
setInterval(poll, 3000);
