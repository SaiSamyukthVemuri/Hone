import { test, expect, type Page } from "@playwright/test";
import { seedE2eStudio, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
const T = 60_000;
async function openTeam(page: Page) {
  await page.goto("/settings/team");
  await expect(page.getByRole("heading", { name: /^Practitioners$/ })).toBeVisible({ timeout: T });
}
test.describe("Team settings: receptionist invitations", () => {
  test.setTimeout(T * 3);
  test("the owner invites a receptionist, sees it pending as a receptionist, and cancels it", async ({ page }) => {
    const seed = await seedE2eStudio();
    await switchOnFrontDesk(seed.studioId);
    await loginAsOwner(page, seed);
    await openTeam(page);
    const invitee = `front-desk-${seed.runId}@harness.local`;
    await page.getByLabel(/email/i).first().fill(invitee);
    await page.locator("select").filter({ has: page.locator('option[value="receptionist"]') }).selectOption("receptionist");
    await page.getByRole("button", { name: /send invite|invite/i }).first().click();
    await expect
      .poll(async () => (await sql<{ role: string }>(`select role from public.pending_invitations where studio_id = $1 and lower(email) = $2 and status = 'pending'`, [seed.studioId, invitee]))[0]?.role, {
        timeout: 30_000,
      })
      .toBe("receptionist");
    expect((await sql(`select 1 from public.studio_receptionists where studio_id = $1 and lower(email) = $2`, [seed.studioId, invitee])).length).toBe(0);
    await openTeam(page);
    const row = page.locator("li", { hasText: invitee });
    await expect(row).toBeVisible({ timeout: T });
    await expect(row.getByText(/receptionist/i).first()).toBeVisible();
    await row.getByRole("button", { name: /revoke/i }).click();
    await page.getByTestId("confirm-dialog-confirm").click();
    await expect(page.locator("li", { hasText: invitee })).toHaveCount(0, { timeout: 30_000 });
    expect((await sql<{ status: string }>(`select status from public.pending_invitations where studio_id = $1 and lower(email) = $2`, [seed.studioId, invitee]))[0]?.status).toBe(
      "revoked",
    );
  });
  test("the owner sees what each role can do before creating the invite", async ({ page }) => {
    const seed = await seedE2eStudio();
    await switchOnFrontDesk(seed.studioId);
    await loginAsOwner(page, seed);
    await openTeam(page);
    const preview = page.getByTestId("role-access-preview");
    const area = (id: string) => preview.locator(`[data-area="${id}"]`);
    const role = page.locator("select").filter({ has: page.locator('option[value="receptionist"]') });
    await expect(preview).toHaveAttribute("data-role", "practitioner", { timeout: T });
    await expect(area("payments")).toHaveAttribute("data-level", "no");
    await area("scheduling").locator("summary").click();
    await expect(area("scheduling").getByText("Only with themselves")).toBeVisible();
    await role.selectOption("receptionist");
    await expect(preview).toHaveAttribute("data-role", "receptionist");
    for (const id of ["clinical", "photos", "payments", "reports", "settings"]) await expect(area(id)).toHaveAttribute("data-level", "no");
    await role.selectOption("owner");
    await expect(preview.getByText("An owner cannot be removed on this page.")).toBeVisible();
    await expect(area("settings")).toHaveAttribute("data-level", "yes");
  });
  test("the front desk list shows an existing receptionist and Deactivate removes their access", async ({ page }) => {
    const seed = await seedE2eStudio();
    const ownerId = (await sql<{ id: string }>(`select id from public.practitioners where studio_id = $1 and role = 'owner'`, [seed.studioId]))[0]!.id;
    const email = `desk-${seed.runId}@harness.local`;
    const userId = (await sql<{ id: string }>(`insert into auth.users (id, email) values (gen_random_uuid(), $1) returning id`, [email]))[0]!.id;
    await sql(`select public.add_studio_receptionist($1, $2, $3, $4, $5)`, [seed.studioId, ownerId, userId, "Desk Person", email]);
    await loginAsOwner(page, seed);
    await openTeam(page);
    const row = page.locator("li", { hasText: "Desk Person" });
    await expect(row).toBeVisible({ timeout: T });
    await row.getByRole("button", { name: /deactivate/i }).click();
    await expect(page.getByRole("alertdialog", { name: /Deactivate Desk Person/ })).toBeVisible({ timeout: T });
    await page.getByTestId("confirm-dialog-confirm").click();
    await expect(row.getByText(/inactive/i)).toBeVisible({ timeout: 30_000 });
    expect((await sql<{ active: boolean }>(`select active from public.studio_receptionists where studio_id = $1 and user_id = $2`, [seed.studioId, userId]))[0]?.active).toBe(false);
  });
});
async function switchOnFrontDesk(studioId: string): Promise<void> {
  await sql(`insert into public.platform_rollouts as r (key, mode) values ('front_desk', 'pilot') on conflict (key) do update set mode = 'pilot', updated_at = now() where r.mode = 'off'`);
  await sql(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('front_desk', $1) on conflict do nothing`, [studioId]);
}
