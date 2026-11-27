import {
  accountApi, candidateAccountSession, clearCandidateSession, escapeHtml, formatDate,
  phaseBadge, pixelAvatarDataUrl, requireCandidateSession, saveAttempt, toast,
} from '../api.js';

requireCandidateSession();

const identity = candidateAccountSession();
const avatarSlot = document.getElementById('candidate-avatar');
if (avatarSlot && identity.token) {
  avatarSlot.title = identity.name || identity.email || 'Candidate';
  avatarSlot.innerHTML = `<img class="pixel-avatar" src="${pixelAvatarDataUrl(identity.id || identity.email || identity.token)}" alt="">`;
}

const welcomeEl = document.getElementById('welcome');
const testsEl = document.getElementById('tests');
const attemptsEl = document.getElementById('attempts');
const snapshotEl = document.getElementById('snapshot');
const leaderboardEl = document.getElementById('leaderboard');

const GRADE_COLORS = {
  'A+': '#1f9d55', A: '#3aa76d', B: '#4b8bd2', C: '#d2a23a', D: '#d97642', F: '#d94f4f',
};

function render(data) {
  welcomeEl.textContent = `${data.candidate.full_name} · ${data.candidate.email}`;
  testsEl.innerHTML = data.tests.length ? data.tests.map((t) => `
    <article class="card flat">
      <span class="badge">${t.question_count} questions</span>
      <h2 style="font-size:1.05rem;margin-top:.7rem">${escapeHtml(t.name)}</h2>
      <p class="small muted">${escapeHtml(t.description || '')}</p>
      <button class="btn sm" type="button" data-start="${t.id}">Start assessment</button>
    </article>`).join('') : '<div class="empty-sm">No assessment is published yet.</div>';

  attemptsEl.innerHTML = data.attempts.length ? `
    <div class="table-wrap">
      <table>
        <thead><tr><th>Assessment</th><th>Status</th><th>Submitted</th><th>Score</th><th>Remarks</th><th></th></tr></thead>
        <tbody>${data.attempts.map((a) => `
          <tr>
            <td><div class="row-main">${escapeHtml(a.test_name)}</div><div class="row-sub mono tiny">${escapeHtml(a.id.slice(0, 8))}…</div></td>
            <td>${phaseBadge(a.phase)}</td>
            <td class="small muted">${formatDate(a.finished_at)}</td>
            <td>${a.percentage === null ? '—' : `${Number(a.percentage).toFixed(2)}% · ${escapeHtml(a.grade || '')}`}</td>
            <td class="small muted">${a.remarks ? escapeHtml(a.remarks.slice(0, 90)) + (a.remarks.length > 90 ? '…' : '') : '—'}</td>
            <td>${a.results_released
              ? `<a class="btn sm secondary" href="result.html?attempt=${encodeURIComponent(a.id)}">View report</a>`
              : '<span class="small muted">Not released</span>'}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>` : '<div class="empty-sm">No attempts yet. Start an assessment above.</div>';
}

function renderSnapshot(attempts) {
  const released = attempts.filter((a) => a.results_released && a.percentage !== null);
  const counts = new Map();
  for (const attempt of released) {
    const grade = attempt.grade || '—';
    counts.set(grade, (counts.get(grade) || 0) + 1);
  }
  const entries = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const total = released.length;
  const average = total
    ? released.reduce((sum, attempt) => sum + Number(attempt.percentage), 0) / total
    : null;
  let cursor = 0;
  const segments = entries.map(([grade, count]) => {
    const start = (cursor / total) * 360;
    cursor += count;
    const end = (cursor / total) * 360;
    return `${GRADE_COLORS[grade] || '#8492a6'} ${start}deg ${end}deg`;
  });
  const donut = total ? `conic-gradient(${segments.join(', ')})` : 'var(--surface-2)';
  snapshotEl.innerHTML = `
    <div class="donut-wrap">
      <div class="score-donut" style="background:${donut}"><span>${average === null ? '—' : `${average.toFixed(1)}%`}</span><small>Average</small></div>
      <p class="small muted">${total ? `${total} released ${total === 1 ? 'result' : 'results'}` : 'Release a result to see the chart.'}</p>
    </div>
    <div class="grade-bars">
      ${entries.length ? entries.map(([grade, count]) => `
        <div class="grade-bar">
          <span class="badge">${escapeHtml(grade)}</span>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.round((count / total) * 100)}%;background:${GRADE_COLORS[grade] || '#8492a6'}"></div></div>
          <strong>${count}</strong>
        </div>`).join('') : '<div class="empty-sm">No grade distribution yet.</div>'}
    </div>`;
}

function renderLeaderboard(rows) {
  leaderboardEl.innerHTML = rows.length ? `
    <div class="table-wrap">
      <table>
        <thead><tr><th>#</th><th>Candidate</th><th>Assessment</th><th>Score</th><th>Grade</th></tr></thead>
        <tbody>${rows.map((row) => `
          <tr class="${row.is_you ? 'is-you' : ''}">
            <td>${row.rank}</td>
            <td><div class="row-main">${escapeHtml(row.alias)}${row.is_you ? ' <span class="badge green">You</span>' : ''}</div><div class="row-sub tiny muted">${formatDate(row.finished_at, false)}</div></td>
            <td class="small muted">${escapeHtml(row.test_name)}</td>
            <td>${Number(row.percentage).toFixed(2)}%</td>
            <td>${escapeHtml(row.grade || '—')}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>` : '<div class="empty-sm">No released scores on the scoreboard yet.</div>';
}

async function load() {
  try {
    const [data, board] = await Promise.all([
      accountApi('/overview'),
      accountApi('/leaderboard').catch(() => ({ leaderboard: [] })),
    ]);
    render(data);
    renderSnapshot(data.attempts);
    renderLeaderboard(board.leaderboard || []);
  } catch (err) {
    if (err.status === 401) {
      clearCandidateSession();
      location.replace('account/login.html');
      return;
    }
    toast(err.message, 'error');
  }
}

testsEl.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-start]');
  if (!btn) return;
  btn.disabled = true;
  try {
    const data = await accountApi('/attempts', { method: 'POST', body: { test_id: btn.dataset.start } });
    saveAttempt(data.attempt_id, data.token);
    location.href = 'details.html';
  } catch (err) { toast(err.message, 'error'); btn.disabled = false; }
});

document.getElementById('refresh').addEventListener('click', load);
document.getElementById('signout').addEventListener('click', async () => {
  try { await accountApi('/logout', { method: 'POST' }); } catch {}
  clearCandidateSession();
  location.replace('account/login.html');
});

await load();
