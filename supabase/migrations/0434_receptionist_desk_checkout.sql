-- ORDER: apply this BEFORE the application change ships
-- ===========================================================================
-- Receptionist desk checkout: record what the client paid in person.
--
-- An active receptionist of a studio may, from the desk, record that the client paid a COMPLETED visit in that studio by cash, e-transfer or
-- another way, at exactly the visit's quoted fee. That is the least privilege that lets the desk check a client out. Everything else stays
-- owner-only: waiving a fee, "still owes", changing the price, correcting or superseding an outcome, voiding or retiring a prepared card
-- charge, refunds of any kind, split-payment bills and card charges. Receptionists still read no payment table directly (no policy is added).
--
-- Attribution: a receptionist is not a practitioner, so appointment_settlements gains recorded_by_receptionist_id. Exactly one of the two
-- recorder columns is set, and each is fenced to the row's studio by a composite foreign key. A receptionist's record is never attributed to
-- the owner.
--
-- Order: applies after 0432 (studio taxes): while a studio collects tax, the desk refuses (studio_tax_active, 0432).
-- ===========================================================================
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.studio_tax_active(uuid)') is null or to_regprocedure('public.receptionist_actor_id(uuid)') is null
     or to_regprocedure('public.appointment_quoted_amount_cents(uuid,uuid)') is null
     or to_regprocedure('public.appointment_has_live_card_money(uuid,uuid,boolean)') is null then
    raise exception '0434: a function this migration builds on is missing (apply 0432 first)' using errcode = 'check_violation';
  end if;
end;
$$;

alter table public.appointment_settlements
  alter column recorded_by_practitioner_id drop not null,
  add column recorded_by_receptionist_id uuid;

alter table public.appointment_settlements
  add constraint appointment_settlements_receptionist_same_studio_fk
    foreign key (recorded_by_receptionist_id, studio_id)
    references public.studio_receptionists (id, studio_id) on delete restrict,
  add constraint appointment_settlements_one_recorder_check
    check (num_nonnulls(recorded_by_practitioner_id, recorded_by_receptionist_id) = 1);

-- Append-only now covers the new recorder column as well (0187's body plus one line).
create or replace function public.appointment_settlements_append_only()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if new.id is distinct from old.id
     or new.studio_id is distinct from old.studio_id
     or new.appointment_id is distinct from old.appointment_id
     or new.method is distinct from old.method
     or new.amount_cents is distinct from old.amount_cents
     or new.currency is distinct from old.currency
     or new.quoted_amount_cents is distinct from old.quoted_amount_cents
     or new.recorded_by_practitioner_id is distinct from old.recorded_by_practitioner_id
     or new.recorded_by_receptionist_id is distinct from old.recorded_by_receptionist_id
     or new.recorded_at is distinct from old.recorded_at
     or new.created_at is distinct from old.created_at
     or new.note is distinct from old.note
     or new.supersedes_id is distinct from old.supersedes_id
     or new.supersede_reason is distinct from old.supersede_reason then
    raise exception
      'appointment_settlements: financial records are append-only; correct by superseding, never by updating'
      using errcode = 'check_violation';
  end if;

  if old.superseded_at is not null
     and (new.superseded_at is distinct from old.superseded_at
          or new.superseded_by_settlement_id is distinct from old.superseded_by_settlement_id) then
    raise exception
      'appointment_settlements: a superseded record is retired once and cannot be re-pointed or revived'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

-- What the desk needs to check a visit out, for this studio's receptionist only. No processor ids, card details or amounts paid by card.
-- payment: 'none' | 'paid' | 'partial' | 'still_owes' | 'waived' | 'card' | 'billed'. The live settlement's real outcome, never collapsed to one
-- "settled": a visit the owner recorded as still owing or waived must not look paid at the desk. A visit with a live card payment or a
-- split bill is the owner's to handle. 'partial' is an owner-recorded external payment that covers less than the quote it was recorded
-- against (by its pre-tax subtotal when taxed, as settlementCoverage reads it); remaining_cents is what is still owed, null otherwise.
create function public.receptionist_visit_checkout(p_studio_id uuid, p_appointment_id uuid)
returns table (appointment_status text, quoted_amount_cents integer, currency text, payment_country text, payment text, settled_method text,
               remaining_cents integer)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_status    text;
  v_method    text;
  v_remaining integer;
begin
  if auth.uid() is null or public.receptionist_actor_id(p_studio_id) is null then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select a.status into v_status from public.appointments a where a.studio_id = p_studio_id and a.id = p_appointment_id;
  if not found then return; end if;
  select t.method,
         case when t.method in ('paid_cash', 'paid_e_transfer', 'paid_other_external') and t.quoted_amount_cents is not null
                   and coalesce(t.subtotal_cents, t.amount_cents) < t.quoted_amount_cents
              then t.quoted_amount_cents - coalesce(t.subtotal_cents, t.amount_cents) end
    into v_method, v_remaining
    from public.appointment_settlements t
   where t.studio_id = p_studio_id and t.appointment_id = p_appointment_id and t.superseded_at is null
   limit 1;
  return query
    select v_status,
           public.appointment_quoted_amount_cents(p_studio_id, p_appointment_id),
           j.payment_currency,
           j.payment_country,
           case
             when exists (select 1 from public.visit_bills b where b.studio_id = p_studio_id and b.appointment_id = p_appointment_id) then 'billed'
             when v_method in ('paid_cash', 'paid_e_transfer', 'paid_other_external') and v_remaining is not null then 'partial'
             when v_method in ('paid_cash', 'paid_e_transfer', 'paid_other_external') then 'paid'
             when public.appointment_has_live_card_money(p_studio_id, p_appointment_id, false) then 'card'
             -- After card: "still owes" then paid by card is the ordinary progression of a debt (0187), and the card money ranks higher.
             when v_method in ('still_owes', 'waived') then v_method
             else 'none'
           end,
           v_method,
           case when v_method in ('paid_cash', 'paid_e_transfer', 'paid_other_external')
                     and not exists (select 1 from public.visit_bills b where b.studio_id = p_studio_id and b.appointment_id = p_appointment_id)
                then v_remaining end
      from (select 1) one
      left join public.studio_payment_jurisdictions j on j.studio_id = p_studio_id;
end;
$$;

create function public.receptionist_record_appointment_settlement(
  p_studio_id uuid,
  p_appointment_id uuid,
  p_method text,
  p_seen_amount_cents integer,
  p_note text,
  p_livemode boolean
)
returns table (result text, settlement_id uuid, recorded_at timestamptz)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_receptionist uuid;
  v_note   text := nullif(btrim(coalesce(p_note, '')), '');
  v_status text;
  v_quoted integer;
  v_id     uuid;
  v_at     timestamptz;
  v_live   text;
begin
  -- Security: membership is derived from the signed-in user and the named studio, before any argument is looked at.
  v_receptionist := case when auth.uid() is null then null else public.receptionist_actor_id(p_studio_id) end;
  if v_receptionist is null then
    raise exception 'not_authorized' using errcode = '42501';
  end if;

  -- Waiving and "still owes" change what the client owes, not how they paid: owner-only.
  if p_method in ('waived', 'still_owes') then
    return query select 'owner_only'::text, null::uuid, null::timestamptz; return;
  end if;
  if p_appointment_id is null or p_method is null or p_method not in ('paid_cash', 'paid_e_transfer', 'paid_other_external')
     or p_seen_amount_cents is null or p_seen_amount_cents < 0 or p_seen_amount_cents > 200000
     or (v_note is not null and length(v_note) > 500) then
    return query select 'invalid_input'::text, null::uuid, null::timestamptz; return;
  end if;

  select a.status into v_status from public.appointments a where a.id = p_appointment_id and a.studio_id = p_studio_id;
  if not found then
    return query select 'not_found'::text, null::uuid, null::timestamptz; return;
  end if;
  if v_status is distinct from 'completed' then
    return query select 'not_completed'::text, null::uuid, null::timestamptz; return;
  end if;

  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(p_appointment_id));
  -- Security: re-read the status under a row lock. revert_appointment_outcome locks this row before reopening the visit, so FOR SHARE
  -- waits for it and then sees its result; a visit reopened between the first read and here is not checked out.
  select a.status into v_status from public.appointments a where a.id = p_appointment_id and a.studio_id = p_studio_id for share;
  if v_status is distinct from 'completed' then
    return query select 'not_completed'::text, null::uuid, null::timestamptz; return;
  end if;

  -- Every refusal is decided before anything is written.
  -- A live record the owner made as still owing or waived is the owner's: the desk neither overwrites it nor reports it as paid. Only a
  -- live paid record is already_settled (the desk's own replay included).
  select t.id, t.recorded_at, t.method into v_id, v_at, v_live
    from public.appointment_settlements t
   where t.studio_id = p_studio_id and t.appointment_id = p_appointment_id and t.superseded_at is null
   limit 1;
  if v_live in ('still_owes', 'waived') then
    return query select ('owner_recorded_' || v_live)::text, null::uuid, null::timestamptz; return;
  end if;
  if v_id is not null then
    return query select 'already_settled'::text, v_id, v_at; return;
  end if;
  if exists (select 1 from public.visit_bills b where b.studio_id = p_studio_id and b.appointment_id = p_appointment_id) then
    return query select 'visit_billed'::text, null::uuid, null::timestamptz; return;
  end if;
  if public.appointment_has_live_card_money(p_studio_id, p_appointment_id, coalesce(p_livemode, true)) then
    return query select 'card_payment_exists'::text, null::uuid, null::timestamptz; return;
  end if;
  -- A prepared card charge is the owner's to run or cancel: retiring it is a void, which the desk may not do.
  if exists (
    select 1
      from public.payment_charge_attempts a
      left join public.sessions s on s.id = a.session_id and s.studio_id = a.studio_id
     where a.studio_id = p_studio_id
       and a.charge_reason = 'session_payment'
       and a.status = 'ready'
       and coalesce(a.appointment_id, s.appointment_id) = p_appointment_id
  ) then
    return query select 'card_attempt_open'::text, null::uuid, null::timestamptz; return;
  end if;

  -- A studio collecting tax needs a taxed record (subtotal, tax, settings version). The desk does not write one, so it never records an
  -- untaxed sale for a taxing studio: the owner records it. Today no studio collects tax (activation is held), so this refuses nothing.
  if public.studio_tax_active(p_studio_id) then
    return query select 'tax_owner_only'::text, null::uuid, null::timestamptz; return;
  end if;

  -- The amount is the server's quote, never the desk's: a different figure is a price change, which is owner-only.
  v_quoted := public.appointment_quoted_amount_cents(p_studio_id, p_appointment_id);
  if v_quoted is null or v_quoted < 0 or v_quoted > 200000 then
    return query select 'no_price'::text, null::uuid, null::timestamptz; return;
  end if;
  if v_quoted = 0 then
    return query select 'nothing_due'::text, null::uuid, null::timestamptz; return;
  end if;
  if v_quoted <> p_seen_amount_cents then
    return query select 'fee_changed'::text, null::uuid, null::timestamptz; return;
  end if;

  insert into public.appointment_settlements (
    studio_id, appointment_id, method, amount_cents, quoted_amount_cents, recorded_by_receptionist_id, note
  )
  values (p_studio_id, p_appointment_id, p_method, v_quoted, v_quoted, v_receptionist, v_note)
  on conflict (studio_id, appointment_id) where superseded_at is null do nothing
  returning id, appointment_settlements.recorded_at into v_id, v_at;
  if v_id is not null then
    return query select 'recorded'::text, v_id, v_at; return;
  end if;

  select t.id, t.recorded_at, t.method into v_id, v_at, v_live
    from public.appointment_settlements t
   where t.studio_id = p_studio_id and t.appointment_id = p_appointment_id and t.superseded_at is null
   limit 1;
  if v_live in ('still_owes', 'waived') then
    return query select ('owner_recorded_' || v_live)::text, null::uuid, null::timestamptz; return;
  end if;
  return query select 'already_settled'::text, v_id, v_at;
end;
$$;

revoke all on function public.receptionist_visit_checkout(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.receptionist_record_appointment_settlement(uuid, uuid, text, integer, text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.receptionist_visit_checkout(uuid, uuid) to authenticated;
grant execute on function public.receptionist_record_appointment_settlement(uuid, uuid, text, integer, text, boolean) to authenticated;

comment on function public.receptionist_record_appointment_settlement(uuid, uuid, text, integer, text, boolean) is
  'Desk checkout: an active receptionist of the named studio records cash, e-transfer or other for a COMPLETED visit at exactly the server quote. Refuses waived and still_owes (owner_only), a changed fee (fee_changed), a billed visit, live card money and an open prepared card charge, and any visit of a studio collecting tax (tax_owner_only). A visit the owner already recorded as still owing or waived is refused (owner_recorded_still_owes, owner_recorded_waived) and left unchanged; already_settled means a live PAID record. Returns recorded | already_settled | owner_recorded_still_owes | owner_recorded_waived | owner_only | invalid_input | not_found | not_completed | visit_billed | card_payment_exists | card_attempt_open | tax_owner_only | no_price | nothing_due | fee_changed; raises 42501 for anyone else. authenticated only.';

commit;
