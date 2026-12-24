-- ORDER: apply this BEFORE the application change ships
-- 0605: what the operator's Admin pages read about all studios. Three read-only commands for the server.
--   1. hone_admin_subscriptions: the state of each paid subscription, by the rule of my_hone_billing_status (0526), with the
--      Stripe ids an operator needs to open it there. The server cannot read the billing record itself.
--   2. hone_admin_held_purchases: payments that Hone holds, because it could not tell which studio they are for.
--   3. hone_admin_studio_facts: for each studio one time of the last recorded work, and the moment from which the lock of
--      0600 (check_hone_new_work_allowed) refuses new work. No client, no visit and no amount leaves this command.
--      Appointments, sessions and session blocks have no index for the latest time, so each is read once and grouped,
--      never once for each studio. With one studio asked, the first three reads are skipped and only its rows are looked up.
-- No table, no row and no existing object changes. Until it is applied, the pages say Unknown.
-- Rollback: supabase/rollbacks/0605_admin_console_reads.down.sql, at any time.
-- Proved in tests/db/admin-console-reads-0605.db.test.ts.
begin;
set local lock_timeout = '5s';

create function public.hone_admin_subscriptions(p_studio uuid default null)
returns table (studio_id uuid, plan text, status text, pending text, cancel_at timestamptz, canceled_at timestamptz,
  unpaid_since timestamptz, unpaid_invoice text, written_off boolean, decides boolean, customer_id text, subscription_id text)
language sql stable security definer set search_path = '' as $$
  select a.studio_id, a.plan, case
      when a.canceled_at is not null then 'canceled'
      when overdue.invoice_id is not null and now() >= overdue.failed_at + interval '168 hours' then 'paused'
      when overdue.invoice_id is not null then 'past_due'
      when a.cancel_at is not null or a.change_target = 'cancel' then 'canceling'
      else 'active' end,
    a.change_target, a.cancel_at, a.canceled_at, overdue.failed_at, overdue.invoice_id, overdue.written_off_at is not null,
    public.hone_subscription_decides(a.studio_id), a.customer_id, a.subscription_id
  from public.hone_signup_attempts a
  left join lateral (
    select i.invoice_id, i.failed_at, i.written_off_at from public.hone_renewal_invoices i
    where i.attempt_id = a.id and i.former_subscription is null and not i.paid and i.failed_at is not null and i.voided_at is null
    order by i.failed_at, i.invoice_id limit 1
  ) overdue on true
  where a.state = 'paid' and a.studio_id is not null and (p_studio is null or a.studio_id = p_studio);
$$;

create function public.hone_admin_held_purchases()
returns table (attempt_id uuid, held_at timestamptz, reason text, plan text, studio_name text, owner_email text,
  target_studio_id uuid, customer_id text, subscription_id text)
language sql stable security definer set search_path = '' as $$
  select a.id, a.held_at, a.held_reason, a.plan, a.studio_name, a.owner_email, a.target_studio_id, a.customer_id, a.subscription_id
  from public.hone_signup_attempts a
  where a.state = 'open' and a.held_at is not null and a.held_resolved_at is null;
$$;

create function public.hone_admin_studio_facts(p_studio uuid default null)
returns table (studio_id uuid, last_activity_at timestamptz, new_work_stops_at timestamptz)
language sql stable security definer set search_path = '' as $$
  with work as (
    select x.studio_id, max(x.updated_at) as at from public.appointments x where p_studio is null group by x.studio_id
    union all
    select x.studio_id, max(x.created_at) from public.sessions x where p_studio is null group by x.studio_id
    union all
    select x.studio_id, max(x.updated_at) from public.session_blocks x where p_studio is null group by x.studio_id
    union all
    select x.studio_id, max(x.updated_at) from public.appointments x where x.studio_id = p_studio group by x.studio_id
    union all
    select x.studio_id, max(x.created_at) from public.sessions x where x.studio_id = p_studio group by x.studio_id
    union all
    select x.studio_id, max(x.updated_at) from public.session_blocks x where x.studio_id = p_studio group by x.studio_id
  ), latest as (
    select w.studio_id, max(w.at) as at from work w group by w.studio_id
  )
  select s.id, greatest(latest.at,
      (select max(x.recorded_at) from public.appointment_settlements x where x.studio_id = s.id)),
    case when subscription.lock_at is null or not public.hone_subscription_decides(s.id)
      then public.hone_free_access_stops_at(s.id) else subscription.lock_at end
  from public.studios s
  left join latest on latest.studio_id = s.id
  cross join lateral (
    select min(q.at) as lock_at from (
      select a.canceled_at as at from public.hone_signup_attempts a where a.studio_id = s.id and a.canceled_at is not null
      union all
      select i.failed_at + interval '168 hours' from public.hone_signup_attempts a
        join public.hone_renewal_invoices i on i.attempt_id = a.id
        where a.studio_id = s.id and i.former_subscription is null and not i.paid and i.failed_at is not null and i.voided_at is null
    ) q
  ) subscription
  where p_studio is null or s.id = p_studio;
$$;

revoke all on function public.hone_admin_subscriptions(uuid) from public, anon, authenticated, service_role;
revoke all on function public.hone_admin_held_purchases() from public, anon, authenticated, service_role;
revoke all on function public.hone_admin_studio_facts(uuid) from public, anon, authenticated, service_role;
grant execute on function public.hone_admin_subscriptions(uuid) to service_role;
grant execute on function public.hone_admin_held_purchases() to service_role;
grant execute on function public.hone_admin_studio_facts(uuid) to service_role;

commit;
