-- Revert the application first. Existing income, voids and audit records remain intact.
begin;
set local lock_timeout = '5s';
drop function public.correct_practice_income(uuid,uuid,uuid,jsonb,jsonb);
commit;
