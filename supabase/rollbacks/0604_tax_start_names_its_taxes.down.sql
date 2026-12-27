-- Rollback of 0604. Put back the application that does not call these two commands first. The rows stay: each is still a valid
-- tax_start email of 0602, and says whether an owner was told before the renewal.
begin;
set local lock_timeout = '5s';
drop function public.owe_hone_tax_start(uuid,text,timestamptz,text[]);
drop function public.hone_taxes_announced(uuid,timestamptz);
commit;
