-- 0662 way back. Take the application that uses it back first. Refused while an owner's choice still waits for the approval: dropping it
-- would leave that studio approved with every text off. Switches that were already switched on stay as they are.
begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.studio_text_choices where applied_at is null) then
    raise exception '0662 way back: an owner''s choice of texts still waits for the approval; keep it, or remove it first on purpose' using errcode = 'check_violation';
  end if;
end;
$$;

drop trigger studio_sms_senders_switch_on_chosen_texts on public.studio_sms_senders;
drop function public.switch_on_chosen_texts();
drop function public.choose_studio_texts(uuid, boolean, boolean, boolean);
drop function public.studio_text_choice(uuid);
drop function public.studio_text_choice_open(uuid);
drop table public.studio_text_choices;

commit;
