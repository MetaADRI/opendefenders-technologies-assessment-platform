const KEY = 'assesshub_effects';
const media = window.matchMedia('(prefers-reduced-motion: reduce)');

const ORBS = [
  { cls: 'blue', size: 46, top: '-12%', left: '-8%', dur: 62, dx: '5vw', dy: '7vh' },
  { cls: 'teal', size: 38, top: '44%', left: '72%', dur: 54, dx: '-7vw', dy: '5vh' },
  { cls: 'violet', size: 34, top: '66%', left: '4%', dur: 70, dx: '8vw', dy: '-6vh' },
  { cls: 'blue', size: 28, top: '8%', left: '58%', dur: 48, dx: '-4vw', dy: '9vh' },
  { cls: 'teal', size: 24, top: '78%', left: '48%', dur: 66, dx: '5vw', dy: '-8vh' },
  { cls: 'violet', size: 30, top: '30%', left: '22%', dur: 58, dx: '-6vw', dy: '4vh' },
  { cls: 'blue', size: 20, top: '92%', left: '82%', dur: 52, dx: '-3vw', dy: '-5vh' },
];

function buildLayer() {
  if (document.querySelector('.fx-layer')) return;
  const layer = document.createElement('div');
  layer.className = 'fx-layer';
  layer.setAttribute('aria-hidden', 'true');
  ORBS.forEach((o, i) => {
    const el = document.createElement('div');
    el.className = `fx-orb ${o.cls}`;
    el.style.cssText = `width:${o.size}vmax;height:${o.size}vmax;top:${o.top};left:${o.left};` +
      `--dur:${o.dur}s;--dx:${o.dx};--dy:${o.dy};animation-delay:-${i * 7}s`;
    layer.appendChild(el);
  });
  ['one', 'two', 'three'].forEach((cls) => {
    const neon = document.createElement('div');
    neon.className = `fx-neon ${cls}`;
    layer.appendChild(neon);
  });
  document.body.prepend(layer);
}

export function effectsEnabled() {
  const stored = localStorage.getItem(KEY);
  if (stored === 'off') return false;
  if (stored === 'on') return true;
  return !media.matches;
}

function apply() {
  document.documentElement.dataset.effects = effectsEnabled() ? 'on' : 'off';
  document.querySelectorAll('[data-effects-toggle]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(effectsEnabled()));
    btn.title = effectsEnabled() ? 'Reduce background effects' : 'Turn background effects on';
    btn.innerHTML = effectsEnabled() ? '✨ <span class="label-md">Effects on</span>' : '🌫️ <span class="label-md">Effects off</span>';
  });
}

export function refreshEffects() {
  apply();
}

export function initEffects() {
  buildLayer();
  apply();
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-effects-toggle]');
    if (!btn) return;
    localStorage.setItem(KEY, effectsEnabled() ? 'off' : 'on');
    apply();
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initEffects);
} else {
  initEffects();
}
