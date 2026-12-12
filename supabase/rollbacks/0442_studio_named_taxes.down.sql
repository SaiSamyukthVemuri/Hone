begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.studio_taxes) or exists (select 1 from public.studio_tax_services)
     or exists (select 1 from public.studio_tax_settings) then
    raise exception '0442 rollback: studio tax rows exist; refusing' using errcode = '55000';
  end if;
end;
$$;

drop function public.set_studio_tax_service_choice(uuid, uuid, text, uuid, text);
drop function public.withdraw_studio_tax(uuid, uuid);
drop function public.end_studio_tax(uuid, uuid, date);
drop function public.create_studio_tax(uuid, text, integer, date, boolean);
drop function public.set_studio_tax_settings(uuid, integer, text, date);

alter table public.studio_tax_services drop constraint studio_tax_services_choice_shape_check, drop constraint studio_tax_services_tax_fk,
  drop column choice, drop column studio_tax_id, drop column pricing_mode;
alter table public.studio_tax_services add column taxable boolean not null;

create or replace function public.studio_tax_settings_guard() returns trigger
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $$
declare
  v_latest integer;
begin
  if tg_op <> 'INSERT' then
    raise exception 'studio_tax_settings: settings history is append-only; record a new version' using errcode = '23514';
  end if;
  select max(s.version) into v_latest from public.studio_tax_settings s where s.studio_id = new.studio_id;
  if new.version is distinct from coalesce(v_latest, 0) + 1 then
    raise exception 'studio_tax_settings: versions are consecutive' using errcode = '23514';
  end if;
  new.created_at := now();
  return new;
end;
$$;
revoke all privileges on function public.studio_tax_settings_guard() from public, anon, authenticated, service_role;

drop trigger studio_taxes_guard_trg on public.studio_taxes;
drop table public.studio_taxes;
drop function public.studio_taxes_guard();

alter table public.studio_tax_settings drop constraint studio_tax_settings_collection_state_check;
alter table public.studio_tax_settings drop constraint studio_tax_settings_registration_number_check;
alter table public.studio_tax_settings
  add constraint studio_tax_settings_registration_number_check check (registration_number ~ '^[0-9]{9}RT[0-9]{4}$');
alter table public.studio_tax_settings
  add column tax_name text check (tax_name in ('HST')),
  add column rate_milli_pct integer check (rate_milli_pct between 1 and 30000),
  add column pricing_mode text check (pricing_mode in ('exclusive', 'inclusive'));
alter table public.studio_tax_settings
  add constraint studio_tax_settings_rate_pair_check check ((tax_name is null) = (rate_milli_pct is null)),
  add constraint studio_tax_settings_collection_state_check check (
    (collection = 'off' and collection_confirmed_by_practitioner_id is null and collection_confirmed_at is null)
    or (collection = 'on' and collection_confirmed_by_practitioner_id is not null and collection_confirmed_at is not null
        and tax_name is not null and registration_number is not null and effective_from is not null and pricing_mode is not null
        and tax_point is not null)
  );

create function public.set_studio_tax_settings(
  p_studio_id uuid, p_expected_version integer, p_registration_number text, p_effective_from date, p_pricing_mode text
) returns table (result text, version integer)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
  v_cur public.studio_tax_settings%rowtype;
  v_reg text := upper(regexp_replace(coalesce(p_registration_number, ''), '\s', '', 'g'));
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::integer; return;
  end if;
  if v_reg !~ '^[0-9]{9}RT[0-9]{4}$' or p_effective_from is null or p_pricing_mode not in ('exclusive', 'inclusive') then
    return query select 'invalid_input'::text, null::integer; return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('studio_tax_settings:' || p_studio_id::text, 0));
  select * into v_cur from public.studio_tax_current(p_studio_id);
  if coalesce(v_cur.version, 0) is distinct from coalesce(p_expected_version, 0) then
    return query select 'stale'::text, v_cur.version; return;
  end if;
  insert into public.studio_tax_settings (studio_id, version, created_by_kind, created_by_practitioner_id, tax_name, rate_milli_pct,
      registration_number, effective_from, pricing_mode, tax_point, late_cancellation_fee_taxed, no_show_fee_taxed, rules_confirmed_by,
      rules_confirmed_on, rules_reference, rules_recorded_by_user_id, collection)
  values (p_studio_id, coalesce(v_cur.version, 0) + 1, 'owner', actor, 'HST', 13000, v_reg, p_effective_from, p_pricing_mode,
      v_cur.tax_point, v_cur.late_cancellation_fee_taxed, v_cur.no_show_fee_taxed, v_cur.rules_confirmed_by, v_cur.rules_confirmed_on,
      v_cur.rules_reference, v_cur.rules_recorded_by_user_id, 'off');
  return query select 'saved'::text, coalesce(v_cur.version, 0) + 1;
end;
$$;

create or replace function public.record_studio_tax_rules(
  p_studio_id uuid, p_expected_version integer, p_tax_point text, p_late_cancellation_fee_taxed boolean, p_no_show_fee_taxed boolean,
  p_confirmed_by text, p_confirmed_on date, p_reference text, p_actor_user_id uuid, p_actor_email text
) returns table (result text, version integer)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_cur public.studio_tax_settings%rowtype;
  v_next integer;
begin
  perform public.platform_rollout_check_actor(p_actor_user_id, p_actor_email);
  if p_studio_id is null or not exists (select 1 from public.studios s where s.id = p_studio_id) then
    return query select 'not_found'::text, null::integer; return;
  end if;
  if p_tax_point not in ('visit_date', 'payment_date') or p_late_cancellation_fee_taxed is null or p_no_show_fee_taxed is null
     or char_length(btrim(coalesce(p_confirmed_by, ''))) not between 1 and 200 or p_confirmed_on is null or p_confirmed_on > current_date
     or char_length(btrim(coalesce(p_reference, ''))) not between 1 and 200 then
    return query select 'invalid_input'::text, null::integer; return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('studio_tax_settings:' || p_studio_id::text, 0));
  select * into v_cur from public.studio_tax_current(p_studio_id);
  if coalesce(v_cur.version, 0) is distinct from coalesce(p_expected_version, 0) then
    return query select 'stale'::text, v_cur.version; return;
  end if;
  v_next := coalesce(v_cur.version, 0) + 1;
  insert into public.studio_tax_settings (studio_id, version, created_by_kind, created_by_user_id, tax_name, rate_milli_pct, registration_number,
      effective_from, pricing_mode, tax_point, late_cancellation_fee_taxed, no_show_fee_taxed, rules_confirmed_by, rules_confirmed_on,
      rules_reference, rules_recorded_by_user_id, collection)
  values (p_studio_id, v_next, 'support', p_actor_user_id, v_cur.tax_name, v_cur.rate_milli_pct, v_cur.registration_number,
      v_cur.effective_from, v_cur.pricing_mode, p_tax_point, p_late_cancellation_fee_taxed, p_no_show_fee_taxed, btrim(p_confirmed_by),
      p_confirmed_on, btrim(p_reference), p_actor_user_id, 'off');
  insert into public.admin_action_events (actor_user_id, actor_email, actor_role, studio_id, target_type, target_id, action, outcome, source, metadata)
  values (p_actor_user_id, p_actor_email, 'admin', p_studio_id, 'studio_tax_settings', v_next::text, 'studio_tax_rules_recorded', 'succeeded', 'admin',
          jsonb_build_object('version', v_next, 'tax_point', p_tax_point, 'late_cancellation_fee_taxed', p_late_cancellation_fee_taxed,
                             'no_show_fee_taxed', p_no_show_fee_taxed, 'confirmed_on', p_confirmed_on));
  return query select 'recorded'::text, v_next;
end;
$$;

create function public.set_studio_tax_service(p_studio_id uuid, p_service_id uuid, p_taxable boolean)
returns table (result text)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text; return;
  end if;
  if p_taxable is null or not exists (select 1 from public.services s where s.id = p_service_id and s.studio_id = p_studio_id) then
    return query select 'not_found'::text; return;
  end if;
  insert into public.studio_tax_services (studio_id, service_id, taxable, set_by_practitioner_id, set_at)
  values (p_studio_id, p_service_id, p_taxable, actor, now())
  on conflict (studio_id, service_id) do update set taxable = excluded.taxable, set_by_practitioner_id = excluded.set_by_practitioner_id, set_at = now();
  return query select 'saved'::text;
end;
$$;

create or replace function public.set_studio_tax_collection(p_studio_id uuid, p_expected_version integer, p_on boolean)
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
    if v_cur.tax_point is null then
      return query select 'rules_missing'::text, v_cur.version; return;
    end if;
    if v_cur.registration_number is null or v_cur.effective_from is null or v_cur.pricing_mode is null then
      return query select 'settings_missing'::text, v_cur.version; return;
    end if;
    if exists (select 1 from public.services s where s.studio_id = p_studio_id and s.active
                and not exists (select 1 from public.studio_tax_services t where t.studio_id = p_studio_id and t.service_id = s.id)) then
      return query select 'services_undecided'::text, v_cur.version; return;
    end if;
  end if;
  v_next := v_cur.version + 1;
  insert into public.studio_tax_settings (studio_id, version, created_by_kind, created_by_practitioner_id, tax_name, rate_milli_pct,
      registration_number, effective_from, pricing_mode, tax_point, late_cancellation_fee_taxed, no_show_fee_taxed, rules_confirmed_by,
      rules_confirmed_on, rules_reference, rules_recorded_by_user_id, collection, collection_confirmed_by_practitioner_id, collection_confirmed_at)
  values (p_studio_id, v_next, 'owner', actor, v_cur.tax_name, v_cur.rate_milli_pct, v_cur.registration_number, v_cur.effective_from,
      v_cur.pricing_mode, v_cur.tax_point, v_cur.late_cancellation_fee_taxed, v_cur.no_show_fee_taxed, v_cur.rules_confirmed_by,
      v_cur.rules_confirmed_on, v_cur.rules_reference, v_cur.rules_recorded_by_user_id,
      case when p_on then 'on' else 'off' end, case when p_on then actor end, case when p_on then now() end);
  return query select case when p_on then 'on' else 'off' end, v_next;
end;
$$;

revoke all privileges on function public.set_studio_tax_settings(uuid, integer, text, date, text) from public, anon, authenticated, service_role;
revoke all privileges on function public.record_studio_tax_rules(uuid, integer, text, boolean, boolean, text, date, text, uuid, text)
  from public, anon, authenticated, service_role;
revoke all privileges on function public.set_studio_tax_service(uuid, uuid, boolean) from public, anon, authenticated, service_role;
revoke all privileges on function public.set_studio_tax_collection(uuid, integer, boolean) from public, anon, authenticated, service_role;
grant execute on function public.set_studio_tax_settings(uuid, integer, text, date, text) to authenticated;
grant execute on function public.record_studio_tax_rules(uuid, integer, text, boolean, boolean, text, date, text, uuid, text) to service_role;
grant execute on function public.set_studio_tax_service(uuid, uuid, boolean) to authenticated;
grant execute on function public.set_studio_tax_collection(uuid, integer, boolean) to authenticated;

commit;
