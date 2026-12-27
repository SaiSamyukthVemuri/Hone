-- Rollback of 0606. Refuses while a request exists: what Hone asked for and opened is a record the owner may read.
begin;
set local lock_timeout = '5s';
-- A request that is being written right now is waited for, so the check below sees it.
lock table public.hone_support_sessions, public.hone_support_views in access exclusive mode;
do $$
begin
  if exists (select 1 from public.hone_support_sessions) then
    raise exception '0606 down: support requests exist' using errcode = '23514';
  end if;
end $$;
drop function public.my_support_notice(uuid);
drop function public.my_support_sessions(uuid, timestamptz);
drop function public.hone_support_history(uuid, timestamptz);
drop function public.open_support_part(uuid, uuid, text, uuid, text);
drop function public.stop_my_support_access(uuid, uuid);
drop function public.answer_support_request(uuid, uuid, boolean);
drop function public.stop_support_access(uuid, uuid, uuid, text);
drop function public.request_support_access(uuid, text, text[], integer, uuid, text);
drop function public.hone_support_owner_audit(uuid, uuid, text);
drop function public.hone_support_my_email();
drop function public.hone_support_state(public.hone_support_sessions);
drop table public.hone_support_views;
drop table public.hone_support_sessions;
drop function public.hone_support_views_guard();
drop function public.hone_support_sessions_guard();
commit;
