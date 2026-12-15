-- 0441 (HON-169, launch readiness B5). pending_invitations: an accepted or revoked invitation keeps its
-- status. The owner may update invitations under RLS, so without this an owner could reopen a revoked
-- invitation. pending -> accepted and pending -> revoked are unchanged, as is a same-status rewrite
-- (accepted_at is not frozen: test seeds and the 0141/0218 paths re-stamp it). This table has no declined
-- state. EXISTING ROWS: a trigger judges only future updates, so no existing row can violate it.

begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.pending_invitations') is null then
    raise exception '0441: the table this migration guards is missing' using errcode = 'check_violation';
  end if;
  if to_regprocedure('public.pending_invitations_final_status_guard()') is not null then
    raise exception '0441: the guard this migration creates already exists' using errcode = 'check_violation';
  end if;
end;
$$;

create function public.pending_invitations_final_status_guard() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp
as $$
begin
  if old.status in ('accepted', 'revoked') and new.status is distinct from old.status then
    raise exception 'pending_invitations: the invitation is already %, which is final', old.status
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all privileges on function public.pending_invitations_final_status_guard() from public, anon, authenticated, service_role;
create trigger pending_invitations_final_status_guard before update on public.pending_invitations
  for each row execute function public.pending_invitations_final_status_guard();

commit;
