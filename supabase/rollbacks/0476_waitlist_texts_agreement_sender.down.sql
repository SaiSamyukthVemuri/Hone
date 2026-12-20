-- 0476 DOWN: remove the texts agreement sender read. IDEMPOTENT.
--
-- AFTER THIS ROLLBACK the application reads the missing function as "no agreement number" (0428's behaviour): a texts agreement then
-- no longer limits waitlist texts to the number it named. Nothing is written by 0476, so nothing is lost. 0428's tables and functions,
-- the STOP ledger and the consent ledger are not touched.
begin;
set local lock_timeout = '5s';

-- Drain waitlist delivery and suspend new choices before rollback. Do not resume
-- affected studios or accept new agreements until sender enforcement is restored.
do $down$
declare
  v_studios uuid[];
begin
  if pg_catalog.to_regprocedure('public.waitlist_sms_texts_agreement_sender(uuid,uuid)') is null then
    return;
  end if;
  -- Constraint: no new choice and no resume may land between this check and the drop below.
  lock table public.waitlist_sms_reconsent_events in access exclusive mode;
  lock table public.studio_sms_pause_events in share mode;
  select pg_catalog.array_agg(distinct l.studio_id order by l.studio_id) into v_studios
    from (select distinct on (r.studio_id, r.entry_id) r.studio_id, r.choice
            from public.waitlist_sms_reconsent_events r
           order by r.studio_id, r.entry_id, r.verified_at desc, r.id desc) l
   where l.choice = 'texts'
     and public.studio_sms_paused(l.studio_id) is not true;
  if v_studios is not null then
    raise exception using
      errcode = '55000',
      message = '0476 down refused: unpaused studios would lose sender restrictions',
      detail = 'studios: ' || pg_catalog.array_to_string(v_studios, ', '),
      hint = 'Pause each studio with set_studio_sms_pause, then keep it paused until sender enforcement is restored.';
  end if;
end
$down$;

drop function if exists public.waitlist_sms_texts_agreement_sender(uuid, uuid);

commit;
