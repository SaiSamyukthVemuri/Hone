-- Way back for 0631, at any time. Only sample rows are lost, and the load command makes them again.
begin;
set local lock_timeout = '5s';
drop function public.remove_hone_sample();
drop function public.keep_hone_sample_review(text, text, jsonb);
drop function public.load_hone_sample(jsonb);
drop table public.hone_sample_rows;
commit;
