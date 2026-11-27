import { candidateApi, requireAttempt } from '../api.js';
import { COUNTRIES, PRIORITY_COUNTRIES } from '../countries.js';

const session = requireAttempt();
const form = document.getElementById('details-form');
const body = document.getElementById('form-body');
const loading = document.getElementById('loading');
const submitBtn = document.getElementById('submit-btn');
const errorEl = document.getElementById('form-error');
const countrySelect = document.getElementById('country');

body.classList.add('hide');
loading.classList.remove('hide');

function buildCountries() {
  const priority = document.createElement('optgroup');
  priority.label = 'Frequently used';
  PRIORITY_COUNTRIES.forEach((name) => priority.appendChild(new Option(name, name)));
  countrySelect.appendChild(priority);

  const group = document.createElement('optgroup');
  group.label = 'All countries';
  COUNTRIES.filter((c) => !PRIORITY_COUNTRIES.includes(c)).forEach((name) => group.appendChild(new Option(name, name)));
  countrySelect.appendChild(group);
}
buildCountries();

function showForm(attempt) {
  document.getElementById('full_name').value = attempt.full_name || '';
  loading.classList.add('hide');
  body.classList.remove('hide');
}

async function load() {
  try {
    const data = await candidateApi(session, '/status');
    if (data.status === 'requested') return location.replace('waiting.html');
    if (data.status === 'denied' || data.status === 'cancelled' || data.status === 'blocked_refresh') {
      return location.replace('waiting.html');
    }
    if (data.status === 'ready') return location.replace('instructions.html');
    if (data.status === 'in_progress') return location.replace('exam.html');
    if (data.status === 'submitted') return location.replace('finished.html');
    showForm(data);
  } catch (err) {
    loading.classList.add('hide');
    body.classList.remove('hide');
    errorEl.textContent = err.message;
    errorEl.classList.remove('hide');
  }
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  errorEl.classList.add('hide');
  const payload = {
    full_name: document.getElementById('full_name').value.trim(),
    email: document.getElementById('email').value.trim(),
    organisation: document.getElementById('organisation').value.trim(),
    country: countrySelect.value,
    phone: document.getElementById('phone').value.trim(),
    job_title: document.getElementById('job_title').value.trim(),
  };
  if (payload.full_name.length < 2) return showError('Please enter your full name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)) return showError('Please enter a valid email address.');
  if (!payload.organisation) return showError('Please enter your organisation.');
  if (!payload.country) return showError('Please select your country.');

  submitBtn.disabled = true;
  submitBtn.textContent = 'Saving…';
  try {
    await candidateApi(session, '/details', { method: 'POST', body: payload });
    location.href = 'instructions.html';
  } catch (err) {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Continue to instructions';
    showError(err.message);
  }
});

function showError(message) {
  errorEl.textContent = message;
  errorEl.classList.remove('hide');
  errorEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

load();
