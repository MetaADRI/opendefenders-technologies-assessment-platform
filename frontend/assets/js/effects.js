import { icon } from './icons.js';

const KEY = 'assesshub_effects';
const MODES = ['off', 'one', 'two'];
const LABELS = { off: 'Effects off', one: 'Effects on 1', two: 'Effects on 2' };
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

const BOLTS = [
  { left: '12%', top: '-6%', height: 54, width: 8, rotate: '-16deg', dur: 7.5, delay: 0 },
  { left: '63%', top: '6%', height: 46, width: 6, rotate: '12deg', dur: 6.4, delay: 2.6 },
  { left: '38%', top: '48%', height: 52, width: 7, rotate: '-8deg', dur: 8.2, delay: 4.4 },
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
  BOLTS.forEach((b) => {
    const el = document.createElement('div');
    el.className = 'fx-bolt';
    el.style.cssText = `left:${b.left};top:${b.top};height:${b.height}vh;width:${b.width}px;` +
      `--rotate:${b.rotate};--bolt-dur:${b.dur}s;animation-delay:-${b.delay}s`;
    layer.appendChild(el);
  });
  document.body.prepend(layer);
}

export function effectsMode() {
  const stored = localStorage.getItem(KEY);
  if (MODES.includes(stored)) return stored;
  return media.matches ? 'off' : 'one';
}

function apply() {
  const mode = effectsMode();
  const on = mode !== 'off';
  document.documentElement.dataset.effects = mode;
  document.querySelectorAll('[data-effects-toggle]').forEach((btn) => {
    btn.setAttribute('aria-label', 'Background effects');
    btn.setAttribute('aria-pressed', String(on));
    btn.title = 'Change background effects';
    btn.innerHTML = `${icon(mode === 'two' ? 'effectsTwo' : on ? 'effectsOne' : 'effectsOff')}<span class="label-md">${LABELS[mode]}</span>`;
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
    const index = MODES.indexOf(effectsMode());
    localStorage.setItem(KEY, MODES[(index + 1) % MODES.length]);
    apply();
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initEffects);
} else {
  initEffects();
}
