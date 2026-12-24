import { test, expect } from "@playwright/test";
import { loginAsOwner } from "../e2e/helpers/flows";
import { openCheckout } from "./helpers/checkout-flow";
import { cleanupFakeStripeLedger, clearFakeStripeOutcome, resetFakeStripeLedger } from "./helpers/fake-stripe-ledger-e2e";
import { adminQuery, cleanupPaymentScenario, closePool, seedClassicPaymentWithLogin, type PaymentSeed } from "./helpers/payment-fixture";

// A card payment that carries Hone's 0.5% fee is refunded in two parts. Fake Stripe only. It needs the server switch, which is off by default.
const WORDING = "e2e-v1";
const money = (cents: number) => `$${(cents / 100).toFixed(2)} CAD`;
let seed: PaymentSeed;
const setFee = async (on: boolean) => (await adminQuery("select public.set_studio_platform_fee($1,$2,50,'operator:e2e','e2e','e2e',$3) r", [seed.studioId, on, WORDING])).rows[0].r;
const fee = async () => (await adminQuery("select status, amount_cents, platform_fee_cents, platform_fee_refunded_cents, platform_fee_checked_at is not null as checked from public.payment_charge_attempts where appointment_id=$1", [seed.appointmentId])).rows;

test.beforeEach(async () => {
  test.skip(process.env.HONE_PLATFORM_FEE !== "on", "Needs the server switch for Hone's fee.");
  resetFakeStripeLedger();
  clearFakeStripeOutcome();
  seed = await seedClassicPaymentWithLogin({ label: "feerefund", bookedService: { name: "Fee Refund Service", priceCents: 10000 } });
  await adminQuery("update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'");
  await adminQuery("insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing", [seed.studioId]);
  await setFee(false);
  expect((await adminQuery("select public.accept_studio_platform_fee($1,(select id from public.practitioners where studio_id=$1 and role='owner' limit 1),50,$2) r", [seed.studioId, WORDING])).rows[0].r).toBe("ok");
  expect(await setFee(true)).toBe("ok");
});
test.afterEach(async () => {
  if (!seed) return;
  await adminQuery("delete from public.platform_rollout_studios where rollout_key = 'split_payments' and studio_id = $1", [seed.studioId]).catch(() => undefined);
  await cleanupPaymentScenario(seed.studioId).catch(() => undefined);
  cleanupFakeStripeLedger();
});
test.afterAll(async () => { await closePool(); });

test("a refunded payment gives the studio the same share of Hone's fee back, and all of it once all is refunded", async ({ page }) => {
  await loginAsOwner(page, seed);
  await page.goto("/dashboard");
  const modal = await openCheckout(page);
  await modal.getByRole("button", { name: "Split this payment", exact: true }).click();
  const panel = modal.getByTestId("split-visit-payments");
  await panel.getByLabel(/^Amount \(CAD\)/).fill("100.00");
  await panel.getByRole("button", { name: `Charge card ${money(10000)}`, exact: true }).click();
  await expect.poll(fee, { timeout: 30_000 }).toEqual([{ status: "succeeded", amount_cents: 10000, platform_fee_cents: 50, platform_fee_refunded_cents: null, checked: false }]);

  const refund = async (cents: number) => {
    const form = panel.getByTestId("split-refund-form");
    if (!(await form.isVisible())) await panel.getByRole("button", { name: "Refund or reduce a payment" }).click();
    await form.getByRole("combobox").selectOption({ index: 0 });
    await form.getByLabel("Refund amount").fill((cents / 100).toFixed(2));
    await form.getByLabel("Reason").fill("Part of the visit was not done");
    await form.getByRole("button", { name: `Record ${money(cents)} refund`, exact: true }).click();
  };
  await refund(4000);
  await expect.poll(async () => (await fee())[0], { timeout: 30_000 }).toMatchObject({ platform_fee_refunded_cents: 20, checked: true });
  await refund(6000);
  await expect.poll(async () => (await fee())[0], { timeout: 30_000 }).toMatchObject({ platform_fee_cents: 50, platform_fee_refunded_cents: 50, checked: true });
  expect((await adminQuery("select count(*)::int n from public.payment_refunds where appointment_id=$1 and status='succeeded'", [seed.appointmentId])).rows[0].n).toBe(2);
  // A client never sees Hone's fee.
  await expect(page.getByText(/Hone transaction fee|0\.5%/)).toHaveCount(0);
});
