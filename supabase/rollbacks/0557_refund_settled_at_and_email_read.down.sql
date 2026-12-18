-- Rollback of 0557: drops the email read, the settled_at trigger and the column. The refund email stays off without them.
begin;
set local lock_timeout = '5s';

drop function public.read_payment_refund_ids_for_email(uuid, text[]);
drop function public.read_payment_refund_for_email(uuid, uuid);
drop trigger payment_refunds_settled_at_trg on public.payment_refunds;
drop function public.payment_refunds_settled_at();
alter table public.payment_refunds drop constraint payment_refunds_settled_at_check;
alter table public.payment_refunds drop column settled_at;

commit;
