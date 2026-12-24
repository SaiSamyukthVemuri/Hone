-- KAPPA ONLY. Never add this file to a branch that goes to main, and never run it in production.
-- Puts 0514 back to the version of b80b5a422.
-- The first claim times are lost with the column.
begin;
set local lock_timeout = '5s';

do $check$
declare v_bad text;
begin
  select string_agg(w.fn, ', ') into v_bad
    from (values
      ('public.claim_client_email_send(uuid,text,text,text,integer)', '7c8f28745b88933000477cddbad7fea1')) w(fn, body_md5)
    left join pg_catalog.pg_proc p on p.oid = pg_catalog.to_regprocedure(w.fn)
   where p.oid is null or pg_catalog.md5(p.prosrc) is distinct from w.body_md5;
  if v_bad is not null then
    raise exception '0514 way back: expected the caught-up 0514, not found for: %', v_bad using errcode = '23514';
  end if;
end;
$check$;

create or replace function public.claim_client_email_send(
  p_studio_id uuid,
  p_template_key text,
  p_dedupe_key text,
  p_suppress_key text,
  p_suppress_seconds integer
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_row public.client_email_sends%rowtype;
  v_found boolean;
begin
  if p_studio_id is null or p_template_key is null or p_dedupe_key is null then
    raise exception 'claim_client_email_send: studio, template key and dedupe key are required' using errcode = '22004';
  end if;
  if (p_suppress_key is null) <> (p_suppress_seconds is null)
     or (p_suppress_seconds is not null and (p_suppress_seconds < 1 or p_suppress_seconds > 31536000)) then
    raise exception 'claim_client_email_send: suppression key and window go together; window 1 s to 1 year' using errcode = '22023';
  end if;

  -- One claimant at a time per suppression key (or per dedupe key when there is none), so two different emails about the same
  -- card cannot both pass the suppression check.
  perform pg_advisory_xact_lock(hashtextextended(
    'client_email_sends:' || p_studio_id::text || ':' || coalesce('s:' || p_suppress_key, 'd:' || p_template_key || ':' || p_dedupe_key), 0));

  select * into v_row from public.client_email_sends
   where studio_id = p_studio_id and template_key = p_template_key and dedupe_key = p_dedupe_key
   for update;
  v_found := found;
  if v_found then
    if v_row.status = 'sent'
       or (v_row.status = 'claimed' and v_row.claimed_at > v_now - interval '5 minutes')
       or v_row.attempts >= 3 then
      return 'duplicate';
    end if;
  end if;

  if p_suppress_key is not null and exists (
    select 1 from public.client_email_sends s
     where s.studio_id = p_studio_id
       and s.suppress_key = p_suppress_key
       and not (s.template_key = p_template_key and s.dedupe_key = p_dedupe_key)
       and (
         (s.status = 'sent' and s.sent_at > v_now - make_interval(secs => p_suppress_seconds))
         or (s.status = 'claimed' and s.claimed_at > v_now - interval '5 minutes')
       )
  ) then
    return 'suppressed';
  end if;

  if v_found then
    update public.client_email_sends
       set status = 'claimed', attempts = v_row.attempts + 1, claimed_at = v_now, updated_at = v_now,
           suppress_key = p_suppress_key
     where id = v_row.id;
    return 'claimed';
  end if;

  insert into public.client_email_sends (studio_id, template_key, dedupe_key, suppress_key, status, attempts, claimed_at, updated_at)
  values (p_studio_id, p_template_key, p_dedupe_key, p_suppress_key, 'claimed', 1, v_now, v_now)
  on conflict on constraint client_email_sends_once do nothing;
  if not found then
    return 'duplicate';
  end if;
  return 'claimed';
end;
$$;

alter table public.client_email_sends drop column first_claimed_at;

commit;
