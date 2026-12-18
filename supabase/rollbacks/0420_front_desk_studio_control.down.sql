-- 0420 DOWN: remove admin_set_studio_front_desk and put back the 0390 receptionist-invitation guard, byte for byte. It writes no row and changes
-- no studio: every listing, seat grant, invitation and receptionist row 0420's command made stays as it is, and the audit rows it wrote are kept.
-- The 0362 and 0390 commands it reused are untouched, and the 0390 trigger keeps pointing at the restored function.
-- REFUSES (55000, changing nothing) unless the function 0420 created is present and the guard is exactly 0420's body (md5).
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.admin_set_studio_front_desk(uuid,boolean,integer,uuid,text)') is null then
    raise exception '0420 down: admin_set_studio_front_desk is not present; refusing' using errcode = '55000';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.pending_invitations_front_desk_guard()'))
     is distinct from '19494cb549266adfa8d7d273f45d7154' then
    raise exception '0420 down: pending_invitations_front_desk_guard is not the 0420 body; refusing' using errcode = '55000';
  end if;
end;
$$;

-- The 0390 body, byte for byte (its md5 is checked below).
create or replace function public.pending_invitations_front_desk_guard()
returns trigger
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_claim text;
begin
  if new.role = 'receptionist' and new.status = 'pending'
     and (tg_op = 'INSERT'
          or old.role is distinct from 'receptionist'
          or old.status is distinct from 'pending'
          or old.studio_id is distinct from new.studio_id) then
    v_claim := public.front_desk_seat_claim(new.studio_id, null, new.id);
    if v_claim = 'front_desk_off' then
      raise exception 'front_desk_not_enabled' using errcode = 'P0001';
    elsif v_claim = 'seat_limit' then
      raise exception 'front_desk_seat_limit_reached' using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;
revoke all privileges on function public.pending_invitations_front_desk_guard() from public, anon, authenticated, service_role;

drop function public.admin_set_studio_front_desk(uuid, boolean, integer, uuid, text);

do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.pending_invitations_front_desk_guard()'))
     is distinct from 'aeb1bd787b424712cbde73f83c87cff4' then
    raise exception '0420 down self-check: pending_invitations_front_desk_guard is not the 0390 body' using errcode = 'check_violation';
  end if;
end;
$$;

commit;
