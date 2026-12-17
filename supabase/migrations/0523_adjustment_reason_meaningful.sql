-- 0523. A changed price needs a reason in words at the database boundary too (QA-P23-01, product decision PD-P23-01).
--
-- THE GAP. A changed total must carry a reason. The application refuses a reason without a letter or number on every
-- checkout path (lib/billing/checkout-final-amount.ts, readAdjustmentReason). The two commands that write a new reason
-- only test nullif(btrim(reason), ''), so a caller that skips the application can still store ".", "-", a zero-width
-- space, a braille blank or a Hangul filler as the audit reason for a discount or a waiver.
--
-- THE FIX. One helper, adjustment_reason_is_meaningful(text), and one extra condition in each command where a new
-- reason is authored:
--   * ensure_visit_bill: a total that differs from the booked fee;
--   * record_adjusted_appointment_settlement: every call (it is only for a changed fee).
-- Both refuse with the EXISTING 'invalid_input' result, which every deployed application already handles. The bodies
-- are 0446's otherwise, guarded by md5 before and after the replace.
--
-- THE RULE. The helper removes the blank fillers U+2800, U+115F, U+1160, U+3164 and U+FFA0, then requires one character
-- that is Alphabetic, an ASCII digit, or one of the listed number characters, classified under the builtin pg_c_utf8
-- collation so the answer is Unicode-aware and does not depend on the database's ctype. pg_c_utf8 treats [[:digit:]]
-- as ASCII only, so the number characters the application accepts (Unicode General_Category N that are not Alphabetic:
-- Arabic-Indic digits, "½", "①" and the rest) are listed as explicit ranges, generated from the same Unicode data
-- the application uses; the database is never stricter than the application. pg_c_utf8 is PostgreSQL 17's builtin
-- C.UTF-8 collation; production runs PostgreSQL 17.6.1.121 (docs/production/migration-ledger.md, the apply record
-- that names the production project), and the local image is 17.6.1.131.
-- The one known difference from the application rule, pinned by tests/db/adjustment-reason-meaningful-0523.db.test.ts,
-- is LOOSER: a reason made only of Alphabetic combining marks or Alphabetic symbols (e.g. a bare U+093E, a circled
-- letter) passes here and is refused by the application.
--
-- NO TABLE CONSTRAINT, NO BACKFILL. visit_bill_supersede (price reduction, refund restore) and the
-- preserve_settlement_fee_adjustment trigger (settlement correction) copy an existing row's reason into a new row. A
-- CHECK, even NOT VALID, checks every new row and would block a refund or a correction on a historical bill or
-- settlement that carries a weak reason. Existing rows are never rewritten.
--
-- SESSION CHECKOUT (Sam, 17 Dec 2026). The charge attempt gains two nullable columns, reference_amount_cents (the
-- booked pre-tax price the server resolved at prepare; the database cannot resolve it itself) and adjustment_reason.
-- A BEFORE INSERT trigger enforces, for a session payment: a price that differs from the booked price needs a reason
-- in words (23514 otherwise); an unchanged price keeps no reason; no reason without a booked price. Any other charge
-- carries neither. A BEFORE UPDATE trigger keeps both columns unchanged after insert. create_taxed_session_charge_
-- attempt gains a 16-argument form that writes them and returns 'adjustment_reason_required' before writing anything.
-- The internal_note audit line is unchanged. Existing rows stay NULL; nothing is backfilled.
--
-- DEPLOY-SKEW WINDOW. Until the application that passes the booked price is deployed, a session payment written
-- without one (the 14-argument command, kept unchanged here, or the older direct insert) is not checked: the database
-- cannot tell that its price changed. 0543 (held, separate approval) closes the window after that deploy: it requires
-- the booked price on new session payments and retires the 14-argument command.
--
-- ORDER: apply this BEFORE the application change ships
-- Nothing in the application depends on it: applied before or after, an application that sends a weak reason gets
-- the existing 'invalid_input' result, and the current application no longer sends one.
begin;
set local lock_timeout = '5s';

do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.ensure_visit_bill(uuid,uuid,integer,text,boolean)'::regprocedure) <> 'db1a3bcd341dc3dcca4daa47f414d297' then
    raise exception '0523: ensure_visit_bill is not the 0446 body; refusing' using errcode = 'check_violation';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.record_adjusted_appointment_settlement(uuid,uuid,text,integer,text,boolean,integer,integer,text)'::regprocedure) <> '4d6fc4d765982e0760e07c82db89171b' then
    raise exception '0523: record_adjusted_appointment_settlement is not the 0446 body; refusing' using errcode = 'check_violation';
  end if;
end;
$$;

create function public.adjustment_reason_is_meaningful(p_reason text) returns boolean
language sql immutable parallel safe set search_path = pg_catalog, pg_temp
as $$
  select translate(p_reason, U&'\2800\115F\1160\3164\FFA0', '') collate pg_catalog.pg_c_utf8 ~ (
    '[[:alpha:]0-9' ||
    U&'\00B2-\00B3\00B9\00BC-\00BE\0660-\0669\06F0-\06F9\07C0-\07C9\0966-\096F\09E6-\09EF\09F4-\09F9\0A66-\0A6F\0AE6-\0AEF\0B66-\0B6F' ||
    U&'\0B72-\0B77\0BE6-\0BF2\0C66-\0C6F\0C78-\0C7E\0CE6-\0CEF\0D58-\0D5E\0D66-\0D78\0DE6-\0DEF\0E50-\0E59\0ED0-\0ED9\0F20-\0F33\1040-\1049' ||
    U&'\1090-\1099\1369-\137C\17E0-\17E9\17F0-\17F9\1810-\1819\1946-\194F\19D0-\19DA\1A80-\1A89\1A90-\1A99\1B50-\1B59\1BB0-\1BB9\1C40-\1C49' ||
    U&'\1C50-\1C59\2070\2074-\2079\2080-\2089\2150-\215F\2189\2460-\249B\24EA-\24FF\2776-\2793\2CFD\3192-\3195\3220-\3229' ||
    U&'\3248-\324F\3251-\325F\3280-\3289\32B1-\32BF\A620-\A629\A830-\A835\A8D0-\A8D9\A900-\A909\A9D0-\A9D9\A9F0-\A9F9\AA50-\AA59\ABF0-\ABF9' ||
    U&'\FF10-\FF19\+010107-\+010133\+010175-\+010178\+01018A-\+01018B\+0102E1-\+0102FB\+010320-\+010323\+0104A0-\+0104A9\+010858-\+01085F\+010879-\+01087F\+0108A7-\+0108AF\+0108FB-\+0108FF\+010916-\+01091B' ||
    U&'\+0109BC-\+0109BD\+0109C0-\+0109CF\+0109D2-\+0109FF\+010A40-\+010A48\+010A7D-\+010A7E\+010A9D-\+010A9F\+010AEB-\+010AEF\+010B58-\+010B5F\+010B78-\+010B7F\+010BA9-\+010BAF\+010CFA-\+010CFF\+010D30-\+010D39' ||
    U&'\+010D40-\+010D49\+010E60-\+010E7E\+010F1D-\+010F26\+010F51-\+010F54\+010FC5-\+010FCB\+011052-\+01106F\+0110F0-\+0110F9\+011136-\+01113F\+0111D0-\+0111D9\+0111E1-\+0111F4\+0112F0-\+0112F9\+011450-\+011459' ||
    U&'\+0114D0-\+0114D9\+011650-\+011659\+0116C0-\+0116C9\+0116D0-\+0116E3\+011730-\+01173B\+0118E0-\+0118F2\+011950-\+011959\+011BF0-\+011BF9\+011C50-\+011C6C\+011D50-\+011D59\+011DA0-\+011DA9\+011DE0-\+011DE9' ||
    U&'\+011F50-\+011F59\+011FC0-\+011FD4\+016130-\+016139\+016A60-\+016A69\+016AC0-\+016AC9\+016B50-\+016B59\+016B5B-\+016B61\+016D70-\+016D79\+016E80-\+016E96\+01CCF0-\+01CCF9\+01D2C0-\+01D2D3\+01D2E0-\+01D2F3' ||
    U&'\+01D360-\+01D378\+01D7CE-\+01D7FF\+01E140-\+01E149\+01E2F0-\+01E2F9\+01E4F0-\+01E4F9\+01E5F1-\+01E5FA\+01E8C7-\+01E8CF\+01E950-\+01E959\+01EC71-\+01ECAB\+01ECAD-\+01ECAF\+01ECB1-\+01ECB4\+01ED01-\+01ED2D' ||
    U&'\+01ED2F-\+01ED3D\+01F100-\+01F10C\+01FBF0-\+01FBF9' ||
    ']')
$$;

revoke all privileges on function public.adjustment_reason_is_meaningful(text) from public;
revoke all privileges on function public.adjustment_reason_is_meaningful(text) from anon;
revoke all privileges on function public.adjustment_reason_is_meaningful(text) from authenticated;
revoke all privileges on function public.adjustment_reason_is_meaningful(text) from service_role;

create or replace function public.ensure_visit_bill(
  p_studio_id uuid, p_appointment_id uuid, p_final_cents integer, p_fee_adjustment_reason text, p_livemode boolean
) returns table (result text, bill_id uuid, total_cents integer, currency text)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
  v_status text;
  v_quote integer;
  v_total integer;
  v_ccy text;
  v_reason text := nullif(btrim(p_fee_adjustment_reason), '');
  v_new uuid;
  v_live public.visit_bills%rowtype;
  v_tax record;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::uuid, null::integer, null::text; return;
  end if;
  if p_appointment_id is null or (p_final_cents is not null and p_final_cents not between 0 and 200000)
     or (v_reason is not null and length(v_reason) > 200) then
    return query select 'invalid_input'::text, null::uuid, null::integer, null::text; return;
  end if;
  if not public.platform_rollout_enabled_for('split_payments', p_studio_id) then
    return query select 'split_payments_off'::text, null::uuid, null::integer, null::text; return;
  end if;
  select a.status into v_status from public.appointments a where a.id = p_appointment_id and a.studio_id = p_studio_id;
  if not found then
    return query select 'not_found'::text, null::uuid, null::integer, null::text; return;
  end if;
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(p_appointment_id));
  select * into v_live from public.visit_bills b where b.studio_id = p_studio_id and b.appointment_id = p_appointment_id and b.superseded_at is null;
  if found then
    return query select 'exists'::text, v_live.id, v_live.total_cents, v_live.currency; return;
  end if;
  select a.status into v_status from public.appointments a where a.id = p_appointment_id and a.studio_id = p_studio_id for share;
  if v_status is distinct from 'completed' then
    return query select 'not_completed'::text, null::uuid, null::integer, null::text; return;
  end if;
  if exists (select 1 from public.appointment_settlements s where s.studio_id = p_studio_id and s.appointment_id = p_appointment_id and s.superseded_at is null) then
    return query select 'already_settled'::text, null::uuid, null::integer, null::text; return;
  end if;
  if public.appointment_has_live_card_money(p_studio_id, p_appointment_id, coalesce(p_livemode, true)) then
    return query select 'card_payment_exists'::text, null::uuid, null::integer, null::text; return;
  end if;
  if exists (
    select 1 from public.payment_charge_attempts a
      left join public.sessions s on s.id = a.session_id and s.studio_id = a.studio_id
     where a.studio_id = p_studio_id and a.charge_reason = 'session_payment' and a.status = 'ready' and a.visit_bill_id is null
       and coalesce(a.appointment_id, s.appointment_id) = p_appointment_id
  ) then
    return query select 'card_attempt_prepared'::text, null::uuid, null::integer, null::text; return;
  end if;
  v_quote := public.appointment_quoted_amount_cents(p_studio_id, p_appointment_id);
  if v_quote is null then
    return query select 'price_missing'::text, null::uuid, null::integer, null::text; return;
  end if;
  v_total := coalesce(p_final_cents, v_quote);
  if v_total is distinct from v_quote then
    if v_reason is null or not public.adjustment_reason_is_meaningful(v_reason) or v_quote not between 1 and 200000 then
      return query select 'invalid_input'::text, null::uuid, null::integer, null::text; return;
    end if;
  elsif v_reason is not null then
    v_reason := null;
  end if;
  select j.payment_currency into v_ccy from public.studio_payment_jurisdictions j where j.studio_id = p_studio_id for share;
  if not found then
    return query select 'payment_jurisdiction_missing'::text, null::uuid, null::integer, null::text; return;
  end if;
  -- v_total is the pre-tax subtotal: the quote, or the owner's adjusted price. Split card and cash portions pay the
  -- bill's taxed total, so they carry no tax of their own.
  select * into v_tax from public.studio_sale_tax(p_studio_id, p_appointment_id, v_total);
  if v_tax.result = 'timezone_missing' then
    return query select 'tax_timezone_missing'::text, null::uuid, null::integer, null::text; return;
  end if;
  if v_tax.result not in ('off', 'assessed') then
    return query select 'tax_unavailable'::text, null::uuid, null::integer, null::text; return;
  end if;
  if v_total + coalesce(v_tax.tax_cents, 0) > 200000 then
    return query select 'invalid_input'::text, null::uuid, null::integer, null::text; return;
  end if;
  insert into public.visit_bills as b (studio_id, appointment_id, currency, total_cents, reference_fee_cents, fee_adjustment_reason, created_by_practitioner_id,
                                       tax_settings_id, tax_date, subtotal_cents, tax_cents)
  values (p_studio_id, p_appointment_id, v_ccy, v_total + coalesce(v_tax.tax_cents, 0), case when v_total is distinct from v_quote then v_quote end, v_reason, actor,
          v_tax.tax_settings_id, v_tax.tax_date, v_tax.subtotal_cents, v_tax.tax_cents)
  returning b.id into v_new;
  if v_tax.studio_tax_id is not null then
    insert into public.sale_tax_lines (studio_id, sale_kind, sale_id, service_id, studio_tax_id, label, rate_milli_pct, pricing_mode, tax_date, taxable_cents, tax_cents)
    values (p_studio_id, 'visit_bill', v_new, v_tax.service_id, v_tax.studio_tax_id, v_tax.label, v_tax.rate_milli_pct, v_tax.pricing_mode, v_tax.tax_date,
            v_total, v_tax.tax_cents);
  end if;
  return query select 'created'::text, v_new, v_total + coalesce(v_tax.tax_cents, 0), v_ccy;
end;
$$;

create or replace function public.record_adjusted_appointment_settlement(
  p_studio_id uuid, p_appointment_id uuid, p_method text, p_amount_cents integer,
  p_note text, p_livemode boolean, p_reference_fee_cents integer,
  p_final_fee_cents integer, p_fee_adjustment_reason text
) returns table (result text, settlement_id uuid, recorded_at timestamptz)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  actor uuid;
  visit_status text;
  baseline integer;
  reason text := nullif(btrim(p_fee_adjustment_reason), '');
  internal_note text := nullif(btrim(p_note), '');
  existing public.appointment_settlements%rowtype;
  v_tax record;
  v_id uuid;
  v_at timestamptz;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::uuid, null::timestamptz;
    return;
  end if;
  if p_appointment_id is null or p_method is null
     or p_method not in ('paid_cash','paid_e_transfer','paid_other_external','still_owes','waived')
     or p_reference_fee_cents is null or p_reference_fee_cents not between 1 and 200000
     or p_final_fee_cents is null or p_final_fee_cents not between 0 and 200000
     or p_reference_fee_cents = p_final_fee_cents
     or reason is null or not public.adjustment_reason_is_meaningful(reason) or length(reason) > 200 or length(internal_note) > 500
     or p_amount_cents is null or p_amount_cents not between 1 and 200000
     or (p_method = 'waived' and p_amount_cents <> coalesce(nullif(p_final_fee_cents, 0), p_reference_fee_cents)) then
    return query select 'invalid_input'::text, null::uuid, null::timestamptz;
    return;
  end if;
  select a.status into visit_status from public.appointments a
   where a.id = p_appointment_id and a.studio_id = p_studio_id;
  if not found then
    return query select 'not_found'::text, null::uuid, null::timestamptz;
    return;
  end if;
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(p_appointment_id));
  select a.status into visit_status from public.appointments a
   where a.id = p_appointment_id and a.studio_id = p_studio_id for share;
  if visit_status is distinct from 'completed' then
    return query select 'not_completed'::text, null::uuid, null::timestamptz;
    return;
  end if;
  select * into existing from public.appointment_settlements s
   where s.studio_id = p_studio_id and s.appointment_id = p_appointment_id and s.superseded_at is null;
  if found then
    return query select 'already_settled'::text, existing.id, existing.recorded_at;
    return;
  end if;
  if public.appointment_has_live_card_money(p_studio_id, p_appointment_id, coalesce(p_livemode, true)) then
    return query select 'card_payment_exists'::text, null::uuid, null::timestamptz;
    return;
  end if;
  baseline := public.appointment_quoted_amount_cents(p_studio_id, p_appointment_id);
  if baseline is distinct from p_reference_fee_cents then
    return query select 'fee_changed'::text, null::uuid, null::timestamptz;
    return;
  end if;
  if p_method <> 'waived' then
    select * into v_tax from public.studio_sale_tax_from_collected(p_studio_id, p_appointment_id, p_amount_cents);
    if v_tax.result = 'timezone_missing' then
      return query select 'tax_timezone_missing'::text, null::uuid, null::timestamptz;
      return;
    end if;
    if v_tax.result not in ('off', 'assessed') then
      return query select 'tax_unavailable'::text, null::uuid, null::timestamptz;
      return;
    end if;
    -- 0381's checks against the agreed fee, on the pre-tax part of the amount: it is the agreed fee that is taxed.
    if coalesce(v_tax.subtotal_cents, p_amount_cents) > p_final_fee_cents
       or (p_method = 'still_owes' and coalesce(v_tax.subtotal_cents, p_amount_cents) <> p_final_fee_cents) then
      return query select 'invalid_input'::text, null::uuid, null::timestamptz;
      return;
    end if;
  else
    select * into v_tax from (values ('off'::text, null::uuid, null::date, null::uuid, null::integer, null::integer, null::uuid, null::text, null::integer, null::text))
      as x (result, tax_settings_id, tax_date, service_id, subtotal_cents, tax_cents, studio_tax_id, label, rate_milli_pct, pricing_mode);
  end if;
  perform public.retire_ready_card_attempts(p_studio_id, p_appointment_id, actor);
  insert into public.appointment_settlements as s (
    studio_id, appointment_id, method, amount_cents, quoted_amount_cents,
    recorded_by_practitioner_id, note, reference_fee_cents, fee_adjustment_reason,
    tax_settings_id, tax_date, subtotal_cents, tax_cents
  ) values (
    p_studio_id, p_appointment_id, p_method, p_amount_cents, p_final_fee_cents,
    actor, internal_note, baseline, reason,
    v_tax.tax_settings_id, v_tax.tax_date, v_tax.subtotal_cents, v_tax.tax_cents
  ) returning s.id, s.recorded_at into v_id, v_at;
  if p_method <> 'waived' and v_tax.studio_tax_id is not null then
    insert into public.sale_tax_lines (studio_id, sale_kind, sale_id, service_id, studio_tax_id, label, rate_milli_pct, pricing_mode, tax_date, taxable_cents, tax_cents)
    values (p_studio_id, 'settlement', v_id, v_tax.service_id, v_tax.studio_tax_id, v_tax.label, v_tax.rate_milli_pct, v_tax.pricing_mode, v_tax.tax_date,
            v_tax.subtotal_cents, v_tax.tax_cents);
  end if;
  return query select 'recorded'::text, v_id, v_at;
end;
$$;

-- Both signatures are unchanged, so `create or replace` keeps their ACLs; restated so this file states the final posture.
revoke all privileges on function public.ensure_visit_bill(uuid, uuid, integer, text, boolean) from public, anon, authenticated, service_role;
revoke all privileges on function public.record_adjusted_appointment_settlement(uuid, uuid, text, integer, text, boolean, integer, integer, text)
  from public, anon, authenticated, service_role;
grant execute on function public.ensure_visit_bill(uuid, uuid, integer, text, boolean) to authenticated;
grant execute on function public.record_adjusted_appointment_settlement(uuid, uuid, text, integer, text, boolean, integer, integer, text) to authenticated;

-- Session checkout (Sam, 17 Dec 2026): a dedicated adjustment reason, with the booked price the server resolved, on the
-- charge attempt. The internal_note audit line is unchanged.
alter table public.payment_charge_attempts
  add column reference_amount_cents integer,
  add column adjustment_reason text;

create function public.payment_charge_attempts_adjustment_reason_guard() returns trigger
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
begin
  if new.charge_reason is distinct from 'session_payment' then
    if new.reference_amount_cents is not null or new.adjustment_reason is not null then
      raise exception 'Only a session payment carries a booked price and an adjustment reason' using errcode = '23514';
    end if;
    return new;
  end if;
  new.adjustment_reason := nullif(btrim(new.adjustment_reason), '');
  if new.reference_amount_cents is null then
    if new.adjustment_reason is not null then
      raise exception 'An adjustment reason needs the booked price it adjusts' using errcode = '23514';
    end if;
    return new;
  end if;
  if new.reference_amount_cents not between 1 and 200000 then
    raise exception 'The booked price is out of range' using errcode = '23514';
  end if;
  if coalesce(new.subtotal_cents, new.amount_cents) = new.reference_amount_cents then
    new.adjustment_reason := null;
  elsif new.adjustment_reason is null or length(new.adjustment_reason) > 200
        or not public.adjustment_reason_is_meaningful(new.adjustment_reason) then
    raise exception 'A changed price needs a reason in words' using errcode = '23514';
  end if;
  return new;
end;
$$;

create function public.payment_charge_attempts_adjustment_reason_immutable() returns trigger
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
begin
  if new.reference_amount_cents is distinct from old.reference_amount_cents
     or new.adjustment_reason is distinct from old.adjustment_reason then
    raise exception 'The booked price and adjustment reason of a charge attempt never change' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all privileges on function public.payment_charge_attempts_adjustment_reason_guard() from public, anon, authenticated, service_role;
revoke all privileges on function public.payment_charge_attempts_adjustment_reason_immutable() from public, anon, authenticated, service_role;

create trigger payment_charge_attempts_adjustment_reason_guard_trg before insert on public.payment_charge_attempts
  for each row execute function public.payment_charge_attempts_adjustment_reason_guard();
create trigger payment_charge_attempts_adjustment_reason_immutable_trg
  before update of reference_amount_cents, adjustment_reason on public.payment_charge_attempts
  for each row execute function public.payment_charge_attempts_adjustment_reason_immutable();

-- The 0460 command with two more arguments. A changed price with a weak or missing reason returns
-- 'adjustment_reason_required' before anything is written; an unchanged price keeps no reason. The 14-argument 0460
-- command is kept unchanged for an application that predates this one; 0543 retires it.
create function public.create_taxed_session_charge_attempt(
  p_studio_id uuid, p_client_id uuid, p_appointment_id uuid, p_session_id uuid, p_practitioner_id uuid,
  p_subtotal_cents integer, p_currency text, p_client_payment_method_id uuid, p_card_authorization_signature_id uuid,
  p_stripe_account_id text, p_stripe_customer_id text, p_stripe_payment_method_id text, p_stripe_livemode boolean,
  p_internal_note text, p_reference_amount_cents integer, p_adjustment_reason text
) returns table (result text, attempt_id uuid, subtotal_cents integer, tax_cents integer, amount_cents integer)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_tax record;
  v_total integer;
  v_id uuid;
  v_bill uuid;
  v_owed integer;
  v_reason text := nullif(btrim(p_adjustment_reason), '');
begin
  if p_studio_id is null or p_appointment_id is null or p_subtotal_cents is null or p_subtotal_cents < 1 or p_subtotal_cents > 200000 then
    return query select 'tax_unavailable'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  if p_reference_amount_cents is not null and p_reference_amount_cents not between 1 and 200000 then
    return query select 'tax_unavailable'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  if p_reference_amount_cents is distinct from p_subtotal_cents then
    if p_reference_amount_cents is not null and (v_reason is null or length(v_reason) > 200 or not public.adjustment_reason_is_meaningful(v_reason))
       or p_reference_amount_cents is null and v_reason is not null then
      return query select 'adjustment_reason_required'::text, null::uuid, null::integer, null::integer, null::integer; return;
    end if;
  else
    v_reason := null;
  end if;
  if not exists (select 1 from public.appointments a where a.id = p_appointment_id and a.studio_id = p_studio_id) then
    return query select 'tax_unavailable'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(p_appointment_id));
  if exists (select 1 from public.visit_bills b
              where b.studio_id = p_studio_id and b.appointment_id = p_appointment_id and b.superseded_at is null) then
    return query select 'visit_billed'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  select coalesce(t.subtotal_cents, t.amount_cents) into v_owed from public.appointment_settlements t
   where t.studio_id = p_studio_id and t.appointment_id = p_appointment_id and t.superseded_at is null and t.method = 'still_owes';
  if v_owed is not null and p_subtotal_cents > v_owed then
    return query select 'exceeds_owed_balance'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  select * into v_tax from public.studio_sale_tax(p_studio_id, p_appointment_id, p_subtotal_cents);
  if v_tax.result = 'timezone_missing' then
    return query select 'tax_timezone_missing'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  if v_tax.result not in ('off', 'assessed') then
    return query select 'tax_unavailable'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  v_total := p_subtotal_cents + coalesce(v_tax.tax_cents, 0);
  if v_total > 200000 then
    return query select 'amount_too_large'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  insert into public.payment_charge_attempts as a (
    studio_id, charge_reason, client_id, appointment_id, session_id, created_by_practitioner_id, amount_cents, currency, status,
    client_payment_method_id, card_authorization_signature_id, stripe_account_id, stripe_customer_id, stripe_payment_method_id,
    stripe_livemode, internal_note, tax_settings_id, tax_date, subtotal_cents, tax_cents, reference_amount_cents, adjustment_reason
  ) values (
    p_studio_id, 'session_payment', p_client_id, p_appointment_id, p_session_id, p_practitioner_id, v_total, p_currency, 'ready',
    p_client_payment_method_id, p_card_authorization_signature_id, p_stripe_account_id, p_stripe_customer_id, p_stripe_payment_method_id,
    p_stripe_livemode, p_internal_note, v_tax.tax_settings_id, v_tax.tax_date, v_tax.subtotal_cents, v_tax.tax_cents, p_reference_amount_cents, v_reason
  ) returning a.id, a.visit_bill_id into v_id, v_bill;
  if v_bill is not null then
    raise exception 'create_taxed_session_charge_attempt: a billed visit takes its card payment against the bill' using errcode = '23514';
  end if;
  if v_tax.studio_tax_id is not null then
    insert into public.sale_tax_lines (studio_id, sale_kind, sale_id, service_id, studio_tax_id, label, rate_milli_pct, pricing_mode, tax_date, taxable_cents, tax_cents)
    values (p_studio_id, 'charge_attempt', v_id, v_tax.service_id, v_tax.studio_tax_id, v_tax.label, v_tax.rate_milli_pct, v_tax.pricing_mode, v_tax.tax_date,
            p_subtotal_cents, v_tax.tax_cents);
  end if;
  return query select 'created'::text, v_id, v_tax.subtotal_cents, v_tax.tax_cents, v_total;
end;
$$;

revoke all privileges on function public.create_taxed_session_charge_attempt(uuid, uuid, uuid, uuid, uuid, integer, text, uuid, uuid, text, text, text, boolean, text, integer, text)
  from public, anon, authenticated, service_role;
grant execute on function public.create_taxed_session_charge_attempt(uuid, uuid, uuid, uuid, uuid, integer, text, uuid, uuid, text, text, text, boolean, text, integer, text)
  to service_role;

comment on function public.adjustment_reason_is_meaningful(text) is
  '0523 (QA-P23-01). True when the reason, without the blank fillers U+2800, U+115F, U+1160, U+3164 and U+FFA0, has an Alphabetic character, an ASCII digit or a Unicode number character under pg_c_utf8. Called only by ensure_visit_bill and record_adjusted_appointment_settlement. Granted to nobody.';

do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.ensure_visit_bill(uuid,uuid,integer,text,boolean)'::regprocedure) <> 'fe9d4dafa818ac5fc44ebca89f2092aa'
     or (select md5(p.prosrc) from pg_proc p where p.oid = 'public.record_adjusted_appointment_settlement(uuid,uuid,text,integer,text,boolean,integer,integer,text)'::regprocedure) <> 'e722fa760f0f051b77192e961bad41bf' then
    raise exception '0523: a command body after replace is not the 0523 body' using errcode = 'check_violation';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.create_taxed_session_charge_attempt(uuid,uuid,uuid,uuid,uuid,integer,text,uuid,uuid,text,text,text,boolean,text)'::regprocedure) <> '9ff9450dcf6baf572e80027845a022d8' then
    raise exception '0523: the 14-argument create_taxed_session_charge_attempt is not the 0460 body' using errcode = 'check_violation';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.create_taxed_session_charge_attempt(uuid,uuid,uuid,uuid,uuid,integer,text,uuid,uuid,text,text,text,boolean,text,integer,text)'::regprocedure) <> '7670c6b31fa2e8081a5b8e6fcb0c43be' then
    raise exception '0523: the 16-argument create_taxed_session_charge_attempt is not the 0523 body' using errcode = 'check_violation';
  end if;
end;
$$;

commit;
