import { test, expect } from "@playwright/test";
import { prepareDeskPage, signInWithMagicLink } from "./helpers/desk";
import { createLocalAuthUser, seedE2eStudio, sql } from "./helpers/seed";

// A receptionist who has ALREADY accepted signs in again. reconcile_my_pending_invitation has nothing left to do (no_invitation), so the callback used to
// keep /dashboard, which sends a user with no practitioner membership to /no-access and its paid-signup form ("Start your studio"). They belong on the desk.
// Unit coverage: tests/app/auth-callback-receptionist-repeat-signin.test.ts. This proves it through the real callback and session.

test("a receptionist signing in again lands on the desk and is never shown the paid-signup page", async ({ page }) => {
  test.setTimeout(240_000);
  const studio = await seedE2eStudio();
  await sql(`insert into public.platform_rollouts as r (key, mode) values ('front_desk', 'pilot') on conflict (key) do update set mode = 'pilot', updated_at = now() where r.mode = 'off'`);
  await sql(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('front_desk', $1) on conflict do nothing`, [studio.studioId]);
  const email = `desk-repeat-${studio.runId}@harness.local`;
  const userId = await createLocalAuthUser(email);
  await sql("insert into public.studio_receptionists (studio_id,user_id,display_name,active) values ($1,$2,'Front desk',true)", [studio.studioId, userId]);
  expect((await sql(`select 1 from public.pending_invitations where lower(email) = $1`, [email])).length).toBe(0);

  await prepareDeskPage(page);
  await signInWithMagicLink(page, email);
  await page.waitForURL(/\/desk(?:\?|$)/, { timeout: 60_000 });
  await expect(page.getByText("Start your studio")).toHaveCount(0);
  await expect(page.getByText(/Continue to Stripe/i)).toHaveCount(0);
  expect(page.url()).not.toMatch(/\/no-access/);
});
