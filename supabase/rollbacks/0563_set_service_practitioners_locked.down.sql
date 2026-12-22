-- Reverts 0563: drops the whole-set eligibility command. 0150's per-practitioner writer is untouched. Deploy the
-- pre-0563 app with it (the app then has no caller of this command).
begin;
set local lock_timeout = '5s';
drop function if exists public.set_service_practitioners_locked(uuid, uuid, uuid, uuid[], uuid[]);
commit;
