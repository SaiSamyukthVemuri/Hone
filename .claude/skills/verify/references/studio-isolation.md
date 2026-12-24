# Studio isolation: what to try

For anything that reads or writes studio records, adds a link, export or database function, or changes a role. Use two synthetic studios, one person who belongs to both, and one receptionist. Each fault named here was really found in Hone and fixed.

**The studio can change under an open page**
- Open the page for studio A, switch to B in another tab, save in the first tab. The studio comes from a cookie at the moment of saving, so A's details could be written into B. The save must refuse and say that nothing was saved.
- The app stamps server actions (`components/page-studio-guard.tsx`). A download or a plain form is not stamped: it must carry `PAGE_STUDIO_PARAM` and pass it to the studio check. Copy `app/(app)/financials/statements/[clientId]/export.csv/route.ts`; test like `tests/app/settings/studio-details-stale-tab.test.ts`.
- Open a link to a record in the other studio. Somebody who works in both is offered the switch, everybody else gets "not found": `tests/app/staff-link-other-studio.test.ts`.

**The service role sees every studio**
- A read with `createAdminClient()` needs its own studio filter and comes after a read that proved membership. List the file in `tests/security/service-role-allowlist.ts`. That test shows that a guard is named, not that the query is scoped: ask with an id from studio B.
- When a table becomes owner-only, other roles read zero rows and no error, and a special price then looks like "no special price". Find every reader first, and sign in as each role: `tests/db/pricing-read-ordering.db.test.ts`.

**Cut lists look complete**
- The API returns at most 1,000 rows and says nothing about the rest. A read over a whole studio or many clients must page, or treat a full answer as "could not be loaded": `lib/supabase/row-cap.ts`, `tests/lib/images/linked-photo-counts.test.ts`.

**The receptionist**
- A receptionist belongs to the studio but is not a practitioner. Read the data that arrives, not only the screen: `tests/db/receptionist-name-rule.db.test.ts`.
- A new database function needs an entry in `tests/db/receptionist-callable-surface.map.ts` and a run of `tests/db/no-studio-user-surface.db.test.ts`. Both run only in the database lane, so a forgotten entry shows up late.

**A refusal proves little by itself**
- A photo test sent a request that was invalid for another reason, so its refusal said nothing about studios. Send one valid request from studio A and see it succeed, then the same from B and see it refused: `e2e/fett-session-photos-handoff.spec.ts`.

**Where the harnesses are**
- Database, as a signed-in person: `seedStudio` and `asUser` in `tests/db/helpers/harness.ts`; example `tests/db/cross-studio-isolation.db.test.ts`. Your own database only (`CLAUDE.md`, section 5).
- Browser: `e2e/desk-finder-and-isolation.spec.ts`.
