-- Way back for 0601, after that of 0603. It stops while a purchase names its studio: those rows say what was paid for.
-- The reason studio_has_agreement stays in the list, because a purchase that 0603 held or released keeps its reason.
begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from pg_catalog.pg_proc where oid = to_regprocedure('public.hone_paid_attempt_blocker(text,uuid,text)')
      and prosrc like '%studio_has_agreement%') then
    raise exception '0601 rollback: take 0603 back first' using errcode = '23514';
  end if;
  if exists (select 1 from public.hone_signup_attempts where intent = 'existing') then
    raise exception '0601 rollback: a studio chose a plan through this change' using errcode = '23514';
  end if;
end;
$$;

do $migration$
declare
  v_change record;
  v_definition text;
begin
  for v_change in select * from (values
    ('public.apply_hone_billing_invoice(text,uuid,uuid,text,text,text,text,text,timestamptz)',
      $b$if a.intent = 'existing' then
      return public.hone_finish_studio_plan(a.id, p_invoice, p_customer, p_subscription);
    end if;
    if a.intent = 'another' then$b$,
      $b$if a.intent = 'another' then$b$),
    ('public.resolve_held_hone_signup(uuid,text,uuid,text)',
      $c$if a.intent = 'existing' and (p_action <> 'bind' or p_studio is distinct from a.target_studio_id) then return 'refused'; end if;
  if p_action = 'bind' then
    select email into strict verified_email from auth.users where id=a.user_id and email_confirmed_at is not null;
    if not (p_studio = any(public.hone_paid_attempt_candidates(a.user_id, verified_email)))
       or nullif(public.hone_paid_attempt_blocker(a.plan, p_studio, a.payment_country),
                 case when a.intent = 'existing' then 'studio_has_agreement' end) is not null then return 'refused'; end if;$c$,
      $c$if p_action = 'bind' then
    select email into strict verified_email from auth.users where id=a.user_id and email_confirmed_at is not null;
    if not (p_studio = any(public.hone_paid_attempt_candidates(a.user_id, verified_email)))
       or public.hone_paid_attempt_blocker(a.plan, p_studio, a.payment_country) is not null then return 'refused'; end if;$c$)
  ) as c(signature, before, after) loop
    select pg_get_functiondef(p.oid) into v_definition from pg_proc p where p.oid = to_regprocedure(v_change.signature) and p.prosecdef;
    if v_definition is null or length(v_definition) - length(replace(v_definition, v_change.before, '')) <> length(v_change.before) then
      raise exception '0601 rollback: % differs from the reviewed implementation', v_change.signature using errcode = '23514';
    end if;
    execute replace(v_definition, v_change.before, v_change.after);
  end loop;
end;
$migration$;

drop trigger hone_revoke_team_invitations_on_purchase on public.hone_signup_attempts;
create trigger hone_revoke_team_invitations_on_purchase
  after update of state on public.hone_signup_attempts
  for each row when (new.state = 'paid' and old.state is distinct from 'paid')
  execute function public.hone_revoke_team_invitations_on_purchase();

drop function public.claim_hone_studio_plan(uuid,uuid,text,uuid,text,text);
drop function public.hone_held_purchase(uuid);
drop function public.use_hone_checkout_for_another_studio(uuid,uuid,uuid);
drop function public.hone_finish_studio_plan(uuid,text,text,text);
drop function public.hone_lock_studio_plan(uuid);
drop index public.hone_signup_attempts_target;
alter table public.hone_signup_attempts
  drop constraint hone_signup_attempts_target,
  drop constraint hone_signup_attempts_intent_check,
  drop constraint hone_signup_attempts_held_reason_check,
  drop column target_studio_id;
alter table public.hone_signup_attempts
  add constraint hone_signup_attempts_intent_check check (intent in ('first','another')),
  add constraint hone_signup_attempts_held_reason_check check (held_reason in
    ('ambiguous_studio','studio_currency','seat_limit','owner_works_elsewhere','studio_has_agreement'));

commit;
