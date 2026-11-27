const CSV_HEADERS = [
  'section_code', 'number', 'type', 'prompt', 'option_a', 'option_b', 'option_c', 'option_d',
  'correct', 'marks', 'model_answer',
];

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const src = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { field += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}

function normaliseItem(raw, index) {
  const number = Number(raw.number);
  if (!Number.isInteger(number) || number < 1) return { error: 'number must be a positive integer' };
  const prompt = String(raw.prompt ?? '').trim();
  if (!prompt) return { error: 'prompt is empty' };
  const type = String(raw.type ?? '').trim().toLowerCase();
  if (!['mcq', 'short', 'essay'].includes(type)) return { error: 'type must be mcq, short or essay' };
  const section = String(raw.section ?? raw.section_code ?? '').trim().toUpperCase();
  if (!section) return { error: 'section is missing' };
  const marks = raw.marks === '' || raw.marks == null ? null : Number(raw.marks);
  if (marks != null && (!Number.isFinite(marks) || marks < 0)) return { error: 'marks must be a number' };

  let options = {};
  let correct = '';
  if (type === 'mcq') {
    if (raw.options && typeof raw.options === 'object') {
      options = Object.fromEntries(Object.entries(raw.options).map(([k, v]) => [String(k).toUpperCase().slice(0, 1), String(v)]));
    } else {
      for (const letter of ['A', 'B', 'C', 'D', 'E', 'F']) {
        const value = raw[`option_${letter.toLowerCase()}`];
        if (value != null && String(value).trim()) options[letter] = String(value);
      }
    }
    options = Object.fromEntries(Object.entries(options).filter(([, v]) => String(v).trim() !== ''));
    if (Object.keys(options).length < 2) return { error: 'MCQ needs at least two options' };
    correct = String(raw.correct ?? '').trim().toUpperCase();
    if (!correct || !options[correct]) return { error: 'correct must be a letter that has an option' };
  }

  return {
    item: {
      index,
      section_code: section,
      number,
      type,
      prompt,
      options,
      correct,
      marks,
      model_answer: raw.model_answer ? String(raw.model_answer) : null,
    },
  };
}

/**
 * Parse a CSV string or JSON payload. Returns { items, errors }.
 * Nothing is written here; the admin confirms a preview before committing.
 */
export function parseImportData({ format, data, sections }) {
  const sectionMap = new Map(sections.map((s) => [String(s.code).toUpperCase(), s]));
  const errors = [];
  const rawItems = [];
  const fmt = String(format || '').toLowerCase();

  if (fmt === 'csv') {
    const rows = parseCsv(data);
    if (!rows.length) return { items: [], errors: [{ row: 0, message: 'The file is empty.' }] };
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const unknown = header.filter((h) => h && !CSV_HEADERS.includes(h));
    if (!header.includes('section_code') || !header.includes('number') || !header.includes('prompt')) {
      return { items: [], errors: [{ row: 1, message: 'The header must include section_code, number and prompt.' }] };
    }
    rows.slice(1).forEach((cells, i) => {
      const rowNumber = i + 2;
      const raw = {};
      header.forEach((h, idx) => { if (h) raw[h] = cells[idx]; });
      rawItems.push({ raw, rowNumber });
    });
    if (unknown.length) errors.push({ row: 1, message: `Ignoring unknown columns: ${unknown.join(', ')}` });
  } else if (fmt === 'json') {
    let parsed;
    try {
      parsed = typeof data === 'string' ? JSON.parse(data) : data;
    } catch {
      return { items: [], errors: [{ row: 0, message: 'Invalid JSON.' }] };
    }
    if (!Array.isArray(parsed)) return { items: [], errors: [{ row: 0, message: 'JSON must be an array of questions.' }] };
    parsed.forEach((raw, i) => rawItems.push({ raw, rowNumber: i + 1 }));
  } else {
    return { items: [], errors: [{ row: 0, message: 'format must be csv or json.' }] };
  }

  const seen = new Set();
  const items = [];
  for (const { raw, rowNumber } of rawItems) {
    const { item, error } = normaliseItem(raw, rowNumber);
    if (error) { errors.push({ row: rowNumber, message: error }); continue; }
    const section = sectionMap.get(item.section_code);
    if (!section) {
      errors.push({ row: rowNumber, message: `Unknown section code "${item.section_code}".` });
      continue;
    }
    if (section.type !== item.type) {
      errors.push({ row: rowNumber, message: `Section ${section.code} is ${section.type}, but this row is ${item.type}.` });
      continue;
    }
    if (seen.has(item.number)) {
      errors.push({ row: rowNumber, message: `Question number ${item.number} appears twice.` });
      continue;
    }
    seen.add(item.number);
    items.push({ ...item, section_id: section.id });
  }

  items.sort((a, b) => a.number - b.number);
  return { items, errors };
}
