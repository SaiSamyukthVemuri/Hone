import { expect, test, type Page } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import {
  getOwnerPractitionerId,
  seedConfirmedAppointment,
  seedE2eClientWithPreviousAreas,
  seedE2eIntake,
  seedE2eStudio,
  sql,
  type E2eSeed,
} from "./helpers/seed";

// HON-69 lane B: every action on the Sessions, Health & Forms, Messages and Billing tabs.
// Synthetic studio and client only.
const T = 20_000;
const DAY = 24 * 60 * 60 * 1000;

async function profile(seed: E2eSeed) {
  const { clientId } = await seedE2eClientWithPreviousAreas(seed);
  await sql(`update public.clients set allergies = $2 where id = $1`, [clientId, `Synthetic caution ${seed.runId}`]);
  const prac = await getOwnerPractitionerId(seed.studioId);
  const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
  await seedConfirmedAppointment(seed.studioId, prac, clientId, at(5), new Date(Date.now() + 5 * DAY + 3600_000).toISOString());
  const past = await seedConfirmedAppointment(seed.studioId, prac, clientId, at(-4), new Date(Date.now() - 4 * DAY + 3600_000).toISOString());
  await seedE2eIntake(seed.studioId, clientId, "in_progress");
  return { clientId, pastAppointmentId: past };
}

async function openTab(page: Page, clientId: string, tab: string) {
  await page.goto(`/clients/${clientId}?tab=${tab}`);
}

test.describe("client profile tabs (lane B)", () => {
  test("Sessions: full width, last charted treatment, appointment groups and walk-ins all act", async ({ page }) => {
    const seed = await seedE2eStudio();
    const { clientId, pastAppointmentId } = await profile(seed);
    await loginAsOwner(page, seed);
    await openTab(page, clientId, "sessions");

    const tab = page.getByTestId("profile-sessions-tab");
    await expect(tab).toBeVisible({ timeout: T });
    await expect(tab.getByRole("complementary")).toHaveCount(0);
    await expect(page.getByTestId("treatment-time-card")).toContainText("Total electrolysis treatment time");

    const last = page.getByTestId("sessions-last-treatment");
    await expect(last).toContainText("Last charted treatment");
    await expect(last).toContainText("A newer session has no");

    const needs = page.getByTestId("appointment-group-needsCharting");
    await expect(needs).toHaveAttribute("open", "");
    await expect(needs.getByRole("link", { name: "Chart session" })).toHaveAttribute(
      "href",
      `/clients/${clientId}/sessions/new?appointment_id=${encodeURIComponent(pastAppointmentId)}`,
    );
    await expect(page.getByTestId("appointment-group-upcoming").getByRole("link", { name: "Open appointment" })).toBeVisible();

    const walkIns = page.getByTestId("sessions-without-appointment");
    await expect(walkIns).toContainText("Sessions without an appointment (2)");
    await walkIns.locator(":scope > summary").click();
    await expect(walkIns).toHaveAttribute("open", "");

    await last.getByRole("link", { name: /Open session/ }).click();
    await expect(page).toHaveURL(new RegExp(`/clients/${clientId}/sessions/[0-9a-f-]+$`), { timeout: T });
  });

  test("Health & Forms: intake, resend, cautions, skin and consultation links act", async ({ page }) => {
    const seed = await seedE2eStudio();
    const { clientId } = await profile(seed);
    await loginAsOwner(page, seed);
    await openTab(page, clientId, "health");

    const intake = page.getByTestId("health-intake-panel");
    await expect(intake).toContainText("Intake in progress", { timeout: T });
    await expect(intake.getByRole("heading", { name: "Resend intake link" })).toBeVisible();
    await intake.getByRole("button", { name: "Copy link" }).click();
    await expect(intake.getByRole("button", { name: "Regenerate link" })).toBeVisible({ timeout: T });
    await expect(page.getByTestId("consent-forms-panel")).toBeVisible();
    await expect(page.getByTestId("health-clinical-cautions")).toContainText(`Synthetic caution ${seed.runId}`);

    await page.getByTestId("health-skin-hair").getByRole("link", { name: "Edit analysis" }).click();
    await expect(page).toHaveURL(new RegExp(`/clients/${clientId}\\?tab=notes`), { timeout: T });

    await openTab(page, clientId, "health");
    await page.getByTestId("health-clinical-cautions").getByRole("link", { name: "Edit" }).click();
    await expect(page).toHaveURL(new RegExp(`/clients/${clientId}/edit$`), { timeout: T });

    await openTab(page, clientId, "health");
    await page.getByTestId("profile-tab-top").getByRole("link", { name: "View intake" }).click();
    await expect(page).toHaveURL(new RegExp(`/clients/${clientId}/intake`), { timeout: T });
  });

  test("Messages: compose, send, copy the portal address, and the contact and intake links act", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const seed = await seedE2eStudio();
    const { clientId } = await profile(seed);
    await loginAsOwner(page, seed);
    await openTab(page, clientId, "messages");

    const card = page.getByTestId("portal-messages-card");
    await expect(card).toContainText("No messages yet", { timeout: T });
    await card.getByRole("button", { name: "+ New message" }).click();
    await card.getByRole("textbox").first().fill(`Synthetic subject ${seed.runId}`);
    await card.getByRole("textbox").nth(1).fill("Synthetic message body.");
    await card.getByRole("button", { name: "Send secure portal message" }).click();
    await expect(card).toContainText(`Synthetic subject ${seed.runId}`, { timeout: T });

    const access = page.getByTestId("portal-access-card");
    await access.getByRole("button", { name: "Copy login URL" }).click();
    await expect(access).toContainText(/Portal address copied|Copy this manually/);

    await page.getByTestId("messages-intake-communication").getByRole("link", { name: "Intake options" }).click();
    await expect(page).toHaveURL(new RegExp(`/clients/${clientId}\\?tab=health`), { timeout: T });

    await openTab(page, clientId, "messages");
    await page.getByTestId("messages-contact-details").getByRole("link", { name: "Edit contact" }).click();
    await expect(page).toHaveURL(new RegExp(`/clients/${clientId}/edit$`), { timeout: T });
  });

  test("Billing (owner): metrics, statement link, pricing add and delete act", async ({ page }) => {
    const seed = await seedE2eStudio();
    const [j] = await sql<{ out_result: string }>(
      `select * from public.set_studio_payment_jurisdiction($1,'CA','cad',$2,$3,false,$4)`,
      [seed.studioId, "fixture:profile-tabs-b", "Synthetic verified payment currency", `fixture:${seed.runId}`],
    );
    expect(j?.out_result).toBe("initialized");
    const { clientId } = await profile(seed);
    await loginAsOwner(page, seed);
    await openTab(page, clientId, "billing");

    await expect(page.getByTestId("billing-metrics")).toContainText("Total paid", { timeout: T });
    await expect(page.getByTestId("payment-method-card")).toBeVisible();

    const pricing = page.getByTestId("billing-pricing");
    await pricing.getByText("Add pricing").click();
    await pricing.getByLabel("Service").fill(`Synthetic service ${seed.runId}`);
    await pricing.getByLabel("Price in dollars").fill("85");
    await pricing.getByRole("button", { name: "+ Add" }).click();
    await expect(pricing).toContainText(`Synthetic service ${seed.runId}`, { timeout: T });
    await pricing.getByRole("button", { name: `Delete Synthetic service ${seed.runId} pricing` }).click();
    await expect(pricing).not.toContainText(`Synthetic service ${seed.runId}`, { timeout: T });

    await page.getByTestId("profile-tab-top").getByRole("link", { name: "View statement" }).click();
    await expect(page).toHaveURL(new RegExp(`/financials/statements/${clientId}\\?view=history`), { timeout: T });
  });
});
