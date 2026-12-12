-- 0428 DOWN: remove waitlist text re-consent. IDEMPOTENT.
--
-- PRECONDITION. The application reads a missing 0428 as "no choice recorded" and texts (deploy-first: the app may ship before 0428).
-- So after this rollback a client who chose email only is texted again by any studio that can send. This file therefore REFUSES (55000)
-- while any entry's latest choice is email only for a studio that is not paused. Pause each studio it names first (set_studio_sms_pause:
-- it stops all of that studio's texts), then run this again. The studio's waitlist text setting does not count: its owner can turn it on.
--
-- AFTER THIS ROLLBACK the recorded choices are DROPPED with their table, and re-applying 0428 does not bring them back. Resuming a studio
-- that was paused for this texts its email-only clients again: export the choices first and act on them before resuming. A texts choice
-- changes no delivery (it lifts no STOP and adds no consent), so its loss changes no text. Nothing in the STOP ledger, the consent ledger
-- or any client or entry row is touched.
begin;
set local lock_timeout = '5s';

do $down$
declare
  v_studios uuid[];
begin
  if pg_catalog.to_regclass('public.waitlist_sms_reconsent_events') is null then
    return;
  end if;
  -- Constraint: no new choice and no resume may land between this check and the drop below.
  lock table public.waitlist_sms_reconsent_events in access exclusive mode;
  lock table public.studio_sms_pause_events in share mode;
  select pg_catalog.array_agg(distinct l.studio_id order by l.studio_id) into v_studios
    from (select distinct on (r.studio_id, r.entry_id) r.studio_id, r.choice
            from public.waitlist_sms_reconsent_events r
           order by r.studio_id, r.entry_id, r.verified_at desc, r.id desc) l
   where l.choice = 'email_only'
     and not public.studio_sms_paused(l.studio_id);
  if v_studios is not null then
    raise exception using
      errcode = '55000',
      message = '0428 down refused: clients chose email only at studios that are not paused, and they would be texted again',
      detail = 'studios: ' || pg_catalog.array_to_string(v_studios, ', '),
      hint = 'Pause each studio with set_studio_sms_pause, export the choices, then run this rollback again.';
  end if;
end
$down$;

drop function if exists public.waitlist_start_reply_entries(text, text);
drop function if exists public.record_waitlist_sms_email_only(uuid, uuid, text, jsonb, text[], text, bytea, text, text);
drop function if exists public.record_waitlist_sms_reconsent(uuid, uuid, text, jsonb, text[], text, bytea, text, text);
drop function if exists public.begin_waitlist_sms_reconsent(uuid, uuid, jsonb, text[], text, bytea);
drop function if exists public.waitlist_sms_reconsent_state(uuid, uuid, bytea);
drop function if exists public.waitlist_sms_reconsent_entry(uuid, uuid, uuid);
drop function if exists public.waitlist_sms_reconsent_assess(uuid, uuid, jsonb, text[]);

drop table if exists public.waitlist_sms_reconsent_events;
drop table if exists public.waitlist_sms_reconsent_attempts;
drop function if exists public.waitlist_sms_reconsent_guard();

commit;
