-- ORDER: apply this BEFORE the application change ships, right after 0599 to 0601
-- 0603: a payment that arrives late never goes to a studio that Hone offered on other terms.
-- 0599 creates and offers no studio while its owner can still pay an ordinary Checkout, and waits 35 minutes. Stripe can
-- deliver a payment later than that. The purchase was then bound to the offered studio (0481), whose owner was promised
-- free access. Now it is held for an operator, like every purchase that Hone cannot place: the buyer's payment and
-- subscription are kept, no studio changes, and the alert and scripts/billing/resolve-held-signup.mjs are the ones of 0424.
-- When the free access of that studio is over, the purchase can be bound to it.
-- One more answer of hone_paid_attempt_blocker, which the payment and the operator's answer both ask. A studio without an
-- agreement gets the same answer as before. No row changes.
-- It is the last answer, so it hides no other one: an owner who chooses a plan for this very studio (0601, intent 'existing')
-- has agreed to pay for it, and there only the other answers count.
-- Rollback: supabase/rollbacks/0603_late_payment_agreement.down.sql, at any time, and before those of 0601 and 0599.
-- Proved in tests/db/late-payment-agreement-0603.db.test.ts.
begin;
set local lock_timeout = '5s';

do $$
begin
  if (select md5(prosrc) from pg_catalog.pg_proc where oid = to_regprocedure('public.hone_paid_attempt_blocker(text,uuid,text)'))
     is distinct from '79f52b135ede013df95d601767f72a48' then
    raise exception '0603 needs the 0481 body of hone_paid_attempt_blocker' using errcode = '23514';
  end if;
  if to_regclass('public.hone_studio_agreements') is null or to_regprocedure('public.hone_access_ending(uuid)') is null then
    raise exception '0603 needs 0599' using errcode = '23514';
  end if;
  if to_regprocedure('public.claim_hone_studio_plan(uuid,uuid,text,uuid,text,text)') is null then
    raise exception '0603 needs 0601' using errcode = '23514';
  end if;
end $$;

create or replace function public.hone_paid_attempt_blocker(p_plan text, p_target uuid, p_country text) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.studio_payment_jurisdictions j where j.studio_id = p_target
                 and (j.payment_country, j.payment_currency) is distinct from (p_country, public.hone_signup_currency(p_country))) then 'studio_currency'
    when (select count(*) from public.practitioners p where p.studio_id = p_target and p.active)
       + (select count(*) from public.pending_invitations i where i.studio_id = p_target and i.status = 'pending'
          and i.role is distinct from 'receptionist' and i.expires_at > now())
       > case p_plan when 'solo' then 1 else 3 end then 'seat_limit'
    when exists (select 1 from public.hone_studio_agreements a where a.studio_id = p_target and a.state in ('sent', 'accepted')
                 and (a.free_ends_at is null or a.free_ends_at > now()))
     and not exists (select 1 from public.hone_access_ending(p_target) e where e.ends_at <= now()) then 'studio_has_agreement'
  end;
$$;

commit;
