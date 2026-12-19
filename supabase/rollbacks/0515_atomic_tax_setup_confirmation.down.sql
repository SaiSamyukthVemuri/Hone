-- Reverses 0515. Removes the one-step setup confirmation. Settings versions and service choices it wrote stay: they
-- are the studio's tax history, and the 0442 and 0498 commands read and change them.
begin;
set local lock_timeout = '5s';
drop function public.confirm_studio_tax_setup(uuid, integer, jsonb, text, boolean);
commit;
