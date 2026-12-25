import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { E2E_APP_ORIGIN } from "./helpers/local-env";
import { getE2eServiceId, getOwnerPractitionerId, seedE2eDashboardClient, seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "tablet", width: 810, height: 1080 },
  { name: "phone", width: 390, height: 844 },
] as const;

let studio: E2eSeed;
let client: { clientId: string; name: string };
let otherClient: { clientId: string; name: string };

async function billedVisit(ownerId: string, serviceId: string, daysAgo: number, payments: ReadonlyArray<[method: string, cents: number, state: string]>) {
  const [appointment] = await sql<{ id: string }>(
    `insert into public.appointments (studio_id, practitioner_id, client_id, service_id, starts_at, ends_at, duration_minutes, status)
     values ($1,$2,$3,$4, now() - make_interval(days => $5), now() - make_interval(days => $5) + interval '30 minutes', 30, 'completed') returning id`,
    [studio.studioId, ownerId, client.clientId, serviceId, daysAgo],
  );
  const [bill] = await sql<{ id: string }>(
    `insert into public.visit_bills (studio_id, appointment_id, currency, total_cents, created_by_practitioner_id)
     values ($1,$2,'cad',11300,$3) returning id`,
    [studio.studioId, appointment.id, ownerId],
  );
  for (const [method, cents, state] of payments) {
    await sql(
      `insert into public.visit_external_payments
         (studio_id, appointment_id, bill_id, method, amount_cents, currency, state, submission_id, recorded_by_practitioner_id, confirmed_by_practitioner_id, confirmed_at)
       values ($1,$2,$3,$4,$5,'cad',$6,$7,$8, case when $6 = 'confirmed' then $8::uuid end, case when $6 = 'confirmed' then now() end)`,
      [studio.studioId, appointment.id, bill.id, method, cents, state, randomUUID(), ownerId],
    );
  }
}

test.beforeAll(async () => {
  studio = await seedE2eStudio();
  await sql(`update public.studios set timezone = 'America/Toronto' where id = $1`, [studio.studioId]);
  await sql(
    `insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference)
     values ($1,'CA','cad','operator','synthetic part-paid portal fixture')`,
    [studio.studioId],
  );
  client = await seedE2eDashboardClient(studio, { label: "Part Paid Client" });
  otherClient = await seedE2eDashboardClient(studio, { label: "Other Part Paid Client", withEmail: false });
  const ownerId = await getOwnerPractitionerId(studio.studioId);
  const serviceId = await getE2eServiceId(studio.studioId);
  await billedVisit(ownerId, serviceId, 2, [["paid_cash", 5000, "confirmed"], ["paid_e_transfer", 2000, "pending_confirmation"]]);
  await billedVisit(ownerId, serviceId, 9, [["paid_cash", 11300, "confirmed"]]);
});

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

for (const viewport of VIEWPORTS) {
  test(`${viewport.name} ${viewport.width}: a client sees what they paid and the balance, and another client sees nothing`, async ({ browser }, testInfo) => {
    const page = await portalPage(browser, client.clientId, viewport);
    try {
      await page.goto("/portal?view=payments");
      const section = page.getByTestId("portal-part-paid");
      await expect(section.getByRole("listitem"), "the visit paid in full is not listed").toHaveCount(1);
      await expect(section).toContainText("Part paid");
      const value = (label: string) => section.locator("dt", { hasText: new RegExp(`^${label}$`) }).locator("+ dd");
      await expect(value("Total")).toHaveText("$113.00 CAD");
      await expect(value("Paid"), "the unconfirmed transfer is not counted").toHaveText("$50.00 CAD");
      await expect(value("Remaining balance")).toHaveText("$63.00 CAD");
      await expect(value("Payment not confirmed")).toHaveText("$20.00 CAD");
      await expect(section.locator("a, button, form, input")).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`portal-part-paid-${viewport.width}.png`), fullPage: true });
    } finally {
      await page.context().close();
    }

    const stranger = await portalPage(browser, otherClient.clientId, viewport);
    try {
      await stranger.goto("/portal?view=payments");
      await expect(stranger.getByRole("heading", { name: "Receipts" })).toBeVisible();
      await expect(stranger.getByTestId("portal-part-paid")).toHaveCount(0);
    } finally {
      await stranger.context().close();
    }
  });
}
