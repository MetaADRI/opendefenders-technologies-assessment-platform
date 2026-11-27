import { api, attemptSession, saveCandidateSession } from '../api.js';
import { showOrbitLoader } from '../session-ui.js';

const errorEl = document.getElementById('auth-error');
const messageEl = document.getElementById('auth-message');
const forms = {
  login: document.getElementById('login-form'),
  register: document.getElementById('register-form'),
  attempted: document.getElementById('attempted-form'),
  claim: document.getElementById('claim-form'),
  recover: document.getElementById('recover-form'),
};

function fail(err) {
  errorEl.textContent = err.message || 'Something went wrong.';
  errorEl.classList.remove('hide');
  messageEl.textContent = '';
}

function clear() {
  errorEl.classList.add('hide');
  errorEl.textContent = '';
  messageEl.textContent = '';
}

function selectTab(name) {
  clear();
  for (const [key, form] of Object.entries(forms)) form.classList.toggle('hide', key !== name);
  const activeTab = ['login', 'register', 'attempted'].includes(name) ? name : 'login';
  for (const btn of document.querySelectorAll('.tab')) {
    const active = btn.dataset.tab === activeTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  }
}

for (const btn of document.querySelectorAll('.tab')) {
  btn.addEventListener('click', () => selectTab(btn.dataset.tab));
}

async function finish(token, data = {}) {
  saveCandidateSession(token, data.candidate || {});
  const attempt = attemptSession();
  if (attempt.id && attempt.token) {
    try {
      await api(`/api/accounts/attempts/${attempt.id}/link`, {
        method: 'POST', candidate: token, token: attempt.token,
      });
    } catch (err) {
      messageEl.textContent = `Signed in, but the previous attempt was not linked: ${err.message}`;
    }
  }
  showOrbitLoader('Opening your dashboard…');
  await new Promise((resolve) => setTimeout(resolve, 850));
  location.replace('../dashboard.html');
}

forms.login.addEventListener('submit', async (e) => {
  e.preventDefault();
  clear();
  try {
    const data = await api('/api/accounts/login', {
      method: 'POST',
      body: {
        email: document.getElementById('login-email').value,
        password: document.getElementById('login-password').value,
      },
    });
    await finish(data.token, data);
  } catch (err) { fail(err); }
});

forms.register.addEventListener('submit', async (e) => {
  e.preventDefault();
  clear();
  const password = document.getElementById('reg-password').value;
  const confirm = document.getElementById('reg-confirm').value;
  if (confirm !== password) {
    fail(new Error('The passwords did not match.'));
    return;
  }
  if (password.length < 12 || !/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).+$/.test(password)) {
    fail(new Error('Password must be at least 12 characters, with upper and lower case, a number and a symbol.'));
    return;
  }
  try {
    const data = await api('/api/accounts/register', {
      method: 'POST',
      body: {
        full_name: document.getElementById('reg-name').value,
        email: document.getElementById('reg-email').value,
        organisation: document.getElementById('reg-org').value,
        country: document.getElementById('reg-country').value,
        password,
      },
    });
    await finish(data.token, data);
  } catch (err) { fail(err); }
});

forms.attempted.addEventListener('submit', async (e) => {
  e.preventDefault();
  clear();
  const email = document.getElementById('attempt-email').value;
  try {
    const data = await api('/api/accounts/attempt-lookup', {
      method: 'POST', body: { email },
    });
    if (!data.attempted) {
      messageEl.textContent = data.message;
      return;
    }
    document.getElementById('claim-email').value = email;
    selectTab('claim');
    messageEl.textContent = data.message;
  } catch (err) { fail(err); }
});

forms.claim.addEventListener('submit', async (e) => {
  e.preventDefault();
  clear();
  const password = document.getElementById('claim-password').value;
  if (document.getElementById('claim-confirm').value !== password) {
    fail(new Error('The passwords did not match.'));
    return;
  }
  try {
    const data = await api('/api/accounts/register', {
      method: 'POST',
      body: {
        full_name: document.getElementById('claim-name').value,
        email: document.getElementById('claim-email').value,
        organisation: document.getElementById('claim-org').value,
        country: document.getElementById('claim-country').value,
        password,
        claim_code: document.getElementById('claim-code').value,
      },
    });
    await finish(data.token, data);
  } catch (err) { fail(err); }
});

forms.recover.addEventListener('submit', async (e) => {
  e.preventDefault();
  clear();
  const password = document.getElementById('rec-password').value;
  if (document.getElementById('rec-confirm').value !== password) {
    fail(new Error('The passwords did not match.'));
    return;
  }
  try {
    const data = await api('/api/accounts/recovery/confirm', {
      method: 'POST',
      body: {
        email: document.getElementById('rec-email').value,
        code: document.getElementById('rec-code').value,
        password,
      },
    });
    selectTab('login');
    messageEl.textContent = data.message;
  } catch (err) { fail(err); }
});

document.getElementById('show-recover').addEventListener('click', () => {
  document.getElementById('rec-email').value = document.getElementById('login-email').value;
  selectTab('recover');
});

document.getElementById('recover-back').addEventListener('click', () => selectTab('login'));

document.getElementById('claim-back').addEventListener('click', () => {
  const email = document.getElementById('claim-email').value;
  selectTab('attempted');
  document.getElementById('attempt-email').value = email;
});

document.getElementById('request-code').addEventListener('click', async () => {
  clear();
  try {
    const data = await api('/api/accounts/recovery/request', {
      method: 'POST', body: { email: document.getElementById('rec-email').value },
    });
    messageEl.textContent = data.message;
  } catch (err) { fail(err); }
});
