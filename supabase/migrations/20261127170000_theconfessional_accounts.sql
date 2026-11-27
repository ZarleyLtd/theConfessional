-- Connect-style user accounts: nickname + password, one-time invite and reset codes, sessions.
-- Each account is linked to one bar-bill name in config_names and has a level: 'user' or 'admin'.
-- Admin sessions are required for the God Mode (poweruser) API actions.

create table if not exists "theConfessional".accounts (
  id uuid primary key default gen_random_uuid(),
  nickname text not null,
  password_hash text not null,
  config_name text not null,
  level text not null default 'user',
  disabled_at timestamptz null,
  last_seen_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint accounts_nickname_unique unique (nickname),
  constraint accounts_config_name_unique unique (config_name),
  constraint accounts_nickname_format check (nickname ~ '^[a-z0-9]{3,20}$'),
  constraint accounts_level_check check (level in ('user', 'admin')),
  constraint accounts_config_name_fk foreign key (config_name)
    references "theConfessional".config_names (name) on update cascade on delete cascade
);

-- purpose 'register': config_name + level say what the new account will be.
-- purpose 'reset': account_id says whose password the code resets.
create table if not exists "theConfessional".invites (
  id uuid primary key default gen_random_uuid(),
  purpose text not null check (purpose in ('register', 'reset')),
  code_hash text not null unique,
  config_name text null,
  level text not null default 'user' check (level in ('user', 'admin')),
  account_id uuid null,
  expires_at timestamptz not null,
  used_at timestamptz null,
  created_at timestamptz not null default now(),
  constraint invites_config_name_fk foreign key (config_name)
    references "theConfessional".config_names (name) on update cascade on delete cascade,
  constraint invites_account_fk foreign key (account_id)
    references "theConfessional".accounts (id) on delete cascade,
  constraint invites_target_check check (
    (purpose = 'register' and config_name is not null)
    or (purpose = 'reset' and account_id is not null)
  )
);

create table if not exists "theConfessional".sessions (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_seen_at timestamptz not null default now(),
  revoked_at timestamptz null,
  constraint sessions_account_fk foreign key (account_id)
    references "theConfessional".accounts (id) on delete cascade
);

create index if not exists idx_invites_pending
  on "theConfessional".invites (expires_at)
  where used_at is null;

create index if not exists idx_sessions_account
  on "theConfessional".sessions (account_id);

alter table "theConfessional".accounts enable row level security;
alter table "theConfessional".invites enable row level security;
alter table "theConfessional".sessions enable row level security;

-- Only the Edge Function (service role) touches these tables.
revoke all on
  "theConfessional".accounts,
  "theConfessional".invites,
  "theConfessional".sessions
from anon, authenticated;

grant select, insert, update, delete on
  "theConfessional".accounts,
  "theConfessional".invites,
  "theConfessional".sessions
to service_role;
