import { test as base, expect, type Page, type Request, type Route, type Locator } from "@playwright/test";
import { loginAsOwner } from "../e2e/helpers/flows";
import { seedEligiblePaymentWithLogin, cleanupSplitPaymentScenario, adminQuery, closePool, type PaymentSeed } from "./helpers/payment-fixture";
import { resetFakeStripeLedger, clearFakeStripeOutcome, callsForAccount, cleanupFakeStripeLedger } from "./helpers/fake-stripe-ledger-e2e";
import { openCheckout } from "./helpers/checkout-flow";

// ===========================================================================
// Split payments and partial refunds on ONE visit (HON-123 / HON-122), fake-Stripe lane.
// ===========================================================================
// A $225 visit paid as: $100 card, $50 cash, $75 bank transfer; then a $40 partial card refund. The server-action POST is intercepted the way the
// ambiguous-response spec does it (forwarded to the REAL server, then the browser-facing response is dropped), so the "connection lost after Stripe
// accepted" cases are real. Every count is read from the database and the fake Stripe ledger, never inferred from the screen.

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { TestInfo } from "@playwright/test";

/** An iPhone-sized screenshot, attached to the report and, when HONE_E2E_EVIDENCE_DIR is set, written there (a passing test keeps no attachment files). */
async function shot(page: Page, testInfo: TestInfo, name: string) {
  const body = await page.screenshot();
  await testInfo.attach(name, { body, contentType: "image/png" });
  const dir = process.env.HONE_E2E_EVIDENCE_DIR;
  if (dir) { mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, `${name}.png`), body); }
}

const test = base.extend<{ secondPage: Page }>({
  secondPage: async ({ browser, baseURL }, runTest) => {
    const other = await browser.newContext({ baseURL, viewport: { width: 1080, height: 810 } });
    try {
      await runTest(await other.newPage());
    } finally {
      await other.close();
    }
  },
});

const DEV = "$"; // money prefix in copy
const money = (c: number) => `${DEV}${(c / 100).toFixed(2)} CAD`;

let seed: PaymentSeed;
const pis = () => callsForAccount(seed.connectedAccountId).filter((c) => c.method === "pi_create");
const refundsAtStripe = () => callsForAccount(seed.connectedAccountId).filter((c) => c.method === "refund_create");
const attempts = async () => (await adminQuery(`select id, status, amount_cents, submission_id from public.payment_charge_attempts where appointment_id = $1 and charge_reason = 'session_payment' order by created_at`, [seed.appointmentId])).rows as { id: string; status: string; amount_cents: number; submission_id: string | null }[];
const externals = async () => (await adminQuery(`select method, amount_cents, state from public.visit_external_payments where appointment_id = $1 order by recorded_at`, [seed.appointmentId])).rows as { method: string; amount_cents: number; state: string }[];
const refunds = async () => (await adminQuery(`select amount_cents, kind, status from public.payment_refunds where appointment_id = $1 and legacy = false order by requested_at`, [seed.appointmentId])).rows as { amount_cents: number; kind: string; status: string }[];

test.beforeEach(async () => {
  resetFakeStripeLedger();
  clearFakeStripeOutcome();
  seed = await seedEligiblePaymentWithLogin({ label: "split", bookedService: { name: "Split Payment Service", priceCents: 22500 } });
  // The fake mail transport accepts `success+` addresses; the automatic receipt then sends once per succeeded card payment.
  await adminQuery(`update public.clients set email = $2 where id = $1`, [seed.clientId, `success+split-${seed.scenario.runId}@harness.local`]);
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'`);
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing`, [seed.studioId]);
});
test.afterEach(async () => {
  try { await cleanupSplitPaymentScenario(seed.studioId); } finally { cleanupFakeStripeLedger(); }
});
test.afterAll(async () => { await closePool(); });

// Sam, 28 Nov 2026: Still to collect counts REAL money only, so a Stripe TEST card no longer "pays" a visit. The fake-Stripe lane can only make TEST cards; where a spec needs a card to stand for real
// money it marks the succeeded attempts live in the database (never before a refund: a test payment is refunded in its own mode) and reopens the panel.
const markCardsLive = () => adminQuery(`update public.payment_charge_attempts set stripe_livemode = true where appointment_id = $1 and status = 'succeeded'`, [seed.appointmentId]);
async function reopenPanel(page: Page): Promise<Locator> {
  await page.goto("/dashboard");
  const modal = await openCheckout(page);
  return modal.getByTestId("split-visit-payments");
}
async function openSplit(page: Page): Promise<Locator> {
  await loginAsOwner(page, seed);
  await page.goto("/dashboard");
  const modal = await openCheckout(page);
  await modal.getByRole("button", { name: "Split this payment", exact: true }).click();
  const panel = modal.getByTestId("split-visit-payments");
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("split-collectable")).toHaveText(money(22500));
  return panel;
}
const pick = (panel: Locator, label: string) => panel.getByText(label, { exact: true }).first().click();
const amount = (panel: Locator, v: string) => panel.getByLabel(/^Amount \(CAD\)/).fill(v);

/** Drop the browser-facing response of server-action POSTs. `passFirst` lets that many through untouched; the next one reaches the REAL server and is then dropped; everything after is dropped unsent. */
async function loseResponses(page: Page, passFirst: number) {
  let seen = 0;
  const handler = async (route: Route) => {
    const req = route.request();
    if (!(req.method() === "POST" && req.headers()["next-action"])) return route.continue();
    seen += 1;
    if (seen <= passFirst) return route.continue();
    if (seen === passFirst + 1) {
      const res = await route.fetch();
      await res.body().catch(() => {});
    }
    await route.abort("failed").catch(() => {});
  };
  await page.route("**/dashboard**", handler);
  return async () => { await page.unroute("**/dashboard**", handler); };
}

test("the $225 example: lost response after Stripe accepts, then cash once, transfer reserved, both click orders, void, one $75 charge", async ({ page, secondPage: page2 }, testInfo) => {
  let panel = await openSplit(page);

  // ---- $100 by card; Stripe accepts but the browser never hears.
  await amount(panel, "100.00");
  expect(pis()).toHaveLength(0);
  const restore = await loseResponses(page, 1); // prepare passes; the run reaches Stripe and its answer is lost
  await panel.getByRole("button", { name: `Charge card ${money(10000)}`, exact: true }).click();
  const checking = panel.getByTestId("split-checking");
  await expect(checking).toBeVisible({ timeout: 30_000 });
  await expect(checking.getByText("Checking payment status", { exact: true })).toBeVisible();
  // No charge control while the outcome is unknown, and no second charge.
  await expect(panel.getByRole("button", { name: /^Charge card/ })).toHaveCount(0);
  expect(pis()).toHaveLength(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, testInfo, "checking-payment-status-iphone-390x844");
  await page.setViewportSize({ width: 1080, height: 810 });

  // ---- Reconnect: the same attempt is re-asked, never recharged.
  await restore();
  await expect(checking).toHaveCount(0, { timeout: 40_000 });
  expect((await attempts()).map((a) => [a.status, a.amount_cents])).toEqual([["succeeded", 10000]]);
  // CHANGED (Sam, 28 Nov 2026): the card is a TEST payment, so Still to collect stays $225 (was $125); from here the card stands for a real one, so the rest of the example reads as before.
  await expect(panel.getByTestId("split-collectable")).toHaveText(money(22500));
  await markCardsLive();
  panel = await reopenPanel(page);
  await expect(panel.getByTestId("split-collectable")).toHaveText(money(12500));
  expect(pis()).toHaveLength(1);

  // ONE receipt for the $100 payment (automatic), and asking again cannot send a second.
  const receipts = async () => Number((await adminQuery(`select count(*)::int as n from public.payment_charge_attempts where appointment_id = $1 and receipt_sent_at is not null`, [seed.appointmentId])).rows[0].n);
  await expect.poll(receipts, { timeout: 30_000 }).toBe(1);
  const again = panel.getByRole("button", { name: `Send receipt for ${money(10000)} card payment` });
  if (await again.count()) await again.click();
  expect(await receipts()).toBe(1);

  // ---- $50 cash, once: a double submit is one row.
  await pick(panel, "Cash");
  await amount(panel, "50.00");
  const cashBtn = panel.getByRole("button", { name: `Record cash received ${money(5000)}`, exact: true });
  await cashBtn.dblclick();
  await expect(panel.getByTestId("split-collectable")).toHaveText(money(7500));
  expect((await externals()).filter((e) => e.method === "paid_cash")).toHaveLength(1);

  // ---- A stale second tab opened BEFORE the transfer is recorded (it still offers the $75 card).
  await loginAsOwner(page2, seed);
  await page2.goto("/dashboard");
  const modal2 = await openCheckout(page2);
  const panel2 = modal2.getByTestId("split-visit-payments");
  await expect(panel2.getByTestId("split-collectable")).toHaveText(money(7500));

  // ---- $75 transfer: stays owed, and RESERVED, until confirmed.
  await pick(panel, "E-transfer");
  await amount(panel, "75.00");
  await panel.getByRole("button", { name: `Record transfer ${money(7500)}`, exact: true }).click();
  await expect(panel.getByTestId("split-pending-transfer")).toBeVisible();
  expect((await externals()).filter((e) => e.state === "pending_confirmation")).toHaveLength(1);

  // ---- CLICK ORDER 1: the card click arrives after the transfer was recorded. Zero Stripe attempts.
  const piBefore = pis().length;
  const attemptsBefore = (await attempts()).length;
  await pick(panel2, "Card");
  await amount(panel2, "75.00");
  await panel2.getByRole("button", { name: `Charge card ${money(7500)}`, exact: true }).click();
  await expect(panel2.getByTestId("split-note")).toContainText("This amount is reserved for a pending transfer.");
  expect(pis()).toHaveLength(piBefore);
  expect(await attempts()).toHaveLength(attemptsBefore); // no payment_charge_attempts row either
  expect(callsForAccount(seed.connectedAccountId).length).toBe(piBefore);

  // ---- Void releases it; then ONE $75 card charge is allowed.
  await panel.getByRole("button", { name: "Cancel this transfer" }).click();
  await panel.getByLabel("Reason for cancelling the transfer").fill("Client paid by card instead");
  await panel.getByRole("button", { name: `Cancel ${money(7500)} transfer and release the amount`, exact: true }).click();
  await expect(panel.getByTestId("split-collectable")).toHaveText(money(7500));
  await pick(panel, "Card");
  await amount(panel, "75.00");
  await panel.getByRole("button", { name: `Charge card ${money(7500)}`, exact: true }).click();
  await expect.poll(async () => (await attempts()).map((a) => a.status), { timeout: 30_000 }).toEqual(["succeeded", "succeeded"]);
  await markCardsLive(); // CHANGED (Sam, 28 Nov 2026): the second card is a test payment too; it must stand for real money for the visit to read Paid
  await page.goto("/dashboard");
  await expect(page.getByTestId("appointment-payment-paid")).toBeVisible(); // $100 + $50 cash + $75 card = $225: now Paid
  expect(pis()).toHaveLength(2); // $100 and $75: no duplicate anywhere
  await expect.poll(receipts, { timeout: 30_000 }).toBe(2); // one receipt per card payment
  expect(callsForAccount(seed.connectedAccountId).filter((c) => c.replay)).toHaveLength(0);
});

test("a transfer confirmed settles the bill and nothing is charged", async ({ page }) => {
  const panel = await openSplit(page);
  await pick(panel, "E-transfer");
  await amount(panel, "225.00");
  await panel.getByRole("button", { name: `Record transfer ${money(22500)}`, exact: true }).click();
  await expect(panel.getByTestId("split-pending-transfer")).toBeVisible();
  // Reserved in full: still owed, and no way to charge a card for it.
  await expect(panel.getByRole("button", { name: /^Charge card/ })).toHaveCount(0);
  await panel.getByRole("button", { name: `Confirm ${money(22500)} transfer received`, exact: true }).click();
  // Fully paid: the visit leaves Checkout, so read the outcome from the database and the reloaded roster, not from a modal that closes.
  await expect.poll(async () => (await externals()).map((e) => e.state), { timeout: 30_000 }).toEqual(["confirmed"]);
  await page.goto("/dashboard");
  await expect(page.getByTestId("appointment-payment-paid")).toBeVisible();
  await expect(page.getByRole("button", { name: "Checkout", exact: true })).toHaveCount(0); // no charge button, but a way back in to manage the paid visit
  await expect(page.getByRole("button", { name: "Manage payments", exact: true })).toHaveCount(1);
  expect(pis()).toHaveLength(0);
  expect(await attempts()).toHaveLength(0);

  // A billed visit on a phone: the badge and "Manage payments" sit inside the dashboard row's checkout wrapper and must stay seen and tappable there.
  const viewport = { width: 375, height: 667 };
  await page.setViewportSize(viewport);
  await page.goto("/dashboard");
  const wrapper = page.getByTestId("today-row-actions").getByTestId("today-row-checkout");
  await expect(wrapper, "the checkout wrapper holds the billed entry").toHaveCount(1);
  for (const [label, control] of [
    ["the Paid badge", wrapper.getByTestId("appointment-payment-paid")],
    ["Manage payments", wrapper.getByRole("button", { name: "Manage payments", exact: true })],
  ] as const) {
    await expect(control, `${label} is visible inside the wrapper`).toBeVisible();
    await control.scrollIntoViewIfNeeded();
    const box = (await control.boundingBox())!;
    expect(box.x, `${label}: not off the left edge`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `${label}: not past the right edge`).toBeLessThanOrEqual(viewport.width);
    expect(box.y, `${label}: not above the viewport`).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height, `${label}: not below the viewport`).toBeLessThanOrEqual(viewport.height);
    // "Inside the wrapper" is the box, not only the DOM nesting: a clipped or overflowing control would sit outside it, left or right.
    const wrapperBox = (await wrapper.boundingBox())!;
    expect(box.x, `${label}: not left of the wrapper`).toBeGreaterThanOrEqual(wrapperBox.x - 0.5);
    expect(box.x + box.width, `${label}: not right of the wrapper`).toBeLessThanOrEqual(wrapperBox.x + wrapperBox.width + 0.5);
  }
  const manageBox = (await wrapper.getByRole("button", { name: "Manage payments", exact: true }).boundingBox())!;
  expect(manageBox.height, "Manage payments is at least 44px tall").toBeGreaterThanOrEqual(44);
  expect(manageBox.width, "Manage payments is at least 44px wide").toBeGreaterThanOrEqual(44);
  // Tappable means not covered: at the centre AND 4px inside each corner, the element hit must be the button (or inside it). A partial overlay over one corner still covers part of the tap target.
  // On failure the report names only the covering element's tag and test id, never its markup, so nothing from the page reaches the CI log.
  const manage = wrapper.getByRole("button", { name: "Manage payments", exact: true });
  const hits = await manage.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const inset = 4;
    const points: [string, number, number][] = [
      ["centre", r.x + r.width / 2, r.y + r.height / 2],
      ["top-left", r.x + inset, r.y + inset],
      ["top-right", r.right - inset, r.y + inset],
      ["bottom-left", r.x + inset, r.bottom - inset],
      ["bottom-right", r.right - inset, r.bottom - inset],
    ];
    return points.map(([where, x, y]) => {
      const top = document.elementFromPoint(x, y);
      const own = top === el || (top !== null && el.contains(top));
      return `${where}: ${own ? "button" : top ? `${top.tagName.toLowerCase()}[${top.getAttribute("data-testid") ?? ""}]` : "nothing"}`;
    });
  });
  expect(hits, "Manage payments is not covered: it receives the tap at its centre and 4px inside each corner").toEqual([
    "centre: button", "top-left: button", "top-right: button", "bottom-left: button", "bottom-right: button",
  ]);
});

test("a $40 partial refund with a lost response: ONE refund at Stripe, $60 still refundable", async ({ page }, testInfo) => {
  const panel = await openSplit(page);
  await amount(panel, "100.00");
  await panel.getByRole("button", { name: `Charge card ${money(10000)}`, exact: true }).click();
  // CHANGED (Sam, 28 Nov 2026): a TEST card payment does not reduce Still to collect: it stays $225 (was $125). The refund is made in the payment's own (test) mode, so the card is not marked live here.
  await expect.poll(async () => (await attempts()).map((a) => a.status), { timeout: 30_000 }).toEqual(["succeeded"]);
  await expect(panel.getByTestId("split-collectable")).toHaveText(money(22500), { timeout: 30_000 });
  expect(pis()).toHaveLength(1);

  await panel.getByRole("button", { name: "Refund or reduce a payment" }).click();
  const form = panel.getByTestId("split-refund-form");
  await expect(form.getByRole("combobox")).toContainText(`up to ${money(10000)} refundable`);
  await form.getByLabel("Refund amount").fill("40.00");
  await form.getByLabel("Reason").fill("Client unhappy with part of the visit");
  const restore = await loseResponses(page, 0); // the refund reaches Stripe; the answer is lost
  await form.getByRole("button", { name: `Record ${money(4000)} refund`, exact: true }).click();
  await expect(panel.getByTestId("split-note")).toContainText("Checking refund status", { timeout: 30_000 });
  expect(refundsAtStripe()).toHaveLength(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, testInfo, "checking-refund-status-iphone-390x844");
  await page.setViewportSize({ width: 1080, height: 810 });
  await restore();

  // Retry with the same details: still ONE refund, in Stripe and in Hone.
  await form.getByLabel("Refund amount").fill("40.00");
  await form.getByLabel("Reason").fill("Client unhappy with part of the visit");
  await form.getByRole("button", { name: `Record ${money(4000)} refund`, exact: true }).click();
  await page.reload();
  const modal = await openCheckout(page);
  const panel2 = modal.getByTestId("split-visit-payments");
  // PRODUCT RULE (Sam, 27 Nov 2026): returning money does not reopen a balance. CHANGED (Sam, 28 Nov 2026): the card is a TEST payment, so Still to collect is the full $225 (was $125).
  await expect(panel2.getByTestId("split-collectable")).toHaveText(money(22500));
  await panel2.getByRole("button", { name: "Refund or reduce a payment" }).click();
  await expect(panel2.getByRole("combobox")).toContainText(`up to ${money(6000)} refundable`);
  expect(refundsAtStripe()).toHaveLength(1);
  expect(refundsAtStripe()[0].amountCents).toBe(4000);
  expect((await refunds()).map((r) => [r.amount_cents, r.status])).toEqual([[4000, "succeeded"]]);
});

async function twoTabsWith75Left(page: Page, pageB: Page) {
  const panel = await openSplit(page);
  await amount(panel, "150.00");
  await panel.getByRole("button", { name: `Charge card ${money(15000)}`, exact: true }).click();
  await expect.poll(async () => (await attempts()).map((a) => a.status), { timeout: 30_000 }).toEqual(["succeeded"]);
  await markCardsLive(); // CHANGED (Sam, 28 Nov 2026): the $150 card stands for real money (a test card would leave $225 to collect)
  await page.goto("/dashboard");
  const modalA = await openCheckout(page);
  const panelA = modalA.getByTestId("split-visit-payments");
  await expect(panelA.getByTestId("split-collectable")).toHaveText(money(7500));

  await loginAsOwner(pageB, seed);
  await pageB.goto("/dashboard");
  const panelB = (await openCheckout(pageB)).getByTestId("split-visit-payments");
  await expect(panelB.getByTestId("split-collectable")).toHaveText(money(7500));
  return { panelA, panelB };
}

/** Pause just this visit's $75 submission. Read the answer on that same request, even if another dashboard action finishes first. */
async function holdPaymentSubmission(page: Page, method: "card" | "paid_e_transfer") {
  let target: Request | undefined;
  const gate = Promise.withResolvers<boolean>();
  const handler = async (route: Route) => {
    const req = route.request();
    if (target || req.method() !== "POST" || !req.headers()["next-action"]) return route.continue();
    const body = req.postData() ?? "";
    const fields = [seed.appointmentId, "appointment_id", "amount_dollars", "75.00", "submission_id",
      method === "card" ? "expected_currency" : "paid_e_transfer"];
    if (!fields.every((field) => body.includes(field))) return route.continue();
    target = req;
    if (await gate.promise) await route.continue();
    else await route.abort();
  };
  await page.route("**/dashboard**", handler);
  const submitted = expect.poll(() => !!target, { timeout: 30_000 }).toBe(true);
  const answered = submitted.then(async () => {
    const response = await target?.response();
    if (!response) throw new Error("Missing response to payment submission");
    return response;
  });
  // A click can fail before the test starts awaiting the answer.
  void answered.catch(() => undefined);
  return {
    submitted, answered, release: () => gate.resolve(true),
    cancel: async () => { gate.resolve(false); await page.unroute("**/dashboard**", handler); },
  };
}

const stillOwedInReality = async () => Number((await adminQuery(`select outstanding_cents from public.visit_payment_position($1, $2)`, [seed.studioId, seed.appointmentId])).rows[0].outstanding_cents);
const RESERVED = /reserved for a pending transfer/;

test("click order 2: a card for the last $75, sent from a second tab, is refused before Stripe once a transfer holds the $75", async ({ page, secondPage: pageB }) => {
  const { panelA, panelB } = await twoTabsWith75Left(page, pageB);
  await pick(panelA, "E-transfer");
  await amount(panelA, "75.00");
  await pick(panelB, "Card");
  await amount(panelB, "75.00");
  const piBefore = pis().length;
  const card = await holdPaymentSubmission(pageB, "card");
  try {
    await panelB.getByRole("button", { name: `Charge card ${money(7500)}`, exact: true }).click();
    await card.submitted;
    await panelA.getByRole("button", { name: `Record transfer ${money(7500)}`, exact: true }).click();
    await expect(panelA.getByTestId("split-pending-transfer")).toBeVisible({ timeout: 30_000 });
    card.release();
    expect((await card.answered).status()).toBe(200);
    await expect(panelB.getByTestId("split-note")).toContainText(RESERVED, { timeout: 30_000 });
    expect(await externals()).toEqual([{ method: "paid_e_transfer", amount_cents: 7500, state: "pending_confirmation" }]);
    expect((await attempts()).map((a) => [a.amount_cents, a.status])).toEqual([[15000, "succeeded"]]);
    expect(pis()).toHaveLength(piBefore);
    expect(await stillOwedInReality()).toBe(0);
  } finally {
    await card.cancel();
  }
});

test("two transfers for the same $75 submitted at the same moment: both are answered, one is recorded, the other is refused", async ({ page, secondPage: pageB }) => {
  const { panelA, panelB } = await twoTabsWith75Left(page, pageB);
  for (const panel of [panelA, panelB]) { await pick(panel, "E-transfer"); await amount(panel, "75.00"); }
  const piBefore = pis().length;
  const first = await holdPaymentSubmission(page, "paid_e_transfer");
  const held = [first];
  try {
    held.push(await holdPaymentSubmission(pageB, "paid_e_transfer"));
    await Promise.all([panelA, panelB].map((panel) => panel.getByRole("button", { name: `Record transfer ${money(7500)}`, exact: true }).click()));
    await Promise.all(held.map((h) => h.submitted));
    expect(await externals()).toEqual([]);
    for (const h of held) h.release();
    for (const h of held) expect((await h.answered).status()).toBe(200);
    const notes = await Promise.all([panelA, panelB].map(async (panel) => {
      const note = panel.getByTestId("split-note");
      await expect(note).toContainText(/Payment recorded\.|reserved for a pending transfer/, { timeout: 30_000 });
      return note.innerText();
    }));
    expect(notes.filter((note) => RESERVED.test(note))).toHaveLength(1);
    expect(notes.filter((note) => note === "Payment recorded.")).toHaveLength(1);
    expect(await externals()).toEqual([{ method: "paid_e_transfer", amount_cents: 7500, state: "pending_confirmation" }]);
    expect((await attempts()).map((a) => [a.amount_cents, a.status])).toEqual([[15000, "succeeded"]]);
    expect(pis()).toHaveLength(piBefore);
    expect(await stillOwedInReality()).toBe(0);
  } finally {
    await Promise.all(held.map((h) => h.cancel()));
  }
});

test("a transfer and a card submitted together for the same $75 leave only one real reservation", async ({ page, secondPage: pageB }) => {
  const { panelA, panelB } = await twoTabsWith75Left(page, pageB);
  await pick(panelA, "E-transfer");
  await amount(panelA, "75.00");
  await pick(panelB, "Card");
  await amount(panelB, "75.00");
  const piBefore = pis().length;
  const transfer = await holdPaymentSubmission(page, "paid_e_transfer");
  const held = [transfer];
  try {
    const card = await holdPaymentSubmission(pageB, "card");
    held.push(card);
    await Promise.all([
      panelA.getByRole("button", { name: `Record transfer ${money(7500)}`, exact: true }).click(),
      panelB.getByRole("button", { name: `Charge card ${money(7500)}`, exact: true }).click(),
    ]);
    await Promise.all([transfer.submitted, card.submitted]);
    expect(await externals()).toEqual([]);
    expect(await stillOwedInReality()).toBe(7500);
    for (const h of held) h.release();
    for (const h of held) expect((await h.answered).status()).toBe(200);
    await expect(panelA.getByTestId("split-note")).toHaveText("Payment recorded.", { timeout: 30_000 });
    const answer = panelB.getByTestId("split-note");
    await expect(answer).toContainText(/Card payment received\.|reserved for a pending transfer/, { timeout: 30_000 });
    // The fake lane creates only TEST cards. If that submitted first, it cannot displace
    // real money. The two PostgreSQL contention tests cover both live-mode orderings.
    const rejected = RESERVED.test(await answer.innerText());
    const cards = await adminQuery(
      `select amount_cents, status, stripe_livemode from public.payment_charge_attempts
       where appointment_id = $1 and charge_reason = 'session_payment' order by created_at`, [seed.appointmentId],
    );
    expect(cards.rows).toEqual([
      { amount_cents: 15000, status: "succeeded", stripe_livemode: true },
      ...(rejected ? [] : [{ amount_cents: 7500, status: "succeeded", stripe_livemode: false }]),
    ]);
    expect(pis()).toHaveLength(piBefore + (rejected ? 0 : 1));
    expect(await externals()).toEqual([{ method: "paid_e_transfer", amount_cents: 7500, state: "pending_confirmation" }]);
    expect(await stillOwedInReality()).toBe(0);
  } finally {
    await Promise.all(held.map((h) => h.cancel()));
  }
});

// HON-206 slice 2: a $225 card charge refunded in full, then a new $60 charge on the same visit. The new charge is a NEW attempt on the bill; the
// refunded row is never moved back, and the visit history reads charged, refunded, charged again.
test("charge again after a full refund: a new $60 attempt, the refunded $225 row untouched, history in order", async ({ page }, testInfo) => {
  await loginAsOwner(page, seed);
  await page.goto("/dashboard");
  let modal = await openCheckout(page);
  await expect(modal.getByTestId("charge-again-offer")).toHaveCount(0);
  await modal.getByPlaceholder(/note explaining the session payment/i).fill("E2E charge-again first payment");
  await modal.getByRole("button", { name: /review card charge/i }).click();
  await modal.getByRole("button", { name: /^run charge$/i }).click();
  await modal.getByRole("button", { name: `Confirm card charge · ${money(22500)}`, exact: true }).click();
  await expect.poll(async () => (await attempts()).map((a) => a.status), { timeout: 30_000 }).toEqual(["succeeded"]);
  const [first] = await attempts();
  const firstRow = async () => (await adminQuery(`select to_jsonb(a) - 'updated_at' as r from public.payment_charge_attempts a where id = $1`, [first.id])).rows[0].r;
  // The automatic receipt is claimed after the charge commits and is skipped once refund activity exists, so it must land before the refund.
  await expect.poll(async () => (await firstRow()).receipt_status, { timeout: 30_000 }).toBe("sent");
  // The fake lane cannot answer a legacy full refund with the charge's currency, so Hone's own refund outcome is written as 0240's action_response branch writes it.
  await adminQuery(
    `update public.payment_charge_attempts set stripe_refund_id = $2, stripe_refund_status = 'succeeded', refund_status = 'succeeded',
       refund_amount_cents = amount_cents, refunded_at = now() where id = $1`,
    [first.id, `re_test_charge_again_${seed.scenario.runId}`],
  );
  const before = await firstRow();
  expect(before).toMatchObject({ status: "succeeded", refund_status: "succeeded", refund_amount_cents: 22500, visit_bill_id: null });

  await page.goto("/dashboard");
  modal = await openCheckout(page);
  const offer = modal.getByTestId("charge-again-offer");
  await expect(offer).toBeVisible();
  await expect(modal.getByTestId("split-offer")).toHaveCount(0);
  await offer.getByTestId("checkout-final-fee").fill("60.00");
  await offer.getByTestId("checkout-fee-reason").fill("Session ran short");
  await offer.getByRole("button", { name: "Charge again", exact: true }).click();
  const panel = modal.getByTestId("split-visit-payments");
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("split-balance")).toContainText(`Bill total${money(6000)}`);
  await amount(panel, "60.00");
  await panel.getByRole("button", { name: `Charge card ${money(6000)}`, exact: true }).click();
  await expect.poll(async () => (await attempts()).map((a) => [a.amount_cents, a.status]), { timeout: 30_000 }).toEqual([[22500, "succeeded"], [6000, "succeeded"]]);

  const rows = (await adminQuery(`select id, visit_bill_id, stripe_idempotency_key from public.payment_charge_attempts where appointment_id = $1 and charge_reason = 'session_payment' order by created_at`, [seed.appointmentId])).rows;
  expect(rows[1].visit_bill_id).not.toBeNull();
  expect(rows[1].stripe_idempotency_key).not.toBe(rows[0].stripe_idempotency_key);
  expect(await firstRow()).toEqual(before);
  expect(pis()).toHaveLength(2);
  expect(refundsAtStripe()).toHaveLength(0);

  await page.reload();
  modal = await openCheckout(page);
  const history = modal.getByTestId("split-history").getByRole("listitem");
  await expect(history).toHaveCount(3);
  await expect(history.nth(0)).toContainText("Earlier card payment (outside this bill)");
  await expect(history.nth(0)).toContainText(money(22500));
  await expect(history.nth(1)).toContainText("Earlier card payment refunded (outside this bill)");
  await expect(history.nth(1)).toContainText(`−${money(22500)}`);
  await expect(history.nth(2)).toContainText(/Card|Test payment/);
  await expect(history.nth(2)).toContainText(money(6000));
  await shot(page, testInfo, "charge-again-history");
});
