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

## 15. Overall exam deadline is enforced

The assessment stores an overall deadline when the candidate starts. The server expires the attempt at the deadline, including any open written answer.

## 18. Ransomware training assessment timings and content

Section A uses 30 seconds per MCQ (20 minutes). Section B uses 1 minute 45 seconds per short answer (26 minutes 15 seconds) with a 50-word cap. Section C allows two of five essays, each with 5 minutes and a 100-word cap (10 minutes total). Question timers total 56 minutes 15 seconds, with a server-enforced 60-minute overall deadline to allow question changes and timer grace. The 60 questions are stored in `backend/src/data/ransomware-assessment.json` and seeded only into an empty main assessment; existing question content is preserved.

## 16. Finishing the test is explicit

After the last written question is submitted the candidate returns to the picker and presses **Finish test** (with a warning about unused essays). There is no silent auto-submit when the last timer ends, so a candidate cannot lose the chance to start a second essay by stepping away for a moment. The server still validates that every mandatory section is complete before accepting `/finish`.

## 17. Node 20+ requirement, tested on Node 25

`backend/package.json` requires Node >= 20. The implementation uses `fetch` only in the browser and no Node-25-only APIs, but local verification ran on Node 25.

## 19. Accounts are opt-in result recovery, not an exam gate

`db/003_accounts_and_results.sql` adds accounts additively. Candidates can still use an attempt token alone for the entire exam. Accounts exist so a submitted attempt can be claimed after the fact and a released report retrieved later. Registration is never required before starting an exam.

## 20. Attempt ownership is by token + exact email, never by name

`POST /accounts/claim` requires the secret attempt token from `finished.html` and a candidate email matching the attempt email. This deliberately rejects name-only claims, which are too easy to guess in a class setting. Active attempts cannot be linked; only `submitted` and `expired` attempts can.

## 21. Admins can link legacy attempts and issue recovery codes

For unsafe or unclaimable attempts, attempt detail links a submitted attempt to an existing candidate by candidate ID only. The candidate directory issues a one-time recovery code after identity verification; issuing another code invalidates earlier ones, and confirming it rotates the password and revokes all candidate sessions. Both actions are audited.

## 22. Results require explicit release and can be withdrawn

`results_released`, `released_at` and `release_remarks` are per attempt. Candidates cannot access a report before release or after withdrawal. Marking is allowed after release and recomputes totals, percentage and grade immediately, so late corrections do not require unlinking or deleting the attempt.

## 23. Answer keys stay administrator-only by default

Result payloads omit correct options and model answers unless a test's `show_answer_keys` setting is enabled. It is seeded as `false` and toggled in test edit. This keeps the existing "correct answers never leave the server for candidates" guarantee intact.

## 24. Applicable maximum is 57 marks for the ransomware assessment

Sections B and C are seeded at 1 mark each, so the served set is 40 MCQ + 15 short + 2 essays = 57. Scoring uses only questions actually served, capped by `choose_n`; unselected essays are neither zero-mark penalties nor part of the denominator. `backend/test/scoring.test.js` locks this in.

## 25. Old marks data is repaired manually, not by auto-migration

Databases seeded before the 1-mark change keep their original values. `normalise-ransomware-marks.sql` lives at the repo root, not in `db/`, so server startup never changes historical marks silently. It checks for active attempts first; after review and execution, `npm run recompute-results` refreshes stored scores and grades. Stored grades are always derived in code from percentages on startup, using the current `GRADE_BANDS`, so the migration does not hardcode bands and databases that already applied `003` are corrected on restart.

## 26. Old attempts are claimed by email plus an admin code

`POST /accounts/attempt-lookup` only says whether an email has unlinked submitted/expired attempts. If it does, registration requires a one-time claim code issued by an admin from attempt detail or the candidate directory. The code links every unlinked submitted/expired attempt with that exact email and is stored only as a hash; in-progress or approved attempts are never transferred. This preserves the no-name-matching rule while recovering attempts whose secret token was lost.

## 27. The leaderboard is anonymous

`GET /accounts/leaderboard` returns one best released attempt per candidate, top 20, with generated aliases such as `Candidate 014` and an `is_you` flag for the signed-in candidate. It deliberately omits names, emails, candidate IDs and attempt tokens so result comparison does not become a public directory.

## 28. Grade disputes are specific and visible on the attempt

Released reports can request review of a whole result or one served question. Requests are stored with candidate/attempt/question context, appear in admin attempt detail, and carry a status plus candidate-facing response. Marking corrections remain separate admin actions so a dispute does not silently change a score.

## 29. Admin sign-in is password plus TOTP, and sessions are idle-aware

`ADMIN_EMAIL`/`ADMIN_PASSWORD_HASH` remain the only admin credentials. The first successful password sign-in generates an authenticator secret, shows a QR code/manual key, and requires a 6-digit confirmation code before any admin JWT is issued. Later sign-ins require password plus the current 6-digit code; the authenticator secret lives server-side, so the admin can sign in from another device with the admin URL and their code. TOTP uses SHA-1, six digits, a 30-second period and a one-step tolerance; the used counter is stored so a code cannot be replayed. Secrets are AES-256-GCM encrypted with a key derived from `JWT_SECRET`, and MFA challenges are high-entropy one-time tokens stored only as hashes.

The JWT remains an 8-hour hard cap, but the database session closes after 20 idle minutes by default. Reading admin data — including dashboard polling — does not refresh the idle window; clicks, keystrokes and tab focus send a throttled `/admin/activity` ping that does. Logout revokes the session server-side. The frontend timer mirrors the server limit but is not authoritative. Changing `JWT_SECRET` invalidates stored TOTP secrets and requires clearing `admin_mfa` for re-enrollment.
