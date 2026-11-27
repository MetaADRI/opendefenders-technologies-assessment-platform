create table if not exists admin_mfa (
  email text primary key,
  secret_ciphertext text not null,
  last_counter bigint not null default 0,
  created_at timestamptz not null default now(),
  confirmed_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists admin_mfa_challenges (
  token_hash text primary key,
  email text not null,
  purpose text not null check (purpose in ('enroll', 'verify')),
  secret_ciphertext text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);

create index if not exists admin_mfa_challenges_email_idx on admin_mfa_challenges (email, used_at, expires_at);

create table if not exists admin_sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  email text not null,
  created_at timestamptz not null default now(),
  last_activity_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);

create index if not exists admin_sessions_activity_idx on admin_sessions (token_hash, last_activity_at, expires_at, revoked_at);
