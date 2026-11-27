import { candidateApi, requireAttempt, escapeHtml } from '../api.js';
import { chime, startTick, stopTick } from '../audio.js';
import { icon } from '../icons.js';

const session = requireAttempt();
const rulesEl = document.getElementById('rules');
const consent = document.getElementById('consent');
const startBtn = document.getElementById('start-btn');
const errorEl = document.getElementById('form-error');
const sectionCards = document.getElementById('section-cards');
const sectionLabel = { mcq: 'Multiple choice', short: 'Short answer', essay: 'Essay' };

function renderRules(text) {
  const clean = String(text || '').trim();
  if (!clean) {
    rulesEl.innerHTML = '<p class="muted">No instructions were provided. Your session is still monitored.</p>';
    return;
  }
  const lines = clean.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const numbered = lines.filter((l) => /^\d+[.)]\s+/.test(l));
  if (numbered.length >= 3) {
    const items = numbered.map((l) => `<li>${escapeHtml(l.replace(/^\d+[.)]\s+/, ''))}</li>`).join('');
    const intro = lines.filter((l) => !/^\d+[.)]\s+/.test(l)).map((l) => `<p>${escapeHtml(l)}</p>`).join('');
    rulesEl.innerHTML = `${intro}<ol class="rule-list">${items}</ol>`;
  } else {
    rulesEl.innerHTML = lines.map((l) => `<p>${escapeHtml(l)}</p>`).join('');
  }
}

function renderSections(sections) {
  sectionCards.innerHTML = (sections || []).map((s) => {
    const seconds = Number(s.time_per_question_sec);
    const time = seconds % 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60} sec` : `${seconds / 60} min`;
    const rule = s.choose_n ? `Choose any ${s.choose_n}` : s.type === 'essay' ? 'Optional' : 'All compulsory';
    const markableQuestions = s.choose_n ? Math.min(Number(s.questions), Number(s.choose_n)) : Number(s.questions);
    const marks = Number(s.marks_per_question) * markableQuestions;
    return `<div class="card flat" style="padding:1rem">
      <div class="row between"><span class="badge">Section ${escapeHtml(s.code)}</span><span class="small muted">${marks} marks</span></div>
      <h3 style="margin:.55rem 0 .2rem;font-size:1rem">${escapeHtml(sectionLabel[s.type] || s.type)}</h3>
      <p class="small mb-0">${s.questions} questions | ${time} each${s.max_words ? ` | ${s.max_words} words max` : ''}</p>
      <p class="tiny mb-0" style="margin-top:.35rem">${rule}</p>
    </div>`;
  }).join('');
}

consent.addEventListener('change', () => { startBtn.disabled = !consent.checked; });

document.getElementById('sound-check').addEventListener('click', () => {
  chime();
  startTick();
  setTimeout(stopTick, 2200);
});

startBtn.addEventListener('click', async () => {
  if (!consent.checked) return;
  errorEl.classList.add('hide');
  startBtn.disabled = true;
  startBtn.textContent = 'Starting…';

  // Must be requested inside the click gesture.
  try {
    if (document.fullscreenEnabled && !document.fullscreenElement) {
      await document.documentElement.requestFullscreen().catch(() => {});
    }
  } catch { /* fullscreen is best effort */ }

  try {
    await candidateApi(session, '/accept-instructions', { method: 'POST' });
    await candidateApi(session, '/start', { method: 'POST' });
    location.href = 'exam.html';
  } catch (err) {
    startBtn.disabled = false;
    startBtn.innerHTML = `Start test ${icon('arrow-right')}`;
    errorEl.textContent = err.message;
    errorEl.classList.remove('hide');
  }
});

async function load() {
  try {
    const data = await candidateApi(session, '/instructions');
    document.getElementById('test-name').textContent = data.test_name;
    document.getElementById('max-duration').textContent = `${data.max_duration_minutes} minutes`;
    renderRules(data.instructions);
    renderSections(data.sections);
  } catch (err) {
    rulesEl.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
    if (err.status === 401) setTimeout(() => location.replace('tests.html'), 1800);
  }
}

load();
