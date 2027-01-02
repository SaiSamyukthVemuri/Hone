import { test, expect, type Page } from "@playwright/test";
import { loginAsOwner } from "../e2e/helpers/flows";
import { markResendLedger, readResendLedger } from "../e2e/helpers/resend-ledger";
import { sessionPaymentRegion } from "./helpers/checkout-flow";
import { seedClassicPaymentWithLogin, cleanupPaymentScenario, adminQuery, closePool, type PaymentSeed } from "./helpers/payment-fixture";
import { countEffectsForAccount, countInvocationsForAccount } from "./helpers/fake-stripe-ledger-e2e";

// A saved card charge shows as paid before its receipt is made and emailed. The
// fake mail transport holds every `hold+` address for four seconds, so "paid
// while still sending" is a state the browser can be asked about, not a race.
const seeds: PaymentSeed[] = [];

async function chargeable(mode: string): Promise<{ seed: PaymentSeed; email: string }> {
  const seed = await seedClassicPaymentWithLogin({ label: `paid-first-${mode}`, bookedService: { name: "Paid first", priceCents: 22500 } });
  seeds.push(seed);
  const email = `${mode}+paid-first-${seed.scenario.runId}@harness.local`;
  await adminQuery(`update public.clients set email = $2 where id = $1`, [seed.clientId, email]);
  return { seed, email };
}

async function confirmCharge(page: Page, seed: PaymentSeed) {
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${seed.clientId}/sessions/${seed.sessionId}`);
  const card = sessionPaymentRegion(page);
  await card.getByPlaceholder(/note explaining the session payment/i).fill("Synthetic payment");
  await card.getByRole("button", { name: /review card charge/i }).click();
  await card.getByRole("button", { name: /^run charge$/i }).click();
  await card.getByRole("button", { name: /^confirm card charge · /i }).click();
  await expect(card.getByTestId("payment-summary-paid")).toBeVisible();
  return card;
}

const receiptStatus = async (seed: PaymentSeed) =>
  (await adminQuery(`select receipt_status from public.payment_charge_attempts where session_id = $1`, [seed.sessionId])).rows.map((r) => r.receipt_status);

async function fitsTheScreen(page: Page, name: string) {
  const [content, screen] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(content, `${name}: nothing runs off the side`).toBeLessThanOrEqual(screen);
  await sessionPaymentRegion(page).screenshot({ path: test.info().outputPath(`${name}.png`) });
}

test.afterAll(async () => {
  for (const s of seeds) {
    await adminQuery(`delete from public.ops_alerts where studio_id = $1 or safe_details->>'studio_id' = $1::text`, [s.studioId]);
    await cleanupPaymentScenario(s.studioId);
  }
  await closePool();
});

for (const width of [1280, 390]) {
  test(`paid shows while the receipt is still being sent, then the receipt line follows by itself (${width} wide)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const { seed, email } = await chargeable("hold");
    const mail = markResendLedger();
    const card = await confirmCharge(page, seed);
    await expect(card.getByText("Sending receipt…")).toBeVisible();
    await expect(card.getByText(/^Receipt sent/)).toHaveCount(0);
    await expect(card.getByRole("button", { name: /^send receipt$/i })).toHaveCount(0);
    expect(await receiptStatus(seed)).not.toEqual(["sent"]);
    await fitsTheScreen(page, `sending-${width}`);

    await expect(card.getByText(/^Receipt sent to /)).toBeVisible();
    await expect(card.getByText("Sending receipt…")).toHaveCount(0);
    expect(await receiptStatus(seed)).toEqual(["sent"]);
    expect(readResendLedger(mail, { to: email })).toHaveLength(1);
    expect(countInvocationsForAccount(seed.connectedAccountId)).toBe(1);
    await fitsTheScreen(page, `sent-${width}`);
  });
}

test("a refused receipt says so without a reload, and the charge stays paid", async ({ page }) => {
  const { seed } = await chargeable("reject");
  const card = await confirmCharge(page, seed);
  await expect(card.getByText("Receipt send failed.")).toBeVisible();
  await expect(card.getByRole("button", { name: /^send receipt$/i })).toBeVisible();
  await expect(card.getByText(/^Receipt sent/)).toHaveCount(0);
  expect(await receiptStatus(seed)).toEqual(["failed"]);
  expect(countEffectsForAccount(seed.connectedAccountId)).toBe(1);
});

test("leaving and reopening the page during the send still ends in one receipt", async ({ page }) => {
  const { seed, email } = await chargeable("hold");
  const mail = markResendLedger();
  await confirmCharge(page, seed);
  await expect.poll(() => receiptStatus(seed)).toEqual(["sending"]);
  await page.reload();
  const card = sessionPaymentRegion(page);
  await expect(card.getByTestId("payment-summary-paid")).toBeVisible();
  await expect(card.getByRole("button", { name: /^send receipt$/i })).toHaveCount(0);
  await expect.poll(() => receiptStatus(seed), { timeout: 15_000 }).toEqual(["sent"]);
  expect(readResendLedger(mail, { to: email })).toHaveLength(1);
  expect(countInvocationsForAccount(seed.connectedAccountId)).toBe(1);
});

test("a client with no email address leaves the receipt unsent, with the reason and the button", async ({ page }) => {
  const { seed } = await chargeable("success");
  await adminQuery(`update public.clients set email = null where id = $1`, [seed.clientId]);
  const card = await confirmCharge(page, seed);
  await expect(card.getByText("Client has no email on file. Add one before sending the receipt.")).toBeVisible();
  await expect(card.getByRole("button", { name: /^send receipt$/i })).toBeVisible();
  expect(await receiptStatus(seed)).toEqual([null]);
});
