-- ORDER: apply this BEFORE the application change ships
-- 0636: a studio that Hone suspended or archived does not hold up the emails of other studios.
-- take_refused_text_fallbacks (0623) answers with the earliest visits of all studios, up to a limit. The reminder job skips a
-- closed studio without a claim, so its visits came back on every run and could fill the whole answer.
-- The command is the text of 0623 with one more condition: the studio is not closed (studios.hone_closed_at, 0632).
-- Nothing is lost: a visit that is still ahead is answered again after the studio reopens. No table and no row is changed.
-- Needs 0623 and 0632. Rollback: supabase/rollbacks/0636_closed_studio_refused_texts.down.sql, before the way back of 0632.
-- Proved in tests/db/closed-studio-refused-texts-0636.db.test.ts.
begin;
set local lock_timeout = '5s';

-- What this file expects to find. With anything else it stops before it changes something.
do $$
begin
  if (select md5(prosrc) from pg_catalog.pg_proc where oid = to_regprocedure('public.take_refused_text_fallbacks(integer)')) is distinct from '2334cdf6972882c9516792eeccd35f2b' then
    raise exception '0636: public.take_refused_text_fallbacks(integer) is not the text this file expects to find' using errcode = '23514';
  end if;
  if not exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = to_regclass('public.studios') and a.attname = 'hone_closed_at' and a.attnum > 0 and not a.attisdropped) then
    raise exception '0636: studios.hone_closed_at is missing' using errcode = '23514';
  end if;
end $$;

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
     where s.hone_closed_at is null and (s.confirmation_email_fallback or s.reminder_24h_email_fallback or s.reminder_2h_email_fallback)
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
