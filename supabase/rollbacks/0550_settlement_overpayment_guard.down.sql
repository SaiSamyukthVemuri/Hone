-- Rollback of 0550: restore 0446's two settlement commands, which record any amount entered.
begin;
set local lock_timeout = '5s';

do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.record_appointment_settlement(uuid,uuid,text,integer,text,boolean)')) is distinct from '2b8e02abbf4f67365c0ed6459772869a'
     or (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.supersede_appointment_settlement(uuid,uuid,text,integer,text,text,boolean)')) is distinct from 'f9aada537e587ddfd4d300ab921c5d65' then
    raise exception '0550 rollback: a settlement command is not the body this file was written against; re-derive it' using errcode = 'check_violation';
  end if;
end;
$$;

create or replace function public.record_appointment_settlement(
  p_studio_id uuid, p_appointment_id uuid, p_method text, p_amount_cents integer, p_note text, p_livemode boolean
)
returns table (result text, settlement_id uuid, recorded_at timestamptz)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_practitioner uuid;
  v_note         text := nullif(btrim(coalesce(p_note, '')), '');
  v_status       text;
  v_quoted       integer;
  v_id           uuid;
  v_at           timestamptz;
  v_tax          record;
begin
  if p_studio_id is null or p_appointment_id is null then
    return query select 'invalid_input'::text, null::uuid, null::timestamptz; return;
  end if;
  if p_method is null or p_method not in ('paid_cash', 'paid_e_transfer', 'paid_other_external', 'still_owes') then
    if p_method = 'waived' then
      return query select 'owner_only'::text, null::uuid, null::timestamptz; return;
    end if;
    return query select 'invalid_input'::text, null::uuid, null::timestamptz; return;
  end if;
  if p_amount_cents is null or p_amount_cents < 0 or p_amount_cents > 200000 or (v_note is not null and length(v_note) > 500) then
    return query select 'invalid_input'::text, null::uuid, null::timestamptz; return;
  end if;
  v_practitioner := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'owner_only'::text, null::uuid, null::timestamptz; return;
  end if;
  select a.status into v_status from public.appointments a where a.id = p_appointment_id and a.studio_id = p_studio_id;
  if not found then
    return query select 'not_found'::text, null::uuid, null::timestamptz; return;
  end if;
  if v_status is distinct from 'completed' then
    return query select 'not_completed'::text, null::uuid, null::timestamptz; return;
  end if;
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(p_appointment_id));
  -- Every refusal is decided before anything is written (0254).
  select t.id, t.recorded_at into v_id, v_at from public.appointment_settlements t
   where t.studio_id = p_studio_id and t.appointment_id = p_appointment_id and t.superseded_at is null limit 1;
  if v_id is not null then
    return query select 'already_settled'::text, v_id, v_at; return;
  end if;
  if public.appointment_has_live_card_money(p_studio_id, p_appointment_id, coalesce(p_livemode, true)) then
    return query select 'card_payment_exists'::text, null::uuid, null::timestamptz; return;
  end if;
  v_quoted := public.appointment_quoted_amount_cents(p_studio_id, p_appointment_id);
  if v_quoted is not null and (v_quoted < 0 or v_quoted > 200000) then
    return query select 'invalid_input'::text, null::uuid, null::timestamptz; return;
  end if;
  select * into v_tax from public.studio_sale_tax_from_collected(p_studio_id, p_appointment_id, p_amount_cents);
  if v_tax.result = 'timezone_missing' then
    return query select 'tax_timezone_missing'::text, null::uuid, null::timestamptz; return;
  end if;
  if v_tax.result not in ('off', 'assessed') then
    return query select 'tax_unavailable'::text, null::uuid, null::timestamptz; return;
  end if;
  perform public.retire_ready_card_attempts(p_studio_id, p_appointment_id, v_practitioner);
  insert into public.appointment_settlements (
    studio_id, appointment_id, method, amount_cents, quoted_amount_cents, recorded_by_practitioner_id, note,
    tax_settings_id, tax_date, subtotal_cents, tax_cents
  )
  values (
    p_studio_id, p_appointment_id, p_method, p_amount_cents, v_quoted, v_practitioner, v_note,
    v_tax.tax_settings_id, v_tax.tax_date, v_tax.subtotal_cents, v_tax.tax_cents
  )
  on conflict (studio_id, appointment_id) where superseded_at is null
  do nothing
  returning id, appointment_settlements.recorded_at into v_id, v_at;
  if v_id is not null then
    if v_tax.studio_tax_id is not null then
      insert into public.sale_tax_lines (studio_id, sale_kind, sale_id, service_id, studio_tax_id, label, rate_milli_pct, pricing_mode, tax_date, taxable_cents, tax_cents)
      values (p_studio_id, 'settlement', v_id, v_tax.service_id, v_tax.studio_tax_id, v_tax.label, v_tax.rate_milli_pct, v_tax.pricing_mode, v_tax.tax_date,
              v_tax.subtotal_cents, v_tax.tax_cents);
    end if;
    return query select 'recorded'::text, v_id, v_at; return;
  end if;
  select t.id, t.recorded_at into v_id, v_at from public.appointment_settlements t
   where t.studio_id = p_studio_id and t.appointment_id = p_appointment_id and t.superseded_at is null limit 1;
  return query select 'already_settled'::text, v_id, v_at;
end;
$$;

create or replace function public.supersede_appointment_settlement(
  p_studio_id uuid, p_expected_settlement_id uuid, p_method text, p_amount_cents integer, p_reason text, p_note text, p_livemode boolean
)
returns table (result text, settlement_id uuid, superseded_settlement_id uuid, recorded_at timestamptz)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_practitioner   uuid;
  v_reason         text := nullif(btrim(coalesce(p_reason, '')), '');
  v_note           text := nullif(btrim(coalesce(p_note, '')), '');
  v_old            public.appointment_settlements%rowtype;
  v_appointment_id uuid;
  v_quoted         integer;
  v_id             uuid;
  v_at             timestamptz;
  v_tax            record;
begin
  if p_studio_id is null or p_expected_settlement_id is null then
    return query select 'invalid_input'::text, null::uuid, null::uuid, null::timestamptz; return;
  end if;
  if p_method is null or p_method not in ('paid_cash', 'paid_e_transfer', 'paid_other_external', 'waived', 'still_owes') then
    return query select 'invalid_input'::text, null::uuid, null::uuid, null::timestamptz; return;
  end if;
  if v_reason is null or length(v_reason) > 500 or p_amount_cents is null or p_amount_cents < 0 or p_amount_cents > 200000
     or (v_note is not null and length(v_note) > 500) then
    return query select 'invalid_input'::text, null::uuid, null::uuid, null::timestamptz; return;
  end if;
  v_practitioner := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::uuid, null::uuid, null::timestamptz; return;
  end if;
  select t.appointment_id into v_appointment_id from public.appointment_settlements t
   where t.id = p_expected_settlement_id and t.studio_id = p_studio_id;
  if not found then
    return query select 'not_found'::text, null::uuid, null::uuid, null::timestamptz; return;
  end if;
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(v_appointment_id));
  select * into v_old from public.appointment_settlements t
   where t.id = p_expected_settlement_id and t.studio_id = p_studio_id for update;
  if not found then
    return query select 'not_found'::text, null::uuid, null::uuid, null::timestamptz; return;
  end if;
  if v_old.superseded_at is not null then
    return query select 'stale_target'::text, null::uuid, v_old.id, null::timestamptz; return;
  end if;
  if p_method <> 'still_owes'
     and public.appointment_has_live_card_money(p_studio_id, v_old.appointment_id, coalesce(p_livemode, true)) then
    return query select 'card_payment_exists'::text, null::uuid, v_old.id, null::timestamptz; return;
  end if;
  v_quoted := public.appointment_quoted_amount_cents(p_studio_id, v_old.appointment_id);
  if v_quoted is not null and (v_quoted < 0 or v_quoted > 200000) then
    return query select 'invalid_input'::text, null::uuid, v_old.id, null::timestamptz; return;
  end if;
  -- A correction is a new sale record: it takes its own tax, from the same visit date.
  if p_method <> 'waived' then
    select * into v_tax from public.studio_sale_tax_from_collected(p_studio_id, v_old.appointment_id, p_amount_cents);
    if v_tax.result = 'timezone_missing' then
      return query select 'tax_timezone_missing'::text, null::uuid, v_old.id, null::timestamptz; return;
    end if;
    if v_tax.result not in ('off', 'assessed') then
      return query select 'tax_unavailable'::text, null::uuid, v_old.id, null::timestamptz; return;
    end if;
  else
    select * into v_tax from (values ('off'::text, null::uuid, null::date, null::uuid, null::integer, null::integer, null::uuid, null::text, null::integer, null::text))
      as x (result, tax_settings_id, tax_date, service_id, subtotal_cents, tax_cents, studio_tax_id, label, rate_milli_pct, pricing_mode);
  end if;
  perform public.retire_ready_card_attempts(p_studio_id, v_old.appointment_id, v_practitioner);
  v_id := gen_random_uuid();
  update public.appointment_settlements t set superseded_at = now(), superseded_by_settlement_id = v_id
   where t.id = v_old.id and t.superseded_at is null;
  insert into public.appointment_settlements (
    id, studio_id, appointment_id, method, amount_cents, quoted_amount_cents, recorded_by_practitioner_id, note,
    supersedes_id, supersede_reason, tax_settings_id, tax_date, subtotal_cents, tax_cents
  )
  values (
    v_id, p_studio_id, v_old.appointment_id, p_method, p_amount_cents, v_quoted, v_practitioner, v_note,
    v_old.id, v_reason, v_tax.tax_settings_id, v_tax.tax_date, v_tax.subtotal_cents, v_tax.tax_cents
  )
  returning appointment_settlements.recorded_at into v_at;
  if p_method <> 'waived' and v_tax.studio_tax_id is not null then
    insert into public.sale_tax_lines (studio_id, sale_kind, sale_id, service_id, studio_tax_id, label, rate_milli_pct, pricing_mode, tax_date, taxable_cents, tax_cents)
    values (p_studio_id, 'settlement', v_id, v_tax.service_id, v_tax.studio_tax_id, v_tax.label, v_tax.rate_milli_pct, v_tax.pricing_mode, v_tax.tax_date,
            v_tax.subtotal_cents, v_tax.tax_cents);
  end if;
  return query select 'corrected'::text, v_id, v_old.id, v_at;
end;
$$;

commit;
