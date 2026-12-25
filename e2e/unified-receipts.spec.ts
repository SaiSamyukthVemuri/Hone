import { createHash, randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { E2E_APP_ORIGIN } from "./helpers/local-env";
import { loginAsOwner } from "./helpers/flows";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";
import { getE2eServiceId, getOwnerPractitionerId, seedE2eDashboardClient, seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";

const SHOTS = process.env.HONE_RECEIPT_SHOTS;
const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "tablet", width: 810, height: 1080 },
  { name: "phone", width: 390, height: 844 },
] as const;

let studio: E2eSeed;
let client: { clientId: string; name: string };
let clientEmail: string;
let otherClient: { clientId: string; name: string };

async function visit(ownerId: string, serviceId: string, daysAgo: number, method: string, cents: number) {
  const [appointment] = await sql<{ id: string }>(
    `insert into public.appointments (studio_id, practitioner_id, client_id, service_id, starts_at, ends_at, duration_minutes, status)
     values ($1,$2,$3,$4, now() - make_interval(days => $5), now() - make_interval(days => $5) + interval '30 minutes', 30, 'completed') returning id`,
    [studio.studioId, ownerId, client.clientId, serviceId, daysAgo],
  );
  await sql(
    `insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, currency, quoted_amount_cents, recorded_by_practitioner_id, recorded_at)
     values ($1,$2,$3,$4,'cad',$4,$5, now() - make_interval(days => $6))`,
    [studio.studioId, appointment.id, method, cents, ownerId, daysAgo],
  );
}

test.beforeAll(async () => {
  studio = await seedE2eStudio();
  await sql(`update public.studios set timezone = 'America/Toronto' where id = $1`, [studio.studioId]);
  await sql(
    `insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference)
     values ($1,'CA','cad','operator','synthetic unified receipt fixture')`,
    [studio.studioId],
  );
  client = await seedE2eDashboardClient(studio, { label: "Unified Receipt Client" });
  clientEmail = `success+receipt-${studio.runId}-${client.clientId.slice(0, 8)}@harness.local`;
  await sql(`update public.clients set email = $2 where id = $1`, [client.clientId, clientEmail]);
  otherClient = await seedE2eDashboardClient(studio, { label: "Other Receipt Client", withEmail: false });
  const ownerId = await getOwnerPractitionerId(studio.studioId);
  const serviceId = await getE2eServiceId(studio.studioId);
  await visit(ownerId, serviceId, 3, "paid_cash", 4520);
  await visit(ownerId, serviceId, 2, "waived", 8000);
  await visit(ownerId, serviceId, 1, "still_owes", 6100);
  if (SHOTS) await mkdir(SHOTS, { recursive: true });
});

const panel = (page: Page) => page.getByTestId("owner-card-receipts");
const rows = (page: Page) => page.getByTestId("payment-receipt-rows");
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};
async function receiptNumber(page: Page): Promise<string> {
  const value = (await rows(page).locator("dt", { hasText: "Receipt number:" }).locator("+ dd").textContent())?.trim() ?? "";
  expect(value).toMatch(/^\d{6}$/);
  return value;
}

async function portalPage(browser: Browser, clientId: string, viewport: { width: number; height: number }): Promise<Page> {
  const raw = randomBytes(32).toString("base64url");
  await sql(
    `insert into public.client_portal_sessions (studio_id, client_id, session_token_hash, expires_at)
     values ($1,$2,$3, now() + interval '1 hour')`,
    [studio.studioId, clientId, createHash("sha256").update(raw, "utf8").digest("hex")],
  );
  const context = await browser.newContext({ baseURL: E2E_APP_ORIGIN, viewport });
  await context.addCookies([{ name: "hone_portal_session", value: raw, url: E2E_APP_ORIGIN, httpOnly: true, sameSite: "Lax" }]);
  return context.newPage();
}

test.describe.configure({ mode: "serial" });

for (const viewport of VIEWPORTS) {
  test(`${viewport.name} ${viewport.width}: owner views cash and waiver receipts, emails one once, and an outstanding balance is never a receipt`, async ({ page, browser }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await loginAsOwner(page, studio);
    await page.goto(`/clients/${client.clientId}?tab=billing`);

    await expect(panel(page)).toContainText("Outstanding balances are not receipts.");
    await expect(panel(page).getByRole("link", { name: /^View receipt for/ })).toHaveCount(2);
    await expect(panel(page).getByRole("link", { name: /^View receipt for Still owes/ })).toHaveCount(0);
    await expect(page.getByTestId("billing-row-receipt")).toHaveCount(2);
    await shot(page, `${viewport.width}-billing`);

    await panel(page).getByRole("link", { name: /^View receipt for Cash, \$45\.20 CAD/ }).click();
    await expect(page.getByTestId("payment-receipt")).toBeVisible();
    await expect(rows(page)).toContainText("Cash");
    await expect(rows(page)).toContainText("$45.20 CAD");
    await expect(page.getByTestId("payment-receipt")).toContainText("Thank you for your payment of $45.20 CAD to ");
    await expect(page.getByTestId("payment-receipt")).not.toContainText(/outside Hone|via Hone|studio-recorded|UTC/i);
    const cashNumber = await receiptNumber(page);
    await shot(page, `${viewport.width}-cash-receipt`);
    await page.reload();
    expect(await receiptNumber(page), "the number is issued once and never changes").toBe(cashNumber);

    await page.goto(`/clients/${client.clientId}?tab=billing`);
    await panel(page).getByRole("link", { name: /^View receipt for Fee waived, \$0\.00 CAD/ }).click();
    await expect(page.getByTestId("payment-receipt")).toContainText("Fee waiver confirmation");
    await expect(page.getByTestId("payment-receipt")).toContainText("has waived your $80.00 CAD fee. No payment is required.");
    await expect(rows(page)).toContainText("Amount waived");
    await expect(rows(page)).toContainText("Remaining balance");
    await expect(rows(page)).not.toContainText("Payment method");
    await expect(rows(page)).toContainText("$0.00 CAD");
    await expect(rows(page)).not.toContainText("HST");
    expect(await receiptNumber(page)).not.toBe(cashNumber);

    const mark = markResendLedger();
    await page.getByRole("button", { name: "Email receipt" }).click();
    const status = page.getByTestId("receipt-email-status");
    const first = viewport === VIEWPORTS[0];
    await expect(status).toHaveText(first ? "Receipt emailed to the client." : "This receipt was already emailed.");
    await shot(page, `${viewport.width}-waiver-receipt`);
    await expect.poll(() => readResendLedger(mark, { to: clientEmail }).length).toBe(first ? 1 : 0);
    if (first) expect(readResendLedger(mark, { to: clientEmail })[0].subject).toContain("Fee waiver confirmation from ");

    await page.goto(`/financials/statements/${client.clientId}?view=history`);
    const visitRows = page.locator('section[aria-labelledby="cs-visits"] details > summary');
    await expect(visitRows).toHaveCount(3);
    for (const summary of await visitRows.all()) await summary.click();
    await expect(page.getByTestId("statement-visit-receipt")).toHaveCount(2);
    await shot(page, `${viewport.width}-statement`);

    const portal = await portalPage(browser, client.clientId, viewport);
    try {
      await portal.goto("/portal?view=payments");
      const list = portal.getByTestId("portal-receipts");
      await expect(list.getByRole("link", { name: /^View receipt for/ })).toHaveCount(2);
      await expect(list).not.toContainText("Still owes");
      await shot(portal, `${viewport.width}-portal-receipts`);
      const cashLink = list.getByRole("link", { name: /^View receipt for Cash, \$45\.20 CAD/ });
      const cashHref = await cashLink.getAttribute("href");
      await cashLink.click();
      expect(await receiptNumber(portal), "the portal shows the same frozen number as the owner").toBe(cashNumber);
      await shot(portal, `${viewport.width}-portal-cash-receipt`);
      const pdf = await portal.request.get(`${cashHref}/download`);
      expect(pdf.status()).toBe(200);
      expect((await pdf.body()).subarray(0, 5).toString("ascii")).toBe("%PDF-");

      const stranger = await portalPage(browser, otherClient.clientId, viewport);
      try {
        expect((await stranger.request.get(`${cashHref}/download`)).status(), "another client of the same studio is refused").toBe(404);
        const response = await stranger.goto(cashHref!);
        expect(response?.status()).toBe(404);
      } finally {
        await stranger.context().close();
      }
    } finally {
      await portal.context().close();
    }
  });
}
