-- Made-up practices for trying insurance on Kappa, and the same data the browser test uses. Every name, number, visit and payment is
-- invented. Nothing here reaches an insurer or Stripe, and no email or text is sent.
--
-- It only adds studios. It refuses to run in a database that has ever taken a real card payment, so it cannot run in production,
-- and it refuses an owner or a practitioner who has no sign-in yet.
--
--   select pg_temp.insurance_test_studio('US', 'owner@example.test', 'practitioner@example.test');
--   select pg_temp.insurance_test_studio('CA', 'owner@example.test', 'practitioner@example.test');
--
-- US: "Insurance Test Practice US". Billing details and codes are filled in and insurance is OFF, so the owner turns it on and
--     goes through every step. Client "Uma Sample" has a finished visit from yesterday and one booked in two days.
-- CA: "Insurance Test Practice Canada". Insurance is on, with one claim in each situation, so every screen has something on it.
-- Both use the made-up procedure code EX175. member_email is optional; that person signs in as Dana, with a 40% commission.
-- To take them away again: select pg_temp.remove_insurance_test_studios(); It removes these two studios' rows and nothing else.
-- Uploaded files stay in the private bucket. To only hide insurance: take the studio out of the insurance rollout in Admin.
create or replace function pg_temp.insurance_test_studio(p_country text, p_owner_email text, p_member_email text default null, p_studio uuid default null) returns uuid
language plpgsql as $seed$
declare
  us boolean := p_country = 'US';
  studio uuid := coalesce(p_studio, gen_random_uuid());
  owner_user uuid; member_user uuid; owner_id uuid; dana uuid; hour_visit uuid; short_visit uuid; payer uuid := gen_random_uuid(); payer2 uuid := gen_random_uuid();
  zone text := case when p_country = 'US' then 'America/New_York' else 'America/Toronto' end;
  money text := case when p_country = 'US' then 'usd' else 'cad' end;
  today date; clients uuid[] := '{}'; c uuid; v uuid; k uuid; a uuid; se uuid; r record; word text; got record; claim uuid; n integer := 0;
  lines jsonb := '[{"code":"EX175","text":"Electrolysis, 60 minutes","units":"4"}]';
begin
  if p_country not in ('US', 'CA') then raise exception 'The country is US or CA.'; end if;
  -- Test suites leave live-looking rows in throwaway databases, so they alone switch this check off for their session.
  if coalesce(current_setting('hone.throwaway_database', true), '') <> 'yes' and exists (select 1 from public.payment_charge_attempts where stripe_livemode and status = 'succeeded') then
    raise exception 'This database has real card payments. The test practices are for Kappa and local databases only.';
  end if;
  select id into owner_user from auth.users where lower(email) = lower(p_owner_email);
  if owner_user is null then raise exception 'No sign-in exists for the owner. Use an address that can already sign in here.'; end if;
  if p_member_email is not null then
    select id into member_user from auth.users where lower(email) = lower(p_member_email);
    if member_user is null or member_user = owner_user then raise exception 'The practitioner needs a different address that can already sign in here.'; end if;
  end if;

  if p_studio is null then
    insert into public.studios (id, name, slug, owner_email, timezone, send_confirmation_emails, send_24h_reminders, send_2h_reminders)
    values (studio, case when us then 'Insurance Test Practice US' else 'Insurance Test Practice Canada' end, case when us then 'insurance-test-us' else 'insurance-test-canada' end, p_owner_email, zone, false, false, false);
    insert into public.practitioners (studio_id, user_id, display_name, email, role, active, terms_accepted_at, terms_version, privacy_accepted_at, privacy_version)
    values (studio, owner_user, 'Test Owner', p_owner_email, 'owner', true, now(), '2026-05-22', now(), '2026-05-22');
  else
    select timezone into zone from public.studios where id = studio;
  end if;
  insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference)
  values (studio, p_country, money, 'operator', 'made-up insurance test practice') on conflict (studio_id) do nothing;
  -- A new studio normally tells Hone's team by email. This one is made up.
  delete from public.studio_signup_alerts where studio_id = studio;
  select id into owner_id from public.practitioners where studio_id = studio and role = 'owner' and user_id = owner_user;
  insert into public.practitioners (studio_id, user_id, display_name, email, role, active, terms_accepted_at, terms_version, privacy_accepted_at, privacy_version)
  values (studio, member_user, 'Dana Test', coalesce(p_member_email, 'dana@example.test'), 'practitioner', true, now(), '2026-05-22', now(), '2026-05-22') returning id into dana;
  insert into public.services (studio_id, name, modality, default_duration_minutes, price_cents, active) values (studio, 'Electrolysis 60 min', 'electrolysis', 60, 20000, true) returning id into hour_visit;
  insert into public.services (studio_id, name, modality, default_duration_minutes, price_cents, active) values (studio, 'Electrolysis 90 min', 'electrolysis', 90, 30000, true) returning id into short_visit;
  for r in select * from unnest(case when us then array['Uma Sample', 'Sol Sample'] else array['Ana Sample', 'Bea Sample', 'Cal Sample', 'Dee Sample', 'Eli Sample', 'Fay Sample', 'Gus Sample'] end) as name loop
    n := n + 1;
    insert into public.clients (studio_id, name, date_of_birth, address, phone) values (studio, r.name, date '1990-01-01' + n * 100, n || case when us then ' Example Street, Albany NY 12207' else ' Example Street, Toronto ON M5V 1A1' end, null) returning id into c;
    clients := clients || c;
  end loop;
  foreach word in array array['insurance', 'commissions'] loop
    insert into public.platform_rollouts (key, mode) values (word, 'pilot') on conflict (key) do update set mode = 'pilot' where platform_rollouts.mode = 'off';
    insert into public.platform_rollout_studios (rollout_key, studio_id) values (word, studio) on conflict do nothing;
  end loop;

  today := (now() at time zone zone)::date;
  -- Finished visits need past times and finished charts, which the triggers replace with now(). Off for these rows only.
  set local session_replication_role = replica;
  create temp table if not exists made (n integer, visit uuid) on commit drop;
  delete from made;
  create temp table if not exists plan (n integer, client integer, on_day date, service uuid, done boolean, minutes integer) on commit drop;
  delete from plan;
  if us then
    insert into plan values (1, 1, today - 1, hour_visit, true, 60), (2, 1, today + 2, hour_visit, false, null), (3, 1, today + 9, hour_visit, false, null), (4, 2, today - 1, hour_visit, true, 60), (5, 2, today + 2, hour_visit, false, null);
  else
    insert into plan values (1, 1, today - 20, hour_visit, true, 60), (2, 2, today - 18, hour_visit, true, 60), (3, 3, today - 16, short_visit, true, 90), (4, 4, today - 14, hour_visit, true, 60), (5, 5, today - 12, hour_visit, true, 60), (6, 6, today - 10, hour_visit, true, 60),
      (7, 1, today - 6, hour_visit, true, 60), (8, 1, today + 1, hour_visit, false, null), (9, 2, today + 1, hour_visit, false, null), (10, 6, today + 2, hour_visit, false, null), (11, 7, today + 2, hour_visit, false, null);
  end if;
  for r in select p.*, row_number() over (partition by p.on_day order by p.n) as slot, (select default_duration_minutes from public.services s where s.id = p.service) as long from plan p order by p.n loop
    v := gen_random_uuid();
    insert into public.appointments (id, studio_id, practitioner_id, client_id, service_id, starts_at, ends_at, duration_minutes, status, buffer_minutes_snapshot, blocked_ends_at)
    values (v, studio, dana, clients[r.client], r.service, (r.on_day + make_time(8, 0, 0) + r.slot * interval '100 minutes') at time zone zone, (r.on_day + make_time(8, 0, 0) + r.slot * interval '100 minutes' + r.long * interval '1 minute') at time zone zone, r.long,
            case when r.done then 'completed' else 'confirmed' end, 0, (r.on_day + make_time(8, 0, 0) + r.slot * interval '100 minutes' + r.long * interval '1 minute') at time zone zone);
    insert into made values (r.n, v);
    if r.done then
      se := gen_random_uuid();
      insert into public.sessions (id, studio_id, client_id, practitioner_id, performed_by_practitioner_id, modality, appointment_id, chart_completed_at, chart_completed_by)
      values (se, studio, clients[r.client], dana, dana, 'electrolysis', v, now(), dana);
      insert into public.session_blocks (studio_id, session_id, sort_order, minutes_performed) values (studio, se, 1, r.minutes);
    end if;
  end loop;
  set local session_replication_role = origin;

  -- From here everything goes through the owner's own commands, exactly as the screens do.
  perform set_config('request.jwt.claims', json_build_object('sub', owner_user, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', owner_user::text, true);
  perform pg_temp.must(public.save_commission_settings(studio, 0, true, (date_trunc('month', today) - interval '2 months')::date, 'month', '2024-01-01', true));
  perform pg_temp.must(public.add_commission_agreement(studio, dana, 0, (date_trunc('month', today) - interval '2 months')::date, null, '[{"id":"all","for":{"all":true},"pay":{"type":"percent","bps":4000}}]', false, gen_random_uuid()));
  perform pg_temp.must((select result from public.insurance_save(studio, 'settings', studio, null, jsonb_build_object('enabled', true, 'practitioner_access', true, 'check_every_days', 30, 'submit_by', case when us then 'office_ally' else 'client' end,
    'codes', jsonb_build_array(jsonb_build_object('code', 'EX175', 'text', 'Electrolysis', 'minutes', '15')),
    'practice', case when us then '{"business_name":"Insurance Test Practice LLC","address":"1 Example Street, Albany NY 12207","phone":"555 0100","npi":"1234567893","tax_id":"00-0000000","place_of_service":"11"}'::jsonb
                     else '{"business_name":"Insurance Test Practice Inc.","address":"1 Example Street, Toronto ON M5V 1A1","phone":"555 0100"}'::jsonb end))));
  perform pg_temp.must((select result from public.insurance_save(studio, 'practitioner', dana, null, jsonb_build_object('details',
    case when us then '{"name_on_claims":"Dana Test","npi":"1234567893","licence":"EX-100","licence_region":"NY"}'::jsonb else '{"name_on_claims":"Dana Test","licence":"EX-100","licence_region":"ON"}'::jsonb end))));
  if us then
    perform pg_temp.must((select result from public.insurance_save(studio, 'settings', studio, 1, (select jsonb_build_object('enabled', false, 'practitioner_access', s.practitioner_access, 'check_every_days', s.check_every_days, 'submit_by', s.submit_by, 'codes', s.codes, 'practice', s.practice) from public.insurance_settings s where s.studio_id = studio))));
    perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true);
    return studio;
  end if;

  perform pg_temp.must((select result from public.insurance_save(studio, 'payer', payer, null, '{"name":"Fictional Life","details":{"payer_code":"EX-1","phone":"555 0101"}}')));
  perform pg_temp.must((select result from public.insurance_save(studio, 'payer', payer2, null, '{"name":"Example Benefits"}')));
  -- One client per situation. Fay's insurance has no member number, and Gus pays without insurance.
  for r in select g as i from generate_series(1, 6) g loop
    k := gen_random_uuid();
    perform pg_temp.must((select result from public.insurance_save(studio, 'case', k, null, jsonb_build_object('client_id', clients[r.i], 'payer_id', case when r.i = 5 then payer2 else payer end, 'starts_on', (today - 200)::text, 'copay_minor', 3000,
      'details', case when r.i = 6 then '{}'::jsonb else jsonb_build_object('member_id', 'EX-000' || r.i, 'referred_by', 'Dr Example') end,
      'diagnoses', case when r.i = 6 then '[]'::jsonb else '[{"code":"EX00","text":"Recorded by the referring doctor","by":"Dr Example"}]'::jsonb end))));
    if r.i = 2 then
      a := gen_random_uuid();
      perform pg_temp.must((select result from public.insurance_save(studio, 'authorization', a, null, jsonb_build_object('case_id', k, 'number', 'AP-' || r.i, 'starts_on', (today - 100)::text, 'ends_on', (today + 200)::text, 'approved', 1))));
    end if;
    if r.i in (1, 3, 5) then
      perform pg_temp.must((select result from public.insurance_record_check(studio, k, gen_random_uuid(), '{"result":"verified","treatment":"covered","details":{"source":"Phone line","reference":"EX-REF"}}')));
    end if;
    select m.visit into v from made m where m.n = r.i;
    if r.i <> 6 then
      perform pg_temp.must((select result from public.ensure_visit_bill(studio, v, null, null, false)));
      perform pg_temp.must((select result from public.record_visit_external_payment(studio, v, 'paid_cash', case when r.i = 3 then 5000 else 3000 end, gen_random_uuid(), null)));
    end if;
    select * into got from public.insurance_prepare_claim(studio, v, k, gen_random_uuid(), jsonb_build_object('lines', case when r.i = 3 then '[{"code":"EX175","text":"Electrolysis","units":"6"}]'::jsonb else lines end, 'expected_minor', case when r.i = 2 then 17000 end));
    perform pg_temp.must(got.result); claim := got.claim_id;
    if r.i <> 6 then
      perform pg_temp.must((select result from public.insurance_claim_act(studio, claim, 1, 'ready', gen_random_uuid(), '{}')));
      perform pg_temp.must((select result from public.insurance_claim_act(studio, claim, 2, 'submitted', gen_random_uuid(), jsonb_build_object('on', (today - 5)::text, 'by', 'insurer_site', 'reference', 'EX-SENT-' || r.i))));
    end if;
    -- Ana: paid in full with a write-off. Cal: $100 nobody has answered for. Dee: denied. Eli: the insurer paid $50 too much. Bea waits. Fay is incomplete.
    if r.i = 1 then perform pg_temp.must((select result from public.insurance_record_payment(studio, claim, gen_random_uuid(), false, jsonb_build_object('on', (today - 1)::text, 'reference', 'EX-PAY-1', 'paid_minor', 15000, 'written_off_minor', 2000, 'client_minor', 3000))));
    elsif r.i = 3 then perform pg_temp.must((select result from public.insurance_record_payment(studio, claim, gen_random_uuid(), false, jsonb_build_object('on', (today - 1)::text, 'reference', 'EX-PAY-3', 'paid_minor', 15000))));
    elsif r.i = 4 then perform pg_temp.must((select result from public.insurance_claim_act(studio, claim, 3, 'denied', gen_random_uuid(), '{"reason":"The referral is missing"}')));
    elsif r.i = 5 then perform pg_temp.must((select result from public.insurance_record_payment(studio, claim, gen_random_uuid(), false, jsonb_build_object('on', (today - 1)::text, 'reference', 'EX-PAY-5', 'paid_minor', 22000))));
    end if;
  end loop;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  return studio;
end;
$seed$;
create or replace function pg_temp.must(p text) returns void language plpgsql as $m$
begin if p is null or p not in ('saved', 'created', 'recorded', 'exists') then raise exception 'The test practice could not be set up: %', p; end if; end; $m$;

-- Money records normally can't be deleted, so the guards are off inside this one call. Every delete names one test studio's id.
create or replace function pg_temp.remove_insurance_test_studios() returns text
language plpgsql as $remove$
declare v_studio uuid; t record; v_removed integer := 0;
begin
  set local session_replication_role = replica;
  for v_studio in select id from public.studios where (slug, name) in (('insurance-test-us', 'Insurance Test Practice US'), ('insurance-test-canada', 'Insurance Test Practice Canada')) loop
    v_removed := v_removed + 1;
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
  end loop;
  set local session_replication_role = origin;
  return case v_removed when 0 then 'nothing to remove' else v_removed || ' removed' end;
end;
$remove$;
