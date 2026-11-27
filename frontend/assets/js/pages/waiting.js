import { candidateApi, requireAttempt, saveAttempt, escapeHtml } from '../api.js';

const session = requireAttempt();
const panel = document.getElementById('panel');
const pulse = document.getElementById('pulse');
const spinner = document.getElementById('spinner');
const pollNote = document.getElementById('poll-note');
const badge = document.getElementById('state-badge');
const headline = document.getElementById('headline');
const message = document.getElementById('message');
const nameEl = document.getElementById('candidate-name');
const testEl = document.getElementById('test-name');
const refEl = document.getElementById('attempt-ref');

refEl.textContent = session.id;
let timer = null;
let finished = false;

const ROUTES = {
  approved: 'details.html',
  details_done: 'details.html',
  ready: 'instructions.html',
  in_progress: 'exam.html',
  submitted: 'finished.html',
};

function stop() {
  finished = true;
  clearInterval(timer);
  spinner.classList.add('hide');
  pollNote.textContent = 'Stopped';
}

function setBadge(kind, label) {
  badge.className = `badge ${kind}`;
  badge.innerHTML = `<span class="dot"></span>${escapeHtml(label)}`;
}

function showTerminal({ kind, label, title, body, action }) {
  stop();
  pulse.classList.add('hide');
  setBadge(kind, label);
  headline.textContent = title;
  message.innerHTML = body;
  if (action) {
    const row = document.createElement('div');
    row.className = 'btn-row';
    row.style.justifyContent = 'center';
    row.style.marginTop = '1rem';
    row.appendChild(action);
    panel.insertBefore(row, panel.querySelector('.divider'));
  }
}

function makeButton(text, href) {
  const a = document.createElement('a');
  a.className = 'btn';
  a.href = href;
  a.textContent = text;
  return a;
}

function handle(data) {
  nameEl.textContent = data.full_name || '—';
  testEl.textContent = data.test_name || '—';

  const status = data.status;
  if (status === 'requested') return;

  if (ROUTES[status] && status !== 'approved') {
    stop();
    location.replace(ROUTES[status]);
    return;
  }

  if (status === 'approved') {
    if (!finished) {
      stop();
      setBadge('green', 'Approved');
      headline.textContent = 'You have been approved';
      message.textContent = 'Taking you to your details…';
      setTimeout(() => location.replace('details.html'), 700);
    }
    return;
  }

  if (status === 'denied') {
    showTerminal({
      kind: 'red', label: 'Access denied', title: 'Your request was not approved',
      body: 'The administrator declined this request. If you believe this is a mistake, contact the course organiser.',
    });
    return;
  }

  if (status === 'blocked_refresh') {
    showTerminal({
      kind: 'red', label: 'Exam locked', title: 'Your exam was stopped',
      body: 'Your exam was stopped because the page was refreshed. Please contact the administrator and ask them to allow a rewrite.',
    });
    return;
  }

  if (status === 'cancelled' || status === 'expired') {
    showTerminal({
      kind: 'red', label: status === 'cancelled' ? 'Cancelled' : 'Expired',
      title: 'This attempt is closed',
      body: 'Your attempt was closed by the administrator. If you have been told to rewrite, you will be moved on automatically once a new attempt is opened.',
    });
    return;
  }
}

async function poll() {
  if (finished) return;
  try {
    const data = await candidateApi(session, '/status');
    if (data.rewrite) {
      // The admin opened a rewrite that reuses this candidate's token.
      saveAttempt(data.rewrite.attempt_id, session.token);
      stop();
      setBadge('green', 'Rewrite allowed');
      headline.textContent = 'A rewrite has been allowed';
      message.textContent = 'Taking you back to your details so you can start again…';
      setTimeout(() => location.replace('details.html'), 900);
      return;
    }
    handle(data);
  } catch (err) {
    if (err.status === 401) {
      stop();
      setBadge('red', 'Session lost');
      headline.textContent = 'We cannot verify this request';
      message.textContent = 'This browser no longer holds a valid attempt token. Please return to the start and request access again.';
      return;
    }
    pollNote.textContent = 'Connection issue — retrying…';
    if (err.status === 404) pollNote.textContent = 'Attempt not found — retrying…';
  }
}

poll();
timer = setInterval(poll, 3000);
