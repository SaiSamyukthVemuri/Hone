-- Way back for 0599. Refuses while an agreement, a saved draft or an end of access exists: those are the operator's records.
begin;
set local lock_timeout = '5s';
do $$
begin
  if to_regprocedure('public.enforce_agreement_seats()') is not null then
    raise exception '0599 down: take 0600 back first' using errcode = '23514';
  end if;
  if exists (select 1 from pg_catalog.pg_proc where oid = to_regprocedure('public.hone_paid_attempt_blocker(text,uuid,text)')
      and prosrc like '%hone_studio_agreements%') then
    raise exception '0599 down: take 0603 back first' using errcode = '23514';
  end if;
  if exists (select 1 from public.hone_studio_agreements) or exists (select 1 from public.hone_studio_drafts)
     or exists (select 1 from public.hone_access_endings) then
    raise exception '0599 down: agreements, drafts or ends of access exist' using errcode = '23514';
  end if;
end $$;
drop function public.my_access_ending(uuid);
drop function public.withdraw_access_ending(uuid, text, uuid, text);
drop function public.resend_access_ending(uuid, uuid, jsonb, uuid, text);
drop function public.start_access_ending(uuid, date, jsonb, text, uuid, text);
drop function public.my_hone_agreement(uuid);
drop function public.my_studio_offers();
drop function public.accept_studio_offer(uuid, uuid);
drop function public.finish_studio_message(uuid, uuid, text, text, text);
drop function public.claim_studio_message(uuid);
drop function public.extend_free_access(uuid, uuid, jsonb, text, uuid, text);
drop function public.withdraw_studio_invitation(uuid, uuid, uuid, text);
drop function public.send_studio_offer(uuid, uuid, uuid, jsonb, boolean, uuid, text);
drop function public.revise_studio_offer(uuid, uuid, jsonb, jsonb, jsonb, boolean, text, uuid, text);
drop function public.create_studio_from_draft(uuid, integer, uuid, jsonb, jsonb, jsonb, jsonb, boolean, uuid, text);
drop function public.discard_studio_draft(uuid, uuid, text);
drop function public.save_studio_draft(uuid, integer, jsonb, uuid, text);
drop function public.hone_offer_to_owner(uuid, jsonb, boolean, uuid, text);
drop function public.hone_checkout_open(text);
drop function public.hone_apply_agreement_desk(public.hone_studio_agreements, text);
drop function public.hone_add_agreement(uuid, jsonb, uuid, text, text, text, uuid, text);
drop function public.hone_requeue_message(uuid);
drop function public.hone_free_access_stops_at(uuid);
drop function public.hone_access_ending(uuid);
drop function public.hone_studio_subscriptions(uuid);
drop function public.hone_subscription_decides(uuid);
drop function public.hone_studio_pays(uuid);
drop function public.hone_commercial_audit(uuid, text, uuid, text, text, text, jsonb);
drop table public.hone_access_endings;
drop table public.hone_studio_messages;
drop table public.hone_studio_agreements;
drop table public.hone_studio_accounts;
drop table public.hone_studio_drafts;
drop function public.hone_access_endings_guard();
drop function public.hone_studio_messages_guard();
drop function public.hone_studio_agreements_guard();
commit;
