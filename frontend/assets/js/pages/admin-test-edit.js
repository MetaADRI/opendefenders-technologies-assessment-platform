import { adminApi, escapeHtml, formatDate, toast } from '../api.js';
import { initAdminPage } from '../admin-shared.js';
import { icon } from '../icons.js';

await initAdminPage('tests');

const testId = new URLSearchParams(location.search).get('id');
if (!testId) location.replace('tests.html');

const $ = (id) => document.getElementById(id);
const state = { test: null, sections: [], questions: [], editingQuestionId: null, previewOk: false };

const TYPE_NAMES = { mcq: 'Multiple choice', short: 'Short answer', essay: 'Essay' };

function computeMaxDuration(sections) {
  const configuredLimit = Number(state.test?.settings?.overall_duration_minutes);
  if (configuredLimit > 0) return configuredLimit;
  return Math.round(sections.reduce((sum, s) => {
    const count = Number(s.question_count) || 0;
    const chosen = s.choose_n == null ? count : Math.min(count, Number(s.choose_n) || 0);
    return sum + chosen * (Number(s.time_per_question_sec) || 0);
  }, 0) / 60);
}

function totalMarks() {
  return state.sections.reduce((sum, section) => {
    const questionMarks = state.questions
      .filter((question) => question.section_id === section.id)
      .map((question) => Number(question.effective_marks) || 0)
      .sort((a, b) => b - a);
    const selected = section.choose_n == null ? questionMarks.length : Math.min(questionMarks.length, Number(section.choose_n) || 0);
    return sum + questionMarks.slice(0, selected).reduce((sectionTotal, marks) => sectionTotal + marks, 0);
  }, 0);
}

/* ------------------------------------------------------------------ */
/* Load & header                                                       */
/* ------------------------------------------------------------------ */
async function load() {
  try {
    const [testData, questionData] = await Promise.all([
      adminApi(`/admin/tests/${testId}`),
      adminApi(`/admin/tests/${testId}/questions`),
    ]);
    state.test = testData.test;
    state.sections = testData.sections;
    state.questions = questionData.questions || [];
    renderHeader(testData.max_duration_minutes);
    fillSettings();
    renderSections();
    renderQuestions();
  } catch (err) {
    $('test-title').textContent = 'Test not found';
    $('test-meta').textContent = err.message;
  }
}

function renderHeader(maxDuration) {
  const t = state.test;
  $('test-title').textContent = t.name;
  document.title = `${t.name} · AssessHub admin`;
  $('test-meta').textContent = `${state.questions.length} questions · ${totalMarks()} marks · created ${formatDate(t.created_at, false)} · max ${maxDuration ?? computeMaxDuration(state.sections)} min`;
  $('status-row').innerHTML = t.status === 'published'
    ? '<span class="badge green"><span class="dot"></span>Published</span>'
    : t.status === 'archived' ? '<span class="badge grey">Archived</span>'
      : '<span class="badge amber"><span class="dot"></span>Draft</span>';
  const btn = $('publish-btn');
  btn.textContent = t.status === 'published' ? 'Unpublish' : 'Publish';
  btn.dataset.next = t.status === 'published' ? 'false' : 'true';
  $('attempts-link').href = `attempts.html?test_id=${t.id}`;
  $('max-duration').textContent = `${maxDuration ?? computeMaxDuration(state.sections)} minutes`;
}

function fillSettings() {
  const t = state.test;
  const settings = t.settings || {};
  $('f-name').value = t.name;
  $('f-description').value = t.description || '';
  $('f-instructions').value = t.instructions_md || '';
  $('f-policy').value = settings.violation_policy || 'warn';
  $('f-limit').value = settings.violation_limit ?? 5;
  $('f-shuffle').checked = !!settings.shuffle_options;
  $('f-answer-keys').checked = settings.show_answer_keys === true || settings.show_answer_keys === 'true';
}

$('publish-btn').addEventListener('click', async () => {
  const btn = $('publish-btn');
  try {
    btn.disabled = true;
    const published = btn.dataset.next === 'true';
    await adminApi(`/admin/tests/${testId}/publish`, { method: 'POST', body: { published } });
    toast(published ? 'Test published.' : 'Test unpublished.', 'success');
    await load();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

$('settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await adminApi(`/admin/tests/${testId}`, {
      method: 'PATCH',
      body: {
        name: $('f-name').value.trim(),
        description: $('f-description').value.trim(),
        instructions_md: $('f-instructions').value,
        settings: {
          violation_policy: $('f-policy').value,
          violation_limit: Number($('f-limit').value) || 5,
          shuffle_options: $('f-shuffle').checked,
          show_answer_keys: $('f-answer-keys').checked,
        },
      },
    });
    toast('Settings saved.', 'success');
    await load();
  } catch (err) {
    toast(err.message, 'error');
  }
});

/* ------------------------------------------------------------------ */
/* Sections                                                            */
/* ------------------------------------------------------------------ */
function sectionRow(s, index) {
  return `<div class="section-row" data-index="${index}" data-id="${s.id || ''}">
    <div>
      <label>Code</label>
      <input type="text" data-k="code" value="${escapeHtml(s.code)}" maxlength="8" aria-label="Section code">
    </div>
    <div>
      <label>Title</label>
      <input type="text" data-k="title" value="${escapeHtml(s.title)}" maxlength="120" aria-label="Section title">
    </div>
    <div>
      <label>Type</label>
      <select data-k="type" aria-label="Section type">
        ${Object.entries(TYPE_NAMES).map(([v, l]) => `<option value="${v}" ${s.type === v ? 'selected' : ''}>${l}</option>`).join('')}
      </select>
    </div>
    <div>
      <label>Min / question</label>
      <input type="number" data-k="minutes" min="0.17" step="any" value="${(Number(s.time_per_question_sec) / 60).toFixed(2)}" aria-label="Minutes per question">
    </div>
    <div>
      <label>Marks each</label>
      <input type="number" data-k="marks" min="0" step="0.5" value="${s.marks_per_question}" aria-label="Marks per question">
    </div>
    <div>
      <label>Choose N</label>
      <input type="number" data-k="choose_n" min="1" step="1" value="${s.choose_n ?? ''}" placeholder="all" aria-label="Choose N questions">
    </div>
    <div style="align-self:center">
      <label class="check" style="border:0;padding:0;background:none;gap:.35rem">
        <input type="checkbox" data-k="mandatory" ${s.mandatory ? 'checked' : ''}> <span class="tiny">Mandatory</span>
      </label>
      <div class="row-sub" style="margin-top:.2rem">${Number(s.question_count) || 0} questions</div>
    </div>
    <button class="icon-btn remove" type="button" data-remove-section="${index}" title="Remove section" ${Number(s.question_count) ? 'disabled' : ''}>${icon('trash')}</button>
  </div>`;
}

function renderSections() {
  const host = $('sections-editor');
  host.innerHTML = state.sections.length
    ? state.sections.map(sectionRow).join('')
    : '<div class="empty-sm">No sections yet. Add A, B and C to match your paper.</div>';
  $('sections-summary').textContent = `${state.sections.length} sections · up to ${computeMaxDuration(state.sections)} min`;
}

$('add-section').addEventListener('click', () => {
  const letters = 'ABCDEFGH';
  const used = new Set(state.sections.map((s) => String(s.code).toUpperCase()));
  const code = [...letters].find((l) => !used.has(l)) || String(state.sections.length + 1);
  state.sections.push({
    code, title: 'New section', type: 'short', time_per_question_sec: 600,
    mandatory: true, choose_n: null, marks_per_question: 1, question_count: 0,
    position: state.sections.length + 1,
  });
  renderSections();
});

$('sections-editor').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-remove-section]');
  if (!btn) return;
  const index = Number(btn.dataset.removeSection);
  const s = state.sections[index];
  if (Number(s.question_count)) return toast('Delete this section\'s questions first.', 'error');
  if (!confirm(`Remove section ${s.code}?`)) return;
  state.sections.splice(index, 1);
  renderSections();
});

$('sections-editor').addEventListener('input', () => {
  $('sections-summary').textContent = `${state.sections.length} sections · up to ${computeMaxDuration(readSectionRows())} min`;
});

function readSectionRows() {
  return [...document.querySelectorAll('#sections-editor .section-row')].map((row, i) => {
    const get = (k) => row.querySelector(`[data-k="${k}"]`);
    const seconds = Math.max(10, Math.round((Number(get('minutes').value) || 1) * 60));
    const choose = get('choose_n').value.trim();
    return {
      id: row.dataset.id || undefined,
      code: get('code').value.trim().toUpperCase() || `S${i + 1}`,
      title: get('title').value.trim() || 'Section',
      type: get('type').value,
      time_per_question_sec: seconds,
      marks_per_question: Number(get('marks').value) || 0,
      mandatory: get('mandatory').checked,
      choose_n: get('type').value === 'essay' && choose ? Number(choose) : null,
      position: i + 1,
      question_count: state.sections[i]?.question_count,
    };
  });
}

$('save-sections').addEventListener('click', async () => {
  const sections = readSectionRows();
  if (!sections.length) return toast('Add at least one section.', 'error');
  try {
    await adminApi(`/admin/tests/${testId}/sections`, { method: 'PUT', body: { sections } });
    toast('Sections saved.', 'success');
    await load();
  } catch (err) {
    toast(err.message, 'error');
  }
});

/* ------------------------------------------------------------------ */
/* Questions                                                           */
/* ------------------------------------------------------------------ */
function renderQuestions() {
  const host = $('questions');
  $('questions-summary').textContent = `${state.questions.length} questions · ${totalMarks()} marks`;
  if (!state.questions.length) {
    host.innerHTML = '<div class="empty-sm">No questions yet. Add one, or import a CSV / JSON file.</div>';
    return;
  }
  host.innerHTML = `<div class="table-wrap"><table class="q-table">
    <thead><tr><th>#</th><th>Section</th><th>Question</th><th>Marks</th><th>Model answer</th><th style="text-align:right">Actions</th></tr></thead>
    <tbody>${state.questions.map((q, i) => {
      const options = q.options?.length
        ? `<div class="q-options">${q.options.map((o) => `<span class="${o.is_correct ? 'correct' : ''}">${escapeHtml(o.label)}${o.is_correct ? icon('check') : ''}</span> ${escapeHtml(o.text)}`).join(' · ')}</div>`
        : '<span class="muted tiny">Written answer</span>';
      return `<tr>
        <td><strong>${q.number}</strong></td>
        <td><span class="badge grey">${escapeHtml(q.section_code)}</span><div class="row-sub">${escapeHtml(TYPE_NAMES[q.type] || q.type)}</div></td>
        <td><div class="q-prompt">${escapeHtml(q.prompt.length > 160 ? `${q.prompt.slice(0, 160)}…` : q.prompt)}</div>${options}</td>
        <td>${q.effective_marks}</td>
        <td class="tiny muted">${q.model_answer ? 'Yes' : '—'}</td>
        <td><div class="table-actions">
          <button class="btn sm ghost" type="button" data-up="${i}" title="Move up" ${i === 0 ? 'disabled' : ''}>${icon('arrow-up')}</button>
          <button class="btn sm ghost" type="button" data-down="${i}" title="Move down" ${i === state.questions.length - 1 ? 'disabled' : ''}>${icon('arrow-down')}</button>
          <button class="btn sm secondary" type="button" data-edit="${q.id}">Edit</button>
          <button class="btn sm ghost" type="button" data-delete="${q.id}">Delete</button>
        </div></td>
      </tr>`;
    }).join('')}</tbody>
  </table></div>`;
}

$('questions').addEventListener('click', async (e) => {
  const editBtn = e.target.closest('[data-edit]');
  const delBtn = e.target.closest('[data-delete]');
  const upBtn = e.target.closest('[data-up]');
  const downBtn = e.target.closest('[data-down]');

  if (editBtn) return openQuestionModal(state.questions.find((q) => q.id === editBtn.dataset.edit));
  if (delBtn) {
    if (!confirm('Delete this question? This cannot be undone.')) return;
    try {
      await adminApi(`/admin/questions/${delBtn.dataset.delete}`, { method: 'DELETE' });
      toast('Question deleted.', 'success');
      await load();
    } catch (err) { toast(err.message, 'error'); }
  }
  if (upBtn || downBtn) {
    const index = Number((upBtn || downBtn).dataset[upBtn ? 'up' : 'down']);
    const target = upBtn ? index - 1 : index + 1;
    if (target < 0 || target >= state.questions.length) return;
    const ids = state.questions.map((q) => q.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    try {
      await adminApi(`/admin/tests/${testId}/reorder`, { method: 'POST', body: { ids } });
      await load();
    } catch (err) { toast(err.message, 'error'); }
  }
});

/* ------------------------------------------------------------------ */
/* Question modal                                                      */
/* ------------------------------------------------------------------ */
const questionModal = $('question-modal');

function sectionOptions(selected) {
  return state.sections.map((s) =>
    `<option value="${s.id}" data-type="${s.type}" ${s.id === selected ? 'selected' : ''}>${escapeHtml(s.code)} — ${escapeHtml(s.title)} (${TYPE_NAMES[s.type]})</option>`).join('');
}

function addOptionRow(label, text, correct) {
  const row = document.createElement('div');
  row.className = 'option-editor';
  row.innerHTML = `
    <input type="radio" name="correct-option" ${correct ? 'checked' : ''} aria-label="Mark option correct">
    <input type="text" class="opt-label" value="${escapeHtml(label || '')}" maxlength="1" style="max-width:52px;text-align:center" aria-label="Option letter">
    <input type="text" class="opt-text" value="${escapeHtml(text || '')}" placeholder="Option text" aria-label="Option text">
    <button class="icon-btn" type="button" aria-label="Remove option">${icon('close')}</button>`;
  row.querySelector('button').addEventListener('click', () => {
    if ($('options-editor').children.length <= 2) return toast('Keep at least two options.', 'error');
    row.remove();
  });
  $('options-editor').appendChild(row);
}

function openQuestionModal(question = null) {
  if (!state.sections.length) return toast('Add a section first.', 'error');
  state.editingQuestionId = question?.id || null;
  $('q-modal-title').textContent = question ? `Edit question ${question.number}` : 'Add question';
  $('q-section').innerHTML = sectionOptions(question?.section_id || state.sections[0].id);
  $('q-section').disabled = !!question;
  $('q-section').title = question ? 'A question cannot be moved between sections.' : '';
  $('q-number').value = question?.number ?? (Math.max(0, ...state.questions.map((q) => q.number)) + 1);
  $('q-prompt').value = question?.prompt || '';
  $('q-marks').value = question?.marks ?? '';
  $('q-model').value = question?.model_answer || '';
  $('options-editor').innerHTML = '';
  const type = question?.type || state.sections[0].type;
  $('options-field').classList.toggle('hide', type !== 'mcq');
  if (type === 'mcq') {
    const options = question?.options?.length ? question.options : [
      { label: 'A', text: '', is_correct: true }, { label: 'B', text: '', is_correct: false },
      { label: 'C', text: '', is_correct: false }, { label: 'D', text: '', is_correct: false },
    ];
    options.forEach((o) => addOptionRow(o.label, o.text, o.is_correct));
  }
  $('question-error').classList.add('hide');
  questionModal.classList.add('open');
  $('q-prompt').focus();
}

function selectedSectionType() {
  const opt = $('q-section').selectedOptions[0];
  return opt?.dataset.type || 'short';
}

$('q-section').addEventListener('change', () => {
  const isMcq = selectedSectionType() === 'mcq';
  $('options-field').classList.toggle('hide', !isMcq);
  if (isMcq && !$('options-editor').children.length) {
    ['A', 'B', 'C', 'D'].forEach((l, i) => addOptionRow(l, '', i === 0));
  }
});

$('add-option').addEventListener('click', () => {
  const index = $('options-editor').children.length;
  addOptionRow(String.fromCharCode(65 + index), '', false);
});

$('question-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('question-error');
  errEl.classList.add('hide');
  const sectionId = $('q-section').value;
  const type = selectedSectionType();
  const body = {
    section_id: sectionId,
    number: Number($('q-number').value),
    prompt: $('q-prompt').value.trim(),
    marks: $('q-marks').value === '' ? null : Number($('q-marks').value),
    model_answer: $('q-model').value.trim() || null,
    options: [],
  };
  if (!body.prompt) {
    errEl.textContent = 'Enter the question prompt.';
    errEl.classList.remove('hide');
    return;
  }
  if (type === 'mcq') {
    const rows = [...$('options-editor').children];
    body.options = rows.map((row, i) => ({
      label: (row.querySelector('.opt-label').value.trim() || String.fromCharCode(65 + i)).toUpperCase().slice(0, 1),
      text: row.querySelector('.opt-text').value.trim(),
      is_correct: row.querySelector('input[type="radio"]').checked,
    })).filter((o) => o.text);
    if (body.options.length < 2) {
      errEl.textContent = 'Add at least two non-empty options.';
      errEl.classList.remove('hide');
      return;
    }
    if (body.options.filter((o) => o.is_correct).length !== 1) {
      errEl.textContent = 'Select exactly one correct option.';
      errEl.classList.remove('hide');
      return;
    }
  }
  const btn = $('question-save');
  btn.disabled = true;
  try {
    if (state.editingQuestionId) {
      await adminApi(`/admin/questions/${state.editingQuestionId}`, { method: 'PATCH', body });
    } else {
      await adminApi(`/admin/tests/${testId}/questions`, { method: 'POST', body });
    }
    questionModal.classList.remove('open');
    toast('Question saved.', 'success');
    await load();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hide');
  } finally {
    btn.disabled = false;
  }
});

$('add-question').addEventListener('click', () => openQuestionModal(null));

/* ------------------------------------------------------------------ */
/* Import                                                              */
/* ------------------------------------------------------------------ */
const importModal = $('import-modal');

$('import-btn').addEventListener('click', () => {
  $('import-data').value = '';
  $('import-preview').innerHTML = '';
  $('import-error').classList.add('hide');
  $('import-confirm').disabled = true;
  state.previewOk = false;
  importModal.classList.add('open');
});

$('import-format').addEventListener('change', () => {
  $('import-preview').innerHTML = '';
  $('import-confirm').disabled = true;
  state.previewOk = false;
});

$('import-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  $('import-data').value = await file.text();
  if (file.name.endsWith('.json')) $('import-format').value = 'json';
  if (file.name.endsWith('.csv')) $('import-format').value = 'csv';
  $('import-preview').innerHTML = '';
  $('import-confirm').disabled = true;
});

async function runImport(confirm) {
  const errEl = $('import-error');
  errEl.classList.add('hide');
  const format = $('import-format').value;
  const data = $('import-data').value;
  if (!data.trim()) {
    errEl.textContent = 'Paste or choose a file first.';
    errEl.classList.remove('hide');
    return;
  }
  try {
    const res = await adminApi(`/admin/tests/${testId}/import`, { method: 'POST', body: { format, data, confirm } });
    if (confirm) {
      toast(`${res.imported} questions imported.`, 'success');
      importModal.classList.remove('open');
      await load();
      return;
    }
    const rows = res.preview || [];
    const errors = res.errors || [];
    const blocking = errors.filter((e) => !String(e.message).startsWith('Ignoring'));
    state.previewOk = res.valid > 0 && blocking.length === 0;
    $('import-confirm').disabled = !state.previewOk;
    $('import-preview').innerHTML = `
      <p class="small"><strong>${res.valid}</strong> question${res.valid === 1 ? '' : 's'} ready${rows.length - res.valid > 0 ? ` · ${rows.length - res.valid} with conflicts` : ''}.</p>
      ${rows.length ? `<div class="preview-table table-wrap"><table>
        <thead><tr><th>#</th><th>Sec</th><th>Type</th><th>Prompt</th><th>Conflict</th></tr></thead>
        <tbody>${rows.slice(0, 50).map((r) => `<tr>
          <td>${r.number}</td><td>${escapeHtml(r.section_code)}</td><td>${escapeHtml(r.type)}</td>
          <td>${escapeHtml(String(r.prompt).slice(0, 90))}</td>
          <td>${r.conflict ? '<span class="badge red">Exists</span>' : '<span class="badge green">OK</span>'}</td>
        </tr>`).join('')}</tbody></table></div>` : ''}
      ${errors.length ? `<ul class="preview-errors">${errors.map((e) => `<li>Row ${e.row}: ${escapeHtml(e.message)}</li>`).join('')}</ul>` : ''}`;
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hide');
  }
}

$('preview-btn').addEventListener('click', () => runImport(false));
$('import-confirm').addEventListener('click', () => runImport(true));

/* ------------------------------------------------------------------ */
/* Modal plumbing                                                      */
/* ------------------------------------------------------------------ */
document.querySelectorAll('[data-close]').forEach((btn) => {
  btn.addEventListener('click', () => $(btn.dataset.close).classList.remove('open'));
});
[questionModal, importModal].forEach((m) => {
  m.addEventListener('click', (e) => { if (e.target === m) m.classList.remove('open'); });
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  questionModal.classList.remove('open');
  importModal.classList.remove('open');
});

load();
