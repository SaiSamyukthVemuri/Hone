begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.payment_charge_attempts') is null or to_regclass('public.appointment_settlements') is null
     or to_regclass('public.visit_bills') is null or to_regclass('public.payment_refunds') is null
     or to_regclass('public.visit_external_payments') is null or to_regclass('public.services') is null
     or to_regclass('public.platform_rollouts') is null or to_regclass('public.admin_action_events') is null
     or to_regprocedure('public.is_studio_owner(uuid)') is null or to_regprocedure('public.session_actor_practitioner(uuid)') is null
     or to_regprocedure('public.platform_rollout_enabled_for(text,uuid)') is null
     or to_regprocedure('public.platform_rollout_check_actor(uuid,text)') is null then
    raise exception '0432: a table or function this migration builds on is missing' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from pg_constraint where conname = 'services_id_studio_id_unique' and conrelid = 'public.services'::regclass) then
    raise exception '0432: services (id, studio_id) unique key is missing' using errcode = 'check_violation';
  end if;
  if to_regclass('public.studio_tax_settings') is not null or to_regclass('public.studio_tax_services') is not null
     or exists (select 1 from information_schema.columns where table_schema = 'public'
                 and ((column_name = 'tax_settings_id' and table_name in ('payment_charge_attempts', 'appointment_settlements', 'visit_bills'))
                   or (column_name = 'reversed_tax_cents' and table_name = 'payment_refunds'))) then
    raise exception '0432: a studio tax object already exists' using errcode = 'check_violation';
  end if;
end;
$$;

alter table public.platform_rollouts drop constraint platform_rollouts_key_check;
alter table public.platform_rollouts
  add constraint platform_rollouts_key_check check (key in ('charting_new_view_xcell', 'front_desk', 'split_payments', 'studio_taxes'));
alter table public.platform_rollouts
  add constraint platform_rollouts_studio_taxes_mode_check check (key <> 'studio_taxes' or mode in ('off', 'pilot'));
insert into public.platform_rollouts (key) values ('studio_taxes');

create table public.studio_tax_settings (
  id                                        uuid primary key default gen_random_uuid(),
  studio_id                                 uuid not null references public.studios (id) on delete cascade,
  version                                   integer not null check (version >= 1),
  created_by_kind                           text not null check (created_by_kind in ('owner', 'support')),
  created_by_practitioner_id                uuid,
  created_by_user_id                        uuid,
  created_at                                timestamptz not null default now(),
  tax_name                                  text check (tax_name in ('HST')),
  rate_milli_pct                            integer check (rate_milli_pct between 1 and 30000),
  registration_number                       text check (registration_number ~ '^[0-9]{9}RT[0-9]{4}$'),
  effective_from                            date,
  pricing_mode                              text check (pricing_mode in ('exclusive', 'inclusive')),
  tax_point                                 text check (tax_point in ('visit_date', 'payment_date')),
  late_cancellation_fee_taxed               boolean,
  no_show_fee_taxed                         boolean,
  rules_confirmed_by                        text check (rules_confirmed_by is null or char_length(btrim(rules_confirmed_by)) between 1 and 200),
  rules_confirmed_on                        date,
  rules_reference                           text check (rules_reference is null or char_length(btrim(rules_reference)) between 1 and 200),
  rules_recorded_by_user_id                 uuid,
  collection                                text not null default 'off' check (collection in ('off', 'on')),
  collection_confirmed_by_practitioner_id   uuid,
  collection_confirmed_at                   timestamptz,
  constraint studio_tax_settings_version_key unique (studio_id, version),
  constraint studio_tax_settings_id_studio_key unique (id, studio_id),
  constraint studio_tax_settings_owner_fk foreign key (created_by_practitioner_id, studio_id)
    references public.practitioners (id, studio_id) on delete restrict,
  constraint studio_tax_settings_confirmer_fk foreign key (collection_confirmed_by_practitioner_id, studio_id)
    references public.practitioners (id, studio_id) on delete restrict,
  constraint studio_tax_settings_creator_check check (
    (created_by_kind = 'owner' and created_by_practitioner_id is not null and created_by_user_id is null)
    or (created_by_kind = 'support' and created_by_practitioner_id is null and created_by_user_id is not null)
  ),
  constraint studio_tax_settings_rate_pair_check check ((tax_name is null) = (rate_milli_pct is null)),
  constraint studio_tax_settings_rules_check check (
    (tax_point is null and late_cancellation_fee_taxed is null and no_show_fee_taxed is null and rules_confirmed_by is null
       and rules_confirmed_on is null and rules_reference is null and rules_recorded_by_user_id is null)
    or (tax_point is not null and late_cancellation_fee_taxed is not null and no_show_fee_taxed is not null and rules_confirmed_by is not null
       and rules_confirmed_on is not null and rules_reference is not null and rules_recorded_by_user_id is not null)
  ),
  constraint studio_tax_settings_collection_state_check check (
    (collection = 'off' and collection_confirmed_by_practitioner_id is null and collection_confirmed_at is null)
    or (collection = 'on' and collection_confirmed_by_practitioner_id is not null and collection_confirmed_at is not null
        and tax_name is not null and registration_number is not null and effective_from is not null and pricing_mode is not null
        and tax_point is not null)
  )
);

create table public.studio_tax_services (
  studio_id               uuid not null references public.studios (id) on delete cascade,
  service_id              uuid not null,
  taxable                 boolean not null,
  set_by_practitioner_id  uuid not null,
  set_at                  timestamptz not null default now(),
  primary key (studio_id, service_id),
  constraint studio_tax_services_service_fk foreign key (service_id, studio_id) references public.services (id, studio_id) on delete cascade,
  constraint studio_tax_services_setter_fk foreign key (set_by_practitioner_id, studio_id)
    references public.practitioners (id, studio_id) on delete restrict
);

alter table public.visit_bills
  add column tax_settings_id uuid, add column tax_date date, add column subtotal_cents integer, add column tax_cents integer;
alter table public.payment_charge_attempts
  add column tax_settings_id uuid, add column tax_date date, add column subtotal_cents integer, add column tax_cents integer;
alter table public.appointment_settlements
  add column tax_settings_id uuid, add column tax_date date, add column subtotal_cents integer, add column tax_cents integer;
alter table public.visit_bills
  add constraint visit_bills_tax_settings_fk foreign key (tax_settings_id, studio_id) references public.studio_tax_settings (id, studio_id) on delete restrict,
  add constraint visit_bills_tax_check check (
    (tax_settings_id is null and tax_date is null and subtotal_cents is null and tax_cents is null)
    or (tax_settings_id is not null and tax_date is not null and subtotal_cents is not null and tax_cents is not null and subtotal_cents >= 0 and tax_cents >= 0 and subtotal_cents + tax_cents = total_cents));
alter table public.payment_charge_attempts
  add constraint payment_charge_attempts_tax_settings_fk foreign key (tax_settings_id, studio_id) references public.studio_tax_settings (id, studio_id) on delete restrict,
  add constraint payment_charge_attempts_tax_check check (
    (tax_settings_id is null and tax_date is null and subtotal_cents is null and tax_cents is null)
    or (tax_settings_id is not null and tax_date is not null and subtotal_cents is not null and tax_cents is not null and subtotal_cents >= 0 and tax_cents >= 0 and subtotal_cents + tax_cents = amount_cents));
alter table public.appointment_settlements
  add constraint appointment_settlements_tax_settings_fk foreign key (tax_settings_id, studio_id) references public.studio_tax_settings (id, studio_id) on delete restrict,
  add constraint appointment_settlements_tax_check check (
    (tax_settings_id is null and tax_date is null and subtotal_cents is null and tax_cents is null)
    or (tax_settings_id is not null and tax_date is not null and subtotal_cents is not null and tax_cents is not null and subtotal_cents >= 0 and tax_cents >= 0 and subtotal_cents + tax_cents = amount_cents));
alter table public.payment_refunds add column reversed_tax_cents integer check (reversed_tax_cents is null or reversed_tax_cents >= 0);

create function public.studio_tax_settings_guard() returns trigger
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
create trigger studio_tax_settings_guard_trg before insert or update or delete on public.studio_tax_settings
  for each row execute function public.studio_tax_settings_guard();

create function public.sale_tax_columns_guard() returns trigger
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'UPDATE' and (new.tax_settings_id is distinct from old.tax_settings_id or new.tax_date is distinct from old.tax_date
       or new.subtotal_cents is distinct from old.subtotal_cents or new.tax_cents is distinct from old.tax_cents) then
    raise exception '%: the tax of a sale is fixed when the sale is recorded', tg_table_name using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger visit_bills_tax_columns_trg before update on public.visit_bills
  for each row execute function public.sale_tax_columns_guard();
create trigger payment_charge_attempts_tax_columns_trg before update on public.payment_charge_attempts
  for each row execute function public.sale_tax_columns_guard();
create trigger appointment_settlements_tax_columns_trg before update on public.appointment_settlements
  for each row execute function public.sale_tax_columns_guard();

create function public.payment_refund_sale_tax(p_attempt uuid, p_external uuid)
returns table (sale_kind text, sale_id uuid, tax_cents integer)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select case when b.id is not null then 'bill' else 'attempt' end, coalesce(b.id, a.id), coalesce(b.tax_cents, a.tax_cents)
    from public.payment_charge_attempts a left join public.visit_bills b on b.id = a.visit_bill_id
   where p_attempt is not null and a.id = p_attempt
  union all
  select 'bill', b.id, b.tax_cents
    from public.visit_external_payments e join public.visit_bills b on b.id = e.bill_id
   where p_attempt is null and e.id = p_external;
$$;

create function public.payment_refunds_tax_guard() returns trigger
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $$
declare
  v_sale record;
  v_taken bigint;
begin
  if tg_op = 'UPDATE' and old.reversed_tax_cents is not null and new.reversed_tax_cents is distinct from old.reversed_tax_cents then
    raise exception 'payment_refunds: the tax a refund reverses is fixed once recorded' using errcode = '23514';
  end if;
  if new.reversed_tax_cents is null or (tg_op = 'UPDATE' and old.reversed_tax_cents is not null) then
    return new;
  end if;
  select * into v_sale from public.payment_refund_sale_tax(new.attempt_id, new.external_payment_id);
  if not found or v_sale.tax_cents is null then
    raise exception 'payment_refunds: a tax reversal needs a taxed sale' using errcode = '23514';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('payment_refund_tax:' || v_sale.sale_id::text, 0));
  select coalesce(sum(r.reversed_tax_cents), 0) into v_taken
    from public.payment_refunds r
    left join public.payment_charge_attempts a on a.id = r.attempt_id
    left join public.visit_external_payments e on e.id = r.external_payment_id
   where r.id <> new.id and r.reversed_tax_cents is not null and r.status <> 'failed'
     and ((v_sale.sale_kind = 'bill' and coalesce(a.visit_bill_id, e.bill_id) = v_sale.sale_id)
       or (v_sale.sale_kind = 'attempt' and r.attempt_id = v_sale.sale_id));
  if v_taken + new.reversed_tax_cents > v_sale.tax_cents or new.reversed_tax_cents > new.amount_cents then
    raise exception 'payment_refunds: tax reversals would exceed the tax charged on the sale' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger payment_refunds_tax_guard_trg before insert or update of reversed_tax_cents on public.payment_refunds
  for each row execute function public.payment_refunds_tax_guard();

create function public.studio_tax_current(p_studio uuid) returns public.studio_tax_settings
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select s.* from public.studio_tax_settings s where s.studio_id = p_studio order by s.version desc limit 1;
$$;

create function public.studio_tax_active(p_studio uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select coalesce(
    public.platform_rollout_enabled_for('studio_taxes', p_studio)
    and exists (select 1 from public.studio_tax_settings s
                 where s.studio_id = p_studio and s.collection = 'on'
                   and s.version = (select max(x.version) from public.studio_tax_settings x where x.studio_id = p_studio)),
    false);
$$;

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

create function public.record_studio_tax_rules(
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

create function public.set_studio_tax_collection(p_studio_id uuid, p_expected_version integer, p_on boolean)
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

alter table public.studio_tax_settings enable row level security;
alter table public.studio_tax_services enable row level security;
create policy "studio_tax_settings_owner_select" on public.studio_tax_settings for select to authenticated
  using (public.is_studio_owner(studio_tax_settings.studio_id));
create policy "studio_tax_services_owner_select" on public.studio_tax_services for select to authenticated
  using (public.is_studio_owner(studio_tax_services.studio_id));
revoke all on public.studio_tax_settings from public, anon, authenticated, service_role;
revoke all on public.studio_tax_services from public, anon, authenticated, service_role;
grant select on public.studio_tax_settings, public.studio_tax_services to authenticated, service_role;

revoke all privileges on function public.studio_tax_settings_guard() from public, anon, authenticated, service_role;
revoke all privileges on function public.sale_tax_columns_guard() from public, anon, authenticated, service_role;
revoke all privileges on function public.payment_refunds_tax_guard() from public, anon, authenticated, service_role;
revoke all privileges on function public.payment_refund_sale_tax(uuid, uuid) from public, anon, authenticated, service_role;
revoke all privileges on function public.studio_tax_current(uuid) from public, anon, authenticated, service_role;
revoke all privileges on function public.studio_tax_active(uuid) from public, anon, authenticated, service_role;
revoke all privileges on function public.set_studio_tax_settings(uuid, integer, text, date, text) from public, anon, authenticated, service_role;
revoke all privileges on function public.record_studio_tax_rules(uuid, integer, text, boolean, boolean, text, date, text, uuid, text)
  from public, anon, authenticated, service_role;
revoke all privileges on function public.set_studio_tax_service(uuid, uuid, boolean) from public, anon, authenticated, service_role;
revoke all privileges on function public.set_studio_tax_collection(uuid, integer, boolean) from public, anon, authenticated, service_role;

grant execute on function public.studio_tax_active(uuid) to service_role;
grant execute on function public.set_studio_tax_settings(uuid, integer, text, date, text) to authenticated;
grant execute on function public.set_studio_tax_service(uuid, uuid, boolean) to authenticated;
grant execute on function public.set_studio_tax_collection(uuid, integer, boolean) to authenticated;
grant execute on function public.record_studio_tax_rules(uuid, integer, text, boolean, boolean, text, date, text, uuid, text) to service_role;

do $$
declare
  f text;
begin
  if has_table_privilege('anon', 'public.studio_tax_settings', 'select') or has_table_privilege('anon', 'public.studio_tax_services', 'select')
     or has_table_privilege('authenticated', 'public.studio_tax_settings', 'insert') or has_table_privilege('authenticated', 'public.studio_tax_settings', 'update')
     or has_table_privilege('authenticated', 'public.studio_tax_services', 'insert') or has_table_privilege('authenticated', 'public.studio_tax_services', 'update')
     or has_table_privilege('service_role', 'public.studio_tax_settings', 'insert') or has_table_privilege('service_role', 'public.studio_tax_services', 'insert')
     or has_table_privilege('service_role', 'public.studio_tax_settings', 'delete') or has_table_privilege('service_role', 'public.studio_tax_services', 'delete') then
    raise exception '0432: a tax table has a privilege it was not granted' using errcode = '55000';
  end if;
  foreach f in array array[
      'public.set_studio_tax_settings(uuid,integer,text,date,text)',
      'public.record_studio_tax_rules(uuid,integer,text,boolean,boolean,text,date,text,uuid,text)',
      'public.set_studio_tax_service(uuid,uuid,boolean)',
      'public.set_studio_tax_collection(uuid,integer,boolean)',
      'public.studio_tax_active(uuid)',
      'public.studio_tax_current(uuid)',
      'public.payment_refund_sale_tax(uuid,uuid)'] loop
    if has_function_privilege('anon', f, 'execute') then
      raise exception '0432: anon can execute %', f using errcode = '55000';
    end if;
  end loop;
  if has_function_privilege('authenticated', 'public.record_studio_tax_rules(uuid,integer,text,boolean,boolean,text,date,text,uuid,text)', 'execute')
     or has_function_privilege('service_role', 'public.set_studio_tax_collection(uuid,integer,boolean)', 'execute')
     or has_function_privilege('service_role', 'public.set_studio_tax_settings(uuid,integer,text,date,text)', 'execute')
     or has_function_privilege('authenticated', 'public.studio_tax_current(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.studio_tax_active(uuid)', 'execute') then
    raise exception '0432: a command is executable by a role it was not granted to' using errcode = '55000';
  end if;
end;
$$;

commit;
