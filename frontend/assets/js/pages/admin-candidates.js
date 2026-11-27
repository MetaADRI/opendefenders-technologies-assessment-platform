import { adminApi, escapeHtml, formatDate, toast } from '../api.js';
import { initAdminPage } from '../admin-shared.js';

await initAdminPage('candidates');

const host = document.getElementById('candidates');
const countEl = document.getElementById('candidate-count');
const searchEl = document.getElementById('f-q');

function render(rows) {
  countEl.textContent = String(rows.length);
  host.innerHTML = rows.length ? `
    <div class="table-wrap">
      <table>
        <thead><tr><th>Candidate</th><th>Account</th><th>Attempts</th><th>Recovery</th><th>Joined</th><th></th></tr></thead>
        <tbody>${rows.map((c) => `
          <tr>
            <td><div class="row-main">${escapeHtml(c.full_name)}</div><div class="row-sub">${escapeHtml(c.organisation || '')}</div></td>
            <td class="small">${escapeHtml(c.email)}<div class="row-sub mono tiny">${escapeHtml(c.id.slice(0, 8))}…</div></td>
            <td>${Number(c.attempts) || 0}</td>
            <td>${Number(c.pending_recovery) ? `<span class="badge amber">${c.pending_recovery} pending</span>` : '<span class="badge grey">None</span>'}</td>
            <td class="small muted">${formatDate(c.created_at, false)}</td>
            <td><button class="btn sm secondary" type="button" data-recover="${c.id}">Issue code</button></td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>` : '<div class="empty-sm">No candidate accounts yet.</div>';
}

async function load() {
  try {
    const data = await adminApi(`/admin/candidates?q=${encodeURIComponent(searchEl.value.trim())}`);
    render(data.candidates);
  } catch (err) { toast(err.message, 'error'); }
}

host.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-recover]');
  if (!btn) return;
  if (!confirm('Issue a one-time recovery code for this account?')) return;
  try {
    const data = await adminApi(`/admin/candidates/${btn.dataset.recover}/recovery-code`, { method: 'POST' });
    window.prompt(`Give this code to ${data.email}. It expires in ${data.expires_in_minutes} minutes and is shown only once:`, data.code);
  } catch (err) { toast(err.message, 'error'); }
});

let timer;
searchEl.addEventListener('input', () => {
  clearTimeout(timer);
  timer = setTimeout(load, 250);
});
document.getElementById('refresh').addEventListener('click', load);

document.getElementById('claim-code-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const message = document.getElementById('claim-code-message');
  message.textContent = 'Checking attempts…';
  try {
    const email = document.getElementById('claim-email').value;
    const data = await adminApi('/admin/attempt-claim-code', { method: 'POST', body: { email } });
    window.prompt(`Give this code to ${data.email}. It expires in ${data.expires_in_minutes} minutes and is shown only once:`, data.code);
    message.textContent = `Claim code issued for ${data.email}.`;
    e.target.reset();
  } catch (err) {
    message.textContent = err.message;
  }
});

await load();
