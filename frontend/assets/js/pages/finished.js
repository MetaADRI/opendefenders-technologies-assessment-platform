import { api, candidateApi, attemptSession, formatDate, saveCandidateSession } from '../api.js';

const session = attemptSession();
const form = document.getElementById('claim-form');
const errorEl = document.getElementById('claim-error');

document.getElementById('attempt-ref').textContent = session.id || '—';

async function load() {
  if (!session.id || !session.token) return;
  try {
    const data = await candidateApi(session, '/status');
    if (data.status === 'in_progress') return location.replace('exam.html');
    if (['requested', 'approved', 'details_done', 'ready'].includes(data.status)) return location.replace('waiting.html');
    document.getElementById('candidate-name').textContent = data.full_name || '—';
    document.getElementById('test-name').textContent = data.test_name || '—';
    document.getElementById('submitted-at').textContent = data.submitted_at ? formatDate(data.submitted_at) : 'Just now';
    document.getElementById('claim-name').value = data.full_name || '';
    document.getElementById('claim-email').value = data.email || '';
    document.getElementById('claim-org').value = data.organisation || '';
    document.getElementById('claim-country').value = data.country || '';
  } catch {
    /* confirmation stays generic */
  }
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  errorEl.classList.add('hide');
  const password = document.getElementById('claim-password').value;
  if (document.getElementById('claim-confirm').value !== password) {
    errorEl.textContent = 'The passwords did not match.';
    errorEl.classList.remove('hide');
    return;
  }
  try {
    const data = await api('/api/accounts/claim', {
      method: 'POST',
      token: session.token,
      body: {
        attempt_id: session.id,
        full_name: document.getElementById('claim-name').value.trim(),
        email: document.getElementById('claim-email').value.trim(),
        organisation: document.getElementById('claim-org').value.trim(),
        country: document.getElementById('claim-country').value.trim(),
        password,
      },
    });
    saveCandidateSession(data.token);
    location.replace('dashboard.html');
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.classList.remove('hide');
  }
});

load();
