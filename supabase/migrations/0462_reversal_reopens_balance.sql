-- An owner-chosen payment reversal reopens the balance it returned (Sam, 12 Dec 2026; HON-128, HON-236).
--
-- Until now only a SUCCEEDED price reduction added back to what a visit still owes: a payment reversal left a paid visit paid. From this migration a
-- payment reversal the owner records in Hone adds its amount back once it SUCCEEDS. A pending or failed refund adds back nothing, and a settled refund is
-- final (0393 payment_refunds_guard), so a refund never fails after it has reopened a balance. Every tender stays bounded by what is outstanding
-- (visit_payment_refusal and the card wall read this same function), so the reopened amount can be collected once and no more.
--
-- WHICH reversals: a new column payment_refunds.reopens_balance, stamped on INSERT and never changed. It is true only for kind payment_reversal,
-- source 'hone' and not legacy. Every row that exists before this migration keeps false: those reversals were recorded under the old rule ("a paid
-- visit stays paid") and do not reopen anything. A refund observed in the Stripe dashboard and a legacy single-card mirror row are never stamped.
--
-- GUARDS: a preamble refuses unless visit_payment_position is the 0394 body (md5 6068cf5eede045f01eca7b2cf172917d) and the column does not exist yet; an after-check
-- records the new body (md5 f1a43785e89a3dbe1cf66db3a96f0a5d). Grants are restated: the function stays internal (no role may execute it).
-- ORDER: apply this BEFORE the application change ships, and as close to that deploy as possible. The application reads reopens_balance, and
-- a reversal recorded between the apply and the deploy is stamped while the old form is still on screen.
-- Rollback: supabase/rollbacks/0462_reversal_reopens_balance.down.sql (refuses once any reversal has reopened a balance).

begin;

set local lock_timeout = '5s';

do $guard$
begin
  if not exists (select 1 from pg_catalog.pg_proc p
                  where p.oid = pg_catalog.to_regprocedure('public.visit_payment_position(uuid,uuid)')
                    and pg_catalog.md5(p.prosrc) = '6068cf5eede045f01eca7b2cf172917d' and p.prosecdef
                    and not pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
                    and not pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
                    and not pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
                    and not pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE')) then
    raise exception '0462 refuses to run: visit_payment_position is not the 0394 body';
  end if;
end
$guard$;

do $pre$
begin
  if exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = 'public.payment_refunds'::regclass and a.attname = 'reopens_balance' and not a.attisdropped) then
    raise exception '0462 refuses to run: payment_refunds.reopens_balance already exists';
  end if;
end
$pre$;

alter table public.payment_refunds add column reopens_balance boolean not null default false;

create function public.payment_refunds_reopens_balance() returns trigger
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.reopens_balance := (new.kind = 'payment_reversal' and new.source = 'hone' and not new.legacy);
  elsif new.reopens_balance is distinct from old.reopens_balance then
    raise exception 'payment_refunds: reopens_balance is set when the refund is recorded and never changes' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all privileges on function public.payment_refunds_reopens_balance() from public, anon, authenticated, service_role;
create trigger payment_refunds_reopens_balance_trg
  before insert or update on public.payment_refunds
  for each row execute function public.payment_refunds_reopens_balance();

create or replace function public.visit_payment_position(p_studio uuid, p_appointment uuid)
returns table (bill_id uuid, currency text, total_cents integer, confirmed_cents integer, pending_cents integer,
               card_cents integer, refunded_cents integer, outstanding_cents integer, review_open boolean, test_card_room_cents integer)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select b.id, b.currency, b.total_cents,
         x.confirmed, x.pending, c.live_card, r.refunded,
         -- outstanding_cents ("still to collect") counts REAL money only: cash, transfers (confirmed or pending) and LIVE card payments. A Stripe TEST payment never counts, in ANY studio.
         greatest(0, b.total_cents - x.confirmed - x.pending - c.live_card + d.reduced_real),
         exists (select 1 from public.payment_refund_reviews v where v.studio_id = p_studio and v.appointment_id = p_appointment and v.resolved_at is null),
         -- the room a new TEST card has: test money is judged by the older rule (a test card counts until the studio is live), so test lanes and trial studios cannot stack test charges past the bill
         greatest(0, b.total_cents - x.confirmed - x.pending - c.card + d.reduced)
    from public.visit_bills b
    cross join lateral (
      select coalesce(sum(e.amount_cents) filter (where e.state = 'confirmed'), 0)::integer as confirmed,
             coalesce(sum(e.amount_cents) filter (where e.state = 'pending_confirmation'), 0)::integer as pending
        from public.visit_external_payments e
       where e.studio_id = p_studio and e.appointment_id = p_appointment) x
    cross join lateral (
      select coalesce(sum(a.amount_cents), 0)::integer as card,
             coalesce(sum(a.amount_cents) filter (where a.stripe_livemode is true), 0)::integer as live_card
        from public.payment_charge_attempts a
       where a.studio_id = p_studio and a.appointment_id = p_appointment and a.charge_reason = 'session_payment'
         and a.visit_bill_id is not null and a.status in ('ready', 'pending_stripe', 'succeeded')
         and public.card_counts_toward_capacity(p_studio, a.stripe_livemode)) c
    -- Money returned: payment_refund_money (0393), the one definition, for every settled payment of the visit.
    cross join lateral (
      select coalesce(sum(m.succeeded_cents), 0)::integer as refunded
        from (select a2.id as aid, null::uuid as eid from public.payment_charge_attempts a2
               where a2.studio_id = p_studio and a2.appointment_id = p_appointment and a2.charge_reason = 'session_payment'
                 and a2.visit_bill_id is not null and a2.status = 'succeeded'
              union all
              select null::uuid, e2.id from public.visit_external_payments e2
               where e2.studio_id = p_studio and e2.appointment_id = p_appointment and e2.state = 'confirmed') pay
        cross join lateral public.payment_refund_money(pay.aid, pay.eid) m) r
    -- Refunds that SUCCEEDED and add back to what is outstanding: a price reduction (the bill dropped by the same amount) and a payment reversal stamped
    -- reopens_balance (0462: the owner chose to return the payment in Hone, so what it returned is owed again). A pending or failed refund adds back nothing.
    cross join lateral (
      select coalesce(sum(pr.amount_cents), 0)::integer as reduced,
             coalesce(sum(pr.amount_cents) filter (where pr.attempt_id is null or pa.stripe_livemode is true), 0)::integer as reduced_real
        from public.payment_refunds pr
        left join public.payment_charge_attempts pa on pa.id = pr.attempt_id
       where pr.studio_id = p_studio and pr.appointment_id = p_appointment and (pr.kind = 'price_reduction' or pr.reopens_balance) and pr.status = 'succeeded'
         -- a reduction on a card payment that does not count (see studio_has_gone_live) adds back nothing: the card itself was never subtracted
         and (pr.attempt_id is null or public.card_counts_toward_capacity(p_studio, pa.stripe_livemode))) d
   where b.studio_id = p_studio and b.appointment_id = p_appointment and b.superseded_at is null;
$$;
revoke all privileges on function public.visit_payment_position(uuid, uuid) from public, anon, authenticated, service_role;

do $guard$
begin
  if not exists (select 1 from pg_catalog.pg_proc p
                  where p.oid = pg_catalog.to_regprocedure('public.visit_payment_position(uuid,uuid)')
                    and pg_catalog.md5(p.prosrc) = 'f1a43785e89a3dbe1cf66db3a96f0a5d' and p.prosecdef
                    and not pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
                    and not pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
                    and not pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
                    and not pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE')) then
    raise exception '0462 after-check refuses to run: visit_payment_position is not the 0462 body';
  end if;
end
$guard$;

commit;
