import { api, escapeHtml, saveAttempt, toast } from '../api.js';
import { registerReveal } from '../ui.js';

const testsEl = document.getElementById('tests');
const emptyEl = document.getElementById('empty');
const countEl = document.getElementById('test-count');
const modal = document.getElementById('request-modal');
const form = document.getElementById('request-form');
const nameInput = document.getElementById('full-name');
const errorEl = document.getElementById('request-error');
const submitBtn = document.getElementById('request-submit');
const testNameEl = document.getElementById('modal-test-name');

let tests = [];
let selected = null;
let lastFocus = null;

const typeLabel = { mcq: 'multiple choice', short: 'short answer', essay: 'essay' };

function sectionLine(s) {
  const seconds = Number(s.time_per_question_sec);
  const per = seconds === 0 ? 'untimed' : seconds % 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60} sec each` : `${seconds / 60} min each`;
  const choose = s.choose_n ? `choose ${s.choose_n}` : s.mandatory ? 'all required' : 'optional';
  return `${escapeHtml(s.code)} · ${s.questions} ${typeLabel[s.type] || s.type} · ${per} · ${choose}`;
}

function render() {
  countEl.textContent = tests.length ? `${tests.length} published` : 'None yet';
  if (!tests.length) {
    testsEl.classList.add('hide');
    emptyEl.classList.remove('hide');
    return;
  }
  emptyEl.classList.add('hide');
  testsEl.classList.remove('hide');
  testsEl.innerHTML = tests.map((t) => {
    const sections = (t.sections || []).map((s) => `<span class="badge grey section-badge">${sectionLine(s)}</span>`).join('');
    const closed = t.question_count === 0;
    return `
      <article class="card flat test-card">
        <div class="test-card-header">
          <h3 class="test-card-title">${escapeHtml(t.name)}</h3>
          ${closed ? '<span class="badge amber">Questions coming soon</span>' : '<span class="badge green"><span class="dot"></span>Open</span>'}
        </div>
        <p class="small muted">${escapeHtml(t.description || 'No description provided.')}</p>
        <div class="pill-list" style="margin:1rem 0">${sections || '<span class="badge grey section-badge">Sections to be confirmed</span>'}</div>
        <div class="row between test-card-footer">
          <span class="small muted">${t.question_count} questions${t.max_duration_minutes ? ` · up to ${t.max_duration_minutes} min` : ''}</span>
          <button class="btn sm" type="button" data-test="${t.id}" ${closed ? 'disabled' : ''}>${closed ? 'Not open yet' : 'Request access'}</button>
        </div>
      </article>`;
  }).join('');

  testsEl.querySelectorAll('button[data-test]').forEach((btn) => {
    btn.addEventListener('click', () => openModal(btn.dataset.test));
  });
  registerReveal(testsEl.querySelectorAll('.test-card'));
}

function openModal(id) {
  selected = tests.find((t) => t.id === id) || null;
  if (!selected) return;
  lastFocus = document.activeElement;
  testNameEl.textContent = `You are requesting access to “${selected.name}”.`;
  errorEl.classList.add('hide');
  nameInput.value = '';
  modal.classList.add('open');
  document.body.style.overflow = 'hidden';
  setTimeout(() => nameInput.focus(), 60);
}

function closeModal() {
  modal.classList.remove('open');
  document.body.style.overflow = '';
  if (lastFocus) lastFocus.focus();
}

document.getElementById('modal-close').addEventListener('click', closeModal);
document.getElementById('modal-cancel').addEventListener('click', closeModal);
modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && modal.classList.contains('open')) closeModal();
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fullName = nameInput.value.trim();
  if (fullName.length < 2) {
    errorEl.textContent = 'Please enter your full name.';
    errorEl.classList.remove('hide');
    nameInput.focus();
    return;
  }
  submitBtn.disabled = true;
  submitBtn.textContent = 'Sending…';
  try {
    const data = await api('/api/requests', { method: 'POST', body: { test_id: selected.id, full_name: fullName } });
    saveAttempt(data.attempt_id, data.token);
    location.href = 'waiting.html';
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.classList.remove('hide');
    submitBtn.disabled = false;
    submitBtn.textContent = 'Request access';
  }
});

async function load() {
  try {
    const data = await api('/api/tests');
    tests = data.tests || [];
    render();
  } catch (err) {
    testsEl.innerHTML = '';
    countEl.textContent = 'Offline';
    emptyEl.classList.remove('hide');
    emptyEl.innerHTML = `<p class="mb-0"><strong>We cannot reach the assessment server.</strong><br>${escapeHtml(err.message)}</p>`;
    toast(err.message, 'error');
  }
}

load();
