import { test, expect, type Page } from "@playwright/test";
import { seedE2eStudio, seedOperatorAuthUser, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { listMessageIds, waitForMagicLink } from "./helpers/mail";
import { E2E_APP_ORIGIN } from "./helpers/local-env";

// The operator enrols and un-enrols a studio in the split_payments pilot through the admin page; a studio owner cannot reach it.
// The pilot MODE is never changed here (the page has no mode control), so other specs see the mode they expect.

async function loginOperator(page: Page): Promise<void> {
  const { email } = await seedOperatorAuthUser();
  await page.goto("/login");
  await page.getByLabel("I am using my invited email address").check();
  await page.locator("#login-email").fill(email);
  const seen = await listMessageIds(email);
  await page.getByRole("button", { name: /send magic link/i }).click();
  const link = await waitForMagicLink(email, E2E_APP_ORIGIN, { excludeIds: seen });
  await page.goto(link);
}

async function enrolled(studioId: string): Promise<number> {
  const rows = await sql<{ n: string }>(
    "select count(*)::text as n from public.platform_rollout_studios where rollout_key = 'split_payments' and studio_id = $1",
    [studioId],
  );
  return Number(rows[0]?.n ?? "0");
}

async function audit(studioId: string): Promise<string[]> {
  const rows = await sql<{ action: string }>(
    "select action from public.admin_action_events where target_type = 'platform_rollout' and target_id = 'split_payments' and studio_id = $1 order by created_at",
    [studioId],
  );
  return rows.map((r) => r.action);
}

test.describe("split payments pilot: admin enrolment control", () => {
  test("an operator enrols then un-enrols a studio; each change is audited and the mode is untouched", async ({ page }) => {
    const seed = await seedE2eStudio();
    const modeBefore = await sql<{ mode: string }>("select mode from public.platform_rollouts where key = 'split_payments'");
    await loginOperator(page);
    await page.goto("/admin/rollouts/split-payments");
    await expect(page.getByRole("heading", { name: "Split payments pilot" })).toBeVisible();
    await expect(page.getByTestId("split-rollout-mode")).toHaveText(modeBefore[0]!.mode);

    await page.getByLabel("Enrol a studio").selectOption({ label: seed.studioName });
    await page.getByRole("button", { name: "Enrol", exact: true }).click();
    await expect(page.getByRole("status")).toHaveText("Added to the split payments pilot.");
    await expect(page.getByTestId("split-pilot-studios")).toContainText(seed.studioName);
    expect(await enrolled(seed.studioId)).toBe(1);

    await page.getByRole("button", { name: `Remove ${seed.studioName} from the split payments pilot` }).click();
    await expect(page.getByRole("status")).toHaveText("Removed from the split payments pilot.");
    expect(await enrolled(seed.studioId)).toBe(0);
    expect(await audit(seed.studioId)).toEqual(["platform_rollout_studio_added", "platform_rollout_studio_removed"]);

    const modeAfter = await sql<{ mode: string }>("select mode from public.platform_rollouts where key = 'split_payments'");
    expect(modeAfter[0]!.mode).toBe(modeBefore[0]!.mode);
  });

  test("DENIED: a studio owner cannot open the control, and nothing is enrolled", async ({ page }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);
    // The admin layout sends a signed-in non-admin to their dashboard before the page renders.
    await page.goto("/admin/rollouts/split-payments");
    await expect(page).toHaveURL(/\/dashboard(?:\?|$)/);
    await expect(page.getByRole("heading", { name: "Split payments pilot" })).toHaveCount(0);
    expect(await enrolled(seed.studioId)).toBe(0);
  });
});
