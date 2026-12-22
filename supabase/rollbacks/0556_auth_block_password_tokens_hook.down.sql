-- Rollback for 0556. Unregister the Custom Access Token hook in the auth config FIRST: a registered hook whose function is
-- missing fails every token GoTrue issues.
begin;
set local lock_timeout = '5s';
drop function if exists public.custom_access_token_hook(jsonb);
commit;
