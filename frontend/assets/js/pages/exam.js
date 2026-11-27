import { API_BASE, candidateApi, requireAttempt, saveAttempt, escapeHtml, mmss, toast } from '../api.js';
import { startTick, stopTick } from '../audio.js';

const session = requireAttempt();
const $ = (id) => document.getElementById(id);

const RING_CIRCUMFERENCE = 2 * Math.PI * 52;
const state = {
  offset: 0,
  locked: false,
  finished: false,
  violationPolicy: 'warn',
  overallTimer: null,
  mcq: { data: null, selected: null, timer: null, submitting: false, timeoutHandled: false, announcements: new Set() },
  written: { index: null, current: null, timer: null, autosave: null, submitting: false, dirty: false, announcements: new Set() },
  events: [],
  hiddenAt: null,
};

const serverNow = () => Date.now() + state.offset;

/* ------------------------------------------------------------------ */
/* Locking, announcements and warnings                                 */
/* ------------------------------------------------------------------ */
function lock(title, message) {
  if (state.locked) return;
  state.locked = true;
  state.finished = true;
  stopMcqTimer();
  stopWrittenTimers();
  stopTick();
  flushEvents(true);
  $('lock-title').textContent = title;
  $('lock-message').textContent = message;
  $('lock-screen').classList.remove('hide');
  $('finish-modal').classList.remove('open');

  // If the admin allows a rewrite while the candidate sits on the lock screen,
  // pick it up automatically and send them back through the flow.
  const check = setInterval(async () => {
    try {
      const data = await candidateApi(session, '/status');
      if (data.rewrite) {
        clearInterval(check);
        saveAttempt(data.rewrite.attempt_id, session.token);
        location.replace('details.html');
      }
    } catch { /* keep waiting quietly */ }
  }, 5000);
}

function announce(text) {
  const el = $('sr-status');
  el.textContent = '';
  setTimeout(() => { el.textContent = text; }, 40);
}

let warningTimer = null;
function showWarning() {
  if (state.violationPolicy === 'log_only' || state.locked) return;
  const overlay = $('warning-overlay');
  overlay.classList.add('show');
  clearTimeout(warningTimer);
  warningTimer = setTimeout(() => overlay.classList.remove('show'), 3000);
}

function setConnection(online) {
  const conn = $('conn');
  conn.classList.toggle('offline', !online);
  conn.lastElementChild.textContent = online ? 'Connected' : 'Reconnecting…';
}

/* ------------------------------------------------------------------ */
/* Proctor events                                                      */
/* ------------------------------------------------------------------ */
function logEvent(type, meta = {}, durationMs = null) {
  const event = { type, occurred_at: new Date().toISOString(), meta };
  if (durationMs != null) event.duration_ms = Math.max(0, Math.round(durationMs));
  state.events.push(event);
}

async function flushEvents(keepalive = false) {
  if (!state.events.length || state.locked && !keepalive) return;
  const batch = state.events.splice(0, 100);
  try {
    const res = await fetch(`${API_BASE}/api/attempts/${session.id}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Attempt-Token': session.token },
      body: JSON.stringify({ events: batch }),
      keepalive,
    });
    if (!res.ok) return;
    const data = await res.json().catch(() => ({}));
    if (data.warned) showWarning();
    if (data.terminated) lock('Your exam was stopped', 'Your attempt was cancelled automatically because the violation limit was reached. Contact the administrator.');
  } catch {
    if (!keepalive) state.events.unshift(...batch);
  }
}

/* ------------------------------------------------------------------ */
/* Multiple choice                                                     */
/* ------------------------------------------------------------------ */
function stopMcqTimer() {
  if (state.mcq.timer) clearInterval(state.mcq.timer);
  state.mcq.timer = null;
}

function ringColour(remainingMs) {
  const ring = $('ring');
  ring.classList.toggle('warn', remainingMs <= 60_000 && remainingMs > 20_000);
  ring.classList.toggle('danger', remainingMs <= 20_000);
  ring.classList.toggle('critical', remainingMs <= 10_000);
}

function announceRemaining(remainingMs, set) {
  const seconds = Math.ceil(remainingMs / 1000);
  for (const mark of [60, 30, 10]) {
    if (seconds <= mark && !set.has(mark)) {
      set.add(mark);
      announce(mark === 60 ? 'One minute remaining' : `${mark} seconds remaining`);
    }
  }
}

function startOverallTimer(deadlineAt) {
  if (!deadlineAt) return;
  if (state.overallTimer) clearInterval(state.overallTimer);
  const deadline = new Date(deadlineAt).getTime();
  const paint = () => {
    const remaining = Math.max(0, deadline - serverNow());
    $('exam-overall-time').textContent = `Overall time remaining: ${mmss(remaining)}`;
  };
  paint();
  state.overallTimer = setInterval(paint, 1000);
}

function startMcqTimer(data) {
  stopMcqTimer();
  const deadline = new Date(data.deadline_at).getTime();
  const total = Number(data.time_per_question_sec) * 1000;
  state.mcq.announcements = new Set();
  state.mcq.timeoutHandled = false;

  const paint = () => {
    const remaining = Math.max(0, deadline - serverNow());
    const fraction = total > 0 ? Math.min(1, remaining / total) : 0;
    $('ring-fg').style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - fraction));
    $('mcq-time').textContent = mmss(remaining);
    ringColour(remaining);
    announceRemaining(remaining, state.mcq.announcements);
    if (remaining <= 0 && !state.mcq.timeoutHandled) {
      state.mcq.timeoutHandled = true;
      handleMcqTimeout();
    }
  };
  paint();
  state.mcq.timer = setInterval(paint, 200);
}

function renderMcq(data) {
  startOverallTimer(data.overall_deadline_at);
  state.mcq.data = data;
  state.mcq.selected = null;
  $('mcq-count').textContent = `Question ${data.done_count + 1} of ${data.total}`;
  $('mcq-number').textContent = `Q${data.question.number} · ${data.question.marks} mark${Number(data.question.marks) === 1 ? '' : 's'}`;
  $('mcq-prompt').textContent = data.question.prompt;
  $('mcq-progress').style.width = `${Math.round((data.done_count / Math.max(1, data.total)) * 100)}%`;
  $('bar-sub').textContent = 'Section A · Multiple choice';

  const optionsEl = $('mcq-options');
  optionsEl.innerHTML = '';
  data.options.forEach((opt, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'option';
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', 'false');
    btn.dataset.optionId = opt.id;
    btn.innerHTML = `<span class="key">${escapeHtml(opt.label || String.fromCharCode(65 + i))}</span><span class="opt-text">${escapeHtml(opt.text)}</span>`;
    btn.addEventListener('click', () => selectOption(btn));
    optionsEl.appendChild(btn);
  });
  $('mcq-confirm').disabled = true;
  $('mcq-confirm').textContent = 'Confirm answer';
  startMcqTimer(data);
  const card = $('mcq-card');
  card.classList.remove('q-leave');
  card.classList.add('q-enter');
  setTimeout(() => card.classList.remove('q-enter'), 500);
}

function selectOption(btn) {
  if (state.mcq.submitting) return;
  $('mcq-options').querySelectorAll('.option').forEach((el) => {
    el.classList.remove('selected');
    el.setAttribute('aria-checked', 'false');
  });
  btn.classList.add('selected');
  btn.setAttribute('aria-checked', 'true');
  state.mcq.selected = btn.dataset.optionId;
  $('mcq-confirm').disabled = false;
}

async function swapToNext(reason) {
  stopMcqTimer();
  const card = $('mcq-card');
  if (reason) toast(reason, '');
  card.classList.add('q-leave');
  await new Promise((r) => setTimeout(r, 300));
  try {
    const data = await candidateApi(session, '/mcq/current');
    if (state.locked) return;
    if (data.done) {
      card.classList.remove('q-leave');
      return showWritten();
    }
    renderMcq(data);
  } catch (err) {
    if (err.status === 401) return lock('Session lost', 'We cannot verify your attempt. Please contact the administrator.');
    if (err.status === 409) return lock('Your exam was stopped', 'This attempt is no longer active. Please contact the administrator.');
    toast('We could not fetch the next question. Retrying…', 'error');
    setTimeout(() => swapToNext(), 2500);
  }
}

async function handleMcqTimeout() {
  stopMcqTimer();
  $('mcq-confirm').disabled = true;
  announce('Time is up for this question');
  $('mcq-number').textContent = 'Time is up — moving on';
  // The server enforces a 2 second grace window, so allow it to lapse first.
  await new Promise((r) => setTimeout(r, 2200));
  await swapToNext('Time ran out for that question.');
}

async function confirmMcq() {
  if (!state.mcq.selected || state.mcq.submitting || !state.mcq.data) return;
  state.mcq.submitting = true;
  stopMcqTimer();
  $('mcq-confirm').disabled = true;
  $('mcq-confirm').textContent = 'Saving…';
  try {
    await candidateApi(session, '/mcq/answer', {
      method: 'POST',
      body: { question_id: state.mcq.data.question.id, option_id: state.mcq.selected },
    });
  } catch (err) {
    if (err.status === 401) { state.mcq.submitting = false; return lock('Session lost', 'We cannot verify your attempt. Please contact the administrator.'); }
    if (err.data?.expired) {
      state.mcq.submitting = false;
      return swapToNext('Time ran out for that question.');
    }
    if (!err.data?.closed) toast(err.message, 'error');
  }
  state.mcq.submitting = false;
  await swapToNext();
}

/* ------------------------------------------------------------------ */
/* Written sections                                                    */
/* ------------------------------------------------------------------ */
const STATE_LABEL = {
  available: 'Open',
  in_progress: 'Running',
  submitted: 'Submitted',
  expired: 'Expired',
  locked: 'Locked',
};

function stopWrittenTimers() {
  if (state.written.timer) clearInterval(state.written.timer);
  if (state.written.autosave) clearInterval(state.written.autosave);
  state.written.timer = null;
  state.written.autosave = null;
  stopTick();
}

async function showWritten() {
  if (state.locked || state.finished) return;
  stopMcqTimer();
  $('mcq-view').classList.add('hide');
  $('written-view').classList.remove('hide');
  $('written-question').classList.add('hide');
  $('bar-sub').textContent = 'Sections B & C';
  try {
    const data = await candidateApi(session, '/written/index');
    renderIndex(data);
  } catch (err) {
    if (err.status === 401) return lock('Session lost', 'We cannot verify your attempt. Please contact the administrator.');
    toast(err.message, 'error');
  }
}

function renderIndex(data) {
  startOverallTimer(data.overall_deadline_at);
  state.written.index = data;
  const host = $('written-sections');
  host.innerHTML = '';

  data.sections.forEach((section) => {
    const block = document.createElement('section');
    block.className = 'card flat section-block';
    const limitText = section.choose_n
      ? `Choose any ${section.choose_n} · opened ${section.opened_count} of ${section.choose_n}`
      : section.mandatory ? 'All questions compulsory' : 'Optional section';
    const typeName = { short: 'Short answer', essay: 'Essay' }[section.type] || section.type;
    const seconds = Number(section.time_per_question_sec);
    const perQuestion = seconds % 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60} sec` : `${seconds / 60} min`;
    const questionMarks = [...new Set(section.questions.map((q) => Number(q.marks)))];
    const marksLabel = questionMarks.length > 1 ? 'Marks vary' : `${questionMarks[0] ?? section.marks_per_question} marks each`;

    block.innerHTML = `
      <div class="section-head">
        <span class="badge">Section ${escapeHtml(section.code)}</span>
        <h3>${escapeHtml(typeName)}</h3>
        <span class="badge grey">${perQuestion} each</span>
        <span class="badge grey">${marksLabel}</span>
        <span class="badge ${section.choose_n ? 'amber' : 'grey'}">${limitText}</span>
      </div>
      <p class="small muted">${section.submitted_count} of ${section.questions.length} questions finished. Question text stays hidden until you open it.</p>`;

    const grid = document.createElement('div');
    grid.className = 'q-grid';
    section.questions.forEach((q) => {
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'q-tile';
      tile.dataset.state = q.state;
      tile.disabled = !['available', 'in_progress'].includes(q.state);
      tile.innerHTML = `<span class="mark">${q.marks}m</span><span class="qn">Q${q.number}</span><span class="qs">${STATE_LABEL[q.state] || q.state}</span>`;
      if (q.state === 'in_progress') {
        tile.title = 'This question is still open — click to continue where you left off.';
      }
      tile.addEventListener('click', () => openWritten(q.id));
      grid.appendChild(tile);
    });
    block.appendChild(grid);
    host.appendChild(block);
  });

  updateFinishBanner(data);
  if (data.open_question_id) {
    toast('You still have a question open. Open it again to continue — its timer is still running.', 'error');
  }
}

function updateFinishBanner(data) {
  const shortSection = data.sections.find((s) => s.type === 'short');
  const essays = data.sections.find((s) => s.type === 'essay');
  const shortDone = !shortSection || shortSection.questions.every((q) => ['submitted', 'expired'].includes(q.state));
  const anyOpen = data.sections.some((s) => s.questions.some((q) => q.state === 'in_progress'));
  const ready = shortDone && !anyOpen;
  $('finish-btn').disabled = !ready;
  $('finish-banner').classList.toggle('hide', !ready);

  if (ready && essays) {
    const remaining = Math.max(0, Number(essays.choose_n || 0) - essays.opened_count);
    $('finish-banner-text').textContent = remaining > 0
      ? `Section B is complete. You have opened ${essays.opened_count} of ${essays.choose_n} allowed essays — you can still open ${remaining}. Finish now and the unused essays score zero.`
      : 'All sections are available to finish. Submit your test when you are ready.';
  } else if (ready) {
    $('finish-banner-text').textContent = 'All questions are finished. Submit your test when you are ready.';
  } else {
    const info = $('finish-banner-text');
    if (info) info.textContent = '';
  }
}

async function openWritten(questionId) {
  if (state.written.submitting) return;
  try {
    const data = await candidateApi(session, `/written/${questionId}/open`, { method: 'POST' });
    renderWrittenQuestion(data);
  } catch (err) {
    if (err.status === 401) return lock('Session lost', 'We cannot verify your attempt. Please contact the administrator.');
    toast(err.message, 'error');
    if (err.data?.reason === 'locked' || err.data?.reason === 'expired') showWritten();
  }
}

function renderWrittenQuestion(data) {
  state.written.current = data;
  state.written.dirty = false;
  state.written.announcements = new Set();
  $('written-view').classList.add('hide');
  $('written-question').classList.remove('hide');
  $('bar-sub').textContent = `Section ${data.question.section_code} · Question ${data.question.number}`;
  $('wq-section').textContent = `Section ${data.question.section_code}`;
  $('wq-title').textContent = `Question ${data.question.number} · ${data.question.marks} marks`;
  $('wq-prompt').textContent = data.question.prompt;
  const answer = $('wq-answer');
  answer.value = data.draft || '';
  answer.dataset.maxWords = data.max_words || '';
  answer.dispatchEvent(new Event('input'));
  $('wq-meta').textContent = data.max_words ? `${wordCount(answer.value)} / ${data.max_words} words maximum` : `${wordCount(answer.value)} words`;
  $('wq-save').textContent = data.resumed ? 'Resumed — autosaving every 5 seconds' : 'Autosaves every 5 seconds';
  const card = $('written-question').querySelector('.q-card');
  card.classList.remove('q-enter');
  void card.offsetWidth;
  card.classList.add('q-enter');

  if (data.time_per_question_sec) startWrittenTimer(data);
  startAutosave(data.question.id);
  announce(`Timer started for question ${data.question.number}`);
  answer.focus({ preventScroll: false });
}

function wordCount(text) {
  return String(text).trim() ? String(text).trim().split(/\s+/).length : 0;
}

function startWrittenTimer(data) {
  stopWrittenTimers();
  const deadline = new Date(data.deadline_at).getTime();
  const total = Number(data.time_per_question_sec) * 1000;
  const digits = $('wq-time');
  const bar = $('wq-progress');

  if (document.visibilityState === 'visible') startTick();

  const paint = () => {
    const remaining = Math.max(0, deadline - serverNow());
    const label = mmss(remaining);
    digits.textContent = label;
    digits.classList.toggle('warn', remaining <= 60_000 && remaining > 20_000);
    digits.classList.toggle('danger', remaining <= 20_000);
    bar.style.width = `${Math.min(100, (1 - remaining / Math.max(1, total)) * 100)}%`;
    announceRemaining(remaining, state.written.announcements);
    if (remaining <= 0) {
      clearInterval(state.written.timer);
      state.written.timer = null;
      autoSubmitWritten();
    }
  };
  paint();
  state.written.timer = setInterval(paint, 250);
}

function startAutosave(questionId) {
  if (state.written.autosave) clearInterval(state.written.autosave);
  state.written.autosave = setInterval(() => saveDraft(questionId), 5000);
}

async function saveDraft(questionId) {
  if (!state.written.dirty || state.written.submitting) return;
  if (!state.written.current || state.written.current.question.id !== questionId) return;
  const text = $('wq-answer').value;
  state.written.dirty = false;
  try {
    await candidateApi(session, `/written/${questionId}/draft`, { method: 'PUT', body: { text_answer: text } });
    $('wq-save').textContent = `Saved at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
  } catch (err) {
    state.written.dirty = true;
    if (err.status === 401) return lock('Session lost', 'We cannot verify your attempt. Please contact the administrator.');
    if (err.data?.expired) return autoSubmitWritten(true);
    $('wq-save').textContent = 'Autosave failed — will retry';
  }
}

async function submitWritten(explicit = true) {
  const current = state.written.current;
  if (!current || state.written.submitting) return;
  state.written.submitting = true;
  clearInterval(state.written.timer);
  state.written.timer = null;
  clearInterval(state.written.autosave);
  state.written.autosave = null;
  stopTick();
  $('wq-submit').disabled = true;
  $('wq-submit').textContent = explicit ? 'Submitting…' : 'Time is up — submitting…';

  const body = { text_answer: $('wq-answer').value };
  try {
    const res = await candidateApi(session, `/written/${current.question.id}/submit`, { method: 'POST', body });
    if (res.auto_submitted && explicit) toast('The timer had expired — your last autosaved answer was submitted.', 'error');
  } catch (err) {
    if (err.status === 401) {
      state.written.submitting = false;
      return lock('Session lost', 'We cannot verify your attempt. Please contact the administrator.');
    }
    toast(err.message, 'error');
    if (err.data?.closed) {
      // fall through to the picker
    } else {
      state.written.submitting = false;
      $('wq-submit').disabled = false;
      $('wq-submit').textContent = 'Submit answer';
      return;
    }
  }
  state.written.submitting = false;
  state.written.current = null;
  state.written.dirty = false;
  $('wq-submit').disabled = false;
  $('wq-submit').textContent = 'Submit answer';
  $('wq-answer').value = '';
  $('wq-progress').style.width = '0%';
  $('written-question').classList.add('hide');
  $('written-view').classList.remove('hide');
  if (explicit) toast('Answer submitted and locked.', 'success');
  try {
    const data = await candidateApi(session, '/written/index');
    renderIndex(data);
  } catch (err) {
    if (err.status === 401) return lock('Session lost', 'We cannot verify your attempt.');
    toast(err.message, 'error');
  }
}

function autoSubmitWritten(silent = false) {
  if (!state.written.current || state.written.submitting) return;
  if (!silent) toast('Time is up — submitting your answer automatically.', 'error');
  submitWritten(false);
}

async function finishTest() {
  if (state.finished) return;
  $('finish-confirm').disabled = true;
  $('finish-confirm').textContent = 'Submitting…';
  try {
    await flushEvents();
    await candidateApi(session, '/finish', { method: 'POST' });
    state.finished = true;
    stopMcqTimer();
    stopWrittenTimers();
    window.onbeforeunload = null;
    location.replace('finished.html');
  } catch (err) {
    $('finish-confirm').disabled = false;
    $('finish-confirm').textContent = 'Submit test';
    $('finish-modal').classList.remove('open');
    toast(err.message, 'error');
    if (err.status === 401) lock('Session lost', 'We cannot verify your attempt.');
  }
}

/* ------------------------------------------------------------------ */
/* Monitoring                                                          */
/* ------------------------------------------------------------------ */
function installMonitoring() {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      state.hiddenAt = Date.now();
      logEvent('tab_hidden');
      showWarning();
    } else {
      const away = state.hiddenAt ? Date.now() - state.hiddenAt : null;
      state.hiddenAt = null;
      logEvent('tab_visible', {}, away);
      if (document.fullscreenElement === null && document.fullscreenEnabled) {
        $('fullscreen-nudge').classList.remove('hide');
      }
    }
  });

  window.addEventListener('blur', () => {
    logEvent('window_blur');
    showWarning();
  });
  window.addEventListener('focus', () => logEvent('window_focus'));

  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && !state.finished) {
      logEvent('fullscreen_exit');
      showWarning();
      $('fullscreen-nudge').classList.remove('hide');
    } else {
      $('fullscreen-nudge').classList.add('hide');
    }
  });

  ['copy', 'cut'].forEach((type) => {
    document.addEventListener(type, (e) => {
      e.preventDefault();
      logEvent(`${type}_attempt`);
      showWarning();
    });
  });
  document.addEventListener('paste', (e) => {
    e.preventDefault();
    logEvent('paste_attempt');
    showWarning();
    toast('Pasting is disabled. Please type your answer.', 'error');
  });
  document.addEventListener('drop', (e) => {
    if (e.target.closest('textarea, input')) {
      e.preventDefault();
      logEvent('paste_attempt', { via: 'drop' });
    }
  });
  document.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    logEvent('context_menu');
  });

  document.addEventListener('keydown', (e) => {
    const key = String(e.key || '');
    const mod = e.ctrlKey || e.metaKey;
    const blockedCombo = mod && ['c', 'x', 'v', 'a', 'p', 's', 'u', 'r'].includes(key.toLowerCase());
    const blockedDev = mod && e.shiftKey && ['i', 'j', 'c'].includes(key.toLowerCase());
    if (blockedCombo || blockedDev || key === 'F12' || key === 'F5') {
      e.preventDefault();
      logEvent('blocked_shortcut', { key: key.length === 1 ? key.toLowerCase() : key, mod });
      if (['c', 'x', 'v'].includes(key.toLowerCase())) showWarning();
    }
  });
  document.addEventListener('keyup', (e) => {
    if (e.key === 'PrintScreen') {
      logEvent('print_screen_key');
      showWarning();
    }
  });

  // Never let a written answer be pasted in, even via the context menu.
  document.querySelectorAll('textarea, input').forEach((el) => {
    el.addEventListener('paste', (e) => e.preventDefault());
  });

  window.addEventListener('beforeunload', (e) => {
    if (!state.finished) {
      e.preventDefault();
      e.returnValue = '';
      flushEvents(true);
    }
  });
  window.addEventListener('pagehide', () => {
    if (!state.finished) logEvent('page_exit');
    flushEvents(true);
  });

  setInterval(() => flushEvents(), 3000);
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */
async function init() {
  installMonitoring();
  try {
    const res = await fetch(`${API_BASE}/api/time`, { cache: 'no-store' });
    const data = await res.json();
    state.offset = Number(data.now) - Date.now();
  } catch { state.offset = 0; }

  try {
    const instructions = await candidateApi(session, '/instructions');
    $('bar-title').textContent = instructions.test_name;
    state.violationPolicy = instructions.violation_policy || 'warn';
  } catch { /* the bar keeps its default label */ }

  try {
    const conn = await candidateApi(session, '/connect', { method: 'POST' });
    if (conn.locked) {
      return lock('Your exam was stopped', conn.reason === 'cancelled'
        ? 'This attempt was cancelled by the administrator. Please contact them.'
        : 'Your exam was stopped because the page was refreshed. Please contact the administrator.');
    }
    if (conn.closed) {
      state.finished = true;
      return location.replace('finished.html');
    }
  } catch (err) {
    return lock('We cannot start your exam', err.message);
  }

  setInterval(async () => {
    if (state.locked || state.finished) return;
    try {
      const res = await candidateApi(session, '/heartbeat', { method: 'POST' });
      setConnection(true);
      if (['cancelled', 'blocked_refresh', 'submitted', 'expired'].includes(res.status)) {
        lock('Your exam was stopped', 'This attempt is no longer active. Please contact the administrator.');
      }
    } catch {
      setConnection(false);
    }
  }, 10_000);

  try {
    const data = await candidateApi(session, '/mcq/current');
    $('exam-shell').classList.add('ready');
    if (data.done) return showWritten();
    $('mcq-view').classList.remove('hide');
    renderMcq(data);
  } catch (err) {
    if (err.status === 401) return lock('Session lost', 'We cannot verify your attempt. Please contact the administrator.');
    if (err.status === 409) return lock('Your exam was stopped', 'This attempt is no longer active. Please contact the administrator.');
    lock('We cannot load your exam', err.message);
  }
}

/* Wire controls */
$('mcq-confirm').addEventListener('click', confirmMcq);
$('wq-submit').addEventListener('click', () => submitWritten(true));

$('wq-back').addEventListener('click', () => {
  if (state.written.submitting) return;
  clearInterval(state.written.timer);
  state.written.timer = null;
  clearInterval(state.written.autosave);
  state.written.autosave = null;
  stopTick();
  state.written.current = null;
  $('written-question').classList.add('hide');
  $('written-view').classList.remove('hide');
  $('bar-sub').textContent = 'Sections B & C';
  showWritten();
});

$('wq-answer').addEventListener('input', () => {
  const answer = $('wq-answer');
  const maxWords = Number(answer.dataset.maxWords) || 0;
  if (maxWords && wordCount(answer.value) > maxWords) {
    answer.value = answer.value.trim().split(/\s+/u).slice(0, maxWords).join(' ');
    toast(`This answer is limited to ${maxWords} words.`, 'error');
  }
  state.written.dirty = true;
  $('wq-meta').textContent = maxWords ? `${wordCount(answer.value)} / ${maxWords} words maximum` : `${wordCount(answer.value)} words`;
  $('wq-save').textContent = 'Unsaved changes…';
});

document.addEventListener('keydown', (e) => {
  if (state.locked || state.finished) return;
  if (e.target.matches('textarea, input')) return;
  if ($('mcq-view').classList.contains('hide')) return;
  const key = String(e.key || '').toUpperCase();
  const index = /^[1-4]$/.test(key) ? Number(key) - 1 : ['A', 'B', 'C', 'D'].indexOf(key);
  if (index >= 0) {
    const option = $('mcq-options').querySelectorAll('.option')[index];
    if (option) { e.preventDefault(); selectOption(option); }
  }
  if (key === 'ENTER' && !$('mcq-confirm').disabled) {
    e.preventDefault();
    confirmMcq();
  }
});

$('finish-btn').addEventListener('click', () => {
  const data = state.written.index;
  if (!data) return;
  const essays = data.sections.find((s) => s.type === 'essay');
  const text = essays && essays.opened_count < Number(essays.choose_n || 0)
    ? `You have opened ${essays.opened_count} of ${essays.choose_n} allowed essay questions. The unused essays will score zero. Submit the whole test now?`
    : 'Once you submit, you cannot return to any question. Submit the whole test now?';
  $('finish-text').textContent = text;
  $('finish-modal').classList.add('open');
});
$('finish-cancel').addEventListener('click', () => $('finish-modal').classList.remove('open'));
$('finish-banner-btn').addEventListener('click', () => $('finish-btn').click());
$('finish-confirm').addEventListener('click', finishTest);
$('finish-modal').addEventListener('click', (e) => {
  if (e.target === $('finish-modal')) $('finish-modal').classList.remove('open');
});
$('fullscreen-return').addEventListener('click', async () => {
  try { await document.documentElement.requestFullscreen(); } catch { /* ignored */ }
  $('fullscreen-nudge').classList.add('hide');
});

init();
