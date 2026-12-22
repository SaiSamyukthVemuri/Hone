import { test, expect } from "@playwright/test";
import { loginAsOwner, loginByMagicLink } from "../e2e/helpers/flows";
import { seedE2eMember } from "../e2e/helpers/seed";
import { cleanupPaymentScenario, closePool, seedEligiblePaymentWithLogin, type PaymentSeed } from "./helpers/payment-fixture";
import { effectsForAccount } from "./helpers/fake-stripe-ledger-e2e";

// The Deposits screen on the recorded synthetic payouts of the fake Stripe (lib/stripe/e2e-fake-deposits.ts).
// The seeded studio took none of those payments, so the check against Hone must list every one of them.

let seed: PaymentSeed;

test.beforeAll(async () => {
  seed = await seedEligiblePaymentWithLogin();
});

test.afterAll(async () => {
  try {
    if (seed) await cleanupPaymentScenario(seed.studioId);
  } finally {
    await closePool();
  }
});

test("the owner opens a deposit and sees every cent placed or flagged", async ({ page }) => {
  await loginAsOwner(page, seed);
  await page.goto("/financials/statement");
  await page.getByRole("navigation", { name: "Statements" }).getByRole("link", { name: "Deposits" }).click();
  await page.getByRole("link", { name: /Arrived Dec 14, 2026/ }).click();

  const sum = page.getByRole("region", { name: "How this deposit was worked out" });
  await expect(sum.getByRole("row", { name: /Client payments.*\$334\.25/ })).toBeVisible();
  await expect(sum.getByRole("row", { name: /Refunds.*-\$60\.00/ })).toBeVisible();
  await expect(sum.getByRole("row", { name: /Processing fees.*-\$10\.60/ })).toBeVisible();
  await expect(sum.getByRole("row", { name: /Unresolved.*\$0\.00/ })).toBeVisible();
  await expect(sum.getByRole("row", { name: /Deposit.*\$263\.65/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Checked against Hone" })).toContainText("0 matched. 4 need a look.");

  await page.getByRole("link", { name: "All deposits" }).click();
  await page.getByRole("link", { name: /Arrived Nov 30, 2026/ }).click();
  await expect(page.getByRole("region", { name: "How this deposit was worked out" }).getByRole("row", { name: /Unresolved.*-\$17\.67/ })).toBeVisible();
  expect(effectsForAccount(seed.connectedAccountId)).toHaveLength(0);
});

test("a practitioner who is not the owner is refused", async ({ page }) => {
  const member = await seedE2eMember(seed);
  await loginByMagicLink(page, member.email);
  await page.goto("/financials/statement/deposits/po_synth_everyday");
  await expect(page.getByText("Only the studio owner can see statements.")).toBeVisible();
  await expect(page.getByText("$263.65")).toHaveCount(0);
});
