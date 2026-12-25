-- Rollback for 0650. Refuses, changing nothing, while a studio has a subaccount: only these tables say which account pays for its number.
-- Without 0650 the application of this release neither buys nor texts for a studio's own number; the application before it never reads this.
begin;
set local lock_timeout = '5s';
lock table public.studio_sms_senders, public.studio_twilio_accounts in access exclusive mode;

do $$
begin
  if exists (select 1 from public.studio_twilio_accounts) or exists (select 1 from public.studio_sms_senders where account_owner = 'hone') then
    raise exception '0650 rollback refused: a studio has a Twilio subaccount; keep 0650 and fix forward'
      using errcode = 'object_in_use';
  end if;
end;
$$;

drop trigger studio_sms_senders_account_guard on public.studio_sms_senders;
drop function public.unrecorded_twilio_messages(text[]);
drop function public.finish_twilio_inbound_check(text, timestamptz);
drop function public.claim_twilio_inbound_check();
drop function public.note_unchecked_twilio_inbound(text);
drop function public.studio_sms_sender_account(uuid, text);
drop function public.studio_twilio_account(uuid, text);
drop function public.set_studio_twilio_account_state(uuid, text);
drop function public.save_studio_twilio_account(uuid, uuid, text);
drop function public.begin_studio_twilio_account(uuid, uuid);
drop function public.studio_sms_senders_account_guard();
alter table public.studio_sms_senders
  drop constraint studio_sms_senders_account_hone_complete_check,
  drop constraint studio_sms_senders_account_sid_check,
  drop constraint studio_sms_senders_account_owner_check,
  drop column account_country,
  drop column account_sid,
  drop column account_owner;
drop table public.studio_twilio_accounts;

commit;
