import { test, expect, type Locator, type Page } from "@playwright/test";
import { loginAsOwner } from "../e2e/helpers/flows";
import { seedEligiblePaymentWithLogin, cleanupPaymentScenario, adminQuery, closePool, type PaymentSeed } from "./helpers/payment-fixture";
import { resetFakeStripeLedger, clearFakeStripeOutcome, configureFakeStripeOutcome, callsForAccount, cleanupFakeStripeLedger } from "./helpers/fake-stripe-ledger-e2e";

// A $225 visit recorded as $100 cash, with split payments OFF for the studio: the owner takes the $125 left, part in cash and
// part by card, and the first payment's record is not touched. Counts come from the database and the fake Stripe ledger.

const money = (c: number) => `$${(c / 100).toFixed(2)} CAD`;
let seed: PaymentSeed;
let first: string;
// A step that finds nothing to press fails on its own, not at the end of the whole test.
test.use({ actionTimeout: 20_000 });
const one = async (sql: string, p: unknown[]) => (await adminQuery(sql, p)).rows[0];

test.beforeEach(() => {
  resetFakeStripeLedger();
  clearFakeStripeOutcome();
});
async function start(priceCents = 22500, paidCents = 10000) {
  seed = await seedEligiblePaymentWithLogin({ label: "balance", bookedService: { name: "Balance Service", priceCents } });
  await adminQuery(`update public.clients set email = $2 where id = $1`, [seed.clientId, `success+balance-${seed.scenario.runId}@harness.local`]);
  first = (await one(
    `insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, currency, quoted_amount_cents, recorded_by_practitioner_id)
     select $1, $2, 'paid_cash', $3, 'cad', $4, p.id from public.practitioners p where p.studio_id = $1 and p.role = 'owner' limit 1 returning id`,
    [seed.studioId, seed.appointmentId, paidCents, priceCents])).id;
  // The shared seed also gives the chart an old imported price. With one, Outstanding asks the owner to check the visit instead of listing it.
  await adminQuery(`update public.sessions set price_paid_cents = null where appointment_id = $1`, [seed.appointmentId]);
}
test.afterEach(async () => {
  await cleanupPaymentScenario(seed.studioId).catch(() => undefined);
  cleanupFakeStripeLedger();
});
test.afterAll(async () => { await closePool(); });

async function collect(page: Page, total = 22500, paid = 10000): Promise<Locator> {
  const plain = (c: number) => `$${(c / 100).toFixed(2)}`;
  await page.goto(`/calendar/${seed.appointmentId}`);
  await expect(page.getByTestId("appointment-part-paid")).toContainText(`Remaining balance ${plain(total - paid)}`);
  await page.getByRole("button", { name: "Collect balance", exact: true }).click();
  const panel = page.getByTestId("quick-checkout-modal").getByTestId("split-visit-payments");
  await expect(panel.getByTestId("split-collectable")).toContainText(plain(total - paid));
  return panel;
}
// Paid in full: the visit offers nothing more to collect, and the Outstanding list does not name it.
async function nothingLeft(page: Page) {
  await page.goto(`/calendar/${seed.appointmentId}`);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await expect(page.getByTestId("appointment-part-paid")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Collect balance", exact: true })).toHaveCount(0);
  await page.goto("/financials/outstanding");
  await expect(page.getByRole("heading", { level: 1, name: "Outstanding balances" })).toBeVisible();
  await expect(page.getByTestId("outstanding-summary")).toBeVisible();
  await expect(page.getByTestId("outstanding-visit-part-paid")).toHaveCount(0);
}
const pick = (panel: Locator, label: string) => panel.getByRole("radiogroup").getByText(label, { exact: true }).click();

test("the owner opens the balance, takes $50 cash, then the rest by card", async ({ page }) => {
  await start();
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
  await start();
  await loginAsOwner(page, seed);
  const panel = await collect(page);
  await pick(panel, "E-transfer");
  await panel.getByRole("button", { name: `Record transfer ${money(12500)}`, exact: true }).click();
  await expect(panel.getByTestId("split-pending-transfer")).toContainText(`E-transfer of ${money(12500)} is waiting for confirmation`);
  await expect(panel.getByTestId("split-collectable"), "not paid yet").toHaveText(money(12500));
  await panel.getByRole("button", { name: `Confirm ${money(12500)} transfer received` }).click();
  await expect(panel.getByTestId("split-collectable")).toHaveText(money(0));
  await nothingLeft(page);
});

const record = async (panel: Locator, how: "Cash" | "Card" | "E-transfer", dollars: string, button: RegExp) => {
  await pick(panel, how);
  await panel.getByLabel(/^Amount \(CAD\)/).fill(dollars);
  await panel.getByRole("button", { name: button }).click();
};
const externals = async () => (await adminQuery(`select amount_cents, state, method from public.visit_external_payments where appointment_id = $1 order by recorded_at`, [seed.appointmentId])).rows;

test("Sam's example: $300 with $100 and $100 paid, the first was really $80, so $120 is left and the history keeps both records", async ({ page }, testInfo) => {
  await start(30000, 10000);
  await loginAsOwner(page, seed);
  const panel = await collect(page, 30000, 10000);
  await record(panel, "Cash", "100", /^Record cash received \$100\.00/);
  await expect(panel.getByTestId("split-collectable")).toHaveText(money(10000));
  await panel.getByRole("button", { name: "Correct payment", exact: true }).click();
  const form = panel.getByTestId("split-correct-form");
  await form.getByLabel("Payment to correct").selectOption(first);
  await form.getByLabel(/^Amount the client really paid/).fill("80.00");
  await expect(form.getByTestId("split-correct-effect")).toContainText("Remaining balance becomes $120.00");
  await form.getByLabel(/^Reason/).fill("Client handed over $80");
  await testInfo.attach("correct-payment", { body: await page.screenshot(), contentType: "image/png" });
  await form.getByTestId("split-correct-save").click();
  await expect(panel.getByTestId("split-collectable")).toHaveText(money(12000));
  await expect(panel.getByTestId("split-history")).toContainText("Corrected, not counted: Client handed over $80");
  expect(await one(`select amount_cents, supersede_reason from public.appointment_settlements where supersedes_id = $1`, [first])).toEqual({ amount_cents: 8000, supersede_reason: "Client handed over $80" });
  await page.reload();
  await expect(page.getByTestId("appointment-part-paid")).toContainText("Remaining balance $120.00");
});

test("a $2,500 balance is charged once, for exactly $2,500, and a double click adds nothing", async ({ page }) => {
  await start(300000, 50000);
  await loginAsOwner(page, seed);
  const panel = await collect(page, 300000, 50000);
  await pick(panel, "Card");
  await panel.getByRole("button", { name: /^Charge card \$2,?500\.00/ }).dblclick();
  await expect(panel.getByTestId("split-note")).toHaveText("Card payment received.");
  expect(callsForAccount(seed.connectedAccountId).filter((c) => c.method === "pi_create")).toHaveLength(1);
  expect((await adminQuery(`select amount_cents, status from public.payment_charge_attempts where appointment_id = $1`, [seed.appointmentId])).rows).toEqual([{ amount_cents: 250000, status: "succeeded" }]);
});

test("$500 in three payments: $200 cash, $150 transfer and $150 by card end at $0, after a declined card", async ({ page }) => {
  await start(50000, 20000);
  await loginAsOwner(page, seed);
  const panel = await collect(page, 50000, 20000);
  await record(panel, "E-transfer", "150", /^Record transfer \$150\.00/);
  await panel.getByRole("button", { name: /^Confirm \$150\.00/ }).click();
  await expect(panel.getByTestId("split-collectable")).toHaveText(money(15000));
  configureFakeStripeOutcome(null, "decline");
  await record(panel, "Card", "150", /^Charge card \$150\.00/);
  await expect.poll(async () => (await one(`select status from public.payment_charge_attempts where appointment_id = $1`, [seed.appointmentId]))?.status, { timeout: 60_000 }).toBe("failed");
  await expect(panel.getByTestId("split-note")).not.toHaveText("Card payment received.");
  await expect(panel.getByTestId("split-collectable"), "a decline is not a payment").toHaveText(money(15000));
  clearFakeStripeOutcome();
  await record(panel, "Card", "150", /^Charge card \$150\.00/);
  await expect(panel.getByTestId("split-note")).toHaveText("Card payment received.");
  // This lane can only make Stripe TEST cards, and a test card never pays a visit (Sam, 28 Nov 2026). Marked as a real card, it does.
  await expect(panel.getByTestId("split-collectable"), "a test card pays nothing").toHaveText(money(15000));
  await adminQuery(`update public.payment_charge_attempts set stripe_livemode = true where appointment_id = $1 and status = 'succeeded'`, [seed.appointmentId]);
  expect(await one(`select outstanding_cents from public.visit_payment_position($1, $2)`, [seed.studioId, seed.appointmentId])).toEqual({ outstanding_cents: 0 });
  await nothingLeft(page);
  expect(Number((await one(`select sum(amount_cents) as n from public.payment_charge_attempts where appointment_id = $1 and status = 'succeeded'`, [seed.appointmentId])).n)).toBe(15000);
});

test("a second device with an old balance cannot collect it again", async ({ page, browser }) => {
  await start();
  await loginAsOwner(page, seed);
  const panel = await collect(page);
  const other = await browser.newContext({ storageState: await page.context().storageState() });
  try {
    const page2 = await other.newPage();
    const panel2 = await collect(page2);
    await record(panel, "Cash", "125", /^Record cash received \$125\.00/);
    await expect(panel.getByTestId("split-collectable")).toHaveText(money(0));
    await record(panel2, "Cash", "125", /^Record cash received \$125\.00/);
    await expect(panel2.getByTestId("split-note")).toBeVisible();
    expect(await externals()).toEqual([{ amount_cents: 12500, state: "confirmed", method: "paid_cash" }]);
  } finally { await other.close(); }
});

test("the client's Billing tab and Outstanding open the same balance, and it reads the same on a computer, an iPad and a phone", async ({ page }, testInfo) => {
  await start(250100, 100);
  await loginAsOwner(page, seed);
  for (const [name, width, height] of [["desktop", 1440, 900], ["ipad", 820, 1180], ["phone", 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    for (const url of [`/clients/${seed.clientId}?tab=billing`, "/financials/outstanding"]) {
      await page.goto(url);
      if (url.includes("outstanding")) await page.getByTestId("outstanding-list").locator("summary").first().click();
      const open = page.getByRole("button", { name: "Collect balance", exact: true }).filter({ visible: true }).first();
      await expect(open).toBeVisible();
      expect((await open.boundingBox())!.height, `${name} ${url}`).toBeGreaterThanOrEqual(44);
    }
    const panel = await collect(page, 250100, 100);
    await panel.getByLabel(/^Amount \(CAD\)/).fill("1000");
    await expect(panel.getByTestId("split-after")).toContainText(/\$1,?500\.00/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name} scrolls sideways`).toBeLessThanOrEqual(0);
    await testInfo.attach(`collect-balance-${name}`, { body: await page.screenshot(), contentType: "image/png" });
  }
});
