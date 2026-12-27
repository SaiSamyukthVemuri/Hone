-- ORDER: apply this BEFORE the application change ships
-- Benchmarking starts disabled. The three API functions are the only access paths.
begin;
set local lock_timeout = '5s';

create schema hone_benchmarks;
revoke all on schema hone_benchmarks from public, anon, authenticated, service_role;

create table hone_benchmarks.rollout (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false
);
insert into hone_benchmarks.rollout default values;

create table hone_benchmarks.decisions (
  studio_id uuid not null references public.studios(id) on delete cascade,
  revision integer not null check (revision > 0),
  actor_id uuid not null,
  opted_in boolean not null,
  decided_at timestamptz not null default clock_timestamp(),
  notice_version integer not null check (notice_version = 1),
  primary key (studio_id, revision)
);

create table hone_benchmarks.releases (
  month_start date primary key,
  sealed_at timestamptz not null default clock_timestamp(),
  snapshot jsonb,
  contributors uuid[] not null,
  withdrawn_at timestamptz,
  check (snapshot is null or cardinality(contributors) >= 20)
);

alter table hone_benchmarks.rollout enable row level security;
alter table hone_benchmarks.decisions enable row level security;
alter table hone_benchmarks.releases enable row level security;
revoke all on all tables in schema hone_benchmarks from public, anon, authenticated, service_role;

create function public.set_benchmark_participation(
  p_studio uuid, p_join boolean, p_revision integer, p_notice integer
) returns integer language plpgsql security definer set search_path = '' as $$
declare
  allowed boolean;
  prior hone_benchmarks.decisions%rowtype;
begin
  if auth.uid() is null or not public.is_studio_owner(p_studio) then
    raise insufficient_privilege;
  end if;
  if p_join is null or p_notice is distinct from 1 then
    raise exception 'Invalid benchmark decision' using errcode = '22023';
  end if;
  select enabled into strict allowed from hone_benchmarks.rollout where singleton for update;
  if (p_join and not allowed) or not public.is_studio_owner(p_studio) then
    raise insufficient_privilege;
  end if;
  select * into prior from hone_benchmarks.decisions
    where studio_id = p_studio order by revision desc limit 1;
  if p_revision is distinct from coalesce(prior.revision, 0) then
    raise exception 'Refresh benchmark decision' using errcode = '40001';
  end if;
  if p_join = coalesce(prior.opted_in, false) then return p_revision; end if;

  insert into hone_benchmarks.decisions (studio_id, revision, actor_id, opted_in, notice_version)
    values (p_studio, p_revision + 1, auth.uid(), p_join, p_notice);
  if not p_join then
    update hone_benchmarks.releases
      set withdrawn_at = clock_timestamp(), snapshot = null, contributors = '{}'::uuid[]
      where month_start >= (date_trunc('month', now() at time zone 'UTC') - interval '2 months')::date
        and p_studio = any(contributors) and withdrawn_at is null;
  end if;
  return p_revision + 1;
end $$;

create function public.publish_monthly_benchmarks()
returns text language plpgsql security definer set search_path = '' as $$
declare
  finish timestamp := date_trunc('month', now() at time zone 'UTC');
  first_day date := (finish - interval '1 month')::date;
  allowed boolean;
  published boolean;
begin
  if now() at time zone 'UTC' < finish + interval '48 hours' then return 'waiting'; end if;
  select enabled into strict allowed from hone_benchmarks.rollout where singleton for update;
  if not allowed then return 'disabled'; end if;
  if exists (select 1 from hone_benchmarks.releases where month_start = first_day) then
    return 'sealed';
  end if;

  update hone_benchmarks.releases set contributors = '{}'::uuid[], snapshot = null
    where month_start < first_day and cardinality(contributors) > 0;

  with latest as (
    select distinct on (studio_id) studio_id, opted_in, decided_at
    from hone_benchmarks.decisions order by studio_id, revision desc
  ), eligible as materialized (
    select s.id, first_day::timestamp at time zone s.timezone as starts,
      finish at time zone s.timezone as ends
    from latest d join public.studios s on s.id = d.studio_id
    where d.opted_in and d.decided_at <= (first_day::timestamp at time zone s.timezone)
      and exists (select 1 from public.practitioners p where p.studio_id = s.id and p.active and p.role = 'owner')
  ), rates as (
    select e.id,
      100.0 * count(*) filter (where a.status = 'completed') / count(*) as completed,
      100.0 * count(*) filter (where a.status = 'cancelled') / count(*) as cancelled,
      100.0 * count(*) filter (where a.status = 'no_show') / count(*) as no_show
    from eligible e join public.appointments a
      on a.studio_id = e.id and a.starts_at >= e.starts and a.starts_at < e.ends
    where a.status in ('completed', 'cancelled', 'no_show')
    group by e.id
    having count(*) >= 50 and count(distinct a.client_id) >= 20
  )
  insert into hone_benchmarks.releases(month_start, snapshot, contributors)
  select first_day,
    case when count(*) >= 20 then jsonb_build_object(
      'version', 1, 'month', to_char(first_day, 'YYYY-MM'),
      'completed', 5 * round((percentile_cont(0.5) within group (order by completed))::numeric / 5),
      'cancelled', 5 * round((percentile_cont(0.5) within group (order by cancelled))::numeric / 5),
      'no_show', 5 * round((percentile_cont(0.5) within group (order by no_show))::numeric / 5)
    ) end,
    case when count(*) >= 20 then array_agg(id) else '{}'::uuid[] end
  from rates returning snapshot is not null into published;
  return case when published then 'published' else 'suppressed' end;
end $$;

create function public.read_studio_benchmarks(p_studio uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  zone text;
  finish timestamp;
  first_day date;
  prior hone_benchmarks.decisions%rowtype;
  allowed boolean;
  summary jsonb;
begin
  if auth.uid() is null or not public.is_studio_owner(p_studio) then raise insufficient_privilege; end if;
  select timezone into strict zone from public.studios where id = p_studio;
  finish := date_trunc('month', now() at time zone zone);
  first_day := (finish - interval '1 month')::date;
  select enabled into strict allowed from hone_benchmarks.rollout where singleton;
  select * into prior from hone_benchmarks.decisions
    where studio_id = p_studio order by revision desc limit 1;

  if allowed and prior.opted_in and prior.decided_at <= (first_day::timestamp at time zone zone) then
    select snapshot into summary from hone_benchmarks.releases
      where month_start = first_day and withdrawn_at is null;
  end if;
  return jsonb_build_object(
    'enabled', allowed, 'joined', coalesce(prior.opted_in, false), 'revision', coalesce(prior.revision, 0),
    'month', to_char(first_day, 'YYYY-MM'), 'network', summary,
    'completed', count(*) filter (where status = 'completed'),
    'cancelled', count(*) filter (where status = 'cancelled'),
    'no_show', count(*) filter (where status = 'no_show')
  ) from public.appointments
    where studio_id = p_studio and starts_at >= (first_day::timestamp at time zone zone)
      and starts_at < (finish at time zone zone) and status in ('completed', 'cancelled', 'no_show');
end $$;

revoke execute on function public.set_benchmark_participation(uuid,boolean,integer,integer) from public;
revoke execute on function public.set_benchmark_participation(uuid,boolean,integer,integer) from anon;
revoke execute on function public.set_benchmark_participation(uuid,boolean,integer,integer) from service_role;
grant execute on function public.set_benchmark_participation(uuid,boolean,integer,integer) to authenticated;
revoke execute on function public.read_studio_benchmarks(uuid) from public;
revoke execute on function public.read_studio_benchmarks(uuid) from anon;
revoke execute on function public.read_studio_benchmarks(uuid) from service_role;
grant execute on function public.read_studio_benchmarks(uuid) to authenticated;
revoke execute on function public.publish_monthly_benchmarks() from public;
revoke execute on function public.publish_monthly_benchmarks() from anon;
revoke execute on function public.publish_monthly_benchmarks() from authenticated;
grant execute on function public.publish_monthly_benchmarks() to service_role;
commit;
