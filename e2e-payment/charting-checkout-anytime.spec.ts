import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { test, expect, type Page, type Request } from "@playwright/test";
import { loginAsOwner } from "../e2e/helpers/flows";
import { enrollStudioInChartingRollout } from "../e2e/helpers/seed";
import { asUser } from "../tests/db/helpers/harness";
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
  countEffectsForAccount,
  cleanupFakeStripeLedger,
} from "./helpers/fake-stripe-ledger-e2e";

// HON-129 round 2: one checkout with one next action, tax-inclusive amounts, three independent visit states and one
// Finish chart, at desktop, iPad and phone widths. FAKE-STRIPE lane, synthetic data only; the browser is watched for any
// request to Stripe. Each test enrolls only the studio it seeds in the charting rollout.

const T = 20_000;
const NOTE = "unsaved note, typed before checkout";
const SHOTS = process.env.HONE_SCREENSHOT_DIR ?? "";
const WIDTHS = [
  { name: "desktop", width: 1440, height: 900, method: "E-transfer", recorded: "paid_e_transfer" },
  { name: "ipad", width: 810, height: 1080, method: "Cash", recorded: "paid_cash" },
  { name: "phone", width: 390, height: 844, method: "E-transfer", recorded: "paid_e_transfer" },
] as const;

const stripeRequests: string[] = [];
const settlements = async (appointmentId: string) =>
  (await adminQuery(
    `select method, amount_cents from public.appointment_settlements where appointment_id = $1 and superseded_at is null order by recorded_at`,
    [appointmentId],
  )).rows as Array<{ method: string; amount_cents: number }>;
const appointmentStatus = async (appointmentId: string) =>
  ((await adminQuery(`select status from public.appointments where id = $1`, [appointmentId])).rows[0] as { status: string }).status;

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
}

async function withTax(seed: PaymentSeed, choice: "named_tax" | "exempt") {
  const owner = (await adminQuery(`select user_id from public.practitioners where studio_id = $1 and role = 'owner' limit 1`, [seed.studioId])).rows[0].user_id as string;
  const service = (await adminQuery(`select service_id from public.appointments where id = $1`, [seed.appointmentId])).rows[0].service_id as string;
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'studio_taxes' and mode = 'off'`);
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('studio_taxes', $1) on conflict do nothing`, [seed.studioId]);
  const q = <R,>(sql: string, params: unknown[]) => asUser(owner, (run) => run(sql, params)) as Promise<R>;
  const tax = (await q<{ rows: Array<{ studio_tax_id: string }> }>(
    `select * from public.create_studio_tax($1,'hst',13000,'2020-01-01'::date,true)`, [seed.studioId],
  )).rows[0].studio_tax_id;
  // An exempt booking exercises the exemption only if the studio actually collects tax.
  let taxable = service;
  if (choice === "exempt") {
    taxable = (await adminQuery(
      `insert into public.services (studio_id, name, default_duration_minutes, price_cents, active, modality)
       values ($1,'Taxable test service',30,4000,true,'electrolysis') returning id`, [seed.studioId],
    )).rows[0].id;
    await q(`select * from public.set_studio_tax_service_choice($1,$2,'exempt',null,null)`, [seed.studioId, service]);
  }
  await q(`select * from public.set_studio_tax_service_choice($1,$2,'named_tax',$3,'exclusive')`, [seed.studioId, taxable, tax]);
  const confirmation = await q<{ rows: Array<{ result: string }> }>(
    `select * from public.confirm_studio_tax_collection($1,0,'123456789RT0001',true)`, [seed.studioId],
  );
  expect(confirmation.rows[0].result).toBe("on");
}

async function cleanup(seed: PaymentSeed) {
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'studio_taxes' and studio_id = $1`, [seed.studioId]).catch(() => undefined);
  await cleanupPaymentScenario(seed.studioId);
}

async function openChart(page: Page, seed: PaymentSeed) {
  page.on("request", (req: Request) => {
    if (/api\.stripe\.com/.test(req.url())) stripeRequests.push(req.url());
  });
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${seed.clientId}/sessions/${seed.sessionId}`);
  const toggle = page.getByTestId("charting-view-toggle");
  await expect(toggle).toBeVisible({ timeout: T });
  if ((await toggle.getAttribute("aria-checked")) !== "true") await toggle.click();
  await expect(page.getByTestId("charting-view-root")).toHaveAttribute("data-charting-view", "new", { timeout: T });
}

async function typeUnsavedBlockNote(page: Page) {
  if ((await page.getByTestId("additional-notes").count()) === 0) await page.getByTestId("add-settings-block-cta").click();
  await page.getByTestId("additional-notes").fill(NOTE);
}

const checkoutButtons = (page: Page) => page.getByRole("button", { name: "Checkout", exact: true });
const state = (page: Page, key: "appointment" | "chart" | "payment") => page.getByTestId(`visit-state-${key}`);

async function expectStates(page: Page, s: { appointment: string; chart: string; payment: string }) {
  await expect(state(page, "appointment")).toContainText(s.appointment, { timeout: T });
  await expect(state(page, "chart")).toContainText(s.chart);
  await expect(state(page, "payment")).toContainText(s.payment);
}

async function seedVisit(label: string, o: { status?: "confirmed" | "completed"; priceCents?: number; tax?: "named_tax" | "exempt" } = {}) {
  const seed = await seedEligiblePaymentWithLogin({
    label, appointmentStatus: o.status ?? "confirmed", bookedService: { name: `Round2 ${label}`, priceCents: o.priceCents ?? 4000 },
  });
  if (o.tax) await withTax(seed, o.tax);
  await enrollStudioInChartingRollout(seed.studioId);
  return seed;
}

test.beforeEach(() => {
  stripeRequests.length = 0;
  resetFakeStripeLedger();
  clearFakeStripeOutcome();
});
test.afterEach(() => {
  expect(stripeRequests, "the browser never reaches Stripe").toEqual([]);
  cleanupFakeStripeLedger();
});
test.afterAll(async () => { await closePool(); });

for (const w of WIDTHS) {
  test.describe(`${w.name} ${w.width}px`, () => {
    test.use({ viewport: { width: w.width, height: w.height } });

    test(`during charting: one Record action completes the visit and takes ${w.method} with HST, keeps the unsaved block, survives refresh`, async ({ page }) => {
      const seed = await seedVisit(`r2-during-${w.name}`, { tax: "named_tax" });
      try {
        await openChart(page, seed);
        await test.step("before checkout: tax-inclusive amount, subtotal, HST and total; three separate states", async () => {
          await expect(page.getByTestId("chart-payment-due").getByRole("heading")).toHaveText("Payment due · $45.20 CAD", { timeout: T });
          await expect(page.getByTestId("chart-payment-breakdown")).toHaveText("Subtotal$40.00 CADHST$5.20 CADTotal$45.20 CAD");
          await expectStates(page, { appointment: "Not completed", chart: "Not charted yet", payment: "Due · $45.20 CAD" });
          await expect(page.getByText("Chart complete", { exact: true })).toHaveCount(0);
          await shot(page, `${w.name}-1-before-checkout`);
        });
        await test.step("during charting: one checkout, one next action, Cancel on one line", async () => {
          await typeUnsavedBlockNote(page);
          const url = page.url();
          await checkoutButtons(page).first().click();
          const dialog = page.getByRole("alertdialog");
          await expect(dialog).toHaveCount(1);
          await expect(dialog.getByRole("button", { name: "Card", exact: true })).toBeVisible({ timeout: T });
          await expect(dialog.getByTestId("checkout-saved-card")).toHaveText("Saved card: Visa ending in 4242");
          await expect(dialog.getByRole("button", { name: "Stripe" })).toHaveCount(0);
          await dialog.getByRole("button", { name: w.method, exact: true }).click();
          await expect(dialog.getByTestId("checkout-tax-breakdown")).toContainText("HST");
          await expect(dialog.getByRole("button", { name: /^(Finish visit|Confirm payment)/ })).toHaveCount(0);
          const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
          expect((await cancel.boundingBox())!.height, "Cancel stays on one line").toBeLessThan(52);
          await shot(page, `${w.name}-2-checkout-dialog`);
          await dialog.getByRole("button", { name: "Record $45.20 CAD", exact: true }).dblclick();
          await expect.poll(async () => settlements(seed.appointmentId), { timeout: T }).toEqual([{ method: w.recorded, amount_cents: 4520 }]);
          await expect(page.getByTestId("quick-checkout-modal")).toHaveCount(0);
          expect(page.url()).toBe(url);
          await expect(page.getByTestId("additional-notes")).toHaveValue(NOTE);
          expect(await appointmentStatus(seed.appointmentId)).toBe("completed");
        });
        await test.step("no duplicate payment, and the states stay independent after a refresh", async () => {
          await expect(checkoutButtons(page)).toHaveCount(0, { timeout: T });
          await page.reload();
          await expectStates(page, { appointment: "Completed", chart: "Not charted yet", payment: "Paid" });
          await expect(page.getByText("Chart complete", { exact: true })).toHaveCount(0);
          expect(await settlements(seed.appointmentId)).toHaveLength(1);
          expect(await getSessionPaymentAttemptRows(seed.sessionId)).toHaveLength(0);
          await shot(page, `${w.name}-3-after-refresh`);
        });
      } finally {
        await cleanup(seed);
      }
    });

    test("after completion: the saved card is charged once from the bottom Checkout and the receipt matches the charge", async ({ page }) => {
      const seed = await seedVisit(`r2-card-${w.name}`, { status: "completed", priceCents: 22500 });
      try {
        await openChart(page, seed);
        await typeUnsavedBlockNote(page);
        await checkoutButtons(page).last().click();
        const dialog = page.getByRole("alertdialog");
        await expect(dialog.getByRole("button", { name: "Card", exact: true })).toHaveAttribute("aria-pressed", "true", { timeout: T });
        await expect(dialog.getByTestId("checkout-saved-card")).toHaveText("Saved card: Visa ending in 4242");
        await dialog.getByRole("button", { name: "Continue to card · $225.00 CAD", exact: true }).click();
        const modal = page.getByTestId("quick-checkout-modal");
        await expect(modal).toBeVisible({ timeout: T });
        await modal.getByRole("button", { name: /^review card charge$/i }).click();
        const runCharge = modal.getByRole("button", { name: /^run charge$/i });
        await expect(runCharge).toBeVisible({ timeout: T });
        const [prepared] = await getSessionPaymentAttemptRows(seed.sessionId);
        configureFakeStripeOutcome(idempotencySelectorForAttempt(prepared.id), "success");
        await runCharge.click();
        await modal.getByRole("button", { name: "Confirm card charge · $225.00 CAD", exact: true }).click();
        await expect(modal.getByTestId("payment-summary-paid")).toContainText("$225.00", { timeout: 30_000 });
        await page.getByTestId("quick-checkout-close").click();
        await expect(page.getByTestId("additional-notes")).toHaveValue(NOTE);
        const rows = await getSessionPaymentAttemptRows(seed.sessionId);
        expect(rows.map(r => r.status)).toEqual(["succeeded"]);
        expect(countEffectsForAccount(seed.connectedAccountId), "one card charge").toBe(1);
        await page.reload();
        await expectStates(page, { appointment: "Completed", chart: "Not charted yet", payment: "Paid" });
        await page.goto(`/clients/${seed.clientId}/receipts/${rows[0].id}`);
        await expect(page.getByText("$225.00", { exact: false }).first()).toBeVisible({ timeout: T });
      } finally {
        await cleanup(seed);
      }
    });

    test("fee waiver from the chart completes the visit and records one waiver", async ({ page }) => {
      const seed = await seedVisit(`r2-waive-${w.name}`, { priceCents: 9000 });
      try {
        await openChart(page, seed);
        await typeUnsavedBlockNote(page);
        await checkoutButtons(page).first().click();
        const dialog = page.getByRole("alertdialog");
        await dialog.getByRole("button", { name: "Waive fee", exact: true }).click();
        await dialog.getByLabel("Reason for waiver", { exact: true }).fill("Synthetic courtesy visit");
        await dialog.getByRole("button", { name: "Confirm waiver", exact: true }).dblclick();
        await expect.poll(async () => (await settlements(seed.appointmentId)).map(r => r.method), { timeout: T }).toEqual(["waived"]);
        expect(await appointmentStatus(seed.appointmentId)).toBe("completed");
        await expect(page.getByTestId("additional-notes")).toHaveValue(NOTE);
        await page.reload();
        await expectStates(page, { appointment: "Completed", chart: "Not charted yet", payment: "Waived" });
      } finally {
        await cleanup(seed);
      }
    });

    test("tax-exempt visit with an adjusted fee: no tax line, the reason is kept and the payment history shows the recorded amount", async ({ page }) => {
      const seed = await seedVisit(`r2-exempt-${w.name}`, { tax: "exempt", priceCents: 5000 });
      try {
        await openChart(page, seed);
        const due = page.getByTestId("header-state-payment");
        await expect(due, "without a tax line the amount is shown once, in the header").toBeVisible({ timeout: T });
        await expect(due).toContainText("Due · $50.00 CAD");
        await expect(page.getByTestId("chart-payment-breakdown")).toHaveCount(0);
        await checkoutButtons(page).first().click();
        const dialog = page.getByRole("alertdialog");
        await dialog.getByRole("button", { name: "Cash", exact: true }).click();
        await dialog.getByTestId("checkout-final-fee").fill("42.50");
        await dialog.getByTestId("checkout-fee-reason").fill("Synthetic shorter visit");
        await expect(dialog.getByTestId("checkout-tax-breakdown")).toHaveCount(0);
        await dialog.getByRole("button", { name: "Record $42.50 CAD", exact: true }).click();
        await expect.poll(async () => settlements(seed.appointmentId), { timeout: T }).toEqual([{ method: "paid_cash", amount_cents: 4250 }]);
        const adjusted = (await adminQuery(
          `select count(*)::int as n from public.appointment_settlements where appointment_id = $1 and to_jsonb(appointment_settlements)::text like '%Synthetic shorter visit%'`,
          [seed.appointmentId],
        )).rows[0].n;
        expect(adjusted, "the adjustment reason is recorded with the payment").toBe(1);
        await page.goto(`/clients/${seed.clientId}?tab=billing`);
        await expect(page.getByTestId("billing-payment-history")).toContainText("$42.50", { timeout: T });
      } finally {
        await cleanup(seed);
      }
    });

    test("outstanding balance: Still owes records the taxed amount and Checkout reopens with it", async ({ page }) => {
      const seed = await seedVisit(`r2-owes-${w.name}`, { tax: "named_tax", priceCents: 5000 });
      try {
        await openChart(page, seed);
        await checkoutButtons(page).first().click();
        const dialog = page.getByRole("alertdialog");
        await dialog.getByRole("button", { name: "Still owes", exact: true }).click();
        await dialog.getByRole("button", { name: "Record amount owed", exact: true }).click();
        await expect.poll(async () => settlements(seed.appointmentId), { timeout: T }).toEqual([{ method: "still_owes", amount_cents: 5650 }]);
        await page.reload();
        await expectStates(page, { appointment: "Completed", chart: "Not charted yet", payment: "Payment due" });
        await checkoutButtons(page).first().click();
        const owed = page.getByRole("alertdialog");
        await expect(owed.getByTestId("checkout-owed")).toContainText("$56.50", { timeout: T });
        await expect(owed.getByText("Record payment received")).toHaveCount(0);
        await expect(owed.getByText("Card total")).toHaveCount(0);
        await owed.getByRole("button", { name: "Cash", exact: true }).click();
        await expect(owed.getByRole("button", { name: "Record $56.50 CAD", exact: true })).toBeVisible();
        await shot(page, `${w.name}-4-outstanding`);
        await owed.getByRole("button", { name: "Cancel", exact: true }).click();
        expect((await settlements(seed.appointmentId)).map(r => r.method)).toEqual(["still_owes"]);
      } finally {
        await cleanup(seed);
      }
    });

    test("Finish chart asks about aftercare and leaves; reopening shows the appointment and payment untouched", async ({ page }) => {
      const seed = await seedVisit(`r2-finish-${w.name}`);
      try {
        await openChart(page, seed);
        const finish = page.getByRole("button", { name: "Finish chart", exact: true });
        await expect(finish).toHaveCount(1);
        for (const gone of ["Complete chart", "Done, back to client", "Back to Sessions", "Save visit"]) {
          await expect(page.getByRole("button", { name: gone, exact: true })).toHaveCount(0);
          await expect(page.getByRole("link", { name: gone, exact: true })).toHaveCount(0);
        }
        await finish.click();
        await page.getByRole("button", { name: "Mark aftercare explained" }).click();
        // Tracked charts require a saved treatment area even when aftercare was marked.
        await expect(page.getByText("Save at least one treatment area before finishing the chart.", { exact: true })).toBeVisible({ timeout: T });
        await expectStates(page, { appointment: "Not completed", chart: "Not charted yet", payment: "Due · $40.00 CAD" });
        expect((await adminQuery("select chart_completed_at from public.sessions where id = $1", [seed.sessionId])).rows[0].chart_completed_at).toBeNull();
        await adminQuery(
          `insert into public.session_blocks (id, studio_id, session_id, sort_order, primary_area, mode, energy_level, minutes_performed, machine_frequency)
           values ($1,$2,$3,1,'Chin','thermo',5,10,'13.56 MHz')`,
          [randomUUID(), seed.studioId, seed.sessionId],
        );
        await page.reload();
        await expectStates(page, { appointment: "Not completed", chart: "Chart open · 1 block", payment: "Due · $40.00 CAD" });
        await finish.click();
        await page.waitForURL(new RegExp(`/clients/${seed.clientId}\\?tab=sessions`), { timeout: T });
        await page.goto(`/clients/${seed.clientId}/sessions/${seed.sessionId}`);
        await expectStates(page, { appointment: "Not completed", chart: "Chart complete · 1 block", payment: "Due · $40.00 CAD" });
        expect(await appointmentStatus(seed.appointmentId)).toBe("confirmed");
        expect(await settlements(seed.appointmentId)).toHaveLength(0);
        const explained = (await adminQuery(`select aftercare_and_risks_explained_at is not null as yes from public.sessions where id = $1`, [seed.sessionId])).rows[0].yes;
        expect(explained).toBe(true);
        await shot(page, `${w.name}-5-finish-chart-reopened`);
      } finally {
        await cleanup(seed);
      }
    });

    test("standalone chart: linking it to its visit opens Checkout and takes no payment", async ({ page }) => {
      const seed = await seedVisit(`r2-solo-${w.name}`, { priceCents: 12000 });
      await adminQuery(
        `update public.sessions set appointment_id = null, started_at = (select starts_at from public.appointments where id = $2) where id = $1`,
        [seed.sessionId, seed.appointmentId],
      );
      try {
        await openChart(page, seed);
        const card = page.getByTestId("chart-checkout-unlinked");
        await card.scrollIntoViewIfNeeded();
        await expect(card).toBeVisible({ timeout: T });
        await expect(card.getByRole("heading")).toHaveText("Not linked to a visit");
        await expect(card.getByRole("link", { name: "Book a visit" })).toHaveAttribute("href", `/clients/${seed.clientId}?book=1`);
        await expect(card.locator('a[href="/calendar"]')).toHaveCount(0);
        await expect(checkoutButtons(page)).toHaveCount(0);
        const link = card.getByRole("button", { name: /^Link to / });
        await expect(link).toHaveCount(1);
        expect((await link.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
        await link.click();
        await expect(card).toHaveCount(0, { timeout: T });
        await expect(checkoutButtons(page).first()).toBeVisible({ timeout: T });
        const linked = (await adminQuery(`select appointment_id from public.sessions where id = $1`, [seed.sessionId])).rows[0].appointment_id;
        expect(linked).toBe(seed.appointmentId);
        expect(await appointmentStatus(seed.appointmentId)).toBe("confirmed");
        expect(await settlements(seed.appointmentId)).toHaveLength(0);
        expect(await getSessionPaymentAttemptRows(seed.sessionId)).toHaveLength(0);
      } finally {
        await cleanup(seed);
      }
    });
  });
}

test("Calendar opens the same checkout dialog as the chart", async ({ page }) => {
  const seed = await seedVisit("r2-calendar", { tax: "named_tax" });
  try {
    await loginAsOwner(page, seed);
    await page.goto(`/calendar/${seed.appointmentId}`);
    await page.getByTestId("calendar-checkout").getByRole("button", { name: "Checkout", exact: true }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByRole("button", { name: "Card", exact: true })).toBeVisible({ timeout: T });
    await dialog.getByRole("button", { name: "Cash", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "Record $45.20 CAD", exact: true })).toBeVisible({ timeout: T });
    await shot(page, "desktop-6-calendar-checkout");
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(await appointmentStatus(seed.appointmentId)).toBe("confirmed");
    expect(await settlements(seed.appointmentId)).toHaveLength(0);
  } finally {
    await cleanup(seed);
  }
});
