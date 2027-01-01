-- Throwaway Postgres fixture for the Books migrations.
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as
$$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
grant usage on schema public to anon, authenticated;

create table public.studios (id uuid primary key default gen_random_uuid(), name text not null, timezone text not null default 'America/Toronto', created_at timestamptz not null default now());
create table public.practitioners (
  id uuid primary key default gen_random_uuid(),
  studio_id uuid not null references public.studios (id),
  user_id uuid not null,
  role text not null check (role in ('owner', 'practitioner', 'receptionist')),
  active boolean not null default true,
  constraint practitioners_id_studio_id_unique unique (id, studio_id)
);
-- 0570 checks the reversing actor as the caller, under 0001's roster policy and 0178's read grant.
create function public.is_studio_member(target_studio_id uuid)
returns boolean language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select exists (select 1 from public.practitioners where studio_id = target_studio_id
                 and user_id = auth.uid() and active);
$$;
revoke all on function public.is_studio_member(uuid) from public;
grant execute on function public.is_studio_member(uuid) to authenticated;
alter table public.practitioners enable row level security;
grant select on table public.practitioners to authenticated;
create policy "practitioners: members read" on public.practitioners for select to authenticated
  using (public.is_studio_member(studio_id));

create or replace function public.is_studio_owner(target_studio_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.practitioners where studio_id = target_studio_id
                 and user_id = auth.uid() and active = true and role = 'owner');
$$;
revoke all on function public.is_studio_owner(uuid) from public;
grant execute on function public.is_studio_owner(uuid) to authenticated;

-- Both 0446 history commands declare this row type. Books tests never
-- execute a jurisdiction initialization against the partial test schema.
create table public.studio_payment_jurisdictions (
  studio_id uuid primary key references public.studios(id),
  payment_country text not null,
  payment_currency text not null
);
