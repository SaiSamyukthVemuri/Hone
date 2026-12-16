import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { loginAsOwner } from "../e2e/helpers/flows";
import { seedEligiblePaymentWithLogin } from "./helpers/payment-fixture";
import {
  getE2eServiceId,
  seedE2eActiveCardOnFile,
  seedE2eCardOnFileCapability,
  seedE2eDashboardClient,
  seedE2eStudio,
  seedE2eTodayAppointment,
  sql,
} from "../e2e/helpers/seed";

// HON-11. The Dashboard row is a snapshot from page load. A visit charted AFTER the page loaded, or a card added after it,
// used to leave Stripe greyed out ("A treatment chart is needed for card checkout.") with e-transfer preselected, even
// though the visit was now eligible. Opening the dialog re-reads both facts. The chart requirement and its copy stay for a
// visit the owner cannot chart (another practitioner's, or unassigned). The owner's own uncharted visit is charged before
// charting (see charge-before-chart.spec.ts). Nothing here confirms a payment; the run stops at the review.
// Fake Stripe lane only (e2e-payment): nothing can charge a card or send a message.

const NEEDS_CHART = "A treatment chart is needed for card checkout.";
const NO_CARD = "This client has no saved card.";

async function seedVisit(opts: { card: boolean }) {
  const studio = await seedE2eStudio();
  await seedE2eCardOnFileCapability(studio);
  const { clientId } = await seedE2eDashboardClient(studio, { label: "Fresh state client" });
  const serviceId = await getE2eServiceId(studio.studioId);
  await sql("update public.services set price_cents = 12000 where id = $1 and studio_id = $2", [serviceId, studio.studioId]);
  await sql(
    `insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference)
     values ($1, 'CA', 'cad', 'operator', 'synthetic fresh state checkout')`,
    [studio.studioId],
  );
  if (opts.card) await seedE2eActiveCardOnFile(studio, clientId);
  const { appointmentId } = await seedE2eTodayAppointment(studio, {
    clientId, startsMinutesFromNow: -45, endsMinutesFromNow: -15, withService: true,
  });
  return { studio, clientId, appointmentId };
}

// The practitioner charts the visit from another device: a started session linked to this appointment.
async function chartElsewhere(studioId: string, clientId: string, appointmentId: string) {
  const practitionerId = (await sql<{ id: string }>("select id from public.practitioners where studio_id = $1 and role = 'owner' limit 1", [studioId]))[0].id;
  const sessionId = randomUUID();
  await sql(
    `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, appointment_id, started_at)
     values ($1,$2,$3,$4,'electrolysis',$5, now() - interval '40 minutes')`,
    [sessionId, studioId, clientId, practitionerId, appointmentId],
  );
  await sql(
    `insert into public.session_blocks (id, studio_id, session_id, sort_order, primary_area, mode, energy_level, minutes_performed, machine_frequency)
     values ($1,$2,$3,1,'Chin','thermo',5,10,'13.56 MHz')`,
    [randomUUID(), studioId, sessionId],
  );
}

const stripe = (page: Page) => page.locator('[data-testid="settlement-open-stripe"]');
const openCheckout = (page: Page, appointmentId: string) =>
  page.locator(`#appointment-${appointmentId}`).getByRole("button", { name: "Checkout", exact: true }).click();
// Opening the dialog sends two server actions (eligibility and the fee quote). A live-case test must let both settle, so the
// "chart linked while open" step cannot land before the open-time read and be mistaken for a re-read.
async function openCheckoutSettled(page: Page, appointmentId: string) {
  let done = 0;
  const bothSettled = new Promise<void>(resolve => {
    page.on("response", r => {
      if (r.request().method() === "POST" && r.request().headers()["next-action"] && ++done === 2) resolve();
    });
  });
  await openCheckout(page, appointmentId);
  await bothSettled;
}
const attempts = (studioId: string) => sql("select id from public.payment_charge_attempts where studio_id = $1", [studioId]);

test.describe("the dashboard checkout dialog re-reads eligibility when it opens", () => {
  test("a visit charted after the page loaded enables and preselects Stripe on reopening; the uncharted one stays disabled", async ({ page }) => {
    // The proven eligible payment account (connected account, active card, signed authorization), with the visit started but NOT charted.
    const studio = await seedEligiblePaymentWithLogin({ appointmentStatus: "confirmed", bookedService: { name: "Fresh state service", priceCents: 12000 } });
    const { appointmentId, sessionId } = studio;
    // The fixture's session is set aside (soft-deleted) so the visit starts uncharted; "charting elsewhere" restores it.
    await sql("update public.sessions set deleted_at = now() where id = $1", [sessionId]);
    // Unassigned: checkout cannot open this visit's chart, so the chart requirement holds until it is charted.
    await sql("update public.appointments set practitioner_id = null where id = $1", [appointmentId]);
    await loginAsOwner(page, studio);
    await page.goto("/dashboard");
    await expect(page.locator(`#appointment-${appointmentId}`)).toBeVisible();

    // Still uncharted: the chart requirement and its exact copy hold, and e-transfer is the default.
    await openCheckout(page, appointmentId);
    await expect(stripe(page)).toBeDisabled();
    await expect(stripe(page)).toHaveAttribute("title", NEEDS_CHART);
    await expect(page.getByRole("alertdialog")).toContainText(NEEDS_CHART);
    await expect(page.locator('[data-testid="settlement-open-paid_e_transfer"]')).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel", exact: true }).click();

    // Charted from another device; THIS page is not reloaded.
    await sql("update public.sessions set deleted_at = null where id = $1", [sessionId]);

    await openCheckout(page, appointmentId);
    await expect(stripe(page)).toBeEnabled();
    await expect(stripe(page)).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("alertdialog")).not.toContainText(NEEDS_CHART);
    await page.getByRole("alertdialog").getByRole("button", { name: /^Finish visit and review card charge · \$\d+\.\d{2} [A-Z]{3}$/ }).click();

    // The payment review keeps Stripe enabled and preselected. We stop here: no charge is confirmed.
    const modal = page.getByRole("dialog");
    await expect(modal).toBeVisible();
    await expect(modal.locator('[data-testid="settlement-open-stripe"]')).toBeEnabled();
    await expect(modal.locator('[data-testid="settlement-open-stripe"]')).toHaveAttribute("aria-pressed", "true");
    await expect(modal).not.toContainText("Card payment is unavailable for this visit.");
    expect(await attempts(studio.studioId)).toEqual([]);
  });

  test("a card added after the page loaded enables Stripe on a charted visit", async ({ page }) => {
    const { studio, clientId, appointmentId } = await seedVisit({ card: false });
    await chartElsewhere(studio.studioId, clientId, appointmentId);
    await loginAsOwner(page, studio);
    await page.goto("/dashboard");
    await openCheckout(page, appointmentId);
    await expect(stripe(page)).toBeDisabled();
    await expect(page.getByRole("alertdialog")).toContainText("This client has no saved card.");
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel", exact: true }).click();

    await seedE2eActiveCardOnFile(studio, clientId);

    await openCheckout(page, appointmentId);
    await expect(stripe(page)).toBeEnabled();
    await expect(stripe(page)).toHaveAttribute("aria-pressed", "true");
    expect(await attempts(studio.studioId)).toEqual([]);
  });

  // HON-11 V5, the live case. The dialog is already open and uncharted; the practitioner charts the visit from another context
  // (the way it happens on the iPad). This page is neither reloaded nor is the dialog reopened.
  test("a chart linked while the dialog stays open enables Stripe, and the payment review defaults to Stripe", async ({ page }) => {
    const studio = await seedEligiblePaymentWithLogin({ appointmentStatus: "confirmed", bookedService: { name: "Fresh state service", priceCents: 12000 } });
    const { appointmentId, sessionId } = studio;
    // The card was saved before #1821: its binding carries no recorded platform.
    const platforms = await sql<{ stripe_platform: string | null }>("select stripe_platform from public.studio_payment_settings where studio_id = $1 and stripe_account_id is not null", [studio.studioId]);
    expect(platforms.length).toBeGreaterThan(0);
    for (const row of platforms) expect(row.stripe_platform).toBeNull();
    await sql("update public.sessions set deleted_at = now() where id = $1", [sessionId]);
    // Unassigned: checkout cannot open this visit's chart, so the chart requirement holds until it is charted.
    await sql("update public.appointments set practitioner_id = null where id = $1", [appointmentId]);
    await loginAsOwner(page, studio);
    await page.goto("/dashboard");
    await expect(page.locator(`#appointment-${appointmentId}`)).toBeVisible();

    await openCheckoutSettled(page, appointmentId);
    await expect(stripe(page)).toBeDisabled();
    await expect(stripe(page)).toHaveAttribute("title", NEEDS_CHART);
    await expect(page.locator('[data-testid="settlement-open-paid_e_transfer"]')).toHaveAttribute("aria-pressed", "true");

    // Charted elsewhere. The dialog stays open: no reload, no reopen, no click.
    await sql("update public.sessions set deleted_at = null where id = $1", [sessionId]);

    await expect(stripe(page)).toBeEnabled({ timeout: 15_000 });
    await expect(stripe(page)).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("alertdialog")).not.toContainText(NEEDS_CHART);
    await page.getByRole("alertdialog").getByRole("button", { name: /^Finish visit and review card charge · \$\d+\.\d{2} [A-Z]{3}$/ }).click();

    const modal = page.getByRole("dialog");
    await expect(modal).toBeVisible();
    await expect(modal.locator('[data-testid="settlement-open-stripe"]')).toBeEnabled();
    await expect(modal.locator('[data-testid="settlement-open-stripe"]')).toHaveAttribute("aria-pressed", "true");
    await expect(modal).not.toContainText("Card payment is unavailable for this visit.");
    expect(await attempts(studio.studioId)).toEqual([]);
  });

  test("HON-11: the owner's own uncharted visit with a saved card offers Stripe, preselected, and the review offers the card charge", async ({ page }) => {
    const studio = await seedEligiblePaymentWithLogin({ appointmentStatus: "confirmed", bookedService: { name: "Fresh state service", priceCents: 12000 } });
    const { appointmentId, sessionId } = studio;
    await sql("update public.sessions set deleted_at = now() where id = $1", [sessionId]);
    await loginAsOwner(page, studio);
    await page.goto("/dashboard");
    await expect(page.locator(`#appointment-${appointmentId}`)).toBeVisible();

    await openCheckout(page, appointmentId);
    await expect(stripe(page)).toBeEnabled();
    await expect(stripe(page)).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("alertdialog")).not.toContainText("treatment chart");
    await page.getByRole("alertdialog").getByRole("button", { name: /^Finish visit and review card charge · \$\d+\.\d{2} [A-Z]{3}$/ }).click();

    const modal = page.getByRole("dialog");
    await expect(modal).toBeVisible();
    await expect(modal.getByRole("button", { name: /review card charge/i })).toBeVisible({ timeout: 30_000 });
    await expect(modal).not.toContainText("Card payment is unavailable for this visit.");
    expect(await attempts(studio.studioId)).toEqual([]);
  });

  // HON-11, the card case. The dialog is already open and the client has no saved card; the client saves one from their
  // portal while the practitioner waits. This page is neither reloaded nor is the dialog reopened.
  test("a card saved while the dialog stays open enables and preselects Stripe", async ({ page }) => {
    const { studio, clientId, appointmentId } = await seedVisit({ card: false });
    await chartElsewhere(studio.studioId, clientId, appointmentId);
    await loginAsOwner(page, studio);
    await page.goto("/dashboard");
    await expect(page.locator(`#appointment-${appointmentId}`)).toBeVisible();

    await openCheckoutSettled(page, appointmentId);
    await expect(stripe(page)).toBeDisabled();
    await expect(stripe(page)).toHaveAttribute("title", NO_CARD);
    await expect(page.locator('[data-testid="settlement-open-paid_e_transfer"]')).toHaveAttribute("aria-pressed", "true");

    await seedE2eActiveCardOnFile(studio, clientId);

    await expect(stripe(page)).toBeEnabled({ timeout: 15_000 });
    await expect(stripe(page)).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("alertdialog")).not.toContainText(NO_CARD);
    expect(await attempts(studio.studioId)).toEqual([]);
  });
});
