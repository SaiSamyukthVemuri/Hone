-- Way back for 0638. The application may stay: receptionists then count as none again. Run it before the way back of 0630.
begin;
set local lock_timeout = '5s';
-- As 0630 made it.
create or replace function public.hone_business_people()
returns table (id uuid, studio_id uuid, person uuid, role text, joined_at timestamptz, last_used_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select p.id, p.studio_id, p.user_id, p.role::text, p.created_at,
    greatest(u.last_sign_in_at, (select max(s.updated_at) from auth.sessions s where s.user_id = p.user_id))
  from public.practitioners p
  join auth.users u on u.id = p.user_id
  where p.active;
$$;
revoke all on function public.hone_business_people() from public, anon, authenticated, service_role;
grant execute on function public.hone_business_people() to service_role;
commit;
