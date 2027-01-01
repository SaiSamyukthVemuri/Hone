begin;
set local lock_timeout = '5s';
drop function if exists public.portal_edit_profile(uuid,uuid,uuid,jsonb,jsonb);
do $$
begin
  if to_regclass('public.client_profile_changes') is not null
     and exists (select 1 from public.client_profile_changes) then
    raise exception 'client_profile_changes holds audit rows; keep the table and roll forward instead';
  end if;
end;
$$;
drop table if exists public.client_profile_changes;
commit;
