-- ===========================================================================
-- 0621: COMMISSION TRACKING, step 2 of 2: one reader and the owner's commands
-- ===========================================================================
-- commission_source   everything needed to work out commission, in one consistent read. The owner only; anyone else gets null.
-- commission_own_source  the same records for one practitioner's own page, while personal earnings are switched on. Only the
--                     app's server can call it. It has the whole studio, so that a person's amounts always equal the
--                     owner's; lib/commissions/own-source.ts keeps that person's lines and drops the rest.
-- commands            owner only, actor taken from auth.uid(), one lock per studio, safe to repeat with the same request
--                     id. Each returns a closed result word instead of raising for an expected refusal.
--
-- MONEY RULES of commission_source (they follow lib/finance/statement-money-read.ts):
--   * a card payment counts when it succeeded, for a treatment (never a no-show or late-cancellation fee), in the Stripe
--     mode the app runs in;
--   * a recorded payment counts from when it was recorded; when it is corrected, the old amount is taken back on the day
--     of the correction and the new one is added, so the past is never rewritten;
--   * cash counts at once, an e-transfer once it is confirmed; before that it is reported as waiting;
--   * a refund always names the payment it returns. It cannot name another refund;
--   * tax is reported beside each amount so it can be left out. Hone and Stripe fees are not deducted.
-- ORDER: apply this BEFORE the application change ships
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.commission_settings') is null then
    raise exception '0621: apply 0620 first' using errcode = 'check_violation';
  end if;
end;
$$;

create function public.commission_visits(p_studio_id uuid, p_livemode boolean) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
with cfg as (
  select s.tracks_from, coalesce(st.timezone, 'America/Toronto') as tz
    from public.commission_settings s join public.studios st on st.id = s.studio_id where s.studio_id = p_studio_id
), appt as (
  select a.id, a.client_id, a.practitioner_id, a.service_id, a.status, a.starts_at, a.ends_at, (a.starts_at at time zone cfg.tz)::date as on_day, cfg.tz
    from public.appointments a cross join cfg
   where a.studio_id = p_studio_id and a.starts_at >= (cfg.tracks_from::timestamp at time zone cfg.tz)
), chart as (
  select x.appointment_id, x.who,
         case when bool_or(x.missing) or sum(x.minutes) > 1440 then null else sum(x.minutes)::integer end as minutes
    from (select se.appointment_id, coalesce(se.performed_by_practitioner_id, se.practitioner_id) as who,
                 coalesce(sum(b.minutes_performed::bigint), 0) as minutes,
                 (count(b.id) = 0 or bool_or(coalesce(b.minutes_performed, 0) not between 1 and 1440)) as missing
            from public.sessions se
            left join public.session_blocks b on b.session_id = se.id and b.studio_id = se.studio_id and b.deleted_at is null
           where se.studio_id = p_studio_id and se.appointment_id is not null and se.deleted_at is null and se.record_status <> 'void'
           group by se.id) x
   group by 1, 2
), charted as (
  select c.appointment_id, jsonb_agg(jsonb_build_object('who', c.who, 'minutes', c.minutes) order by c.who) as list from chart c group by 1
), sets as (
  select distinct on (c.appointment_id) c.* from public.visit_contribution_sets c
   where c.studio_id = p_studio_id order by c.appointment_id, c.version desc
), people as (
  select v.set_id, jsonb_agg(jsonb_build_object('who', v.practitioner_id, 'minutes', v.minutes, 'share_bps', v.share_bps) order by v.practitioner_id) as list
    from public.visit_contributions v join sets s on s.id = v.set_id group by 1
), version as (
  -- The recorded first payment a balance bill rests on (0622). Read as text, so this file does not need 0622 first.
  select b.id, b.appointment_id, b.supersedes_id, b.total_cents, coalesce(b.tax_cents, 0) as tax_cents, to_jsonb(b) ->> 'opening_settlement_id' as opening
    from public.visit_bills b where b.studio_id = p_studio_id
), share as (
  -- The tax share of a payment is the bill it was taken on, before any price reduction. Correcting the first payment starts the bill again.
  select v.id, f.total_cents, f.tax_cents
    from version v join version f on f.appointment_id = v.appointment_id and f.opening is not distinct from v.opening
   where not exists (select 1 from version p where p.id = f.supersedes_id and p.opening is not distinct from f.opening)
), card as (
  select a.id, coalesce(a.appointment_id, se.appointment_id) as appointment_id, a.charged_at, a.created_at, a.amount_cents, a.currency, a.tax_cents,
         a.visit_bill_id, a.refund_status, a.refund_amount_cents, a.refunded_at, a.updated_at
    from public.payment_charge_attempts a left join public.sessions se on se.id = a.session_id and se.studio_id = a.studio_id
   where a.studio_id = p_studio_id and a.charge_reason = 'session_payment' and a.status = 'succeeded' and a.stripe_livemode is not distinct from p_livemode
), seen as (
  select d.* from public.payment_refund_reviews d
   where d.studio_id = p_studio_id and d.closed_code = 'acknowledged' and d.stripe_refund_status = 'succeeded'
     and not exists (select 1 from public.payment_refunds r where r.stripe_refund_id = d.stripe_refund_id)
), unclear as (
  select distinct c.appointment_id from public.payment_refund_reviews d join card c on c.id = d.attempt_id where d.studio_id = p_studio_id and d.resolved_at is null
), settled as (
  -- A corrected first payment (0622) keeps the day the money came in, and the row it corrects was never right: it is left out, the
  -- way a corrected cash or transfer payment on a bill is. Read as text, so this file does not need 0622 first. Any other
  -- replaced row was money as recorded, given back on the day it was replaced.
  select s.*, coalesce((to_jsonb(s) ->> 'received_at')::timestamptz, s.recorded_at) as came_in
    from public.appointment_settlements s
   where s.studio_id = p_studio_id and s.method like 'paid\_%' and s.amount_cents > 0
     and not exists (select 1 from public.appointment_settlements n where n.id = s.superseded_by_settlement_id and to_jsonb(n) ->> 'received_at' is not null)
), money as (
  select c.appointment_id, 'card:' || c.id as key, 'payment' as type, 'card' as method, null::text as of_key, coalesce(c.charged_at, c.created_at) as at,
         c.amount_cents as gross, c.tax_cents as tax, c.visit_bill_id as bill_id, c.currency, true as confirmed from card c
  union all
  select c.appointment_id, 'refund:' || r.id, 'refund', 'card', 'card:' || c.id, coalesce(r.confirmed_at, to_timestamp(r.stripe_refund_event_created), r.requested_at),
         r.amount_cents, r.reversed_tax_cents, c.visit_bill_id, r.currency, true
    from public.payment_refunds r join card c on c.id = r.attempt_id
   where r.studio_id = p_studio_id and not r.legacy and r.status = 'succeeded'
  union all
  -- A refund made in Stripe that the owner has acknowledged in Hone.
  select c.appointment_id, 'stripe-refund:' || d.id, 'refund', 'card', 'card:' || c.id, to_timestamp(d.stripe_event_created), d.amount_cents, null, c.visit_bill_id, d.currency, true
    from seen d join card c on c.id = d.attempt_id
  union all
  -- A refund known only from the card payment itself: the whole of it, or the part no separate refund row explains.
  select c.appointment_id, 'refund-of:' || c.id, 'refund', 'card', 'card:' || c.id, coalesce(c.refunded_at, c.updated_at), g.gap, null, c.visit_bill_id, c.currency, true
    from card c cross join lateral (
      select least(c.amount_cents, coalesce(c.refund_amount_cents, c.amount_cents))
             - coalesce((select sum(r.amount_cents) from public.payment_refunds r where r.attempt_id = c.id and not r.legacy and r.status = 'succeeded'), 0)::integer
             - coalesce((select sum(d.amount_cents) from seen d where d.attempt_id = c.id), 0)::integer as gap) g
   where c.refund_status = 'succeeded' and g.gap > 0
  union all
  select s.appointment_id, 'recorded:' || s.id, 'payment', case s.method when 'paid_cash' then 'cash' when 'paid_e_transfer' then 'e_transfer' else 'other' end, null,
         s.came_in, s.amount_cents, s.tax_cents, null::uuid, s.currency, true from settled s
  union all
  select s.appointment_id, 'corrected:' || s.id, 'refund', case s.method when 'paid_cash' then 'cash' when 'paid_e_transfer' then 'e_transfer' else 'other' end, 'recorded:' || s.id,
         s.superseded_at, s.amount_cents, s.tax_cents, null::uuid, s.currency, true
    from settled s where s.superseded_at is not null
  union all
  select e.appointment_id, 'received:' || e.id, 'payment', case e.method when 'paid_cash' then 'cash' when 'paid_e_transfer' then 'e_transfer' else 'other' end, null,
         coalesce(e.confirmed_at, e.recorded_at), e.amount_cents, null, e.bill_id, e.currency, e.state = 'confirmed'
    from public.visit_external_payments e where e.studio_id = p_studio_id and e.state in ('confirmed', 'pending_confirmation')
  union all
  select e.appointment_id, 'refund:' || r.id, 'refund', case e.method when 'paid_cash' then 'cash' when 'paid_e_transfer' then 'e_transfer' else 'other' end, 'received:' || e.id,
         coalesce(r.confirmed_at, r.requested_at), r.amount_cents, r.reversed_tax_cents, e.bill_id, r.currency, true
    from public.payment_refunds r join public.visit_external_payments e on e.id = r.external_payment_id and e.studio_id = r.studio_id
   where r.studio_id = p_studio_id and r.status = 'succeeded'
), events as (
  select m.appointment_id, jsonb_agg(jsonb_build_object('key', m.key, 'type', m.type, 'method', m.method, 'of', m.of_key, 'at', to_char(m.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
           'on', (m.at at time zone cfg.tz)::date, 'gross', m.gross, 'tax', m.tax,
           'bill', case when m.tax is null and f.total_cents > 0 then jsonb_build_object('total', f.total_cents, 'tax', f.tax_cents) end,
           'currency', m.currency, 'confirmed', m.confirmed) order by m.at, m.key) as list
    from money m cross join cfg left join share f on f.id = m.bill_id group by m.appointment_id
)
select coalesce(jsonb_agg(jsonb_build_object(
         'id', a.id, 'on', a.on_day, 'at', to_char(a.starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'status', a.status,
         'elapsed', (extract(epoch from a.ends_at - a.starts_at) / 60)::integer,
         'booked', a.practitioner_id, 'service_id', a.service_id, 'service', sv.name, 'modality', sv.modality,
         'client_id', a.client_id,
         'chart', coalesce(ch.list, '[]'::jsonb),
         'set', case when s.id is not null then jsonb_build_object('version', s.version, 'mode', s.mode, 'pool_bps', s.pool_bps, 'split', s.split, 'people', pe.list) end,
         'refund_unclear', u.appointment_id is not null,
         'events', coalesce(e.list, '[]'::jsonb)) order by a.starts_at, a.id), '[]'::jsonb)
  from appt a
  left join public.services sv on sv.id = a.service_id and sv.studio_id = p_studio_id
  left join sets s on s.appointment_id = a.id
  left join people pe on pe.set_id = s.id
  left join charted ch on ch.appointment_id = a.id
  left join events e on e.appointment_id = a.id
  left join unclear u on u.appointment_id = a.id
 where a.status = 'completed' or e.list is not null or s.id is not null;
$$;

create function public.commission_fingerprint(p_studio_id uuid, p_visits jsonb) returns text
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select md5(p_visits::text
    || coalesce((select string_agg(a.id::text, ',' order by a.id) from public.commission_agreements a where a.studio_id = p_studio_id), '')
    || '|' || coalesce((select string_agg(a.id::text, ',' order by a.id) from public.commission_adjustments a where a.studio_id = p_studio_id), '')
    || '|' || coalesce((select string_agg(s.id::text, ',' order by s.id) from public.commission_statements s where s.studio_id = p_studio_id), '')
    || '|' || coalesce((select s.revision::text from public.commission_settings s where s.studio_id = p_studio_id), ''));
$$;

create function public.commission_access(p_studio_id uuid)
returns table (available boolean, enabled boolean, role text, practitioner_id uuid, own_earnings boolean)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select public.commission_available(p_studio_id), coalesce(s.enabled, false), p.role, p.id,
         public.commission_available(p_studio_id) and coalesce(s.enabled and s.practitioner_access, false)
    from public.practitioners p left join public.commission_settings s on s.studio_id = p.studio_id
   where p.studio_id = p_studio_id and p.user_id = auth.uid() and p.active;
$$;

-- Once a studio has taken a real card payment, test money can never be counted for it.
create function public.commission_mode_ok(p_studio_id uuid, p_livemode boolean) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select p_livemode is not null and (p_livemode or not exists (select 1 from public.payment_charge_attempts a
    where a.studio_id = p_studio_id and a.stripe_livemode and a.status = 'succeeded'));
$$;

-- Card payments taken for a treatment that has no visit on the calendar. They can't be counted, so the owner is told.
create function public.commission_unlinked(p_studio_id uuid, p_livemode boolean) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select coalesce(jsonb_agg(jsonb_build_object('on', x.on_day, 'cents', x.cents, 'currency', x.currency) order by x.on_day), '[]'::jsonb)
    from (select (coalesce(a.charged_at, a.created_at) at time zone coalesce(st.timezone, 'America/Toronto'))::date as on_day, a.currency, s.tracks_from,
                 a.amount_cents - case when a.refund_status = 'succeeded' then coalesce(a.refund_amount_cents, a.amount_cents) else 0 end as cents
            from public.payment_charge_attempts a join public.commission_settings s on s.studio_id = a.studio_id join public.studios st on st.id = a.studio_id
            left join public.sessions se on se.id = a.session_id and se.studio_id = a.studio_id
           where a.studio_id = p_studio_id and a.charge_reason = 'session_payment' and a.status = 'succeeded' and a.stripe_livemode is not distinct from p_livemode
             and coalesce(a.appointment_id, se.appointment_id) is null) x
   where x.cents > 0 and x.on_day >= x.tracks_from;
$$;

create function public.commission_records(p_studio_id uuid, p_livemode boolean) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp
as $$
declare v_visits jsonb := public.commission_visits(p_studio_id, p_livemode);
begin
  return jsonb_build_object(
    'settings', (select to_jsonb(s) - 'studio_id' from public.commission_settings s where s.studio_id = p_studio_id),
    'today', (now() at time zone coalesce((select st.timezone from public.studios st where st.id = p_studio_id), 'America/Toronto'))::date,
    'fingerprint', public.commission_fingerprint(p_studio_id, v_visits),
    'currency', (select j.payment_currency from public.studio_payment_jurisdictions j where j.studio_id = p_studio_id),
    'visits', v_visits,
    'unlinked', public.commission_unlinked(p_studio_id, p_livemode),
    'agreements', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'practitioner_id', a.practitioner_id, 'version', a.version, 'effective_from', a.effective_from,
                    'effective_to', a.effective_to, 'rules', a.rules, 'created_at', a.created_at, 'created_by', a.created_by) order by a.practitioner_id nulls first, a.version)
                    from public.commission_agreements a where a.studio_id = p_studio_id), '[]'::jsonb),
    'adjustments', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'practitioner_id', a.practitioner_id, 'currency', a.currency, 'kind', a.kind, 'amount_cents', a.amount_cents,
                    'on', a.effective_on, 'reason', a.reason, 'reverses_id', a.reverses_id, 'created_at', a.created_at) order by a.created_at, a.id)
                    from public.commission_adjustments a where a.studio_id = p_studio_id), '[]'::jsonb),
    'statements', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'practitioner_id', s.practitioner_id, 'currency', s.currency, 'period_start', s.period_start, 'period_end', s.period_end,
                    'earned_cents', s.earned_cents, 'adjustment_cents', s.adjustment_cents, 'brought_forward_cents', s.brought_forward_cents, 'due_cents', s.due_cents,
                    'finalized_at', s.finalized_at, 'carried_into', s.carried_into,
                    'payment', (select jsonb_build_object('id', p.id, 'amount_cents', p.amount_cents, 'paid_on', p.paid_on, 'method', p.method) from public.commission_payments p where p.statement_id = s.id and p.voided_at is null),
                    'lines', (select coalesce(jsonb_agg(jsonb_build_object('key', l.line_key, 'on', l.occurred_on, 'kind', l.kind, 'visit', l.appointment_id, 'agreement', l.agreement_id,
                               'qualifying', l.qualifying_cents, 'amount', l.amount_cents, 'detail', l.detail) order by l.position), '[]'::jsonb) from public.commission_statement_lines l where l.statement_id = s.id)
                    ) order by s.period_end, s.practitioner_id)
                    from public.commission_statements s where s.studio_id = p_studio_id), '[]'::jsonb));
end;
$$;

create function public.commission_source(p_studio_id uuid, p_livemode boolean) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp
as $$
declare me record;
begin
  select * into me from public.commission_access(p_studio_id);
  if not found or not me.available or not me.enabled or me.role <> 'owner' or not public.commission_mode_ok(p_studio_id, p_livemode) then return null; end if;
  return public.commission_records(p_studio_id, p_livemode);
end;
$$;

create function public.commission_own_source(p_studio_id uuid, p_practitioner_id uuid, p_livemode boolean) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp
as $$
begin
  if p_practitioner_id is null or not public.commission_available(p_studio_id) or not public.commission_mode_ok(p_studio_id, p_livemode)
     or not exists (select 1 from public.commission_settings s where s.studio_id = p_studio_id and s.enabled and s.practitioner_access)
     or not exists (select 1 from public.practitioners p where p.id = p_practitioner_id and p.studio_id = p_studio_id and p.active) then return null; end if;
  return public.commission_records(p_studio_id, p_livemode) - 'fingerprint' - 'unlinked';
end;
$$;

-- The owner's own practitioner id when commissions are open to the studio, else null. Takes the studio's commission lock.
create function public.commission_owner_actor(p_studio_id uuid) returns uuid
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare v_id uuid;
begin
  select p.id into v_id from public.practitioners p where p.studio_id = p_studio_id and p.user_id = auth.uid() and p.active and p.role = 'owner';
  if v_id is null or not public.commission_available(p_studio_id) then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended('commission:' || p_studio_id::text, 0));
  return v_id;
end;
$$;

create function public.commission_refusal(p_studio_id uuid) returns text
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select case when exists (select 1 from public.practitioners p where p.studio_id = p_studio_id and p.user_id = auth.uid() and p.active and p.role = 'owner')
    then 'not_available' else 'not_authorized' end;
$$;

create function public.save_commission_settings(p_studio_id uuid, p_expected_revision integer, p_enabled boolean, p_tracks_from date,
  p_period_kind text, p_period_anchor date, p_practitioner_access boolean) returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare v_actor uuid := public.commission_owner_actor(p_studio_id); s record;
begin
  if v_actor is null then return public.commission_refusal(p_studio_id); end if;
  if p_enabled is null or p_tracks_from is null or p_practitioner_access is null or p_period_anchor is null
     or p_period_kind is null or p_period_kind not in ('week', 'two_weeks', 'half_month', 'month') or not isfinite(p_tracks_from) or not isfinite(p_period_anchor) then return 'invalid'; end if;
  select * into s from public.commission_settings where studio_id = p_studio_id for update;
  if coalesce(s.revision, 0) <> coalesce(p_expected_revision, 0) then return 'changed'; end if;
  if s.studio_id is not null and s.tracks_from <> p_tracks_from and exists (select 1 from public.commission_statements where studio_id = p_studio_id) then return 'start_is_closed'; end if;
  insert into public.commission_settings (studio_id, enabled, tracks_from, period_kind, period_anchor, practitioner_access)
  values (p_studio_id, p_enabled, p_tracks_from, p_period_kind, p_period_anchor, p_practitioner_access)
  on conflict (studio_id) do update set enabled = excluded.enabled, tracks_from = excluded.tracks_from, period_kind = excluded.period_kind,
    period_anchor = excluded.period_anchor, practitioner_access = excluded.practitioner_access, revision = public.commission_settings.revision + 1, updated_at = now();
  -- The owner starts with no commission on their own treatments. It is an ordinary version that they can change, so nobody's
  -- pay ever depends on their role.
  if s.studio_id is null and not exists (select 1 from public.commission_agreements where studio_id = p_studio_id and practitioner_id = v_actor) then
    insert into public.commission_agreements (studio_id, practitioner_id, version, effective_from, rules, request_id, created_by)
    values (p_studio_id, v_actor, 1, date '2000-01-01', '[{"id":"all","for":{"all":true},"pay":{"type":"none"}}]', gen_random_uuid(), v_actor);
  end if;
  insert into public.commission_events (studio_id, actor_id, action, detail) values (p_studio_id, v_actor, 'settings_saved',
    jsonb_build_object('enabled', p_enabled, 'tracks_from', p_tracks_from, 'period_kind', p_period_kind, 'practitioner_access', p_practitioner_access));
  return 'saved';
end;
$$;

-- p_expected_version is the newest version the owner was looking at (0 for none), so two people editing at once cannot
-- overwrite each other. p_recalculates says the owner was shown that visits already counted will change.
create function public.add_commission_agreement(p_studio_id uuid, p_practitioner_id uuid, p_expected_version integer, p_effective_from date, p_effective_to date,
  p_rules jsonb, p_recalculates boolean, p_request_id uuid) returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare v_actor uuid := public.commission_owner_actor(p_studio_id); v_version integer; v_id uuid; v_locked date;
begin
  if v_actor is null then return public.commission_refusal(p_studio_id); end if;
  if p_request_id is null then return 'invalid'; end if;
  if exists (select 1 from public.commission_agreements where studio_id = p_studio_id and request_id = p_request_id) then return 'saved'; end if;
  if p_practitioner_id is not null and not exists (select 1 from public.practitioners where id = p_practitioner_id and studio_id = p_studio_id) then return 'not_authorized'; end if;
  if p_effective_from is null or not isfinite(p_effective_from) or not isfinite(coalesce(p_effective_to, p_effective_from)) or p_effective_to < p_effective_from then return 'invalid_dates'; end if;
  if not coalesce(public.commission_rules_valid(p_rules), false) or (p_practitioner_id is null and p_rules->0->'pay'->>'type' = 'studio') then return 'invalid_rules'; end if;
  -- Steps count a calendar month, so an agreement with steps covers whole months.
  if exists (select 1 from jsonb_array_elements(p_rules) x where x->'pay'->>'type' = 'tiers')
     and (extract(day from p_effective_from) <> 1 or (p_effective_to is not null and extract(day from p_effective_to + 1) <> 1)) then return 'whole_months'; end if;
  -- A service in a rule belongs to this studio.
  if exists (select 1 from jsonb_array_elements(p_rules) r cross join jsonb_array_elements_text(coalesce(r->'for'->'services', '[]'::jsonb)) s
              where not exists (select 1 from public.services v where v.id::text = s and v.studio_id = p_studio_id)) then return 'invalid_rules'; end if;
  select coalesce(max(version), 0) into v_version from public.commission_agreements where studio_id = p_studio_id and practitioner_id is not distinct from p_practitioner_id;
  if v_version <> coalesce(p_expected_version, 0) then return 'changed'; end if;
  select max(period_end) into v_locked from public.commission_statements where studio_id = p_studio_id and (p_practitioner_id is null or practitioner_id = p_practitioner_id);
  if v_locked is not null and p_effective_from <= v_locked then return 'period_closed'; end if;
  insert into public.commission_agreements (studio_id, practitioner_id, version, effective_from, effective_to, rules, request_id, created_by)
  values (p_studio_id, p_practitioner_id, v_version + 1, p_effective_from, p_effective_to, p_rules, p_request_id, v_actor) returning id into v_id;
  insert into public.commission_events (studio_id, actor_id, action, subject_id, detail) values (p_studio_id, v_actor, 'agreement_added', v_id,
    jsonb_build_object('practitioner_id', p_practitioner_id, 'version', v_version + 1, 'effective_from', p_effective_from, 'recalculates', coalesce(p_recalculates, false)));
  return 'saved';
end;
$$;

-- p_items: [{ "visit": uuid, "expected_version": 0, "mode": "own_rates"|"pool", "pool_bps": int|null, "split": "time"|"equal"|"custom",
--             "reason": text|null, "people": [{ "who": uuid, "minutes": int|null, "share_bps": int|null, "started_at": ts|null, "ended_at": ts|null }] }]
-- All of them are saved, or none.
create function public.save_visit_contributions(p_studio_id uuid, p_items jsonb, p_request_id uuid) returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare v_actor uuid := public.commission_owner_actor(p_studio_id); i jsonb; v_visit uuid; v_version integer; v_id uuid; v_people integer; v_known integer;
  v_minutes integer; v_shares integer; v_share_sum bigint;
begin
  if v_actor is null then return public.commission_refusal(p_studio_id); end if;
  if p_request_id is null or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 200 then return 'invalid'; end if;
  if (select count(distinct x->>'visit') from jsonb_array_elements(p_items) x) <> jsonb_array_length(p_items) then return 'invalid'; end if;
  for i in select * from jsonb_array_elements(p_items) loop
    v_visit := (i->>'visit')::uuid;
    if exists (select 1 from public.visit_contribution_sets where studio_id = p_studio_id and appointment_id = v_visit and request_id = p_request_id) then continue; end if;
    if not exists (select 1 from public.appointments where id = v_visit and studio_id = p_studio_id) then raise exception 'commission: unknown visit' using errcode = 'P0002'; end if;
    if jsonb_typeof(i->'people') is distinct from 'array' or jsonb_array_length(i->'people') not between 1 and 10 then raise exception 'commission: people' using errcode = '22023'; end if;
    select count(*), count(p.id), count(x->>'minutes'), count(x->>'share_bps'), coalesce(sum((x->>'share_bps')::integer), 0)
      into v_people, v_known, v_minutes, v_shares, v_share_sum
      from jsonb_array_elements(i->'people') x left join public.practitioners p on p.id = (x->>'who')::uuid and p.studio_id = p_studio_id;
    if v_known <> v_people then raise exception 'commission: practitioner' using errcode = 'P0002'; end if;
    if i->>'split' = 'custom' and (v_shares <> v_people or v_share_sum <> 10000) then raise exception 'commission: shares must total 100%%' using errcode = '22023'; end if;
    if i->>'split' is distinct from 'custom' and v_shares <> 0 then raise exception 'commission: shares' using errcode = '22023'; end if;
    if i->>'split' = 'time' and v_people > 1 and v_minutes <> v_people then raise exception 'commission: minutes' using errcode = '22023'; end if;
    select coalesce(max(version), 0) into v_version from public.visit_contribution_sets where studio_id = p_studio_id and appointment_id = v_visit;
    if v_version <> coalesce((i->>'expected_version')::integer, 0) then raise exception 'commission: stale' using errcode = '40001'; end if;
    insert into public.visit_contribution_sets (studio_id, appointment_id, version, mode, pool_bps, split, reason, request_id, created_by)
    values (p_studio_id, v_visit, v_version + 1, i->>'mode', (i->>'pool_bps')::integer, i->>'split', nullif(btrim(i->>'reason'), ''), p_request_id, v_actor) returning id into v_id;
    insert into public.visit_contributions (set_id, studio_id, practitioner_id, minutes, share_bps, started_at, ended_at)
    select v_id, p_studio_id, (x->>'who')::uuid, (x->>'minutes')::integer, (x->>'share_bps')::integer, (x->>'started_at')::timestamptz, (x->>'ended_at')::timestamptz
      from jsonb_array_elements(i->'people') x;
    insert into public.commission_events (studio_id, actor_id, action, subject_id, detail) values (p_studio_id, v_actor, 'contributions_saved', v_visit, jsonb_build_object('version', v_version + 1, 'people', v_people));
  end loop;
  return 'saved';
exception
  when serialization_failure then return 'changed';
  when no_data_found then return 'not_authorized';
  when invalid_parameter_value or check_violation or not_null_violation or invalid_text_representation or numeric_value_out_of_range or unique_violation or datetime_field_overflow or invalid_datetime_format then return 'invalid';
end;
$$;

create function public.add_commission_adjustment(p_studio_id uuid, p_practitioner_id uuid, p_currency text, p_kind text, p_amount_cents bigint, p_effective_on date,
  p_reason text, p_reverses_id uuid, p_request_id uuid) returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare v_actor uuid := public.commission_owner_actor(p_studio_id); v_id uuid; o record;
begin
  if v_actor is null then return public.commission_refusal(p_studio_id); end if;
  if p_request_id is null then return 'invalid'; end if;
  if exists (select 1 from public.commission_adjustments where studio_id = p_studio_id and request_id = p_request_id) then return 'saved'; end if;
  if not exists (select 1 from public.practitioners where id = p_practitioner_id and studio_id = p_studio_id)
     or not exists (select 1 from public.commission_settings where studio_id = p_studio_id) then return 'not_authorized'; end if;
  if p_reverses_id is not null then
    select * into o from public.commission_adjustments where id = p_reverses_id and studio_id = p_studio_id;
    if not found or o.practitioner_id <> p_practitioner_id or o.reverses_id is not null or o.amount_cents <> -p_amount_cents or o.currency <> p_currency or o.kind <> p_kind then return 'invalid'; end if;
    if exists (select 1 from public.commission_adjustments where reverses_id = p_reverses_id) then return 'already_reversed'; end if;
  end if;
  if p_effective_on is null or not isfinite(p_effective_on) or p_effective_on > (now() at time zone coalesce((select timezone from public.studios where id = p_studio_id), 'America/Toronto'))::date then return 'invalid'; end if;
  insert into public.commission_adjustments (studio_id, practitioner_id, currency, kind, amount_cents, effective_on, reason, reverses_id, request_id, created_by)
  values (p_studio_id, p_practitioner_id, p_currency, p_kind, p_amount_cents, p_effective_on, btrim(p_reason), p_reverses_id, p_request_id, v_actor) returning id into v_id;
  insert into public.commission_events (studio_id, actor_id, action, subject_id) values (p_studio_id, v_actor, 'adjustment_added', v_id);
  return 'saved';
exception when check_violation or not_null_violation then return 'invalid';
end;
$$;

-- Are these lines possible? Each names a payment, refund, finished visit or adjustment that exists for this person, once.
-- Over every statement of one person together, one payment never earns more than itself, a refund never takes back more than itself, and
-- something already in a statement only comes back as a correction.
create function public.commission_lines_ok(p_studio_id uuid, p_practitioner_id uuid, p_currency text, p_start date, p_end date, p_visits jsonb, p_lines jsonb) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
with line as (
  select l->>'key' as key, l->>'kind' as kind, (l->>'on')::date as on_day, (l->>'visit')::uuid as visit, (l->>'amount')::bigint as amount, abs(coalesce((l->>'qualifying')::bigint, 0)) as counts, coalesce(l->'detail', '{}'::jsonb) as detail,
         split_part(l->>'key', '|', 1) as source, (l->>'agreement')::uuid as agreement
    from jsonb_array_elements(p_lines) l
), prior as (
  select l.line_key as key, sum(l.amount_cents)::bigint as amount, abs(sum(l.qualifying_cents))::bigint as counts, min(l.appointment_id::text)::uuid as visit from public.commission_statement_lines l join public.commission_statements s on s.id = l.statement_id
   where s.studio_id = p_studio_id and s.practitioner_id = p_practitioner_id and s.currency = p_currency group by 1
), possible as (
  select e->>'key' || '|' || p_practitioner_id as key, (v->>'id')::uuid as visit, e->>'type' = 'refund' as back, (e->>'gross')::bigint as most
    from jsonb_array_elements(p_visits) v cross join jsonb_array_elements(v->'events') e
   where e->>'currency' = p_currency and (e->>'confirmed')::boolean and v->>'status' = 'completed'
     and exists (select 1 from jsonb_array_elements(coalesce(v->'set'->'people', v->'chart')) p where p->>'who' = p_practitioner_id::text)
  union all
  select 'done:' || (v->>'id') || '|' || p_practitioner_id, (v->>'id')::uuid, false, 200000 from jsonb_array_elements(p_visits) v
   where v->>'status' = 'completed' and exists (select 1 from jsonb_array_elements(coalesce(v->'set'->'people', v->'chart')) p where p->>'who' = p_practitioner_id::text)
)
select not exists (
  select 1 from line l left join prior o on o.key = l.key left join possible x on x.key = l.key
    left join public.commission_adjustments a on l.source = 'adjustment:' || a.id and a.studio_id = p_studio_id and a.practitioner_id = p_practitioner_id and a.currency = p_currency
   where not coalesce(
     l.on_day between p_start and p_end
     and l.key = l.source || '|' || p_practitioner_id
     and pg_column_size(l.detail) < 4000
     and not exists (select 1 from jsonb_object_keys(l.detail) k where k not in ('service', 'method', 'type', 'gross', 'tax', 'net', 'pay', 'month', 'share', 'pool', 'reason', 'was', 'now', 'first_on'))
     and (l.agreement is null or exists (select 1 from public.commission_agreements g where g.id = l.agreement and g.studio_id = p_studio_id and (g.practitioner_id is null or g.practitioner_id = p_practitioner_id)))
     and case
       when l.source like 'adjustment:%' then a.id is not null and o.key is null and l.visit is null and l.kind = a.kind and l.amount = a.amount_cents and l.counts = 0
       else l.kind in ('earned', 'refund', 'correction') and l.visit = coalesce(x.visit, o.visit)
         and (o.key is null or l.kind = 'correction') and (x.key is not null or o.key is not null)
         and l.counts <= greatest(coalesce(x.most, 0), coalesce(o.counts, 0)) + 1
         -- A set amount for a finished visit is exactly the amount in the agreement it names.
         and (l.source not like 'done:%' or o.key is not null or (l.counts = 0 and exists (select 1 from public.commission_agreements g cross join jsonb_array_elements(g.rules) u
               where g.id = l.agreement and u->'pay'->>'type' = 'fixed' and u->'pay'->>'earned' = 'completed' and (u->'pay'->>'cents')::bigint = l.amount)))
         -- Sharing whole cents can move one cent between people from one payment to the next.
         and case when coalesce(x.back, false) then coalesce(o.amount, 0) + l.amount between -x.most - 1 and 1 else coalesce(o.amount, 0) + l.amount between -1 and coalesce(x.most, 0) + 1 end
     end, false));
$$;

-- Freezes one practitioner's lines up to p_period_end. The lines come from the app's one calculator. Here they are bound
-- to what they were worked out from: if any payment, visit, agreement, adjustment or statement changed since, nothing is
-- saved and the owner is asked to look again. commission_lines_ok then refuses anything the records can't support.
create function public.finalize_commission_statement(p_studio_id uuid, p_practitioner_id uuid, p_currency text, p_period_start date, p_period_end date,
  p_livemode boolean, p_fingerprint text, p_lines jsonb, p_request_id uuid) returns table (result text, statement_id uuid)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare v_actor uuid := public.commission_owner_actor(p_studio_id); v_id uuid; v_earned bigint; v_adjust bigint; v_forward bigint; v_today date; v_visits jsonb;
begin
  if v_actor is null then return query select public.commission_refusal(p_studio_id), null::uuid; return; end if;
  if p_request_id is null then return query select 'invalid'::text, null::uuid; return; end if;
  select s.id into v_id from public.commission_statements s where s.studio_id = p_studio_id and s.request_id = p_request_id;
  if found then return query select 'finalized'::text, v_id; return; end if;
  if not exists (select 1 from public.practitioners p where p.id = p_practitioner_id and p.studio_id = p_studio_id) then return query select 'not_authorized'::text, null::uuid; return; end if;
  v_today := (now() at time zone coalesce((select st.timezone from public.studios st where st.id = p_studio_id), 'America/Toronto'))::date;
  if p_period_end is null or p_period_start is null or p_period_end < p_period_start or p_period_end > v_today or not isfinite(p_period_start) or jsonb_typeof(p_lines) is distinct from 'array' then
    return query select 'invalid'::text, null::uuid; return;
  end if;
  if exists (select 1 from public.commission_statements s where s.studio_id = p_studio_id and s.practitioner_id = p_practitioner_id and s.currency = p_currency and s.period_end >= p_period_start) then
    return query select 'already_finalized'::text, null::uuid; return;
  end if;
  if not public.commission_mode_ok(p_studio_id, p_livemode) then return query select 'invalid'::text, null::uuid; return; end if;
  v_visits := public.commission_visits(p_studio_id, p_livemode);
  if public.commission_fingerprint(p_studio_id, v_visits) is distinct from p_fingerprint then return query select 'changed'::text, null::uuid; return; end if;
  if not public.commission_lines_ok(p_studio_id, p_practitioner_id, p_currency, p_period_start, p_period_end, v_visits, p_lines) then return query select 'invalid'::text, null::uuid; return; end if;
  select coalesce(sum((l->>'amount')::bigint) filter (where l->>'kind' = 'earned'), 0), coalesce(sum((l->>'amount')::bigint) filter (where l->>'kind' <> 'earned'), 0)
    into v_earned, v_adjust from jsonb_array_elements(p_lines) l;
  select coalesce(sum(s.due_cents), 0) into v_forward from public.commission_statements s
   where s.studio_id = p_studio_id and s.practitioner_id = p_practitioner_id and s.currency = p_currency and s.due_cents < 0 and s.carried_into is null;
  insert into public.commission_statements (studio_id, practitioner_id, currency, period_start, period_end, earned_cents, adjustment_cents, brought_forward_cents, due_cents, source_fingerprint, request_id, finalized_by)
  values (p_studio_id, p_practitioner_id, p_currency, p_period_start, p_period_end, v_earned, v_adjust, v_forward, v_earned + v_adjust + v_forward, p_fingerprint, p_request_id, v_actor) returning id into v_id;
  insert into public.commission_statement_lines (statement_id, studio_id, line_key, position, occurred_on, kind, appointment_id, agreement_id, qualifying_cents, amount_cents, detail)
  select v_id, p_studio_id, l.value->>'key', (l.ordinality - 1)::integer, (l.value->>'on')::date, l.value->>'kind', (l.value->>'visit')::uuid, (l.value->>'agreement')::uuid,
         coalesce((l.value->>'qualifying')::bigint, 0), (l.value->>'amount')::bigint, coalesce(l.value->'detail', '{}'::jsonb)
    from jsonb_array_elements(p_lines) with ordinality l;
  update public.commission_statements s set carried_into = v_id
   where s.studio_id = p_studio_id and s.practitioner_id = p_practitioner_id and s.currency = p_currency and s.due_cents < 0 and s.carried_into is null and s.id <> v_id;
  insert into public.commission_events (studio_id, actor_id, action, subject_id, detail) values (p_studio_id, v_actor, 'statement_finalized', v_id,
    jsonb_build_object('practitioner_id', p_practitioner_id, 'period_end', p_period_end));
  return query select 'finalized'::text, v_id;
exception when check_violation or not_null_violation or foreign_key_violation or unique_violation or invalid_text_representation or numeric_value_out_of_range or datetime_field_overflow or invalid_datetime_format then
  return query select 'invalid'::text, null::uuid;
end;
$$;

create function public.record_commission_payment(p_studio_id uuid, p_statement_id uuid, p_paid_on date, p_method text, p_request_id uuid) returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare v_actor uuid := public.commission_owner_actor(p_studio_id); s record; v_id uuid;
begin
  if v_actor is null then return public.commission_refusal(p_studio_id); end if;
  if p_request_id is null then return 'invalid'; end if;
  -- A repeated request is the same payment only while it still stands for the same statement.
  select p.statement_id = p_statement_id and p.voided_at is null as same into s from public.commission_payments p where p.studio_id = p_studio_id and p.request_id = p_request_id;
  if found then return case when s.same then 'recorded' else 'invalid' end; end if;
  select * into s from public.commission_statements where id = p_statement_id and studio_id = p_studio_id;
  if not found then return 'not_authorized'; end if;
  if s.due_cents <= 0 then return 'nothing_due'; end if;
  if exists (select 1 from public.commission_payments where statement_id = p_statement_id and voided_at is null) then return 'already_paid'; end if;
  if p_paid_on is null or not isfinite(p_paid_on) or p_paid_on > (now() at time zone coalesce((select timezone from public.studios where id = p_studio_id), 'America/Toronto'))::date then return 'invalid'; end if;
  insert into public.commission_payments (studio_id, statement_id, amount_cents, paid_on, method, request_id, recorded_by)
  values (p_studio_id, p_statement_id, s.due_cents, p_paid_on, p_method, p_request_id, v_actor) returning id into v_id;
  insert into public.commission_events (studio_id, actor_id, action, subject_id) values (p_studio_id, v_actor, 'payment_recorded', v_id);
  return 'recorded';
exception when check_violation or not_null_violation then return 'invalid';
end;
$$;

create function public.void_commission_payment(p_studio_id uuid, p_payment_id uuid, p_reason text) returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare v_actor uuid := public.commission_owner_actor(p_studio_id); v_id uuid;
begin
  if v_actor is null then return public.commission_refusal(p_studio_id); end if;
  if char_length(btrim(coalesce(p_reason, ''))) not between 1 and 500 then return 'invalid'; end if;
  update public.commission_payments set voided_at = now(), voided_by = v_actor, void_reason = btrim(p_reason)
   where id = p_payment_id and studio_id = p_studio_id and voided_at is null returning id into v_id;
  if v_id is null then return 'not_found'; end if;
  insert into public.commission_events (studio_id, actor_id, action, subject_id) values (p_studio_id, v_actor, 'payment_voided', v_id);
  return 'voided';
end;
$$;

do $$
declare f text;
begin
  foreach f in array array['commission_visits(uuid,boolean)', 'commission_unlinked(uuid,boolean)', 'commission_fingerprint(uuid,jsonb)', 'commission_owner_actor(uuid)', 'commission_refusal(uuid)', 'commission_mode_ok(uuid,boolean)',
    'commission_records(uuid,boolean)', 'commission_own_source(uuid,uuid,boolean)', 'commission_lines_ok(uuid,uuid,text,date,date,jsonb,jsonb)', 'commission_access(uuid)',
    'commission_source(uuid,boolean)', 'save_commission_settings(uuid,integer,boolean,date,text,date,boolean)', 'add_commission_agreement(uuid,uuid,integer,date,date,jsonb,boolean,uuid)',
    'save_visit_contributions(uuid,jsonb,uuid)', 'add_commission_adjustment(uuid,uuid,text,text,bigint,date,text,uuid,uuid)',
    'finalize_commission_statement(uuid,uuid,text,date,date,boolean,text,jsonb,uuid)', 'record_commission_payment(uuid,uuid,date,text,uuid)', 'void_commission_payment(uuid,uuid,text)'] loop
    execute 'revoke execute on function public.' || f || ' from public, anon, authenticated, service_role';
  end loop;
end;
$$;
grant execute on function public.commission_access(uuid), public.commission_source(uuid, boolean),
  public.save_commission_settings(uuid, integer, boolean, date, text, date, boolean),
  public.add_commission_agreement(uuid, uuid, integer, date, date, jsonb, boolean, uuid),
  public.save_visit_contributions(uuid, jsonb, uuid),
  public.add_commission_adjustment(uuid, uuid, text, text, bigint, date, text, uuid, uuid),
  public.finalize_commission_statement(uuid, uuid, text, date, date, boolean, text, jsonb, uuid),
  public.record_commission_payment(uuid, uuid, date, text, uuid),
  public.void_commission_payment(uuid, uuid, text) to authenticated;
grant execute on function public.commission_own_source(uuid, uuid, boolean) to service_role;
commit;
