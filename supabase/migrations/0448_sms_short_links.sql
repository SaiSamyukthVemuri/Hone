-- 0448 SMS SHORT LINKS. Forward migration. Depends only on public.studios (0001); independent of the unapplied 0442 and 0447.
-- ORDER: apply this BEFORE the application change ships
--
-- Why. Appointment and waitlist texts carry signed links of about 200 characters, so most texts go out as three segments. A text
-- can instead carry https://<app>/i/<short id>, which the app resolves on the server to the SAME long link. The destination page
-- still runs every expiry, single-use and studio check; a short id grants nothing the long link does not.
--
-- What a row holds, and what it does not.
--   * id_hash: sha256 of the short id, hex. The short id itself is never stored, so the table cannot answer a guessed or leaked id
--     without the id.
--   * The destination paths (/intake/<token>, /manage/<token> or /invitation/<token>), each with its own token's expiry, are stored
--     ONLY as AES-256-GCM ciphertext under a key derived from the short id. A copy of the table cannot rebuild any link: waitlist
--     invitation tokens stay hash-at-rest. Purpose 'appointment' holds an intake and a manage destination: the app shows a page with
--     one button for each destination whose own token is still live.
--   * expires_at is the latest of its destinations' own expiries and never later. resolve_sms_short_link answers nothing for an
--     expired row.
--   * studio_id cascades a studio's removal. No client, phone or appointment identifier is stored in clear.
--
-- Access. Two service_role-only commands. The table is revoked from every API role, RLS is on and forced, and there are no policies.
-- Expired rows are deleted, a bounded batch at a time, by issue_sms_short_link, so the table holds roughly the live links.
--
-- The app keeps sending today's long links until this is applied: issuing a short link that fails for any reason (this command
-- missing included) falls back to the long link.

begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.studios') is null then
    raise exception '0448: public.studios is missing; refusing' using errcode = '55000';
  end if;
  if to_regclass('public.sms_short_links') is not null
     or to_regprocedure('public.issue_sms_short_link(text,uuid,text,timestamptz,text,text)') is not null
     or to_regprocedure('public.resolve_sms_short_link(text)') is not null then
    raise exception '0448: an sms short link object already exists' using errcode = '55000';
  end if;
end $$;

create table public.sms_short_links (
  id_hash    text primary key,
  studio_id  uuid not null references public.studios (id) on delete cascade,
  purpose    text not null,
  nonce      text not null,
  ciphertext text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  constraint sms_short_links_id_hash_check check (id_hash ~ '^[0-9a-f]{64}$'),
  constraint sms_short_links_purpose_check check (purpose in ('intake', 'manage', 'waitlist_invitation', 'appointment')),
  constraint sms_short_links_nonce_check check (nonce ~ '^[A-Za-z0-9_-]{16}$'),
  constraint sms_short_links_ciphertext_check check (ciphertext ~ '^[A-Za-z0-9_-]+$' and char_length(ciphertext) between 24 and 4096)
);
create index sms_short_links_expires_at_idx on public.sms_short_links (expires_at);
create index sms_short_links_studio_id_idx on public.sms_short_links (studio_id);

alter table public.sms_short_links enable row level security;
alter table public.sms_short_links force row level security;
revoke all on public.sms_short_links from public, anon, authenticated, service_role;

-- Issue one short link. Returns false for an already-expired link. An unknown studio raises on the foreign key and a colliding
-- id_hash (2^-72 per pair) raises on the primary key; neither overwrites, and the caller falls back to the long link.
create function public.issue_sms_short_link(
  p_id_hash text,
  p_studio_id uuid,
  p_purpose text,
  p_expires_at timestamptz,
  p_nonce text,
  p_ciphertext text
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if p_id_hash is null or p_studio_id is null or p_purpose is null or p_expires_at is null
     or p_nonce is null or p_ciphertext is null or p_expires_at <= now() then
    return false;
  end if;
  delete from public.sms_short_links
   where ctid in (select ctid from public.sms_short_links where expires_at < now() order by expires_at limit 50);
  insert into public.sms_short_links (id_hash, studio_id, purpose, nonce, ciphertext, expires_at)
  values (p_id_hash, p_studio_id, p_purpose, p_nonce, p_ciphertext, p_expires_at);
  return true;
end $$;

-- Resolve one short link. An unknown or expired id returns no row; the caller cannot tell the two apart.
create function public.resolve_sms_short_link(p_id_hash text)
returns table (purpose text, nonce text, ciphertext text, expires_at timestamptz)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select l.purpose, l.nonce, l.ciphertext, l.expires_at
    from public.sms_short_links l
   where l.id_hash = p_id_hash
     and l.expires_at > now();
$$;

revoke all on function public.issue_sms_short_link(text, uuid, text, timestamptz, text, text) from public, anon, authenticated, service_role;
revoke all on function public.resolve_sms_short_link(text) from public, anon, authenticated, service_role;
grant execute on function public.issue_sms_short_link(text, uuid, text, timestamptz, text, text) to service_role;
grant execute on function public.resolve_sms_short_link(text) to service_role;

comment on table public.sms_short_links is
  '0448. One row per short link in an SMS. id_hash = sha256(short id); the destination path is AES-256-GCM ciphertext under a key derived from the short id, so the table alone cannot rebuild a link. expires_at is the link''s own expiry. service_role commands only.';

commit;
