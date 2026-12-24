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
// so the controls it names must be there. The decline settles through the webhook: until then the panel says "Payment processing" and asks for a reload.
const T = 30_000;

test.afterAll(async () => {
  cleanupFakeStripeLedger();
  await closePool();
});

test("after a declined charge, the ways to pay the panel names render below it", async ({ page }) => {
  resetFakeStripeLedger();
  clearFakeStripeOutcome();
  const seed = await seedEligiblePaymentWithLogin({ label: "decline-next", bookedService: { name: "Decline Next Step", priceCents: 22500 } });
  try {
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${seed.clientId}/sessions/${seed.sessionId}`);
    const region = sessionPaymentRegion(page);
    const showPayment = async () => {
      const details = page.locator("#session-payment details > summary").first();
      await expect(region.or(details).first()).toBeVisible({ timeout: T });
      if (!(await region.isVisible())) await details.click();
    };
    await showPayment();
    await page.getByRole("button", { name: /review card charge/i }).click({ timeout: T });
    await expectPreparedDurable(region);
    const [prepared] = await getSessionPaymentAttemptRows(seed.sessionId);
    configureFakeStripeOutcome(idempotencySelectorForAttempt(prepared.id), "decline");

    await region.getByRole("button", { name: /^run charge$/i }).click();
    await region.getByRole("button", { name: /^Confirm card charge · / }).click();

    await expect
      .poll(async () => (await adminQuery(`select status from public.payment_charge_attempts where session_id = $1`, [seed.sessionId])).rows.map((r) => r.status), { timeout: T, intervals: [250] })
      .toEqual(["failed"]);

    await page.reload();
    await showPayment();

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
      await expect(region.getByRole("button", { name: /review card charge/i })).toBeVisible({ timeout: T });
    }
  } finally {
    await cleanupPaymentScenario(seed.studioId);
  }
});
