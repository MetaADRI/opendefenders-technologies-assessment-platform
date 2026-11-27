import { adminApi, escapeHtml, formatDate, toast } from '../api.js';
import { initAdminPage, statusBadge } from '../admin-shared.js';
import { icon } from '../icons.js';

await initAdminPage('attempts');

const id = new URLSearchParams(location.search).get('id');
if (!id) {
  location.replace('attempts.html');
  throw new Error('Missing attempt id');
}

const $ = (elId) => document.getElementById(elId);
const state = { data: null };

const EVENT_LABELS = {
  tab_hidden: 'Switched away from the exam tab',
  tab_visible: 'Returned to the exam tab',
  window_blur: 'Window lost focus',
  window_focus: 'Window regained focus',
  fullscreen_exit: 'Left fullscreen',
  copy_attempt: 'Tried to copy',
  cut_attempt: 'Tried to cut',
  paste_attempt: 'Tried to paste',
  context_menu: 'Opened the right-click menu',
  blocked_shortcut: 'Blocked keyboard shortcut',
  print_screen_key: 'Pressed Print Screen',
  page_reload_detected: 'Page refreshed — exam locked',
  page_exit: 'Left the exam page',
  heartbeat_gap: 'Heartbeat gap (over 30s)',
  devtools_suspected: 'Developer tools suspected (unreliable)',
  question_served: 'Question served',
  question_answered: 'Question answered',
  question_expired: 'Question expired / auto-submitted',
};

const SEVERE = new Set(['tab_hidden', 'window_blur', 'fullscreen_exit', 'copy_attempt', 'cut_attempt',
  'paste_attempt', 'context_menu', 'blocked_shortcut', 'print_screen_key', 'page_reload_detected', 'heartbeat_gap']);

function secsBetween(a, b) {
  if (!a || !b) return null;
  return Math.max(0, Math.round((new Date(b) - new Date(a)) / 1000));
}

function fmtDuration(seconds) {
  if (seconds == null) return '—';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m ? `${m}m ${s}s` : `${s}s`;
}

function metaText(meta) {
  if (!meta || !Object.keys(meta).length) return '';
  try { return JSON.stringify(meta); } catch { return ''; }
}

function render() {
  const { attempt: a, sections, questions, events, rewrite, section_scores } = state.data;
  const maxMarks = a.max_marks != null
    ? Number(a.max_marks)
    : questions.reduce((sum, q) => sum + Number(q.effective_marks || 0), 0);
  const percentage = a.percentage != null ? Number(a.percentage)
    : (maxMarks && a.total_score != null ? Math.round((Number(a.total_score) / maxMarks) * 100) : null);

  $('candidate-name').textContent = a.full_name;
  $('status-row').innerHTML = statusBadge(a.status);
  $('test-badge').textContent = a.test_name;
  $('attempt-meta').textContent = `Reference ${a.id}`;
  document.title = `${a.full_name} · AssessHub admin`;

  $('candidate-details').innerHTML = [
    ['Email', a.email || '—'], ['Organisation', a.organisation || '—'], ['Country', a.country || '—'],
    ['Phone', a.phone || '—'], ['Job title', a.job_title || '—'], ['IP address', a.ip || '—'],
    ['Browser', a.user_agent || '—'], ['Requested', formatDate(a.requested_at)],
    ['Account', a.candidate_email || (a.candidate_id ? a.candidate_id : 'Not linked')],
  ].map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd class="small">${escapeHtml(v)}</dd>`).join('');

  $('timing-details').innerHTML = [
    ['Started', a.started_at ? formatDate(a.started_at) : '—'],
    ['Finished', a.finished_at ? formatDate(a.finished_at) : '—'],
    ['Duration', fmtDuration(secsBetween(a.started_at, a.finished_at))],
    ['Consent recorded', a.consent_at ? formatDate(a.consent_at) : '—'],
    ['Section scores', (section_scores || []).map((s) => `${s.code}: ${s.score}/${s.max}`).join(' · ') || '—'],
    ['MCQ score', a.mcq_score == null ? '—' : Number(a.mcq_score)],
    ['Written score', a.written_score == null ? 'Not marked' : Number(a.written_score)],
    ['Total', a.total_score == null ? '—' : `${Number(a.total_score)} / ${maxMarks}${percentage != null ? ` (${percentage}%)` : ''}`],
    ['Grade', a.grade || '—'],
    ['Percentage', percentage == null ? '—' : `${Number(percentage).toFixed(2)}%`],
    ['Results released', a.results_released ? 'Yes' : 'No'],
    ['Released at', formatDate(a.released_at)],
    ['Link method', a.link_method || '—'],
  ].map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd class="small">${escapeHtml(v)}</dd>`).join('');

  renderActions(a, rewrite);
  renderNotice(a, rewrite);
  renderRelease(a);
  renderAccount(a);
  renderReviews(state.data.review_requests || []);
  renderTimeline(events);
  renderAnswers(sections, questions);
}

function renderActions(a, rewrite) {
  const actions = [];
  if (['blocked_refresh', 'cancelled', 'expired', 'submitted'].includes(a.status) && !rewrite) {
    actions.push('<button class="btn sm" type="button" data-action="rewrite">Allow rewrite</button>');
  }
  if (['requested', 'approved', 'details_done', 'ready', 'in_progress', 'blocked_refresh'].includes(a.status)) {
    actions.push('<button class="btn sm ghost" type="button" data-action="cancel">Cancel attempt</button>');
  }
  actions.push('<button class="btn sm danger" type="button" data-action="delete">Delete</button>');
  $('actions').innerHTML = actions.join('');
}

function renderRelease(a) {
  const badge = $('release-badge');
  badge.textContent = a.results_released ? 'Released' : 'Not released';
  badge.className = `badge ${a.results_released ? 'green' : 'grey'}`;
  $('release-remarks').value = a.release_remarks || '';
  $('release-btn').textContent = a.results_released ? 'Withdraw results' : 'Release results';
}

function renderAccount(a) {
  $('account-details').innerHTML = [
    ['Linked', a.candidate_id ? 'Yes' : 'No'],
    ['Candidate email', a.candidate_email || '—'],
    ['Candidate ID', a.candidate_id || '—'],
    ['Linked at', formatDate(a.linked_at)],
    ['Method', a.link_method || '—'],
  ].map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd class="small mono">${escapeHtml(v)}</dd>`).join('');
  $('link-candidate-id').value = '';
}

function renderReviews(requests) {
  $('review-count').textContent = String(requests.length);
  $('review-requests').innerHTML = requests.length ? requests.map((r) => `
    <article class="review-item">
      <div class="row" style="justify-content:space-between;gap:.5rem">
        <strong>${r.question_number ? `Question ${r.question_number}` : 'Whole result'}</strong>
        <span class="badge ${r.status === 'open' ? 'amber' : 'green'}">${escapeHtml(r.status)}</span>
      </div>
      <p class="small">${escapeHtml(r.message)}</p>
      ${r.question_prompt ? `<p class="tiny muted">${escapeHtml(r.question_prompt)}</p>` : ''}
      <p class="tiny muted">${formatDate(r.created_at)}</p>
      <div class="field"><label for="review-response-${escapeHtml(r.id)}">Response to candidate</label><textarea id="review-response-${escapeHtml(r.id)}" rows="2" maxlength="4000" data-review-response="${escapeHtml(r.id)}">${escapeHtml(r.response || '')}</textarea></div>
      <div class="btn-row">
        <button class="btn sm" type="button" data-review-resolve="${escapeHtml(r.id)}" data-review-status="resolved">Mark resolved</button>
        <button class="btn ghost sm" type="button" data-review-resolve="${escapeHtml(r.id)}" data-review-status="rejected">Reject request</button>
      </div>
    </article>`).join('') : '<div class="empty-sm">No review requests for this attempt.</div>';
}

function renderNotice(a, rewrite) {
  const parts = [];
  if (a.status === 'blocked_refresh') {
    parts.push('<div class="banner-flash" style="border-color:color-mix(in srgb, var(--red) 40%, transparent);background:color-mix(in srgb, var(--red) 10%, transparent)"><strong>Refreshed, exam locked.</strong><span>Review the log below before allowing a rewrite.</span></div>');
  }
  if (rewrite) {
    parts.push(`<div class="banner-flash"><strong>A rewrite exists.</strong><span><a href="attempt-detail.html?id=${rewrite.id}" style="text-decoration:underline">Open the rewrite attempt</a> (${escapeHtml(rewrite.status)}).</span></div>`);
  }
  if (a.admin_note) parts.push(`<div class="banner-flash"><strong>Admin note.</strong><span>${escapeHtml(a.admin_note)}</span></div>`);
  $('notice').innerHTML = parts.join('');
}

function renderTimeline(events) {
  const severeCount = events.filter((e) => SEVERE.has(e.type)).length;
  $('event-summary').textContent = `${events.length} events · ${severeCount} flagged`;
  if (!events.length) {
    $('timeline').innerHTML = '<li>No monitoring events recorded.</li>';
    return;
  }
  $('timeline').innerHTML = events.map((e) => {
    const meta = metaText(e.meta);
    const duration = e.duration_ms ? ` · ${fmtDuration(Math.round(e.duration_ms / 1000))}` : '';
    return `<li class="${SEVERE.has(e.type) ? 'severe' : ''}">
      <strong>${escapeHtml(EVENT_LABELS[e.type] || e.type)}</strong>
      <span class="when">${formatDate(e.occurred_at)}${duration}</span>
      ${meta && meta !== '{}' ? `<div class="tiny muted mono">${escapeHtml(meta)}</div>` : ''}
    </li>`;
  }).join('');
}

function renderAnswers(sections, questions) {
  if (!questions.length) {
    $('answers').innerHTML = '<div class="empty-sm">This test has no questions.</div>';
    return;
  }
  const host = document.createElement('div');
  sections.forEach((section) => {
    const qs = questions.filter((q) => q.section_code === section.code);
    if (!qs.length) return;
    const heading = document.createElement('h3');
    heading.style.margin = '1.2rem 0 .6rem';
    heading.innerHTML = `Section ${escapeHtml(section.code)} — ${escapeHtml(section.title)} <span class="badge grey">${escapeHtml(section.type)}</span>`;
    host.appendChild(heading);

    qs.forEach((q) => {
      const block = document.createElement('article');
      const answered = q.answer_id || q.text_answer;
      let klass = 'answer-block';
      if (q.type === 'mcq') {
        if (answered) {
          const correct = q.options.find((o) => o.id === q.option_id)?.is_correct;
          klass += correct ? ' correct' : ' wrong';
        }
      } else if (q.score != null) {
        klass += ' correct';
      }
      block.className = klass;

      const timeUsed = q.served_at ? secsBetween(q.served_at, q.submitted_at || q.deadline_at) : null;
      const optionsHtml = q.options.length
        ? `<ul class="option-list">${q.options.map((o) => `<li class="${o.is_correct ? 'correct' : ''} ${o.id === q.option_id ? 'chosen' : ''}">
             ${escapeHtml(o.label)}. ${escapeHtml(o.text)}${o.is_correct ? ` ${icon('check')} correct` : ''}${o.id === q.option_id ? ` ${icon('arrow-left')} chosen` : ''}
           </li>`).join('')}</ul>`
        : '';

      let answerHtml = '';
      if (q.type === 'mcq') {
        answerHtml = answered
          ? `<div class="small">Chosen: <strong>${escapeHtml(q.chosen_label || '—')}</strong> ${escapeHtml(q.chosen_text || '')}</div>`
          : '<div class="small muted">No answer — expired or not reached.</div>';
      } else {
        answerHtml = q.text_answer
          ? `<div class="answer-text">${escapeHtml(q.text_answer)}</div>
             <div class="tiny muted" style="margin-top:.35rem">${String(q.text_answer).trim() ? String(q.text_answer).trim().split(/\s+/).length : 0} words${q.auto_submitted ? ' · auto-submitted' : ''}</div>`
          : '<div class="small muted">No answer submitted.</div>';
      }

      const markPanel = q.type !== 'mcq' && q.answer_id ? `
        <div class="mark-row">
          <div class="field">
            <label>Score (0–${q.effective_marks})</label>
            <input type="number" min="0" max="${q.effective_marks}" step="0.5" value="${q.score ?? ''}" data-score="${q.answer_id}">
          </div>
          <div class="field comment">
            <label>Comment (optional)</label>
            <input type="text" maxlength="4000" value="${escapeHtml(q.marker_comment || '')}" data-comment="${q.answer_id}">
          </div>
          <button class="btn sm" type="button" data-mark="${q.answer_id}" data-max="${q.effective_marks}">Save mark</button>
        </div>` : q.type !== 'mcq' ? '<p class="tiny muted" style="margin:.5rem 0 0">Nothing to mark — no answer was submitted.</p>' : '';

      block.innerHTML = `
        <div class="q-head">
          <span class="badge grey">Q${q.number}</span>
          <span>${escapeHtml(section.type)}</span>
          <span>${q.effective_marks} marks</span>
          <span class="badge ${q.attempt_question_status === 'expired' ? 'red' : q.attempt_question_status === 'answered' ? 'green' : 'grey'}">${escapeHtml(q.attempt_question_status || 'not opened')}</span>
          ${timeUsed != null ? `<span>· ${fmtDuration(timeUsed)} used</span>` : ''}
          ${q.auto_submitted ? '<span class="badge amber">Auto-submitted</span>' : ''}
          ${q.type === 'mcq' && q.score != null ? `<span class="badge green">${Number(q.score)} scored</span>` : ''}
          ${q.type !== 'mcq' && q.score != null ? `<span class="badge green">${Number(q.score)} / ${q.effective_marks}</span>` : ''}
        </div>
        <div class="q-text">${escapeHtml(q.prompt)}</div>
        ${optionsHtml}
        ${answerHtml}
        ${q.model_answer ? `<details style="margin-top:.5rem"><summary class="tiny muted">Model answer (admin only)</summary><div class="small" style="margin-top:.35rem">${escapeHtml(q.model_answer)}</div></details>` : ''}
        ${markPanel}`;
      host.appendChild(block);
    });
  });
  $('answers').innerHTML = '';
  $('answers').appendChild(host);
}

async function load() {
  try {
    const data = await adminApi(`/admin/attempts/${id}`);
    state.data = data;
    render();
  } catch (err) {
    $('candidate-name').textContent = 'Attempt not found';
    $('attempt-meta').textContent = err.message;
    $('answers').innerHTML = '';
  }
}

$('answers').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-mark]');
  if (!btn) return;
  const answerId = btn.dataset.mark;
  const max = Number(btn.dataset.max);
  const scoreInput = document.querySelector(`[data-score="${answerId}"]`);
  const commentInput = document.querySelector(`[data-comment="${answerId}"]`);
  const score = Number(scoreInput.value);
  if (scoreInput.value === '' || Number.isNaN(score) || score < 0 || score > max) {
    return toast(`Enter a score between 0 and ${max}.`, 'error');
  }
  btn.disabled = true;
  try {
    const res = await adminApi(`/admin/answers/${answerId}/mark`, {
      method: 'PUT', body: { score, comment: commentInput.value },
    });
    toast(`Marked. Written total ${res.totals.written ?? 0}, overall ${res.totals.total}.`, 'success');
    await load();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

$('actions').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  try {
    if (action === 'rewrite') {
      if (!confirm('Create a new approved attempt for this candidate? Their existing token will work on the new attempt.')) return;
      const res = await adminApi(`/admin/attempts/${id}/allow-rewrite`, { method: 'POST' });
      toast('Rewrite created. The candidate will be moved on automatically.', 'success');
      location.href = `attempt-detail.html?id=${res.attempt.id}`;
    }
    if (action === 'cancel') {
      if (!confirm('Cancel this attempt? The candidate will be locked out.')) return;
      await adminApi(`/admin/attempts/${id}/cancel`, { method: 'POST' });
      toast('Attempt cancelled.', 'success');
      await load();
    }
    if (action === 'delete') {
      if (!confirm('Delete this attempt and all its answers, events and scores? This cannot be undone.')) return;
      await adminApi(`/admin/attempts/${id}`, { method: 'DELETE' });
      location.replace('attempts.html');
    }
  } catch (err) {
    toast(err.message, 'error');
  }
});

$('release-btn').addEventListener('click', async () => {
  const released = !state.data.attempt.results_released;
  if (released && !confirm('Release this result to the candidate? They will be able to view and print the report.')) return;
  const btn = $('release-btn');
  btn.disabled = true;
  try {
    await adminApi(`/admin/attempts/${id}/release`, {
      method: 'POST',
      body: { released, remarks: $('release-remarks').value },
    });
    toast(released ? 'Results released to this candidate.' : 'Results withdrawn.', 'success');
    await load();
  } catch (err) {
    toast(err.message, 'error');
  } finally { btn.disabled = false; }
});

$('link-candidate').addEventListener('click', async () => {
  const candidateId = $('link-candidate-id').value.trim();
  if (!candidateId) return toast('Enter a candidate ID from the Candidates page.', 'error');
  if (!confirm('Link this attempt to that candidate account?')) return;
  try {
    await adminApi(`/admin/attempts/${id}/link`, { method: 'POST', body: { candidate_id: candidateId } });
    toast('Account linked.', 'success');
    await load();
  } catch (err) { toast(err.message, 'error'); }
});

$('claim-code-btn').addEventListener('click', async () => {
  const email = state.data?.attempt?.email;
  if (!email) return toast('This attempt has no email address.', 'error');
  if (!confirm(`Issue a one-time claim code for ${email}? Give it to the candidate after they enter this email on the login page.`)) return;
  try {
    const data = await adminApi('/admin/attempt-claim-code', { method: 'POST', body: { email } });
    window.prompt(`Code for ${data.email}. Expires in ${data.expires_in_minutes} minutes and is shown only once:`, data.code);
  } catch (err) { toast(err.message, 'error'); }
});

$('review-requests').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-review-resolve]');
  if (!btn) return;
  const requestId = btn.dataset.reviewResolve;
  const response = document.querySelector(`[data-review-response="${requestId}"]`)?.value || '';
  btn.disabled = true;
  try {
    await adminApi(`/admin/review-requests/${requestId}/resolve`, {
      method: 'POST', body: { status: btn.dataset.reviewStatus, response },
    });
    toast('Review request updated.', 'success');
    await load();
  } catch (err) { toast(err.message, 'error'); } finally { btn.disabled = false; }
});

$('refresh-btn').addEventListener('click', load);

load();
