-- Rollback for 0748 (EMERGENCY ONLY). Refuses once a receipt was issued: its number and its frozen text exist nowhere else.
-- The earlier application needs nothing removed here, so roll back the application and leave the table in place.
begin;
set local lock_timeout = '5s';

lock table public.payment_receipts in access exclusive mode;
do $$
begin
  if exists (select 1 from public.payment_receipts) then
    raise exception '0748 rollback: receipts were issued; roll back the application instead' using errcode = 'check_violation';
  end if;
end;
$$;

drop function public.list_client_payment_receipts(uuid, uuid, boolean, boolean);
drop function public.issue_client_payment_receipts(uuid, uuid, text[], uuid[], boolean);
drop function public.issue_payment_receipts(uuid, uuid, text[], uuid[], boolean);
drop function public.payment_receipts_issue_core(uuid, uuid, text[], uuid[], boolean);
drop function public.payment_receipt_live(uuid, text, uuid);
drop function public.payment_receipt_snapshot(uuid, text, uuid);
drop table public.payment_receipts;
drop function public.payment_receipts_guard();

commit;
