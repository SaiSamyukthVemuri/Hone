begin;
set local lock_timeout = '5s';

drop trigger client_consent_signatures_immutable on public.client_consent_signatures;
drop function public.client_consent_signatures_immutable();

commit;
