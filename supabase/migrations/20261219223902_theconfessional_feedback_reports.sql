-- Feedback reports: bugs and ideas sent with the in-app report button, with what the reporter was
-- looking at. Spec: cursor-sites-shared/feedback/FEEDBACK_REPORT.md. Written only by
-- theconfessional-api (service role): RLS on, no policies. Pictures live in the private bucket
-- theconfessional-feedback at <reportId>/<n>.jpg and are served through signed URLs.
-- No tenant: the app is one group. reporter_handle holds the account's nickname (the column name
-- is the shared one the feedback-review skill queries).

create table "theConfessional".feedback_reports (
  id uuid primary key default gen_random_uuid(),
  account_id uuid null references "theConfessional".accounts (id) on delete set null,
  reporter_handle text not null,
  reporter_role text not null,
  kind text not null,
  description text not null,
  page text null,
  url text null,
  app_version text null,
  context jsonb not null default '{}'::jsonb,
  page_text text null,
  image_paths text[] not null default '{}',
  status text not null default 'new',
  review_note text null,
  plan_ref text null,
  duplicate_of uuid null references "theConfessional".feedback_reports (id) on delete set null,
  reviewed_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint feedback_reports_kind_check check (kind in ('bug', 'idea')),
  constraint feedback_reports_status_check
    check (status in ('new', 'planned', 'done', 'declined', 'duplicate')),
  constraint feedback_reports_role_check check (reporter_role in ('admin', 'user')),
  constraint feedback_reports_images_check check (cardinality(image_paths) <= 3)
);

comment on table "theConfessional".feedback_reports is
  'Bug and idea reports sent from the app, with captured context. Reviewed by the feedback-review skill.';
comment on column "theConfessional".feedback_reports.reporter_handle is
  'The reporting account''s nickname.';
comment on column "theConfessional".feedback_reports.context is
  'Captured details: device, scroll, open dialogs, field values, page extras.';
comment on column "theConfessional".feedback_reports.review_note is
  'Written by the reviewer for the reporter, in plain language.';
comment on column "theConfessional".feedback_reports.plan_ref is
  'Where the work is planned or done: docs/plans/feedback-<date>.md#item-n, later a commit.';

create index feedback_reports_status_idx on "theConfessional".feedback_reports (status, created_at desc);
create index feedback_reports_account_idx on "theConfessional".feedback_reports (account_id, created_at desc);
create index feedback_reports_duplicate_idx on "theConfessional".feedback_reports (duplicate_of);

alter table "theConfessional".feedback_reports enable row level security;

-- Only the Edge Function (service role) touches this table.
revoke all on "theConfessional".feedback_reports from anon, authenticated;
grant select, insert, update, delete on "theConfessional".feedback_reports to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('theconfessional-feedback', 'theconfessional-feedback', false, 1048576,
   array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
