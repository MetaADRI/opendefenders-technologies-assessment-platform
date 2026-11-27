import { adminApi, escapeHtml, formatDate, toast } from '../api.js';
import { initAdminPage } from '../admin-shared.js';

await initAdminPage('tests');

const testsEl = document.getElementById('tests');
const modal = document.getElementById('new-test-modal');
const form = document.getElementById('new-test-form');
const errorEl = document.getElementById('new-test-error');

const typeName = { mcq: 'MCQ', short: 'Short', essay: 'Essay' };

function statusBadge(status) {
  if (status === 'published') return '<span class="badge green"><span class="dot"></span>Published</span>';
  if (status === 'archived') return '<span class="badge grey">Archived</span>';
  return '<span class="badge amber"><span class="dot"></span>Draft</span>';
}

function render(tests) {
  if (!tests.length) {
    testsEl.innerHTML = '<div class="empty" style="grid-column:1/-1"><p class="mb-0"><strong>No tests yet.</strong><br>Create your first draft to get started.</p></div>';
    return;
  }
  testsEl.innerHTML = tests.map((t) => {
    const sections = (t.sections || []).map((s) =>
      `<span class="badge grey">${escapeHtml(s.code)} · ${typeName[s.type] || s.type} · ${s.question_count}q${s.choose_n ? ` · choose ${s.choose_n}` : ''}</span>`).join('');
    return `<article class="card flat test-card">
      <div class="row between" style="align-items:flex-start">
        <div>
          <h3>${escapeHtml(t.name)}</h3>
          <div class="row-sub">Created ${formatDate(t.created_at, false)} · ${Number(t.attempt_count)} attempts</div>
        </div>
        ${statusBadge(t.status)}
      </div>
      <p class="small muted" style="margin:.6rem 0 0">${escapeHtml(t.description || 'No description yet.')}</p>
      <div class="sections-list">${sections || '<span class="badge grey">No sections</span>'}</div>
      <div class="row between">
        <span class="small muted">${Number(t.question_count)} questions · up to ${t.max_duration_minutes} min</span>
      </div>
      <div class="actions" style="margin-top:.9rem">
        <a class="btn sm" href="test-edit.html?id=${t.id}">Edit test</a>
        ${t.status !== 'archived' ? `<button class="btn sm secondary" type="button" data-publish="${t.id}" data-next="${t.status === 'published' ? 'false' : 'true'}">${t.status === 'published' ? 'Unpublish' : 'Publish'}</button>` : ''}
        <button class="btn sm ghost" type="button" data-duplicate="${t.id}">Duplicate</button>
        ${t.status !== 'archived' ? `<button class="btn sm ghost" type="button" data-archive="${t.id}">Archive</button>` : ''}
      </div>
    </article>`;
  }).join('');
}

async function load() {
  try {
    const data = await adminApi('/admin/tests');
    render(data.tests || []);
  } catch (err) {
    testsEl.innerHTML = `<div class="empty" style="grid-column:1/-1">${escapeHtml(err.message)}</div>`;
  }
}

testsEl.addEventListener('click', async (e) => {
  const publishBtn = e.target.closest('[data-publish]');
  const dupBtn = e.target.closest('[data-duplicate]');
  const archiveBtn = e.target.closest('[data-archive]');
  try {
    if (archiveBtn) {
      if (!confirm('Archive this test? It disappears from the candidate list and cannot be edited.')) return;
      await adminApi(`/admin/tests/${archiveBtn.dataset.archive}/archive`, { method: 'POST' });
      toast('Test archived.', 'success');
      await load();
      return;
    }
    if (publishBtn) {
      const wantPublished = publishBtn.dataset.next === 'true';
      if (wantPublished && !confirm('Publish this test? Candidates will be able to request access.')) return;
      publishBtn.disabled = true;
      await adminApi(`/admin/tests/${publishBtn.dataset.publish}/publish`, {
        method: 'POST', body: { published: wantPublished },
      });
      toast(wantPublished ? 'Test published — candidates can now see it.' : 'Test moved back to draft.', 'success');
      await load();
    }
    if (dupBtn) {
      dupBtn.disabled = true;
      const data = await adminApi(`/admin/tests/${dupBtn.dataset.duplicate}/duplicate`, { method: 'POST' });
      toast('Test duplicated as a draft.', 'success');
      location.href = `test-edit.html?id=${data.test.id}`;
    }
  } catch (err) {
    toast(err.message, 'error');
    load();
  }
});

function openModal() {
  form.reset();
  errorEl.classList.add('hide');
  modal.classList.add('open');
  document.getElementById('test-name').focus();
}
function closeModal() {
  modal.classList.remove('open');
}
document.getElementById('new-test-btn').addEventListener('click', openModal);
document.getElementById('new-test-close').addEventListener('click', closeModal);
document.getElementById('new-test-cancel').addEventListener('click', closeModal);
modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = document.getElementById('test-name').value.trim();
  if (name.length < 2) {
    errorEl.textContent = 'Give the test a name.';
    errorEl.classList.remove('hide');
    return;
  }
  try {
    const data = await adminApi('/admin/tests', {
      method: 'POST',
      body: { name, description: document.getElementById('test-description').value.trim() },
    });
    location.href = `test-edit.html?id=${data.test.id}`;
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.classList.remove('hide');
  }
});

load();
