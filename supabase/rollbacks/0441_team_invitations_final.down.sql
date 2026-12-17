begin;
set local lock_timeout = '5s';

drop trigger pending_invitations_final_status_guard on public.pending_invitations;
drop function public.pending_invitations_final_status_guard();

commit;
