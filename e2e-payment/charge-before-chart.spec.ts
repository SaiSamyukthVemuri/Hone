import { test, expect } from "@playwright/test";
import { loginAsOwner } from "../e2e/helpers/flows";
import { markResendLedger, readResendLedger } from "../e2e/helpers/resend-ledger";
import { captureActionPosts, replayAction } from "./helpers/action-replay";
import {
  seedClassicPaymentWithLogin,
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
  countInvocationsForAccount,
  cleanupFakeStripeLedger,
} from "./helpers/fake-stripe-ledger-e2e";
import { modalOf, prepareInModal } from "./helpers/checkout-flow";
import { showFinishedVisits } from "../e2e/helpers/today-row";

// HON-11. The practitioner charges the client's saved card from Dashboard checkout BEFORE writing the chart, then charts
// after the client leaves. The card on file was saved months ago. Checkout opens the visit's chart (empty, still open) so
// the existing session payment path runs; charting later reopens that same chart.
// Fake Stripe and fake mail only: nothing can charge a real card or send a real message.

let seed: PaymentSeed;

const linkedCharts = async () => (await adminQuery(
  `select id, ended_at from public.sessions where appointment_id = $1 and deleted_at is null`, [seed.appointmentId],
)).rows as Array<{ id: string; ended_at: string | null }>;
const attempts = async () => (await adminQuery(
  `select id, session_id, status, receipt_status from public.payment_charge_attempts where appointment_id = $1`, [seed.appointmentId],
)).rows as Array<{ id: string; session_id: string; status: string; receipt_status: string | null }>;
const blocks = async (sessionId: string) => (await adminQuery(
  `select count(*)::int n from public.session_blocks where session_id = $1`, [sessionId],
)).rows[0].n as number;

test.beforeAll(async () => {
  resetFakeStripeLedger();
  clearFakeStripeOutcome();
  seed = await seedClassicPaymentWithLogin({
    label: "charge-before-chart", appointmentStatus: "confirmed", bookedService: { name: "Charge Before Chart", priceCents: 22500 },
  });
  // Uncharted visit: the fixture's chart is set aside. The saved card is an OLD one (saved months before this visit).
  await adminQuery(`update public.sessions set deleted_at = now() where id = $1`, [seed.sessionId]);
  await adminQuery(
    `update public.client_payment_methods set created_at = now() - interval '200 days' where studio_id = $1 and client_id = $2`,
    [seed.studioId, seed.clientId],
  );
  // The card was saved before #1821: its binding carries no recorded platform.
  const platforms = (await adminQuery(
    `select stripe_platform from public.studio_payment_settings where studio_id = $1 and stripe_account_id is not null`, [seed.studioId],
  )).rows as Array<{ stripe_platform: string | null }>;
  expect(platforms.length).toBeGreaterThan(0);
  for (const row of platforms) expect(row.stripe_platform).toBeNull();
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

test("an old saved card is charged from Dashboard checkout before charting: one chart, one charge, one payment, one receipt, and charting later reopens that chart", async ({ page }) => {
  const email = `success+charge-before-chart-${seed.scenario.runId}@harness.local`;
  await adminQuery(`update public.clients set email = $2 where id = $1`, [seed.clientId, email]);
  expect(await linkedCharts()).toEqual([]);
  const mailStart = markResendLedger();
  const posts = captureActionPosts(page);

  await loginAsOwner(page, seed);
  await page.goto("/dashboard");
  const row = page.locator(`#appointment-${seed.appointmentId}`);
  await row.getByRole("button", { name: "Checkout", exact: true }).click();
  const finish = page.getByRole("alertdialog");
  await expect(finish.locator('[data-testid="settlement-open-stripe"]')).toBeEnabled();
  await expect(finish.locator('[data-testid="settlement-open-stripe"]')).toHaveAttribute("aria-pressed", "true");
  await expect(finish).not.toContainText("treatment chart");
  await finish.getByRole("button", { name: "Continue to card · $225.00 CAD", exact: true }).click();

  // The review opened the visit's one chart; the existing payment form follows.
  const modal = modalOf(page);
  await expect(modal.getByRole("button", { name: /review card charge/i })).toBeVisible({ timeout: 30_000 });
  const charts = await linkedCharts();
  expect(charts).toHaveLength(1);
  expect(charts[0].ended_at).toBeNull();
  const chartId = charts[0].id;

  await prepareInModal(modal);
  const prepared = await attempts();
  expect(prepared).toHaveLength(1);
  expect(prepared[0].session_id).toBe(chartId);
  configureFakeStripeOutcome(idempotencySelectorForAttempt(prepared[0].id), "success");
  await modal.getByRole("button", { name: /^run charge$/i }).click();
  await modal.getByRole("button", { name: "Confirm card charge · $225.00 CAD", exact: true }).click();
  await expect(
    modal.getByTestId("payment-summary-paid").or(page.getByTestId("appointment-payment-paid")).first(),
  ).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await attempts())[0]?.receipt_status ?? null, { timeout: 15_000 }).toBe("sent");

  // Retry: replay the owner's own confirmation, as on a lost response. Same PaymentIntent, nothing new.
  const confirmation = posts.find(({ body }) => body.includes("confirm_charge") && body.includes(prepared[0].id));
  expect(confirmation, "the dashboard submitted the final charge").toBeDefined();
  const retry = await replayAction(page.request, confirmation!);
  expect(retry.ok()).toBe(true);
  const effects = effectsForAccount(seed.connectedAccountId);
  expect(effects).toHaveLength(1);
  expect(await retry.text()).toContain(`"stripePaymentIntentId":"${effects[0].resultId}"`);
  await page.goto("/dashboard");

  expect(callsForAccount(seed.connectedAccountId).map((c) => c.method)).toEqual(["pi_create"]);
  expect(countInvocationsForAccount(seed.connectedAccountId)).toBe(1);
  expect(effects[0].idempotencyKey).toBe(idempotencySelectorForAttempt(prepared[0].id));
  const paid = await attempts();
  expect(paid.map((a) => [a.status, a.receipt_status])).toEqual([["succeeded", "sent"]]);
  await page.waitForTimeout(2_000);
  expect(readResendLedger(mailStart, { to: email }).map((m) => m.mode)).toEqual(["success"]);
  expect((await adminQuery(`select status from public.appointments where id = $1`, [seed.appointmentId])).rows).toEqual([{ status: "completed" }]);

  // Paid, still not charted: the Dashboard row says so, and the chart is empty and open.
  await expect(page.locator(`#appointment-${seed.appointmentId}`)).toContainText("Charting needed");
  expect(await blocks(chartId)).toBe(0);
  expect((await linkedCharts())[0].ended_at).toBeNull();

  // Charting later, from the appointment's chart link: the same chart reopens, no second one is started.
  await page.goto(`/clients/${seed.clientId}/sessions/new?appointment_id=${seed.appointmentId}`);
  await expect(page).toHaveURL(new RegExp(`/clients/${seed.clientId}/sessions/${chartId}$`));
  expect((await linkedCharts()).map((c) => c.id)).toEqual([chartId]);
  expect((await attempts()).map((a) => a.session_id)).toEqual([chartId]);
  // The reopened chart is this client's first session, so the next visit's chart and its booking email both say session 2.
  await expect(page.getByText(/(First electrolysis session|Electrolysis session 1) for /)).toBeVisible();
  // One treatment-history entry for the visit: the client has exactly one live chart.
  expect((await adminQuery(
    `select count(*)::int n from public.sessions where studio_id = $1 and client_id = $2 and deleted_at is null`, [seed.studioId, seed.clientId],
  )).rows[0].n).toBe(1);

  // Treatment is documented later on the reopened chart: it is stored on that same chart, the payment is untouched, and
  // the Dashboard stops asking for charting.
  await adminQuery(
    `insert into public.session_blocks (id, studio_id, session_id, sort_order, mode, energy_level, primary_area) values (gen_random_uuid(), $1, $2, 1, 'thermo', 7, 'Upper lip')`,
    [seed.studioId, chartId],
  );
  await page.goto(`/clients/${seed.clientId}/sessions/new?appointment_id=${seed.appointmentId}`);
  await expect(page).toHaveURL(new RegExp(`/clients/${seed.clientId}/sessions/${chartId}$`));
  expect(await blocks(chartId)).toBe(1);
  expect((await attempts()).map((a) => [a.session_id, a.status])).toEqual([[chartId, "succeeded"]]);
  await page.goto("/dashboard");
  await showFinishedVisits(page);
  await expect(page.locator(`#appointment-${seed.appointmentId}`)).not.toContainText("Charting needed");
});
