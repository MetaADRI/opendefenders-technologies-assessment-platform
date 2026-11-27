import { candidateApi, attemptSession, formatDate } from '../api.js';

const session = attemptSession();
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
  } catch {
    /* confirmation stays generic */
  }
}

load();
