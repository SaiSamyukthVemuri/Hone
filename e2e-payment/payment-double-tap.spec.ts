import { expect, test, type Locator, type Page } from "@playwright/test";
import { loginAsOwner } from "../e2e/helpers/flows";
import { seedEligiblePaymentWithLogin, cleanupPaymentScenario, adminQuery, closePool, type PaymentSeed } from "./helpers/payment-fixture";
import { resetFakeStripeLedger, clearFakeStripeOutcome, callsForAccount, cleanupFakeStripeLedger } from "./helpers/fake-stripe-ledger-e2e";
import { modalOf, openCheckout } from "./helpers/checkout-flow";

// A finger that keeps tapping the same button must not run what the button turned into. Real touches, the real page and the fake Stripe.
test.use({ hasTouch: true, viewport: { width: 1080, height: 810 } });

let seed: PaymentSeed;
const PRICE = 9000;
const charges = () => callsForAccount(seed.connectedAccountId).filter((c) => c.method === "pi_create").length;
const count = async (table: "appointment_settlements" | "visit_external_payments" | "payment_charge_attempts") =>
  Number((await adminQuery(`select count(*) as n from public.${table} where appointment_id = $1`, [seed.appointmentId])).rows[0].n);

async function start(opts: Parameters<typeof seedEligiblePaymentWithLogin>[0]) {
  resetFakeStripeLedger();
  clearFakeStripeOutcome();
  seed = await seedEligiblePaymentWithLogin({ ...opts, bookedService: { name: "Double Tap Service", priceCents: PRICE } });
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'`);
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing`, [seed.studioId]);
}
test.afterEach(async () => {
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'split_payments' and studio_id = $1`, [seed.studioId]).catch(() => undefined);
  await cleanupPaymentScenario(seed.studioId).catch(() => undefined);
  cleanupFakeStripeLedger();
});
test.afterAll(async () => { await closePool(); });

/** Two quick taps in the middle of the button, wherever it is now, as fast fingers do. */
async function doubleTap(page: Page, button: Locator): Promise<boolean> {
  const box = await button.boundingBox({ timeout: 200 }).catch(() => null);
  if (!box) return false;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.touchscreen.tap(x, y);
  await page.touchscreen.tap(x, y);
  return true;
}
async function keepTapping(page: Page, button: Locator, ms: number): Promise<number> {
  let landed = 0;
  for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(150)) if (await doubleTap(page, button)) landed += 1;
  return landed;
}

test("after a part is charged to the card, more taps do not charge the rest", async ({ page }) => {
  await start({ label: "tap-rest" });
  await loginAsOwner(page, seed);
  await page.goto("/dashboard");
  const modal = await openCheckout(page);
  await modal.getByRole("button", { name: "Split this payment", exact: true }).click();
  const panel = modal.getByTestId("split-visit-payments");
  const amount = panel.getByLabel(/^Amount \(CAD\)/);
  const charge = panel.getByRole("button", { name: /^Charge card/ });
  await amount.fill("50.00");
  await expect(charge).toHaveText("Charge card $50.00 CAD");
  await expect(charge).toBeEnabled();
  await charge.scrollIntoViewIfNeeded();
  await doubleTap(page, charge);
  await expect(panel.getByText("Card payment received.")).toBeVisible({ timeout: 30_000 });
  await expect(amount).not.toHaveValue("");
  expect(await keepTapping(page, charge, 3000), "the taps reached the button").toBeGreaterThan(3);
  expect(charges()).toBe(1);
  expect(await count("payment_charge_attempts")).toBe(1);

  // At rest the button works again, for exactly the words on it.
  await expect(charge).toBeEnabled();
  await charge.tap();
  await expect.poll(charges, { timeout: 30_000 }).toBe(2);
});

test("without a card, taps that go on after Complete appointment record no payment", async ({ page }) => {
  await start({ label: "tap-complete", appointmentStatus: "confirmed", withCard: false });
  await loginAsOwner(page, seed);
  await page.goto("/dashboard");
  await page.locator(`#appointment-${seed.appointmentId}`).getByRole("button", { name: "Checkout", exact: true }).click();
  const complete = page.getByTestId("confirm-dialog-confirm");
  await expect(complete).toHaveText("Complete appointment");
  await expect(complete).toBeEnabled();
  await doubleTap(page, complete);
  const record = modalOf(page).locator('[data-testid^="settlement-confirm-"]');
  await expect(record).toBeVisible({ timeout: 30_000 });
  await record.scrollIntoViewIfNeeded();
  expect(await keepTapping(page, record, 3000), "the taps reached the button").toBeGreaterThan(3);
  await expect(modalOf(page).getByText("Choose a payment method first.")).toBeVisible();
  await expect(modalOf(page).getByTestId("settlement-open-paid_e_transfer")).toHaveAttribute("aria-pressed", "false");
  expect(await count("appointment_settlements")).toBe(0);
  expect(await count("visit_external_payments")).toBe(0);
  expect((await adminQuery(`select status from public.appointments where id = $1`, [seed.appointmentId])).rows).toEqual([{ status: "completed" }]);

  // The person's own choice is recorded once, also with a double tap.
  await modalOf(page).getByTestId("settlement-open-paid_cash").tap();
  const cash = modalOf(page).getByTestId("settlement-confirm-paid_cash");
  await expect(cash).toBeEnabled();
  await cash.scrollIntoViewIfNeeded();
  await doubleTap(page, cash);
  await expect.poll(() => count("appointment_settlements"), { timeout: 30_000 }).toBe(1);
  expect((await adminQuery(`select method, amount_cents from public.appointment_settlements where appointment_id = $1`, [seed.appointmentId])).rows).toEqual([{ method: "paid_cash", amount_cents: PRICE }]);
});
