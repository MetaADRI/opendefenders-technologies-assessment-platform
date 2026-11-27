import { api, saveAdminSession, adminSession } from '../api.js';

if (adminSession().token) location.replace('dashboard.html');

const form = document.getElementById('login-form');
const btn = document.getElementById('login-btn');
const errorEl = document.getElementById('login-error');
const mfaPanel = document.getElementById('mfa-panel');
const enrollView = document.getElementById('enroll-view');
const verifyView = document.getElementById('verify-view');
const mfaForm = document.getElementById('mfa-form');
const mfaBtn = document.getElementById('mfa-btn');
const mfaError = document.getElementById('mfa-error');
const mfaBack = document.getElementById('mfa-back');
const mfaCode = document.getElementById('totp-code');
const qr = document.getElementById('totp-qr');
const secretEl = document.getElementById('totp-secret');
const countdownEl = document.getElementById('totp-countdown');
const meterEl = document.getElementById('totp-meter-fill');

let challenge = '';
let mode = '';
let countdownTimer = null;

function idleLabel(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'a period of inactivity';
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return `${Math.round(seconds)} seconds without activity`;
  return `${minutes} minute${minutes === 1 ? '' : 's'} without activity`;
}

const params = new URLSearchParams(location.search);
if (params.get('timeout') === '1') {
  errorEl.textContent = `Your admin session ended after ${idleLabel(Number(params.get('idle')))}.`;
  errorEl.classList.remove('hide');
}

function updateCountdown() {
  const remaining = 30 - (Math.floor(Date.now() / 1000) % 30);
  countdownEl.textContent = `${remaining}s`;
  meterEl.style.width = `${(remaining / 30) * 100}%`;
}

function startCountdown() {
  stopCountdown();
  updateCountdown();
  countdownTimer = setInterval(updateCountdown, 1000);
}

function stopCountdown() {
  if (countdownTimer) clearInterval(countdownTimer);
  countdownTimer = null;
}

function showMfa(nextMode) {
  mode = nextMode;
  form.classList.add('hide');
  mfaPanel.classList.remove('hide');
  enrollView.classList.toggle('hide', mode !== 'enroll');
  verifyView.classList.toggle('hide', mode !== 'verify');
  mfaBtn.textContent = mode === 'enroll' ? 'Enable authenticator and sign in' : 'Verify and sign in';
  mfaCode.value = '';
  mfaError.classList.add('hide');
  startCountdown();
  mfaCode.focus();
}

function resetToLogin() {
  stopCountdown();
  challenge = '';
  mode = '';
  mfaPanel.classList.add('hide');
  form.classList.remove('hide');
  errorEl.classList.add('hide');
  mfaError.classList.add('hide');
  btn.disabled = false;
  btn.textContent = 'Sign in';
  document.getElementById('email').focus();
}

mfaCode.addEventListener('input', () => {
  mfaCode.value = mfaCode.value.replace(/\D/g, '').slice(0, 6);
});

mfaBack.addEventListener('click', resetToLogin);

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  errorEl.classList.add('hide');
  const email = document.getElementById('email').value.trim();
  const password = document.getElementById('password').value;
  if (!email || !password) {
    errorEl.textContent = 'Enter your email and password.';
    errorEl.classList.remove('hide');
    return;
  }
  btn.disabled = true;
  btn.textContent = 'Signing in…';
  try {
    const data = await api('/api/admin/login', { method: 'POST', body: { email, password } });
    if (data.token) {
      saveAdminSession(data.token, data.email, data.idle_timeout_seconds);
      location.replace('dashboard.html');
      return;
    }
    challenge = data.mfa_token || '';
    if (!challenge) throw new Error('Authenticator setup could not be started.');
    if (data.enrollment_required) {
      const setup = await api('/api/admin/totp/enroll/start', {
        method: 'POST', body: { challenge },
      });
      qr.src = setup.qr_data_url;
      secretEl.textContent = setup.secret;
      showMfa('enroll');
      return;
    }
    if (data.mfa_required) {
      showMfa('verify');
      return;
    }
    throw new Error('Sign in could not be completed.');
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.classList.remove('hide');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Sign in';
  }
});

mfaForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  mfaError.classList.add('hide');
  const code = mfaCode.value.trim();
  if (!/^\d{6}$/.test(code)) {
    mfaError.textContent = 'Enter the 6-digit code from your authenticator.';
    mfaError.classList.remove('hide');
    return;
  }
  if (!challenge) {
    resetToLogin();
    errorEl.textContent = 'Authenticator session expired. Sign in again.';
    errorEl.classList.remove('hide');
    return;
  }
  mfaBtn.disabled = true;
  mfaBtn.textContent = 'Verifying…';
  try {
    const path = mode === 'enroll' ? '/api/admin/totp/enroll/confirm' : '/api/admin/totp/verify';
    const data = await api(path, { method: 'POST', body: { challenge, code } });
    saveAdminSession(data.token, data.email, data.idle_timeout_seconds);
    location.replace('dashboard.html');
  } catch (err) {
    mfaError.textContent = err.message;
    mfaError.classList.remove('hide');
    mfaBtn.disabled = false;
    mfaBtn.textContent = mode === 'enroll' ? 'Enable authenticator and sign in' : 'Verify and sign in';
  }
});
