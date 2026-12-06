import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { sql } from "./helpers/seed";

type AlertRow = { status: string; attempt_count: number; provider_message_id: string | null; last_error_code: string | null };

test.describe("the public /demo form", () => {
  test("a visitor submits and sees the confirmation; one lead and one alert row are saved; nothing is accepted by a provider when no recipient is configured", async ({ page }) => {
    const email = `success+visitor-${randomUUID().slice(0, 8)}@lead-forms-e2e.test`;
    await page.goto("/demo");
    await page.getByLabel("Your name").fill("Avery Visitor");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Studio or practice name").fill("Maple Clinic");
    await page.getByRole("button", { name: "Request my walkthrough" }).click();
    await expect(page.getByText(/a real person will email you/i)).toBeVisible({ timeout: 30_000 });

    const leads = await sql<{ id: string }>("select id from public.demo_requests where email = $1", [email]);
    expect(leads).toHaveLength(1);
    const alerts = await sql<AlertRow>(
      "select status, attempt_count, provider_message_id, last_error_code from public.platform_lead_alerts where demo_request_id = $1",
      [leads[0].id],
    );
    expect(alerts).toHaveLength(1);

    if (!process.env.LEAD_ALERT_RECIPIENTS) {
      await page.waitForTimeout(3_000);
      const after = await sql<AlertRow>("select status, attempt_count, provider_message_id, last_error_code from public.platform_lead_alerts where demo_request_id = $1", [leads[0].id]);
      expect(after[0].status).not.toBe("accepted");
      expect(after[0].provider_message_id).toBeNull();
    }
  });

  test("the form says nothing about the operator alert to the visitor", async ({ page }) => {
    const email = `success+visitor-${randomUUID().slice(0, 8)}@lead-forms-e2e.test`;
    await page.goto("/demo");
    await page.getByLabel("Your name").fill("Avery Visitor");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Studio or practice name").fill("Maple Clinic");
    await page.getByRole("button", { name: "Request my walkthrough" }).click();
    await expect(page.getByText(/a real person will email you/i)).toBeVisible({ timeout: 30_000 });
    const body = (await page.locator("body").innerText()).toLowerCase();
    expect(body).not.toContain("alert");
    expect(body).not.toContain("operator");
  });
});
