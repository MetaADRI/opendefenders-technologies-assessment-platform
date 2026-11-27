import { accountApi, clearCandidateSession, escapeHtml, formatDate, requireCandidateSession } from '../api.js';

requireCandidateSession();
const id = new URLSearchParams(location.search).get('attempt');
const host = document.getElementById('report-card');

if (!id) {
  location.replace('dashboard.html');
} else {
  try {
    const data = await accountApi(`/attempts/${encodeURIComponent(id)}/result`);
    const a = data.attempt;
    const pct = a.percentage === null ? '—' : `${Number(a.percentage).toFixed(2)}%`;
    host.innerHTML = `
      <div class="report-head">
        <div class="report-brand"><img src="assets/img/brand-mark.png" alt=""><div><strong>OpenDefenders Technologies</strong><span>Assessment result report</span></div></div>
        <div class="report-meta"><div>Reference <span class="mono">${escapeHtml(a.id.slice(0, 8))}…</span></div><div>Released ${formatDate(a.released_at)}</div></div>
      </div>
      <h1>${escapeHtml(a.test_name)}</h1>
      <dl class="kv report-summary">
        <dt>Candidate</dt><dd>${escapeHtml(a.candidate_name)}</dd>
        <dt>Submitted</dt><dd>${formatDate(a.finished_at)}</dd>
        <dt>Total score</dt><dd><strong>${escapeHtml(a.total_score ?? '—')} / ${escapeHtml(a.max_marks ?? '—')}</strong></dd>
        <dt>Percentage</dt><dd><strong>${pct}</strong></dd>
        <dt>Grade</dt><dd><strong>${escapeHtml(a.grade || '—')}</strong></dd>
      </dl>
      ${a.remarks ? `<section class="report-remarks"><h2>Administrator remarks</h2><p>${escapeHtml(a.remarks).replace(/\n/g, '<br>')}</p></section>` : ''}
      <section class="report-questions">
        <h2>Question breakdown</h2>
        <div class="table-wrap">
          <table>
            <thead><tr><th>#</th><th>Section</th><th>Question</th><th>Your answer</th><th>Marks</th><th>Feedback</th>${data.show_answer_keys ? '<th>Correct answer</th>' : ''}</tr></thead>
            <tbody>${data.questions.map((q) => `
              <tr>
                <td>${q.number}</td>
                <td>${escapeHtml(q.section_code)}</td>
                <td>${escapeHtml(q.prompt)}</td>
                <td>${escapeHtml(q.submitted_answer || '—')}</td>
                <td>${escapeHtml(q.earned_marks)} / ${escapeHtml(q.max_marks)}</td>
                <td>${escapeHtml(q.feedback || '—')}</td>
                ${data.show_answer_keys ? `<td>${escapeHtml(q.answer_key?.text || q.answer_key?.label || '—')}</td>` : ''}
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </section>
      <section class="review-form no-print">
        <h2>Request a grade review</h2>
        <p class="small muted">Select a question or request a whole-result review. The administrator sees the request on this attempt.</p>
        <form id="review-form" class="auth-form">
          <div class="field"><label for="review-question">Question</label><select id="review-question"><option value="">Whole result</option>${data.questions.map((q) => `<option value="${escapeHtml(q.id)}">${q.number} · ${escapeHtml(q.section_code)} · ${escapeHtml(q.prompt.slice(0, 80))}</option>`).join('')}</select></div>
          <div class="field"><label for="review-message">What should be reviewed?</label><textarea id="review-message" rows="3" minlength="3" maxlength="2000" required></textarea></div>
          <button class="btn sm" type="submit">Submit request</button>
        </form>
        <p class="small muted" id="review-status" role="status"></p>
        <div class="review-list" id="review-list"><div class="empty-sm">Loading review requests…</div></div>
      </section>
      <p class="small muted no-print">This report was generated from the released result. Contact the administrator if any detail appears incorrect.</p>`;

    const summary = [
      'OpenDefenders Technologies — assessment result summary',
      `Assessment: ${a.test_name}`,
      `Candidate: ${a.candidate_name}`,
      `Reference: ${a.id}`,
      `Final score: ${a.total_score ?? '—'} / ${a.max_marks ?? '—'}`,
      `Percentage: ${pct}`,
      `Grade: ${a.grade || '—'}`,
      `Released: ${formatDate(a.released_at)}`,
    ].join('\n');

    document.getElementById('download-summary').addEventListener('click', () => {
      const blob = new Blob([summary], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `result-summary-${a.id.slice(0, 8)}.txt`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    async function loadReviews() {
      const hostList = document.getElementById('review-list');
      try {
        const reviews = await accountApi(`/attempts/${encodeURIComponent(id)}/review-requests`);
        hostList.innerHTML = reviews.requests.length ? reviews.requests.map((r) => `
          <div class="review-item">
            <div class="row" style="justify-content:space-between;gap:.5rem"><strong>${r.question_number ? `Question ${r.question_number}` : 'Whole result'}</strong><span class="badge ${r.status === 'open' ? 'amber' : 'green'}">${escapeHtml(r.status)}</span></div>
            <p class="small">${escapeHtml(r.message)}</p>
            ${r.response ? `<p class="small muted">Admin response: ${escapeHtml(r.response)}</p>` : ''}
            <p class="tiny muted">${formatDate(r.created_at)}</p>
          </div>`).join('') : '<div class="empty-sm">No review requests yet.</div>';
      } catch (err) {
        hostList.innerHTML = `<div class="field-error">${escapeHtml(err.message)}</div>`;
      }
    }

    document.getElementById('review-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const status = document.getElementById('review-status');
      const questionId = document.getElementById('review-question').value;
      const message = document.getElementById('review-message').value;
      status.textContent = 'Sending request…';
      try {
        await accountApi(`/attempts/${encodeURIComponent(id)}/review-requests`, {
          method: 'POST',
          body: { question_id: questionId || undefined, message },
        });
        e.target.reset();
        status.textContent = 'Request submitted. The administrator will review it.';
        await loadReviews();
      } catch (err) {
        status.textContent = err.message;
      }
    });

    await loadReviews();
  } catch (err) {
    if (err.status === 401) {
      clearCandidateSession();
      location.replace('account/login.html');
    } else if (err.status === 403) {
      host.innerHTML = '<div class="empty-sm">This result has not been released yet. You will see it here when the administrator releases it.</div>';
    } else {
      host.innerHTML = `<div class="field-error">${escapeHtml(err.message)}</div>`;
    }
  }
}

document.getElementById('print').addEventListener('click', () => window.print());
