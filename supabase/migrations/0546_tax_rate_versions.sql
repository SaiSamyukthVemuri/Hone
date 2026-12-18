-- D-4 (HON-137 "a rate change creates a new version"): a visit is taxed at the version of its service's tax that was in
-- effect on its visit date, even when it is billed, settled or charged after the rate changed.
--   - studio_taxes.replaces_studio_tax_id links a rate to the one it replaces. It is set once, when the new rate is
--     created by change_studio_tax_rate, and never edited (studio_taxes_guard). One rate is replaced at most once.
--   - change_studio_tax_rate (owner only) ends the current rate the day before the new start date, creates the new rate
--     under the same name as a version of it, and moves every service using the old rate to the new one, in one command.
--   - studio_sale_tax walks from the service's tax back through its earlier versions to the one in effect on the tax
--     date. Every caller (bills, settlements, card payments, the checkout rate) goes through it.
--   - The link is NO ACTION: a studio's erasure removes every version in one statement, and withdrawing a rate that a
--     later version replaces is refused rather than removing that version with it.
--   - studio_tax_service_history records, from 0546 on, each named tax a service is given and each time it is marked
--     Not taxed (backfilled with today's choices). An owner who stops a tax and creates a replacement by hand (Sam, 17 Dec) gets the same result as a
--     rate change: a visit from before the service's current tax started is taxed at the one tax this service was
--     given that was in effect on the visit date.
--   - A service given a rate that a scheduled change has already replaced follows that change: the lookup starts from
--     the latest version of the tax it was given, never only from the version it names.
--   - A service recorded as Not taxed at some point cannot have its visit-date tax established from the history, so a
--     visit that would be taxed from the history is refused ('tax_history_unknown') rather than charged.
--   - Never a silent zero (Sam, 17 Dec): when a visit predates the service's current tax, a studio tax was in effect on
--     the visit date, and the history does not name exactly one tax this service had then, the result is
--     'tax_history_unknown'. Every writer already refuses any result other than 'off' or 'assessed' and writes nothing.
--   - Unchanged from 0446: an exempt service, a visit after the service's tax ended, a visit before the studio had any
--     tax in effect, and a visit inside the service's current tax. Recorded sales, tax lines and refunds are never
--     touched.
-- Nothing is activated: the studio_taxes rollout stays as it is. Prepared and HELD for Sam's review; not applied hosted.
-- ORDER: apply this BEFORE the application change ships (the Change rate form calls change_studio_tax_rate).
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.studio_taxes') is null or to_regclass('public.studio_tax_services') is null
     or to_regprocedure('public.studio_sale_tax(uuid,uuid,integer)') is null
     or to_regprocedure('public.studio_taxes_guard()') is null then
    raise exception '0546: an object this migration builds on is missing (apply 0442 and 0446 first)' using errcode = 'check_violation';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.studio_sale_tax(uuid,uuid,integer)')) is distinct from 'e7337e71c4dc5c314b665dc73253ba27' then
    raise exception '0546: public.studio_sale_tax(uuid,uuid,integer) is not the body this migration was written against; re-derive it' using errcode = 'check_violation';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.studio_taxes_guard()')) is distinct from '6b192462a7f685b69e4bf9de3e013766' then
    raise exception '0546: public.studio_taxes_guard() is not the body this migration was written against; re-derive it' using errcode = 'check_violation';
  end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'studio_taxes' and column_name = 'replaces_studio_tax_id')
     or to_regprocedure('public.change_studio_tax_rate(uuid,uuid,integer,date,boolean)') is not null
     or to_regclass('public.studio_tax_service_history') is not null then
    raise exception '0546: already applied' using errcode = 'check_violation';
  end if;
end;
$$;

alter table public.studio_taxes
  add column replaces_studio_tax_id uuid,
  add constraint studio_taxes_replaces_fk foreign key (replaces_studio_tax_id, studio_id)
    references public.studio_taxes (id, studio_id) on delete no action,
  add constraint studio_taxes_replaces_not_self_check check (replaces_studio_tax_id is distinct from id),
  add constraint studio_taxes_replaces_key unique (replaces_studio_tax_id);

create table public.studio_tax_service_history (
  id             bigint generated always as identity primary key,
  studio_id      uuid not null references public.studios (id) on delete cascade,
  service_id     uuid not null,
  choice         text not null check (choice in ('exempt', 'named_tax')),
  studio_tax_id  uuid,
  recorded_at    timestamptz not null default now(),
  constraint studio_tax_service_history_choice_shape_check check ((choice = 'named_tax') = (studio_tax_id is not null)),
  constraint studio_tax_service_history_service_fk foreign key (service_id, studio_id)
    references public.services (id, studio_id) on delete cascade,
  constraint studio_tax_service_history_tax_fk foreign key (studio_tax_id, studio_id)
    references public.studio_taxes (id, studio_id) on delete cascade
);
create index studio_tax_service_history_service_idx on public.studio_tax_service_history (studio_id, service_id);
alter table public.studio_tax_service_history enable row level security;
revoke all on public.studio_tax_service_history from public, anon, authenticated, service_role;

create function public.studio_tax_service_history_guard() returns trigger
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $$
begin
  raise exception 'studio_tax_service_history: history is never edited' using errcode = '23514';
end;
$$;
create trigger studio_tax_service_history_guard_trg before update on public.studio_tax_service_history
  for each row execute function public.studio_tax_service_history_guard();

create function public.record_studio_tax_service_history() returns trigger
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'UPDATE' and old.choice = new.choice and old.studio_tax_id is not distinct from new.studio_tax_id then
    return null;
  end if;
  insert into public.studio_tax_service_history (studio_id, service_id, choice, studio_tax_id)
  values (new.studio_id, new.service_id, new.choice, case when new.choice = 'named_tax' then new.studio_tax_id end);
  return null;
end;
$$;
create trigger studio_tax_services_history_trg after insert or update on public.studio_tax_services
  for each row execute function public.record_studio_tax_service_history();

insert into public.studio_tax_service_history (studio_id, service_id, choice, studio_tax_id, recorded_at)
select t.studio_id, t.service_id, t.choice, case when t.choice = 'named_tax' then t.studio_tax_id end, t.set_at
  from public.studio_tax_services t;

revoke all privileges on function public.studio_tax_service_history_guard() from public, anon, authenticated, service_role;
revoke all privileges on function public.record_studio_tax_service_history() from public, anon, authenticated, service_role;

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
         new.rate_confirmed_by_practitioner_id, new.rate_confirmed_at, new.replaces_studio_tax_id)
        is distinct from (old.id, old.studio_id, old.label, old.rate_milli_pct, old.effective_from, old.created_by_practitioner_id, old.created_at,
         old.rate_confirmed_by_practitioner_id, old.rate_confirmed_at, old.replaces_studio_tax_id) then
    raise exception 'studio_taxes: a tax is never edited; only its end date is set, once' using errcode = '23514';
  end if;
  new.ended_at := now();
  return new;
end;
$$;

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
  v_current uuid;
  v_head uuid;
  v_first date;
  v_found integer;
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
  select t.studio_tax_id, t.pricing_mode into v_current, v_mode
    from public.studio_tax_services t
   where t.studio_id = p_studio_id and t.service_id = v_service and t.choice = 'named_tax';
  if v_current is not null then
    -- A service given a rate that a scheduled change already replaced starts from the latest version of that tax.
    with recursive later as (
      select x.id, 0 as depth from public.studio_taxes x where x.id = v_current and x.studio_id = p_studio_id
      union all
      select n.id, l.depth + 1
        from later l
        join public.studio_taxes n on n.replaces_studio_tax_id = l.id and n.studio_id = p_studio_id
       where l.depth < 1000
    )
    select l.id into v_head from later l order by l.depth desc limit 1;
    -- 0546: the service's tax, or the earlier version of it in effect on the tax date (HON-137: a rate change is a new
    -- version). A tax with no earlier version is the only row, so the result is exactly 0446's.
    with recursive versions as (
      select x.id, x.label, x.rate_milli_pct, x.effective_from, x.effective_to, x.replaces_studio_tax_id, 0 as depth
        from public.studio_taxes x
       where x.id = v_head and x.studio_id = p_studio_id
      union all
      select p.id, p.label, p.rate_milli_pct, p.effective_from, p.effective_to, p.replaces_studio_tax_id, v.depth + 1
        from versions v
        join public.studio_taxes p on p.id = v.replaces_studio_tax_id and p.studio_id = p_studio_id
       where v.depth < 1000
    )
    select (array_agg(v.id order by v.depth) filter (where v.effective_from <= v_date and (v.effective_to is null or v.effective_to >= v_date)))[1],
           min(v.effective_from)
      into v_tax_id, v_first
      from versions v;
    -- Constraint (Sam, 17 Dec): a visit from before the service's current tax started is taxed from the service's
    -- recorded history, or refused; never assessed at $0 while a studio tax was in effect on its date.
    if v_tax_id is null and v_date < v_first then
      with recursive given as (
        select x.id, 0 as depth
          from public.studio_tax_service_history h
          join public.studio_taxes x on x.id = h.studio_tax_id and x.studio_id = h.studio_id
         where h.studio_id = p_studio_id and h.service_id = v_service
        union all
        select n.id, g.depth + 1
          from given g
          join public.studio_taxes n on n.replaces_studio_tax_id = g.id and n.studio_id = p_studio_id
         where g.depth < 1000
      ), versions as (
        select x.id, x.effective_from, x.effective_to, x.replaces_studio_tax_id, 0 as depth
          from given g
          join public.studio_taxes x on x.id = g.id
        union all
        select p.id, p.effective_from, p.effective_to, p.replaces_studio_tax_id, v.depth + 1
          from versions v
          join public.studio_taxes p on p.id = v.replaces_studio_tax_id and p.studio_id = p_studio_id
         where v.depth < 1000
      )
      select count(distinct v.id), min(v.id::text)::uuid into v_found, v_tax_id
        from versions v
       where v.effective_from <= v_date and (v.effective_to is null or v.effective_to >= v_date);
      -- An exempt period in the history means the service's choice on the visit date cannot be established.
      if v_found > 1
         or (v_found = 1 and exists (select 1 from public.studio_tax_service_history h
                                      where h.studio_id = p_studio_id and h.service_id = v_service and h.choice = 'exempt'))
         or (v_found = 0 and exists (
           select 1 from public.studio_taxes x
            where x.studio_id = p_studio_id and x.effective_from <= v_date and (x.effective_to is null or x.effective_to >= v_date))) then
        return query select 'tax_history_unknown'::text, null::uuid, null::date, null::uuid, null::integer, null::integer, null::uuid, null::text, null::integer, null::text;
        return;
      end if;
    end if;
    if v_tax_id is not null then
      select x.label, x.rate_milli_pct into v_label, v_rate from public.studio_taxes x where x.id = v_tax_id;
    end if;
  end if;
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

-- Results: 'changed' with the new rate's id; 'not_owner'; 'not_confirmed' (the owner did not confirm the new rate);
-- 'invalid_input' (a rate outside 0.001% to 30%, no start date, or a start on or before the current rate's start);
-- 'not_found' (no such rate in this studio); 'already_ended' (the rate has an end date; add a new rate instead).
-- Nothing is written unless the result is 'changed'.
create function public.change_studio_tax_rate(
  p_studio_id uuid, p_studio_tax_id uuid, p_rate_milli_pct integer, p_effective_from date, p_rate_confirmed boolean
)
returns table (result text, studio_tax_id uuid)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
  v_old public.studio_taxes%rowtype;
  v_id uuid;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::uuid; return;
  end if;
  if p_rate_confirmed is not true then
    return query select 'not_confirmed'::text, null::uuid; return;
  end if;
  if p_rate_milli_pct is null or p_rate_milli_pct not between 1 and 30000 or p_effective_from is null then
    return query select 'invalid_input'::text, null::uuid; return;
  end if;
  select * into v_old from public.studio_taxes x where x.id = p_studio_tax_id and x.studio_id = p_studio_id for update;
  if v_old.id is null then
    return query select 'not_found'::text, null::uuid; return;
  end if;
  if v_old.effective_to is not null then
    return query select 'already_ended'::text, null::uuid; return;
  end if;
  if p_effective_from <= v_old.effective_from then
    return query select 'invalid_input'::text, null::uuid; return;
  end if;
  update public.studio_taxes set effective_to = p_effective_from - 1, ended_by_practitioner_id = actor, ended_at = now()
   where id = v_old.id;
  insert into public.studio_taxes (studio_id, label, rate_milli_pct, effective_from, created_by_practitioner_id,
      rate_confirmed_by_practitioner_id, rate_confirmed_at, replaces_studio_tax_id)
  values (p_studio_id, v_old.label, p_rate_milli_pct, p_effective_from, actor, actor, now(), v_old.id)
  returning id into v_id;
  update public.studio_tax_services t
     set studio_tax_id = v_id, set_by_practitioner_id = actor, set_at = now()
   where t.studio_id = p_studio_id and t.studio_tax_id = v_old.id and t.choice = 'named_tax';
  return query select 'changed'::text, v_id;
end;
$$;

revoke all privileges on function public.change_studio_tax_rate(uuid, uuid, integer, date, boolean) from public, anon, authenticated, service_role;
grant execute on function public.change_studio_tax_rate(uuid, uuid, integer, date, boolean) to authenticated;
comment on function public.change_studio_tax_rate(uuid, uuid, integer, date, boolean) is
  '0546. Owner only: a new rate for a tax from a start date, as a version of it; earlier visits keep the earlier rate.';

commit;
