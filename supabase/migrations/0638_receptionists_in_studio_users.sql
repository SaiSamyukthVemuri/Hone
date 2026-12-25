-- ORDER: apply this before or after the application change; both versions of the application read the same columns
-- 0638: hone_business_people of 0630 also lists the active receptionists, so that Studio users counts them.
-- A receptionist is a row of studio_receptionists (0216), never of practitioners. Until now Admin showed none.
-- Same name, same columns, same one caller (service_role). It writes no row and changes no table. It still returns no name and no address.
-- Needs 0216 and 0630. Rollback: supabase/rollbacks/0638_receptionists_in_studio_users.down.sql, at any time.
-- Proved in tests/db/receptionists-in-studio-users-0638.db.test.ts.
begin;
set local lock_timeout = '5s';

-- What this file expects to find. With anything else it stops before it changes something.
do $$
declare
  f record;
begin
  if (select md5(prosrc) from pg_catalog.pg_proc where oid = to_regprocedure('public.hone_business_people()')) is distinct from 'f80063b3917e310eca6274bccc3eccb5' then
    raise exception '0638: public.hone_business_people() is not the text this file expects to find' using errcode = '23514';
  end if;
  for f in select 'studio_receptionists.' || c.col as name, c.col from unnest('{active,created_at,id,studio_id,user_id}'::text[]) c(col)
    where not exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = to_regclass('public.studio_receptionists') and a.attname = c.col and a.attnum > 0 and not a.attisdropped) loop
    raise exception '0638: % is missing', f.name using errcode = '23514';
  end loop;
end $$;

create or replace function public.hone_business_people()
returns table (id uuid, studio_id uuid, person uuid, role text, joined_at timestamptz, last_used_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select p.id, p.studio_id, p.user_id, p.role::text, p.created_at,
    greatest(u.last_sign_in_at, (select max(s.updated_at) from auth.sessions s where s.user_id = p.user_id))
  from public.practitioners p
  join auth.users u on u.id = p.user_id
  where p.active
  union all
  select r.id, r.studio_id, r.user_id, 'receptionist', r.created_at,
    greatest(u.last_sign_in_at, (select max(s.updated_at) from auth.sessions s where s.user_id = r.user_id))
  from public.studio_receptionists r
  join auth.users u on u.id = r.user_id
  where r.active;
$$;
revoke all on function public.hone_business_people() from public, anon, authenticated, service_role;
grant execute on function public.hone_business_people() to service_role;

commit;
