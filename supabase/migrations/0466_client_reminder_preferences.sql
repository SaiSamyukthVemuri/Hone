-- ORDER: apply this BEFORE the application change ships
-- Install before the reminder worker and portal. A missing choice preserves
-- existing eligibility. A choice can only restrict delivery, never grant consent.
begin;
set local lock_timeout = '5s';

create table public.client_reminder_preferences (
  studio_id uuid not null,
  client_id uuid not null,
  reminder text not null check (reminder in ('email_24h','email_2h','sms_24h','sms_2h','email_rebooking')),
  enabled boolean not null,
  updated_at timestamptz not null default now(),
  primary key (studio_id, client_id, reminder),
  constraint client_reminder_preferences_same_studio_fk
    foreign key (studio_id, client_id) references public.clients (studio_id, id) on delete cascade
);

alter table public.client_reminder_preferences enable row level security;
revoke all on public.client_reminder_preferences from public, anon, authenticated, service_role;
grant select, insert, update on public.client_reminder_preferences to service_role;
commit;
