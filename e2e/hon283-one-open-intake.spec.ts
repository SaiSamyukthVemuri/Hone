import { test, expect, type Page } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";

const SHOTS = process.env.HONE_E2E_SHOT_DIR;

async function intakeRows(clientId: string) {
  return sql<{ id: string; status: string; deleted_at: string | null }>(
    `select id, status, deleted_at from public.client_intake_forms where client_id = $1 order by created_at`, [clientId]);
}

async function signIn(page: Page, seed: E2eSeed): Promise<string> {
  const clientId = randomUUID();
  await sql(`insert into public.clients (id, studio_id, name, email) values ($1,$2,'E2E One Intake',$3)`,
    [clientId, seed.studioId, `hon283-${clientId.slice(0, 8)}@harness.local`]);
  const raw = randomBytes(32).toString("base64url");
  await sql(`insert into public.client_portal_sessions (studio_id, client_id, session_token_hash, expires_at) values ($1,$2,$3, now() + interval '7 days')`,
    [seed.studioId, clientId, createHash("sha256").update(raw, "utf8").digest("hex")]);
  await page.context().addCookies([{ name: "hone_portal_session", value: raw, domain: "localhost", path: "/", httpOnly: true, secure: false, sameSite: "Lax" }]);
  return clientId;
}

test.describe("HON-283: one open intake per client", () => {
  test("simultaneous finish-page loads and a refresh leave exactly one intake", async ({ page }) => {
    test.setTimeout(120_000);
    const seed = await seedE2eStudio();
    await sql(`update public.studios set booking_steps_v6_enabled = true where id = $1`, [seed.studioId]);
    const clientId = await signIn(page, seed);
    await page.goto(`/book/${seed.slug}/visit`);
    const firstTime = page.locator("button[aria-pressed]").filter({ hasText: /\d:\d\d/ }).first();
    await expect(firstTime).toBeVisible({ timeout: 20_000 });
    await firstTime.click();
    await page.getByRole("button", { name: "Reserve this time" }).click();
    await expect(page).toHaveURL(/\/visit\/finish\?hold=/, { timeout: 20_000 });
    const finish = page.url();
    expect((await intakeRows(clientId)).filter((r) => !r.deleted_at)).toHaveLength(1);

    for (let round = 0; round < 5; round++) {
      await sql(`delete from public.client_intake_forms where client_id = $1`, [clientId]);
      const tabs = await Promise.all([1, 2].map(() => page.context().newPage()));
      const loads = Array.from({ length: 8 }, () => page.context().request.get(finish));
      await Promise.all([...loads, ...tabs.map((tab) => tab.goto(finish)), page.reload()]);
      await page.reload();
      const rows = await intakeRows(clientId);
      expect(rows, `round ${round}: eleven parallel loads and a refresh open one intake`).toHaveLength(1);
      expect(rows[0]!.status).toBe("in_progress");
      await Promise.all(tabs.map((tab) => tab.close()));
    }
    await expect(page.getByRole("heading", { level: 2 }).first()).toBeVisible();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/hon283-parallel-loads.png`, fullPage: true });
  });

  test("a double-submitted first-visit booking creates one client and one intake, and a refresh adds none", async ({ page }) => {
    test.setTimeout(120_000);
    const seed = await seedE2eStudio();
    await sql(`update public.studios set booking_steps_v6_enabled = true, send_confirmation_sms = false,
                 cancellation_policy_text = 'Synthetic cancellation policy.' where id = $1`, [seed.studioId]);
    const email = `hon283-first-${randomUUID().slice(0, 8)}@harness.local`;
    await page.goto(`/book/${seed.slug}`);
    await page.getByRole("button", { name: /new client/i }).click();
    const firstTime = page.getByRole("button", { name: /^\d{1,2}:\d{2}\s*[AP]M$/i }).first();
    await expect(firstTime).toBeVisible({ timeout: 20_000 });
    await firstTime.click();
    await page.locator("#first-visit-name").fill("Synthetic Double Submit");
    await page.locator("#first-visit-email").fill(email);
    await page.locator("#first-visit-phone").fill("4165550142");
    await page.locator("#first-visit-policy").check();
    await page.getByRole("button", { name: "Continue to intake" }).evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
    await expect(page).toHaveURL(/\/visit\/finish\?hold=/, { timeout: 20_000 });
    const finish = page.url();
    const tab = await page.context().newPage();
    await sql(`delete from public.client_intake_forms where client_id = (select id from public.clients where studio_id = $1 and normalized_email = $2)`, [seed.studioId, email]);
    await Promise.all([tab.goto(finish), page.reload(), ...Array.from({ length: 8 }, () => page.context().request.get(finish))]);
    await page.reload();
    const clients = await sql<{ id: string }>(`select id from public.clients where studio_id = $1 and normalized_email = $2`, [seed.studioId, email]);
    expect(clients, "one client for the address").toHaveLength(1);
    const rows = await intakeRows(clients[0]!.id);
    expect(rows, "one intake after a double submit, a parallel load and a refresh").toHaveLength(1);
    expect(rows[0]!.status).toBe("in_progress");
    await tab.close();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/hon283-double-submit.png`, fullPage: true });
  });
});
