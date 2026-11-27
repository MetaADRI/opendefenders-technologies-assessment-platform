export const GRACE_MS = 2000;

export const EVENT_TYPES = new Set([
  'tab_hidden', 'tab_visible', 'window_blur', 'window_focus', 'fullscreen_exit',
  'copy_attempt', 'cut_attempt', 'paste_attempt', 'context_menu', 'blocked_shortcut',
  'print_screen_key', 'page_reload_detected', 'page_exit', 'heartbeat_gap',
  'devtools_suspected', 'question_served', 'question_answered', 'question_expired',
]);

export const VIOLATION_EVENTS = new Set([
  'tab_hidden', 'window_blur', 'fullscreen_exit', 'copy_attempt', 'cut_attempt',
  'paste_attempt', 'context_menu', 'blocked_shortcut', 'print_screen_key',
]);

/** True when an answer arriving at `now` is too late for `deadline`. */
export function isLate(now, deadline, graceMs = GRACE_MS) {
  return new Date(now).getTime() > new Date(deadline).getTime() + graceMs;
}

export function remainingMs(now, deadline) {
  return Math.max(0, new Date(deadline).getTime() - new Date(now).getTime());
}

export function chooseLimit(section) {
  if (section && section.choose_n != null && Number(section.choose_n) > 0) return Number(section.choose_n);
  return null;
}

/**
 * Decide whether a written question may be opened.
 * `existing` is the attempt_question row (or null), `openedCount` counts every
 * question already opened in that section, `openServed` is another question
 * currently being answered.
 */
export function writtenOpenDecision({ section, existing, openedCount, openServed, now }) {
  if (existing && existing.status === 'answered') return { ok: false, reason: 'locked' };
  if (existing && existing.status === 'expired') return { ok: false, reason: 'locked' };
  if (existing && existing.status === 'locked') return { ok: false, reason: 'locked' };
  if (existing && existing.status === 'served') {
    if (isLate(now, existing.deadline_at)) return { ok: false, reason: 'expired' };
    return { ok: true, resume: true };
  }
  if (openServed) return { ok: false, reason: 'busy' };
  const limit = chooseLimit(section);
  if (limit != null && openedCount >= limit) return { ok: false, reason: 'choose_limit' };
  return { ok: true, resume: false };
}

/**
 * Refresh-lock rule: an in-progress attempt that has already connected is a reload.
 * Terminal/locked states stay locked; other states are not exam sessions.
 */
export function connectDecision({ status, connectCount }) {
  if (status === 'blocked_refresh') return { locked: true, reason: 'reload' };
  if (status === 'cancelled') return { locked: true, reason: 'cancelled' };
  if (status === 'denied') return { locked: true, reason: 'denied' };
  if (status === 'expired') return { locked: true, reason: 'expired' };
  if (status === 'submitted') return { closed: true };
  if (status !== 'in_progress') return { locked: true, reason: 'not_active' };
  if (Number(connectCount) > 0) return { locked: true, reason: 'reload' };
  return { ok: true };
}

export function computeMaxDuration(sections, overallDurationMinutes = null) {
  if (Number(overallDurationMinutes) > 0) return Number(overallDurationMinutes);
  const totalSec = sections.reduce(
    (sum, s) => {
      const count = Number(s.question_count) || 0;
      const questionsTaken = s.choose_n == null ? count : Math.min(count, Number(s.choose_n) || 0);
      return sum + questionsTaken * (Number(s.time_per_question_sec) || 0);
    },
    0,
  );
  return Math.round(totalSec / 60);
}
