import { hydrateIcons } from './icons.js';

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const registered = new WeakSet();
const groupOffsets = new WeakMap();
let observer = null;

function siteUrl(path) {
  return new URL(path, import.meta.url).href;
}

function injectFooter() {
  document.querySelector('footer')?.remove();
  const footer = document.createElement('footer');
  footer.className = 'site-footer footer';
  footer.innerHTML = `
    <div class="container footer-inner">
      <a class="footer-brand" href="${siteUrl('../../index.html')}" aria-label="OpenDefenders Assessments home">
        <img src="${siteUrl('../img/brand-mark.png')}" alt="">
        <span><strong>OpenDefenders</strong><small>AssessHub</small></span>
      </a>
      <nav class="footer-links" aria-label="Open Defenders links">
        <a href="https://www.opendefenderstechnologies.com/" target="_blank" rel="noopener noreferrer">Open Defenders <span data-icon="external"></span></a>
        <a href="https://www.facebook.com/opendefenders" target="_blank" rel="noopener noreferrer">Facebook <span data-icon="external"></span></a>
        <a href="https://www.linkedin.com/company/opendefenderstechnologies?originalSubdomain=zm" target="_blank" rel="noopener noreferrer">LinkedIn <span data-icon="external"></span></a>
      </nav>
      <span class="footer-copyright">© 2026 OpenDefenders Technologies</span>
    </div>`;
  document.body.appendChild(footer);
  hydrateIcons(footer);
}

function ensureObserver() {
  if (observer || reduceMotion.matches || !('IntersectionObserver' in window)) return observer;
  observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add('reveal-in');
      observer.unobserve(entry.target);
    });
  }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
  return observer;
}

export function registerReveal(nodes) {
  if (reduceMotion.matches) return;
  const list = typeof nodes === 'string' ? [...document.querySelectorAll(nodes)] : [...(nodes || [])];
  const io = ensureObserver();
  list.forEach((el) => {
    if (!el || registered.has(el)) return;
    const group = el.parentElement;
    const index = groupOffsets.get(group) || 0;
    groupOffsets.set(group, index + 1);
    el.style.setProperty('--reveal-delay', `${Math.min(index, 8) * 70}ms`);
    el.style.setProperty('--reveal-shift', `${18 + (index % 3) * 8}px`);
    el.classList.add('reveal-ready');
    registered.add(el);
    if (io) io.observe(el);
    else el.classList.add('reveal-in');
  });
}

function initReveal() {
  registerReveal([
    ...document.querySelectorAll('main .hero > *, main section > .card, main .grid > .card, main .stat-grid > .stat, main .grid > article'),
  ]);
}

export function initUi() {
  const run = () => {
    injectFooter();
    hydrateIcons(document);
    initReveal();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run, { once: true });
  else run();
}
