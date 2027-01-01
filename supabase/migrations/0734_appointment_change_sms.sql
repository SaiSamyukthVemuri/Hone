-- 0734 HON-248. Opt-in SMS for committed cancellations and changes of time.
-- ORDER: apply this BEFORE the application change ships
-- Requires 0206/0210, 0220, 0234, 0409, 0427, 0449, 0650, 0721, 0730 and 0731.
-- Existing appointments, history, email, ordinary confirmations and reminders are not backfilled.
begin;
set local lock_timeout = '5s';
-- Constraint: bookings write appointments before appointment_audit; take the locks in that order or the two deadlock.
lock table public.appointments, public.clients, public.appointment_audit, public.studios in share row exclusive mode;

create table public.appointment_change_sms_settings (
  studio_id uuid primary key references public.studios(id) on delete cascade,
  cancellations boolean not null default false,
  reschedules boolean not null default false,
  cancellation_epoch uuid not null default gen_random_uuid(),
  reschedule_epoch uuid not null default gen_random_uuid()
);

-- The portal records one separate, personal agreement for both changes. Never a source of general consent.
-- Keep the exact choice and scope, with opaque references instead of another copy of a contact or session.
create table public.appointment_change_sms_choices (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity unique,
  studio_id uuid not null references public.studios(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  accepted boolean not null,
  created_at timestamptz not null default clock_timestamp(),
  contact_revision uuid not null,
  authority text,
  sender_tag text,
  wording_version text,
  wording_text text,
  constraint appointment_change_sms_evidence_ck check (
    case when accepted then
      (authority ~ '^[0-9a-f]{64}$' and sender_tag ~ '^[0-9a-f]{64}$'
        and wording_version = 'appointment_changes_v1' and length(wording_text) between 1 and 500) is true
    else authority is null and sender_tag is null and wording_version is null and wording_text is null end
  )
);
create index appointment_change_sms_latest on public.appointment_change_sms_choices (client_id, studio_id, seq desc);

-- The immutable audit event is the generation, including for A -> B -> A moves.
-- A lease may expire before dispatch. Once handed off there is no stale reclaim.
create table public.appointment_change_sms_events (
  event_id uuid primary key references public.appointment_audit(id) on delete cascade,
  studio_id uuid not null,
  appointment_id uuid not null,
  choice_id uuid not null references public.appointment_change_sms_choices(id) on delete cascade,
  epoch uuid not null,
  purpose text not null check (purpose in ('appointment_cancellation','appointment_reschedule')),
  successor boolean not null check (not successor or purpose = 'appointment_reschedule'),
  starts_at timestamptz not null,
  expires_at timestamptz not null,
  due_at timestamptz not null default clock_timestamp(),
  state text not null default 'waiting' check (state in ('waiting','leased','dispatching','closed')),
  attempts smallint not null default 0 check (attempts between 0 and 3),
  lease_id uuid,
  foreign key (appointment_id,studio_id) references public.appointments(id,studio_id) on delete cascade,
  check (expires_at <= starts_at),
  check (state not in ('leased','dispatching') or lease_id is not null)
);
create index appointment_change_sms_due on public.appointment_change_sms_events (due_at,event_id)
  where state in ('waiting','leased') and attempts < 3;
create index appointment_change_sms_by_appointment on public.appointment_change_sms_events (appointment_id,studio_id);
create index appointment_change_sms_by_choice on public.appointment_change_sms_events (choice_id);

alter table public.appointment_change_sms_settings enable row level security;
alter table public.appointment_change_sms_settings force row level security;
alter table public.appointment_change_sms_choices enable row level security;
alter table public.appointment_change_sms_choices force row level security;
alter table public.appointment_change_sms_events enable row level security;
alter table public.appointment_change_sms_events force row level security;
revoke all on public.appointment_change_sms_settings, public.appointment_change_sms_choices,
  public.appointment_change_sms_events from public, anon, authenticated, service_role;
revoke all on sequence public.appointment_change_sms_choices_seq_seq from public, anon, authenticated, service_role;

create function public.appointment_change_sms_immutable()
returns trigger language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.clients where id=old.client_id)
       or not exists (select 1 from public.studios where id=old.studio_id) then return old; end if;
  end if;
  raise exception 'retain personal appointment change choices' using errcode = '23514';
end $$;
revoke all on function public.appointment_change_sms_immutable() from public, anon, authenticated, service_role;
create trigger appointment_change_sms_retain before update or delete on public.appointment_change_sms_choices
  for each row execute function public.appointment_change_sms_immutable();
create trigger appointment_change_sms_retain_all before truncate on public.appointment_change_sms_choices
  for each statement execute function public.appointment_change_sms_immutable();

-- 0210's subject check already enforces a same-studio appointment for these two purposes.
-- Only the guarded dispatch below can open their ledger entries. 0206's generic begin RPC stays closed.
alter table public.sms_outbound_messages drop constraint sms_outbound_messages_purpose_ck;
alter table public.sms_outbound_messages add constraint sms_outbound_messages_purpose_ck check (purpose in (
  'appointment_confirmation','appointment_reminder_24h','appointment_reminder_2h',
  'waitlist_invitation','waitlist_join_acknowledgement','appointment_cancellation','appointment_reschedule'
)) not valid;
alter table public.sms_outbound_messages validate constraint sms_outbound_messages_purpose_ck;

create function public.owner_appointment_change_sms(
  p_studio_id uuid, p_cancellations boolean default null, p_reschedules boolean default null
) returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  s public.appointment_change_sms_settings;
begin
  if auth.uid() is null or public.is_studio_owner(p_studio_id) is not true then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_cancellations is not null or p_reschedules is not null then
    insert into public.appointment_change_sms_settings as t (studio_id,cancellations,reschedules)
      values (p_studio_id,coalesce(p_cancellations,false),coalesce(p_reschedules,false))
      on conflict (studio_id) do update set
        cancellations = coalesce(p_cancellations,t.cancellations),
        reschedules = coalesce(p_reschedules,t.reschedules),
        cancellation_epoch = case when p_cancellations <> t.cancellations then gen_random_uuid() else t.cancellation_epoch end,
        reschedule_epoch = case when p_reschedules <> t.reschedules then gen_random_uuid() else t.reschedule_epoch end;
  end if;
  select * into s from public.appointment_change_sms_settings where studio_id = p_studio_id;
  return jsonb_build_object('cancellations',coalesce(s.cancellations,false),'reschedules',coalesce(s.reschedules,false));
end $$;
revoke all on function public.owner_appointment_change_sms(uuid,boolean,boolean) from public, anon, authenticated, service_role;
grant execute on function public.owner_appointment_change_sms(uuid,boolean,boolean) to authenticated;

-- An earlier binding is a prerequisite, never itself an opt-in to changes. Bind a new decision to the
-- exact contact, personal binding and same-phone STOP history. START allows a new choice, not a replay.
create function public.appointment_change_sms_authority(
  p_studio_id uuid, p_client_id uuid, p_phone text, p_phone_hashes jsonb, p_key_ids text[]
) returns text language plpgsql stable set search_path = pg_catalog, pg_temp as $$
declare
  v_contact uuid;
  v_assignments jsonb;
  v_facts jsonb;
  v_count bigint;
  v_latest bigint;
begin
  if p_phone is null or p_phone is distinct from public.sms_normalized_phone(p_phone)
     or jsonb_typeof(p_phone_hashes) is distinct from 'array' or array_ndims(p_key_ids) is distinct from 1
     or public.studio_sms_paused(p_studio_id) is not false then return null; end if;
  if jsonb_array_length(p_phone_hashes) <> cardinality(p_key_ids)
     or exists (select 1 from jsonb_array_elements(p_phone_hashes) h
                 where jsonb_typeof(h->'key_id') is distinct from 'string' or jsonb_typeof(h->'hash') is distinct from 'string')
     or (select array_agg(distinct h_key_id order by h_key_id) from public.sms_phone_hash_set(p_phone_hashes))
          is distinct from (select array_agg(k order by k) from unnest(p_key_ids) k)
     or exists (select 1 from public.waitlist_sms_reconsent_events w where w.choice='texts' and w.hash_key_id <> all(p_key_ids))
     then return null; end if;
  select coalesce(r.revision,c.id) into v_contact
    from public.clients c
    left join public.sms_renewal_revisions r on r.client_id=c.id
   where c.id=p_client_id and c.studio_id=p_studio_id and c.archived_at is null and c.sms_consent_at is not null
     and c.sms_phone=p_phone and public.sms_client_consent_version(
       p_studio_id,p_phone,'appointment_confirmations',p_client_id,null
     ) in ('appointment_sms_consent_v1','appointment_sms_consent_v2','appointment_sms_consent_v3','appointment_sms_consent_v4');
  if not found then return null; end if;
  -- A repeat booking can refresh ordinary confirmation consent for the same contact.
  -- A released or replaced sender must retire the separate change agreement even if its number returns.
  select jsonb_agg(jsonb_build_array(s.id,s.status='released') order by s.id) into v_assignments
    from public.studio_sms_senders s where s.studio_id=p_studio_id and s.phone_number_sid is not null;
  v_facts := public.sms_send_permission_facts(p_studio_id,p_phone,null,p_phone_hashes,p_key_ids);
  if v_facts->>'phone' is distinct from p_phone or v_facts->'keyring_gap' is distinct from 'false'::jsonb
     or v_facts->'withdrawn' is distinct from 'false'::jsonb
     or jsonb_typeof(v_facts->'keywords') is distinct from 'array'
     or exists (select 1 from jsonb_array_elements(v_facts->'keywords') k
                 where k->'stop_stands' is distinct from 'false'::jsonb
                    or k->>'sender' is null or k->>'last_start_at' is null) then return null; end if;
  if exists (
    select 1 from (
      select c.sms_opted_out_at as stamp,c.sms_opt_out_source as source from public.clients c
       where c.sms_phone=p_phone and (c.sms_opted_out_at is not null or c.sms_opt_out_source is not null)
      union
      select w.sms_opted_out_at,w.sms_opt_out_source from public.new_client_waitlist_entries w
       where public.sms_normalized_phone(w.phone)=p_phone and (w.sms_opted_out_at is not null or w.sms_opt_out_source is not null)
    ) stamped where stamp is null or source is distinct from 'twilio_stop'
       or (public.sms_send_permission_facts(p_studio_id,p_phone,stamp,p_phone_hashes,p_key_ids)->'stamp_explained')
          is distinct from 'true'::jsonb
  ) then return null; end if;
  select count(*),max(stops.seq) into v_count,v_latest from (
    select e.seq from public.sms_keyword_events e where e.phone_e164=p_phone and e.kind='stop'
    union
    select e.seq from public.sms_phone_hash_set(p_phone_hashes) h
      join public.sms_keyword_events e on e.hash_key_id=h.h_key_id and e.phone_hash=h.h_hash where e.kind='stop'
  ) stops;
  return encode(sha256(convert_to(jsonb_build_array('appointment_changes_v1',p_studio_id,p_client_id,
    v_contact,v_assignments,v_count,v_latest)::text,'UTF8')),'hex');
exception when invalid_parameter_value then return null;
end $$;
revoke all on function public.appointment_change_sms_authority(uuid,uuid,text,jsonb,text[])
  from public, anon, authenticated, service_role;

-- The authenticated portal server supplies the exact validated sender label and an opaque route digest.
-- No irreversible choice is made on a read. An explicit withdrawal needs neither a number nor a running plan.
create function public.appointment_change_sms_consent(
  p_studio_id uuid, p_client_id uuid, p_session_id uuid, p_action text,
  p_phone text default null, p_phone_hashes jsonb default null, p_key_ids text[] default null,
  p_sender_tag text default null, p_name text default null, p_revision text default null,
  p_version text default null, p_wording text default null
) returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_current public.appointment_change_sms_choices;
  v_switch public.appointment_change_sms_settings;
  v_contact uuid;
  v_authority text;
  v_revision text;
  v_words text;
  v_enabled boolean;
begin
  if p_action is null or p_action not in ('status','offer','agree','withdraw') then return null; end if;
  if p_action in ('offer','agree') then
    if p_phone is null or p_sender_tag is null or p_sender_tag !~ '^[0-9a-f]{64}$'
       or p_name is null or char_length(p_name) not between 1 and 30 or btrim(p_name)='' or p_name ~ '[[:cntrl:]]'
       then return null; end if;
    perform pg_advisory_xact_lock(hashtextextended('sms_keyword:'||p_phone,0));
  end if;
  perform 1 from public.clients c where c.id=p_client_id and c.studio_id=p_studio_id and c.archived_at is null for update;
  if not found then return null; end if;
  perform 1 from public.client_portal_sessions ps join public.studios s on s.id=ps.studio_id
   where ps.id=p_session_id and ps.client_id=p_client_id and ps.studio_id=p_studio_id
     and ps.revoked_at is null and ps.scope='full' and ps.expires_at > clock_timestamp()
     and coalesce(to_jsonb(s)->>'client_portal_enabled','true')='true'
     and coalesce(to_jsonb(s)->>'studio_managed_appointments','false')='false'
   for share of ps,s;
  if not found then return null; end if;
  select coalesce((select revision from public.sms_renewal_revisions where client_id=p_client_id),p_client_id) into v_contact;
  select * into v_current from public.appointment_change_sms_choices
   where studio_id=p_studio_id and client_id=p_client_id order by seq desc limit 1;
  if v_current.accepted is true then
    v_revision := encode(sha256(convert_to(jsonb_build_array('withdraw',p_session_id,v_current.id)::text,'UTF8')),'hex');
  end if;
  if p_action='status' then
    return jsonb_build_object('withdrawal',v_revision,'accepting',exists(
      select 1 from public.appointment_change_sms_settings where studio_id=p_studio_id and (cancellations or reschedules)));
  end if;
  if p_action='withdraw' then
    if v_revision is null or p_revision is distinct from v_revision then return null; end if;
    insert into public.appointment_change_sms_choices(studio_id,client_id,accepted,contact_revision)
      values (p_studio_id,p_client_id,false,v_contact);
    return 'true'::jsonb;
  end if;
  select * into v_switch from public.appointment_change_sms_settings
   where studio_id=p_studio_id and (cancellations or reschedules) for share;
  if not found then return null; end if;
  v_authority := public.appointment_change_sms_authority(p_studio_id,p_client_id,p_phone,p_phone_hashes,p_key_ids);
  if v_authority is null then return null; end if;
  v_words := 'I agree to texts from '||p_name||' through Hone when my appointment is cancelled or rescheduled. '
          || 'One text per change. Message and data rates may apply. Reply STOP to opt out or HELP for help. '
          || 'Optional. You can book without agreeing.';
  v_revision := encode(sha256(convert_to(jsonb_build_array('appointment_changes_v1',p_session_id,v_current.id,
    v_switch.cancellation_epoch,v_switch.reschedule_epoch,v_authority,p_sender_tag,v_words)::text,'UTF8')),'hex');
  v_enabled := coalesce(v_current.accepted and v_current.authority=v_authority and v_current.sender_tag=p_sender_tag,false);
  if p_action='offer' then
    return jsonb_build_object('version','appointment_changes_v1','wording',v_words,'revision',v_revision,'enabled',v_enabled);
  end if;
  if v_enabled or p_revision is distinct from v_revision or p_version is distinct from 'appointment_changes_v1'
     or p_wording is distinct from v_words then return null; end if;
  insert into public.appointment_change_sms_choices(studio_id,client_id,accepted,contact_revision,authority,sender_tag,wording_version,wording_text)
    values (p_studio_id,p_client_id,true,v_contact,v_authority,p_sender_tag,p_version,v_words);
  return 'true'::jsonb;
end $$;
revoke all on function public.appointment_change_sms_consent(uuid,uuid,uuid,text,text,jsonb,text[],text,text,text,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.appointment_change_sms_consent(uuid,uuid,uuid,text,text,jsonb,text[],text,text,text,text,text)
  to service_role;

-- Nothing scans prior audits. A rejected or rolled-back command leaves no notification.
create function public.enqueue_appointment_change_sms()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a record;
  v_choice public.appointment_change_sms_choices;
  v_switch public.appointment_change_sms_settings;
  v_cancel boolean := new.action='cancelled';
  v_successor boolean := new.action='created';
  v_source text := new.details->>'source';
begin
  if new.appointment_id is null or v_source is null then return new; end if;
  select * into v_switch from public.appointment_change_sms_settings where studio_id=new.studio_id;
  if not found or (case when v_cancel then v_switch.cancellations else v_switch.reschedules end) is not true then
    return new;
  end if;
  select x.id,x.client_id,x.starts_at,x.status,x.cancellation_kind,x.rescheduled_from_appointment_id,
         coalesce(r.revision,c.id) as contact
    into a from public.appointments x join public.clients c on c.id=x.client_id and c.studio_id=x.studio_id
    left join public.sms_renewal_revisions r on r.client_id=c.id
   where x.id=new.appointment_id and x.studio_id=new.studio_id and x.starts_at > clock_timestamp()
     and c.archived_at is null and c.sms_phone is not null and c.sms_consent_at is not null;
  if not found or public.studio_sms_paused(new.studio_id) is not false then return new; end if;
  if v_cancel then
    if a.status <> 'cancelled' or a.cancellation_kind='rescheduled'
       or v_source not in ('public_token','practitioner_action','receptionist_action') then return new; end if;
  elsif v_successor then
    if a.status <> 'confirmed' or v_source <> 'reschedule_link'
       or not exists (select 1 from public.appointments o
                       where o.id=a.rescheduled_from_appointment_id and o.rescheduled_to_appointment_id=a.id
                         and o.studio_id=new.studio_id and o.client_id=a.client_id and o.status='cancelled'
                         and o.cancellation_kind='rescheduled' and o.starts_at <> a.starts_at)
    then return new; end if;
  elsif a.status <> 'confirmed' or v_source not in ('internal_move_reassign_command','receptionist_move_command')
     or new.details->>'previous_starts_at' is null or new.details->>'new_starts_at' is null
     or new.details->>'previous_starts_at' = new.details->>'new_starts_at' then return new;
  end if;
  select * into v_choice from public.appointment_change_sms_choices
   where studio_id=new.studio_id and client_id=a.client_id order by seq desc limit 1;
  if v_choice.accepted is not true or v_choice.contact_revision is distinct from a.contact then return new; end if;
  insert into public.appointment_change_sms_events(event_id,studio_id,appointment_id,choice_id,epoch,purpose,successor,starts_at,expires_at)
  values (new.id,new.studio_id,new.appointment_id,v_choice.id,
          case when v_cancel then v_switch.cancellation_epoch else v_switch.reschedule_epoch end,
          case when v_cancel then 'appointment_cancellation' else 'appointment_reschedule' end,
          v_successor,a.starts_at,least(a.starts_at,clock_timestamp()+interval '24 hours'));
  return new;
end $$;
revoke all on function public.enqueue_appointment_change_sms() from public, anon, authenticated, service_role;
create trigger enqueue_appointment_change_sms after insert on public.appointment_audit
  for each row when (new.action in ('cancelled','moved','moved_and_reassigned','created'))
  execute function public.enqueue_appointment_change_sms();

-- Expire a pending event even when the next change has no SMS of its own, including a governed reversal.
create function public.supersede_appointment_change_sms()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  update public.appointment_change_sms_events set state='closed'
   where appointment_id=old.id and studio_id=old.studio_id and state <> 'closed';
  return new;
end $$;
revoke all on function public.supersede_appointment_change_sms() from public, anon, authenticated, service_role;
create trigger supersede_appointment_change_sms after update of status,starts_at,client_id,studio_id on public.appointments
  for each row when ((old.status,old.starts_at,old.client_id,old.studio_id)
                  is distinct from (new.status,new.starts_at,new.client_id,new.studio_id))
  execute function public.supersede_appointment_change_sms();

-- The channel choice on a public successor is final, even if a later send fails. The application reads
-- this for a short circuit. During rolling deploys the 0049 claim also sees zero updated rows.
create function public.appointment_change_sms_legacy_confirmation(p_studio_id uuid,p_appointment_id uuid)
returns boolean language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select exists (select 1 from public.appointments a
                  where a.studio_id=p_studio_id and a.id=p_appointment_id and a.status='confirmed'
                    and a.rescheduled_from_appointment_id is not null
                    and not exists (select 1 from public.appointment_change_sms_events e
                                     where e.appointment_id=a.id and e.studio_id=a.studio_id and e.successor));
$$;
revoke all on function public.appointment_change_sms_legacy_confirmation(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.appointment_change_sms_legacy_confirmation(uuid,uuid) to service_role;
create function public.guard_successor_sms_confirmation()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if exists (select 1 from public.appointment_change_sms_events e
              where e.appointment_id=old.id and e.studio_id=old.studio_id and e.successor)
    then return null; end if;
  return new;
end $$;
revoke all on function public.guard_successor_sms_confirmation() from public, anon, authenticated, service_role;
create trigger guard_successor_sms_confirmation before update of sms_confirmation_claimed_at on public.appointments
  for each row when (old.rescheduled_from_appointment_id is not null and new.sms_confirmation_claimed_at is not null
                     and new.sms_confirmation_send_attempts > old.sms_confirmation_send_attempts)
  execute function public.guard_successor_sms_confirmation();

create function public.appointment_change_sms_window(p_zone text,p_now timestamptz)
returns boolean language plpgsql stable set search_path = pg_catalog, pg_temp as $$
begin
  if nullif(btrim(p_zone),'') is null then return false; end if;
  return extract(hour from p_now at time zone p_zone) between 8 and 20;
exception when invalid_parameter_value then return false;
end $$;
revoke all on function public.appointment_change_sms_window(text,timestamptz) from public, anon, authenticated, service_role;

-- Only the service reads a destination. Require the exact client, choice and switch generation.
-- Neither non-identifying public routes nor owners can inspect pending events or another studio's STOPs.
create function public.appointment_change_sms_target(p_event_id uuid)
returns jsonb language sql stable set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object('eventId',e.event_id,'appointmentId',a.id,'studioId',s.id,'purpose',e.purpose,
         'startsAt',a.starts_at,'expiresAt',e.expires_at,'timezone',s.timezone,'phone',c.sms_phone,'senderTag',d.sender_tag)
    from public.appointment_change_sms_events e
    join public.appointments a on a.id=e.appointment_id and a.studio_id=e.studio_id and a.starts_at=e.starts_at
    join public.studios s on s.id=a.studio_id
    join public.clients c on c.id=a.client_id and c.studio_id=s.id
    left join public.sms_renewal_revisions r on r.client_id=c.id
    join public.appointment_change_sms_choices d on d.id=e.choice_id and d.client_id=c.id and d.studio_id=s.id
    join public.appointment_change_sms_settings w on w.studio_id=s.id
   where e.event_id=p_event_id and e.state in ('leased','waiting') and e.expires_at > clock_timestamp()
     and c.archived_at is null and c.sms_phone is not null and c.sms_consent_at is not null
     and d.accepted and d.contact_revision=coalesce(r.revision,c.id)
     and not exists (select 1 from public.appointment_change_sms_choices later
                      where later.client_id=c.id and later.studio_id=s.id and later.seq>d.seq)
     and not public.studio_sms_paused(s.id)
     and case when e.purpose='appointment_cancellation' then
           w.cancellations and w.cancellation_epoch=e.epoch and a.status='cancelled'
           and a.cancellation_kind is distinct from 'rescheduled'
         else w.reschedules and w.reschedule_epoch=e.epoch and a.status='confirmed' end;
$$;
revoke all on function public.appointment_change_sms_target(uuid) from public, anon, authenticated, service_role;

-- One targeted event after commit, or the oldest due event for a bounded scheduler pass.
-- A quiet-hours deferral consumes no provider attempt. No wall-clock arithmetic across DST boundaries.
create function public.claim_appointment_change_sms(p_studio_id uuid,p_appointment_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_event uuid;
  v_target jsonb;
  v_lease uuid := gen_random_uuid();
  v_now timestamptz := clock_timestamp();
begin
  if (p_studio_id is null) <> (p_appointment_id is null) then return null; end if;
  select e.event_id into v_event from public.appointment_change_sms_events e
   where e.state in ('waiting','leased') and e.attempts<3 and e.due_at<=v_now
     and (p_studio_id is null or (e.studio_id=p_studio_id and e.appointment_id=p_appointment_id))
   order by e.due_at,e.event_id limit 1 for update skip locked;
  if not found then return jsonb_build_object('state','idle'); end if;
  v_target := public.appointment_change_sms_target(v_event);
  if v_target is null then
    update public.appointment_change_sms_events set state='closed' where event_id=v_event;
    return jsonb_build_object('state','skipped');
  end if;
  if public.appointment_change_sms_window(v_target->>'timezone',v_now) is not true then
    update public.appointment_change_sms_events set state='waiting',due_at=v_now+interval '14 minutes' where event_id=v_event;
    return jsonb_build_object('state','deferred');
  end if;
  update public.appointment_change_sms_events
     set state='leased',attempts=attempts+1,lease_id=v_lease,due_at=v_now+interval '2 minutes'
   where event_id=v_event;
  return v_target || jsonb_build_object('state','leased','leaseId',v_lease);
end $$;
revoke all on function public.claim_appointment_change_sms(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.claim_appointment_change_sms(uuid,uuid) to service_role;

-- At the final provider boundary the exact lease becomes the immutable ledger message ID.
-- No speculative destination note can interfere with the phone-wide missed-STOP check.
create function public.authorize_appointment_change_sms(
  p_event_id uuid,p_lease_id uuid,p_phone text,p_phone_hashes jsonb,p_key_ids text[],
  p_sender text,p_sender_tag text,p_timezone text
) returns boolean language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_studio uuid;
  v_client uuid;
  v_appointment uuid;
  v_target jsonb;
  v_authority text;
begin
  if p_lease_id is null or p_phone is null or p_sender is null or p_sender !~ '^[+][1-9][0-9]{7,14}$'
     or p_sender_tag is null or p_timezone is null then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended('sms_keyword:'||p_phone,0));
  select a.studio_id,a.id,a.client_id into v_studio,v_appointment,v_client
    from public.appointment_change_sms_events e join public.appointments a on a.id=e.appointment_id and a.studio_id=e.studio_id
   where e.event_id=p_event_id and e.state='leased' and e.lease_id=p_lease_id for share of a;
  if not found then return false; end if;
  perform 1 from public.clients where id=v_client and studio_id=v_studio for share;
  perform 1 from public.appointment_change_sms_settings where studio_id=v_studio for share;
  select d.authority into v_authority from public.appointment_change_sms_events e
    join public.appointment_change_sms_choices d on d.id=e.choice_id
   where e.event_id=p_event_id and e.lease_id=p_lease_id and e.state='leased' for update of e;
  if not found then return false; end if;
  v_target := public.appointment_change_sms_target(p_event_id);
  if v_target is null or v_target->>'phone' is distinct from p_phone
     or v_target->>'timezone' is distinct from p_timezone or v_target->>'senderTag' is distinct from p_sender_tag
     or public.sms_destination_blocked(v_studio,p_sender,p_phone) is not false
     or public.appointment_change_sms_authority(v_studio,v_client,p_phone,p_phone_hashes,p_key_ids)
        is distinct from v_authority then return false; end if;
  update public.appointment_change_sms_events e set state='dispatching'
   where e.event_id=p_event_id and e.state='leased' and e.lease_id=p_lease_id
     and e.due_at>clock_timestamp() and e.expires_at>clock_timestamp()
     and public.appointment_change_sms_window(p_timezone,clock_timestamp());
  if not found then return false; end if;
  insert into public.sms_outbound_messages(id,studio_id,purpose,appointment_id)
    values (p_lease_id,v_studio,v_target->>'purpose',v_appointment);
  if public.note_sms_send_destination(p_lease_id,p_sender,p_phone) is not true then
    raise exception 'missing SMS route' using errcode = '23514';
  end if;
  return true;
end $$;
revoke all on function public.authorize_appointment_change_sms(uuid,uuid,text,jsonb,text[],text,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.authorize_appointment_change_sms(uuid,uuid,text,jsonb,text[],text,text,text)
  to service_role;

-- Dispatching never expires into a retry. Only a definite refusal recorded against this lease may re-open it.
create function public.finish_appointment_change_sms(p_event_id uuid,p_lease_id uuid,p_retry boolean)
returns text language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_event public.appointment_change_sms_events;
  v_retry boolean := false;
begin
  select * into v_event from public.appointment_change_sms_events
    where event_id=p_event_id and lease_id=p_lease_id and state in ('leased','dispatching') for update;
  if not found then return 'stale'; end if;
  if p_retry and v_event.attempts<3 and v_event.expires_at>clock_timestamp()+interval '5 minutes'
     and (v_event.state='leased' or exists (select 1 from public.sms_outbound_messages m
          where m.id=p_lease_id and m.studio_id=v_event.studio_id and m.appointment_id=v_event.appointment_id
            and m.purpose=v_event.purpose and m.status='refused' and m.provider_message_sid is null)) then
    v_retry := true;
  end if;
  update public.appointment_change_sms_events set state=case when v_retry then 'waiting' else 'closed' end,
    due_at=clock_timestamp()+interval '5 minutes' where event_id=p_event_id;
  return case when v_retry then 'retry' else 'closed' end;
end $$;
revoke all on function public.finish_appointment_change_sms(uuid,uuid,boolean) from public, anon, authenticated, service_role;
grant execute on function public.finish_appointment_change_sms(uuid,uuid,boolean) to service_role;

commit;
