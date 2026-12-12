begin;
set local lock_timeout = '5s';

lock table public.studio_tax_settings, public.studio_tax_services in share row exclusive mode;

do $$
begin
  if to_regclass('public.studio_tax_settings') is null or to_regclass('public.studio_tax_services') is null
     or to_regprocedure('public.set_studio_tax_settings(uuid,integer,text,date,text)') is null
     or to_regprocedure('public.set_studio_tax_service(uuid,uuid,boolean)') is null
     or to_regprocedure('public.record_studio_tax_rules(uuid,integer,text,boolean,boolean,text,date,text,uuid,text)') is null
     or to_regprocedure('public.set_studio_tax_collection(uuid,integer,boolean)') is null
     or to_regprocedure('public.studio_tax_current(uuid)') is null then
    raise exception '0442: the 0432 studio tax objects are missing' using errcode = 'check_violation';
  end if;
  if to_regclass('public.studio_taxes') is not null then
    raise exception '0442: public.studio_taxes already exists' using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.studio_tax_settings) or exists (select 1 from public.studio_tax_services) then
    raise exception '0442: studio tax rows exist; this migration only reshapes empty 0432 tables' using errcode = 'check_violation';
  end if;
end;
$$;

alter table public.studio_tax_settings drop constraint studio_tax_settings_collection_state_check;
alter table public.studio_tax_settings drop constraint studio_tax_settings_rate_pair_check;
-- Registration by payment country (Sam, 7 Dec G2): a Canadian studio gives its GST/HST business number; a US studio may
-- give an optional free-text state sales-tax permit of 1-50 characters. The column keeps only the shared shape; the
-- settings guard applies the Canadian format, because it depends on the studio's payment country. "Trimmed" covers
-- every whitespace character, tabs and newlines included, not only spaces.
alter table public.studio_tax_settings drop constraint studio_tax_settings_registration_number_check;
alter table public.studio_tax_settings add constraint studio_tax_settings_registration_number_check check (
  registration_number is null
  or (registration_number = regexp_replace(registration_number, '^\s+|\s+$', '', 'g') and char_length(registration_number) between 1 and 50)
);
alter table public.studio_tax_settings drop column tax_name, drop column rate_milli_pct, drop column pricing_mode;
alter table public.studio_tax_settings
  add constraint studio_tax_settings_collection_state_check check (
    (collection = 'off' and collection_confirmed_by_practitioner_id is null and collection_confirmed_at is null)
    or (collection = 'on' and collection_confirmed_by_practitioner_id is not null and collection_confirmed_at is not null
        and effective_from is not null and tax_point is not null)
  );

create table public.studio_taxes (
  id                          uuid primary key default gen_random_uuid(),
  studio_id                   uuid not null references public.studios (id) on delete cascade,
  label                       text not null check (label = btrim(label) and char_length(label) between 1 and 50),
  rate_milli_pct              integer not null check (rate_milli_pct between 1 and 30000),
  effective_from              date not null,
  effective_to                date,
  created_by_practitioner_id  uuid not null,
  created_at                  timestamptz not null default now(),
  -- The owner confirmed this rate before it was stored (Sam, 7 Dec (b)); Hone never applies an unconfirmed rate.
  rate_confirmed_by_practitioner_id uuid not null,
  rate_confirmed_at           timestamptz not null,
  ended_by_practitioner_id    uuid,
  ended_at                    timestamptz,
  constraint studio_taxes_id_studio_key unique (id, studio_id),
  constraint studio_taxes_creator_fk foreign key (created_by_practitioner_id, studio_id)
    references public.practitioners (id, studio_id),
  constraint studio_taxes_ender_fk foreign key (ended_by_practitioner_id, studio_id)
    references public.practitioners (id, studio_id),
  constraint studio_taxes_rate_confirmer_fk foreign key (rate_confirmed_by_practitioner_id, studio_id)
    references public.practitioners (id, studio_id),
  constraint studio_taxes_period_check check (effective_to is null or effective_to >= effective_from),
  constraint studio_taxes_end_state_check check (
    (effective_to is null and ended_by_practitioner_id is null and ended_at is null)
    or (effective_to is not null and ended_by_practitioner_id is not null and ended_at is not null)
  )
);

alter table public.studio_tax_services drop column taxable;
alter table public.studio_tax_services
  add column choice text not null check (choice in ('exempt', 'named_tax')),
  add column studio_tax_id uuid,
  -- Tax is always added on top of the price (Sam): there is no "included" mode.
  add column pricing_mode text constraint studio_tax_services_pricing_mode_check check (pricing_mode = 'exclusive'),
  add constraint studio_tax_services_tax_fk foreign key (studio_tax_id, studio_id)
    references public.studio_taxes (id, studio_id),
  add constraint studio_tax_services_choice_shape_check check (
    (choice = 'named_tax' and studio_tax_id is not null and pricing_mode is not null)
    or (choice = 'exempt' and studio_tax_id is null and pricing_mode is null)
  );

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
  -- A Canadian row that collects needs a GST/HST business number, and a number a row sets or changes must be one. A row
  -- that only carries the previous number forward with collection off is allowed, so a studio whose payment country
  -- changed after it saved a US permit can always turn collection off (review P2).
  select j.payment_country into v_country from public.studio_payment_jurisdictions j where j.studio_id = new.studio_id;
  if v_country = 'CA' and ((new.collection = 'on' and coalesce(new.registration_number !~ '^[0-9]{9}RT[0-9]{4}$', true))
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

create function public.studio_taxes_guard() returns trigger
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.rate_confirmed_at := now();
    if new.effective_to is not null then
      raise exception 'studio_taxes: a tax is created open and ended later' using errcode = '23514';
    end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    -- Two deletes are allowed: the studio itself is being erased, or withdraw_studio_tax is removing a tax whose start
    -- date is today or later in the studio's own timezone. A studio without a timezone refuses (coalesce). Everything
    -- else ends a tax instead.
    if exists (select 1 from public.studios s where s.id = old.studio_id)
       and not coalesce(coalesce(current_setting('hone.withdraw_studio_tax', true), '') = old.id::text
                and old.effective_from >= (select (now() at time zone s.timezone)::date from public.studios s where s.id = old.studio_id), false) then
      raise exception 'studio_taxes: a tax is never deleted; end it instead' using errcode = '23514';
    end if;
    return old;
  end if;
  if old.effective_to is not null or new.effective_to is null
     or (new.id, new.studio_id, new.label, new.rate_milli_pct, new.effective_from, new.created_by_practitioner_id, new.created_at,
         new.rate_confirmed_by_practitioner_id, new.rate_confirmed_at)
        is distinct from (old.id, old.studio_id, old.label, old.rate_milli_pct, old.effective_from, old.created_by_practitioner_id, old.created_at,
         old.rate_confirmed_by_practitioner_id, old.rate_confirmed_at) then
    raise exception 'studio_taxes: a tax is never edited; only its end date is set, once' using errcode = '23514';
  end if;
  new.ended_at := now();
  return new;
end;
$$;
create trigger studio_taxes_guard_trg before insert or update or delete on public.studio_taxes
  for each row execute function public.studio_taxes_guard();

drop function public.set_studio_tax_settings(uuid, integer, text, date, text);
drop function public.set_studio_tax_service(uuid, uuid, boolean);

create function public.set_studio_tax_settings(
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
    v_reg := upper(regexp_replace(coalesce(p_registration_number, ''), '\s', '', 'g'));
    if v_reg !~ '^[0-9]{9}RT[0-9]{4}$' then
      return query select 'invalid_input'::text, null::integer; return;
    end if;
  else
    v_reg := nullif(regexp_replace(coalesce(p_registration_number, ''), '^\s+|\s+$', '', 'g'), '');
    if char_length(v_reg) > 50 then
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
  insert into public.studio_tax_settings (studio_id, version, created_by_kind, created_by_user_id, registration_number,
      effective_from, tax_point, late_cancellation_fee_taxed, no_show_fee_taxed, rules_confirmed_by, rules_confirmed_on,
      rules_reference, rules_recorded_by_user_id, collection)
  values (p_studio_id, v_next, 'support', p_actor_user_id, v_cur.registration_number,
      v_cur.effective_from, p_tax_point, p_late_cancellation_fee_taxed, p_no_show_fee_taxed, btrim(p_confirmed_by),
      p_confirmed_on, btrim(p_reference), p_actor_user_id, 'off');
  insert into public.admin_action_events (actor_user_id, actor_email, actor_role, studio_id, target_type, target_id, action, outcome, source, metadata)
  values (p_actor_user_id, p_actor_email, 'admin', p_studio_id, 'studio_tax_settings', v_next::text, 'studio_tax_rules_recorded', 'succeeded', 'admin',
          jsonb_build_object('version', v_next, 'tax_point', p_tax_point, 'late_cancellation_fee_taxed', p_late_cancellation_fee_taxed,
                             'no_show_fee_taxed', p_no_show_fee_taxed, 'confirmed_on', p_confirmed_on));
  return query select 'recorded'::text, v_next;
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
    -- A Canadian studio (or one with no payment country) needs a valid business number; a number carried over from an
    -- earlier US payment country is not one.
    if v_cur.effective_from is null
       or (coalesce(v_cur.registration_number !~ '^[0-9]{9}RT[0-9]{4}$', true)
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

create function public.create_studio_tax(
  p_studio_id uuid, p_label text, p_rate_milli_pct integer, p_effective_from date, p_rate_confirmed boolean
)
returns table (result text, studio_tax_id uuid)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
  v_label text := btrim(coalesce(p_label, ''));
  v_id uuid;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::uuid; return;
  end if;
  if p_rate_confirmed is not true then
    return query select 'not_confirmed'::text, null::uuid; return;
  end if;
  if char_length(v_label) not between 1 and 50 or p_rate_milli_pct is null or p_rate_milli_pct not between 1 and 30000
     or p_effective_from is null then
    return query select 'invalid_input'::text, null::uuid; return;
  end if;
  insert into public.studio_taxes (studio_id, label, rate_milli_pct, effective_from, created_by_practitioner_id,
      rate_confirmed_by_practitioner_id, rate_confirmed_at)
  values (p_studio_id, v_label, p_rate_milli_pct, p_effective_from, actor, actor, now())
  returning id into v_id;
  return query select 'created'::text, v_id;
end;
$$;

create function public.end_studio_tax(p_studio_id uuid, p_studio_tax_id uuid, p_effective_to date)
returns table (result text)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
  v_tax public.studio_taxes%rowtype;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text; return;
  end if;
  select * into v_tax from public.studio_taxes t where t.id = p_studio_tax_id and t.studio_id = p_studio_id for update;
  if v_tax.id is null then
    return query select 'not_found'::text; return;
  end if;
  if v_tax.effective_to is not null then
    return query select 'already_ended'::text; return;
  end if;
  if p_effective_to is null or p_effective_to < v_tax.effective_from then
    return query select 'invalid_input'::text; return;
  end if;
  update public.studio_taxes set effective_to = p_effective_to, ended_by_practitioner_id = actor, ended_at = now()
   where id = v_tax.id;
  return query select 'ended'::text;
end;
$$;

-- Withdraw a tax whose start date is today or later in the studio's timezone, so a mistyped tax never has to be charged
-- before it can be ended (End sets yesterday, which a tax starting today cannot take). The row is deleted: no sale can
-- reference it, because nothing writes the sale tax columns yet. A tax a service is pointed at is refused until the
-- service changes, so the collection switch never loses its taxed service underneath it.
create function public.withdraw_studio_tax(p_studio_id uuid, p_studio_tax_id uuid)
returns table (result text)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_tax public.studio_taxes%rowtype;
  v_today date;
begin
  perform public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text; return;
  end if;
  select * into v_tax from public.studio_taxes t where t.id = p_studio_tax_id and t.studio_id = p_studio_id for update;
  if v_tax.id is null then
    return query select 'not_found'::text; return;
  end if;
  select (now() at time zone s.timezone)::date into v_today from public.studios s where s.id = p_studio_id;
  if v_today is null or v_tax.effective_from < v_today then
    return query select 'started'::text; return;
  end if;
  if exists (select 1 from public.studio_tax_services ts where ts.studio_tax_id = v_tax.id) then
    return query select 'in_use'::text; return;
  end if;
  perform set_config('hone.withdraw_studio_tax', v_tax.id::text, true);
  delete from public.studio_taxes where id = v_tax.id;
  perform set_config('hone.withdraw_studio_tax', '', true);
  return query select 'withdrawn'::text;
end;
$$;

create function public.set_studio_tax_service_choice(
  p_studio_id uuid, p_service_id uuid, p_choice text, p_studio_tax_id uuid, p_pricing_mode text
) returns table (result text)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text; return;
  end if;
  if not exists (select 1 from public.services s where s.id = p_service_id and s.studio_id = p_studio_id) then
    return query select 'not_found'::text; return;
  end if;
  if p_choice = 'no_tax_configured' and p_studio_tax_id is null and p_pricing_mode is null then
    delete from public.studio_tax_services t where t.studio_id = p_studio_id and t.service_id = p_service_id;
    return query select 'saved'::text; return;
  end if;
  if not coalesce((p_choice = 'exempt' and p_studio_tax_id is null and p_pricing_mode is null)
          or (p_choice = 'named_tax' and p_pricing_mode = 'exclusive' and p_studio_tax_id is not null), false) then
    return query select 'invalid_input'::text; return;
  end if;
  if p_choice = 'named_tax' and not exists (select 1 from public.studio_taxes x where x.id = p_studio_tax_id and x.studio_id = p_studio_id) then
    return query select 'not_found'::text; return;
  end if;
  -- "Ended" is judged by the studio's own date, as withdraw_studio_tax judges "started"; a studio without a timezone
  -- treats any end date as passed.
  if p_choice = 'named_tax' and exists (select 1 from public.studio_taxes x where x.id = p_studio_tax_id and x.effective_to is not null
       and coalesce(x.effective_to < (select (now() at time zone st.timezone)::date from public.studios st where st.id = p_studio_id), true)) then
    return query select 'tax_ended'::text; return;
  end if;
  insert into public.studio_tax_services (studio_id, service_id, choice, studio_tax_id, pricing_mode, set_by_practitioner_id, set_at)
  values (p_studio_id, p_service_id, p_choice, p_studio_tax_id, p_pricing_mode, actor, now())
  on conflict (studio_id, service_id) do update
    set choice = excluded.choice, studio_tax_id = excluded.studio_tax_id, pricing_mode = excluded.pricing_mode,
        set_by_practitioner_id = excluded.set_by_practitioner_id, set_at = now();
  return query select 'saved'::text;
end;
$$;

alter table public.studio_taxes enable row level security;
create policy "studio_taxes_owner_select" on public.studio_taxes for select to authenticated
  using (public.is_studio_owner(studio_taxes.studio_id));
revoke all on public.studio_taxes from public, anon, authenticated, service_role;
grant select on public.studio_taxes to authenticated, service_role;

revoke all privileges on function public.studio_taxes_guard() from public, anon, authenticated, service_role;
revoke all privileges on function public.studio_tax_settings_guard() from public, anon, authenticated, service_role;
revoke all privileges on function public.set_studio_tax_settings(uuid, integer, text, date) from public, anon, authenticated, service_role;
revoke all privileges on function public.record_studio_tax_rules(uuid, integer, text, boolean, boolean, text, date, text, uuid, text)
  from public, anon, authenticated, service_role;
revoke all privileges on function public.set_studio_tax_collection(uuid, integer, boolean) from public, anon, authenticated, service_role;
revoke all privileges on function public.create_studio_tax(uuid, text, integer, date, boolean) from public, anon, authenticated, service_role;
revoke all privileges on function public.end_studio_tax(uuid, uuid, date) from public, anon, authenticated, service_role;
revoke all privileges on function public.withdraw_studio_tax(uuid, uuid) from public, anon, authenticated, service_role;
revoke all privileges on function public.set_studio_tax_service_choice(uuid, uuid, text, uuid, text) from public, anon, authenticated, service_role;

grant execute on function public.set_studio_tax_settings(uuid, integer, text, date) to authenticated;
grant execute on function public.record_studio_tax_rules(uuid, integer, text, boolean, boolean, text, date, text, uuid, text) to service_role;
grant execute on function public.set_studio_tax_collection(uuid, integer, boolean) to authenticated;
grant execute on function public.create_studio_tax(uuid, text, integer, date, boolean) to authenticated;
grant execute on function public.end_studio_tax(uuid, uuid, date) to authenticated;
grant execute on function public.withdraw_studio_tax(uuid, uuid) to authenticated;
grant execute on function public.set_studio_tax_service_choice(uuid, uuid, text, uuid, text) to authenticated;

do $$
declare
  f text;
begin
  if to_regprocedure('public.set_studio_tax_settings(uuid,integer,text,date,text)') is not null
     or to_regprocedure('public.set_studio_tax_service(uuid,uuid,boolean)') is not null then
    raise exception '0442: a replaced 0432 command still exists' using errcode = '55000';
  end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'studio_tax_settings'
              and column_name in ('tax_name', 'rate_milli_pct', 'pricing_mode')) then
    raise exception '0442: studio_tax_settings still carries a rate column' using errcode = '55000';
  end if;
  if has_table_privilege('anon', 'public.studio_taxes', 'select')
     or has_table_privilege('authenticated', 'public.studio_taxes', 'insert') or has_table_privilege('authenticated', 'public.studio_taxes', 'update')
     or has_table_privilege('authenticated', 'public.studio_taxes', 'delete')
     or has_table_privilege('service_role', 'public.studio_taxes', 'insert') or has_table_privilege('service_role', 'public.studio_taxes', 'update')
     or has_table_privilege('service_role', 'public.studio_taxes', 'delete') then
    raise exception '0442: studio_taxes has a privilege it was not granted' using errcode = '55000';
  end if;
  foreach f in array array[
      'public.set_studio_tax_settings(uuid,integer,text,date)',
      'public.record_studio_tax_rules(uuid,integer,text,boolean,boolean,text,date,text,uuid,text)',
      'public.set_studio_tax_collection(uuid,integer,boolean)',
      'public.create_studio_tax(uuid,text,integer,date,boolean)',
      'public.end_studio_tax(uuid,uuid,date)',
      'public.withdraw_studio_tax(uuid,uuid)',
      'public.set_studio_tax_service_choice(uuid,uuid,text,uuid,text)',
      'public.studio_taxes_guard()'] loop
    if has_function_privilege('anon', f, 'execute') then
      raise exception '0442: anon can execute %', f using errcode = '55000';
    end if;
  end loop;
  if has_function_privilege('authenticated', 'public.record_studio_tax_rules(uuid,integer,text,boolean,boolean,text,date,text,uuid,text)', 'execute')
     or has_function_privilege('service_role', 'public.set_studio_tax_settings(uuid,integer,text,date)', 'execute')
     or has_function_privilege('service_role', 'public.set_studio_tax_collection(uuid,integer,boolean)', 'execute')
     or has_function_privilege('service_role', 'public.create_studio_tax(uuid,text,integer,date,boolean)', 'execute')
     or has_function_privilege('service_role', 'public.end_studio_tax(uuid,uuid,date)', 'execute')
     or has_function_privilege('service_role', 'public.withdraw_studio_tax(uuid,uuid)', 'execute')
     or has_function_privilege('service_role', 'public.set_studio_tax_service_choice(uuid,uuid,text,uuid,text)', 'execute')
     or has_function_privilege('authenticated', 'public.studio_taxes_guard()', 'execute') then
    raise exception '0442: a command is executable by a role it was not granted to' using errcode = '55000';
  end if;
end;
$$;

commit;
