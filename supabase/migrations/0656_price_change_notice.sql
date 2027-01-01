-- ORDER: apply this AFTER 0652 and BEFORE the application change ships
-- 0656: the owner email that says a Hone subscription will cost another price, at least 30 days before, as the Terms promise.
-- It joins the queue of 0387 as the kind 'price_change', with the same claim, last check and finish as the other owner emails.
-- This changes no price and no saved row, and it sends nothing. Only an operator owes these emails, one studio at a time, with
-- scripts/billing/price-change-notice.mjs. No page, no webhook, no scheduled job and no deployment calls the command.
-- The row's text says what the email says: 'price:' with the first day, the old and the new amount in cents. The rule of 0387 (one row
-- for each purchase, text and kind) then allows one email for each change. An owner who was told one price for a coming day is not
-- told another one: the command answers 'other' and a person decides.
-- It is due only while 30 days are left, so an email that could not be sent in time never breaks the promise. It then needs a later day.
-- It is not due once the subscription is set to end or has ended. The view is otherwise the one of 0652, compared here first.
-- An older application never sees this kind before an operator owes one.
-- Rollback: supabase/rollbacks/0656_price_change_notice.down.sql, only while no such email is saved.
-- Proved in tests/db/price-change-notice-0656.db.test.ts.
begin;
set local lock_timeout = '5s';

create temporary view expected_0656_predecessor with (security_invoker=true) as
select n.id, n.kind, n.invoice_id, a.customer_id, coalesce(n.former_subscription,a.subscription_id) as subscription_id, a.plan,
  u.email as recipient, s.timezone,
  case when n.kind='cancel_scheduled' then a.cancel_at when n.kind='payment_canceled' then a.canceled_at
    when n.kind in ('tax_start','tax_address','renewal') then n.renews_at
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
  n.kind in ('tax_start','tax_address','renewal') and n.former_subscription is null and a.canceled_at is null and a.cancel_at is null
  and now() < n.renews_at
) or (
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

do $$ begin
  if not exists (select from pg_catalog.pg_class where oid = to_regclass('public.hone_due_subscription_notices')
       and relkind = 'v' and 'security_invoker=true' = any(reloptions))
     or pg_catalog.pg_get_viewdef('public.hone_due_subscription_notices'::regclass)
        is distinct from pg_catalog.pg_get_viewdef('pg_temp.expected_0656_predecessor'::regclass) then
    raise exception '0656 requires the exact 0652 notice view' using errcode = '23514';
  end if;
end $$;
drop view pg_temp.expected_0656_predecessor;

alter table public.hone_subscription_notices
  drop constraint hone_subscription_notices_renewal,
  drop constraint hone_subscription_notices_kind_check,
  add constraint hone_subscription_notices_kind_check
    check (kind in ('receipt','warning','paused','cancel_scheduled','payment_canceled','tax_start','tax_address','renewal','price_change')),
  add constraint hone_subscription_notices_renewal check ((kind in ('tax_start','tax_address','renewal','price_change')) = (renews_at is not null));

create or replace view public.hone_due_subscription_notices with (security_invoker=true) as
select n.id, n.kind, n.invoice_id, a.customer_id, coalesce(n.former_subscription,a.subscription_id) as subscription_id, a.plan,
  u.email as recipient, s.timezone,
  case when n.kind='cancel_scheduled' then a.cancel_at when n.kind='payment_canceled' then a.canceled_at
    when n.kind in ('tax_start','tax_address','renewal','price_change') then n.renews_at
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
  n.kind in ('tax_start','tax_address','renewal') and n.former_subscription is null and a.canceled_at is null and a.cancel_at is null
  and now() < n.renews_at
) or (
  n.kind='price_change' and n.former_subscription is null and a.canceled_at is null and a.cancel_at is null
  and now() < n.renews_at - interval '30 days'
) or (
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

-- 31 days and not 30, so that a day is left to send it.
create function public.owe_hone_price_change(p_attempt uuid, p_subscription text, p_old_minor integer, p_new_minor integer, p_from date)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_text text := 'price:' || to_char(p_from, 'YYYY-MM-DD') || ':' || p_old_minor || ':' || p_new_minor;
  v_from timestamptz := p_from::timestamp at time zone 'UTC';
begin
  if v_text is null or p_old_minor <= 0 or p_new_minor <= 0 or p_old_minor = p_new_minor
     or v_from < now() + interval '31 days' or v_from > now() + interval '366 days' then
    raise exception 'a price change needs two different amounts and a day 31 to 366 days from now' using errcode = '22023';
  end if;
  perform 1 from public.hone_signup_attempts a
    where a.id = p_attempt and a.state = 'paid' and a.subscription_id = p_subscription and a.canceled_at is null and a.cancel_at is null
    for update;
  if not found then return 'not_renewing'; end if;
  if exists (select 1 from public.hone_subscription_notices n
      where n.attempt_id = p_attempt and n.kind = 'price_change' and n.former_subscription is null and n.invoice_id <> v_text
        and now() < n.renews_at and (n.sent_at is not null or n.first_send_at is not null or now() < n.renews_at - interval '30 days')) then
    return 'other';
  end if;
  insert into public.hone_subscription_notices (attempt_id, invoice_id, kind, renews_at)
    values (p_attempt, v_text, 'price_change', v_from)
    on conflict (attempt_id, invoice_id, kind) do nothing;
  return case when found then 'owed' else 'already' end;
end $$;
revoke all on function public.owe_hone_price_change(uuid,text,integer,integer,date) from public, anon, authenticated, service_role;
grant execute on function public.owe_hone_price_change(uuid,text,integer,integer,date) to service_role;

-- Read only: for one price change, each subscription that has the email in the queue and when it was sent, or null.
-- On the day a person moves only a subscription that was told; every other one needs a later day.
create function public.hone_price_change_told(p_old_minor integer, p_new_minor integer, p_from date)
returns table (subscription_id text, told_at timestamptz) language sql stable security definer set search_path = '' as $$
  select a.subscription_id, n.sent_at
  from public.hone_subscription_notices n
  join public.hone_signup_attempts a on a.id = n.attempt_id and a.state = 'paid'
  where n.kind = 'price_change' and n.former_subscription is null and a.canceled_at is null
    and n.invoice_id = 'price:' || to_char(p_from, 'YYYY-MM-DD') || ':' || p_old_minor || ':' || p_new_minor
  order by a.subscription_id;
$$;
revoke all on function public.hone_price_change_told(integer,integer,date) from public, anon, authenticated, service_role;
grant execute on function public.hone_price_change_told(integer,integer,date) to service_role;

commit;
