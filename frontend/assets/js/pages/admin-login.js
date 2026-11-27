import { api, saveAdminSession, adminSession } from '../api.js';

if (adminSession().token) location.replace('dashboard.html');

const form = document.getElementById('login-form');
const btn = document.getElementById('login-btn');
const errorEl = document.getElementById('login-error');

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
    saveAdminSession(data.token, data.email);
    location.replace('dashboard.html');
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.classList.remove('hide');
    btn.disabled = false;
    btn.textContent = 'Sign in';
  }
});
