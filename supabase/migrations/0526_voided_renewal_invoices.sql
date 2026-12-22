-- ORDER: apply this BEFORE the application change ships
-- 0526 (PD-P10-02, QA-P10-03): a renewal invoice Stripe VOIDED stops counting as owed once a later renewal is paid.
-- Sam, 17 Dec 2026: a voided renewal invoice must no longer by itself keep a studio locked once the current renewal is
-- paid and every other access condition holds. Uncollectible (written-off) invoices are NOT covered: they stay owed.
-- The webhook does not receive invoice.voided, so the application re-reads the attempt's owed invoices at Stripe when a
-- renewal is paid (or when a failure arrives late) and records each one Stripe shows as void here, naming the paid
-- renewal it counts against. The app names one only when Stripe created it AFTER the voided invoice, so a late or
-- redelivered older payment never unlocks a voided current renewal; this command checks that the named invoice is a
-- paid renewal of the same attempt and current subscription.
-- A written-off (uncollectible) invoice stays owed. written_off_at is a fact for the owner's wording only; recovery is
-- scripts/billing/recover-written-off-renewal.mjs, run by an operator (Sam, 17 Dec 2026: nothing automatic).
-- Every reader of "owed" (the new-work lock, the owner's billing status, the provider-id read, the plan-change refusal
-- and the due notices view) gains "and voided_at is null". In the view, an older invoice's sent paused notice stops
-- suppressing a newer invoice's notices from the moment the older one is voided, as it does when it is paid. Nothing
-- else changes. Bodies are 0389's and 0430's.
-- 0505 must precede 0526. Compare PostgreSQL's parsed definitions on the same server
-- before modifying the view. Keep the 0505 deadline and recipient checks intact.
-- Proved in tests/db/pd-p10-02-voided-renewal-0526.db.test.ts.
begin;
set local lock_timeout = '5s';

create temporary view expected_0526_predecessor with (security_invoker=true) as
select n.id, n.kind, n.invoice_id, a.customer_id, coalesce(n.former_subscription,a.subscription_id) as subscription_id, a.plan,
  u.email as recipient, s.timezone,
  case when n.kind='cancel_scheduled' then a.cancel_at when n.kind='payment_canceled' then a.canceled_at
    else i.failed_at + interval '168 hours' end as deadline,
  a.cancel_at, a.studio_id
from public.hone_subscription_notices n
join public.hone_signup_attempts a on a.id=n.attempt_id and a.state='paid'
join auth.users u on u.id=a.user_id and u.email_confirmed_at is not null
join public.studios s on s.id=a.studio_id
left join public.hone_renewal_invoices i on i.invoice_id=n.invoice_id and i.attempt_id=a.id
where n.sent_at is null and exists (
  select 1 from public.practitioners p where p.studio_id=a.studio_id
    and p.user_id=u.id and p.active and p.role='owner'
) and (n.kind='receipt' or (
  n.kind='cancel_scheduled' and n.former_subscription is null and a.canceled_at is null and a.cancel_at is not null
  and n.invoice_id=a.cancel_schedule_id::text
) or (
  n.kind='payment_canceled' and n.former_subscription is null and a.canceled_at is not null and n.invoice_id=a.subscription_id
) or (
  n.kind in ('warning','paused') and
  n.former_subscription is null and a.canceled_at is null and i.former_subscription is null and not i.paid and i.failed_at is not null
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

do $$
begin
  if to_regprocedure('public.check_hone_new_work_allowed()') is null
     or to_regprocedure('public.my_hone_billing_status(uuid)') is null
     or to_regprocedure('public.read_hone_billing_provider_ids(uuid,uuid)') is null
     or to_regprocedure('public.request_hone_subscription_change(uuid,text,uuid,text)') is null
     or to_regclass('public.hone_due_subscription_notices') is null
     or not exists (select from information_schema.columns where table_schema='public'
       and table_name='hone_signup_attempts' and column_name='cancel_at') then
    raise exception '0526 needs 0389 and 0430' using errcode = '23514';
  end if;
  if to_regprocedure('public.record_hone_subscription_ended(text,text,uuid,uuid,text)') is null
     or not exists (select from pg_catalog.pg_class where oid='public.hone_due_subscription_notices'::regclass
       and relkind='v' and 'security_invoker=true'=any(reloptions))
     or pg_catalog.pg_get_viewdef('public.hone_due_subscription_notices'::regclass)
        is distinct from pg_catalog.pg_get_viewdef('pg_temp.expected_0526_predecessor'::regclass) then
    raise exception '0526 requires the exact 0505 cancellation notice view' using errcode = '23514';
  end if;
end $$;
drop view pg_temp.expected_0526_predecessor;

alter table public.hone_renewal_invoices
  add column voided_at timestamptz,
  add column voided_event_id text,
  add column voided_by_paid_invoice text,
  add column written_off_at timestamptz,
  add constraint hone_renewal_invoice_void_evidence check ((voided_at is null) = (voided_event_id is null) and (voided_at is null) = (voided_by_paid_invoice is null) and not (paid and voided_at is not null));

create or replace function public.check_hone_new_work_allowed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  lock_at timestamptz;
begin
  -- The lock starts at an EFFECTIVE cancellation (canceled_at) or at the seven-day unpaid
  -- deadline. A pending or retrying cancel request never locks anything.
  select min(x) into lock_at from (
    select a.canceled_at as x from public.hone_signup_attempts a
      where a.studio_id=new.studio_id and a.canceled_at is not null
    union all
    select i.failed_at + interval '168 hours' from public.hone_signup_attempts a
      join public.hone_renewal_invoices i on i.attempt_id=a.id
      where a.studio_id=new.studio_id and i.former_subscription is null and not i.paid and i.failed_at is not null
        and i.voided_at is null
  ) q;
  if lock_at is null or now() < lock_at then return new; end if;
  -- A session for an appointment that existed before the lock is allowed. Entries, laser rows
  -- and blocks have no trigger at all: they belong to a session that already passed this gate.
  if tg_table_name = 'sessions' then
    if new.appointment_id is not null and exists (
      select 1 from public.appointments ap where ap.id=new.appointment_id and ap.created_at < lock_at) then
      return new;
    end if;
  end if;
  raise exception using message = case when exists (select 1 from public.hone_signup_attempts
    where studio_id=new.studio_id and canceled_at is not null) then 'subscription_canceled'
    else 'subscription_payment_required' end;
end $$;

create or replace function public.my_hone_billing_status(p_studio uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('plan', a.plan,
    'change_id',a.change_id,'pending',a.change_target,'canceled_at',a.canceled_at,'cancel_at',a.cancel_at,
    'overdue', overdue.invoice_id is not null, 'deadline', overdue.deadline,
    'written_off', overdue.written_off_at is not null, 'status', case
      when a.canceled_at is not null then 'canceled'
      when overdue.invoice_id is not null and now() >= overdue.deadline then 'paused'
      when overdue.invoice_id is not null then 'past_due'
      when a.cancel_at is not null or a.change_target='cancel' then 'canceling'
      else 'active' end)
  from public.hone_signup_attempts a
  left join lateral (
    select i.invoice_id, i.failed_at + interval '168 hours' as deadline, i.written_off_at
    from public.hone_renewal_invoices i
    where i.attempt_id=a.id and i.former_subscription is null and not i.paid and i.failed_at is not null
      and i.voided_at is null
    order by i.failed_at, i.invoice_id limit 1
  ) overdue on true
  where a.studio_id=p_studio and exists (select 1 from public.practitioners p where p.studio_id=a.studio_id
    and p.user_id=auth.uid() and p.role='owner' and p.active);
$$;

create or replace function public.read_hone_billing_provider_ids(p_studio uuid,p_user uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('customer',a.customer_id,'subscription',a.subscription_id,'invoice',
    (select i.invoice_id from public.hone_renewal_invoices i where i.attempt_id=a.id and i.former_subscription is null
      and not i.paid and i.failed_at is not null and i.voided_at is null order by i.failed_at, i.invoice_id limit 1))
  from public.hone_signup_attempts a
  where a.studio_id=p_studio and a.state='paid' and p_user is not null
    and exists(select from public.practitioners p where p.studio_id=a.studio_id and p.user_id=p_user and p.role='owner' and p.active);
$$;

do $migration$
declare
  authority regprocedure := pg_catalog.to_regprocedure('public.request_hone_subscription_change(uuid,text,uuid,text)');
  definition text;
  anchor constant text := 'where attempt_id=a.id and former_subscription is null and not paid and failed_at is not null)';
  guarded constant text := 'where attempt_id=a.id and former_subscription is null and not paid and failed_at is not null and voided_at is null)';
begin
  select pg_catalog.pg_get_functiondef(p.oid) into definition from pg_catalog.pg_proc p where p.oid = authority and p.prosecdef;
  if definition is null or (length(definition) - length(replace(definition, anchor, ''))) <> length(anchor) then
    raise exception '0526: expected exactly one owed-invoice test in request_hone_subscription_change' using errcode = '23514';
  end if;
  execute replace(definition, anchor, guarded);
end;
$migration$;

create or replace view public.hone_due_subscription_notices with (security_invoker=true) as
select n.id, n.kind, n.invoice_id, a.customer_id, coalesce(n.former_subscription,a.subscription_id) as subscription_id, a.plan,
  u.email as recipient, s.timezone,
  case when n.kind='cancel_scheduled' then a.cancel_at when n.kind='payment_canceled' then a.canceled_at
    else i.failed_at + interval '168 hours' end as deadline,
  a.cancel_at, a.studio_id
from public.hone_subscription_notices n
join public.hone_signup_attempts a on a.id=n.attempt_id and a.state='paid'
join auth.users u on u.id=a.user_id and u.email_confirmed_at is not null
join public.studios s on s.id=a.studio_id
left join public.hone_renewal_invoices i on i.invoice_id=n.invoice_id and i.attempt_id=a.id
where n.sent_at is null and exists (
  select 1 from public.practitioners p where p.studio_id=a.studio_id
    and p.user_id=u.id and p.active and p.role='owner'
) and (n.kind='receipt' or (
  n.kind='cancel_scheduled' and n.former_subscription is null and a.canceled_at is null and a.cancel_at is not null
  and n.invoice_id=a.cancel_schedule_id::text
) or (
  n.kind='payment_canceled' and n.former_subscription is null and a.canceled_at is not null and n.invoice_id=a.subscription_id
) or (
  n.kind in ('warning','paused') and
  n.former_subscription is null and a.canceled_at is null and i.former_subscription is null and not i.paid and i.failed_at is not null
  and i.voided_at is null
  and (n.kind='paused') = (now() >= i.failed_at + interval '168 hours')
  and not exists (
    select 1 from public.hone_renewal_invoices older where older.attempt_id=a.id and older.former_subscription is null and not older.paid
    and older.voided_at is null
    and (older.failed_at,older.invoice_id) < (i.failed_at,i.invoice_id)
  )
  and not exists (
    select 1 from public.hone_subscription_notices prior
    join public.hone_renewal_invoices prior_invoice on prior_invoice.invoice_id=prior.invoice_id
    where prior.attempt_id=a.id and prior.former_subscription is null and prior.kind='paused' and prior.sent_at is not null
      and prior.invoice_id<>i.invoice_id and prior_invoice.failed_at<=i.failed_at
      and (coalesce(prior_invoice.settled_at, prior_invoice.voided_at) is null
        or coalesce(prior_invoice.settled_at, prior_invoice.voided_at) >= i.failed_at + interval '168 hours')
  )
));

create function public.read_hone_renewal_invoices_to_reconcile(p_attempt uuid)
returns table(invoice_id text, paid boolean)
language sql stable security definer set search_path = '' as $$
  select i.invoice_id, i.paid from public.hone_renewal_invoices i
  where i.attempt_id=p_attempt and i.former_subscription is null and i.voided_at is null
    and (i.paid or i.failed_at is not null)
  order by i.paid, i.failed_at nulls last, i.invoice_id;
$$;

create function public.record_hone_renewal_invoice_voided(p_attempt uuid, p_invoice text, p_paid_invoice text, p_event text)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  target public.hone_renewal_invoices;
begin
  if p_attempt is null or nullif(p_invoice,'') is null or nullif(p_paid_invoice,'') is null
     or nullif(p_event,'') is null then return 'refused'; end if;
  select * into target from public.hone_renewal_invoices where invoice_id=p_invoice for update;
  if not found then return 'not_found'; end if;
  if target.attempt_id<>p_attempt or target.former_subscription is not null then return 'refused'; end if;
  if target.voided_at is not null then return 'already_voided'; end if;
  if target.paid or target.failed_at is null then return 'refused'; end if;
  if p_paid_invoice=p_invoice or not exists (
    select 1 from public.hone_renewal_invoices paid_renewal
    where paid_renewal.invoice_id=p_paid_invoice and paid_renewal.attempt_id=p_attempt and paid_renewal.former_subscription is null and paid_renewal.paid
  ) then return 'no_paid_renewal'; end if;
  update public.hone_renewal_invoices set voided_at=now(), voided_event_id=p_event, voided_by_paid_invoice=p_paid_invoice
    where invoice_id=p_invoice;
  return 'voided';
end $$;

create function public.record_hone_renewal_invoice_written_off(p_attempt uuid, p_invoice text)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  target public.hone_renewal_invoices;
begin
  if p_attempt is null or nullif(p_invoice,'') is null then return 'refused'; end if;
  select * into target from public.hone_renewal_invoices where invoice_id=p_invoice for update;
  if not found then return 'not_found'; end if;
  if target.attempt_id<>p_attempt or target.former_subscription is not null or target.paid or target.failed_at is null
     or target.voided_at is not null then return 'refused'; end if;
  if target.written_off_at is not null then return 'already_recorded'; end if;
  update public.hone_renewal_invoices set written_off_at=now() where invoice_id=p_invoice;
  return 'recorded';
end $$;

revoke all on function public.read_hone_renewal_invoices_to_reconcile(uuid) from public, anon, authenticated, service_role;
revoke all on function public.record_hone_renewal_invoice_voided(uuid,text,text,text) from public, anon, authenticated, service_role;
revoke all on function public.record_hone_renewal_invoice_written_off(uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.read_hone_renewal_invoices_to_reconcile(uuid) to service_role;
grant execute on function public.record_hone_renewal_invoice_voided(uuid,text,text,text) to service_role;
grant execute on function public.record_hone_renewal_invoice_written_off(uuid,text) to service_role;

commit;
