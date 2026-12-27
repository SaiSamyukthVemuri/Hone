-- Way back for 0603: a late payment is bound to an offered studio again (0481). A purchase that is held stays held.
-- The list of reasons in 0601 has this one too, because a held or released purchase keeps its reason.
begin;
set local lock_timeout = '5s';

do $$
begin
  if (select md5(prosrc) from pg_catalog.pg_proc where oid = to_regprocedure('public.hone_paid_attempt_blocker(text,uuid,text)'))
     is distinct from '101e6cb3eb2664db8016002e33db82e1' then
    raise exception '0603 rollback: hone_paid_attempt_blocker is not the one from 0603' using errcode = '23514';
  end if;
end $$;

create or replace function public.hone_paid_attempt_blocker(p_plan text, p_target uuid, p_country text) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.studio_payment_jurisdictions j where j.studio_id = p_target
                 and (j.payment_country, j.payment_currency) is distinct from (p_country, public.hone_signup_currency(p_country))) then 'studio_currency'
    when (select count(*) from public.practitioners p where p.studio_id = p_target and p.active)
       + (select count(*) from public.pending_invitations i where i.studio_id = p_target and i.status = 'pending'
          and i.role is distinct from 'receptionist' and i.expires_at > now())
       > case p_plan when 'solo' then 1 else 3 end then 'seat_limit'
  end;
$$;

commit;
