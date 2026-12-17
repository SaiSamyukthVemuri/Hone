-- Rollback of 0546. Refuses once any rate has been changed through change_studio_tax_rate: putting 0446's lookup back
-- would tax every earlier visit of a changed rate at $0 again, and the version links would be lost. The service tax
-- history is dropped with it: 0446's lookup never reads it.
begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.studio_taxes where replaces_studio_tax_id is not null) then
    raise exception '0546 rollback: a tax rate version exists; refusing' using errcode = '55000';
  end if;
end;
$$;

drop function public.change_studio_tax_rate(uuid, uuid, integer, date, boolean);
drop trigger studio_tax_services_history_trg on public.studio_tax_services;
drop table public.studio_tax_service_history;
drop function public.record_studio_tax_service_history();
drop function public.studio_tax_service_history_guard();

create or replace function public.studio_sale_tax(p_studio_id uuid, p_appointment_id uuid, p_subtotal_cents integer)
returns table (result text, tax_settings_id uuid, tax_date date, service_id uuid, subtotal_cents integer, tax_cents integer,
               studio_tax_id uuid, label text, rate_milli_pct integer, pricing_mode text)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_service uuid;
  v_date date;
  v_settings uuid;
  v_tax_id uuid;
  v_label text;
  v_rate integer;
  v_mode text;
begin
  if p_subtotal_cents is null or p_subtotal_cents < 0 then
    raise exception 'studio_sale_tax: the subtotal is a whole number of cents, zero or more' using errcode = '22023';
  end if;
  select a.service_id, (a.starts_at at time zone st.timezone)::date into v_service, v_date
    from public.appointments a join public.studios st on st.id = a.studio_id
   where a.id = p_appointment_id and a.studio_id = p_studio_id;
  if not found then
    return query select 'not_found'::text, null::uuid, null::date, null::uuid, null::integer, null::integer, null::uuid, null::text, null::integer, null::text;
    return;
  end if;
  if not public.studio_tax_active(p_studio_id) then
    return query select 'off'::text, null::uuid, null::date, null::uuid, null::integer, null::integer, null::uuid, null::text, null::integer, null::text;
    return;
  end if;
  if v_date is null then
    return query select 'timezone_missing'::text, null::uuid, null::date, null::uuid, null::integer, null::integer, null::uuid, null::text, null::integer, null::text;
    return;
  end if;
  if v_service is null or not exists (select 1 from public.studio_tax_services t where t.studio_id = p_studio_id and t.service_id = v_service) then
    return query select 'service_tax_undecided'::text, null::uuid, null::date, null::uuid, null::integer, null::integer, null::uuid, null::text, null::integer, null::text;
    return;
  end if;
  select s.id into v_settings from public.studio_tax_settings s where s.studio_id = p_studio_id order by s.version desc limit 1;
  select x.id, x.label, x.rate_milli_pct, t.pricing_mode into v_tax_id, v_label, v_rate, v_mode
    from public.studio_tax_services t
    join public.studio_taxes x on x.id = t.studio_tax_id and x.studio_id = t.studio_id
   where t.studio_id = p_studio_id and t.service_id = v_service and t.choice = 'named_tax'
     and x.effective_from <= v_date and (x.effective_to is null or x.effective_to >= v_date);
  if v_tax_id is null then
    return query select 'assessed'::text, v_settings, v_date, v_service, p_subtotal_cents, 0, null::uuid, null::text, null::integer, null::text;
    return;
  end if;
  -- Tax is always added on top for the pilot (Sam, 7 Dec); a service still marked "included" is never charged as added.
  if v_mode is distinct from 'exclusive' then
    return query select 'pricing_mode_unsupported'::text, null::uuid, null::date, null::uuid, null::integer, null::integer, null::uuid, null::text, null::integer, null::text;
    return;
  end if;
  -- Half-up on non-negative integers, as lib/billing/tax/engine.ts does.
  return query select 'assessed'::text, v_settings, v_date, v_service, p_subtotal_cents,
    ((p_subtotal_cents::bigint * v_rate + 50000) / 100000)::integer, v_tax_id, v_label, v_rate, v_mode;
end;
$$;

create or replace function public.studio_taxes_guard() returns trigger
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

alter table public.studio_taxes
  drop constraint studio_taxes_replaces_key,
  drop constraint studio_taxes_replaces_not_self_check,
  drop constraint studio_taxes_replaces_fk,
  drop column replaces_studio_tax_id;

commit;
