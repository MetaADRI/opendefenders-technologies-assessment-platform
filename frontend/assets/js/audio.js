import { icon } from './icons.js';

const MUSIC_KEY = 'assesshub_music';
const TICK_KEY = 'assesshub_tick';
const VOL_KEY = 'assesshub_volume';
const MUSIC_SRC = new URL('../audio/during_exams.mp3', import.meta.url).href;

let ctx = null;
let master = null;
let tickTimer = null;
let tickPlaying = false;
const music = new Audio(MUSIC_SRC);
music.loop = true;
music.preload = 'auto';

export const audioState = {
  get music() { return localStorage.getItem(MUSIC_KEY) === 'on'; },
  get tick() { return localStorage.getItem(TICK_KEY) !== 'off'; },
  get volume() { return Number(localStorage.getItem(VOL_KEY) ?? 0.5); },
};

function ensureContext() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = audioState.volume;
    master.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

function startMusic() {
  music.volume = audioState.volume;
  const playing = music.play();
  if (playing && typeof playing.catch === 'function') playing.catch(() => {});
  updateButtons();
}

function stopMusic() {
  music.pause();
  music.currentTime = 0;
  updateButtons();
}

export function startTick() {
  if (!audioState.tick || tickPlaying) return;
  if (!ensureContext()) return;
  tickPlaying = true;
  const click = () => {
    if (!ctx || !tickPlaying) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 1180;
    osc.type = 'sine';
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.16, ctx.currentTime + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.055);
    osc.connect(gain).connect(master);
    osc.start();
    osc.stop(ctx.currentTime + 0.07);
  };
  click();
  tickTimer = setInterval(click, 1000);
}

export function stopTick() {
  tickPlaying = false;
  if (tickTimer) clearInterval(tickTimer);
  tickTimer = null;
}

export function chime() {
  if (!ensureContext()) return;
  [880, 1174.66].forEach((freq, i) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const t0 = ctx.currentTime + i * 0.18;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(0.12, t0 + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.8);
    osc.connect(gain).connect(master);
    osc.start(t0);
    osc.stop(t0 + 0.9);
  });
}

export function setVolume(value) {
  localStorage.setItem(VOL_KEY, String(value));
  music.volume = Number(value);
  if (master && ctx) master.gain.setTargetAtTime(Number(value), ctx.currentTime, 0.05);
  updateButtons();
}

export function toggleMusic() {
  if (audioState.music) {
    localStorage.setItem(MUSIC_KEY, 'off');
    stopMusic();
  } else {
    localStorage.setItem(MUSIC_KEY, 'on');
    startMusic();
  }
  updateButtons();
}

export function toggleTick() {
  if (audioState.tick) {
    localStorage.setItem(TICK_KEY, 'off');
    stopTick();
  } else {
    localStorage.setItem(TICK_KEY, 'on');
    startTick();
  }
  updateButtons();
}

function updateButtons() {
  document.querySelectorAll('[data-sound-toggle]').forEach((btn) => {
    const on = audioState.music;
    btn.innerHTML = `${icon(on ? 'music' : 'musicOff')}<span class="label-md">${on ? 'Music on' : 'Music off'}</span>`;
    btn.setAttribute('aria-label', 'Music');
    btn.setAttribute('aria-pressed', String(on));
    btn.title = on ? 'Turn music off' : 'Turn music on';
  });
  document.querySelectorAll('[data-tick-toggle]').forEach((btn) => {
    const on = audioState.tick;
    btn.innerHTML = `${icon('bell')}<span class="label-md">${on ? 'Tick on' : 'Tick off'}</span>`;
    btn.setAttribute('aria-label', 'Exam tick');
    btn.setAttribute('aria-pressed', String(on));
    btn.title = on ? 'Turn the per-second tick off' : 'Turn the per-second tick on';
  });
  document.querySelectorAll('[data-volume]').forEach((input) => {
    if (document.activeElement !== input) input.value = String(audioState.volume);
  });
}

function unlockOnGesture() {
  const unlock = () => {
    ensureContext();
    if (audioState.music && music.paused) startMusic();
    document.removeEventListener('pointerdown', unlock);
    document.removeEventListener('keydown', unlock);
  };
  document.addEventListener('pointerdown', unlock);
  document.addEventListener('keydown', unlock);
}

export function refreshAudioButtons() {
  updateButtons();
}

export function initAudio() {
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-sound-toggle]')) return toggleMusic();
    if (e.target.closest('[data-tick-toggle]')) return toggleTick();
  });
  document.addEventListener('input', (e) => {
    if (e.target.matches('[data-volume]')) setVolume(Number(e.target.value));
  });
  updateButtons();
  unlockOnGesture();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAudio);
} else {
  initAudio();
}
