-- 0475 (HON-260): the welcome email queue can never be blocked by failed emails.
--
-- 0430's claim took the row with the oldest coalesce(lease_until, created_at). A row that kept failing (a recipient the
-- deployment refuses, or no mail key) was re-leased every drain and still sorted ahead of a new studio's row, so up to
-- ten failing rows starved every new welcome. This migration:
--   A. adds next_attempt_at: every claim backs the row off (2^attempts minutes, at least the 10-minute lease, at most
--      6 hours), so a failing row yields and an older valid row is claimed again once its backoff has passed;
--   B. orders the untargeted claim by attempts, then created_at, so a never-tried row always goes first;
--   C. moves a row that reached the ten-attempt ceiling to the terminal status 'exhausted' instead of leaving it
--      silently unclaimable; a targeted claim (p_studio: the admin resend) ignores the backoff, never the ceiling;
--      an uncertain send whose recipient changed is held ('unconfirmed') and the claim moves on to the next owed row,
--      so one held row never ends a drain;
--   D. adds hone_stuck_email_counts(), a read-only, service-role-only count of exhausted welcomes, welcomes unsent
--      after an hour and subscription notices overdue by an hour, for the operator alert and monitoring. Counts only.
-- ORDER: apply this BEFORE the application change ships
-- (this PR changes no app code; the claim keeps its signature and result shape, and the operator alert that will read
-- hone_stuck_email_counts() ships after this is applied).
begin;

set local lock_timeout = '5s';

do $$
begin
  if not exists (select from pg_catalog.pg_attribute where attrelid='public.pending_invitations'::regclass
                 and attname='expires_at' and attnotnull and not attisdropped) then
    raise exception '0475 requires 0447 invitation expiry' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from pg_catalog.pg_proc p
                  where p.oid = pg_catalog.to_regprocedure('public.claim_studio_welcome_email(uuid)')
                    and pg_catalog.md5(p.prosrc) = '106a1974462ad41791a7462a87b327d5') then
    raise exception '0475: the welcome claim is not the 0430 body this migration replaces' using errcode = 'check_violation';
  end if;
  if to_regprocedure('public.hone_stuck_email_counts()') is not null then
    raise exception '0475: hone_stuck_email_counts already exists' using errcode = 'check_violation';
  end if;
end;
$$;

-- A and C.
alter table public.studio_welcome_emails add column next_attempt_at timestamptz;
alter table public.studio_welcome_emails drop constraint studio_welcome_emails_status_check;
alter table public.studio_welcome_emails
  add constraint studio_welcome_emails_status_check check (status in ('pending','sending','sent','unconfirmed','exhausted'));
create index studio_welcome_emails_due on public.studio_welcome_emails(attempts, created_at)
  where status in ('pending','sending');

-- Invitation expiry follows 0447. Never redirect a retry whose original delivery is uncertain.
create or replace function public.claim_studio_welcome_email(p_studio uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  w public.studio_welcome_emails;
  token uuid := gen_random_uuid();
  studio_name text;
  recipient text;
  owner_name text;
  invited boolean := false;
begin
  update public.studio_welcome_emails set status='unconfirmed', lease=null, lease_until=null
   where status='sending' and (lease_until is null or lease_until < now())
     and first_send_at <= now() - interval '23 hours';
  update public.studio_welcome_emails set status='exhausted', lease=null, lease_until=null, next_attempt_at=null
   where status in ('pending','sending') and attempts >= 10 and (lease_until is null or lease_until < now());
  -- A held uncertain send leaves the owed set, so the claim moves on to the next row instead of ending the drain.
  loop
  token := gen_random_uuid(); recipient := null; owner_name := null; invited := false;
  select * into w from public.studio_welcome_emails
   where (p_studio is null or studio_id=p_studio) and status in ('pending','sending') and attempts < 10
     and (lease_until is null or lease_until < now())
     and (p_studio is not null or next_attempt_at is null or next_attempt_at <= now())
     and (first_send_at is null or first_send_at > now() - interval '23 hours')
   order by attempts, created_at, studio_id limit 1 for update skip locked;
  if not found then return null; end if;
  update public.studio_welcome_emails set status='sending', lease=token, lease_until=now()+interval '10 minutes',
    attempts=attempts+1,
    next_attempt_at=now()+greatest(interval '10 minutes', least(interval '6 hours', interval '1 minute' * power(2, w.attempts + 1)))
   where studio_id=w.studio_id;
  select s.name into studio_name from public.studios s where s.id=w.studio_id;
  select p.email, p.display_name into recipient, owner_name from public.practitioners p
   where p.studio_id=w.studio_id and p.role='owner' and p.active and p.user_id is not null order by p.created_at limit 1;
  if recipient is null then
    select i.email, i.display_name into recipient, owner_name from public.pending_invitations i
     where i.studio_id=w.studio_id and i.role='owner' and i.status='pending'
       and i.expires_at > clock_timestamp() order by i.created_at, i.id limit 1;
    invited := recipient is not null;
  end if;
  if w.payload is not null and (recipient is null or w.payload->>'to' is distinct from recipient) then
    update public.studio_welcome_emails set status='unconfirmed', lease=null, lease_until=null, next_attempt_at=null
     where studio_id=w.studio_id and lease=token;
    continue;
  end if;
  return jsonb_build_object('studio',w.studio_id,'studio_name',studio_name,'plan',w.plan,'source',w.source,
    'recipient',recipient,'owner_name',owner_name,'invited',invited,'delivery_key',w.delivery_key,'lease',token);
  end loop;
end $$;
revoke all on function public.claim_studio_welcome_email(uuid) from public, anon, authenticated;
grant execute on function public.claim_studio_welcome_email(uuid) to service_role;

-- D.
alter table public.hone_subscription_notices add column due_at timestamptz;
-- For existing unsent notices, the earlier of the first send and the current retry is the oldest known timestamp.
update public.hone_subscription_notices set due_at = least(first_send_at, retry_at) where sent_at is null;
alter table public.hone_subscription_notices alter column due_at set default now();

create function public.hone_stuck_email_counts() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'welcome_exhausted', (select count(*) from public.studio_welcome_emails where status = 'exhausted'),
    'welcome_unsent_1h', (select count(*) from public.studio_welcome_emails
                           where status in ('pending','sending') and created_at < now() - interval '1 hour'),
    'notice_overdue_1h', (select count(*) from public.hone_due_subscription_notices d
                           join public.hone_subscription_notices n on n.id = d.id
                          where greatest(n.due_at, case when d.kind = 'paused' then d.deadline end) < now() - interval '1 hour'));
$$;
revoke all on function public.hone_stuck_email_counts() from public, anon, authenticated;
grant execute on function public.hone_stuck_email_counts() to service_role;
comment on function public.hone_stuck_email_counts() is
  'Counts only, for the operator alert (HON-260): exhausted welcomes, welcomes unsent after 1 hour, notices overdue by 1 hour.';

commit;
