-- Reverses 0623. Put the application back first: its reminder job calls this command.
begin;
set local lock_timeout = '5s';
drop function if exists public.take_refused_text_fallbacks(integer);
commit;
