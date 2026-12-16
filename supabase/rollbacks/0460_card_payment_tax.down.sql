-- Rollback of 0460. Taxed attempts already written stay valid under 0432's checks and keep their tax lines; while tax
-- is on and this command is missing, the app refuses to prepare a card payment rather than charge without tax.
begin;
set local lock_timeout = '5s';

drop function public.create_taxed_session_charge_attempt(uuid, uuid, uuid, uuid, uuid, integer, text, uuid, uuid, text, text, text, boolean, text);
drop function public.appointment_sale_tax_rate(uuid, uuid);

commit;
