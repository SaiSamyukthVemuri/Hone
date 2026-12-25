-- Way back for 0635. It holds no data, so nothing is lost. Put the older application back first.
begin;
set local lock_timeout = '5s';
drop function public.hone_support_overview(text, integer);
drop function public.hone_texting_records();
drop function public.hone_studio_card_volume(boolean, timestamptz, timestamptz);
commit;
