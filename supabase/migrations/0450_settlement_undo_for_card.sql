-- 0450: the owner undoes a manual payment outcome picked by mistake, so the visit can be charged by card (HON-215).
--
-- Before this, a live settlement (0187) could only be corrected to another manual method: supersede_appointment_settlement
-- requires a successor, and the method vocabulary deliberately has no card value. Once staff recorded e-transfer by
-- mistake, checkout never offered the card again.
--
-- THE SHAPE. A settlement row has three states, and this file adds the third:
--   live       superseded_at null, superseded_by_settlement_id null, retire_reason null, retired_by_practitioner_id null
--   corrected  superseded_at set,  superseded_by_settlement_id set,  retire fields null          (0187 supersede)
--   retired    superseded_at set,  superseded_by_settlement_id null, retire_reason and retired_by set   (this undo)
-- superseded_at stays the single "no longer live" stamp, so the one-live index and every reader that filters on
-- superseded_at is null (the claim, the record commands, ensure_visit_bill, checkout and the statements) already treat a
-- retired row as not live, unchanged. The row is never deleted and its attested fields never change.
--
-- WHAT IS NOT TOUCHED. No payment_charge_attempts row is written: a ready attempt the settlement cancelled stays
-- cancelled (0438 keeps a status forward-only), and checkout prepares a new one. The card runner, the claim and the
-- webhook reconciliation are unchanged; the undo takes the same appointment key they take.
begin;
set local lock_timeout = '5s';

alter table public.appointment_settlements
  add column retire_reason text,
  add column retired_by_practitioner_id uuid,
  add constraint appointment_settlements_retired_by_same_studio_fk
    foreign key (retired_by_practitioner_id, studio_id)
    references public.practitioners (id, studio_id) on delete restrict,
  add constraint appointment_settlements_retire_reason_check
    check (retire_reason is null or length(btrim(retire_reason)) between 1 and 500);

alter table public.appointment_settlements
  drop constraint appointment_settlements_superseded_evidence_check;
alter table public.appointment_settlements
  add constraint appointment_settlements_superseded_evidence_check
  check (
    (superseded_at is null and superseded_by_settlement_id is null
     and retire_reason is null and retired_by_practitioner_id is null)
    or (superseded_at is not null and superseded_by_settlement_id is not null
        and retire_reason is null and retired_by_practitioner_id is null)
    or (superseded_at is not null and superseded_by_settlement_id is null
        and retire_reason is not null and retired_by_practitioner_id is not null)
  );

-- The 0187 append-only guard enumerates its columns, so it does not know these two. An insert never arrives retired
-- (the same rule 0187 applies to superseded_at), and once a row is retired or corrected the retirement fields are
-- frozen. Setting them on a live row is only legal together with superseded_at, which the CHECK above enforces.
create function public.appointment_settlements_retirement_guard() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.retire_reason := null;
    new.retired_by_practitioner_id := null;
    return new;
  end if;
  if old.superseded_at is not null
     and (new.retire_reason is distinct from old.retire_reason
          or new.retired_by_practitioner_id is distinct from old.retired_by_practitioner_id) then
    raise exception 'appointment_settlements: a retired record is retired once and its reason and actor cannot change'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all on function public.appointment_settlements_retirement_guard() from public, anon, authenticated, service_role;
create trigger appointment_settlements_retirement_guard
  before insert or update on public.appointment_settlements
  for each row execute function public.appointment_settlements_retirement_guard();

-- OWNER ONLY, like the 0187 correction. p_expected_settlement_id is the record the owner was looking at; if it is no
-- longer live the answer is stale_target, never an undo of whatever is live now.
--
-- REFUSED when the visit has card money that succeeded (refunded or not: a refunded attempt still holds the session's
-- card slot, so undoing would not reopen the card), a charge in flight, or a ready attempt that already reached Stripe.
-- Live attempts always count; test-mode attempts count only when the caller says it runs in test mode (the 0187
-- asymmetry: a wrong mode can only make the check stricter). Order: validate, owner, unlocked read for the key,
-- the appointment key, the row lock, stale, card money, then the one write.
create function public.undo_appointment_settlement_for_card(
  p_studio_id uuid,
  p_expected_settlement_id uuid,
  p_reason text,
  p_livemode boolean
) returns table (result text, settlement_id uuid, retired_at timestamptz)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_actor uuid;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_appointment_id uuid;
  v_old public.appointment_settlements%rowtype;
  v_at timestamptz;
begin
  if p_studio_id is null or p_expected_settlement_id is null or v_reason is null or length(v_reason) > 500 then
    return query select 'invalid_input'::text, null::uuid, null::timestamptz;
    return;
  end if;

  v_actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::uuid, null::timestamptz;
    return;
  end if;

  select t.appointment_id into v_appointment_id
    from public.appointment_settlements t
   where t.id = p_expected_settlement_id and t.studio_id = p_studio_id;
  if not found then
    return query select 'not_found'::text, null::uuid, null::timestamptz;
    return;
  end if;

  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(v_appointment_id));

  select * into v_old
    from public.appointment_settlements t
   where t.id = p_expected_settlement_id and t.studio_id = p_studio_id
   for update;
  if not found then
    return query select 'not_found'::text, null::uuid, null::timestamptz;
    return;
  end if;
  if v_old.superseded_at is not null then
    return query select 'stale_target'::text, v_old.id, null::timestamptz;
    return;
  end if;

  if exists (
    select 1
      from public.payment_charge_attempts a
      left join public.sessions s on s.id = a.session_id and s.studio_id = a.studio_id
     where a.studio_id = p_studio_id
       and a.charge_reason = 'session_payment'
       and (a.stripe_livemode = true or coalesce(p_livemode, true) = false)
       and coalesce(a.appointment_id, s.appointment_id) = v_old.appointment_id
       and (a.status in ('succeeded', 'pending_stripe')
            or (a.status = 'ready' and (a.stripe_payment_intent_id is not null or a.charged_at is not null)))
  ) then
    return query select 'card_charge_exists'::text, v_old.id, null::timestamptz;
    return;
  end if;

  update public.appointment_settlements t
     set superseded_at = now(),
         retire_reason = v_reason,
         retired_by_practitioner_id = v_actor
   where t.id = v_old.id and t.superseded_at is null
  returning t.superseded_at into v_at;

  return query select 'undone'::text, v_old.id, v_at;
end;
$$;
revoke all on function public.undo_appointment_settlement_for_card(uuid, uuid, text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.undo_appointment_settlement_for_card(uuid, uuid, text, boolean) to authenticated;

commit;
