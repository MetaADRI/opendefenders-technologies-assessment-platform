import { API_BASE, adminApi, adminSession, escapeHtml, formatDate, toast } from '../api.js';
import { initAdminPage, statusBadge } from '../admin-shared.js';

await initAdminPage('attempts');

const host = document.getElementById('attempts');
const testSelect = document.getElementById('f-test');
const statusSelect = document.getElementById('f-status');
const countryInput = document.getElementById('f-country');
const searchInput = document.getElementById('f-q');

const params = new URLSearchParams(location.search);
if (params.get('test_id')) testSelect.dataset.initial = params.get('test_id');

let debounce = null;

async function loadTests() {
  try {
    const data = await adminApi('/admin/tests');
    const current = testSelect.dataset.initial || testSelect.value;
    testSelect.innerHTML = '<option value="">All tests</option>' + (data.tests || [])
      .map((t) => `<option value="${t.id}">${escapeHtml(t.name)}</option>`).join('');
    if (current) testSelect.value = current;
  } catch { /* filters still work */ }
}

async function loadAttempts() {
  const query = new URLSearchParams();
  if (testSelect.value) query.set('test_id', testSelect.value);
  if (statusSelect.value && statusSelect.value !== 'all') query.set('status', statusSelect.value);
  if (countryInput.value.trim()) query.set('country', countryInput.value.trim());
  if (searchInput.value.trim()) query.set('q', searchInput.value.trim());

  host.innerHTML = '<div class="empty-sm">Loading…</div>';
  try {
    const data = await adminApi(`/admin/attempts?${query}`);
    const rows = data.attempts || [];
    if (!rows.length) {
      host.innerHTML = '<div class="empty-sm">No attempts match these filters.</div>';
      return;
    }
    host.innerHTML = `<div class="table-wrap"><table>
      <thead><tr><th>Candidate</th><th>Test</th><th>Status</th><th>Country</th><th>Started</th><th>Score</th><th>Violations</th><th></th></tr></thead>
      <tbody>${rows.map((a) => `<tr>
        <td><div class="row-main">${escapeHtml(a.full_name)}</div><div class="row-sub">${escapeHtml(a.email || a.organisation || '—')}</div></td>
        <td class="small">${escapeHtml(a.test_name)}</td>
        <td>${statusBadge(a.status)}</td>
        <td class="small">${escapeHtml(a.country || '—')}</td>
        <td class="small muted">${a.started_at ? formatDate(a.started_at) : '—'}</td>
        <td class="small">${a.total_score == null ? '—' : `${Number(a.total_score)}${a.written_score == null && a.status === 'submitted' ? ' *' : ''}`}</td>
        <td>${Number(a.violations) ? `<span class="badge red">${Number(a.violations)}</span>` : '<span class="badge grey">0</span>'}</td>
        <td><div class="table-actions"><a class="btn sm secondary" href="attempt-detail.html?id=${a.id}">Open</a></div></td>
      </tr>`).join('')}</tbody>
    </table></div>`;
  } catch (err) {
    host.innerHTML = `<div class="empty-sm">${escapeHtml(err.message)}</div>`;
  }
}

[testSelect, statusSelect].forEach((el) => el.addEventListener('change', loadAttempts));
[countryInput, searchInput].forEach((el) => el.addEventListener('input', () => {
  clearTimeout(debounce);
  debounce = setTimeout(loadAttempts, 300);
}));

document.getElementById('export-btn').addEventListener('click', async () => {
  try {
    const token = adminSession().token;
    const res = await fetch(`${API_BASE}/api/admin/attempts/export.csv`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error('Export failed. Please sign in again.');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `assesshub-attempts-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch (err) {
    toast(err.message, 'error');
  }
});

await loadTests();
await loadAttempts();
