-- Reverts 0436: drops the studio identity trigger, its two helpers and the slug shape constraint. No row changes.
begin;
set local lock_timeout = '5s';
drop trigger if exists studios_identity_guard on public.studios;
drop function if exists public.studios_identity_guard();
drop function if exists public.hone_studio_name_is_reserved(text);
drop function if exists public.hone_studio_slug_is_reserved(text);
alter table public.studios drop constraint if exists studios_slug_format_ck;
commit;
