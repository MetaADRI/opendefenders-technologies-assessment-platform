# AssessHub — Online Assessment Platform

> Working name: **AssessHub**, branded for **OpenDefenders Technologies**.
> First test to host: **Ransomware Defence Practitioner Assessment**.
> Stack: static multi-page frontend on Cloudflare Pages, Node 20/Express API on Render, PostgreSQL on Neon.

## 1. Goal

A reusable platform for running **monitored online tests**.

- The **admin** creates and renames tests, uploads questions, approves each candidate, watches live activity, marks written answers and reads each candidate's activity log.
- **Candidates** pick a published test, enter their name, request access, wait for approval, enter details, read the rules and sit the test.
- The first test is the class assessment for the "Advanced Ransomware Training" course. The platform stays generic so more tests can be added with no code changes.

## 2. Hard architecture constraints

```
/frontend    static files for Cloudflare Pages (no build step)
/backend     Node.js 20 + Express API for Render
/db          SQL migrations for Neon Postgres
SPEC.md  DECISIONS.md  README.md
```

- Frontend is traditional multi-page HTML with shared assets: separate `.html` pages, `assets/css/*.css`, `assets/js/*.js` (ES modules). **No React/Vue/Angular, no SPA router, no bundler.** Plain HTML, CSS and vanilla JS. Every page links the shared theme, effects, audio and API helper.
- `exam.html` runs its question flow in JavaScript inside that one page (needed to animate between questions); every other step is its own page.
- Backend: Node 20, Express, `pg` (no ORM), `zod`, `helmet`, `cors`, `express-rate-limit`, `bcryptjs`, `jsonwebtoken`. Plain SQL migrations.
- One frontend config file: `frontend/assets/js/config.js` exports `API_BASE`.
- Everything works on phone and laptop (responsive).

## 3. Roles and flows

### 3.1 Candidate flow (each step a page)

| Step | Page | What happens |
|---|---|---|
| 1 | `index.html` | Published tests as cards. Light/dark toggle, music toggle. |
| 2 | modal on `index.html` | Candidate enters full name, presses **Request access**. |
| 3 | `waiting.html` | Animated waiting screen. Polls status every 3 s. Handles approved, denied, rewrite allowed, locked. |
| 4 | `details.html` | Full name (pre-filled), email, organisation, **country** (Namibia and Zambia first, then all), optional phone and job title. |
| 5 | `instructions.html` | Rules, monitoring disclosure, **I understand and agree**, sound check, **Start test**. |
| 6 | `exam.html` | The test (section 6). Requests fullscreen on start. |
| 7 | `finished.html` | Confirmation only. Scores are not shown; offers **Keep this result**. |
| 8 | `account/login.html` | Optional sign in, registration and account recovery. |
| 9 | `dashboard.html` | Candidate's attempts and statuses. |
| 10 | `result.html` | Printable report, available only after admin release. |

The candidate receives a random UUID `attempt_id` and a secret `attempt_token` when requesting access. The token is stored in `localStorage` and sent as `X-Attempt-Token` on every candidate call. Only its SHA-256 hash is stored server-side. No sequential ids. Registration is optional and never required to sit an exam.

### 3.2 Admin flow

`admin/login.html`, `admin/dashboard.html` (counters, pending requests with Approve/Deny, live attempts, chime and flash on new requests, 3 s polling), `admin/tests.html`, `admin/test-edit.html`, `admin/attempts.html`, `admin/attempt-detail.html`. All require a JWT (8 h) plus a database-backed admin session that closes after 20 idle minutes. Sign-in requires a password and a TOTP code from Google Authenticator; the first successful password sign-in shows QR enrollment.

## 4. Attempt status model

```
requested -> approved -> details_done -> ready -> in_progress -> submitted
requested -> denied
in_progress -> blocked_refresh        (page was reloaded; locked)
in_progress -> cancelled              (admin cancelled)
in_progress -> expired                (overall deadline, reserved)
blocked_refresh / cancelled -> (admin "Allow rewrite") creates a NEW attempt for the same person and test,
                                status "approved", with supersedes_attempt_id pointing to the old one
```

The old attempt is kept for audit and never overwritten.

## 5. Test structure and timing

Sections are data, not code: code, title, type (`mcq`, `short`, `essay`), questions, time per question, `mandatory`, `choose_n`, marks per question, position.

Seeded defaults for the first test:

| Section | Type | Questions | Rule | Time per question | Marks each |
|---|---|---|---|---|---|
| A | Multiple choice | 40 | All mandatory, one at a time, no backtracking | 30 seconds | 1 |
| B | Short answer | 15 | All mandatory, candidate chooses order; maximum 50 words | 1 minute 45 seconds | 1 |
| C | Essay | 5 | Choose any 2; maximum 100 words each | 5 minutes | 1 |

Applicable maximum = 40 + 15 + 2 = **57** marks. Unserved Section C questions are not counted; the three unselected essays are never zero-mark penalties. Section timers total 56 minutes 15 seconds (40x30 seconds + 15x1 minute 45 seconds + 2x5 minutes). The server enforces a hard **60-minute overall deadline**, leaving a small buffer for question changes and timer grace. The admin and candidates see the 60-minute limit.

## 6. Exam behaviour

### 6.1 Section A — multiple choice

- One question at a time; the next question is never sent until the current one is answered or expires. No back button, no review.
- 3-minute countdown as an animated circular ring: teal, amber under 60 s, red under 20 s, gentle pulse in the last 10 s.
- Confirm (or timeout) saves the answer and slides in the next question.
- Timeout without an answer records the question as unanswered and moves on automatically.
- Keys 1–4 / A–D select; Enter confirms.
- Optional per-test option shuffle (default off).

### 6.2 Sections B and C — written

- Picker of question numbers only, with status chips (available, in progress, submitted, expired, locked). Question text is hidden until chosen.
- Clicking a number starts that question's timer immediately (1 minute 45 seconds for B, 5 minutes for C). A banner says the timer started; digits plus a progress bar; soft tick each second (mutable).
- One open question at a time. Early submit or auto-submit at time end locks the question for good and returns to the picker.
- Answers autosave every 5 s so an auto-submit keeps whatever was typed.
- Section B: all 15 mandatory; finishes when all are submitted or expired.
- Section C: at most 2 essays may be opened; opening and letting one expire still uses one of the two. Other essays become locked.
- Test ends after Section C, or via **Finish test** once Section B is done (warn before finishing with unused essays).

### 6.3 Server-authoritative timers

- Serving/opening a question stores `served_at` and `deadline_at`.
- The client gets `deadline_at` plus a server-time offset (`GET /api/time`).
- An answer is accepted only if `now <= deadline_at + 2 s grace`; otherwise it is auto-submitted (written) or ignored and expired (MCQ).
- The server lazily expires overdue questions on the next request and in a periodic job, so a closed tab cannot freeze a timer.

## 7. Monitoring and anti-cheat

Monitoring is disclosed to candidates. Only the events below are logged; **no keystrokes, clipboard contents, screen, camera or microphone**.

### 7.1 Events (batch-sent every 3 s to `proctor_events`)

`tab_hidden` / `tab_visible` (with duration away), `window_blur` / `window_focus`, `fullscreen_exit`, `copy_attempt`, `cut_attempt`, `paste_attempt` (length only, never content), `context_menu`, `blocked_shortcut` (Ctrl/Cmd + C, X, V, A, P, S, U, R, F12, F5), `print_screen_key`, `page_reload_detected` (server), `page_exit`, `heartbeat_gap` (over 30 s), optional `devtools_suspected` (labelled unreliable), plus server events `question_served`, `question_answered`, `question_expired`.

### 7.2 Blocked

Text selection/copy on question text, paste/drop/cut into answer fields, right-click on the exam page, `beforeunload` prompt.

### 7.3 Refresh lock (server enforced)

- `exam.html` calls `POST /api/attempts/:id/connect` on load.
- The first connect is allowed. Any later connect for an in-progress attempt means the page was reloaded: the server sets `blocked_refresh`, logs `page_reload_detected` and returns a lock response. The page shows the locked screen.
- Admin sees it flagged and can press **Allow rewrite** (new approved attempt) or leave it.
- A heartbeat every 10 s feeds the admin live table.

### 7.4 Violation policy (per test)

`log_only`, `warn` (default: full-screen "This activity has been recorded" for 3 s after a tab switch or blocked action), or `terminate_after_n` (after N tab switches, default 5, the attempt is cancelled automatically).

## 8. Marking and results

- MCQ is auto-scored on the server. Correct answers are never sent to candidates unless a test explicitly enables **Show answer keys**.
- Short and essay answers are marked in `attempt-detail.html`: score 0–max per question and an optional comment, with word count and time used. Marking may happen before or after release and always recalculates the stored score.
- Totals: MCQ, written, total, applicable maximum, percentage and grade. Default bands are A+ 75–100%, A 70–74%, B 60–69%, C 50–59%, D 40–49%, F below 40%; `GRADE_BANDS` can override them. The API recomputes stored grades from stored percentages on startup and after marking/releasing, so band changes take effect without editing attempt rows manually.
- The admin releases results per attempt with optional remarks. Candidates see a printable report only while released; withdrawal hides it again.
- Submitted attempts can be claimed after the fact with the secret attempt token and a matching email, or linked by an admin by candidate ID. Active attempts cannot be linked and there is no name-based matching.
- CSV export: one row per attempt with details, section scores, total, violation counts and duration.

## 9. Candidate instructions (default, editable per test)

1. This test is monitored. Your activity is recorded, including switching tabs or windows, leaving fullscreen, and attempts to copy or paste. The administrator can see this log.
2. Do not switch to another tab, window or application during the test.
3. Copying and pasting are disabled. Type your own answers.
4. Do not refresh, reload or close the page. If you do, your test is locked and only the administrator can allow you to write again.
5. Section A (40 multiple choice): 30 seconds per question, one at a time; answer before continuing; no going back.
6. Section B (15 short answers): all compulsory; choose any question; maximum 50 words; the 1-minute-45-second timer starts the moment you open it; at the end your answer is submitted and locked.
7. Section C (5 essays): choose any 2; maximum 100 words; 5 minutes each; the timer starts when you open a question.
8. The maximum combined test time is 60 minutes.
9. Timers are controlled by the server; your device clock does not matter.
10. Use a stable connection, a charged device and a quiet place.
11. Ticking the box confirms you understand the rules and agree to monitoring.

## 10. UI, motion and sound

- Modern, clean, rounded cards, glass panels, Inter with system fallback.
- Light/dark themes via CSS variables on `:root[data-theme]`, persisted, system default.
- Subtle ambient layer: 6–8 blurred orbs at 0.10–0.20 opacity on 40–70 s loops; 2–3 neon blobs fading on 6–10 s cycles. CSS transform/opacity only, no rapid flashing. Respects `prefers-reduced-motion`; visible reduce-effects toggle.
- Question transitions: outgoing card slides left, fades and blurs; incoming slides from the right, ~450 ms, `cubic-bezier(0.22, 1, 0.36, 1)`.
- Timers: circular SVG ring (stroke-dashoffset) and linear bar; colour logic; screen-reader announcements at 60/30/10 s.
- Sound (Web Audio, no files): quiet ambient pad (~5%), per-second tick only while a written timer runs, on/off toggles remembered across pages, master volume slider. Browsers require a gesture, so audio starts on the first click.
- Keyboard operable, visible focus, large mobile targets.

## 11. Database

`db/001_init.sql` creates: `tests`, `sections`, `questions`, `options`, `attempts`, `attempt_questions`, `answers`, `proctor_events`, `admin_audit`, with the UUID/timestamp fields and indexes from the original brief. `db/003_accounts_and_results.sql` adds candidate accounts/sessions/tokens, attempt linking, release remarks, stored grades and `answers.max_marks`. `db/004_claim_codes_and_reviews.sql` adds hashed one-time claim codes and per-question/whole-result review requests. `db/005_admin_mfa.sql` adds admin TOTP secrets, short-lived one-time MFA challenges and revoked/idle-aware admin sessions. Migrations are idempotent and run on server start, recorded in `schema_migrations`. `normalise-ransomware-marks.sql` is an opt-in data repair outside `db/` and is never applied automatically.

## 12. API outline (JSON, `/api`)

**Public / candidate**

- `GET /health`, `GET /time`, `GET /tests` (published only)
- `POST /requests` `{test_id, full_name}` → `{attempt_id, token}`
- `GET /attempts/:id/status`, `GET /attempts/:id/instructions`
- `POST /attempts/:id/details`, `/accept-instructions`, `/start`
- `POST /attempts/:id/connect`, `/heartbeat`, `/events`
- `GET /attempts/:id/mcq/current`, `POST /attempts/:id/mcq/answer`
- `GET /attempts/:id/written/index`, `POST /:qid/open`, `PUT /:qid/draft`, `POST /:qid/submit`
- `POST /attempts/:id/finish`

**Candidate accounts (separate `X-Candidate-Token` bearer)**

- `POST /accounts/register` (optional `claim_code`), `/accounts/login`, `/accounts/logout`
- `POST /accounts/claim` (attempt token + matching email)
- `POST /accounts/attempt-lookup` (email only; reports whether claimable attempts exist)
- `POST /accounts/recovery/request`, `/accounts/recovery/confirm`
- `GET /accounts/me`, `/accounts/overview`, `/accounts/leaderboard`, `/accounts/attempts/:id/result`
- `POST /accounts/attempts`, `/accounts/attempts/:id/link`
- `GET /accounts/attempts/:id/review-requests`, `POST /accounts/attempts/:id/review-requests`

**Admin (JWT bearer)**

- `POST /admin/login` → password accepted: returns either `mfa_token` for verification or `enrollment_required` plus `mfa_token` for first setup
- `POST /admin/totp/enroll/start`, `/admin/totp/enroll/confirm`, `/admin/totp/verify`, `POST /admin/logout`
- `GET /admin/overview`, `GET /admin/me`
- Tests: list/create/read/update, publish, duplicate, sections bulk update, question CRUD + reorder, import preview/commit
- `GET /admin/requests`, approve, deny
- Attempts: list with filters, detail, events, cancel, allow-rewrite, delete, release/withdraw with remarks, mark answer, link to candidate, export CSV, issue claim code by email
- Candidates: list/search, issue one-time recovery code, issue claim code by email
- Review requests: list by status, resolve/reject with a candidate-facing response

## 13. Question import

CSV columns: `section_code,number,type,prompt,option_a,option_b,option_c,option_d,correct,marks,model_answer` (`correct` is a letter for MCQ, blank for written).

JSON array: `{"section":"A","number":1,"type":"mcq","prompt":"…","options":{"A":"…","B":"…"},"correct":"B","marks":1}` and written items may carry `model_answer`.

Validation happens before saving; the admin sees a preview with row-level errors and conflicting numbers, and must confirm.

## 14. Security and privacy

- bcrypt admin password from `ADMIN_PASSWORD_HASH`; rate-limited login; JWT HS256, 8 h; mandatory TOTP (6 digits, SHA-1, 30 s period, ±1 step), encrypted at rest with a key derived from `JWT_SECRET`; one-time hashed MFA challenges; database-backed sessions revoked on logout and idle after 20 minutes, refreshed only by explicit user activity sent to `/admin/activity`.
- Candidate tokens: 32 random bytes, only the hash stored, constant-time comparison.
- Candidate accounts: bcrypt passwords (minimum 12 characters), 32-byte session tokens stored only as hashes, rotating one-time recovery codes with a 30-minute default TTL. Issuing a new recovery code invalidates earlier codes; confirming one revokes all existing sessions. Claim codes are one-time, hashed at rest, TTL-bound and only link submitted/expired attempts with the same verified email.
- Parameterised SQL only; every body validated with zod; output escaped (no user data in `innerHTML` unescaped).
- CORS restricted to `FRONTEND_ORIGIN`; helmet; security headers in `frontend/_headers`.
- Correct answers and model answers never appear in candidate responses. Leaderboard rows are anonymous aliases only and never expose names, emails or candidate IDs.
- Collect only the declared details plus IP and user agent; disclose monitoring and store `consent_at`; admin can delete an attempt and all its data.

## 15. Deployment

Neon Postgres (pooled connection string with `sslmode=require`); Render web service rooted at `backend` (`npm ci`, `node src/server.js`, health check `/api/health`) using `render.yaml`; Cloudflare Pages with no build command and output directory `frontend`, then set `API_BASE` in `frontend/assets/js/config.js`. Render must set `DATABASE_URL`, `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH`, `FRONTEND_ORIGIN` and `TRUST_PROXY`; optional `GRADE_BANDS`, `CANDIDATE_SESSION_HOURS` and `RECOVERY_TTL_MINUTES` have safe defaults.

## 16. Seed data

- Draft "Ransomware Defence Practitioner Assessment" with Sections A/B/C, the course description, default instructions, and 60 ransomware assessment questions.
- Draft "Demo Test" with 5 sample MCQs and 2 sample short questions.
- Draft "Introduction to IT: How Computers Work & Binary" added by migration `006_introduction_it_binary_assessment.sql`, with timed MCQs, typed matching/categorisation, binary conversions, short responses and an optional extension item. It follows the user-supplied Session 1 prompt; the referenced paper exam is not included in this repository.

## 17. Known limitations

- Browser monitoring is a **deterrent and a log, not an unbreakable lock**. Photos of the screen, a second device, OS screenshots and determined technical users are not prevented.
- Tab/window detection can produce false alarms (notifications, OS pop-ups). Review the log before deciding.
- An internet drop and reload still triggers the refresh lock; the admin can allow a rewrite.
- Accounts are optional and results are not discoverable by name. A token lost before submission cannot be reconstructed; admin evidence/linking is the only recovery path.
- Free hosting tiers cold-start. Do a full dry run before exam day.
