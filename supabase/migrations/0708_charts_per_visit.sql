-- ORDER: apply this BEFORE the application change ships
-- 0708: a studio chooses one chart for each appointment (the default) or one for each treatment, electrolysis and laser.
-- One column, read by the two commands that give an appointment a chart: start_session (0241) and link_chart_to_appointment (0516).
-- It stops when either command is missing or is not the text of 0241 and 0516. The older start_session with four
-- parameters (0181) only finds the studio and calls the one with five, so the rule holds there too; its text is checked as well.
-- Both read the choice and look for a chart under the visit's own lock, so two starts at the same moment follow one rule.
-- The choice counts only when a chart is started or linked. No chart, price or payment changes. The present application works with it.
-- Only an owner changes the column: the rule "studios: owners update" of 0001. Signatures and grants of both commands stay.
-- Rollback: supabase/rollbacks/0708_charts_per_visit.down.sql
begin;
set local lock_timeout = '5s';

do $$
declare
  f record;
begin
  for f in select * from (values
    ('public.start_session(uuid, text, uuid, integer, uuid)', '44e7cf6ef5dc84a8da7c60c95b193249'),
    ('public.start_session(uuid, text, uuid, integer)', '07d2341ee2ac48fc8a1a6ab9e94c2c60'),
    ('public.link_chart_to_appointment(uuid, uuid, uuid)', '812e52701d351c3e47d79fb444ae36c5')) v(name, body) loop
    if (select md5(prosrc) from pg_catalog.pg_proc where oid = to_regprocedure(f.name)) is distinct from f.body then
      raise exception '0708: % is not the text this file expects to find', f.name using errcode = '23514';
    end if;
  end loop;
end;
$$;

alter table public.studios
  add column separate_chart_per_treatment boolean not null default false;

comment on column public.studios.separate_chart_per_treatment is
  '0708: false, one live chart for each appointment; true, one live electrolysis chart and one live laser chart. Read when a chart is started or linked, never for charts that exist.';

create or replace function public.start_session(
  p_client_id        uuid,
  p_modality         text,
  p_appointment_id   uuid,
  p_coalesce_minutes integer,
  p_studio_id        uuid
)
returns table (session_id uuid, reused boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_studio_id      uuid;
  v_practitioner   uuid;
  v_session_id     uuid;
  v_existing_appt  uuid;
  v_appt_client    uuid;
  v_appt_studio    uuid;
  v_appt_pract     uuid;
  v_auto_plan      uuid;
  v_plan_count     integer;
  v_reused         boolean := false;
  v_per_treatment  boolean;
begin
  if p_modality is null or p_modality not in ('electrolysis', 'laser') then
    raise exception 'Unsupported session modality.' using errcode = 'check_violation';
  end if;

  -- The studio is NAMED by the caller and PROVEN here. A missing value is an
  -- unresolvable actor context, not a licence to pick one.
  if p_studio_id is null then
    raise exception 'No active practitioner found for the signed-in user.'
      using errcode = 'check_violation';
  end if;
  v_studio_id := p_studio_id;

  -- THE TRUST BOUNDARY. session_actor_practitioner re-reads
  -- practitioners WHERE studio_id = <named> AND user_id = auth.uid() AND
  -- active, so a studio the caller does not actively belong to yields no row
  -- and is refused ('Inactive practitioners cannot edit sessions.', already a
  -- mapped safe message). The practitioner id used for attribution, coalescing
  -- and appointment lineage therefore comes from the NAMED studio's own
  -- membership row — never from another tenant's.
  v_practitioner := public.session_actor_practitioner(v_studio_id);

  -- The client must belong to the same studio.
  perform 1 from public.clients c
    where c.id = p_client_id and c.studio_id = v_studio_id;
  if not found then
    raise exception 'Client not found in this studio.' using errcode = 'check_violation';
  end if;

  -- Appointment linkage is validated exactly as the application did: same
  -- studio, same client, and either unassigned or assigned to this actor.
  if p_appointment_id is not null then
    select a.studio_id, a.client_id, a.practitioner_id
      into v_appt_studio, v_appt_client, v_appt_pract
      from public.appointments a
     where a.id = p_appointment_id;

    if v_appt_studio is null or v_appt_studio <> v_studio_id then
      raise exception 'Appointment is not in your studio.' using errcode = 'check_violation';
    end if;
    if v_appt_client <> p_client_id then
      raise exception 'Appointment is for a different client.' using errcode = 'check_violation';
    end if;
    if v_appt_pract is not null and v_appt_pract <> v_practitioner then
      raise exception 'Appointment is assigned to a different practitioner.'
        using errcode = 'check_violation';
    end if;
  end if;

  -- SERIALIZE THE COALESCE IDENTITY BEFORE LOOKING.
  --
  -- 0167 claimed "FOR UPDATE closes the read-then-insert race that could
  -- produce two sessions for one visit". That claim is only true when the
  -- window already CONTAINS a row: `for update` locks rows, and an empty
  -- result set locks nothing. Two overlapping first taps therefore both saw an
  -- empty window and both inserted, and no unique constraint stops them — i.e.
  -- the guarantee failed in exactly the double-tap case the coalescing exists
  -- to prevent. Carried into this file verbatim, so the false claim is fixed
  -- here rather than re-published.
  --
  -- A transaction-scoped advisory lock keyed on the COALESCE DIMENSIONS
  -- (studio, client, practitioner, modality) makes the lookup-then-insert
  -- atomic for one visit while leaving every other start unblocked. Taken
  -- AFTER authority is proven, so an unauthenticated or non-member caller can
  -- never make the database take a lock on its behalf; released automatically
  -- at commit or rollback. It is the first of two advisory locks here: the
  -- visit's own key is taken after it (0708), as link_chart_to_appointment does
  -- (0516). Both come before any row lock, so there is no ordering cycle.
  -- pg_catalog-qualified because search_path is empty.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      v_studio_id::text || ':' || p_client_id::text || ':' ||
      v_practitioner::text || ':' || p_modality,
      0
    )
  );

  -- THE VISIT'S CHART. The key above names the person and the treatment, not the visit, so another treatment in a second
  -- tab, or another person on an unassigned visit, passed it and made a second chart. The visit's own key is taken second,
  -- in the order of link_chart_to_appointment (0516), and the studio's choice is read under it. A deleted or voided chart
  -- does not count. Any other chart of this visit is the answer, whatever its age or person; with a chart for each
  -- treatment, only a chart of the same treatment is. With several, the newest is returned and nothing existing changes.
  if p_appointment_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(public.appointment_settlement_lock_key(p_appointment_id));
    select st.separate_chart_per_treatment into v_per_treatment
      from public.studios st
     where st.id = v_studio_id;
    select s.id into v_session_id
      from public.sessions s
     where s.studio_id = v_studio_id
       and s.appointment_id = p_appointment_id
       and s.deleted_at is null
       and s.record_status <> 'void'
       and (not v_per_treatment or s.modality = p_modality)
     order by s.started_at desc nulls last, s.id
     limit 1;
    if found then
      return query select v_session_id, true;
      return;
    end if;
  end if;

  -- Coalesce window. Under the lock above, the read and the insert below are
  -- one atomic decision for this visit: a concurrent caller blocks here and
  -- then finds — and reuses — the row the first one created. Keyed on the
  -- PROVEN studio, so a reuse can never cross tenants.
  select s.id, s.appointment_id
    into v_session_id, v_existing_appt
    from public.sessions s
   where s.studio_id = v_studio_id
     and s.client_id = p_client_id
     and s.practitioner_id = v_practitioner
     and s.modality = p_modality
     and s.deleted_at is null
     and s.record_status <> 'void'
     and s.started_at >= (now() - make_interval(mins => coalesce(p_coalesce_minutes, 90)))
     -- A requested appointment may use its own chart or promote a NULL link,
     -- never another appointment's chart. No appointment context retains the
     -- existing recent-chart lookup without changing any existing link.
     and (p_appointment_id is null
          or s.appointment_id = p_appointment_id
          or s.appointment_id is null)
   -- Prefer an exact appointment match even when an unlinked chart is newer.
   -- Otherwise repeated/concurrent B starts could consume a different NULL
   -- chart despite an eligible B chart already existing under this same lock.
   order by case when p_appointment_id is not null
                      and s.appointment_id = p_appointment_id then 0 else 1 end,
            s.started_at desc
   limit 1
     for update;

  if v_session_id is not null then
    v_reused := true;
    -- Promote a NULL link only. An existing different link is never overwritten.
    if p_appointment_id is not null and v_existing_appt is null then
      update public.sessions s
         set appointment_id = p_appointment_id
       where s.id = v_session_id
         and s.appointment_id is null;
    end if;
  else
    -- Auto-attach (electrolysis only) when the client has EXACTLY one active
    -- plan. Zero or multiple → unattached, same as the application helper.
    -- Scoped to the PROVEN studio.
    if p_modality = 'electrolysis' then
      select count(*) into v_plan_count
        from public.treatment_plans tp
       where tp.studio_id = v_studio_id
         and tp.client_id = p_client_id
         and tp.status = 'active';
      -- EXACTLY one active plan auto-attaches; zero or several leave the
      -- session unattached, matching getActiveTreatmentPlansForClient.
      if v_plan_count = 1 then
        select tp.id into v_auto_plan
          from public.treatment_plans tp
         where tp.studio_id = v_studio_id
           and tp.client_id = p_client_id
           and tp.status = 'active'
         limit 1;
      end if;
    end if;

    insert into public.sessions (
      studio_id, client_id, practitioner_id, performed_by_practitioner_id,
      modality, treatment_plan_id, appointment_id
    ) values (
      v_studio_id, p_client_id, v_practitioner, v_practitioner,
      p_modality, v_auto_plan, p_appointment_id
    )
    returning id into v_session_id;
  end if;

  return query select v_session_id, v_reused;
end;
$$;

revoke execute on function public.start_session(uuid, text, uuid, integer, uuid) from public, anon, authenticated, service_role;
grant execute on function public.start_session(uuid, text, uuid, integer, uuid) to authenticated;

comment on function public.start_session(uuid, text, uuid, integer, uuid) is
  '0708: a start for an appointment returns that appointment''s live chart, whatever its age or practitioner, under the visit''s settlement lock; with studios.separate_chart_per_treatment only a chart of the same treatment. A deleted or voided chart does not count. Otherwise 0241: reuse within the studio/client/practitioner/modality/time window under the coalesce lock, promote an eligible NULL link, never another appointment''s chart. No-appointment starts retain recent-chart behavior without relinking. Authority and four-argument compatibility remain 0181.';

create or replace function public.link_chart_to_appointment(
  p_studio_id      uuid,
  p_session_id     uuid,
  p_appointment_id uuid
)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_session_client uuid;
  v_session_appt   uuid;
  v_session_pract  uuid;
  v_session_mod    text;
  v_session_status text;
  v_appt_client    uuid;
  v_appt_pract     uuid;
  v_appt_status    text;
  v_per_treatment  boolean;
begin
  if p_studio_id is null or p_session_id is null or p_appointment_id is null then
    return 'not_found';
  end if;

  perform 1 from public.practitioners p
   where p.studio_id = p_studio_id and p.user_id = auth.uid() and p.active and p.role = 'owner';
  if not found then
    return 'not_owner';
  end if;

  -- Non-locking read of the lock dimensions. Advisory locks first, rows second: start_session's coalesce key,
  -- then the visit's settlement key, as the settlement and charge commands take it.
  select s.client_id, s.practitioner_id, s.modality
    into v_session_client, v_session_pract, v_session_mod
    from public.sessions s
   where s.id = p_session_id and s.studio_id = p_studio_id and s.deleted_at is null;
  if not found then
    return 'not_found';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    p_studio_id::text || ':' || v_session_client::text || ':' || v_session_pract::text || ':' || v_session_mod, 0));
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(p_appointment_id));

  select s.client_id, s.appointment_id, s.record_status
    into v_session_client, v_session_appt, v_session_status
    from public.sessions s
   where s.id = p_session_id and s.studio_id = p_studio_id and s.deleted_at is null
   for update;
  if not found then
    return 'not_found';
  end if;
  if v_session_appt is not null then
    return case when v_session_appt = p_appointment_id then 'already_linked' else 'linked_elsewhere' end;
  end if;
  if v_session_status <> 'draft' then
    return 'chart_finalized';
  end if;

  select a.client_id, a.practitioner_id, a.status
    into v_appt_client, v_appt_pract, v_appt_status
    from public.appointments a
   where a.id = p_appointment_id and a.studio_id = p_studio_id
   for update;
  if not found then
    return 'not_found';
  end if;
  if v_appt_client is distinct from v_session_client then
    return 'different_client';
  end if;
  if v_appt_pract is not null and v_appt_pract <> v_session_pract then
    return 'different_practitioner';
  end if;
  if v_appt_status not in ('confirmed', 'completed') then
    return 'not_checkout_eligible';
  end if;

  -- 0708: with a chart for each treatment, only a chart of the same treatment stands in the way.
  select st.separate_chart_per_treatment into v_per_treatment
    from public.studios st
   where st.id = p_studio_id;
  if exists (
    select 1 from public.sessions s
     where s.studio_id = p_studio_id and s.appointment_id = p_appointment_id and s.deleted_at is null
       and (not v_per_treatment or s.modality = v_session_mod)
  ) then
    return 'appointment_has_chart';
  end if;

  if exists (
    select 1 from public.payment_charge_attempts a
     where a.studio_id = p_studio_id and a.session_id = p_session_id
  ) then
    return 'chart_has_card_attempt';
  end if;

  update public.sessions s
     set appointment_id = p_appointment_id
   where s.id = p_session_id and s.studio_id = p_studio_id and s.appointment_id is null;

  return 'linked';
end;
$$;

revoke execute on function public.link_chart_to_appointment(uuid, uuid, uuid) from public;
revoke execute on function public.link_chart_to_appointment(uuid, uuid, uuid) from anon;
revoke execute on function public.link_chart_to_appointment(uuid, uuid, uuid) from service_role;
grant execute on function public.link_chart_to_appointment(uuid, uuid, uuid) to authenticated;

commit;
