-- Reverts 0430: restores 0387's claim_hone_signup, 0424's apply and finish, 0406's request, 0389's status and due-notices
-- view, and drops the 0430 commands, the welcome email table and the new columns. Refuses while any 'another' attempt
-- exists or any cancellation is scheduled or being undone, so no purchase and no owner's scheduled end date is dropped:
-- settle those first. Front Desk listings that 0430 made for new Studio-plan studios are activation records and are kept
-- (deleting them would switch Front Desk off for those studios); an operator removes them explicitly if that is wanted.
begin;
set local lock_timeout = '5s';

do $$ begin
  if exists (select 1 from public.hone_signup_attempts where intent = 'another') then
    raise exception '0430 rollback refused: an additional-studio purchase exists';
  end if;
  if exists (select 1 from public.hone_signup_attempts where cancel_at is not null or change_target = 'resume') then
    raise exception '0430 rollback refused: a cancellation is scheduled or being undone';
  end if;
end $$;

drop function if exists public.claim_hone_another_studio(uuid,text,uuid,text,text);
drop function if exists public.owe_studio_welcome_email(uuid,text);
drop function if exists public.claim_studio_welcome_email(uuid);
drop function if exists public.finish_studio_welcome_email(uuid,uuid,boolean);
drop function if exists public.record_hone_cancel_schedule(text,text,uuid,uuid,timestamptz,timestamptz);
drop function if exists public.finish_hone_cancel_change(uuid,boolean,timestamptz,timestamptz);
drop function if exists public.hone_set_cancel_schedule(uuid,timestamptz,timestamptz);
-- The Codex review fixes (7 Dec). The commands restored below (claim_hone_signup, apply_hone_billing_invoice,
-- hone_finish_paid_attempt) are the pre-0430 bodies, which call none of these.
drop function if exists public.freeze_studio_welcome_email(uuid,uuid,jsonb);
drop function if exists public.hone_admin_invite_studio_owner(uuid,text,text,boolean);
drop function if exists public.hone_stamp_signup_consent(uuid);
drop function if exists public.hone_lock_owner_signup(text);

create or replace function public.claim_hone_signup(p_user uuid, p_plan text, p_studio text, p_owner text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_signup_attempts;
  verified_email text;
begin
  select email into verified_email from auth.users where id=p_user and email_confirmed_at is not null for update;
  if verified_email is null or exists (select 1 from public.practitioners where user_id=p_user and active)
    or exists (select 1 from public.studio_receptionists where user_id=p_user and active)
    or exists (select 1 from public.pending_invitations where lower(email)=lower(verified_email) and status='pending')
    then return jsonb_build_object('state','ineligible'); end if;
  select * into a from public.hone_signup_attempts where user_id=p_user and state <> 'expired';
  if found then
    update public.hone_signup_attempts set last_activity_at=now() where id=a.id;
  else
    insert into public.hone_signup_attempts(user_id,plan,studio_name,owner_name,owner_email)
    values(p_user,p_plan,btrim(p_studio),btrim(p_owner),verified_email) returning * into a;
  end if;
  return jsonb_build_object('id',a.id,'state',a.state,'plan',a.plan,'email',a.owner_email,
    'created',floor(extract(epoch from a.created_at)), 'session',a.session_id,'url',a.session_url);
end $$;

create or replace function public.apply_hone_billing_invoice(p_event text, p_attempt uuid, p_user uuid, p_plan text,
  p_customer text, p_subscription text, p_invoice text, p_kind text, p_event_at timestamptz)
returns text language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_signup_attempts;
  verified_email text;
  candidates uuid[];
  reason text;
  outcome text;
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
    -- Held stays held: a later first-invoice event never re-decides, even when the hold reason has gone away. Only
    -- resolve_held_hone_signup moves a held purchase on (Codex P2 on aa756c0dc).
    if a.held_at is not null then return 'held'; end if;
    select email into strict verified_email from auth.users where id=a.user_id and email_confirmed_at is not null;
    candidates := public.hone_paid_attempt_candidates(a.user_id, verified_email);
    if cardinality(candidates) = 1 then
      reason := public.hone_paid_attempt_blocker(a.plan, candidates[1]);
      if reason is null then
        outcome := public.hone_finish_paid_attempt(a.id, candidates[1], p_invoice, p_customer, p_subscription);
        if outcome <> 'refused_currency' then return outcome; end if;
        reason := 'studio_currency';
      end if;
    elsif cardinality(candidates) > 1 then
      reason := 'ambiguous_studio';
    elsif exists (select 1 from public.practitioners p where p.user_id=a.user_id and p.active)
       or exists (select 1 from public.studio_receptionists r where r.user_id=a.user_id and r.active)
       or exists (select 1 from public.pending_invitations i where lower(i.email)=lower(verified_email) and i.status='pending') then
      reason := 'owner_works_elsewhere';
    else
      return public.hone_finish_paid_attempt(a.id, null, p_invoice, p_customer, p_subscription);
    end if;
    update public.hone_signup_attempts set held_at=coalesce(held_at, now()), held_reason=reason, held_invoice=p_invoice,
      customer_id=p_customer, subscription_id=p_subscription, session_url=null, last_activity_at=now()
     where id=a.id;
    return 'held';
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

create or replace function public.hone_finish_paid_attempt(p_attempt uuid, p_target uuid, p_invoice text, p_customer text,
  p_subscription text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_signup_attempts;
  verified_email text;
  target uuid := p_target;
  outcome text := 'bound_existing';
  r text;
begin
  select * into strict a from public.hone_signup_attempts where id = p_attempt;
  select email into strict verified_email from auth.users where id = a.user_id and email_confirmed_at is not null;
  if target is null then
    insert into public.studios(name, owner_email, onboarding_v2_enabled, slug)
      values (a.studio_name, verified_email, true, 'studio-' || gen_random_uuid()::text) returning id into target;
    insert into public.practitioners(studio_id, user_id, display_name, email, role, active)
      values (target, a.user_id, a.owner_name, verified_email, 'owner', true);
    outcome := 'provisioned';
  end if;
  if not exists (select 1 from public.studio_payment_jurisdictions j where j.studio_id = target) then
    select out_result into r from public.set_studio_payment_jurisdiction(target, 'US', 'usd',
      'hone-billing-signup', 'Paid Hone subscription in USD; self-serve billing is for US studios', false,
      'Collected USD subscription invoice ' || p_invoice);
    if r is distinct from 'initialized' then
      if outcome = 'provisioned' then raise exception 'paid_signup_jurisdiction_%', coalesce(r, 'null'); end if;
      return 'refused_currency';
    end if;
  end if;
  update public.hone_signup_attempts set state = 'paid', studio_id = target, customer_id = p_customer,
    subscription_id = p_subscription, session_url = null, signup_alert_due_at = now(), held_at = null,
    held_reason = null, held_invoice = null
   where id = a.id;
  insert into public.hone_subscription_notices(attempt_id, invoice_id, kind) values (a.id, p_invoice, 'receipt')
    on conflict do nothing;
  return outcome;
end $$;

create or replace function public.request_hone_subscription_change(p_studio uuid,p_target text,p_version uuid,p_team_version text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.hone_signup_attempts;
begin
  if p_target is null or p_target not in ('solo','studio','cancel') then return null; end if;
  select * into a from public.hone_signup_attempts where studio_id=p_studio and state='paid'
    and public.is_studio_owner(p_studio) for update;
  if not found then return null; end if;
  if a.canceled_at is not null then return jsonb_build_object('result','canceled'); end if;
  if p_target='solo' and a.user_id<>auth.uid() then
    return jsonb_build_object('result','billing_owner'); end if;
  if a.change_target=p_target then return jsonb_build_object('result','pending','id',a.change_id); end if;
  if a.change_id is distinct from p_version or a.change_target is not null then
    return jsonb_build_object('result','stale'); end if;
  if p_target=a.plan then return jsonb_build_object('result','unchanged'); end if;
  if p_target='solo' and (p_team_version is null or
      p_team_version is distinct from (public.my_hone_solo_impact(p_studio)->>'version')) then
    return jsonb_build_object('result','team_changed');
  end if;
  if p_target<>'cancel' and exists(select from public.hone_renewal_invoices where attempt_id=a.id and former_subscription is null and not paid and failed_at is not null)
    then return jsonb_build_object('result','overdue'); end if;
  update public.hone_signup_attempts set change_id=gen_random_uuid(),change_target=p_target,retry_change_at=now()
    where id=a.id returning * into a;
  return jsonb_build_object('result','pending','id',a.change_id);
end $$;

create or replace function public.my_hone_billing_status(p_studio uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('plan', a.plan,
    'change_id',a.change_id,'pending',a.change_target,'canceled_at',a.canceled_at,
    'overdue', overdue.invoice_id is not null, 'deadline', overdue.deadline, 'status', case
      when a.canceled_at is not null then 'canceled'
      when a.change_target='cancel' then 'canceling'
      when overdue.invoice_id is null then 'active'
      when now() >= overdue.deadline then 'paused'
      else 'past_due' end)
  from public.hone_signup_attempts a
  left join lateral (
    select i.invoice_id, i.failed_at + interval '168 hours' as deadline
    from public.hone_renewal_invoices i
    where i.attempt_id=a.id and i.former_subscription is null and not i.paid and i.failed_at is not null
    order by i.failed_at, i.invoice_id limit 1
  ) overdue on true
  where a.studio_id=p_studio and exists (select 1 from public.practitioners p where p.studio_id=a.studio_id
    and p.user_id=auth.uid() and p.role='owner' and p.active);
$$;


create or replace function public.apply_hone_restart_invoice(p_event text,p_attempt uuid,p_user uuid,p_plan text,
    p_customer text,p_subscription text,p_invoice text,p_kind text,p_event_at timestamptz,p_restart uuid)
returns text language plpgsql security definer set search_path='' as $$
declare a public.hone_signup_attempts;
begin
  select * into a from public.hone_signup_attempts where id=p_attempt for update;
  if not found or a.user_id<>p_user or a.customer_id<>p_customer or a.state<>'paid' then return 'refused'; end if;
  if a.subscription_id=p_subscription then
    return public.apply_hone_billing_invoice(p_event,p_attempt,p_user,p_plan,p_customer,p_subscription,p_invoice,p_kind,p_event_at);
  end if;
  if a.canceled_at is null or a.restart_id is distinct from p_restart or p_restart is null or a.plan<>p_plan
     or not exists(select from public.practitioners where studio_id=a.studio_id and user_id=p_user and role='owner' and active)
    then return 'refused'; end if;
  if p_kind<>'initial_paid' then return 'retry_after_initial'; end if;
  if nullif(p_subscription,'') is null or nullif(p_invoice,'') is null then return 'refused'; end if;
  insert into public.hone_billing_events values(p_event) on conflict do nothing;
  if not found then return 'duplicate'; end if;
  update public.hone_renewal_invoices set former_subscription=a.subscription_id where attempt_id=a.id and former_subscription is null;
  update public.hone_subscription_notices set former_subscription=a.subscription_id where attempt_id=a.id and former_subscription is null;
  update public.hone_signup_attempts set subscription_id=p_subscription,canceled_at=null,
      change_id=gen_random_uuid(),restart_id=null,restart_started_at=null where id=a.id;
  insert into public.hone_subscription_notices(attempt_id,invoice_id,kind) values(a.id,p_invoice,'receipt');
  return 'restarted';
end $$;

drop view public.hone_due_subscription_notices;
create view public.hone_due_subscription_notices with (security_invoker=true) as
select n.id, n.kind, n.invoice_id, a.customer_id, coalesce(n.former_subscription,a.subscription_id) as subscription_id, a.plan,
  u.email as recipient, s.timezone,
  i.failed_at + interval '168 hours' as deadline
from public.hone_subscription_notices n
join public.hone_signup_attempts a on a.id=n.attempt_id and a.state='paid'
join auth.users u on u.id=a.user_id and u.email_confirmed_at is not null
join public.studios s on s.id=a.studio_id
left join public.hone_renewal_invoices i on i.invoice_id=n.invoice_id and i.attempt_id=a.id
where n.sent_at is null and exists (
  select 1 from public.practitioners p where p.studio_id=a.studio_id
    and p.user_id=u.id and p.active and p.role='owner'
) and (n.kind='receipt' or (
  n.former_subscription is null and a.canceled_at is null and a.change_target is distinct from 'cancel' and i.former_subscription is null and not i.paid and i.failed_at is not null
  and (n.kind='paused') = (now() >= i.failed_at + interval '168 hours')
  and not exists (
    select 1 from public.hone_renewal_invoices older where older.attempt_id=a.id and older.former_subscription is null and not older.paid
    and (older.failed_at,older.invoice_id) < (i.failed_at,i.invoice_id)
  )
  and not exists (
    select 1 from public.hone_subscription_notices prior
    join public.hone_renewal_invoices prior_invoice on prior_invoice.invoice_id=prior.invoice_id
    where prior.attempt_id=a.id and prior.former_subscription is null and prior.kind='paused' and prior.sent_at is not null
      and prior.invoice_id<>i.invoice_id and prior_invoice.failed_at<=i.failed_at
      and (prior_invoice.settled_at is null or prior_invoice.settled_at >= i.failed_at + interval '168 hours')
  )
));
revoke all on public.hone_due_subscription_notices from public, anon, authenticated, service_role;

delete from public.hone_subscription_notices where kind = 'cancel_scheduled';
alter table public.hone_subscription_notices drop constraint hone_subscription_notices_kind_check;
alter table public.hone_subscription_notices
  add constraint hone_subscription_notices_kind_check check (kind in ('receipt','warning','paused'));
alter table public.hone_signup_attempts drop constraint hone_signup_attempts_change_target_check;
alter table public.hone_signup_attempts
  add constraint hone_signup_attempts_change_target_check check (change_target in ('solo','studio','cancel'));

drop table public.studio_welcome_emails;

drop index public.hone_signup_one_open;
drop index public.hone_signup_one_first;
create unique index hone_signup_one_purchase on public.hone_signup_attempts(user_id) where state <> 'expired';
alter table public.hone_signup_attempts drop constraint hone_signup_another_request;
-- An owner membership already provisioned keeps its recorded acceptance (practitioners, 0027); only the purchase's copy goes.
alter table public.hone_signup_attempts drop constraint hone_signup_attempts_consent_shape;
alter table public.hone_signup_attempts
  drop column privacy_version,
  drop column privacy_accepted_at,
  drop column terms_version,
  drop column terms_accepted_at;
alter table public.hone_signup_attempts
  drop column cancel_schedule_id,
  drop column cancel_state_at,
  drop column cancel_at,
  drop column request_id,
  drop column intent;

commit;
