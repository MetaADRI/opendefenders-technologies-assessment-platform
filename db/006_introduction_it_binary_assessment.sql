-- Add the Session 1 Introduction to IT assessment as an unpublished draft.
-- This is additive and safe for databases that already contain active attempts.
insert into tests (name, description, instructions_md, status, settings)
select
  'Introduction to IT: How Computers Work & Binary',
  'Session 1 assessment covering how computers work and binary: the IPO model, hardware and software, core computer components, binary place value and conversion, and the ASCII idea.',
  $instructions$Before you start, read these instructions carefully.

This assessment covers Session 1: How Computers Work & Binary. It has three sections and a 70-minute overall limit. The question timers total about 58 minutes and 20 seconds.

Section A has 10 multiple-choice questions. You will see one question at a time. You have 35 seconds for each question. Select an answer to continue; when the timer expires, the assessment moves on automatically. You cannot return to an earlier question.

Section B has 15 compulsory short-answer questions. You can open them in any order. The matching and categorisation activities use typed answers because this assessment platform does not currently provide drag-and-drop. Enter each requested match or category in the answer box. Binary conversions should be entered as the requested decimal or binary value. Each question has a 3-minute-10-second timer and a 50-word maximum.

Section C is one optional deeper challenge. It has a 5-minute timer and a 100-word maximum. It is worth 2 marks.

The assessment is worth 50 marks across the compulsory questions, plus 2 optional extension marks. Written responses are reviewed by the administrator. The platform records assessment activity as described on screen. Use a stable internet connection and do not refresh or close the exam page.$instructions$,
  'draft',
  '{"violation_policy":"warn","violation_limit":5,"shuffle_options":false,"max_words":{"short":50,"essay":100},"overall_duration_minutes":70,"show_answer_keys":false}'::jsonb
where not exists (
  select 1 from tests where name = 'Introduction to IT: How Computers Work & Binary'
);

insert into sections (test_id, code, title, type, time_per_question_sec, mandatory, choose_n, marks_per_question, position)
select t.id, v.code, v.title, v.type, v.seconds, v.mandatory, v.choose_n, v.marks, v.position
from tests t
cross join (values
  ('A', 'Timed multiple choice', 'mcq', 35, true, null::int, 1::numeric, 1),
  ('B', 'Matching, conversions & short responses', 'short', 190, true, null::int, 1::numeric, 2),
  ('C', 'Optional extension challenge', 'essay', 300, false, null::int, 2::numeric, 3)
) as v(code, title, type, seconds, mandatory, choose_n, marks, position)
where t.name = 'Introduction to IT: How Computers Work & Binary'
  and not exists (select 1 from sections s where s.test_id = t.id and s.code = v.code);

insert into questions (test_id, section_id, number, prompt, marks, model_answer)
select t.id, s.id, v.number, v.prompt, v.marks, v.model_answer
from tests t
join sections s on s.test_id = t.id and s.code = 'A'
cross join (values
  (1, 'Which statement best defines a computer?', 1::numeric, null::text),
  (2, 'In the IPO model, what happens immediately after input?', 1::numeric, null::text),
  (3, 'Which item is hardware?', 1::numeric, null::text),
  (4, 'Which component carries out instructions and calculations?', 1::numeric, null::text),
  (5, 'Which statement about RAM is correct?', 1::numeric, null::text),
  (6, 'Which component is intended to keep files when the computer is switched off?', 1::numeric, null::text),
  (7, 'What is the motherboard’s main role?', 1::numeric, null::text),
  (8, 'What does a device driver do?', 1::numeric, null::text),
  (9, 'Which task is primarily handled by an operating system?', 1::numeric, null::text),
  (10, 'Why do digital computers use binary internally?', 1::numeric, null::text)
) as v(number, prompt, marks, model_answer)
where t.name = 'Introduction to IT: How Computers Work & Binary'
  and not exists (select 1 from questions q where q.test_id = t.id and q.number = v.number);

insert into options (question_id, label, text, is_correct, position)
select q.id, v.label, v.option_text, v.label = v.correct, v.position
from tests t
join questions q on q.test_id = t.id
cross join (values
  (1, 'A', 'A device that accepts data, processes it according to instructions, and produces information', 'A', 1),
  (1, 'B', 'A device used only to store files', 'A', 2),
  (1, 'C', 'Any object that uses electricity', 'A', 3),
  (1, 'D', 'A program that displays information', 'A', 4),
  (2, 'A', 'Output', 'C', 1),
  (2, 'B', 'Storage', 'C', 2),
  (2, 'C', 'Processing', 'C', 3),
  (2, 'D', 'Feedback', 'C', 4),
  (3, 'A', 'A web browser', 'D', 1),
  (3, 'B', 'An operating system', 'D', 2),
  (3, 'C', 'A device driver', 'D', 3),
  (3, 'D', 'A keyboard', 'D', 4),
  (4, 'A', 'RAM', 'A', 1),
  (4, 'B', 'CPU', 'A', 2),
  (4, 'C', 'SSD', 'A', 3),
  (4, 'D', 'Motherboard', 'A', 4),
  (5, 'A', 'It is temporary working memory and loses its contents when power is removed', 'A', 1),
  (5, 'B', 'It permanently stores files without power', 'A', 2),
  (5, 'C', 'It connects external devices to the internet', 'A', 3),
  (5, 'D', 'It is another name for the CPU', 'A', 4),
  (6, 'A', 'RAM', 'C', 1),
  (6, 'B', 'CPU cache', 'C', 2),
  (6, 'C', 'SSD or hard drive', 'C', 3),
  (6, 'D', 'A device driver', 'C', 4),
  (7, 'A', 'To connect and allow communication between major computer components', 'A', 1),
  (7, 'B', 'To permanently store every user document', 'A', 2),
  (7, 'C', 'To translate every program into English', 'A', 3),
  (7, 'D', 'To replace the operating system', 'A', 4),
  (8, 'A', 'It tells the operating system how to communicate with a hardware device', 'A', 1),
  (8, 'B', 'It is a physical cable inside the CPU', 'A', 2),
  (8, 'C', 'It stores a second copy of RAM', 'A', 3),
  (8, 'D', 'It converts all files into ASCII', 'A', 4),
  (9, 'A', 'Managing hardware resources and providing services for applications', 'A', 1),
  (9, 'B', 'Physically adding numbers in the CPU', 'A', 2),
  (9, 'C', 'Keeping RAM contents after power is removed', 'A', 3),
  (9, 'D', 'Replacing all device drivers with hardware', 'A', 4),
  (10, 'A', 'Electronic circuits can reliably represent two distinguishable states, such as low/high voltage', 'A', 1),
  (10, 'B', 'People can read long binary numbers more easily than decimal numbers', 'A', 2),
  (10, 'C', 'Binary numbers need no physical circuits', 'A', 3),
  (10, 'D', 'A transistor can store only decimal digits', 'A', 4)
) as v(number, label, option_text, correct, position)
where t.name = 'Introduction to IT: How Computers Work & Binary'
  and q.number = v.number
  and not exists (select 1 from options o where o.question_id = q.id and o.label = v.label);

insert into questions (test_id, section_id, number, prompt, marks, model_answer)
select t.id, s.id, v.number, v.prompt, v.marks, v.model_answer
from tests t
join sections s on s.test_id = t.id and s.code = 'B'
cross join (values
  (11, 'Matching — enter the component that fits each role: (1) executes instructions and calculations; (2) temporarily holds active programs and data; (3) keeps files when power is off.', 3::numeric, 'CPU; RAM; storage (SSD or hard drive), in that order. Award 1 mark per correct match.'),
  (12, 'Matching — enter the component or software that fits each role: (1) main board connecting components; (2) software enabling the OS to communicate with a device; (3) system software managing hardware and applications.', 3::numeric, 'Motherboard; device driver; operating system, in that order. Award 1 mark per correct match.'),
  (13, 'Categorisation — label each item H for hardware or S for software: keyboard, operating system, SSD.', 3::numeric, 'Keyboard H; operating system S; SSD H. Award 1 mark per correct category.'),
  (14, 'Matching — enter the binary term for each description: (1) one binary digit; (2) a group of eight bits; (3) the value assigned to a binary position.', 3::numeric, 'Bit; byte; place value, in that order. Award 1 mark per correct match.'),
  (15, 'Convert binary 1011 to decimal.', 2::numeric, '11. Award 2 marks for the correct value; 1 for a correct place-value method with an arithmetic slip.'),
  (16, 'Convert binary 110010 to decimal.', 2::numeric, '50. Award 2 marks for the correct value; 1 for a correct place-value method with an arithmetic slip.'),
  (17, 'Convert decimal 13 to binary. Use the shortest binary form.', 2::numeric, '1101. Award 2 marks for the correct value; 1 for a correct method with one bit error.'),
  (18, 'Convert decimal 37 to binary. Use the shortest binary form.', 2::numeric, '100101. Award 2 marks for the correct value; 1 for a correct method with one bit error.'),
  (19, 'Convert binary 10110 to decimal. Show the place values you add.', 2::numeric, '22 = 16 + 4 + 2. Award 2 for 22 with a valid place-value sum; 1 for a correct setup with an arithmetic slip.'),
  (20, 'Convert binary 10000001 to decimal.', 2::numeric, '129. Award 2 marks for the correct value; 1 for a correct place-value method with an arithmetic slip.'),
  (21, 'Write decimal 45 as an 8-bit binary number, including leading zeroes if needed.', 2::numeric, '00101101. Award 2 marks for the correct 8-bit value; 1 for a correct method with one bit error.'),
  (22, 'Write decimal 75 as an 8-bit binary number, including leading zeroes if needed.', 2::numeric, '01001011. Award 2 marks for the correct 8-bit value; 1 for a correct method with one bit error.'),
  (23, 'In no more than 50 words, explain one important difference between RAM and storage, and give one use for each.', 4::numeric, 'RAM is fast temporary working memory for active programs/data and is volatile; storage (SSD/HDD) keeps files without power and is used for long-term saving. Award 2 marks for the distinction and 1 for a valid use of each.'),
  (24, 'In no more than 50 words, describe the input, processing and output in a calculator adding 7 and 5.', 4::numeric, 'Input: the user enters 7, + and 5. Processing: the computer calculates the sum. Output: it displays 12. Award 1 mark for each correctly identified IPO stage and 1 for the accurate example.'),
  (25, 'In no more than 50 words, explain the basic ASCII idea and how it lets a computer represent a character.', 4::numeric, 'ASCII assigns numeric codes to characters; those numbers can be stored and processed as binary. Award 2 marks for character-to-number mapping and 2 for explaining binary representation.')
) as v(number, prompt, marks, model_answer)
where t.name = 'Introduction to IT: How Computers Work & Binary'
  and not exists (select 1 from questions q where q.test_id = t.id and q.number = v.number);

insert into questions (test_id, section_id, number, prompt, marks, model_answer)
select t.id, s.id, 26, 'Optional extension — a learner says binary 10110 equals 20 because they added 16 + 4. Identify the missing place value, give the correct decimal answer, and briefly explain the correction (maximum 100 words).', 2,
  'The learner omitted the 2 value in the 2^1 position. 10110₂ = 16 + 4 + 2 = 22. Award one mark for 22 and one for identifying the omitted 2 place value.'
from tests t join sections s on s.test_id = t.id and s.code = 'C'
where t.name = 'Introduction to IT: How Computers Work & Binary'
  and not exists (select 1 from questions q where q.test_id = t.id and q.number = 26);
