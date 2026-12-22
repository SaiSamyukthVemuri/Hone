import { createHash, randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { test, expect, type Browser, type Page, type Request } from "@playwright/test";
import { E2E_APP_ORIGIN } from "../e2e/helpers/local-env";
import { loginAsOwner } from "../e2e/helpers/flows";
import { enrollStudioInChartingRollout, seedE2eDashboardClient } from "../e2e/helpers/seed";
import { seedEligiblePaymentWithLogin, cleanupPaymentScenario, adminQuery, closePool, type PaymentSeed } from "./helpers/payment-fixture";
import { resetFakeStripeLedger, clearFakeStripeOutcome, cleanupFakeStripeLedger } from "./helpers/fake-stripe-ledger-e2e";

// A visit paid through the chart's Checkout dialog gets a receipt the owner and that client's portal both open, with the same number.

const T = 20_000;
const SHOTS = process.env.HONE_RECEIPT_SHOTS;
const WIDTHS = [
  { name: "desktop", width: 1440, height: 900, method: "Cash", recorded: "paid_cash" },
  { name: "ipad", width: 810, height: 1080, method: "E-transfer", recorded: "paid_e_transfer" },
  { name: "phone", width: 390, height: 844, method: "Cash", recorded: "paid_cash" },
] as const;

const stripeRequests: string[] = [];
const rows = (page: Page) => page.getByTestId("payment-receipt-rows");
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/checkout-${name}.png`, fullPage: true });
};
async function receiptNumber(page: Page): Promise<string> {
  const value = (await rows(page).locator("dt", { hasText: "Receipt number:" }).locator("+ dd").textContent())?.trim() ?? "";
  expect(value).toMatch(/^\d{6}$/);
  return value;
}
const settlementMethods = async (appointmentId: string) =>
  ((await adminQuery(
    `select method from public.appointment_settlements where appointment_id = $1 and superseded_at is null order by recorded_at`,
    [appointmentId],
  )).rows as Array<{ method: string }>).map((r) => r.method);

async function portalPage(browser: Browser, seed: PaymentSeed, clientId: string, viewport: { width: number; height: number }) {
  const raw = randomBytes(32).toString("base64url");
  await adminQuery(
    `insert into public.client_portal_sessions (studio_id, client_id, session_token_hash, expires_at) values ($1,$2,$3, now() + interval '1 hour')`,
    [seed.studioId, clientId, createHash("sha256").update(raw, "utf8").digest("hex")],
  );
  const context = await browser.newContext({ baseURL: E2E_APP_ORIGIN, viewport });
  await context.addCookies([{ name: "hone_portal_session", value: raw, url: E2E_APP_ORIGIN, httpOnly: true, sameSite: "Lax" }]);
  return context.newPage();
}

test.beforeAll(async () => {
  if (SHOTS) await mkdir(SHOTS, { recursive: true });
});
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
  test(`${w.name} ${w.width}px: ${w.method} through the chart's Checkout dialog gives the owner and that client the same receipt`, async ({ page, browser }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: w.width, height: w.height });
    page.on("request", (req: Request) => {
      if (/api\.stripe\.com/.test(req.url())) stripeRequests.push(req.url());
    });
    const seed = await seedEligiblePaymentWithLogin({ label: `rcpt-checkout-${w.name}`, bookedService: { name: "Receipt Checkout", priceCents: 12000 } });
    await enrollStudioInChartingRollout(seed.studioId);
    try {
      const stranger = await seedE2eDashboardClient(seed, { label: `Receipt Stranger ${w.name}`, withEmail: false });

      await test.step("pay through the chart's Checkout dialog", async () => {
        await loginAsOwner(page, seed);
        await page.goto(`/clients/${seed.clientId}/sessions/${seed.sessionId}`);
        const toggle = page.getByTestId("charting-view-toggle");
        await expect(toggle).toBeVisible({ timeout: T });
        if ((await toggle.getAttribute("aria-checked")) !== "true") await toggle.click();
        await expect(page.getByTestId("charting-view-root")).toHaveAttribute("data-charting-view", "new", { timeout: T });
        await page.getByRole("button", { name: "Checkout", exact: true }).last().click();
        const modal = page.getByTestId("quick-checkout-modal");
        await expect(modal).toBeVisible({ timeout: T });
        await modal.getByRole("button", { name: w.method, exact: true }).click();
        await modal.getByRole("button", { name: /^Confirm payment/ }).click();
        await expect.poll(() => settlementMethods(seed.appointmentId), { timeout: T }).toEqual([w.recorded]);
        await shot(page, `${w.width}-paid`);
        // Constraint: the dialog may close itself after a recorded payment, so a missing close button is fine.
        await page.getByTestId("quick-checkout-close").click({ timeout: 3_000 }).catch(() => undefined);
        await expect(modal).toHaveCount(0, { timeout: T });
      });

      let ownerNumber = "";
      await test.step("the owner opens that payment's receipt from Billing", async () => {
        await page.goto(`/clients/${seed.clientId}?tab=billing`);
        const panel = page.getByTestId("owner-card-receipts");
        const link = panel.getByRole("link", { name: new RegExp(`^View receipt for ${w.method},`) });
        await expect(link).toHaveCount(1, { timeout: T });
        await link.click();
        await expect(page.getByTestId("payment-receipt")).toBeVisible();
        await expect(rows(page)).toContainText(w.method);
        await expect(rows(page)).toContainText("Receipt Checkout");
        ownerNumber = await receiptNumber(page);
        await shot(page, `${w.width}-owner-receipt`);
      });

      await test.step("that client sees the same receipt in the portal; another client of the studio is refused", async () => {
        const portal = await portalPage(browser, seed, seed.clientId, { width: w.width, height: w.height });
        try {
          await portal.goto("/portal?view=payments");
          const link = portal.getByTestId("portal-receipts").getByRole("link", { name: new RegExp(`^View receipt for ${w.method},`) });
          await expect(link).toHaveCount(1, { timeout: T });
          const href = await link.getAttribute("href");
          await link.click();
          expect(await receiptNumber(portal), "the portal shows the owner's frozen number").toBe(ownerNumber);
          await shot(portal, `${w.width}-portal-receipt`);
          const pdf = await portal.request.get(`${href}/download`);
          expect(pdf.status()).toBe(200);
          expect((await pdf.body()).subarray(0, 5).toString("ascii")).toBe("%PDF-");

          const other = await portalPage(browser, seed, stranger.clientId, { width: w.width, height: w.height });
          try {
            await other.goto("/portal?view=payments");
            await expect(other.getByText("No receipts yet.")).toBeVisible({ timeout: T });
            await expect(other.getByRole("link", { name: /^View receipt for/ })).toHaveCount(0);
            expect((await other.request.get(`${href}/download`)).status()).toBe(404);
            expect((await other.goto(href!))?.status()).toBe(404);
          } finally {
            await other.context().close();
          }
        } finally {
          await portal.context().close();
        }
      });
    } finally {
      await cleanupPaymentScenario(seed.studioId);
    }
  });
}
