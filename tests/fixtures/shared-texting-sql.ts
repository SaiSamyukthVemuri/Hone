/** Opens Hone's shared number for Canada, as the button in Admin does. Open already: nothing changes. */
export const OPEN_CANADA_SQL =
  "select s.result from (select public.shared_texting_count_if(true) as n) c cross join lateral public.set_shared_texting_open(true, c.n, 'synthetic fixture') s";

/** After the opening: this studio was here before it. */
export const HERE_BEFORE_SQL = `insert into public.studios_made_before (moment, studio_id)
  select 'canada_opening', $1::uuid from public.shared_texting_switch where first_opened_at is not null on conflict do nothing`;

/** A complimentary arrangement that the studio's owner accepted, so the studio has a plan. */
export const ACCEPTED_PLAN_SQL = `insert into public.hone_studio_agreements
    (studio_id, version, state, plan, practitioner_limit, receptionist_limit, arrangement, list_price_minor, statement, text_version,
     basis, sent_at, accepted_at, accepted_by, accepted_email, terms_version, privacy_version, created_by, created_by_email)
  select p.studio_id, 1, 'accepted', 'studio', 3, 1, 'complimentary', 9900, '{"headline": "Complimentary Studio plan", "rows": [], "sentences": []}'::jsonb, 'fixture-1',
         'owner_accepted', now(), now(), p.user_id, 'owner@harness.local', 'fixture-1', 'fixture-1', p.user_id, 'operator@harness.local'
    from public.practitioners p where p.studio_id = $1 and p.role = 'owner' and p.active limit 1
  on conflict do nothing`;

/** The press of an existing studio's owner on "Turn on texts". A studio that texts already stays as it is. */
export const TURN_ON_SQL = `select public.turn_on_shared_texting(p.studio_id, p.user_id, 'shared_texting_agreement_v1', 'Synthetic fixture') as result
    from public.practitioners p where p.studio_id = $1 and p.role = 'owner' and p.active limit 1`;
