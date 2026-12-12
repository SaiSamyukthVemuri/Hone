-- Disable the hook in the hosted Auth settings BEFORE running this: an enabled hook whose function is gone
-- fails every account creation.
begin;
set local lock_timeout = '5s';

drop function if exists public.hone_before_user_created(jsonb);
drop table if exists public.auth_signup_policy;
drop function if exists public.auth_signup_policy_audit();

commit;
