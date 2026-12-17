-- Rollback of 0555: drop the expiry-final guard and restore the 0389 my_hone_solo_impact body.

begin;
set local lock_timeout = '5s';

do $$
begin
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
      where p.oid = pg_catalog.to_regprocedure('public.my_hone_solo_impact(uuid)'))
      is distinct from '0f0068644028970c18e1d559edc95f38' then
    raise exception '0555 rollback guard: unexpected public.my_hone_solo_impact body'
      using errcode = 'check_violation';
  end if;
end;
$$;

drop trigger pending_invitations_expiry_final on public.pending_invitations;
drop function public.pending_invitations_expiry_final();

create or replace function public.my_hone_solo_impact(p_studio uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select roster || jsonb_build_object('version', md5(roster::text)) from (
    select jsonb_build_object(
      'owner', keeper.display_name, 'can_confirm', a.user_id = auth.uid(),
      'members', coalesce((
        select jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'role', m.role) order by m.name,m.id)
        from (
          select p.id,p.display_name as name,p.role from public.practitioners p
          where p.studio_id=a.studio_id and p.active and p.id<>keeper.id
          union all
          select r.id,r.display_name,'receptionist' from public.studio_receptionists r
          where r.studio_id=a.studio_id and r.active
        ) m
      ),'[]'::jsonb),
      'invitations',coalesce((select jsonb_agg(i.email order by i.email,i.id)
        from public.pending_invitations i where i.studio_id=a.studio_id and i.status='pending'),'[]'::jsonb)) as roster
    from public.hone_signup_attempts a join public.practitioners keeper
      on keeper.studio_id=a.studio_id and keeper.user_id=a.user_id and keeper.active and keeper.role='owner'
    where a.studio_id=p_studio and a.state='paid' and a.plan='studio' and public.is_studio_owner(p_studio)
  ) current_team;
$$;
revoke all on function public.my_hone_solo_impact(uuid) from public, anon, authenticated, service_role;
grant execute on function public.my_hone_solo_impact(uuid) to authenticated;

do $$
begin
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
      where p.oid = pg_catalog.to_regprocedure('public.my_hone_solo_impact(uuid)'))
      is distinct from 'c1be954a6d716032a2b953b557bbfed5' then
    raise exception '0555 rollback read-back: unexpected public.my_hone_solo_impact body'
      using errcode = 'check_violation';
  end if;
end;
$$;

commit;
