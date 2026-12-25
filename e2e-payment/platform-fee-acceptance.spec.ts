import { test, expect } from "@playwright/test";
import { loginAsOwner } from "../e2e/helpers/flows";
import { E2E_APP_ORIGIN } from "../e2e/helpers/local-env";
import { PLATFORM_FEE_ACCEPT_LABEL, PLATFORM_FEE_STATEMENT, PLATFORM_FEE_WORDING_VERSION, platformFeeWordingRefused } from "../lib/billing/platform-fee-copy";
import { openCheckout } from "./helpers/checkout-flow";
import { cleanupFakeStripeLedger, clearFakeStripeOutcome, resetFakeStripeLedger } from "./helpers/fake-stripe-ledger-e2e";
import { adminQuery, cleanupPaymentScenario, closePool, seedClassicPaymentWithLogin, type PaymentSeed } from "./helpers/payment-fixture";

// The owner of a new studio reads the 0.5% fee, ticks the box and accepts; the next card payment carries it. Fake Stripe only.
let seed: PaymentSeed | null = null;
const rows = async (table: string, columns: string) => (await adminQuery(`select ${columns} from public.${table} where studio_id = $1`, [seed!.studioId])).rows;

test.beforeEach(() => {
  test.skip(process.env.HONE_PLATFORM_FEE !== "on", "Needs the server switch for Hone's fee.");
  test.skip(platformFeeWordingRefused(PLATFORM_FEE_WORDING_VERSION, E2E_APP_ORIGIN), "The words are a draft, so no build offers the box.");
  resetFakeStripeLedger();
  clearFakeStripeOutcome();
});
test.afterEach(async () => {
  if (!seed) return;
  await adminQuery("delete from public.platform_rollout_studios where rollout_key = 'split_payments' and studio_id = $1", [seed.studioId]).catch(() => undefined);
  await cleanupPaymentScenario(seed.studioId).catch(() => undefined);
  cleanupFakeStripeLedger();
  seed = null;
});
test.afterAll(async () => { await closePool(); });

test("a new studio accepts the fee with the box, and its next card payment carries it", async ({ page }) => {
  seed = await seedClassicPaymentWithLogin({ label: "feebox", bookedService: { name: "Fee Box Service", priceCents: 10000 } });
  await adminQuery("update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'");
  await adminQuery("insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing", [seed.studioId]);
  await loginAsOwner(page, seed);
  await page.goto("/settings/payments/setup");
  const box = page.getByRole("checkbox", { name: PLATFORM_FEE_STATEMENT });
  const accept = page.getByRole("button", { name: PLATFORM_FEE_ACCEPT_LABEL, exact: true });
  await expect(box).not.toBeChecked();
  await expect(page.getByText("The fee starts as soon as you accept.")).toBeVisible();

  await accept.click();
  await expect(box, "the page points at the box that is not ticked").toBeFocused();
  expect(await rows("studio_platform_fee_acceptances", "id")).toEqual([]);

  await box.check();
  await accept.dblclick();
  await expect(page.getByText(/^Accepted on /)).toBeVisible();
  await expect(box).toHaveCount(0);
  await page.reload();
  await expect(page.getByText(/^Accepted on /)).toBeVisible();
  await expect(page.getByText("The fee is not switched on for your studio yet.")).toHaveCount(0);
  const owner = (await adminQuery("select id from public.practitioners where studio_id = $1 and role = 'owner'", [seed.studioId])).rows[0].id;
  expect(await rows("studio_platform_fee_acceptances", "fee_bps, wording_version, accepted_by_practitioner_id, accepted_at is not null as dated")).toEqual([
    { fee_bps: 50, wording_version: PLATFORM_FEE_WORDING_VERSION, accepted_by_practitioner_id: owner, dated: true },
  ]);
  expect(await rows("studio_platform_fee_settings", "enabled, fee_bps")).toEqual([{ enabled: true, fee_bps: 50 }]);

  await page.goto("/dashboard");
  const modal = await openCheckout(page);
  await modal.getByRole("button", { name: "Split this payment", exact: true }).click();
  const panel = modal.getByTestId("split-visit-payments");
  await panel.getByLabel(/^Amount \(CAD\)/).fill("100.00");
  await panel.getByRole("button", { name: "Charge card $100.00 CAD", exact: true }).click();
  await expect.poll(() => rows("payment_charge_attempts", "status, amount_cents, platform_fee_cents"), { timeout: 30_000 }).toEqual([{ status: "succeeded", amount_cents: 10000, platform_fee_cents: 50 }]);
});
