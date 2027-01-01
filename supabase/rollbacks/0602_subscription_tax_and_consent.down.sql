-- Rollback of 0602. Refused once an owner's consent is saved: it is the proof of what they agreed to. Refused too once a tax
-- email is saved: it says whether an owner was told before the first charge with tax.
begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.hone_checkout_consents) then
    raise exception '0602 rollback refused: a consent is saved' using errcode = '55000';
  end if;
  if exists (select 1 from public.hone_subscription_notices where kind in ('tax_start','tax_address')) then
    raise exception '0602 rollback refused: a tax email is saved' using errcode = '55000';
  end if;
end $$;
create or replace function public.claim_hone_subscription_change(p_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a public.hone_signup_attempts;
begin
  select * into a from public.hone_signup_attempts where change_target is not null
    and (p_id is null or change_id=p_id) and retry_change_at<=now()
    order by retry_change_at limit 1 for update skip locked;
  if not found then return null; end if;
  update public.hone_signup_attempts set retry_change_at=now()+interval '1 minute' where id=a.id;
  return jsonb_build_object('id',a.change_id,'target',a.change_target,'plan',a.plan,'user',a.user_id,
    'attempt',a.id,'subscription',a.subscription_id,'customer',a.customer_id);
end $$;
drop function public.owe_hone_tax_notice(uuid,text,text,timestamptz);
drop function public.hone_tax_start_was_sent(uuid,timestamptz);
drop function public.hone_studios_of_purchases(uuid[]);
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

alter table public.hone_subscription_notices
  drop constraint hone_subscription_notices_renewal,
  drop constraint hone_subscription_notices_kind_check,
  drop column renews_at,
  add constraint hone_subscription_notices_kind_check check (kind in ('receipt','warning','paused','cancel_scheduled','payment_canceled'));
drop function public.record_hone_plan_change_consent(uuid,uuid,text,integer,text,text,text);
drop function public.record_hone_checkout_consents(uuid,uuid,uuid,text,integer,text,text,text);
drop trigger hone_consents_keep_payment_ids on public.hone_signup_attempts;
drop function public.hone_consents_keep_payment_ids();
drop table public.hone_checkout_consents;

commit;
