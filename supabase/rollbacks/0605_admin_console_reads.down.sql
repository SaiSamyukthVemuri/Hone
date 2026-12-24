-- Rollback of 0605. The Admin pages of the application that calls these three commands then say Unknown; nothing else reads them.
begin;
set local lock_timeout = '5s';
drop function public.hone_admin_studio_facts(uuid);
drop function public.hone_admin_held_purchases();
drop function public.hone_admin_subscriptions(uuid);
commit;
