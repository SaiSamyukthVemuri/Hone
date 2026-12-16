-- ORDER: apply this BEFORE the application change ships
begin;
set local lock_timeout = '5s';
create or replace function public.set_platform_rollout_mode(p_key text, p_mode text, p_actor_user_id uuid, p_actor_email text)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_before text;
begin
  perform public.platform_rollout_check_actor(p_actor_user_id, p_actor_email);
  if p_mode is null or p_mode not in ('off', 'pilot', 'all') then
    raise exception 'platform rollout: unknown mode' using errcode = '23514';
  end if;
  select r.mode into v_before from public.platform_rollouts r where r.key = p_key for update;
  if not found then
    raise exception 'platform rollout: unknown key' using errcode = '23514';
  end if;
  if v_before = p_mode then return 'unchanged'; end if;
  if p_key = 'studio_taxes' and p_mode = 'all' then
    -- A fresh statement snapshot after FOR UPDATE must see any preceding owner commit.
    if current_setting('transaction_isolation') <> 'read committed' then
      raise exception 'Tax rollout requires read committed' using errcode = '22023';
    end if;
    if exists (
      select 1 from (
        select distinct on (studio_id) collection
        from public.studio_tax_settings
        order by studio_id, version desc
      ) latest where collection is distinct from 'off'
    ) then
      return 'collection_enabled';
    end if;
  end if;
  update public.platform_rollouts set mode = p_mode, updated_by = p_actor_user_id, updated_at = now() where key = p_key;
  insert into public.admin_action_events (actor_user_id, actor_email, actor_role, target_type, target_id, action, outcome, source, metadata)
  values (p_actor_user_id, p_actor_email, 'admin', 'platform_rollout', p_key, 'platform_rollout_mode_set', 'succeeded', 'admin',
          jsonb_build_object('mode_before', v_before, 'mode_after', p_mode));
  return 'changed';
end;
$$;
create or replace function public.write_owner_tax_collection(p_studio_id uuid, p_expected_version integer, p_on boolean, p_acknowledged boolean)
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
    -- Serialize eligibility and the settings insert against the audited mode switch.
    perform 1 from public.platform_rollouts where key = 'studio_taxes' for share;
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
commit;
