-- Additive accounts / results migration. No existing rows are deleted or rewritten.
-- New columns are nullable or defaulted so attempts that are currently in progress
-- keep working with the unchanged token-based exam flow.

create table if not exists candidates (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  password_hash text not null,
  full_name text not null,
  organisation text not null default '',
  country text not null default '',
  phone text not null default '',
  job_title text not null default '',
  status text not null default 'active' check (status in ('active','disabled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_login_at timestamptz
);
create unique index if not exists candidates_email_lower_idx on candidates (lower(email));

create table if not exists candidate_sessions (
  id uuid primary key default gen_random_uuid(),
  candidate_id uuid not null references candidates(id) on delete cascade,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index if not exists candidate_sessions_candidate_idx on candidate_sessions (candidate_id);

create table if not exists candidate_tokens (
  id uuid primary key default gen_random_uuid(),
  candidate_id uuid not null references candidates(id) on delete cascade,
  token_hash text not null unique,
  type text not null check (type in ('password_reset','email_verification')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  request_ip text
);
create index if not exists candidate_tokens_candidate_idx on candidate_tokens (candidate_id, type);

alter table attempts add column if not exists candidate_id uuid references candidates(id);
alter table attempts add column if not exists linked_at timestamptz;
alter table attempts add column if not exists link_method text;
alter table attempts add column if not exists release_remarks text;
alter table attempts add column if not exists released_at timestamptz;
alter table attempts add column if not exists max_marks numeric;
alter table attempts add column if not exists percentage numeric;
alter table attempts add column if not exists grade text;
alter table attempts add column if not exists scores_updated_at timestamptz;

alter table answers add column if not exists max_marks numeric;

-- Backfill only the newly added columns. Existing scores, answers, events and
-- audit rows are untouched.
update answers a
   set max_marks = coalesce(q.marks, s.marks_per_question)
  from questions q
  join sections s on s.id = q.section_id
 where a.question_id = q.id and a.max_marks is null;

with served as (
  select aq.attempt_id,
         coalesce(q.marks, s.marks_per_question) as marks,
         s.choose_n,
         row_number() over (
           partition by aq.attempt_id, s.id
           order by aq.served_at, q.number
         ) as rn
    from attempt_questions aq
    join questions q on q.id = aq.question_id
    join sections s on s.id = q.section_id
), totals as (
  select attempt_id, sum(marks) as marks
    from served
   where rn <= coalesce(choose_n, rn)
   group by attempt_id
)
update attempts a
   set max_marks = t.marks
  from totals t
 where a.id = t.attempt_id and a.max_marks is null;

update attempts
   set percentage = least(100, greatest(0, round((total_score / max_marks) * 100)))
 where total_score is not null and max_marks > 0 and percentage is null;

create index if not exists attempts_candidate_idx on attempts (candidate_id, requested_at desc);
create index if not exists attempts_released_idx on attempts (results_released, finished_at desc);
