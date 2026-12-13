-- ===========================================================================
-- 0476: HON-93 the sending number a waitlist texts agreement named.
-- ===========================================================================
--
-- WHY. A texts agreement (0428, waitlist_sms_reconsent_events.sender_e164) names the studio's sending number at the moment it was
-- given, and covers texts from that number only (Sam, 7 Dec 2026). 0428's waitlist_sms_reconsent_state answers email_only without that
-- number, so after a studio's sending number changed, the new number could text on an agreement that never named it (review P2).
--
-- WHAT THIS IS. One read: the sender_e164 of the entry's latest choice when that choice is texts, else null. The application compares
-- it with the number it is about to send from and treats a mismatch as email only. Nothing is written. 0428 is unchanged.
--
-- PRIVILEGES. service_role only: revoked from public, anon and authenticated by name, granted to service_role.
-- ===========================================================================
-- ORDER: deploy-first-compatible (the application reads this function's absence as no agreement number, which is 0428's own behaviour; the receipt names the tests that prove it)

begin;

set local lock_timeout = '5s';

create or replace function public.waitlist_sms_texts_agreement_sender(
  p_studio_id uuid,
  p_entry_id  uuid
) returns text
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select case when latest.choice = 'texts' then latest.sender_e164 end
    from (select r.choice, r.sender_e164
            from public.waitlist_sms_reconsent_events r
           where r.studio_id = p_studio_id and r.entry_id = p_entry_id
           order by r.verified_at desc, r.id desc
           limit 1) latest;
$$;
revoke execute on function public.waitlist_sms_texts_agreement_sender(uuid, uuid) from public;
revoke execute on function public.waitlist_sms_texts_agreement_sender(uuid, uuid) from anon;
revoke execute on function public.waitlist_sms_texts_agreement_sender(uuid, uuid) from authenticated;
grant execute on function public.waitlist_sms_texts_agreement_sender(uuid, uuid) to service_role;
comment on function public.waitlist_sms_texts_agreement_sender(uuid, uuid) is
  'HON-93 (0476). The sending number the entry''s latest choice named when that choice is texts, else null. The waitlist send paths treat a different current sending number as email only. Read only. service_role only.';

-- ---------------------------------------------------------------------------
-- In-file self-check
-- ---------------------------------------------------------------------------
do $$
declare
  v_role text;
  v_fn   constant text := 'public.waitlist_sms_texts_agreement_sender(uuid, uuid)';
begin
  foreach v_role in array array['anon', 'authenticated'] loop
    if has_function_privilege(v_role, v_fn, 'execute') then
      raise exception '0476 self-check: % can execute %', v_role, v_fn using errcode = 'check_violation';
    end if;
  end loop;
  if not has_function_privilege('service_role', v_fn, 'execute') then
    raise exception '0476 self-check: service_role cannot execute %', v_fn using errcode = 'check_violation';
  end if;
end $$;

commit;
