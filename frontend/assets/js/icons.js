const ICONS = {
  sun: '<circle cx="12" cy="12" r="4"></circle><path d="M12 2v2"></path><path d="M12 20v2"></path><path d="M4.93 4.93l1.41 1.41"></path><path d="M17.66 17.66l1.41 1.41"></path><path d="M2 12h2"></path><path d="M20 12h2"></path><path d="M4.93 19.07l1.41-1.41"></path><path d="M17.66 6.34l1.41-1.41"></path>',
  moon: '<path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5 8.5 8.5 0 1 0 20.5 14.2z"></path>',
  music: '<path d="M9 18V5l10-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="16" cy="16" r="3"></circle>',
  musicOff: '<path d="M9 18V5l10-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="16" cy="16" r="3"></circle><path d="M3 3l18 18"></path>',
  effectsOff: '<circle cx="12" cy="12" r="8"></circle><path d="M5.6 5.6l12.8 12.8"></path><path d="M9 9.2a4 4 0 0 1 5.8 5.6"></path>',
  effectsOne: '<circle cx="7" cy="8" r="3"></circle><circle cx="16" cy="6" r="2"></circle><circle cx="14" cy="16" r="4"></circle>',
  effectsTwo: '<path d="M13 2L5 13h6l-1 9 9-12h-6l1-8z"></path>',
  close: '<path d="M6 6l12 12"></path><path d="M18 6L6 18"></path>',
  arrowRight: '<path d="M5 12h14"></path><path d="M13 6l6 6-6 6"></path>',
  arrowLeft: '<path d="M19 12H5"></path><path d="M11 18l-6-6 6-6"></path>',
  arrowUp: '<path d="M12 19V5"></path><path d="M6 11l6-6 6 6"></path>',
  arrowDown: '<path d="M12 5v14"></path><path d="M6 13l6 6 6-6"></path>',
  download: '<path d="M12 3v12"></path><path d="M7 10l5 5 5-5"></path><path d="M4 20h16"></path>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9z"></path><path d="M10 21h4"></path>',
  check: '<path d="M5 12l5 5L20 7"></path>',
  lock: '<rect x="5" y="10" width="14" height="10" rx="2"></rect><path d="M8 10V7a4 4 0 0 1 8 0v3"></path>',
  hourglass: '<path d="M6 3h12"></path><path d="M6 21h12"></path><path d="M8 3v4l4 5-4 5v4"></path><path d="M16 3v4l-4 5 4 5v4"></path>',
  trash: '<path d="M4 7h16"></path><path d="M9 7V4h6v3"></path><path d="M6 7l1 14h10l1-14"></path><path d="M10 11v6"></path><path d="M14 11v6"></path>',
  external: '<path d="M14 4h6v6"></path><path d="M20 4l-9 9"></path><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"></path>',
};

export function icon(name, className = '') {
  const key = name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  const cls = className ? `ui-icon ${className}` : 'ui-icon';
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[key] || ''}</svg>`;
}

export function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((slot) => {
    if (slot.dataset.iconHydrated === 'true') return;
    slot.innerHTML = icon(slot.dataset.icon);
    slot.classList.add('icon-slot');
    slot.dataset.iconHydrated = 'true';
  });
}
