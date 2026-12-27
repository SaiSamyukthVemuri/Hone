-- Reverts 0424: restores 0389's apply_hone_billing_invoice (every first paid invoice provisions a new studio) and drops
-- the held-purchase columns and the 0424 commands. Refuses while any attempt is held, so no recorded subscription is
-- dropped: resolve every held attempt first (resolve_held_hone_signup). US/usd currencies already recorded through the
-- audited 0214 command stay recorded; that history is not rewritten.
begin;
set local lock_timeout = '5s';

do $$ begin
  if exists (select 1 from public.hone_signup_attempts where held_at is not null) then
    raise exception '0424 rollback refused: resolve every held paid signup first';
  end if;
end $$;

drop function if exists public.resolve_held_hone_signup(uuid, text, uuid, text);
drop function if exists public.hone_owner_signup_state(text);

create or replace function public.apply_hone_billing_invoice(p_event text, p_attempt uuid, p_user uuid, p_plan text,
  p_customer text, p_subscription text, p_invoice text, p_kind text, p_event_at timestamptz)
returns text language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_signup_attempts;
  new_studio uuid;
  verified_email text;
begin
  if p_kind not in ('initial_paid','renewal_failed','renewal_paid') or
    nullif(p_customer,'') is null or nullif(p_subscription,'') is null or nullif(p_invoice,'') is null
    then raise exception 'invalid_billing_invoice'; end if;
  select * into a from public.hone_signup_attempts where id=p_attempt for update;
  if not found or a.user_id<>p_user or (p_kind='initial_paid' and a.state<>'paid' and a.plan<>p_plan) or a.state='expired'
     or (a.customer_id is not null and a.customer_id<>p_customer)
     or (a.subscription_id is not null and a.subscription_id<>p_subscription)
    then return 'refused'; end if;
  if p_kind<>'initial_paid' and a.state<>'paid' then return 'retry_after_initial'; end if;
  insert into public.hone_billing_events values(p_event) on conflict do nothing;
  if not found then return 'duplicate'; end if;
  if p_kind='initial_paid' then
    if a.state='paid' then return 'already_provisioned'; end if;
    select email into strict verified_email from auth.users where id=a.user_id and email_confirmed_at is not null;
    insert into public.studios(name,owner_email,onboarding_v2_enabled,slug) values(a.studio_name,verified_email,true,
      'studio-' || gen_random_uuid()::text) returning id into new_studio;
    insert into public.practitioners(studio_id,user_id,display_name,email,role,active)
      values(new_studio,a.user_id,a.owner_name,verified_email,'owner',true);
    update public.hone_signup_attempts set state='paid',studio_id=new_studio,customer_id=p_customer,
      subscription_id=p_subscription,session_url=null,signup_alert_due_at=now() where id=a.id;
    insert into public.hone_subscription_notices(attempt_id,invoice_id,kind) values(a.id,p_invoice,'receipt');
    return 'provisioned';
  end if;
  insert into public.hone_renewal_invoices as i(invoice_id,attempt_id,failed_at,paid,settled_at)
  values(p_invoice,a.id,case when p_kind='renewal_failed' then p_event_at end,p_kind='renewal_paid',case when p_kind='renewal_paid' then now() end)
  on conflict(invoice_id) do update set paid=i.paid or excluded.paid,
    settled_at=coalesce(i.settled_at,excluded.settled_at),failed_at=least(i.failed_at,excluded.failed_at) where i.attempt_id=excluded.attempt_id;
  if not found then raise exception 'invoice_binding_mismatch'; end if;
  if p_kind='renewal_paid' then
    insert into public.hone_subscription_notices(attempt_id,invoice_id,kind)
      values(a.id,p_invoice,'receipt') on conflict do nothing;
  else
    insert into public.hone_subscription_notices(attempt_id,invoice_id,kind)
      values(a.id,p_invoice,'warning'),(a.id,p_invoice,'paused') on conflict do nothing;
  end if;
  return 'recorded';
end $$;

drop function if exists public.hone_finish_paid_attempt(uuid, uuid, text, text, text);
drop function if exists public.hone_paid_attempt_candidates(uuid, text);
drop function if exists public.hone_paid_attempt_blocker(text, uuid);

alter table public.hone_signup_attempts
  drop constraint if exists hone_signup_held_shape,
  drop column if exists held_resolved_at,
  drop column if exists held_resolved_by,
  drop column if exists held_resolution,
  drop column if exists held_invoice,
  drop column if exists held_reason,
  drop column if exists held_at;

revoke all on function public.apply_hone_billing_invoice(text,uuid,uuid,text,text,text,text,text,timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.apply_hone_billing_invoice(text,uuid,uuid,text,text,text,text,text,timestamptz) to service_role;

commit;
