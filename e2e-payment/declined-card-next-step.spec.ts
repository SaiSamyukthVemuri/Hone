import { test, expect } from "@playwright/test";
import { loginAsOwner } from "../e2e/helpers/flows";
import {
  seedEligiblePaymentWithLogin,
  getSessionPaymentAttemptRows,
  idempotencySelectorForAttempt,
  cleanupPaymentScenario,
  adminQuery,
  closePool,
} from "./helpers/payment-fixture";
import { expectPreparedDurable, sessionPaymentRegion } from "./helpers/checkout-flow";
import {
  resetFakeStripeLedger,
  clearFakeStripeOutcome,
  configureFakeStripeOutcome,
  cleanupFakeStripeLedger,
} from "./helpers/fake-stripe-ledger-e2e";

// UX-CHK-02 / WF-13 browser proof for the declined-card next step. The panel says "below" for the other ways to pay,
// so the controls it names must appear on the same page after the decline, with no reload or navigation.
const T = 30_000;

test.afterAll(async () => {
  cleanupFakeStripeLedger();
  await closePool();
});

test("after a declined charge, the ways to pay the panel names render below it without a reload", async ({ page }) => {
  resetFakeStripeLedger();
  clearFakeStripeOutcome();
  const seed = await seedEligiblePaymentWithLogin({ label: "decline-next", bookedService: { name: "Decline Next Step", priceCents: 22500 } });
  try {
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${seed.clientId}/sessions/${seed.sessionId}`);
    const region = sessionPaymentRegion(page);
    await page.getByRole("button", { name: /checkout with stripe/i }).click();
    await expectPreparedDurable(region);
    const [prepared] = await getSessionPaymentAttemptRows(seed.sessionId);
    configureFakeStripeOutcome(idempotencySelectorForAttempt(prepared.id), "decline");

    // A marker on window survives client-side updates and is lost on any reload or navigation.
    await page.evaluate(() => {
      (window as unknown as { __declineMarker?: string }).__declineMarker = "same-document";
    });

    await region.getByRole("button", { name: /^run charge$/i }).click();
    await region.getByRole("button", { name: /^Confirm Stripe charge · /, exact: false }).click();

    await expect
      .poll(async () => (await adminQuery(`select status from public.payment_charge_attempts where session_id = $1`, [seed.sessionId])).rows.map((r) => r.status), { timeout: T, intervals: [250] })
      .toEqual(["failed"]);

    const failed = region.getByTestId("session-payment-failed");
    await expect(failed).toBeVisible({ timeout: T });
    const next = failed.getByText(/below\.$/);
    await expect(next).toBeVisible({ timeout: T });
    const sentence = (await next.textContent())?.trim() ?? "";
    expect(sentence).toMatch(/^(Charge the card again or record cash or e-transfer below\.|Record cash or e-transfer below\.|Charge the card again below\.)$/);
    expect(sentence).not.toMatch(/attempt/i);

    if (/record cash or e-transfer/i.test(sentence)) {
      await expect(region.getByTestId("appointment-settlement-controls")).toBeVisible({ timeout: T });
    }
    if (/charge the card again/i.test(sentence)) {
      await expect(region.getByRole("button", { name: /checkout with stripe/i })).toBeVisible({ timeout: T });
    }

    expect(
      await page.evaluate(() => (window as unknown as { __declineMarker?: string }).__declineMarker),
      "no reload between the decline and the next step",
    ).toBe("same-document");
  } finally {
    await cleanupPaymentScenario(seed.studioId);
  }
});
