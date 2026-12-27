-- ORDER: apply this BEFORE the application change ships
-- 0669: the email that tells the owners of a studio, at least 30 days before, that Hone's platform fee can start. It is for a studio that already took a
-- card payment through Hone: the check of 0597 (platform_fee_notice_missing) refuses to switch the fee on there until 30 days after owner_told_on.
-- It writes no row, sends nothing, switches no fee on and weakens no rule of 0597 or 0666.
--
-- It uses the outbox of 0599 with one more kind, 'platform_fee_notice'. Only an operator starts such an email, one studio at a time, in Admin.
--   queue_platform_fee_notice    one email for each active owner, for this rate and wording. It prepares the fee (never enabled) with set_studio_platform_fee, so
--                                a draft wording, an exempt studio and a studio without a recorded country are refused there, and the owner can read and accept it.
--                                An email that is waiting, on its way, accepted or without a clear answer is never doubled. One that was refused or bounced may be tried again.
--   record_platform_fee_notice   once the email of every active owner was delivered: saves the UTC day of the last one as owner_told_on. An email that is only
--                                accepted by the provider counts only with p_looked_up: an operator saw the delivery at the provider. The audit row keeps that.
--                                A day that is there already is never moved.
-- claim_studio_message is the one of 0607 with one change: the worker (no message named) never takes this kind either, so no cron and no deployment can send one.
-- record_terms_notice_delivery is the one of 0607 and now also notes a delivery or a bounce of this kind.
-- It needs 0597, 0599, 0607 and 0666, and stops where 0637 is applied. If 0637 comes later, it needs a version that keeps this kind and this rule.
-- Rollback: supabase/rollbacks/0669_platform_fee_notice.down.sql, only while no such email exists.
-- Proved in tests/db/platform-fee-notice-0669.db.test.ts.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.queue_terms_notices(text,jsonb,uuid,text)') is null
     or to_regprocedure('public.studio_took_card_payment(uuid)') is null
     or to_regclass('public.studio_platform_fee_stops') is null then
    raise exception '0669 needs 0597, 0607 and 0666' using errcode = '23514';
  end if;
  if to_regprocedure('public.record_platform_fee_notice(uuid,boolean,uuid,text)') is not null then
    raise exception '0669 is already applied' using errcode = '23514';
  end if;
  -- Exactly the text of 0607. A later file that changed it, such as 0637, also added kinds and a rule that this file would take away without an error.
  if (select md5(prosrc) from pg_catalog.pg_proc where oid = to_regprocedure('public.claim_studio_message(uuid)')) is distinct from 'd02d89003417f6039a8bbf17653f9a83'
     or to_regprocedure('public.queue_studio_access_notice(uuid,text,jsonb,uuid,text)') is not null then
    raise exception '0669: another file (0637?) already changed the emails to studios, and this one would undo it. Use the version of 0669 that keeps its kinds.' using errcode = '23514';
  end if;
end $$;

alter table public.hone_studio_messages add column fee_bps smallint;
alter table public.hone_studio_messages add column fee_wording text;
alter table public.hone_studio_messages drop constraint hone_studio_messages_kind_check;
alter table public.hone_studio_messages add constraint hone_studio_messages_kind_check
  check (kind in ('invitation', 'access_ending', 'terms_notice', 'platform_fee_notice'));
alter table public.hone_studio_messages add constraint hone_studio_messages_fee_notice check (
  (kind = 'platform_fee_notice') = (fee_bps is not null) and (kind = 'platform_fee_notice') = (fee_wording is not null));
create unique index hone_studio_messages_fee_notice_once on public.hone_studio_messages (studio_id, fee_bps, fee_wording, lower(recipient))
  where kind = 'platform_fee_notice' and state not in ('failed', 'bounced');

create or replace function public.claim_studio_message(p_message uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  m public.hone_studio_messages;
begin
  update public.hone_studio_messages set state = 'uncertain', lease = null, lease_until = null, settled_at = now(),
    error_code = 'no_answer' where state = 'sending' and lease_until < now();
  -- A notice that was withdrawn, or that can no longer give the owner 90 days, never leaves.
  update public.hone_studio_messages w set state = 'failed', settled_at = now(), error_code = 'no_longer_valid'
   where w.state = 'pending' and w.kind = 'access_ending' and not exists (select 1 from public.hone_access_endings e
     where e.message_id = w.id and e.withdrawn_at is null and now() + interval '90 days' <= e.ends_at);
  select * into m from public.hone_studio_messages
   where state = 'pending' and (id = p_message or (p_message is null and kind not in ('terms_notice', 'platform_fee_notice') and next_attempt_at <= now()))
   order by next_attempt_at, created_at limit 1 for update skip locked;
  if not found then return null; end if;
  update public.hone_studio_messages set state = 'sending', lease = gen_random_uuid(), lease_until = now() + interval '5 minutes',
    attempts = attempts + 1, first_attempt_at = coalesce(first_attempt_at, now()), last_attempt_at = now()
   where id = m.id returning * into m;
  return jsonb_build_object('id', m.id, 'lease', m.lease, 'recipient', m.recipient, 'payload', m.payload);
end $$;

create or replace function public.record_terms_notice_delivery(p_message uuid, p_provider_id text, p_state text, p_code text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_state is null or p_state not in ('delivered', 'bounced') then
    raise exception 'record_terms_notice_delivery: unknown state' using errcode = '22023';
  end if;
  update public.hone_studio_messages set state = p_state, error_code = left(p_code, 100)
   where id = p_message and kind in ('terms_notice', 'platform_fee_notice') and provider_id = p_provider_id and state in ('sent', 'delivered');
  return found;
end $$;

-- The addresses that must be told: every active owner with a confirmed address and an open login.
create function public.platform_fee_notice_owners(p_studio uuid) returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct lower(u.email) order by lower(u.email)), '{}')
    from public.practitioners p join auth.users u on u.id = p.user_id
   where p.studio_id = p_studio and p.role = 'owner' and p.active and u.email_confirmed_at is not null
     and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now());
$$;

-- changed: the messages are not for exactly these owners. not_needed: no card payment yet, the owner accepts in Settings (0666).
-- already_on and already_told need no email. Any other word is the answer of set_studio_platform_fee, and nothing was saved.
create function public.queue_platform_fee_notice(p_studio uuid, p_fee_bps integer, p_wording text, p_messages jsonb, p_actor uuid, p_actor_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_wording text := btrim(p_wording);
  v_set public.studio_platform_fee_settings%rowtype;
  v_payload jsonb;
  v_answer jsonb;
  v_made integer := 0;
  r text;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  if p_studio is null or p_fee_bps is null or p_fee_bps not between 1 and 50 or coalesce(length(v_wording), 0) not between 1 and 100
     or jsonb_typeof(p_messages) is distinct from 'array' or jsonb_array_length(p_messages) not between 1 and 50 then
    raise exception 'queue_platform_fee_notice: a studio, a rate, a wording and 1 to 50 messages' using errcode = '22023';
  end if;
  perform 1 from public.studios where id = p_studio for no key update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if not public.studio_took_card_payment(p_studio) then return jsonb_build_object('status', 'not_needed'); end if;
  select * into v_set from public.studio_platform_fee_settings where studio_id = p_studio;
  if found and v_set.enabled then return jsonb_build_object('status', 'already_on'); end if;
  if found and v_set.fee_bps = p_fee_bps and v_set.wording_version = v_wording and v_set.owner_told_on is not null then
    return jsonb_build_object('status', 'already_told');
  end if;
  if (select array_agg(distinct lower(t.v->>'to') order by lower(t.v->>'to')) from jsonb_array_elements(p_messages) as t(v))
     is distinct from public.platform_fee_notice_owners(p_studio) then
    return jsonb_build_object('status', 'changed');
  end if;
  r := public.set_studio_platform_fee(p_studio, false, p_fee_bps, p_actor_email, 'prepared for the notice to its owners', 'notice of ' || v_wording, v_wording);
  if r not in ('ok', 'unchanged') then return jsonb_build_object('status', r); end if;
  for v_payload in select t.v from jsonb_array_elements(p_messages) as t(v) order by lower(t.v->>'to') loop
    update public.hone_studio_messages m set state = 'failed', settled_at = now(), error_code = 'replaced'
     where m.kind = 'platform_fee_notice' and m.studio_id = p_studio and m.fee_bps = p_fee_bps and m.fee_wording = v_wording
       and m.state = 'pending' and lower(m.recipient) = lower(v_payload->>'to') and m.payload <> v_payload;
    insert into public.hone_studio_messages(studio_id, kind, fee_bps, fee_wording, recipient, payload, created_by, created_by_email)
      values (p_studio, 'platform_fee_notice', p_fee_bps, v_wording, v_payload->>'to', v_payload, p_actor, p_actor_email)
      on conflict do nothing;
    if found then v_made := v_made + 1; end if;
  end loop;
  select jsonb_agg(jsonb_build_object('id', m.id, 'state', m.state) order by lower(m.recipient)) into v_answer
    from public.hone_studio_messages m where m.kind = 'platform_fee_notice' and m.studio_id = p_studio and m.fee_bps = p_fee_bps
     and m.fee_wording = v_wording and m.state not in ('failed', 'bounced') and lower(m.recipient) = any(public.platform_fee_notice_owners(p_studio));
  perform public.hone_commercial_audit(p_actor, p_actor_email, p_studio, 'studio', p_studio::text, 'platform_fee_notice_queued',
    jsonb_build_object('fee_bps', p_fee_bps, 'wording', v_wording, 'owners', jsonb_array_length(p_messages), 'queued', v_made));
  return jsonb_build_object('status', 'queued', 'messages', v_answer);
end $$;

create function public.record_platform_fee_notice(p_studio uuid, p_looked_up boolean, p_actor uuid, p_actor_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_set public.studio_platform_fee_settings%rowtype;
  v_owners text[];
  v_told date;
  v_count integer;
  r text;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  perform 1 from public.studios where id = p_studio for no key update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  select * into v_set from public.studio_platform_fee_settings where studio_id = p_studio;
  if not found then return jsonb_build_object('status', 'not_prepared'); end if;
  -- set_studio_platform_fee(false) on a fee that is on would stop it.
  if v_set.enabled then return jsonb_build_object('status', 'already_on'); end if;
  if v_set.owner_told_on is not null then return jsonb_build_object('status', 'already_told', 'told_on', v_set.owner_told_on); end if;
  v_owners := public.platform_fee_notice_owners(p_studio);
  select max((m.last_attempt_at at time zone 'utc')::date), count(distinct lower(m.recipient)) into v_told, v_count
    from public.hone_studio_messages m where m.kind = 'platform_fee_notice' and m.studio_id = p_studio and m.fee_bps = v_set.fee_bps
     and m.fee_wording = v_set.wording_version and (m.state = 'delivered' or (p_looked_up is true and m.state = 'sent')) and lower(m.recipient) = any(v_owners);
  if v_count = 0 or v_count <> cardinality(v_owners) then return jsonb_build_object('status', 'not_all'); end if;
  r := public.set_studio_platform_fee(p_studio, false, v_set.fee_bps, p_actor_email, 'every owner was told by email', v_set.verification_reference, v_set.wording_version, v_told);
  if r <> 'ok' then return jsonb_build_object('status', r); end if;
  perform public.hone_commercial_audit(p_actor, p_actor_email, p_studio, 'studio', p_studio::text, 'platform_fee_notice_recorded',
    jsonb_build_object('told_on', v_told, 'owners', v_count, 'looked_up_by_operator', p_looked_up is true));
  return jsonb_build_object('status', 'recorded', 'told_on', v_told);
end $$;

revoke all on function public.platform_fee_notice_owners(uuid) from public, anon, authenticated, service_role;
revoke all on function public.queue_platform_fee_notice(uuid, integer, text, jsonb, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.record_platform_fee_notice(uuid, boolean, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.queue_platform_fee_notice(uuid, integer, text, jsonb, uuid, text) to service_role;
grant execute on function public.record_platform_fee_notice(uuid, boolean, uuid, text) to service_role;

commit;
