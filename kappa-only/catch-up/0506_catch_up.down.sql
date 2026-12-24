-- KAPPA ONLY. Never add this file to a branch that goes to main, and never run it in production.
-- Puts the 0506 function back to the version of b80b5a422.
-- Wording that was published meanwhile stays published.
begin;
set local lock_timeout = '5s';

do $check$
declare v_bad text;
begin
  select string_agg(w.fn, ', ') into v_bad
    from (values
      ('public.publish_email_template_draft(uuid,text,integer,integer,bigint)', 'a2e914ef5613a82f3f3bd15802d8e59c')) w(fn, body_md5)
    left join pg_catalog.pg_proc p on p.oid = pg_catalog.to_regprocedure(w.fn)
   where p.oid is null or pg_catalog.md5(p.prosrc) is distinct from w.body_md5;
  if v_bad is not null then
    raise exception '0506 way back: expected the caught-up 0506, not found for: %', v_bad using errcode = '23514';
  end if;
end;
$check$;

create or replace function public.publish_email_template_draft(p_studio_id uuid, p_template_key text, p_expected_draft_version integer, p_expected_published_version integer, p_expected_branding_revision bigint)
returns public.studio_email_template_versions
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_row public.studio_email_template_versions; v_branding boolean;
begin
  perform public.email_template_guard(p_studio_id, null);
  perform public.email_template_guard(p_studio_id, p_template_key);
  v_branding := public.email_branding_apply_draft(p_studio_id, p_expected_branding_revision, true);
  if p_expected_draft_version > 0 then
    perform public.email_template_supersede_published(p_studio_id, p_template_key, p_expected_published_version);
    update public.studio_email_template_versions set state = 'published', published_at = now(), published_by = auth.uid()
     where studio_id = p_studio_id and template_key = p_template_key and state = 'draft' and version = p_expected_draft_version
    returning * into v_row;
    if v_row.id is null then raise exception 'This template changed. Refresh and try again' using errcode = 'HN409'; end if;
  elsif not v_branding then
    raise exception 'There is nothing to publish' using errcode = 'HN409';
  end if;
  return v_row;
end;
$$;

commit;
