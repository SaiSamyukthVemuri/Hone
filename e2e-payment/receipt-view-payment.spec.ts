import { mkdirSync } from "node:fs";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { loginAsOwner, loginByMagicLink } from "../e2e/helpers/flows";
import { markResendLedger, readResendLedger, type ResendLedgerMark } from "../e2e/helpers/resend-ledger";
import { seedE2eMember } from "../e2e/helpers/seed";
import {
  seedEligiblePaymentWithLogin,
  getSessionPaymentAttemptRows,
  idempotencySelectorForAttempt,
  cleanupPaymentScenario,
  adminQuery,
  closePool,
  type PaymentSeed,
} from "./helpers/payment-fixture";
import {
  resetFakeStripeLedger,
  clearFakeStripeOutcome,
  configureFakeStripeOutcome,
  callsForAccount,
  effectsForAccount,
  cleanupFakeStripeLedger,
} from "./helpers/fake-stripe-ledger-e2e";
import { openCheckout, prepareInModal } from "./helpers/checkout-flow";

// ===========================================================================
// HON-140: view a card payment's receipt inside Hone, without emailing it.
// ===========================================================================
//
// A synthetic Canadian (CA/CAD) visit is charged ONCE through the real dashboard
// checkout on the guarded fake Stripe. The seeded client has NO email address,
// so no automatic receipt can go out. The owner then opens the receipt from the
// visit's payment card, at desktop and at iPad portrait, and the fake email
// transport's capture ledger (the lane's outbox) proves nothing was sent:
// the WHOLE ledger, not a filtered recipient, is unchanged across a sampled
// window. The receipt row's receipt_status is unchanged and the processor saw
// exactly one charge.
//
// Control: Send receipt, pressed afterwards, DOES append one ledger line. The
// outbox was live, and sending stays a separate, deliberate action.
//
// A practitioner who is not the owner is refused (HON-44, Sam decision 12).

const SHOTS = process.env.HONE_E2E_SCREENSHOT_DIR ?? path.join("test-results", "hon140-receipt-view");
const DESKTOP = { width: 1440, height: 900 };
const IPAD_PORTRAIT = { width: 810, height: 1080 };

let seed: PaymentSeed;

async function chargeOnce(page: Page, s: PaymentSeed): Promise<string> {
  await loginAsOwner(page, s);
  await page.goto("/dashboard");
  const modal = await openCheckout(page);
  await prepareInModal(modal);
  const prepared = await getSessionPaymentAttemptRows(s.sessionId);
  expect(prepared).toHaveLength(1);
  const attemptId = prepared[0].id;
  configureFakeStripeOutcome(idempotencySelectorForAttempt(attemptId), "success");
  await modal.getByRole("button", { name: /^run charge$/i }).click();
  await modal.getByRole("button", { name: "Confirm Stripe charge · $225.00 CAD", exact: true }).click();
  await expect(
    modal.getByTestId("payment-summary-paid").or(page.getByTestId("appointment-payment-paid")).first(),
  ).toBeVisible({ timeout: 30_000 });
  return attemptId;
}

async function receiptStatus(attemptId: string): Promise<string | null> {
  const r = await adminQuery(`select receipt_status from public.payment_charge_attempts where id = $1`, [attemptId]);
  return (r.rows[0] as { receipt_status: string | null }).receipt_status;
}

function expectExactlyOneCharge(s: PaymentSeed): void {
  expect(callsForAccount(s.connectedAccountId).map((c) => c.method)).toEqual(["pi_create"]);
  expect(effectsForAccount(s.connectedAccountId)).toHaveLength(1);
}

// The outbox stays EMPTY since `mark`, sampled across a window, so a late send
// triggered by the view would still be caught.
async function expectNoMailSince(page: Page, mark: ResendLedgerMark, runId: string): Promise<void> {
  const samples: number[] = [];
  const until = Date.now() + 3_000;
  do {
    samples.push(readResendLedger(mark, { runId }).length);
    await page.waitForTimeout(250);
  } while (Date.now() < until);
  expect(samples.length).toBeGreaterThan(5);
  expect(samples.every((n) => n === 0), `ledger counts ${samples.join(",")}`).toBe(true);
}

async function expectReceipt(page: Page, s: PaymentSeed): Promise<void> {
  const receipt = page.getByTestId("payment-receipt");
  await expect(receipt).toBeVisible();
  const studio = await adminQuery(`select name from public.studios where id = $1`, [s.studioId]);
  await expect(receipt).toContainText((studio.rows[0] as { name: string }).name);
  await expect(receipt).toContainText("Payment Receipt");
  const rows = page.getByTestId("payment-receipt-rows");
  await expect(rows).toContainText("Amount:");
  await expect(rows).toContainText("$225.00 CAD");
  await expect(rows).toContainText("Reason:");
  await expect(rows).toContainText("Session payment");
  await expect(rows).toContainText(/PaymentIntent:\s*pi_test_e2e_/);
  // Test mode says so, in the approved wording.
  await expect(receipt).toContainText("This is a Stripe test-mode receipt. No live card was charged.");
  // The page never scrolls sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
}

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  resetFakeStripeLedger();
  clearFakeStripeOutcome();
  seed = await seedEligiblePaymentWithLogin({ label: "receipt-view", bookedService: { name: "Receipt View", priceCents: 22500 } });
});

test.afterAll(async () => {
  try {
    if (seed) {
      await adminQuery(`delete from public.ops_alerts where studio_id = $1 or safe_details->>'studio_id' = $1::text`, [seed.studioId]);
      await cleanupPaymentScenario(seed.studioId);
    }
  } finally {
    cleanupFakeStripeLedger();
    await closePool();
  }
});

test("the owner views a Canadian card receipt from the visit on desktop and iPad portrait, and no email is sent", async ({ page }) => {
  const jurisdiction = await adminQuery(
    "select payment_country, payment_currency from public.studio_payment_jurisdictions where studio_id = $1",
    [seed.studioId],
  );
  expect(jurisdiction.rows).toEqual([{ payment_country: "CA", payment_currency: "cad" }]);
  const client = await adminQuery(`select email from public.clients where id = $1`, [seed.clientId]);
  expect((client.rows[0] as { email: string | null }).email ?? null).toBeNull();

  const attemptId = await chargeOnce(page, seed);
  expectExactlyOneCharge(seed);
  const statusBefore = await receiptStatus(attemptId);
  expect(statusBefore).not.toBe("sent");

  // Desktop: open the receipt from the visit's payment card.
  await page.setViewportSize(DESKTOP);
  const mark = markResendLedger();
  await page.goto(`/clients/${seed.clientId}/sessions/${seed.sessionId}`);
  await expect(page.getByTestId("payment-summary-paid")).toBeVisible();
  await page.getByTestId("view-receipt").scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS, "visit-view-receipt-desktop.png") });
  await page.getByTestId("view-receipt").click();
  await expect(page).toHaveURL(new RegExp(`/clients/${seed.clientId}/receipts/${attemptId}\\?session=${seed.sessionId}$`));
  await expectReceipt(page, seed);
  await page.screenshot({ path: path.join(SHOTS, "receipt-desktop.png"), fullPage: true });

  // iPad portrait: the same receipt.
  await page.setViewportSize(IPAD_PORTRAIT);
  await page.reload();
  await expectReceipt(page, seed);
  await page.screenshot({ path: path.join(SHOTS, "receipt-ipad-portrait.png"), fullPage: true });

  // Back returns to the visit.
  await page.getByRole("link", { name: "Back to visit" }).click();
  await expect(page).toHaveURL(new RegExp(`/clients/${seed.clientId}/sessions/${seed.sessionId}$`));
  await expect(page.getByTestId("view-receipt")).toBeVisible();
  await page.getByTestId("view-receipt").scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS, "visit-view-receipt-ipad-portrait.png") });

  // Nothing was sent, nothing moved.
  await expectNoMailSince(page, mark, seed.scenario.runId);
  expect(await receiptStatus(attemptId)).toBe(statusBefore);
  expectExactlyOneCharge(seed);
  expect(await getSessionPaymentAttemptRows(seed.sessionId)).toHaveLength(1);

  // Control: Send receipt is the separate action, and the outbox is live.
  const email = `success+receipt-view-${seed.scenario.runId}@harness.local`;
  await adminQuery(`update public.clients set email = $2 where id = $1`, [seed.clientId, email]);
  await page.reload();
  await page.getByRole("button", { name: /^send receipt$/i }).click();
  await expect(page.getByText(/^Receipt sent to /)).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => readResendLedger(mark, { runId: seed.scenario.runId }).map((m) => m.to)).toEqual([email]);

  // Viewing again after the send still sends nothing more.
  const afterSend = markResendLedger();
  await page.getByTestId("view-receipt").click();
  await expectReceipt(page, seed);
  await expectNoMailSince(page, afterSend, seed.scenario.runId);
  expectExactlyOneCharge(seed);
});

test("a practitioner who is not the owner is refused the receipt page", async ({ page }) => {
  const [attempt] = await getSessionPaymentAttemptRows(seed.sessionId);
  expect(attempt?.status).toBe("succeeded");
  const mark = markResendLedger();
  const member = await seedE2eMember(seed);
  await loginByMagicLink(page, member.email);
  await page.setViewportSize(IPAD_PORTRAIT);
  await page.goto(`/clients/${seed.clientId}/receipts/${attempt.id}`);
  await expect(page.getByText("Only studio owners can view payment receipts.")).toBeVisible();
  await expect(page.getByTestId("payment-receipt")).toHaveCount(0);
  const wire = await page.content();
  expect(wire).not.toContain("$225.00 CAD");
  expect(wire).not.toMatch(/pi_test_e2e_/);
  await page.screenshot({ path: path.join(SHOTS, "receipt-refused-practitioner.png"), fullPage: true });
  await expectNoMailSince(page, mark, seed.scenario.runId);
});
