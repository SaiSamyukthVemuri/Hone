-- Rollback of 0526. Refuses while any renewal invoice is recorded as voided: dropping the record would lock those
-- studios again, so an operator decides first. Restore 0505's cancellation notice view and retain recorded write-off evidence.
begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.hone_renewal_invoices where voided_at is not null) then
    raise exception '0526 rollback: voided renewal invoices are recorded; resolve them before rolling back' using errcode = '23514';
  end if;
  if exists (select 1 from public.hone_renewal_invoices where written_off_at is not null) then
    raise exception '0526 rollback: preserve recorded write-offs' using errcode = '23514';
  end if;
end $$;

drop function if exists public.record_hone_renewal_invoice_voided(uuid,text,text,text);
drop function if exists public.record_hone_renewal_invoice_written_off(uuid,text);
drop function if exists public.read_hone_renewal_invoices_to_reconcile(uuid);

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
    'overdue', overdue.invoice_id is not null, 'deadline', overdue.deadline, 'status', case
      when a.canceled_at is not null then 'canceled'
      when overdue.invoice_id is not null and now() >= overdue.deadline then 'paused'
      when overdue.invoice_id is not null then 'past_due'
      when a.cancel_at is not null or a.change_target='cancel' then 'canceling'
      else 'active' end)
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

create or replace function public.read_hone_billing_provider_ids(p_studio uuid,p_user uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('customer',a.customer_id,'subscription',a.subscription_id,'invoice',
    (select i.invoice_id from public.hone_renewal_invoices i where i.attempt_id=a.id and i.former_subscription is null
      and not i.paid and i.failed_at is not null order by i.failed_at, i.invoice_id limit 1))
  from public.hone_signup_attempts a
  where a.studio_id=p_studio and a.state='paid' and p_user is not null
    and exists(select from public.practitioners p where p.studio_id=a.studio_id and p.user_id=p_user and p.role='owner' and p.active);
$$;

do $migration$
declare
  authority regprocedure := pg_catalog.to_regprocedure('public.request_hone_subscription_change(uuid,text,uuid,text)');
  definition text;
  guarded constant text := 'where attempt_id=a.id and former_subscription is null and not paid and failed_at is not null and voided_at is null)';
  anchor constant text := 'where attempt_id=a.id and former_subscription is null and not paid and failed_at is not null)';
begin
  select pg_catalog.pg_get_functiondef(p.oid) into definition from pg_catalog.pg_proc p where p.oid = authority and p.prosecdef;
  if definition is null or (length(definition) - length(replace(definition, guarded, ''))) <> length(guarded) then
    raise exception '0526 rollback: expected 0526''s plan-change test' using errcode = '23514';
  end if;
  execute replace(definition, guarded, anchor);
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

alter table public.hone_renewal_invoices
  drop constraint hone_renewal_invoice_void_evidence,
  drop column written_off_at,
  drop column voided_by_paid_invoice,
  drop column voided_event_id,
  drop column voided_at;

commit;
