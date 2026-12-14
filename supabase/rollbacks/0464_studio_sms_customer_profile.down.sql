-- 0464 down: refused while any studio holds a customer profile, because the
-- profile id cannot be recovered from Hone once dropped.

begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.studio_sms_customer_profiles) then
    raise exception '0464 down refused: a studio holds a customer profile; export and clear it first' using errcode = '55000';
  end if;
end;
$$;

drop function if exists public.record_studio_sms_customer_profile(uuid, text, text, timestamptz);
drop table if exists public.studio_sms_customer_profiles;

commit;
