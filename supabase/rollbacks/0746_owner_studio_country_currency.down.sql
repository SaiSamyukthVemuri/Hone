-- Reverses 0746. Removes the two owner commands and their three helpers. Jurisdiction rows and audit rows an owner saved
-- through them stay: they are the studio's recorded country and its history, and the operator commands read them.
begin;
set local lock_timeout = '5s';
drop function public.set_studio_payment_country_as_owner(uuid, text, text, boolean);
drop function public.get_studio_payment_country_display(uuid);
drop function public.studio_country_change_block(uuid);
drop function public.studio_has_configured_prices(uuid);
drop function public.studio_payment_trace(uuid);
commit;
