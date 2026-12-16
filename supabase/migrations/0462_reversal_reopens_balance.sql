-- A payment reversal reopens the client's balance only when the owner says the client owes it (Sam, 12 Dec 2026; HON-128, HON-236).
--
-- Until now only a SUCCEEDED price reduction added back to what a visit still owes: a payment reversal left a paid visit paid. Hone does not record
-- who paid a payment (a cash, transfer or other payment may have come from an insurer), so a reversal is never turned into client-owed money
-- automatically. Every payment reversal the owner records in Hone is stamped reversal_decision 'payer_unknown' and adds back NOTHING. The owner then
-- decides, through decide_payment_reversal, once:
--   client_owes          the client paid it, so the client owes it again: it adds back once the refund SUCCEEDS (the only state that reopens);
--   paid_by_insurer      an insurer paid it: still open for the owner to reconcile, and never client-owed until the owner decides client_owes;
--   client_does_not_owe  closed: the client owes none of it.
-- payer_unknown and paid_by_insurer are open: an amount that needs the owner's reconciliation, shown to the owner only. client_owes and
-- client_does_not_owe are final. A pending or failed refund adds back nothing, and a settled refund is final (0393 payment_refunds_guard), so a refund
-- never fails after it has reopened a balance. Every tender stays bounded by what is outstanding (visit_payment_refusal and the card wall read this
-- same function), so a reopened amount can be collected once and no more.
--
-- WHICH reversals: the trigger stamps payer_unknown on INSERT only for kind payment_reversal, source 'hone' and not legacy. Every row that exists
-- before this migration keeps NULL (recorded under the old rule, "a paid visit stays paid"), and so does a price reduction, a refund observed in the
-- Stripe dashboard and a legacy single-card mirror row: NULL never reopens and never asks for reconciliation.
--
-- GUARDS: a preamble refuses unless visit_payment_position is the 0394 body (md5 6068cf5eede045f01eca7b2cf172917d) and the columns do not exist yet; an
-- after-check records the new body (md5 a87a6864046a9a69cbbf573f9e485b30). visit_payment_position stays internal (no role may execute it). decide_payment_reversal is
-- owner only: revoked from every role, then granted to authenticated.
-- ORDER: apply this BEFORE the application change ships, and as close to that deploy as possible. The application reads reversal_decision and calls
-- decide_payment_reversal; a reversal recorded between the apply and the deploy stays payer_unknown, which reopens nothing.
-- Rollback: supabase/rollbacks/0462_reversal_reopens_balance.down.sql (refuses once any reversal has a decision).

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
  if exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = 'public.payment_refunds'::regclass
               and a.attname in ('reversal_decision', 'reversal_decided_at', 'reversal_decided_by_practitioner_id') and not a.attisdropped)
     or pg_catalog.to_regprocedure('public.decide_payment_reversal(uuid,uuid,text)') is not null then
    raise exception '0462 refuses to run: payment_refunds.reversal_decision or decide_payment_reversal already exists';
  end if;
  if pg_catalog.to_regprocedure('public.is_studio_owner(uuid)') is null or pg_catalog.to_regprocedure('public.session_actor_practitioner(uuid)') is null
     or pg_catalog.to_regprocedure('public.appointment_settlement_lock_key(uuid)') is null
     or pg_catalog.to_regprocedure('public.write_appointment_audit(uuid,text,uuid,text,jsonb)') is null then
    raise exception '0462 refuses to run: a function this migration builds on is missing';
  end if;
end
$pre$;

alter table public.payment_refunds
  add column reversal_decision text,
  add column reversal_decided_at timestamptz,
  add column reversal_decided_by_practitioner_id uuid,
  add constraint payment_refunds_reversal_decision_check
    check (reversal_decision is null or reversal_decision in ('payer_unknown', 'paid_by_insurer', 'client_owes', 'client_does_not_owe')),
  add constraint payment_refunds_reversal_decided_check
    check ((reversal_decided_at is null) = (reversal_decision is null or reversal_decision = 'payer_unknown')
           and (reversal_decided_by_practitioner_id is null) = (reversal_decided_at is null)),
  add constraint payment_refunds_reversal_decider_fk foreign key (reversal_decided_by_practitioner_id, studio_id)
    references public.practitioners (id, studio_id) on delete restrict;

-- The stamp is the database's, never the caller's. A decision moves an OPEN state (payer_unknown, paid_by_insurer) once to another state; client_owes
-- and client_does_not_owe never move; NULL never moves. A failed refund returned nothing, so it takes no decision.
create function public.payment_refunds_reversal_decision() returns trigger
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.reversal_decision := case when new.kind = 'payment_reversal' and new.source = 'hone' and not new.legacy then 'payer_unknown' end;
    new.reversal_decided_at := null;
    new.reversal_decided_by_practitioner_id := null;
  elsif new.reversal_decision is distinct from old.reversal_decision then
    if old.reversal_decision is null or old.reversal_decision not in ('payer_unknown', 'paid_by_insurer')
       or new.reversal_decision is null or new.reversal_decision not in ('paid_by_insurer', 'client_owes', 'client_does_not_owe') then
      raise exception 'payment_refunds: a reversal decision moves once from an open state and is then final' using errcode = '23514';
    end if;
    if new.status = 'failed' then
      raise exception 'payment_refunds: a failed refund returned nothing, so it takes no decision' using errcode = '23514';
    end if;
    new.reversal_decided_at := now();
  elsif new.reversal_decided_at is distinct from old.reversal_decided_at
        or new.reversal_decided_by_practitioner_id is distinct from old.reversal_decided_by_practitioner_id then
    raise exception 'payment_refunds: who decided a reversal, and when, is written with the decision' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all privileges on function public.payment_refunds_reversal_decision() from public, anon, authenticated, service_role;
create trigger payment_refunds_reversal_decision_trg
  before insert or update on public.payment_refunds
  for each row execute function public.payment_refunds_reversal_decision();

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
    -- Refunds that SUCCEEDED and add back to what is outstanding: a price reduction (the bill dropped by the same amount) and a payment reversal the owner
    -- decided the CLIENT owes again (0462, reversal_decision client_owes). An insurer or unknown payer adds back nothing. A pending or failed refund adds back nothing.
    cross join lateral (
      select coalesce(sum(pr.amount_cents), 0)::integer as reduced,
             coalesce(sum(pr.amount_cents) filter (where pr.attempt_id is null or pa.stripe_livemode is true), 0)::integer as reduced_real
        from public.payment_refunds pr
        left join public.payment_charge_attempts pa on pa.id = pr.attempt_id
       where pr.studio_id = p_studio and pr.appointment_id = p_appointment and (pr.kind = 'price_reduction' or pr.reversal_decision = 'client_owes') and pr.status = 'succeeded'
         -- a reduction on a card payment that does not count (see studio_has_gone_live) adds back nothing: the card itself was never subtracted
         and (pr.attempt_id is null or public.card_counts_toward_capacity(p_studio, pa.stripe_livemode))) d
   where b.studio_id = p_studio and b.appointment_id = p_appointment and b.superseded_at is null;
$$;
revoke all privileges on function public.visit_payment_position(uuid, uuid) from public, anon, authenticated, service_role;

-- Owner only. The caller's membership is resolved first (session_actor_practitioner raises for a receptionist, an inactive member and a stranger),
-- then ownership; then the refund, under the visit's settlement lock (the same lock every tender takes, so a reopened amount is bounded at once).
create function public.decide_payment_reversal(p_studio_id uuid, p_refund_id uuid, p_decision text)
returns table (result text, decision text)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
  r public.payment_refunds%rowtype;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::text; return;
  end if;
  if p_decision is null or p_decision not in ('paid_by_insurer', 'client_owes', 'client_does_not_owe') then
    return query select 'invalid_input'::text, null::text; return;
  end if;
  select * into r from public.payment_refunds x where x.id = p_refund_id and x.studio_id = p_studio_id;
  if not found or r.appointment_id is null then
    return query select 'not_found'::text, null::text; return;
  end if;
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(r.appointment_id));
  select * into r from public.payment_refunds x where x.id = p_refund_id for update;
  if r.reversal_decision is null then
    return query select 'not_a_reversal'::text, null::text; return;
  end if;
  if r.reversal_decision = p_decision then
    return query select 'already_decided'::text, r.reversal_decision; return;
  end if;
  if r.reversal_decision in ('client_owes', 'client_does_not_owe') then
    return query select 'decision_final'::text, r.reversal_decision; return;
  end if;
  if r.status = 'failed' then
    return query select 'refund_failed'::text, r.reversal_decision; return;
  end if;
  update public.payment_refunds set reversal_decision = p_decision, reversal_decided_by_practitioner_id = actor where id = r.id;
  perform public.write_appointment_audit(r.appointment_id, 'practitioner', actor, 'payment_reversal_decided',
                                         jsonb_build_object('refund_id', r.id, 'from', r.reversal_decision, 'to', p_decision));
  return query select 'decided'::text, p_decision;
end;
$$;
revoke all privileges on function public.decide_payment_reversal(uuid, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.decide_payment_reversal(uuid, uuid, text) to authenticated;


do $guard$
begin
  if not exists (select 1 from pg_catalog.pg_proc p
                  where p.oid = pg_catalog.to_regprocedure('public.visit_payment_position(uuid,uuid)')
                    and pg_catalog.md5(p.prosrc) = 'a87a6864046a9a69cbbf573f9e485b30' and p.prosecdef
                    and not pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
                    and not pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
                    and not pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
                    and not pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE')) then
    raise exception '0462 after-check refuses to run: visit_payment_position is not the 0462 body';
  end if;
end
$guard$;

commit;
