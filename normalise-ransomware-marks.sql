-- OPT-IN data normalisation for the existing seeded assessment.
-- NOT applied by the migration runner (it lives outside db/).
-- Run only when no candidate is writing. It changes the mark scheme to one mark
-- per question so the applicable maximum is 40 + 15 + 2 = 57. It does not touch
-- attempts, answers, proctor events, or audit records.
--
-- Preflight: SELECT count(*) FROM attempts WHERE status IN ('in_progress','blocked_refresh');
-- must return 0. Then run this file, then: npm run recompute-results

update sections s
   set marks_per_question = 1, updated_at = now()
  from tests t
 where s.test_id = t.id
   and t.name = 'Ransomware Defence Practitioner Assessment';

update questions q
   set marks = 1
  from tests t
 where q.test_id = t.id
   and t.name = 'Ransomware Defence Practitioner Assessment';
