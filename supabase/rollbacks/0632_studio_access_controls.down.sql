-- Way back for 0632. It stops while a studio is closed, while billing is paused or while a deletion request is open: those need an answer first.
begin;
set local lock_timeout = '5s';
do $$
begin
  if exists (select 1 from public.hone_studio_closures where ended_at is null) then raise exception 'reinstate every closed studio first'; end if;
  if exists (select 1 from public.hone_billing_pauses where state in ('asked', 'paused', 'resuming')) then raise exception 'resume paused billing first'; end if;
  if exists (select 1 from public.hone_studio_deletion_requests where state in ('requested', 'approved')) then raise exception 'close the open deletion requests first'; end if;
end $$;
-- The history command as 0630 made it.
create or replace function public.sync_hone_subscription_changes(p_prices jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  s record;
  last public.hone_subscription_changes;
  added integer := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended('hone_subscription_changes', 0));
  for s in
    select a.id as attempt_id, x.studio_id, x.plan, x.cancel_at, x.canceled_at, x.unpaid_since, a.created_at,
      case x.status when 'canceled' then 'ended' when 'paused' then 'past_due' when 'past_due' then 'past_due' else 'active' end as state,
      coalesce(agreed.price_minor, (p_prices ->> x.plan)::integer) as monthly_cents, coalesce(agreed.price_currency, 'usd') as currency
    from public.hone_admin_subscriptions() x
    join public.hone_signup_attempts a on a.studio_id = x.studio_id and a.subscription_id = x.subscription_id
    left join lateral (
      select c.price_minor, c.price_currency from public.hone_checkout_consents c
      where c.attempt_id = a.id and c.kind = 'recurring_charge' and c.plan = x.plan order by c.accepted_at desc limit 1
    ) agreed on true
  loop
    select * into last from public.hone_subscription_changes c where c.studio_id = s.studio_id order by c.id desc limit 1;
    if last.id is null then
      insert into public.hone_subscription_changes (attempt_id, studio_id, state, plan, price_minor, price_currency, changed_at)
      values (s.attempt_id, s.studio_id, 'active', s.plan, s.monthly_cents, s.currency,
        coalesce((select min(m.happened_at) from public.hone_money_entries m where m.attempt_id = s.attempt_id and m.kind = 'payment'), s.created_at))
      returning * into last;
      added := added + 1;
    end if;
    if (last.state, last.plan, last.price_minor, last.price_currency, last.ends_at)
        is distinct from (s.state, s.plan, s.monthly_cents, s.currency, case when s.state = 'ended' then null else s.cancel_at end) then
      insert into public.hone_subscription_changes (attempt_id, studio_id, state, plan, price_minor, price_currency, ends_at, changed_at)
      values (s.attempt_id, s.studio_id, s.state, s.plan, s.monthly_cents, s.currency, case when s.state = 'ended' then null else s.cancel_at end,
        greatest(last.changed_at, case when s.state = 'ended' then s.canceled_at when s.state = 'past_due' and last.state <> 'past_due' then s.unpaid_since else now() end));
      added := added + 1;
    end if;
  end loop;
  return added;
end $$;

drop trigger closed_studio_has_no_member on public.practitioners;
drop trigger closed_studio_has_no_receptionist on public.studio_receptionists;
drop trigger closed_studio_takes_no_booking on public.appointments;
drop trigger closed_studio_takes_no_chart on public.sessions;
drop function public.keep_hone_sample_state(text, text, jsonb);
drop function public.settle_billing_pause(uuid, text, text, uuid, text);
drop function public.ask_billing_pause(uuid, text, boolean, text, uuid, text);
drop function public.decide_studio_deletion(uuid, text, text, uuid, text);
drop function public.request_studio_deletion(uuid, text, date, text, uuid, text);
drop function public.remove_studio_member_by_hone(uuid, text, uuid, text, uuid, text);
drop function public.reopen_studio_access(uuid, text, uuid, text);
drop function public.close_studio_access(uuid, text, text, text, uuid, text);
drop function public.hone_studio_impact(uuid);
drop function public.closed_studio_of_person(uuid);
drop function public.refuse_new_work_in_closed_studio();
drop function public.refuse_member_of_closed_studio();
drop trigger studio_closed_mark_is_true on public.studios;
drop function public.keep_studio_closed_mark();
alter table public.studios drop column hone_closed_at;
drop table public.hone_billing_pauses, public.hone_studio_deletion_requests, public.hone_studio_closure_members, public.hone_studio_closures;
delete from public.hone_sample_rows where kind in ('studio_state', 'issue_state', 'alert');
alter table public.hone_sample_rows drop constraint hone_sample_rows_kind_check;
alter table public.hone_sample_rows add constraint hone_sample_rows_kind_check check (kind in ('entry', 'change', 'studio', 'person', 'cost', 'receipt',
  'invitation', 'invoice_review', 'registration_review'));
commit;
