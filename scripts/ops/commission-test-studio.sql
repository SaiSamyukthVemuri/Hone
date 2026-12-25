-- A made-up studio for trying commission tracking on Kappa, and the same data the browser tests use. Every name, visit and
-- payment is invented. Nothing here reaches Stripe, and no email or text is sent.
--
-- It only adds one studio. It refuses to run in a database that has ever taken a real card payment (live, succeeded and with
-- a Stripe payment id; Kappa's demo history has no such id), so it cannot run in production. It refuses anyone who has no
-- sign-in yet.
--
--   select pg_temp.commission_test_studio('owner@example.test', 'ava@example.test', p_second_email => 'ben@example.test', p_desk_email => 'desk@example.test');
--
-- Use sign-ins made for testing: anyone who already belongs to a studio is asked which one to open at their next sign-in.
-- owner_email signs in and sees everything. member_email (optional) signs in as Ava and sees only Ava's earnings.
-- second_email (optional) signs in as Ben and sees only Ben's. desk_email (optional) signs in at the front desk and sees none.
-- To take it away again: select pg_temp.remove_commission_test_studio(); It removes that one studio's rows and nothing else.
-- To only hide it: take the studio out of the commissions rollout in Admin.
create or replace function pg_temp.commission_test_studio(p_owner_email text, p_member_email text default null, p_studio uuid default null, p_second_email text default null, p_desk_email text default null) returns uuid
language plpgsql as $seed$
declare
  studio uuid := coalesce(p_studio, gen_random_uuid());
  owner_user uuid; member_user uuid; second_user uuid; desk_user uuid;
  owner_id uuid; ava uuid; ben uuid; cleo uuid;
  long_service uuid; short_service uuid; laser_service uuid;
  zone text := 'America/Toronto';
  today date; month0 date; month1 date; month2 date;
  people uuid[]; clients uuid[] := '{}'; c uuid; v uuid; pay uuid; bill uuid; st uuid; r record; ag uuid; src jsonb; lines jsonb; word text;
begin
  -- Test suites leave live-looking rows in throwaway databases, so they alone switch this check off for their session.
  if coalesce(current_setting('hone.throwaway_database', true), '') <> 'yes' and exists (select 1 from public.payment_charge_attempts where stripe_livemode and status = 'succeeded' and stripe_payment_intent_id is not null) then
    raise exception 'This database has real card payments. The test studio is for Kappa and local databases only.';
  end if;
  select id into owner_user from auth.users where lower(email) = lower(p_owner_email);
  if owner_user is null then raise exception 'No sign-in exists for the owner. Use an address that can already sign in here.'; end if;
  if p_member_email is not null then
    select id into member_user from auth.users where lower(email) = lower(p_member_email);
    if member_user is null or member_user = owner_user then raise exception 'The practitioner needs a different address that can already sign in here.'; end if;
  end if;
  if p_second_email is not null then
    select id into second_user from auth.users where lower(email) = lower(p_second_email);
    if second_user is null or second_user = owner_user or second_user is not distinct from member_user then raise exception 'The second practitioner needs a different address that can already sign in here.'; end if;
  end if;
  if p_desk_email is not null then
    select id into desk_user from auth.users where lower(email) = lower(p_desk_email);
    if desk_user is null or desk_user = owner_user or desk_user is not distinct from member_user or desk_user is not distinct from second_user then raise exception 'The front desk needs a different address that can already sign in here.'; end if;
  end if;

  if p_studio is null then
    insert into public.studios (id, name, slug, owner_email, timezone, send_confirmation_emails, send_24h_reminders, send_2h_reminders)
    values (studio, 'Commission Test Studio', 'commission-test-studio', p_owner_email, zone, false, false, false);
    insert into public.practitioners (studio_id, user_id, display_name, email, role, active, terms_accepted_at, terms_version, privacy_accepted_at, privacy_version)
    values (studio, owner_user, 'Test Owner', p_owner_email, 'owner', true, now(), '2026-05-22', now(), '2026-05-22');
  else
    select timezone into zone from public.studios where id = studio;
  end if;
  insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference)
  values (studio, 'CA', 'cad', 'operator', 'made-up commission test studio') on conflict (studio_id) do nothing;
  -- A new studio normally tells Hone's team by email. This one is made up.
  delete from public.studio_signup_alerts where studio_id = studio;
  select id into owner_id from public.practitioners where studio_id = studio and role = 'owner' and user_id = owner_user;
  insert into public.practitioners (studio_id, user_id, display_name, email, role, active, terms_accepted_at, terms_version, privacy_accepted_at, privacy_version)
  values (studio, member_user, 'Ava Test', coalesce(p_member_email, 'ava@example.test'), 'practitioner', true, now(), '2026-05-22', now(), '2026-05-22') returning id into ava;
  insert into public.practitioners (studio_id, user_id, display_name, email, role, active, terms_accepted_at, terms_version, privacy_accepted_at, privacy_version)
  values (studio, second_user, 'Ben Test', coalesce(p_second_email, 'ben@example.test'), 'practitioner', true, now(), '2026-05-22', now(), '2026-05-22') returning id into ben;
  insert into public.practitioners (studio_id, display_name, email, role, active) values (studio, 'Cleo Test', 'cleo@example.test', 'practitioner', true) returning id into cleo;
  insert into public.services (studio_id, name, modality, default_duration_minutes, price_cents, active) values (studio, 'Electrolysis 60 min', 'electrolysis', 60, 15000, true) returning id into long_service;
  insert into public.services (studio_id, name, modality, default_duration_minutes, price_cents, active) values (studio, 'Electrolysis 30 min', 'electrolysis', 30, 9000, true) returning id into short_service;
  insert into public.services (studio_id, name, modality, default_duration_minutes, price_cents, active) values (studio, 'Laser full legs', 'laser', 60, 30000, true) returning id into laser_service;
  for r in select unnest(array['Sample Client One', 'Sample Client Two', 'Sample Client Three', 'Sample Client Four', 'Sample Client Five', 'Sample Client Six']) as name loop
    insert into public.clients (studio_id, name) values (studio, r.name) returning id into c;
    clients := clients || c;
  end loop;
  insert into public.platform_rollouts (key, mode) values ('commissions', 'pilot') on conflict (key) do update set mode = 'pilot' where platform_rollouts.mode = 'off';
  insert into public.platform_rollout_studios (rollout_key, studio_id) values ('commissions', studio) on conflict do nothing;
  if desk_user is not null then
    update public.platform_rollouts set mode = 'pilot' where key = 'front_desk' and mode = 'off';
    insert into public.platform_rollout_studios (rollout_key, studio_id) values ('front_desk', studio) on conflict do nothing;
    insert into public.studio_front_desk_seats (studio_id, seats, source, reason, granted_by_admin) values (studio, 1, 'pilot', 'made-up commission test studio', 'made-up@example.test');
    insert into public.studio_receptionists (studio_id, user_id, display_name, email) values (studio, desk_user, 'Front Desk Test', p_desk_email);
  end if;

  today := (now() at time zone zone)::date;
  month0 := date_trunc('month', today)::date; month1 := (month0 - interval '1 month')::date; month2 := (month0 - interval '2 months')::date;

  -- Past visits and payments need past times, which the payment triggers replace with now(). This applies to this one
  -- transaction only, and only to the new studio's rows.
  set local session_replication_role = replica;
  create temp table plan (n serial, on_day date, who uuid, service uuid, status text default 'completed', charted boolean default true, second uuid, minutes integer default 60, minutes2 integer) on commit drop;
  create temp table paid (n integer, method text, cents integer, tax integer default 0, on_day date, back integer, back_on date, waiting boolean default false, reference integer) on commit drop;

  -- Ava, 40%. Two earlier months, each closed in a statement below.
  insert into plan (n, on_day, who, service) values (1, month2 + 4, ava, long_service), (2, month2 + 11, ava, long_service), (3, month2 + 19, ava, short_service), (4, month1 + 3, ava, long_service), (5, month1 + 12, ava, laser_service), (6, month1 + 20, ava, long_service);
  insert into paid (n, method, cents, on_day) values (1, 'card', 15000, month2 + 4), (2, 'cash', 15000, month2 + 11), (3, 'card', 9000, month2 + 19), (4, 'card', 15000, month1 + 3), (5, 'card', 30000, month1 + 12), (6, 'cash', 15000, month1 + 20);
  -- This month. A refund of last month's visit, tax, a discount, a part payment, a part refund, a full refund, an e-transfer, one still waiting, unpaid, paid before the visit is finished, and waived.
  update paid set back = 5000, back_on = month0 where n = 5;
  insert into plan (n, on_day, who, service, status) values (7, month0, ava, long_service, 'completed'), (8, month0, ava, long_service, 'completed'), (9, month0, ava, long_service, 'completed'), (10, month0, ava, laser_service, 'completed'),
    (11, month0, ava, short_service, 'completed'), (12, month0, ava, long_service, 'completed'), (13, month0, ava, long_service, 'completed'), (14, month0, ava, long_service, 'completed'), (15, today, ava, long_service, 'confirmed'), (16, month0, ava, long_service, 'completed');
  insert into paid (n, method, cents, tax, on_day, back, back_on, waiting, reference) values
    (7, 'card', 16950, 1950, month0, null, null, false, null), (8, 'cash', 12000, 0, month0, null, null, false, 15000), (9, 'card', 5000, 0, month0, null, null, false, null), (9, 'cash', 4000, 0, month0, null, null, false, null),
    (10, 'card', 30000, 0, month0, 5000, month0, false, null), (11, 'card', 9000, 0, month0, 9000, month0, false, null), (12, 'e_transfer', 15000, 0, month0, null, null, false, null), (13, 'e_transfer', 15000, 0, month0, null, null, true, null), (15, 'card', 15000, 0, today, null, null, false, null), (16, 'waived', 15000, 0, month0, null, null, false, null);
  -- Ben, 35%, then from this month 45% on 60 minute electrolysis and 35% on the rest.
  insert into plan (n, on_day, who, service) values (20, month1 + 5, ben, long_service), (21, month0, ben, long_service), (22, month0, ben, short_service), (23, month0, ben, laser_service);
  insert into paid (n, method, cents, on_day) values (20, 'card', 15000, month1 + 5), (21, 'card', 15000, month0), (22, 'cash', 9000, month0), (23, 'card', 30000, month0);
  -- Cleo, 35% up to $5,000 in a month, then 45%. Last month passes the step: $6,000 pays $2,200.
  insert into plan (n, on_day, who, service) select 30 + g, month1 + 1 + g * 3, cleo, laser_service from generate_series(1, 4) g;
  insert into paid (n, method, cents, on_day) select 30 + g, 'card', 150000, month1 + 1 + g * 3 from generate_series(1, 4) g;
  insert into plan (n, on_day, who, service) values (35, month0, cleo, laser_service);
  insert into paid (n, method, cents, on_day) values (35, 'card', 120000, month0);
  -- Shared: one the owner has to confirm, and one shared as a pool. Then a visit with no chart, and one charted by someone other than the person booked.
  insert into plan (n, on_day, who, service, second, minutes, minutes2) values (40, month0, ava, laser_service, ben, 60, 30), (41, month1 + 15, ben, laser_service, cleo, 60, 30);
  insert into plan (n, on_day, who, service, charted) values (42, month0, ben, long_service, false);
  insert into plan (n, on_day, who, service, second, minutes) values (43, month0, ben, short_service, cleo, null);
  insert into paid (n, method, cents, on_day) values (40, 'card', 30000, month0), (41, 'card', 30000, month1 + 15), (42, 'card', 15000, month0), (43, 'cash', 9000, month0);

  for r in select p.*, row_number() over (partition by p.on_day, p.who order by p.n) as slot from plan p order by p.n loop
    v := gen_random_uuid();
    insert into public.appointments (id, studio_id, practitioner_id, client_id, service_id, starts_at, ends_at, duration_minutes, status, buffer_minutes_snapshot, blocked_ends_at)
    values (v, studio, r.who, clients[1 + r.n % 6], r.service, (r.on_day + make_time(7, 0, 0) + r.slot * interval '65 minutes') at time zone zone, (r.on_day + make_time(8, 0, 0) + r.slot * interval '65 minutes') at time zone zone, 60, r.status, 0,
            (r.on_day + make_time(8, 0, 0) + r.slot * interval '65 minutes') at time zone zone);
    st := null;
    for people in select array[x.who, x.m] from (values (case when r.n = 43 then r.second else r.who end, null::uuid), (case when r.n <> 43 then r.second end, null::uuid)) x(who, m) where x.who is not null and (r.charted or r.status <> 'completed') loop
      pay := gen_random_uuid(); st := coalesce(st, pay);
      insert into public.sessions (id, studio_id, client_id, practitioner_id, performed_by_practitioner_id, modality, appointment_id) values (pay, studio, clients[1 + r.n % 6], r.who, people[1], 'electrolysis', v);
      insert into public.session_blocks (studio_id, session_id, sort_order, minutes_performed) values (studio, pay, 1, case when people[1] = r.second and r.n <> 43 then r.minutes2 else coalesce(r.minutes, 30) end);
    end loop;
    if r.n = 42 then
      -- A chart that was started and then removed: the payment stays, and nobody is named.
      st := gen_random_uuid();
      insert into public.sessions (id, studio_id, client_id, practitioner_id, performed_by_practitioner_id, modality, appointment_id, deleted_at) values (st, studio, clients[1], r.who, r.who, 'electrolysis', v, now());
    end if;
    for pay, word, src in select gen_random_uuid(), p.method, to_jsonb(p) from paid p where p.n = r.n loop
      declare
        at_time timestamptz := ((src->>'on_day')::date + make_time(12, 0, 0) + r.n * interval '1 minute') at time zone zone;
        back_time timestamptz := ((src->>'back_on')::date + make_time(13, 0, 0) + r.n * interval '1 minute') at time zone zone;
        cents integer := (src->>'cents')::integer; tax integer := (src->>'tax')::integer; back integer := (src->>'back')::integer;
      begin
        if word = 'card' then
          insert into public.payment_charge_attempts (id, studio_id, charge_reason, client_id, appointment_id, session_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode, charged_at, created_at, tax_settings_id, tax_date, subtotal_cents, tax_cents)
          values (pay, studio, 'session_payment', clients[1 + r.n % 6], v, st, owner_id, cents, 'cad', 'succeeded', false, at_time, at_time, case when tax > 0 then gen_random_uuid() end, case when tax > 0 then (src->>'on_day')::date end, case when tax > 0 then cents - tax end, case when tax > 0 then tax end);
          if back is not null then
            insert into public.payment_refunds (studio_id, appointment_id, attempt_id, amount_cents, currency, kind, reason, status, submission_id, requested_by_practitioner_id, requested_at, confirmed_at)
            values (studio, v, pay, back, 'cad', 'payment_reversal', 'Made-up refund', 'succeeded', gen_random_uuid(), owner_id, back_time, back_time);
            update public.payment_charge_attempts set refund_status = 'succeeded', refund_amount_cents = back, refunded_at = back_time where id = pay;
          end if;
        elsif word in ('cash', 'waived') then
          insert into public.appointment_settlements (id, studio_id, appointment_id, method, amount_cents, currency, recorded_by_practitioner_id, recorded_at, created_at, quoted_amount_cents, reference_fee_cents, fee_adjustment_reason)
          values (pay, studio, v, case word when 'cash' then 'paid_cash' else 'waived' end, cents, 'cad', owner_id, at_time, at_time, cents, (src->>'reference')::integer, case when src->>'reference' is not null then 'Made-up discount' end);
        else
          bill := gen_random_uuid();
          insert into public.visit_bills (id, studio_id, appointment_id, currency, total_cents, created_by_practitioner_id, created_at) values (bill, studio, v, 'cad', cents, owner_id, at_time);
          insert into public.visit_external_payments (id, studio_id, appointment_id, bill_id, method, amount_cents, currency, state, submission_id, recorded_by_practitioner_id, recorded_at, confirmed_by_practitioner_id, confirmed_at)
          values (pay, studio, v, bill, 'paid_e_transfer', cents, 'cad', case when (src->>'waiting')::boolean then 'pending_confirmation' else 'confirmed' end, gen_random_uuid(), owner_id, at_time,
                  case when not (src->>'waiting')::boolean then owner_id end, case when not (src->>'waiting')::boolean then at_time end);
        end if;
      end;
    end loop;
    if r.n = 41 then ag := v; end if;
  end loop;
  set local session_replication_role = origin;

  -- From here everything goes through the owner's own commands, exactly as the screens do.
  perform set_config('request.jwt.claims', json_build_object('sub', owner_user, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', owner_user::text, true);
  foreach word in array array[
    public.save_commission_settings(studio, 0, true, month2, 'month', '2024-01-01', true),
    public.add_commission_agreement(studio, null, 0, month2, null, '[{"id":"all","for":{"all":true},"pay":{"type":"percent","bps":3000}}]', false, gen_random_uuid()),
    public.add_commission_agreement(studio, ava, 0, month2, null, '[{"id":"all","for":{"all":true},"pay":{"type":"percent","bps":4000}}]', false, gen_random_uuid()),
    public.add_commission_agreement(studio, ben, 0, month2, null, '[{"id":"all","for":{"all":true},"pay":{"type":"percent","bps":3500}}]', false, gen_random_uuid()),
    public.add_commission_agreement(studio, ben, 1, month0, null, jsonb_build_array(jsonb_build_object('id', 'long', 'for', jsonb_build_object('services', jsonb_build_array(long_service)), 'pay', jsonb_build_object('type', 'percent', 'bps', 4500)),
      '{"id":"all","for":{"all":true},"pay":{"type":"percent","bps":3500}}'::jsonb), false, gen_random_uuid()),
    public.add_commission_agreement(studio, cleo, 0, month2, null, '[{"id":"all","for":{"all":true},"pay":{"type":"tiers","tiers":[{"from_cents":0,"bps":3500},{"from_cents":500000,"bps":4500}]}}]', false, gen_random_uuid()),
    public.save_visit_contributions(studio, jsonb_build_array(jsonb_build_object('visit', ag, 'expected_version', 0, 'mode', 'pool', 'pool_bps', 4000, 'split', 'time', 'people',
      jsonb_build_array(jsonb_build_object('who', ben, 'minutes', 60), jsonb_build_object('who', cleo, 'minutes', 30)))), gen_random_uuid()),
    public.add_commission_adjustment(studio, ava, 'cad', 'bonus', 5000, month0, 'Covered an extra Saturday', null, gen_random_uuid())] loop
    if word <> 'saved' then raise exception 'The test studio could not be set up: %', word; end if;
  end loop;

  -- Ava's two earlier months, closed. Her rate is a plain 40%, so the lines can be written here.
  -- commission_lines_ok checks them, and the browser test proves the app works out the same amounts.
  select id into ag from public.commission_agreements where studio_id = studio and practitioner_id = ava;
  for r in select month2 as first, month1 - 1 as last union all select month1, month0 - 1 order by 1 loop
    src := public.commission_source(studio, false);
    select coalesce(jsonb_agg(jsonb_build_object('key', e->>'key' || '|' || ava, 'on', e->>'on', 'kind', 'earned', 'visit', x->>'id', 'agreement', ag, 'qualifying', (e->>'gross')::integer, 'amount', (e->>'gross')::integer * 40 / 100,
        'detail', jsonb_build_object('service', x->>'service', 'type', 'payment', 'method', e->>'method', 'gross', (e->>'gross')::integer, 'tax', 0, 'net', (e->>'gross')::integer, 'pay', '{"type":"percent","bps":4000}'::jsonb)) order by e->>'at'), '[]') into lines
      from jsonb_array_elements(src->'visits') x cross join jsonb_array_elements(x->'events') e
     where x->>'booked' = ava::text and e->>'type' = 'payment' and (e->>'on')::date between r.first and r.last;
    select f.result, f.statement_id into word, v from public.finalize_commission_statement(studio, ava, 'cad', r.first, r.last, false, src->>'fingerprint', lines, gen_random_uuid()) f;
    if word <> 'finalized' then raise exception 'The test statement could not be made final: %', word; end if;
    -- The first month is paid. The second is left to pay.
    if r.first = month2 then
      word := public.record_commission_payment(studio, v, month1, 'e_transfer', gen_random_uuid());
      if word <> 'recorded' then raise exception 'The test payment could not be recorded: %', word; end if;
    end if;
  end loop;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  return studio;
end;
$seed$;

-- Money records normally can't be deleted, so the guards are off inside this one call. Every delete names this studio's id.
create or replace function pg_temp.remove_commission_test_studio() returns text
language plpgsql as $remove$
declare v_studio uuid; t record;
begin
  select id into v_studio from public.studios where slug = 'commission-test-studio' and name = 'Commission Test Studio';
  if v_studio is null then return 'nothing to remove'; end if;
  set local session_replication_role = replica;
  -- Rows that belong to this studio only through a parent row go first, since nothing cascades here.
  for t in select ch.relname as child, pa.relname as parent, k.attname as child_key, i.attname as parent_key
             from pg_constraint f join pg_class ch on ch.oid = f.conrelid join pg_class pa on pa.oid = f.confrelid
             join pg_attribute k on k.attrelid = f.conrelid and k.attnum = f.conkey[1] join pg_attribute i on i.attrelid = f.confrelid and i.attnum = f.confkey[1]
            where f.contype = 'f' and f.confdeltype = 'c' and cardinality(f.conkey) = 1 and ch.relnamespace = 'public'::regnamespace and pa.relnamespace = 'public'::regnamespace
              and exists (select 1 from pg_attribute a where a.attrelid = pa.oid and a.attname = 'studio_id' and a.atttypid = 'uuid'::regtype and not a.attisdropped)
              and not exists (select 1 from pg_attribute a where a.attrelid = ch.oid and a.attname = 'studio_id' and not a.attisdropped) loop
    execute format('delete from public.%I c using public.%I p where c.%I = p.%I and p.studio_id = $1', t.child, t.parent, t.child_key, t.parent_key) using v_studio;
  end loop;
  for t in select c.table_name from information_schema.columns c join information_schema.tables b on b.table_schema = c.table_schema and b.table_name = c.table_name and b.table_type = 'BASE TABLE'
            where c.table_schema = 'public' and c.column_name = 'studio_id' and c.udt_name = 'uuid' loop
    execute format('delete from public.%I where studio_id = $1', t.table_name) using v_studio;
  end loop;
  delete from public.studios where id = v_studio;
  set local session_replication_role = origin;
  return 'removed';
end;
$remove$;
