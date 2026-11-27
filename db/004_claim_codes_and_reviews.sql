create table if not exists account_claim_codes (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  token_hash text not null unique,
  created_by text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);

create index if not exists account_claim_codes_email_idx on account_claim_codes (lower(email), used_at, expires_at);

create table if not exists grade_review_requests (
  id uuid primary key default gen_random_uuid(),
  attempt_id uuid not null references attempts(id) on delete cascade,
  candidate_id uuid not null references candidates(id) on delete cascade,
  question_id uuid references questions(id) on delete set null,
  message text not null,
  status text not null default 'open' check (status in ('open', 'resolved', 'rejected')),
  response text not null default '',
  resolved_at timestamptz,
  resolved_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists grade_review_requests_attempt_idx on grade_review_requests (attempt_id, created_at);
create index if not exists grade_review_requests_status_idx on grade_review_requests (status, created_at);
