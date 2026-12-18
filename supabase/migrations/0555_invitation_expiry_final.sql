-- ORDER: apply this BEFORE the application change ships
-- 0555 (HON-300). An expired team invitation stays expired, and the solo-downgrade impact lists only the invitations it counts.
-- ORDER: apply after 0447 (invitation expiry) and 0481 (seat counts skip expired invitations); before #2185 and #2186 merge.
-- Since 0481 an invitation past expires_at holds no seat, but the 0388 and 0390 seat triggers run only when status, role or
-- studio_id change. An owner may update invitations under RLS, so moving an expired row's expires_at forward would take a seat
-- back with no recount. That is refused for every caller: a re-invite after expiry is a new row, which the insert seat trigger
-- counts. Extending an invitation that is still open stays allowed (it already holds its seat).
-- my_hone_solo_impact listed every pending invitation while the counts beside it skip expired ones; it now lists the same set.
-- EXISTING ROWS: the trigger judges only future updates.

begin;
set local lock_timeout = '5s';

do $$
begin
  if not exists (select 1 from pg_catalog.pg_attribute
      where attrelid = 'public.pending_invitations'::regclass and attname = 'expires_at'
        and atttypid = 'pg_catalog.timestamptz'::regtype and attnotnull and not attisdropped) then
    raise exception '0555: the 0447 invitation expiry column is required' using errcode = 'check_violation';
  end if;
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
      where p.oid = pg_catalog.to_regprocedure('public.front_desk_seat_claim(uuid,uuid,uuid)'))
      is distinct from '6c979a43cf0571b1c6ffc99141fc6b06' then
    raise exception '0555: 0481 must be applied first' using errcode = 'check_violation';
  end if;
  if pg_catalog.to_regprocedure('public.pending_invitations_expiry_final()') is not null then
    raise exception '0555: the guard this migration creates already exists' using errcode = 'check_violation';
  end if;
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
      where p.oid = pg_catalog.to_regprocedure('public.my_hone_solo_impact(uuid)'))
      is distinct from 'c1be954a6d716032a2b953b557bbfed5' then
    raise exception '0555 apply guard: unexpected public.my_hone_solo_impact body'
      using errcode = 'check_violation';
  end if;
end;
$$;

create function public.pending_invitations_expiry_final() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp
as $$
begin
  if old.status = 'pending' and old.expires_at <= now() and new.expires_at is distinct from old.expires_at then
    raise exception 'pending_invitations: the invitation has already expired; invite again instead'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all privileges on function public.pending_invitations_expiry_final() from public, anon, authenticated, service_role;
create trigger pending_invitations_expiry_final
  before update of expires_at on public.pending_invitations
  for each row execute function public.pending_invitations_expiry_final();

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
        from public.pending_invitations i where i.studio_id=a.studio_id and i.status='pending' and i.expires_at > now()),'[]'::jsonb)) as roster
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
      is distinct from '0f0068644028970c18e1d559edc95f38' then
    raise exception '0555 apply read-back: unexpected public.my_hone_solo_impact body'
      using errcode = 'check_violation';
  end if;
end;
$$;

commit;
