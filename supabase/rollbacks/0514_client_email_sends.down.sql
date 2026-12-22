-- Rollback of 0514 (HON-285). Refuses while any studio has the declined-fee-charge email switched on, then drops the claim
-- functions, the claim table, the switch guard and the switch column. Writes no data. Dropping the table forgets which client
-- emails were already sent, so re-applying 0514 later could send a declined-charge email again for a decline it already covered.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.client_email_sends') is null then
    raise exception '0514 rollback: 0514 is not applied; refusing' using errcode = '55000';
  end if;
  if exists (select 1 from public.studios where send_card_declined_email) then
    raise exception '0514 rollback: a studio has send_card_declined_email on; turn it off first' using errcode = '55000';
  end if;
end;
$$;

drop function public.record_client_email_result(uuid, text, text, boolean);
drop function public.claim_client_email_send(uuid, text, text, text, integer);
drop table public.client_email_sends;
drop trigger studios_guard_send_card_declined_email on public.studios;
drop function public.guard_send_card_declined_email();
alter table public.studios drop column send_card_declined_email;

commit;
