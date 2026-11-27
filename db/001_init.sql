create extension if not exists pgcrypto;

create table if not exists tests (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text default '',
  instructions_md text default '',
  status text not null default 'draft' check (status in ('draft','published','archived')),
  settings jsonb not null default '{"violation_policy":"warn","violation_limit":5,"shuffle_options":false}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists sections (
  id uuid primary key default gen_random_uuid(),
  test_id uuid not null references tests(id) on delete cascade,
  code text not null,
  title text not null,
  type text not null check (type in ('mcq','short','essay')),
  time_per_question_sec int not null,
  mandatory boolean not null default true,
  choose_n int,
  marks_per_question numeric not null default 1,
  position int not null,
  unique (test_id, code)
);

create table if not exists questions (
  id uuid primary key default gen_random_uuid(),
  test_id uuid not null references tests(id) on delete cascade,
  section_id uuid not null references sections(id) on delete cascade,
  number int not null,
  prompt text not null,
  marks numeric,
  model_answer text,
  created_at timestamptz not null default now(),
  unique (test_id, number)
);

create table if not exists options (
  id uuid primary key default gen_random_uuid(),
  question_id uuid not null references questions(id) on delete cascade,
  label char(1) not null,
  text text not null,
  is_correct boolean not null default false,
  position int not null
);

create table if not exists attempts (
  id uuid primary key default gen_random_uuid(),
  test_id uuid not null references tests(id),
  token_hash text not null,
  full_name text not null,
  email text, organisation text, country text, phone text, job_title text,
  status text not null default 'requested',
  supersedes_attempt_id uuid references attempts(id),
  requested_at timestamptz not null default now(),
  approved_at timestamptz, details_at timestamptz, consent_at timestamptz,
  started_at timestamptz, finished_at timestamptz, last_heartbeat_at timestamptz,
  overall_deadline_at timestamptz,
  connect_count int not null default 0,
  ip text, user_agent text,
  mcq_score numeric, written_score numeric, total_score numeric,
  results_released boolean not null default false,
  admin_note text
);

create table if not exists attempt_questions (
  id uuid primary key default gen_random_uuid(),
  attempt_id uuid not null references attempts(id) on delete cascade,
  question_id uuid not null references questions(id),
  served_at timestamptz not null,
  deadline_at timestamptz not null,
  status text not null default 'served' check (status in ('served','answered','expired','locked')),
  unique (attempt_id, question_id)
);

create table if not exists answers (
  id uuid primary key default gen_random_uuid(),
  attempt_id uuid not null references attempts(id) on delete cascade,
  question_id uuid not null references questions(id),
  option_id uuid references options(id),
  text_answer text,
  submitted_at timestamptz,
  auto_submitted boolean not null default false,
  score numeric, marker_comment text, marked_at timestamptz,
  unique (attempt_id, question_id)
);

create table if not exists proctor_events (
  id bigserial primary key,
  attempt_id uuid not null references attempts(id) on delete cascade,
  type text not null,
  occurred_at timestamptz not null default now(),
  duration_ms int,
  meta jsonb default '{}'
);
create index if not exists proctor_events_attempt_idx on proctor_events (attempt_id, occurred_at);
create index if not exists attempts_test_status_idx on attempts (test_id, status);

create table if not exists admin_audit (
  id bigserial primary key,
  action text not null,
  attempt_id uuid,
  at timestamptz not null default now(),
  meta jsonb default '{}'
);
