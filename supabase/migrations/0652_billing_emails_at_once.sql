-- ORDER: apply this AFTER 0602 and BEFORE the application change ships
-- 0652: one owner email before every renewal of a Hone subscription: the day, the expected amount, how to stop it, and a line
-- about the saved card when it expires first. Hone is its only sender; Stripe's own renewal and card emails stay off.
-- It joins the queue of 0387 as the kind 'renewal', with the same claim, last check and finish as the other owner emails.
-- Once per purchase and renewal, however often Stripe repeats its message: the row's text is 'renewal:' and the moment of the
-- renewal, and the rule of 0387 (one row for each purchase, text and kind) does the rest.
-- It is due only before that renewal, and not once the subscription is set to end or has ended, like the tax emails of 0602.
-- The view is otherwise the one of 0602, compared here with what the database has. No saved row changes.
-- Until this is applied the new application answers Stripe's message before a renewal with 503, and Stripe sends it again.
-- Two more commands for the server only. claim_hone_purchase_notice is the claim of 0387 and 0445 for the emails of one purchase, so
-- that the webhook can send a receipt as soon as it is saved. It takes the same lease on the same row, so the webhook and the
-- scheduled job never both send one; an email that was not sent stays waiting for the job. hone_billing_invoice_known says whether
-- Hone has carried out an invoice already, so that an old event sent again alarms nobody.
-- An older application never calls these commands, so it works the same with this applied.
-- Rollback: supabase/rollbacks/0652_billing_emails_at_once.down.sql, only while no renewal email is saved.
-- Proved in tests/db/billing-emails-0652.db.test.ts.
begin;
set local lock_timeout = '5s';

create temporary view expected_0652_predecessor with (security_invoker=true) as
select n.id, n.kind, n.invoice_id, a.customer_id, coalesce(n.former_subscription,a.subscription_id) as subscription_id, a.plan,
  u.email as recipient, s.timezone,
  case when n.kind='cancel_scheduled' then a.cancel_at when n.kind='payment_canceled' then a.canceled_at
    when n.kind in ('tax_start','tax_address') then n.renews_at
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
  n.kind in ('tax_start','tax_address') and n.former_subscription is null and a.canceled_at is null and a.cancel_at is null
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
        is distinct from pg_catalog.pg_get_viewdef('pg_temp.expected_0652_predecessor'::regclass) then
    raise exception '0652 requires the exact 0602 notice view' using errcode = '23514';
  end if;
end $$;
drop view pg_temp.expected_0652_predecessor;

alter table public.hone_subscription_notices
  drop constraint hone_subscription_notices_renewal,
  drop constraint hone_subscription_notices_kind_check,
  add constraint hone_subscription_notices_kind_check
    check (kind in ('receipt','warning','paused','cancel_scheduled','payment_canceled','tax_start','tax_address','renewal')),
  add constraint hone_subscription_notices_renewal check ((kind in ('tax_start','tax_address','renewal')) = (renews_at is not null));

create or replace view public.hone_due_subscription_notices with (security_invoker=true) as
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

create function public.owe_hone_renewal_notice(p_attempt uuid, p_subscription text, p_renews_at timestamptz)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.hone_signup_attempts a
    where a.id = p_attempt and a.state = 'paid' and a.subscription_id = p_subscription and a.canceled_at is null;
  if not found or p_renews_at is null then return false; end if;
  insert into public.hone_subscription_notices (attempt_id, invoice_id, kind, renews_at)
    values (p_attempt, 'renewal:' || extract(epoch from p_renews_at)::bigint, 'renewal', p_renews_at)
    on conflict (attempt_id, invoice_id, kind) do nothing;
  return true;
end $$;
revoke all on function public.owe_hone_renewal_notice(uuid,text,timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.owe_hone_renewal_notice(uuid,text,timestamptz) to service_role;

-- p_recipient null: the owner of the purchase, whoever it is. Else only when the owner is that one test inbox.
create function public.claim_hone_purchase_notice(p_attempt uuid, p_recipient text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  notice public.hone_due_subscription_notices;
  token uuid := gen_random_uuid();
begin
  select d.* into notice from public.hone_due_subscription_notices d
    join public.hone_subscription_notices n on n.id=d.id
    where n.attempt_id=p_attempt and (p_recipient is null or lower(d.recipient)=lower(p_recipient)) and n.retry_at<=now()
      and (n.first_send_at is null or n.first_send_at > now()-interval '23 hours')
    order by n.retry_at,n.id limit 1 for update of n skip locked;
  if not found then return null; end if;
  update public.hone_subscription_notices set lease=token,retry_at=now()+interval '5 minutes' where id=notice.id;
  return to_jsonb(notice) || jsonb_build_object('lease',token);
end $$;
revoke all on function public.claim_hone_purchase_notice(uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.claim_hone_purchase_notice(uuid,text) to service_role;

-- A paid invoice was carried out when its receipt is owed or sent, a failed one when its failure or its payment is saved.
create function public.hone_billing_invoice_known(p_attempt uuid, p_invoice text, p_failed boolean) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.hone_subscription_notices n
      where n.attempt_id = p_attempt and n.invoice_id = p_invoice and n.kind = 'receipt')
    or (p_failed and exists (select 1 from public.hone_renewal_invoices i
      where i.attempt_id = p_attempt and i.invoice_id = p_invoice and i.failed_at is not null));
$$;
revoke all on function public.hone_billing_invoice_known(uuid,text,boolean) from public, anon, authenticated, service_role;
grant execute on function public.hone_billing_invoice_known(uuid,text,boolean) to service_role;

commit;
