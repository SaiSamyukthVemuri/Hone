-- ORDER: apply this BEFORE the application change ships
-- 0744. The owner undoes a cash, e-transfer or other outside payment recorded by mistake (HON-215, rebuilt from #2192).
-- A settlement row is in exactly one of three states:
--   live       superseded_at, superseded_by_settlement_id, retire_reason and retired_by_practitioner_id are null
--   corrected  superseded_at and superseded_by_settlement_id are set                         (0187 supersede, unchanged)
--   undone     superseded_at, retire_reason and retired_by_practitioner_id are set           (this file)
-- superseded_at stays the one "no longer counts" stamp, so every reader of live settlements already leaves an undone row
-- out. Nothing is deleted, no attested field or tax line changes, no charge attempt is written and nothing goes to Stripe.
-- ROLLBACK: supabase/rollbacks/0744_undo_recorded_payment.down.sql refuses once a record was undone.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.appointment_settlement_lock_key(uuid)') is null
     or to_regprocedure('public.session_actor_practitioner(uuid)') is null
     or to_regprocedure('public.is_studio_owner(uuid)') is null
     or to_regclass('public.visit_bills') is null
     or to_regclass('public.visit_external_payments') is null then
    raise exception '0744: an object this migration builds on is missing' using errcode = 'check_violation';
  end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'appointment_settlements'
              and column_name in ('retire_reason', 'retired_by_practitioner_id')) then
    raise exception '0744: the undo columns already exist' using errcode = 'check_violation';
  end if;
end;
$$;

alter table public.appointment_settlements
  add column retire_reason text,
  add column retired_by_practitioner_id uuid,
  drop constraint appointment_settlements_superseded_evidence_check,
  add constraint appointment_settlements_retired_by_same_studio_fk
    foreign key (retired_by_practitioner_id, studio_id)
    references public.practitioners (id, studio_id) on delete restrict,
  add constraint appointment_settlements_superseded_evidence_check check (
    (superseded_at is null and superseded_by_settlement_id is null
      and retire_reason is null and retired_by_practitioner_id is null)
    or (superseded_at is not null and superseded_by_settlement_id is not null
      and retire_reason is null and retired_by_practitioner_id is null)
    or (superseded_at is not null and superseded_by_settlement_id is null
      and retire_reason is not null and length(btrim(retire_reason)) between 1 and 500
      and retired_by_practitioner_id is not null
      and method in ('paid_cash', 'paid_e_transfer', 'paid_other_external'))
  );

comment on column public.appointment_settlements.retire_reason is
  '0744. Why the owner undid this recorded payment. Set once, together with superseded_at.';
comment on column public.appointment_settlements.retired_by_practitioner_id is
  '0744. The owner who undid this recorded payment; superseded_at is when.';

-- The 0187 append-only guard lists its columns and does not know these two.
create function public.appointment_settlements_retirement_guard() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.retire_reason := null;
    new.retired_by_practitioner_id := null;
  elsif old.superseded_at is not null
     and (new.retire_reason is distinct from old.retire_reason
          or new.retired_by_practitioner_id is distinct from old.retired_by_practitioner_id) then
    raise exception 'appointment_settlements: who undid a record and why never change' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all on function public.appointment_settlements_retirement_guard() from public, anon, authenticated, service_role;
create trigger appointment_settlements_retirement_guard
  before insert or update on public.appointment_settlements
  for each row execute function public.appointment_settlements_retirement_guard();

-- Results: 'undone'; 'already_undone' (the same record, so a repeated or lost answer is safe); 'stale_target' (it was
-- corrected); 'not_a_payment' (waived or still owes); 'split_payment' (a visit paid through a bill); 'card_charge_exists';
-- 'not_owner'; 'not_found'; 'invalid_input'. Only 'undone' writes.
-- A refunded card charge refuses too: it still holds the chart's card slot (0394), so the visit could not be charged again.
-- Live card money always counts; test money counts only when the caller runs in test mode (0187).
create function public.undo_recorded_payment(
  p_studio_id uuid, p_settlement_id uuid, p_reason text, p_livemode boolean
) returns table (result text, settlement_id uuid, undone_at timestamptz)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_actor uuid;
  v_reason text := nullif(btrim(p_reason), '');
  v_appointment_id uuid;
  v_row public.appointment_settlements%rowtype;
begin
  if p_studio_id is null or p_settlement_id is null or v_reason is null or length(v_reason) > 500 then
    return query select 'invalid_input'::text, null::uuid, null::timestamptz; return;
  end if;
  v_actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::uuid, null::timestamptz; return;
  end if;

  select t.appointment_id into v_appointment_id from public.appointment_settlements t
   where t.id = p_settlement_id and t.studio_id = p_studio_id;
  if not found then
    return query select case when exists (select 1 from public.visit_external_payments e where e.id = p_settlement_id and e.studio_id = p_studio_id)
      then 'split_payment' else 'not_found' end::text, null::uuid, null::timestamptz;
    return;
  end if;

  -- The visit's key first, then the row: the order of the card claim, the webhook and every settlement command.
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(v_appointment_id));
  select * into v_row from public.appointment_settlements t
   where t.id = p_settlement_id and t.studio_id = p_studio_id for update;

  if v_row.superseded_at is not null then
    return query select case when v_row.retired_by_practitioner_id is not null then 'already_undone' else 'stale_target' end::text,
      v_row.id, case when v_row.retired_by_practitioner_id is not null then v_row.superseded_at end;
    return;
  end if;
  if v_row.method not in ('paid_cash', 'paid_e_transfer', 'paid_other_external') then
    return query select 'not_a_payment'::text, v_row.id, null::timestamptz; return;
  end if;
  if exists (select 1 from public.visit_bills b where b.studio_id = p_studio_id and b.appointment_id = v_appointment_id) then
    return query select 'split_payment'::text, v_row.id, null::timestamptz; return;
  end if;
  if exists (
    select 1
      from public.payment_charge_attempts a
      left join public.sessions s on s.id = a.session_id and s.studio_id = a.studio_id
     where a.studio_id = p_studio_id
       and a.charge_reason = 'session_payment'
       and (a.stripe_livemode or coalesce(p_livemode, true) = false)
       and coalesce(a.appointment_id, s.appointment_id) = v_appointment_id
       and (a.status in ('succeeded', 'pending_stripe')
            or (a.status = 'ready' and (a.stripe_payment_intent_id is not null or a.charged_at is not null)))
  ) then
    return query select 'card_charge_exists'::text, v_row.id, null::timestamptz; return;
  end if;

  update public.appointment_settlements t
     set superseded_at = now(), retire_reason = v_reason, retired_by_practitioner_id = v_actor
   where t.id = v_row.id;
  return query select 'undone'::text, v_row.id, now();
end;
$$;
revoke all on function public.undo_recorded_payment(uuid, uuid, text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.undo_recorded_payment(uuid, uuid, text, boolean) to authenticated;

commit;
