import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, parseImportData } from '../src/lib/import.js';

const sections = [
  { id: 'sec-a', code: 'A', type: 'mcq' },
  { id: 'sec-b', code: 'B', type: 'short' },
  { id: 'sec-c', code: 'C', type: 'essay' },
];

test('CSV parser handles quotes and commas', () => {
  const rows = parseCsv('a,b\n"hello, world","line ""quoted"""\n');
  assert.deepEqual(rows, [['a', 'b'], ['hello, world', 'line "quoted"']]);
});

test('CSV import validates and normalises MCQ rows', () => {
  const csv = [
    'section_code,number,type,prompt,option_a,option_b,option_c,option_d,correct,marks,model_answer',
    'A,1,mcq,"What does RPO measure, simply?",Time to restore,Acceptable data loss,Cost,Backups,b,1,',
    'B,41,short,Explain chain of custody.,,,,,,2,A record of handling.',
  ].join('\n');
  const { items, errors } = parseImportData({ format: 'csv', data: csv, sections });
  assert.deepEqual(errors, []);
  assert.equal(items.length, 2);
  assert.equal(items[0].section_id, 'sec-a');
  assert.equal(items[0].correct, 'B');
  assert.equal(items[0].options.B, 'Acceptable data loss');
  assert.equal(items[1].type, 'short');
  assert.equal(items[1].model_answer, 'A record of handling.');
});

test('import rejects wrong section type, bad correct letter and duplicate numbers', () => {
  const rows = [
    { section: 'A', number: 1, type: 'short', prompt: 'x' },
    { section: 'A', number: 2, type: 'mcq', prompt: 'y', options: { A: 'one', B: 'two' }, correct: 'D' },
    { section: 'B', number: 3, type: 'short', prompt: 'one' },
    { section: 'B', number: 3, type: 'short', prompt: 'two' },
    { section: 'Z', number: 4, type: 'short', prompt: 'unknown section' },
  ];
  const { items, errors } = parseImportData({ format: 'json', data: rows, sections });
  assert.equal(items.length, 1);
  assert.equal(items[0].number, 3);
  assert.equal(errors.length, 4);
  assert.ok(errors.some((e) => e.message.includes('is mcq')));
  assert.ok(errors.some((e) => e.message.includes('correct must be a letter')));
  assert.ok(errors.some((e) => e.message.includes('appears twice')));
  assert.ok(errors.some((e) => e.message.includes('Unknown section')));
});
