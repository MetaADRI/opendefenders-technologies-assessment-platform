# Decisions

Choices made while building where the brief was ambiguous or internally inconsistent. Each is easy to reverse.

## 1. Original brief duration arithmetic

The original brief's section 5 listed timers totaling 345 minutes when every essay was counted, although candidates answer only two. The Advanced Ransomware Training assessment now uses custom timings and a hard 60-minute overall deadline; duration calculations count the choose-N limit.

## 2. Rewrites reuse the candidate's token

`Allow rewrite` creates a new attempt that supersedes the old one, as required. The new row copies the old `token_hash`, so the candidate's existing browser token authenticates the new attempt. The waiting page polls the old attempt, sees `rewrite: {attempt_id}` and moves the candidate back to `details.html` under the new id. The old attempt stays intact for audit and its token can no longer do anything except poll status, because the old status is terminal.

## 3. The refresh lock only counts in-progress attempts

`POST /connect` increments `connect_count` on the first load of an in-progress attempt. A second connect flips the attempt to `blocked_refresh`. Connecting while `approved`, `ready` or terminal returns the current state instead of locking, so a candidate refreshing the waiting page can never accidentally lock an exam they have not started.

## 4. MCQ timeout waits out the grace window

The server accepts answers for 2 seconds after the deadline. When the client's ring reaches zero it shows "Time is up" and waits 2.2 seconds before requesting the next question, which lets the server expire the question and serve the next one. The grace window is therefore never bypassed client-side.

## 5. Section C counts opened, not submitted, essays

`choose_n` locks after N questions have been *opened* (`attempt_questions` rows), matching the rule that an opened-and-expired essay still uses one of the two choices.

## 6. Reopening a running question is allowed

Returning to the picker and clicking a question that is still `served` resumes it with its original `deadline_at`; it does not restart the timer. Opening a different question while one is still running is refused with `busy`.

## 7. One open question is enforced in SQL state, not client state

The picker UI disables other tiles while a question runs, but the server independently refuses a second open question. A crafted request cannot bypass the rule.

## 8. Correct answers never leave the server for candidates

The candidate MCQ endpoint selects only `id, label, text` from `options`; `is_correct` is never included. Admin endpoints include correctness and model answers.

## 9. Candidate status endpoint keeps working after a lock

`GET /status` and `GET /instructions` authenticate the attempt token even when the attempt is `blocked_refresh`, `cancelled` or `denied`, so the waiting page can explain what happened. All mutating exam calls require `in_progress`.

## 10. Archive is guarded, not cascading

Archiving a test is refused while it has live attempts. Archived tests disappear from the candidate list and cannot be edited. Attempts and answers are never deleted by archiving.

## 11. Imported question numbers must be globally unique

The schema has `unique (test_id, number)`, and import preview flags clashes with existing questions rather than silently renumbering. The admin can delete or reorder first.

## 12. Text content is plain text, not Markdown

Instructions are stored in `instructions_md` (schema name retained) but rendered as escaped plain text with numbered-line detection. This avoids shipping a Markdown renderer and any injected HTML. The column can later hold Markdown if a renderer is added.

## 13. Country list is frontend data

The candidate country dropdown is in `frontend/assets/js/countries.js`, with Namibia and Zambia in a "Frequently used" group. It is client-side only; changing it needs no API deploy.

## 14. CSP is deliberately broad on `connect-src`

The static site cannot know the Render URL at build time (it is set in `config.js`), so `frontend/_headers` allows `https:` for `connect-src` and `http://localhost:4000` for local development. Once the API host is fixed, narrow this to that exact origin.

## 15. No overall exam deadline

The assessment stores an overall deadline when the candidate starts. The server expires the attempt at the deadline, including any open written answer.

## 18. Ransomware training assessment timings and content

Section A uses 30 seconds per MCQ (20 minutes). Section B uses 1 minute 45 seconds per short answer (26 minutes 15 seconds) with a 50-word cap. Section C allows two of five essays, each with 5 minutes and a 100-word cap (10 minutes total). Question timers total 56 minutes 15 seconds, with a server-enforced 60-minute overall deadline to allow question changes and timer grace. The 60 questions are stored in `backend/src/data/ransomware-assessment.json` and seeded only into an empty main assessment; existing question content is preserved.

## 16. Finishing the test is explicit

After the last written question is submitted the candidate returns to the picker and presses **Finish test** (with a warning about unused essays). There is no silent auto-submit when the last timer ends, so a candidate cannot lose the chance to start a second essay by stepping away for a moment. The server still validates that every mandatory section is complete before accepting `/finish`.

## 17. Node 20+ requirement, tested on Node 25

`backend/package.json` requires Node >= 20. The implementation uses `fetch` only in the browser and no Node-25-only APIs, but local verification ran on Node 25.
