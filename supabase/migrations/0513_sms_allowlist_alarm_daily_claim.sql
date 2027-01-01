-- 0513. HON-93: one allowlist alarm per studio per UTC day, claimed atomically.
-- ORDER: apply this BEFORE the application change ships
begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (
    select 1
      from public.ops_alerts a
     where a.event = 'sms_active_studio_not_allowlisted'
     group by a.safe_details->>'studio_id', (a.created_at at time zone 'UTC')::date
    having count(*) > 1
  ) then
    raise exception '0513: duplicate allowlist alarms for one studio on one UTC day already exist; resolve them before applying' using errcode = '23505';
  end if;
end;
$$;

create unique index ops_alerts_sms_allowlist_alarm_daily_claim
  on public.ops_alerts ((safe_details->>'studio_id'), ((created_at at time zone 'UTC')::date))
  where event = 'sms_active_studio_not_allowlisted';

comment on index public.ops_alerts_sms_allowlist_alarm_daily_claim is
  '0513 HON-93: the first allowlist alarm for a studio on a UTC day wins; a later insert gets 23505 and sends no email.';

commit;
