-- A made-up studio for trying part payments and Collect balance on Kappa. Every name, visit and payment is invented.
-- Nothing here reaches Stripe, and the clients have no email or phone, so nothing can be sent.
--
-- It only adds one studio. It refuses to run in a database that has ever taken a real card payment, so it cannot run in
-- production, and it refuses an owner who has no sign-in yet.
--
--   select * from pg_temp.balance_test_studio('owner@example.test');
--
-- It answers with one row for each prepared example: the client, the visit, and what should be left to collect.
-- To take it away again: select pg_temp.remove_balance_test_studio(); It removes that one studio's rows and nothing else.
-- To charge a TEST card in it, the owner connects a Stripe TEST account in the studio's own payment settings first.
create or replace function pg_temp.balance_test_studio(p_owner_email text) returns table (example integer, client text, story text, visit_id uuid, left_to_collect_cents integer)
language plpgsql as $seed$
declare
  studio uuid := gen_random_uuid(); owner_user uuid; owner_id uuid; ava uuid; svc uuid; c uuid; v uuid; ses uuid; first_pay uuid; r record; p jsonb; got record;
  zone text := 'America/Toronto'; day0 date; word text; last_month date;
begin
  if coalesce(current_setting('hone.throwaway_database', true), '') <> 'yes' and exists (select 1 from public.payment_charge_attempts where stripe_livemode and status = 'succeeded') then
    raise exception 'This database has real card payments. The test studio is for Kappa and local databases only.';
  end if;
  if exists (select 1 from public.studios where slug = 'balance-test-studio') then raise exception 'The balance test studio is already here. Remove it first.'; end if;
  select id into owner_user from auth.users where lower(email) = lower(p_owner_email);
  if owner_user is null then raise exception 'No sign-in exists for the owner. Use an address that can already sign in here.'; end if;

  insert into public.studios (id, name, slug, owner_email, timezone, send_confirmation_emails, send_24h_reminders, send_2h_reminders)
  values (studio, 'Balance Test Studio', 'balance-test-studio', p_owner_email, zone, false, false, false);
  insert into public.practitioners (studio_id, user_id, display_name, email, role, active, terms_accepted_at, terms_version, privacy_accepted_at, privacy_version)
  values (studio, owner_user, 'Test Owner', p_owner_email, 'owner', true, now(), '2026-05-22', now(), '2026-05-22');
  select id into owner_id from public.practitioners where studio_id = studio and role = 'owner' and user_id = owner_user;
  insert into public.practitioners (studio_id, display_name, email, role, active) values (studio, 'Ava Test', 'ava@example.test', 'practitioner', true) returning id into ava;
  insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference)
  values (studio, 'CA', 'cad', 'operator', 'made-up balance test studio') on conflict (studio_id) do nothing;
  -- A new studio normally tells Hone's team by email. This one is made up.
  delete from public.studio_signup_alerts where studio_id = studio;

  day0 := (now() at time zone zone)::date - 1;
  last_month := (date_trunc('month', now() at time zone zone)::date - 10);
  perform set_config('request.jwt.claims', json_build_object('sub', owner_user, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', owner_user::text, true);

  for r in select * from jsonb_to_recordset($plan$[
    {"n":1,"client":"Avery Example","fee":15000,"first":10000,"later":[],"story":"$150 treatment, $100 paid"},
    {"n":2,"client":"Blake Example","fee":50000,"first":20000,"later":[{"how":"paid_e_transfer","cents":15000}],"story":"$500 treatment, $200 cash and a $150 transfer paid"},
    {"n":3,"client":"Casey Example","fee":300000,"first":50000,"later":[],"story":"$3,000 treatment, $500 paid, so $2,500 is left"},
    {"n":4,"client":"Devon Example","fee":30000,"first":10000,"later":[{"how":"paid_cash","cents":10000}],"story":"$300 treatment, $100 and $100 recorded, but the first was really $80: correct it, and $120 is left"},
    {"n":5,"client":"Emery Example","fee":30000,"first":10000,"later":[{"how":"paid_cash","cents":15000,"back":5000}],"story":"$300 treatment, $100 and $150 paid, then the price was cut by $50 and $50 handed back, so $50 is left"},
    {"n":6,"client":"Finley Example","fee":30000,"first":10000,"later":[{"how":"paid_cash","cents":10000}],"earlier":true,"story":"Commission at 40%: $100 paid last month and $100 this month earn Ava $40 and $40"},
    {"n":7,"client":"Gray Example","fee":15000,"first":10000,"later":[{"how":"paid_cash","cents":5000}],"story":"$150 treatment, fully settled in two payments"},
    {"n":8,"client":"Harper Example","fee":20000,"first":10000,"later":[],"declined":10000,"story":"$200 treatment, $100 paid, then a $100 card payment was declined"}
  ]$plan$::jsonb) as x(n integer, client text, fee integer, first integer, later jsonb, earlier boolean, declined integer, story text) order by x.n loop
    v := gen_random_uuid(); ses := gen_random_uuid(); first_pay := gen_random_uuid();
    insert into public.clients (studio_id, name) values (studio, r.client) returning id into c;
    insert into public.services (studio_id, name, modality, default_duration_minutes, price_cents, active)
    values (studio, 'Electrolysis ' || r.n || ', $' || to_char(r.fee / 100, 'FM9,999'), 'electrolysis', 60, r.fee, true) returning id into svc;
    -- A finished visit needs a past time, and the first payment of example 6 is from last month: the triggers would write now().
    -- This applies to these three rows of the new studio only.
    set local session_replication_role = replica;
    insert into public.appointments (id, studio_id, practitioner_id, client_id, service_id, starts_at, ends_at, duration_minutes, status, buffer_minutes_snapshot, blocked_ends_at)
    select v, studio, case when coalesce(r.earlier, false) then ava else owner_id end, c, svc, t.at, t.at + interval '1 hour', 60, 'completed', 0, t.at + interval '1 hour'
      from (select ((case when coalesce(r.earlier, false) then last_month else day0 end) + make_time(8 + r.n, 0, 0)) at time zone zone as at) t;
    insert into public.sessions (id, studio_id, client_id, practitioner_id, performed_by_practitioner_id, modality, appointment_id)
    select ses, studio, c, a.practitioner_id, a.practitioner_id, 'electrolysis', v from public.appointments a where a.id = v;
    insert into public.session_blocks (studio_id, session_id, sort_order, minutes_performed) values (studio, ses, 1, 60);
    insert into public.appointment_settlements (id, studio_id, appointment_id, method, amount_cents, currency, recorded_by_practitioner_id, recorded_at, created_at, quoted_amount_cents)
    select first_pay, studio, v, 'paid_cash', r.first, 'cad', owner_id, a.ends_at, a.ends_at, r.fee from public.appointments a where a.id = v;
    if r.declined is not null then
      insert into public.payment_charge_attempts (studio_id, charge_reason, client_id, appointment_id, session_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode)
      values (studio, 'session_payment', c, v, ses, owner_id, r.declined, 'cad', 'failed', false);
    end if;
    set local session_replication_role = origin;

    -- Every later payment goes through the owner's own commands, exactly as the screens do.
    for p in select * from jsonb_array_elements(r.later) loop
      select e.result into word from public.ensure_visit_balance_bill(studio, v, r.fee - r.first, true) e;
      if word not in ('created', 'exists') then raise exception 'Example %: the balance could not be opened: %', r.n, word; end if;
      select * into got from public.record_visit_external_payment(studio, v, p->>'how', (p->>'cents')::integer, gen_random_uuid(), null);
      if got.result <> 'recorded' then raise exception 'Example %: the payment could not be recorded: %', r.n, got.result; end if;
      if p->>'how' = 'paid_e_transfer' then perform public.confirm_visit_external_payment(studio, got.payment_id); end if;
      if p ? 'back' then
        select f.result into word from public.request_payment_refund(studio, v, null, got.payment_id, (p->>'back')::integer, 'price_reduction', 'Made-up refund', gen_random_uuid()) f;
        if word not in ('requested', 'recorded', 'succeeded') then raise exception 'Example %: the refund could not be recorded: %', r.n, word; end if;
      end if;
    end loop;
    example := r.n; client := r.client; story := r.story; visit_id := v;
    select l.owed_cents into left_to_collect_cents from public.list_client_part_paid_visits(studio, c) l where l.appointment_id = v;
    left_to_collect_cents := coalesce(left_to_collect_cents, 0);
    return next;
  end loop;

  -- Commission tracking, where this database has it (0620 and 0621).
  if to_regprocedure('public.save_commission_settings(uuid,integer,boolean,date,text,date,boolean)') is not null then
    insert into public.platform_rollouts (key, mode) values ('commissions', 'pilot') on conflict (key) do update set mode = 'pilot' where platform_rollouts.mode = 'off';
    insert into public.platform_rollout_studios (rollout_key, studio_id) values ('commissions', studio) on conflict do nothing;
    execute 'select public.save_commission_settings($1, 0, true, $2, ''month'', ''2024-01-01'', false)' into word using studio, date_trunc('month', last_month)::date;
    if word <> 'saved' then raise exception 'Commission settings could not be saved: %', word; end if;
    execute 'select public.add_commission_agreement($1, $2, 0, $3, null, ''[{"id":"all","for":{"all":true},"pay":{"type":"percent","bps":4000}}]'', false, gen_random_uuid())' into word using studio, ava, date_trunc('month', last_month)::date;
    if word <> 'saved' then raise exception 'The commission rate could not be saved: %', word; end if;
  end if;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
end;
$seed$;

-- Money records normally can't be deleted, so the guards are off inside this one call. Every delete names this studio's id.
create or replace function pg_temp.remove_balance_test_studio() returns text
language plpgsql as $remove$
declare v_studio uuid; t record;
begin
  select id into v_studio from public.studios where slug = 'balance-test-studio' and name = 'Balance Test Studio';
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
