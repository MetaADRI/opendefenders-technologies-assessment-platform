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
  src/routes/          public, candidate (exam engine side), admin
  src/services/        expiry helpers and scoring
  test/                node:test unit tests
/db/001_init.sql       schema (auto-migrated on start)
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
```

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
| `npm run hash-password -- "…"` | print `ADMIN_PASSWORD_HASH` |

## First test setup

1. Sign in, open **Tests → Ransomware Defence Practitioner Assessment**.
2. This assessment is for Advanced Ransomware Training in Windhoek at Hotel Thuringerhof, 23–27 November 2026. The server enforces a 60-minute overall limit. Section timers total 56 minutes 15 seconds: 30 seconds per MCQ, 1 minute 45 seconds per short answer (50-word limit), and 5 minutes per essay (100-word limit), with two essays selected.
3. Check the section settings, marks, violation policy and instructions. The computed maximum duration is shown next to the save button.
4. The assessment is seeded with 60 questions. Review them in the question manager and edit as needed. The importer remains available for future changes; it previews row errors and existing-number conflicts before saving.
5. Add or edit questions and reorder them with the arrow buttons. Question numbers are global within the test.
6. Publish the test. It now appears on the candidate tests page.
7. Keep `admin/dashboard.html` open during the exam. Approve requests as they arrive.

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
    "prompt": "Explain chain of custody.", "marks": 2,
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
- Environment: `NODE_ENV=production`, `DATABASE_URL`, `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH`, `FRONTEND_ORIGIN`, `TRUST_PROXY=true`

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
- [ ] Seed ran; both tests exist.
- [ ] Publish a test and open the site as a candidate.
- [ ] CORS allows the site and rejects anything else.
- [ ] A full dry run with one candidate before exam day.

## Monitoring and privacy

The exam page logs only: tab hidden/visible and time away, window blur/focus, fullscreen exit, copy/cut/paste attempts (never content), right-click, blocked shortcuts, Print Screen, page exit, missed heartbeats, refresh (server-detected), and server-side question served/answered/expired events. No keystrokes, clipboard contents, screen, camera or microphone. Candidates see a disclosure and must tick consent; `consent_at` is stored. Deleting an attempt removes its answers, events and scores.

## Known limitations

- Browser monitoring is a **deterrent and a log, not an unbreakable lock**. It cannot stop photos of the screen, a second device, OS-level screenshots, or a determined technical user. Do not claim otherwise.
- Tab/window detection can produce false alarms (notifications, OS pop-ups). Review the log before deciding.
- An internet drop followed by a reload still triggers the refresh lock. The admin can allow a rewrite, which creates a new attempt and keeps the old one for audit.
- Free hosting tiers cold-start. Warm the API and do a full dry run before the exam.
- `npm test` runs unit tests plus an end-to-end API suite against an embedded Postgres (PGlite, dev-only): real migrations, the candidate flow, deadline grace and expiry, the essay limit, the refresh lock and rewrite, MCQ scoring, marking and the CSV export. Neon/Render hosting itself is not exercised, so still do a dry run in the deployed environment.
- Results are not shown to candidates yet. `results_released` is stored for the future result page.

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
- [ ] Finished page shows no score.

Admin:

- [ ] Create, rename, publish, duplicate and archive a test.
- [ ] Sections save and the computed maximum duration updates.
- [ ] Add/edit/delete/reorder questions; CSV and JSON import preview then commit.
- [ ] Approve/deny requests; dashboard chimes and flashes on a new request.
- [ ] Live table shows current question, violations and last heartbeat.
- [ ] Attempt detail shows the timeline, answers, auto-score, marking panel, totals and percentage.
- [ ] Cancel, allow rewrite and delete behave as described; rewrite moves the candidate on.
- [ ] CSV export downloads.

Visual and accessibility:

- [ ] Light and dark themes persist across pages.
- [ ] Orbs/neon are subtle; reduce-effects toggle works; `prefers-reduced-motion` disables animation.
- [ ] Music toggle, tick toggle and volume work and persist.
- [ ] Phone width: nav, forms, tables and exam timers remain usable.
- [ ] Focus rings are visible; timers announce at 60/30/10 seconds.

## Troubleshooting

- **“Cannot reach the server”** — `API_BASE` in `frontend/assets/js/config.js` or the API is asleep/down.
- **CORS error in production** — set `FRONTEND_ORIGIN` to the exact Pages origin (scheme + host, no trailing slash) and redeploy the API.
- **Login fails** — `ADMIN_EMAIL` must match exactly, and the hash must come from `npm run hash-password`, not a plain password.
- **“Test not available”** — publish the test first and make sure it has questions.
- **Wrong timings** — edit the section times in minutes; the server stores seconds.
