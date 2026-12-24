-- ORDER: apply this BEFORE the application change ships
-- 0602: what an owner agreed to before a Checkout that starts a monthly charge: the Terms, the Privacy Policy and the charge
-- itself, one row each, with the version of the text. The charge row also keeps the plan, the amount, the currency and the words.
-- A plan change saves its charge row the same way, and claim_hone_subscription_change now waits for it. That command starts from
-- the newest body there is, which is still 0389's: no later migration replaced it. This file stops if it finds another body.
-- It also adds two owner emails about tax to the queue of 0387: tax_start before the first charge with tax, tax_address when the
-- billing address gives no place. Both are due only before the renewal they speak of. The view is otherwise the one of 0526,
-- compared here with what the database has, as 0526 did with 0505. Last, one read of studio names for the Admin page "Taxes".
-- This is Hone's own price to an owner, not money of a studio, so its columns are not named like the money columns that
-- 0214 reads to prove which currency a studio charges in.
-- A saved consent stays when the purchase or the sign-in account is deleted: only its link becomes empty. The daily clean-up of
-- unfinished sign-ups (0387) still deletes those after 30 days, and leaves the consent behind without the link to them. Stripe's own
-- Checkout and subscription ids stay on it, so it can still be matched to the payment it allowed. It holds no name or address.
-- No saved acceptance, purchase or studio changes. Until this is applied the new application opens no Checkout and changes no
-- plan, because it does not go on without the record. With this applied, an older application's plan change is not carried out.
-- Independent of 0596: the Terms and Privacy version is the one the database names at that moment.
-- Rollback: supabase/rollbacks/0602_subscription_tax_and_consent.down.sql, only while no consent and no tax email is saved.
-- Proved in tests/db/checkout-consents-0602.db.test.ts and tests/db/subscription-tax-notices-0602.db.test.ts.
begin;
set local lock_timeout = '5s';

create temporary view expected_0602_predecessor with (security_invoker=true) as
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

do $$ begin
  if (select md5(regexp_replace(p.prosrc, '\s+', '', 'g')) from pg_catalog.pg_proc p
      where p.oid = to_regprocedure('public.claim_hone_subscription_change(uuid)')) is distinct from 'd1615bf14480bfd7ab9fab3be9d71209' then
    raise exception '0602 requires the exact 0389 claim_hone_subscription_change' using errcode = '23514';
  end if;
  if not exists (select from pg_catalog.pg_class where oid = to_regclass('public.hone_due_subscription_notices')
       and relkind = 'v' and 'security_invoker=true' = any(reloptions))
     or pg_catalog.pg_get_viewdef('public.hone_due_subscription_notices'::regclass)
        is distinct from pg_catalog.pg_get_viewdef('pg_temp.expected_0602_predecessor'::regclass) then
    raise exception '0602 requires the exact 0526 notice view' using errcode = '23514';
  end if;
end $$;
drop view pg_temp.expected_0602_predecessor;

create table public.hone_checkout_consents (
  id             uuid primary key default gen_random_uuid(),
  attempt_id     uuid references public.hone_signup_attempts (id) on delete set null,
  -- Null for a new purchase, else the restart (restart_id) or the plan change (change_id) of the purchase it was given for.
  request_id     uuid,
  user_id        uuid references auth.users (id) on delete set null,
  kind           text not null check (kind in ('terms', 'privacy', 'recurring_charge')),
  text_version   text not null check (length(text_version) between 1 and 40),
  plan           text check (plan in ('solo', 'studio')),
  price_minor    integer check (price_minor > 0),
  price_currency text check (price_currency = 'usd'),
  charge_text    text check (length(charge_text) between 1 and 2000),
  accepted_at    timestamptz not null default now(),
  -- Stripe's own ids: they still find the payment this allowed when the links above are empty.
  checkout_id     text,
  subscription_id text,
  constraint hone_checkout_consents_charge check (
    num_nonnulls(plan, price_minor, price_currency, charge_text) = case when kind = 'recurring_charge' then 4 else 0 end)
);
-- Once per purchase. Rows whose purchase is gone are left out, because two of them may say the same.
create unique index hone_checkout_consents_once on public.hone_checkout_consents
  (attempt_id, request_id, kind, text_version, plan, price_minor) nulls not distinct where attempt_id is not null;
create index hone_checkout_consents_user on public.hone_checkout_consents (user_id);
alter table public.hone_checkout_consents enable row level security;
revoke all on public.hone_checkout_consents from public, anon, authenticated, service_role;
grant select on public.hone_checkout_consents to service_role;

-- The consent is saved before Stripe is asked, so the ids come later: the Checkout when the purchase gets it, the subscription when
-- it is paid. A restart is the one change of an existing subscription, and restart_id still names it here. A saved id never changes.
create function public.hone_consents_keep_payment_ids() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.hone_checkout_consents c
    set checkout_id = coalesce(c.checkout_id, case when old.restart_id is null then new.session_id end),
        subscription_id = coalesce(c.subscription_id, new.subscription_id)
    where c.attempt_id = new.id and c.request_id is not distinct from old.restart_id;
  return null;
end $$;
revoke all on function public.hone_consents_keep_payment_ids() from public, anon, authenticated, service_role;
create trigger hone_consents_keep_payment_ids after update of session_id, subscription_id on public.hone_signup_attempts
  for each row when ((new.session_id, new.subscription_id) is distinct from (old.session_id, old.subscription_id))
  execute function public.hone_consents_keep_payment_ids();

-- The same words for the same Checkout are saved once and keep their first time. Words that change while a Checkout is open are
-- saved beside the first ones, with the id of that Checkout.
create function public.record_hone_checkout_consents(p_attempt uuid, p_user uuid, p_restart uuid, p_plan text,
  p_price_minor integer, p_price_currency text, p_charge_version text, p_charge_text text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_checkout text;
begin
  select case when p_restart is null then a.session_id end into v_checkout from public.hone_signup_attempts a
    where a.id = p_attempt and a.user_id = p_user and a.plan = p_plan
      and case when p_restart is null then a.state = 'open'
               else a.state = 'paid' and a.canceled_at is not null and a.restart_id = p_restart end
    for update;
  if not found then return false; end if;
  insert into public.hone_checkout_consents
    (attempt_id, request_id, user_id, kind, text_version, plan, price_minor, price_currency, charge_text, checkout_id)
  values
    (p_attempt, p_restart, p_user, 'terms', public.current_terms_version(), null, null, null, null, v_checkout),
    (p_attempt, p_restart, p_user, 'privacy', public.current_privacy_version(), null, null, null, null, v_checkout),
    (p_attempt, p_restart, p_user, 'recurring_charge', p_charge_version, p_plan, p_price_minor, p_price_currency, p_charge_text, v_checkout)
  on conflict do nothing;
  return true;
end $$;
revoke all on function public.record_hone_checkout_consents(uuid,uuid,uuid,text,integer,text,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.record_hone_checkout_consents(uuid,uuid,uuid,text,integer,text,text,text) to service_role;

-- This names the owner who confirmed. The move to Solo is only for the owner who subscribed, as in request_hone_subscription_change.
-- A change that waited longer is moved inside the five minutes of the claim below, so the claim cannot drop it at the same moment.
-- A running claim's lease stays as it is.
create function public.record_hone_plan_change_consent(p_change uuid, p_user uuid, p_plan text, p_price_minor integer,
  p_price_currency text, p_charge_version text, p_charge_text text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_attempt      uuid;
  v_subscription text;
begin
  update public.hone_signup_attempts a set retry_change_at = greatest(a.retry_change_at, now() - interval '1 minute')
    where a.change_id = p_change and a.change_target = p_plan and a.state = 'paid' and a.canceled_at is null
      and (p_plan <> 'solo' or a.user_id = p_user)
      and exists (select 1 from public.practitioners p
        where p.studio_id = a.studio_id and p.user_id = p_user and p.role = 'owner' and p.active)
    returning a.id, a.subscription_id into v_attempt, v_subscription;
  if v_attempt is null then return false; end if;
  insert into public.hone_checkout_consents
    (attempt_id, request_id, user_id, kind, text_version, plan, price_minor, price_currency, charge_text, subscription_id)
  values (v_attempt, p_change, p_user, 'recurring_charge', p_charge_version, p_plan, p_price_minor, p_price_currency, p_charge_text, v_subscription)
  on conflict do nothing;
  return true;
end $$;
revoke all on function public.record_hone_plan_change_consent(uuid,uuid,text,integer,text,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.record_hone_plan_change_consent(uuid,uuid,text,integer,text,text,text) to service_role;

-- A plan change without its saved consent is never carried out. The application asks for its own change by id only after it tried
-- to save the consent, so without one the change is dropped at once; the scheduled job (no id) drops it after five minutes.
-- The row is locked first, so the statement that drops sees a consent that was being saved at the same moment.
create or replace function public.claim_hone_subscription_change(p_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a public.hone_signup_attempts;
begin
  perform 1 from public.hone_signup_attempts l where l.change_id=p_id for update;
  update public.hone_signup_attempts u set change_target=null, retry_change_at=null
    where u.change_target in ('solo','studio')
      and case when p_id is null then u.retry_change_at <= now() - interval '5 minutes' else u.change_id=p_id end
      and not exists (select 1 from public.hone_checkout_consents c where c.attempt_id=u.id and c.request_id=u.change_id);
  select * into a from public.hone_signup_attempts q where q.change_target is not null
    and (p_id is null or q.change_id=p_id) and q.retry_change_at<=now()
    and (q.change_target in ('cancel','resume')
      or exists (select 1 from public.hone_checkout_consents c where c.attempt_id=q.id and c.request_id=q.change_id))
    order by q.retry_change_at limit 1 for update skip locked;
  if not found then return null; end if;
  update public.hone_signup_attempts set retry_change_at=now()+interval '1 minute' where id=a.id;
  return jsonb_build_object('id',a.change_id,'target',a.change_target,'plan',a.plan,'user',a.user_id,
    'attempt',a.id,'subscription',a.subscription_id,'customer',a.customer_id);
end $$;

alter table public.hone_subscription_notices drop constraint hone_subscription_notices_kind_check;
alter table public.hone_subscription_notices
  add column renews_at timestamptz,
  add constraint hone_subscription_notices_kind_check
    check (kind in ('receipt','warning','paused','cancel_scheduled','payment_canceled','tax_start','tax_address')),
  add constraint hone_subscription_notices_renewal check ((kind in ('tax_start','tax_address')) = (renews_at is not null));

create or replace view public.hone_due_subscription_notices with (security_invoker=true) as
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

-- One email of each kind per renewal, however often Stripe repeats its message.
create function public.owe_hone_tax_notice(p_attempt uuid, p_subscription text, p_kind text, p_renews_at timestamptz)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.hone_signup_attempts a
    where a.id = p_attempt and a.state = 'paid' and a.subscription_id = p_subscription and a.canceled_at is null;
  if not found or p_kind not in ('tax_start','tax_address') then return false; end if;
  insert into public.hone_subscription_notices (attempt_id, invoice_id, kind, renews_at)
    values (p_attempt, 'renewal:' || extract(epoch from p_renews_at)::bigint, p_kind, p_renews_at)
    on conflict (attempt_id, invoice_id, kind) do nothing;
  return true;
end $$;
revoke all on function public.owe_hone_tax_notice(uuid,text,text,timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.owe_hone_tax_notice(uuid,text,text,timestamptz) to service_role;

create function public.hone_tax_start_was_sent(p_attempt uuid, p_renews_at timestamptz) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.hone_subscription_notices n
    where n.attempt_id = p_attempt and n.kind = 'tax_start' and n.renews_at = p_renews_at and n.sent_at is not null);
$$;
revoke all on function public.hone_tax_start_was_sent(uuid,timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.hone_tax_start_was_sent(uuid,timestamptz) to service_role;

-- For the Admin page "Taxes": the studio each subscription belongs to. Stripe knows the purchase, not the studio.
create function public.hone_studios_of_purchases(p_attempts uuid[]) returns table (attempt_id uuid, studio_id uuid, studio_name text)
language sql stable security definer set search_path = '' as $$
  select a.id, s.id, s.name from public.hone_signup_attempts a join public.studios s on s.id = a.studio_id where a.id = any (p_attempts);
$$;
revoke all on function public.hone_studios_of_purchases(uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.hone_studios_of_purchases(uuid[]) to service_role;

commit;
