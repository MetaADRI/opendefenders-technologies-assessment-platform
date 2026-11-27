# AssessHub

A monitored online assessment platform for **OpenDefenders Technologies**. Candidates request access, wait for admin approval, enter their details, accept the rules and sit a server-timed exam. The admin approves candidates, watches activity, marks written answers and exports results.

- Static multi-page frontend (no build step) — Cloudflare Pages
- Node 20 / Express API — Render
- PostgreSQL — Neon

The full product contract is in [SPEC.md](SPEC.md); implementation choices are in [DECISIONS.md](DECISIONS.md).

## Layout

```
/frontend              static site (HTML + shared CSS/JS modules)
  admin/               admin pages
  assets/css/          theme, effects, exam and admin styles
  assets/js/           config, api helper, theme, effects, audio, page scripts
/backend               Express API
  src/routes/          public, candidate (exam engine), admin, accounts
  src/services/        expiry helpers, scoring and result payloads
  test/                node:test unit and API integration suites
/db/001_init.sql       original schema (auto-migrated on start)
/db/003_accounts_and_results.sql  additive accounts/results schema (auto-migrated on start)
/db/004_claim_codes_and_reviews.sql  additive claim-code and review-request schema (auto-migrated on start)
/db/006_introduction_it_binary_assessment.sql  additive, unpublished Session 1 assessment seed
normalise-ransomware-marks.sql    opt-in data fix for databases created before the 1-mark change
render.yaml            Render blueprint
```

## Local setup

Requirements: Node 20+ and a PostgreSQL database (local or a free Neon project).

```bash
cd backend
npm install

# 1. Environment
cp ../.env.example .env
```

Edit `backend/.env`:

```
DATABASE_URL=postgresql://…        # Neon pooled URL, sslmode=require
JWT_SECRET=<long random string>
ADMIN_EMAIL=you@example.com
ADMIN_PASSWORD_HASH=<generated below>
FRONTEND_ORIGIN=http://localhost:8080
# Optional, with defaults:
GRADE_BANDS=
CANDIDATE_SESSION_HOURS=12
RECOVERY_TTL_MINUTES=30
```

`GRADE_BANDS` is a JSON array such as `[{"grade":"A+","min":75},{"grade":"A","min":70},{"grade":"B","min":60},{"grade":"C","min":50},{"grade":"D","min":40},{"grade":"F","min":0}]`. Leave it blank to use those defaults.

Generate the password hash:

```bash
npm run hash-password -- "a-strong-password"
# copy the printed ADMIN_PASSWORD_HASH=… line into .env
```

Create the schema and seed data:

```bash
npm run seed     # runs migrations, then creates the two draft tests (idempotent)
npm start        # http://localhost:4000 — health at /api/health
```

Serve the frontend from a second terminal (any static server):

```bash
cd frontend
python -m http.server 8080
# or: npx serve . -l 8080
```

Open <http://localhost:8080>. Students first see the landing page; **Go to tests** opens the published assessment list. `frontend/assets/js/config.js` already points at `http://localhost:4000` for local work.

To try the full flow: sign in at `/admin/login.html`, go to **Tests**, publish **Demo Test**, then request access to it from the candidate home page. In development, any `http://localhost:*` origin is accepted by CORS; production only accepts `FRONTEND_ORIGIN`.

Useful scripts (all in `backend/`):

| Command | Purpose |
|---|---|
| `npm start` | run the API (migrations on boot) |
| `npm run dev` | start with `--watch` |
| `npm test` | unit tests + end-to-end API suite on embedded Postgres |
| `npm run migrate` | run migrations only |
| `npm run seed` | create the seeded tests if missing |
| `npm run recompute-results` | recalculate stored scores/grades after a marks repair |
| `npm run hash-password -- "…"` | print `ADMIN_PASSWORD_HASH` |

## First test setup

1. Sign in, open **Tests → Ransomware Defence Practitioner Assessment**.
2. This assessment is for Advanced Ransomware Training in Windhoek at Hotel Thuringerhof, 23–27 November 2026. The server enforces a 60-minute overall limit. Section timers total 56 minutes 15 seconds: 30 seconds per MCQ, 1 minute 45 seconds per short answer (50-word limit), and 5 minutes per essay (100-word limit), with two essays selected.
3. Check the section settings, marks, violation policy and instructions. The computed maximum duration is shown next to the save button.
4. The assessment is seeded with 60 questions. Review them in the question manager and edit as needed. The importer remains available for future changes; it previews row errors and existing-number conflicts before saving.
5. Add or edit questions and reorder them with the arrow buttons. Question numbers are global within the test.
6. Publish the test. It now appears on the candidate tests page.
7. Keep `admin/dashboard.html` open during the exam. Approve requests as they arrive.

The **Introduction to IT: How Computers Work & Binary** Session 1 assessment is also added automatically as an unpublished draft by database migration `006_introduction_it_binary_assessment.sql`. It has 10 timed MCQs, 15 compulsory written questions (typed matching/categorisation, eight binary conversions, and three short responses), and one optional extension challenge. The compulsory sections total 50 marks; the extension is worth 2. It follows the supplied Session 1 topic outline; the original paper exam was not included, so exact wording equivalence still needs review against that paper. Review the draft in **Tests** before publishing it.

### Candidate accounts and results

Registration is optional and never blocks an exam. A candidate can keep an attempt token-only flow, then use **Keep this result** on `finished.html` to create an account or sign in and claim that submitted attempt. Claiming requires the secret attempt token and a matching email; there is no name-based matching. Active attempts cannot be linked.

Candidates can return through `/account/login.html` to `/dashboard.html` to see attempts, status, released reports, a performance snapshot and an anonymous leadership scoreboard. The scoreboard uses generated aliases such as `Candidate 014`, shows one best released result per candidate and never shows names, emails or candidate IDs. Reports are available only after an admin releases them on the attempt detail page. Admin release remarks are shown in the report. Answer keys/model answers are hidden by default and appear only when the test's **Show answer keys** setting is enabled. A released report also lets the candidate request a whole-result or per-question review; the request appears on the attempt detail page for an admin response.

The **I attempted a test before** tab checks whether an email has claimable attempts without revealing attempt details. If attempts exist, the candidate must enter a one-time admin-issued claim code before creating an account; the code links all unlinked attempts for that email and the candidate lands on the dashboard. If no attempts exist, the page says `No test attempted. Create an account.` Admins can issue these codes from attempt detail or `admin/candidates.html`, link an unsafe/unclaimable submitted attempt using an existing candidate account, and issue a one-time recovery code from `admin/candidates.html`. All linking, claim-code, recovery, review, marking and release actions are audited.

If an existing database was seeded before the ransomware assessment changed to 1 mark per written question, run `normalise-ransomware-marks.sql` manually during a maintenance window (it refuses while active attempts exist), then run `npm run recompute-results`. The script is deliberately outside `db/` and is never applied automatically. The API also recomputes stored grades from percentages on startup using the current `GRADE_BANDS`, so databases that applied `003` before the grade backfill are corrected on the next deploy.

### Import format

CSV header:

```
section_code,number,type,prompt,option_a,option_b,option_c,option_d,correct,marks,model_answer
A,1,mcq,"What does RPO measure?",Time to restore,Acceptable data loss,Cost,Number of backups,B,1,
B,41,short,Explain chain of custody.,,,,,,2,A written record of who held the evidence and when.
```

JSON:

```json
[
  {
    "section": "A", "number": 1, "type": "mcq",
    "prompt": "What does RPO measure?",
    "options": { "A": "Time to restore", "B": "Acceptable data loss", "C": "Cost of recovery", "D": "Number of backups" },
    "correct": "B", "marks": 1
  },
  {
    "section": "B", "number": 41, "type": "short",
     "prompt": "Explain chain of custody.", "marks": 1,
     "model_answer": "A written record of who held the evidence and when…"
  }
]
```

Rules: `type` must match the section type, MCQ needs at least two options and one correct letter, numbers must be positive and unused in that test.

## Deployment

### 1. Neon (database)

1. Create a Neon project and database.
2. Copy the **pooled** connection string and keep `sslmode=require`.
3. Nothing else to do: the API runs `db/*.sql` on boot and records applied migrations.

Free Neon computes can pause; the first request after a pause is slow. Warm the API before exam day.

### 2. Render (API)

Either use the blueprint (`render.yaml` at the repo root: **New → Blueprint**) or create a web service manually:

- Root directory: `backend`
- Build: `npm ci`
- Start: `node src/server.js`
- Health check: `/api/health`
- Environment: `NODE_ENV=production`, `DATABASE_URL`, `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH`, `FRONTEND_ORIGIN`, `TRUST_PROXY=true`; optional `GRADE_BANDS`, `CANDIDATE_SESSION_HOURS`, `RECOVERY_TTL_MINUTES`, `ADMIN_SESSION_HOURS`, `ADMIN_IDLE_MINUTES`, `ADMIN_MFA_CHALLENGE_MINUTES`

Generate `ADMIN_PASSWORD_HASH` locally with `npm run hash-password -- "…"` and paste the printed value (including the `$2…` prefix).

Run the seed once from the Render shell after the first deploy:

```bash
npm run seed
```

Then verify `https://YOUR-SERVICE.onrender.com/api/health` returns `{"ok":true,...}`.

Free Render instances sleep. Before an exam, open `/api/health` a few minutes early to warm the service.

### 3. Cloudflare Pages (frontend)

1. Connect the repo, **no build command**, output directory `frontend`.
2. Edit `frontend/assets/js/config.js` so `API_BASE` is your Render URL (no trailing slash) and push.
3. `frontend/_headers` adds `X-Content-Type-Options`, `Referrer-Policy`, a CSP and `noindex` for `/admin/*`. The CSP allows `https:` in `connect-src` because the API URL is configured in JS; tighten it to the exact Render origin if you prefer.
4. Set Render's `FRONTEND_ORIGIN` to the Pages URL (e.g. `https://assesshub.pages.dev`). A custom domain needs its own exact origin; comma-separate multiple origins.

### After deployment checklist

- [ ] `/api/health` is OK and `database: "up"`.
- [ ] Admin login works; the email matches `ADMIN_EMAIL`.
- [ ] First admin sign-in shows the QR enrollment, Google Authenticator scans it, and the 6-digit code confirms.
- [ ] A second device can sign in with password plus the current 6-digit code.
- [ ] Seed ran; both tests exist.
- [ ] Publish a test and open the site as a candidate.
- [ ] CORS allows the site and rejects anything else.
- [ ] Register/sign in, claim a submitted attempt, release it as admin, and open `/result.html`.
- [ ] Confirm answer keys stay hidden unless **Show answer keys** is enabled.
- [ ] A full dry run with one candidate before exam day.

## Monitoring and privacy

The exam page logs only: tab hidden/visible and time away, window blur/focus, fullscreen exit, copy/cut/paste attempts (never content), right-click, blocked shortcuts, Print Screen, page exit, missed heartbeats, refresh (server-detected), and server-side question served/answered/expired events. No keystrokes, clipboard contents, screen, camera or microphone. Candidates see a disclosure and must tick consent; `consent_at` is stored. Deleting an attempt removes its answers, events and scores.

## Known limitations

- Browser monitoring is a **deterrent and a log, not an unbreakable lock**. It cannot stop photos of the screen, a second device, OS-level screenshots, or a determined technical user. Do not claim otherwise.
- Tab/window detection can produce false alarms (notifications, OS pop-ups). Review the log before deciding.
- An internet drop followed by a reload still triggers the refresh lock. The admin can allow a rewrite, which creates a new attempt and keeps the old one for audit.
- Free hosting tiers cold-start. Warm the API and do a full dry run before the exam.
- Admin TOTP secrets are encrypted with a key derived from `JWT_SECRET`; changing `JWT_SECRET` invalidates the stored secret and requires clearing the `admin_mfa` row for re-enrollment.
- `npm test` runs unit tests plus API integration suites against an embedded Postgres (PGlite, dev-only): real migrations, the candidate flow, deadline grace and expiry, the essay limit, the refresh lock and rewrite, MCQ scoring, marking, candidate accounts/claiming/recovery/linking, claim codes, anonymous leaderboard, review requests, result release, admin TOTP enrollment/verification/idle timeout and the CSV export. Neon/Render hosting itself is not exercised, so still do a dry run in the deployed environment.
- Accounts are for retrieving and protecting results, not for forcing registration. A lost attempt token cannot be recovered by name; an admin must verify identity and issue a claim code or link the submitted attempt.
- `normalise-ransomware-marks.sql` is opt-in and only for databases seeded with the older 2/15-mark values. It is not a migration and must be reviewed before use.

## Manual QA checklist

Candidate:

- [ ] Only published tests appear; requesting access requires a name.
- [ ] Waiting page polls and moves forward on approval; denied and locked states show correctly.
- [ ] Details form validates; country list starts with Namibia and Zambia.
- [ ] Instructions render, consent is required, sound check plays, Start enters fullscreen where allowed.
- [ ] MCQ: one question only in the DOM, ring counts down and changes colour, timeout advances automatically, keyboard 1–4 / A–D and Enter work.
- [ ] Written: numbers only until opened, timer starts on open, tick plays, autosave indicator updates, submit locks, timeout auto-submits and locks.
- [ ] Only two essays can be opened; the rest show Locked.
- [ ] Finish warns about unused essays and refuses while Section B is incomplete.
- [ ] Tab switch/blur/fullscreen exit/copy/paste/right-click are blocked or logged; paste into the textarea is blocked.
- [ ] Refreshing the exam page shows the locked screen.
- [ ] Finished page shows no score, but offers **Keep this result** and links to sign in.
- [ ] Register/sign in, see the attempt on the dashboard, and confirm unreleased reports stay hidden.
- [ ] A mismatched email cannot claim an attempt with someone else's token.
- [ ] `I attempted a test before` reports no attempts for a new email and requires an admin code for emails with unlinked attempts.
- [ ] Dashboard shows remarks, performance snapshot and an anonymous leaderboard with the signed-in attempt highlighted.
- [ ] A released report can submit a question review request and show the admin response after submission.

Admin:

- [ ] First sign-in enrols Google Authenticator with a scannable QR code and manual setup key.
- [ ] Subsequent sign-ins require a 6-digit code that refreshes every 30 seconds.
- [ ] Leaving the admin dashboard idle for 20 minutes signs it out and requires password plus a fresh code; background polling does not extend the session, but clicks/keys do.
- [ ] Sign out revokes the admin session server-side.
- [ ] Create, rename, publish, duplicate and archive a test.
- [ ] Sections save and the computed maximum duration updates.
- [ ] Add/edit/delete/reorder questions; CSV and JSON import preview then commit.
- [ ] Approve/deny requests; dashboard chimes and flashes on a new request.
- [ ] Live table shows current question, violations and last heartbeat.
- [ ] Attempt detail shows the timeline, answers, auto-score, marking panel, applicable maximum, totals, percentage and grade.
- [ ] Marking after release updates the report and logs an audit event.
- [ ] Release/withdraw with remarks; candidates see the report only while released.
- [ ] Candidate directory shows accounts, issues one-time recovery codes and can issue claim codes by attempt email.
- [ ] Attempt detail shows review requests and can resolve or reject them with a candidate-facing response.
- [ ] Legacy submitted attempts can be linked by candidate ID, but active attempts are refused.
- [ ] Show answer keys is off by default and only changes reports when enabled.
- [ ] Cancel, allow rewrite and delete behave as described; rewrite moves the candidate on.
- [ ] CSV export downloads.

Visual and accessibility:

- [ ] Light and dark themes persist across pages.
- [ ] Orbs/neon are subtle; reduce-effects toggle works; `prefers-reduced-motion` disables animation.
- [ ] Music toggle, tick toggle and volume work and persist.
- [ ] Phone width: nav, forms, tables and exam timers remain usable.
- [ ] Focus rings are visible; timers announce at 60/30/10 seconds.

## Troubleshooting

- **“Cannot reach the server”** — `API_BASE` in `frontend/assets/js/config.js` or the API is asleep/down. If the admin page loaded before a config change, hard-refresh and purge Cloudflare's cached `/assets/*.js`.
- **CORS error in production** — set `FRONTEND_ORIGIN` to the exact Pages origin (scheme + host, no trailing slash) and redeploy the API.
- **“Result not available yet”** — the admin has not released that attempt, or it was withdrawn.
- **Claim says token/email mismatch** — the account email must match the attempt email exactly; an admin can link by candidate ID after verification.
- **Claim code is invalid or expired** — codes are one-time, expire after `RECOVERY_TTL_MINUTES`, and only work when that email still has unlinked attempts; issue a new code from attempt detail or the candidate directory.
- **Login fails** — `ADMIN_EMAIL` must match exactly, and the hash must come from `npm run hash-password`, not a plain password.
- **“Test not available”** — publish the test first and make sure it has questions.
- **Wrong timings** — edit the section times in minutes; the server stores seconds.
