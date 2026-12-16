-- ORDER: apply this BEFORE the application change ships
begin;
set local lock_timeout = '5s';
lock table public.studio_tax_settings in share row exclusive mode;
-- The global off/pilot/all constraint and audited platform command remain in place.
-- This migration does not change mode, enroll studios or create any settings.
alter table public.platform_rollouts drop constraint platform_rollouts_studio_taxes_mode_check;
-- HON-137. Forward only. Existing settings versions and financial snapshots stay immutable.
create or replace function public.studio_tax_settings_guard() returns trigger
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $$
declare
  v_latest integer;
  v_prev_reg text;
  v_country text;
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.studios s where s.id = old.studio_id) then
    return old;
  end if;
  if tg_op <> 'INSERT' then
    raise exception 'studio_tax_settings: settings history is append-only; record a new version' using errcode = '23514';
  end if;
  select s.version, s.registration_number into v_latest, v_prev_reg
    from public.studio_tax_settings s where s.studio_id = new.studio_id order by s.version desc limit 1;
  -- A supplied Canadian number must still be valid. Preserve the off switch after a jurisdiction change.
  select j.payment_country into v_country from public.studio_payment_jurisdictions j where j.studio_id = new.studio_id;
  if v_country = 'CA' and new.registration_number is not null and ((new.collection = 'on' and coalesce(new.registration_number !~ '^[0-9]{9}RT[0-9]{4}$', true))
                           or (new.registration_number is distinct from v_prev_reg
                               and coalesce(new.registration_number !~ '^[0-9]{9}RT[0-9]{4}$', false))) then
    raise exception 'studio_tax_settings: a Canadian studio''s registration number is its GST/HST business number' using errcode = '23514';
  end if;
  if new.version is distinct from coalesce(v_latest, 0) + 1 then
    raise exception 'studio_tax_settings: versions are consecutive' using errcode = '23514';
  end if;
  new.created_at := now();
  return new;
end;
$$;
create or replace function public.set_studio_tax_settings(
  p_studio_id uuid, p_expected_version integer, p_registration_number text, p_effective_from date
) returns table (result text, version integer)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
  v_cur public.studio_tax_settings%rowtype;
  v_country text;
  v_reg text;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::integer; return;
  end if;
  select j.payment_country into v_country from public.studio_payment_jurisdictions j where j.studio_id = p_studio_id;
  if v_country is null then
    return query select 'jurisdiction_missing'::text, null::integer; return;
  end if;
  if v_country = 'CA' then
    v_reg := nullif(upper(regexp_replace(coalesce(p_registration_number, ''), '\s', '', 'g')), '');
    if v_reg !~ '^[0-9]{9}RT[0-9]{4}$' then
      return query select 'invalid_input'::text, null::integer; return;
    end if;
  else
    v_reg := nullif(regexp_replace(coalesce(p_registration_number, ''), '^\s+|\s+$', '', 'g'), '');
    if char_length(v_reg) > 50 or v_reg ~ '[[:cntrl:]]' then
      return query select 'invalid_input'::text, null::integer; return;
    end if;
  end if;
  if p_effective_from is null then
    return query select 'invalid_input'::text, null::integer; return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('studio_tax_settings:' || p_studio_id::text, 0));
  select * into v_cur from public.studio_tax_current(p_studio_id);
  if coalesce(v_cur.version, 0) is distinct from coalesce(p_expected_version, 0) then
    return query select 'stale'::text, v_cur.version; return;
  end if;
  insert into public.studio_tax_settings (studio_id, version, created_by_kind, created_by_practitioner_id,
      registration_number, effective_from, tax_point, late_cancellation_fee_taxed, no_show_fee_taxed, rules_confirmed_by,
      rules_confirmed_on, rules_reference, rules_recorded_by_user_id, collection)
  values (p_studio_id, coalesce(v_cur.version, 0) + 1, 'owner', actor, v_reg, p_effective_from,
      v_cur.tax_point, v_cur.late_cancellation_fee_taxed, v_cur.no_show_fee_taxed, v_cur.rules_confirmed_by, v_cur.rules_confirmed_on,
      v_cur.rules_reference, v_cur.rules_recorded_by_user_id, 'off');
  return query select 'saved'::text, coalesce(v_cur.version, 0) + 1;
end;
$$;
create function public.write_owner_tax_collection(p_studio_id uuid, p_expected_version integer, p_on boolean, p_acknowledged boolean)
returns table (result text, version integer)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
  v_cur public.studio_tax_settings%rowtype;
  v_next integer;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::integer; return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('studio_tax_settings:' || p_studio_id::text, 0));
  select * into v_cur from public.studio_tax_current(p_studio_id);
  if v_cur.id is null then
    return query select 'settings_missing'::text, null::integer; return;
  end if;
  if v_cur.version is distinct from p_expected_version then
    return query select 'stale'::text, v_cur.version; return;
  end if;
  if p_on is distinct from true and v_cur.collection = 'off' then
    return query select 'unchanged'::text, v_cur.version; return;
  end if;
  if p_on then
    if not public.platform_rollout_enabled_for('studio_taxes', p_studio_id) then
      return query select 'not_available'::text, v_cur.version; return;
    end if;
    if p_acknowledged is not true and exists (
      select 1 from public.platform_rollouts where key='studio_taxes' and mode='all'
    ) then
      return query select 'not_confirmed'::text, v_cur.version; return;
    end if;
    if v_cur.tax_point is null then
      return query select 'rules_missing'::text, v_cur.version; return;
    end if;
    if not exists (select 1 from public.studio_payment_jurisdictions j where j.studio_id=p_studio_id and j.payment_country in ('CA','US')) then
      return query select 'jurisdiction_missing'::text, v_cur.version; return;
    end if;
    if v_cur.effective_from is null
       or (coalesce(v_cur.registration_number !~ '^[0-9]{9}RT[0-9]{4}$', false)
           and coalesce((select j.payment_country from public.studio_payment_jurisdictions j where j.studio_id = p_studio_id), 'CA') = 'CA') then
      return query select 'settings_missing'::text, v_cur.version; return;
    end if;
    if exists (select 1 from public.services s where s.studio_id = p_studio_id and s.active
                and not exists (select 1 from public.studio_tax_services t where t.studio_id = p_studio_id and t.service_id = s.id)) then
      return query select 'services_undecided'::text, v_cur.version; return;
    end if;
    if not exists (select 1 from public.studio_tax_services t join public.studio_taxes x on x.id = t.studio_tax_id and x.studio_id = t.studio_id
                    where t.studio_id = p_studio_id and t.choice = 'named_tax'
                      and (x.effective_to is null
                           or coalesce(x.effective_to >= (select (now() at time zone st.timezone)::date from public.studios st where st.id = p_studio_id), false))) then
      return query select 'no_taxed_service'::text, v_cur.version; return;
    end if;
  end if;
  v_next := v_cur.version + 1;
  insert into public.studio_tax_settings (studio_id, version, created_by_kind, created_by_practitioner_id,
      registration_number, effective_from, tax_point, late_cancellation_fee_taxed, no_show_fee_taxed, rules_confirmed_by,
      rules_confirmed_on, rules_reference, rules_recorded_by_user_id, collection, collection_confirmed_by_practitioner_id, collection_confirmed_at)
  values (p_studio_id, v_next, 'owner', actor, v_cur.registration_number, v_cur.effective_from,
      v_cur.tax_point, v_cur.late_cancellation_fee_taxed, v_cur.no_show_fee_taxed, v_cur.rules_confirmed_by,
      v_cur.rules_confirmed_on, v_cur.rules_reference, v_cur.rules_recorded_by_user_id,
      case when p_on then 'on' else 'off' end, case when p_on then actor end, case when p_on then now() end);
  return query select case when p_on then 'on' else 'off' end, v_next;
end;
$$;

revoke all on function public.write_owner_tax_collection(uuid,integer,boolean,boolean) from public, anon, authenticated, service_role;
create or replace function public.set_studio_tax_collection(p_studio_id uuid, p_expected_version integer, p_on boolean)
returns table(result text, version integer)
language sql volatile security definer set search_path = pg_catalog, pg_temp
as $$
  select * from public.write_owner_tax_collection(p_studio_id,p_expected_version,p_on,false);
$$;

-- Explicit owner attestation for the existing visit-date, exclusive, service-only pilot.
-- No free-text identity or evidence. The authenticated actor and versioned declaration are the audit record.
create function public.confirm_studio_tax_collection(
  p_studio_id uuid, p_expected_version integer, p_registration_number text, p_accept_responsibility boolean
) returns table(result text, version integer)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
  current_settings public.studio_tax_settings%rowtype;
  start_date date;
  saved record;
  enabled record;
  reason text;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if actor is null or auth.uid() is null or public.is_studio_owner(p_studio_id) is not true then
    return query select 'not_owner'::text, null::integer; return;
  end if;
  if p_accept_responsibility is not true then
    return query select 'not_confirmed'::text, null::integer; return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('studio_tax_settings:' || p_studio_id::text, 0));
  select * into current_settings from public.studio_tax_current(p_studio_id);
  if coalesce(current_settings.version,0) is distinct from p_expected_version or current_settings.collection = 'on' then
    return query select 'stale'::text, current_settings.version; return;
  end if;
  if not public.platform_rollout_enabled_for('studio_taxes', p_studio_id) then
    return query select 'not_available'::text, null::integer; return;
  end if;
  if current_settings.tax_point <> 'visit_date' or current_settings.late_cancellation_fee_taxed or current_settings.no_show_fee_taxed then
    return query select 'rules_conflict'::text, current_settings.version; return;
  end if;
  select min(t.effective_from) into start_date
    from public.studio_tax_services c
    join public.studio_taxes t on t.id=c.studio_tax_id and t.studio_id=c.studio_id
    join public.services s on s.id=c.service_id and s.studio_id=c.studio_id
    join public.studios st on st.id=s.studio_id
    where c.studio_id=p_studio_id and s.active and c.choice='named_tax' and c.pricing_mode='exclusive'
      and (t.effective_to is null or t.effective_to >= (now() at time zone st.timezone)::date);
  if start_date is null then
    return query select 'no_taxed_service'::text, current_settings.version; return;
  end if;
  -- Roll back intermediate versions on a refusal as well as on unexpected errors.
  begin
    select * into strict saved from public.set_studio_tax_settings(p_studio_id,p_expected_version,p_registration_number,start_date);
    if saved.result is distinct from 'saved' then
      return query select saved.result, saved.version; return;
    end if;
    insert into public.studio_tax_settings(studio_id,version,created_by_kind,created_by_practitioner_id,
      registration_number,effective_from,tax_point,late_cancellation_fee_taxed,no_show_fee_taxed,
      rules_confirmed_by,rules_confirmed_on,rules_reference,rules_recorded_by_user_id,collection)
    select p_studio_id,saved.version+1,'owner',actor,s.registration_number,start_date,'visit_date',false,false,
      'Studio owner',current_date,'owner-responsibility-v1',auth.uid(),'off'
      from public.studio_tax_settings s where s.studio_id=p_studio_id and s.version=saved.version;
    select * into strict enabled from public.write_owner_tax_collection(p_studio_id,saved.version+1,true,true);
    if enabled.result is distinct from 'on' then
      reason := enabled.result;
      raise exception 'Activation refused' using errcode='PTAX1';
    end if;
    return query select enabled.result, enabled.version;
  exception when sqlstate 'PTAX1' then
    return query select reason, current_settings.version;
  end;
end;
$$;
revoke all on function public.confirm_studio_tax_collection(uuid,integer,text,boolean) from public, anon, authenticated, service_role;
grant execute on function public.confirm_studio_tax_collection(uuid,integer,text,boolean) to authenticated;

commit;
