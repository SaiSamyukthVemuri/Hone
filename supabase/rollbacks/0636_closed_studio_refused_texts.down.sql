-- Way back for 0636: the text of 0623 again. It holds no data, so nothing is lost. Run it before the way back of 0632.
begin;
set local lock_timeout = '5s';
create or replace function public.take_refused_text_fallbacks(p_limit integer) returns table (appointment_id uuid)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  r record;
begin
  for r in
    select a.id, a.starts_at, m.purpose
      from public.studios s
      join public.appointments a on a.studio_id = s.id and a.status = 'confirmed' and a.starts_at > now()
      cross join lateral (
        select distinct on (x.purpose) x.purpose, x.status, x.provider_error_code
          from public.sms_outbound_messages x
         where x.studio_id = a.studio_id and x.appointment_id = a.id
         order by x.purpose, x.created_at desc, x.id desc
      ) m
     where (s.confirmation_email_fallback or s.reminder_24h_email_fallback or s.reminder_2h_email_fallback)
       and m.status in ('refused', 'undelivered', 'failed')
       and m.provider_error_code in (21211, 21614, 21635, 30005, 30006)
       and case m.purpose
             when 'appointment_confirmation' then s.confirmation_email_fallback and a.confirmation_sent_at is null and a.confirmation_send_attempts < 3
             when 'appointment_reminder_24h' then s.reminder_24h_email_fallback and a.reminder_24h_sent_at is null
                  and (a.sms_reminder_24h_sent_at is not null or a.sms_reminder_24h_send_attempts > 0)
                  and a.sms_reminder_24h_fallback_starts_at is distinct from a.starts_at
             when 'appointment_reminder_2h' then s.reminder_2h_email_fallback and a.reminder_2h_sent_at is null
                  and (a.sms_reminder_2h_sent_at is not null or a.sms_reminder_2h_send_attempts > 0)
                  and a.sms_reminder_2h_fallback_starts_at is distinct from a.starts_at
             else false end
     order by a.starts_at, a.id
     limit least(greatest(coalesce(p_limit, 0), 0), 500)
  loop
    if r.purpose = 'appointment_confirmation' then
      appointment_id := r.id;
      return next;
    else
      perform public.mark_reminder_email_fallback_due(r.id, case r.purpose when 'appointment_reminder_24h' then '24h' else '2h' end, r.starts_at);
    end if;
  end loop;
end;
$$;
revoke all privileges on function public.take_refused_text_fallbacks(integer) from public, anon, authenticated, service_role;
grant execute on function public.take_refused_text_fallbacks(integer) to service_role;
commit;
