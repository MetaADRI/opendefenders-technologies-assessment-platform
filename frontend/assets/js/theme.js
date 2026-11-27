import { icon } from './icons.js';
import { initUi } from './ui.js';

const KEY = 'assesshub_theme';

export function currentTheme() {
  const stored = localStorage.getItem(KEY);
  if (stored === 'light' || stored === 'dark') return stored;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
    const dark = theme === 'dark';
    btn.innerHTML = `${icon(dark ? 'sun' : 'moon')}<span class="label-md">${dark ? 'Light' : 'Dark'}</span>`;
    btn.setAttribute('aria-label', 'Theme');
    btn.setAttribute('aria-pressed', String(dark));
  });
}

export function refreshTheme() {
  applyTheme(document.documentElement.dataset.theme || currentTheme());
}

export function initTheme() {
  applyTheme(currentTheme());

  // Delegated so buttons injected later (admin header) still work.
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-theme-toggle]');
    if (!btn) return;
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem(KEY, next);
    applyTheme(next);
  });

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
    if (!localStorage.getItem(KEY)) applyTheme(e.matches ? 'dark' : 'light');
  });
  initUi();
}

initTheme();
