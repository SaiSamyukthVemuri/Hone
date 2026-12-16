import { test, expect, type Page, type Request } from "@playwright/test";
import { loginAsOwner } from "../e2e/helpers/flows";
import { enrollStudioInChartingRollout } from "../e2e/helpers/seed";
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

// HON-129: Checkout on the chart before, during and after charting, on the FAKE-STRIPE lane with synthetic data only. The browser is
// watched for any request to Stripe. Each test enrolls only the studio it seeds in the charting rollout.

const T = 20_000;
const NOTE = "unsaved note, typed before checkout";
const WIDTHS = [
  { name: "desktop", width: 1440, height: 900, method: "E-transfer", recorded: "paid_e_transfer" },
  { name: "ipad", width: 810, height: 1080, method: "Cash", recorded: "paid_cash" },
  { name: "phone", width: 390, height: 844, method: "E-transfer", recorded: "paid_e_transfer" },
] as const;

const stripeRequests: string[] = [];
const settlements = async (appointmentId: string) =>
  (await adminQuery(
    `select method from public.appointment_settlements where appointment_id = $1 and superseded_at is null order by recorded_at`,
    [appointmentId],
  )).rows as Array<{ method: string }>;
const appointmentStatus = async (appointmentId: string) =>
  ((await adminQuery(`select status from public.appointments where id = $1`, [appointmentId])).rows[0] as { status: string }).status;

async function openChartInNewView(page: Page, seed: PaymentSeed) {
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

async function expectTopAndBottom(page: Page) {
  const buttons = checkoutButtons(page);
  await expect(buttons.first()).toBeVisible({ timeout: T });
  expect(await buttons.count(), "Checkout at the top and at the bottom of the chart").toBeGreaterThanOrEqual(2);
  await buttons.last().scrollIntoViewIfNeeded();
  await expect(buttons.last()).toBeVisible();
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

    test(`linked visit: Checkout before and during charting finishes the visit, takes ${w.method}, keeps the unsaved block`, async ({ page }) => {
      const seed = await seedEligiblePaymentWithLogin({ label: `v11-during-${w.name}`, appointmentStatus: "confirmed", bookedService: { name: "Chart Checkout", priceCents: 12000 } });
      await enrollStudioInChartingRollout(seed.studioId);
      try {
        await openChartInNewView(page, seed);
        await test.step("before charting: Checkout shows at the top and the bottom", async () => {
          await expectTopAndBottom(page);
          expect(await appointmentStatus(seed.appointmentId)).toBe("confirmed");
        });
        await test.step("during charting: checkout from the top keeps the unsaved block", async () => {
          await typeUnsavedBlockNote(page);
          const url = page.url();
          await checkoutButtons(page).first().click();
          const draft = page.getByRole("alertdialog");
          await expect(draft).toHaveCount(1);
          await draft.getByRole("button", { name: w.method, exact: true }).click();
          await draft.getByRole("button", { name: "Finish visit", exact: true }).click();
          const modal = page.getByTestId("quick-checkout-modal");
          await expect(modal).toBeVisible({ timeout: T });
          await expect(modal.getByRole("link"), "checkout from the chart offers no way off the chart").toHaveCount(0);
          expect(await appointmentStatus(seed.appointmentId)).toBe("completed");
          await modal.getByRole("button", { name: /^Confirm payment/ }).click();
          await expect.poll(async () => (await settlements(seed.appointmentId)).map(r => r.method), { timeout: T }).toEqual([w.recorded]);
          await page.getByTestId("quick-checkout-close").click();
          await expect(modal).toHaveCount(0);
          expect(page.url()).toBe(url);
          await expect(page.getByTestId("additional-notes")).toHaveValue(NOTE);
        });
        await test.step("no second payment: Checkout is gone once the visit is settled", async () => {
          await expect(checkoutButtons(page)).toHaveCount(0, { timeout: T });
          expect(await settlements(seed.appointmentId)).toHaveLength(1);
          expect(await getSessionPaymentAttemptRows(seed.sessionId)).toHaveLength(0);
          await expect(page.getByTestId("additional-notes")).toHaveValue(NOTE);
        });
      } finally {
        await cleanupPaymentScenario(seed.studioId);
      }
    });

    test("linked visit after charting: the bottom Checkout opens one checkout and closing it keeps the unsaved block", async ({ page }) => {
      const seed = await seedEligiblePaymentWithLogin({ label: `v11-after-${w.name}`, bookedService: { name: "Chart After", priceCents: 22500 } });
      await enrollStudioInChartingRollout(seed.studioId);
      try {
        await openChartInNewView(page, seed);
        await expectTopAndBottom(page);
        await typeUnsavedBlockNote(page);
        const url = page.url();
        await checkoutButtons(page).last().click();
        const modal = page.getByTestId("quick-checkout-modal");
        await expect(modal).toBeVisible({ timeout: T });
        await expect(modal).toHaveCount(1);
        await expect(modal.getByRole("button", { name: "Stripe", exact: true })).toBeVisible({ timeout: T });
        await page.getByTestId("quick-checkout-close").click();
        await expect(modal).toHaveCount(0);
        expect(page.url()).toBe(url);
        await expect(page.getByTestId("additional-notes")).toHaveValue(NOTE);
        await expectTopAndBottom(page);
        expect(await getSessionPaymentAttemptRows(seed.sessionId)).toHaveLength(0);
        expect(await settlements(seed.appointmentId)).toHaveLength(0);
      } finally {
        await cleanupPaymentScenario(seed.studioId);
      }
    });

    test("standalone chart: no Checkout, and a plain way to the appointment", async ({ page }) => {
      const seed = await seedEligiblePaymentWithLogin({ label: `v11-solo-${w.name}`, appointmentStatus: "confirmed", bookedService: { name: "Chart Solo", priceCents: 12000 } });
      await adminQuery(`update public.sessions set appointment_id = null where id = $1`, [seed.sessionId]);
      await enrollStudioInChartingRollout(seed.studioId);
      try {
        await openChartInNewView(page, seed);
        const card = page.getByTestId("chart-checkout-unlinked");
        await card.scrollIntoViewIfNeeded();
        await expect(card).toBeVisible({ timeout: T });
        await expect(card.getByRole("heading")).toHaveText("Not linked to an appointment");
        await expect(card.getByRole("link", { name: "Open Calendar" })).toHaveAttribute("href", "/calendar");
        await expect(checkoutButtons(page)).toHaveCount(0);
      } finally {
        await cleanupPaymentScenario(seed.studioId);
      }
    });
  });
}

test("fee waiver from the chart finishes the visit and records one waiver", async ({ page }) => {
  const seed = await seedEligiblePaymentWithLogin({ label: "v11-waive", appointmentStatus: "confirmed", bookedService: { name: "Chart Waive", priceCents: 9000 } });
  await enrollStudioInChartingRollout(seed.studioId);
  try {
    await openChartInNewView(page, seed);
    await typeUnsavedBlockNote(page);
    await checkoutButtons(page).first().click();
    const draft = page.getByRole("alertdialog");
    await draft.getByRole("button", { name: "Waive fee", exact: true }).click();
    await draft.getByLabel("Reason for waiver", { exact: true }).fill("Synthetic courtesy visit");
    await draft.getByRole("button", { name: "Finish & waive fee", exact: true }).click();
    await expect.poll(async () => (await settlements(seed.appointmentId)).map(r => r.method), { timeout: T }).toEqual(["waived"]);
    expect(await appointmentStatus(seed.appointmentId)).toBe("completed");
    await expect(page.getByTestId("additional-notes")).toHaveValue(NOTE);
    await expect(checkoutButtons(page)).toHaveCount(0, { timeout: T });
  } finally {
    await cleanupPaymentScenario(seed.studioId);
  }
});

test("linked visit after charting: the bottom Checkout charges the saved card once and keeps the unsaved block", async ({ page }) => {
  const seed = await seedEligiblePaymentWithLogin({ label: "v11-card", bookedService: { name: "Chart Card", priceCents: 22500 } });
  await enrollStudioInChartingRollout(seed.studioId);
  try {
    await openChartInNewView(page, seed);
    await expectTopAndBottom(page);
    await typeUnsavedBlockNote(page);
    await checkoutButtons(page).last().click();
    const modal = page.getByTestId("quick-checkout-modal");
    await expect(modal).toBeVisible({ timeout: T });
    await expect(page.getByTestId("quick-checkout-modal")).toHaveCount(1);
    await modal.getByRole("button", { name: "Stripe", exact: true }).click();
    await modal.getByRole("button", { name: /checkout with stripe/i }).click();
    const runCharge = modal.getByRole("button", { name: /^run charge$/i });
    await expect(runCharge).toBeVisible({ timeout: T });
    const [prepared] = await getSessionPaymentAttemptRows(seed.sessionId);
    configureFakeStripeOutcome(idempotencySelectorForAttempt(prepared.id), "success");
    await runCharge.click();
    await modal.getByRole("button", { name: "Confirm Stripe charge · $225.00 CAD", exact: true }).click();
    await expect(modal.getByTestId("payment-summary-paid")).toContainText("$225.00", { timeout: 30_000 });
    await page.getByTestId("quick-checkout-close").click();
    await expect(page.getByTestId("additional-notes")).toHaveValue(NOTE);
    await expect(checkoutButtons(page)).toHaveCount(0, { timeout: T });
    const rows = await getSessionPaymentAttemptRows(seed.sessionId);
    expect(rows.map(r => r.status)).toEqual(["succeeded"]);
    expect(countEffectsForAccount(seed.connectedAccountId), "one card charge").toBe(1);
  } finally {
    await cleanupPaymentScenario(seed.studioId);
  }
});

