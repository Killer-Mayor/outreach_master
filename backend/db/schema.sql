create extension if not exists pgcrypto;

create table if not exists public.users (
  id uuid primary key default gen_random_uuid(),
  google_id text unique not null,
  email text unique not null,
  google_access_token text,
  google_refresh_token text,
  google_token_expires_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.campaigns (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  name text not null,
  subject_template text not null,
  body_template text not null,
  status text not null default 'draft'
    check (status in ('draft', 'sending', 'sent', 'paused')),
  created_at timestamptz not null default now()
);

create table if not exists public.recipients (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  email text not null,
  variables jsonb not null default '{}'::jsonb,
  status text not null default 'pending'
    check (status in ('pending', 'sent', 'opened', 'clicked', 'replied', 'bounced')),
  sent_at timestamptz,
  opened_at timestamptz,
  clicked_at timestamptz,
  replied_at timestamptz,
  open_count integer not null default 0,
  click_count integer not null default 0,
  message_id text,
  thread_id text
);

create table if not exists public.followup_rules (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  step integer not null,
  delay_days integer not null check (delay_days > 0),
  trigger text not null check (trigger in ('no_open', 'no_reply')),
  subject_template text not null,
  body_template text not null,
  unique (campaign_id, step)
);

create table if not exists public.followup_sends (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references public.recipients(id) on delete cascade,
  rule_id uuid not null references public.followup_rules(id) on delete cascade,
  scheduled_for timestamptz not null,
  sent_at timestamptz,
  status text not null default 'scheduled'
    check (status in ('scheduled', 'sent', 'cancelled', 'failed')),
  unique (recipient_id, rule_id)
);

create table if not exists public.tracked_emails (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  recipient_email text,
  subject text,
  message_id text,
  thread_id text,
  open_count integer not null default 0,
  click_count integer not null default 0,
  last_opened_at timestamptz,
  sent_at timestamptz not null default now()
);

create index if not exists campaigns_user_id_idx on public.campaigns(user_id);
create index if not exists recipients_campaign_id_idx on public.recipients(campaign_id);
create index if not exists recipients_status_idx on public.recipients(status);
create index if not exists followup_rules_campaign_id_idx on public.followup_rules(campaign_id);
create index if not exists followup_sends_status_scheduled_for_idx
  on public.followup_sends(status, scheduled_for);
create index if not exists followup_sends_rule_id_idx on public.followup_sends(rule_id);
create index if not exists tracked_emails_user_sent_idx
  on public.tracked_emails(user_id, sent_at desc);

alter table public.users enable row level security;
alter table public.campaigns enable row level security;
alter table public.recipients enable row level security;
alter table public.followup_rules enable row level security;
alter table public.followup_sends enable row level security;
alter table public.tracked_emails enable row level security;

grant select, insert, update, delete on public.users to service_role;
grant select, insert, update, delete on public.campaigns to service_role;
grant select, insert, update, delete on public.recipients to service_role;
grant select, insert, update, delete on public.followup_rules to service_role;
grant select, insert, update, delete on public.followup_sends to service_role;
grant select, insert, update, delete on public.tracked_emails to service_role;

-- This app intentionally keeps browser clients off the Supabase Data API.
-- The FastAPI backend uses the service role key server-side and enforces
-- Google-account ownership before reading or mutating user data.
