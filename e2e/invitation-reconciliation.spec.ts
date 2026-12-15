import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import {
  createLocalAuthUser,
  insertBareStudio,
  insertPendingInvite,
  insertEvidenceMembership,
  insertMembershipInStudio,
  sql,
} from "./helpers/seed";
import { listMessageIds, waitForMagicLink } from "./helpers/mail";
import { E2E_APP_ORIGIN } from "./helpers/local-env";
async function signIn(page: Page, email: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("I am using my invited email address").check();
  await page.locator("#login-email").fill(email);
  const seen = await listMessageIds(email);
  await page.getByRole("button", { name: /send magic link/i }).click();
  const link = await waitForMagicLink(email, E2E_APP_ORIGIN, { excludeIds: seen });
  await page.goto(link);
}
async function invitationAndMembership(studioId: string, address: string, userId: string) {
  const [invite] = await sql<{ status: string }>(
    `select status from public.pending_invitations where studio_id = $1 and lower(email) = lower($2)`,
    [studioId, address],
  );
  const members = await sql(`select 1 from public.practitioners where studio_id = $1 and user_id = $2`, [studioId, userId]);
  return { invite: invite?.status, members: members.length };
}
function email(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}@harness.local`;
}
test.describe("invitation reconciliation — existing accounts", () => {
  test("no evidence: routed to explicit acceptance; cannot enter the app until accepting", async ({
    page,
  }) => {
    const owner = email("recon1");
    const userId = await createLocalAuthUser(owner);
    expect(userId).toBeTruthy();
    const studio = await insertBareStudio("recon1-target");
    await insertPendingInvite(studio.studioId, owner);
    await signIn(page, owner);
    await page.waitForURL(/\/accept-invitation/, { timeout: 30_000 });
    await expect(
      page.getByRole("heading", { name: "Join your studio" }),
    ).toBeVisible();
    await expect(page.getByText(studio.name).first()).toBeVisible();
    const join = page.getByRole("button", { name: /Join .* as/ });
    await expect(join).toBeDisabled();
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/no-access/);
    await page.goto("/accept-invitation");
    await page
      .getByLabel(/I agree to the current/)
      .check();
    await page.getByRole("button", { name: /Join .* as/ }).click();
    await page.waitForURL(/\/dashboard/, { timeout: 30_000 });
  });
  test("consent given at another studio is not reused: the new studio still asks (HON-212)", async ({
    page,
  }) => {
    const owner = email("recon2");
    const userId = await createLocalAuthUser(owner);
    await insertEvidenceMembership(userId, owner, false);
    const studio = await insertBareStudio("recon2-target");
    await insertPendingInvite(studio.studioId, owner);
    await signIn(page, owner);
    await page.waitForURL(/\/accept-invitation/, { timeout: 30_000 });
    await expect(page.getByText(studio.name).first()).toBeVisible();
    expect(await invitationAndMembership(studio.studioId, owner, userId)).toEqual({ invite: "pending", members: 0 });
  });
  test("one-studio user added to a second: accepts explicitly, then the chooser appears, nothing auto-selected", async ({
    page,
  }) => {
    const owner = email("recon3");
    const userId = await createLocalAuthUser(owner);
    await insertEvidenceMembership(userId, owner, true);
    const studio = await insertBareStudio("recon3-target");
    await insertPendingInvite(studio.studioId, owner);
    await signIn(page, owner);
    await page.waitForURL(/\/accept-invitation/, { timeout: 30_000 });
    expect(await invitationAndMembership(studio.studioId, owner, userId)).toEqual({ invite: "pending", members: 0 });
    await page.getByLabel(/I agree to the current/).check();
    await page.getByRole("button", { name: /Join .* as/ }).click();
    await expect(
      page.getByRole("heading", { name: "Choose a studio" }),
    ).toBeVisible({ timeout: 30_000 });
    expect(await invitationAndMembership(studio.studioId, owner, userId)).toEqual({ invite: "accepted", members: 1 });
  });
  test("conflicting membership: safe support message, no raw error text", async ({
    page,
  }) => {
    const invitedEmail = email("recon6");
    const target = await insertBareStudio("recon6-target");
    const otherId = await createLocalAuthUser(email("recon6-other"));
    await insertMembershipInStudio(target.studioId, otherId, invitedEmail);
    await createLocalAuthUser(invitedEmail);
    await insertPendingInvite(target.studioId, invitedEmail);
    await signIn(page, invitedEmail);
    await page.waitForURL(/\/no-access\?reason=invite-conflict/, {
      timeout: 30_000,
    });
    await expect(
      page.getByText(/contact the studio or Hone support/i),
    ).toBeVisible();
    await expect(page.getByText(/duplicate key|violates|constraint|auth\./i)).toHaveCount(0);
  });
  test("Defect 5: inactive own row + another user's ACTIVE row -> explicit accept is a safe conflict (no two active)", async ({
    page,
  }) => {
    const invitedEmail = email("recon7");
    const target = await insertBareStudio("recon7-target");
    const callerId = await createLocalAuthUser(invitedEmail);
    await insertMembershipInStudio(target.studioId, callerId, invitedEmail, false);
    const otherId = await createLocalAuthUser(email("recon7-other"));
    await insertMembershipInStudio(target.studioId, otherId, invitedEmail, true);
    await insertPendingInvite(target.studioId, invitedEmail);
    await signIn(page, invitedEmail);
    await page.waitForURL(/\/accept-invitation/, { timeout: 30_000 });
    await page.getByLabel(/I agree to the current/).check();
    await page.getByRole("button", { name: /Join .* as/ }).click();
    await page.waitForURL(/\/no-access\?reason=invite-conflict/, {
      timeout: 30_000,
    });
    await expect(
      page.getByText(/contact the studio or Hone support/i),
    ).toBeVisible();
  });
  test("HON-212: invited by two studios, the person chooses one; the other stays pending", async ({
    page,
  }) => {
    const invitedEmail = email("recon8");
    const userId = await createLocalAuthUser(invitedEmail);
    const first = await insertBareStudio("recon8-a");
    const second = await insertBareStudio("recon8-b");
    await insertPendingInvite(first.studioId, invitedEmail);
    await insertPendingInvite(second.studioId, invitedEmail);
    await signIn(page, invitedEmail);
    await page.waitForURL(/\/accept-invitation/, { timeout: 30_000 });
    await expect(page.getByText(first.name)).toBeVisible();
    await expect(page.getByText(second.name)).toBeVisible();
    await expect(page.getByText(/contact the studio/i)).toHaveCount(0);
    await page.getByRole("radio", { name: new RegExp(second.name) }).check();
    await page.getByLabel(/I agree to the current/).check();
    await page.getByRole("button", { name: `Join ${second.name} as practitioner` }).click();
    await page.waitForURL(/\/dashboard/, { timeout: 30_000 });
    const rows = await sql<{ studio_id: string; status: string }>(
      `select studio_id, status from public.pending_invitations where lower(email) = lower($1)`,
      [invitedEmail],
    );
    expect(Object.fromEntries(rows.map((r) => [r.studio_id, r.status]))).toEqual({
      [first.studioId]: "pending",
      [second.studioId]: "accepted",
    });
    await page.context().clearCookies();
    await signIn(page, invitedEmail);
    await page.waitForURL(/\/accept-invitation/, { timeout: 30_000 });
    await expect(page.getByRole("button", { name: `Join ${first.name} as practitioner` })).toBeVisible();
    expect(await invitationAndMembership(first.studioId, invitedEmail, userId)).toEqual({ invite: "pending", members: 0 });
  });
});
