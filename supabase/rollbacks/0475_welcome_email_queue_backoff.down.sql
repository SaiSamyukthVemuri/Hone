-- DOWN for 0475. EMERGENCY ONLY: restores 0430's welcome claim (oldest coalesce(lease_until, created_at) first, no backoff)
-- and drops the stuck-email count. 'exhausted' rows return to 'sending' with no lease; 0430's claim never takes them again
-- (attempts >= 10), which is 0430's behaviour for such rows.
begin;

set local lock_timeout = '5s';

do $guard$
begin
  if to_regprocedure('public.hone_stuck_email_counts()') is null then
    raise exception '0475 down refuses to run: 0475 is not applied';
  end if;
end
$guard$;

drop function public.hone_stuck_email_counts();
alter table public.hone_subscription_notices drop column due_at;
update public.studio_welcome_emails set status = 'sending', lease = null, lease_until = null where status = 'exhausted';
drop index public.studio_welcome_emails_due;
alter table public.studio_welcome_emails drop constraint studio_welcome_emails_status_check;
alter table public.studio_welcome_emails
  add constraint studio_welcome_emails_status_check check (status in ('pending','sending','sent','unconfirmed'));
alter table public.studio_welcome_emails drop column next_attempt_at;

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
  -- Past the provider's key window: a lapsed send may have been accepted under a key the provider no longer remembers.
  update public.studio_welcome_emails set status='unconfirmed', lease=null, lease_until=null
   where status='sending' and (lease_until is null or lease_until < now())
     and first_send_at <= now() - interval '23 hours';
  select * into w from public.studio_welcome_emails
   where (p_studio is null or studio_id=p_studio) and status in ('pending','sending') and attempts < 10
     and (lease_until is null or lease_until < now())
     and (first_send_at is null or first_send_at > now() - interval '23 hours')
   order by coalesce(lease_until, created_at), studio_id limit 1 for update skip locked;
  if not found then return null; end if;
  update public.studio_welcome_emails set status='sending', lease=token, lease_until=now()+interval '10 minutes',
    attempts=attempts+1 where studio_id=w.studio_id;
  select s.name into studio_name from public.studios s where s.id=w.studio_id;
  select p.email, p.display_name into recipient, owner_name from public.practitioners p
   where p.studio_id=w.studio_id and p.role='owner' and p.active and p.user_id is not null order by p.created_at limit 1;
  if recipient is null then
    select i.email, i.display_name into recipient, owner_name from public.pending_invitations i
     where i.studio_id=w.studio_id and i.role='owner' and i.status='pending' order by i.created_at limit 1;
    invited := recipient is not null;
  end if;
  return jsonb_build_object('studio',w.studio_id,'studio_name',studio_name,'plan',w.plan,'source',w.source,
    'recipient',recipient,'owner_name',owner_name,'invited',invited,'delivery_key',w.delivery_key,'lease',token);
end $$;
revoke all on function public.claim_studio_welcome_email(uuid) from public, anon, authenticated;
grant execute on function public.claim_studio_welcome_email(uuid) to service_role;

commit;
