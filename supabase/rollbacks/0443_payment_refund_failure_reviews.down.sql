begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.payment_refund_failure_reviews) then
    raise exception '0443 rollback: an owner has marked a failed refund reviewed; refusing' using errcode = '55000';
  end if;
end;
$$;

drop function public.get_payment_refund_failure_reviews(uuid, uuid[]);
drop function public.mark_payment_refund_reviewed(uuid, uuid);
drop table public.payment_refund_failure_reviews;
drop function public.payment_refund_failure_reviews_guard();

commit;
