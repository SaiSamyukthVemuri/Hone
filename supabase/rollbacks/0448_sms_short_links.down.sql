-- DOWN for 0448 SMS short links. Texts already sent with a short link stop resolving (the neutral page), so roll back only after the app
-- has gone back to long links. Drops the two commands, then the table.
begin;
set local lock_timeout = '5s';

drop function if exists public.resolve_sms_short_link(text);
drop function if exists public.issue_sms_short_link(text, uuid, text, timestamptz, text, text);
drop table if exists public.sms_short_links;

commit;
