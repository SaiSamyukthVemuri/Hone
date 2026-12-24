-- ORDER: apply this BEFORE the application change ships
-- 0505 (HON-70): one owner email when Stripe cancels a Hone subscription after its payment retries are exhausted.
-- Stripe's subscription carries cancellation_details.reason; 'payment_failed' is Stripe's own cancellation for an unpaid
-- subscription, 'cancellation_requested' is the owner's cancellation (which already has its 'cancel_scheduled' email).
-- record_hone_subscription_ended is 0389's record_hone_subscription_canceled plus that reason: for 'payment_failed' it
-- owes one 'payment_canceled' notice, keyed (attempt, Stripe subscription id, kind) by 0387's unique constraint, so a
-- redelivered or second customer.subscription.deleted event adds nothing. 0389's function stays as it is, so an app
-- that does not yet pass the reason keeps working and owes no notice.
-- The due view gains one branch: the notice is due while that subscription is still the canceled one (a restart before
-- the send suppresses it), and its deadline is canceled_at, the date the lock began, which the email states and
-- authorize binds. Everything else in the view is 0430's. Proved in tests/db/stripe-payment-cancel-notice-0505.db.test.ts.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.record_hone_subscription_canceled(text,text,uuid,uuid)') is null
     or to_regprocedure('public.claim_hone_owner_subscription_notice()') is null
     or not exists (select from information_schema.columns where table_schema='public'
       and table_name='hone_signup_attempts' and column_name='cancel_schedule_id') then
    raise exception '0505 needs 0389, 0430 and 0445';
  end if;
end $$;

alter table public.hone_subscription_notices drop constraint hone_subscription_notices_kind_check;
alter table public.hone_subscription_notices
  add constraint hone_subscription_notices_kind_check check (kind in ('receipt','warning','paused','cancel_scheduled','payment_canceled'));

create function public.record_hone_subscription_ended(p_subscription text,p_customer text,p_attempt uuid,p_user uuid,p_reason text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if not public.record_hone_subscription_canceled(p_subscription,p_customer,p_attempt,p_user) then return false; end if;
  if p_reason='payment_failed' then
    insert into public.hone_subscription_notices(attempt_id,invoice_id,kind)
      values(p_attempt,p_subscription,'payment_canceled') on conflict do nothing;
  end if;
  return true;
end $$;

revoke all on function public.record_hone_subscription_ended(text,text,uuid,uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.record_hone_subscription_ended(text,text,uuid,uuid,text) to service_role;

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

commit;
