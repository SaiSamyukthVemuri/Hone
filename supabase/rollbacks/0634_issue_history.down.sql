-- Way back for 0634. It stops while the table holds history, because that exists nowhere else. Save it first.
begin;
set local lock_timeout = '5s';
do $$
begin
  if exists (select 1 from public.hone_issue_actions) then raise exception 'save the history of resolved issues first'; end if;
end $$;
drop function public.reopen_hone_issue(uuid, text, uuid, text);
drop function public.resolve_hone_issue(text, uuid[], text, uuid, text);
drop table public.hone_issue_actions;
drop function public.hone_issue_actions_stay();
commit;
