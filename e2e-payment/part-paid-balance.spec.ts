import { test, expect, type Locator, type Page } from "@playwright/test";
import { loginAsOwner } from "../e2e/helpers/flows";
import { seedEligiblePaymentWithLogin, cleanupPaymentScenario, adminQuery, closePool, type PaymentSeed } from "./helpers/payment-fixture";
import { resetFakeStripeLedger, clearFakeStripeOutcome, callsForAccount, cleanupFakeStripeLedger } from "./helpers/fake-stripe-ledger-e2e";

// A $225 visit recorded as $100 cash, with split payments OFF for the studio: the owner takes the $125 left, part in cash and
// part by card, and the first payment's record is not touched. Counts come from the database and the fake Stripe ledger.

const money = (c: number) => `$${(c / 100).toFixed(2)} CAD`;
let seed: PaymentSeed;
let first: string;
const one = async (sql: string, p: unknown[]) => (await adminQuery(sql, p)).rows[0];

test.beforeEach(async () => {
  resetFakeStripeLedger();
  clearFakeStripeOutcome();
  seed = await seedEligiblePaymentWithLogin({ label: "balance", bookedService: { name: "Balance Service", priceCents: 22500 } });
  await adminQuery(`update public.clients set email = $2 where id = $1`, [seed.clientId, `success+balance-${seed.scenario.runId}@harness.local`]);
  first = (await one(
    `insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, currency, quoted_amount_cents, recorded_by_practitioner_id)
     select $1, $2, 'paid_cash', 10000, 'cad', 22500, p.id from public.practitioners p where p.studio_id = $1 and p.role = 'owner' limit 1 returning id`,
    [seed.studioId, seed.appointmentId])).id;
});
test.afterEach(async () => {
  await cleanupPaymentScenario(seed.studioId).catch(() => undefined);
  cleanupFakeStripeLedger();
});
test.afterAll(async () => { await closePool(); });

async function collect(page: Page): Promise<Locator> {
  await page.goto(`/calendar/${seed.appointmentId}`);
  await expect(page.getByTestId("appointment-part-paid")).toHaveText(/Total \$225\.00 · Paid \$100\.00 · Remaining balance \$125\.00/);
  await page.getByRole("button", { name: "Collect balance", exact: true }).click();
  const panel = page.getByTestId("quick-checkout-modal").getByTestId("split-visit-payments");
  await expect(panel.getByTestId("split-collectable")).toHaveText(money(12500));
  return panel;
}
const pick = (panel: Locator, label: string) => panel.getByRole("radiogroup").getByText(label, { exact: true }).click();

test("the owner opens the balance, takes $50 cash, then the rest by card", async ({ page }) => {
  await loginAsOwner(page, seed);
  const panel = await collect(page);
  await expect(panel.getByTestId("money-collected")).toHaveText(money(10000));
  expect(Number((await one(`select count(*) as n from public.visit_bills where appointment_id = $1`, [seed.appointmentId])).n), "looking creates nothing").toBe(0);

  await pick(panel, "Cash");
  await panel.getByLabel(/^Amount \(CAD\)/).fill("50.00");
  await panel.getByRole("button", { name: `Record cash received ${money(5000)}`, exact: true }).click();
  await expect(panel.getByTestId("split-collectable")).toHaveText(money(7500));
  await expect(panel.getByTestId("money-collected")).toHaveText(money(15000));

  await pick(panel, "Card");
  await panel.getByLabel(/^Amount \(CAD\)/).fill("75.00");
  await panel.getByRole("button", { name: `Charge card ${money(7500)}`, exact: true }).click();
  await expect(panel.getByTestId("split-note")).toHaveText("Card payment received.");

  expect(callsForAccount(seed.connectedAccountId).filter((c) => c.method === "pi_create")).toHaveLength(1);
  const bill = await one(`select id, total_cents, opening_settlement_id from public.visit_bills where appointment_id = $1`, [seed.appointmentId]);
  expect(bill).toMatchObject({ total_cents: 12500, opening_settlement_id: first });
  expect(await one(`select amount_cents, status, visit_bill_id from public.payment_charge_attempts where appointment_id = $1`, [seed.appointmentId]))
    .toMatchObject({ amount_cents: 7500, status: "succeeded", visit_bill_id: bill.id });
  expect(await one(`select amount_cents, superseded_at from public.appointment_settlements where id = $1`, [first])).toMatchObject({ amount_cents: 10000, superseded_at: null });
});

test("a transfer for the balance stays unconfirmed until the owner confirms it", async ({ page }) => {
  await loginAsOwner(page, seed);
  const panel = await collect(page);
  await pick(panel, "E-transfer");
  await panel.getByRole("button", { name: `Record transfer ${money(12500)}`, exact: true }).click();
  await expect(panel.getByTestId("split-pending-transfer")).toContainText(`E-transfer of ${money(12500)} is waiting for confirmation`);
  await expect(panel.getByTestId("split-collectable"), "not paid yet").toHaveText(money(12500));
  await panel.getByRole("button", { name: `Confirm ${money(12500)} transfer received` }).click();
  await expect(panel.getByTestId("split-collectable")).toHaveText(money(0));
  await page.goto("/financials/outstanding");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByTestId("outstanding-visit-part-paid")).toHaveCount(0);
});
