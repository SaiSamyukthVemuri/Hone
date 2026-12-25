import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { extractPdfText } from "../tests/lib/billing/helpers/pdf-text";
import { E2E_APP_ORIGIN } from "./helpers/local-env";
import { getE2eServiceId, getOwnerPractitionerId, seedE2eDashboardClient, seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";

// Portal V6 "Receipts" across every recorded method: one frozen receipt per successful card, cash, e-transfer and
// waiver payment, a payment on a 0461 reduced bill, and nothing for a failed or pending card or a voided transfer.
// Synthetic studio and clients only; the card is a test-mode row, no Stripe call is made.

const SHOTS = process.env.HONE_RECEIPT_SHOTS;
const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "tablet", width: 810, height: 1080 },
  { name: "phone", width: 390, height: 844 },
] as const;
const REG = "123456789RT0001";

let studio: E2eSeed;
let client: { clientId: string; name: string };
let otherClient: { clientId: string; name: string };
let ownerId: string;
let ownerUserId: string;
let serviceId: string;
let day = 10;

const asOwner = <T = Record<string, unknown>>(text: string, params: unknown[]) => sql<T>(text, params, ownerUserId);

async function visit(withBill: boolean): Promise<{ appointmentId: string; sessionId: string; billId: string | null }> {
  day += 1;
  const startsAt = `2027-01-${String(day).padStart(2, "0")}T17:00:00Z`;
  const [appointment] = await sql<{ id: string }>(
    `insert into public.appointments (studio_id, practitioner_id, client_id, service_id, starts_at, ends_at, duration_minutes, status)
     values ($1,$2,$3,$4,$5::timestamptz,$5::timestamptz + interval '30 minutes',30,'completed') returning id`,
    [studio.studioId, ownerId, client.clientId, serviceId, startsAt],
  );
  const [session] = await sql<{ id: string }>(
    `insert into public.sessions (studio_id, practitioner_id, client_id, appointment_id, started_at, modality)
     values ($1,$2,$3,$4,$5,'electrolysis') returning id`,
    [studio.studioId, ownerId, client.clientId, appointment.id, startsAt],
  );
  if (!withBill) return { appointmentId: appointment.id, sessionId: session.id, billId: null };
  const [bill] = await asOwner<{ result: string }>(`select * from public.ensure_visit_bill($1,$2,null,null,false)`, [studio.studioId, appointment.id]);
  expect(bill.result).toBe("created");
  return { appointmentId: appointment.id, sessionId: session.id, billId: await liveBillId(appointment.id) };
}

async function liveBillId(appointmentId: string): Promise<string> {
  const [row] = await sql<{ id: string }>(
    `select id from public.visit_bills where studio_id = $1 and appointment_id = $2 and superseded_at is null`,
    [studio.studioId, appointmentId],
  );
  return row.id;
}

async function card(status: "succeeded" | "failed" | "pending_stripe", cents: number) {
  const v = await visit(status === "succeeded");
  const intent = `pi_test_portal_${randomUUID().replaceAll("-", "")}`;
  await sql(
    `insert into public.payment_charge_attempts
       (studio_id, charge_reason, client_id, session_id, appointment_id, visit_bill_id, created_by_practitioner_id,
        amount_cents, currency, status, stripe_livemode, stripe_payment_intent_id, stripe_charge_id, charged_at)
     values ($1,'session_payment',$2,$3,$4,$5,$6,$7,'cad',$8,false,$9,$10,case when $8 = 'succeeded' then now() end)`,
    [studio.studioId, client.clientId, v.sessionId, v.appointmentId, v.billId, ownerId, cents, status, intent,
      status === "succeeded" ? `ch_${intent}` : null],
  );
}

async function external(appointmentId: string, method: "paid_cash" | "paid_e_transfer", cents: number): Promise<string> {
  const [row] = await asOwner<{ payment_id: string }>(
    `select * from public.record_visit_external_payment($1,$2,$3,$4,$5,null)`,
    [studio.studioId, appointmentId, method, cents, randomUUID()],
  );
  return row.payment_id;
}

test.beforeAll(async () => {
  studio = await seedE2eStudio();
  await sql(`update public.studios set timezone = 'America/Toronto' where id = $1`, [studio.studioId]);
  await sql(
    `insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference)
     values ($1,'CA','cad','operator','synthetic portal receipt fixture')`,
    [studio.studioId],
  );
  for (const key of ["split_payments", "studio_taxes"]) {
    await sql(`update public.platform_rollouts set mode = 'pilot' where key = $1 and mode = 'off'`, [key]);
    await sql(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ($1,$2) on conflict do nothing`, [key, studio.studioId]);
  }
  client = await seedE2eDashboardClient(studio, { label: "Portal Receipt Client", withEmail: false });
  otherClient = await seedE2eDashboardClient(studio, { label: "Portal Receipt Stranger", withEmail: false });
  ownerId = await getOwnerPractitionerId(studio.studioId);
  [{ user_id: ownerUserId }] = await sql<{ user_id: string }>(`select user_id from public.practitioners where id = $1`, [ownerId]);
  serviceId = await getE2eServiceId(studio.studioId);
  await sql(`update public.services set price_cents = 8000 where id = $1`, [serviceId]);
  await sql(`update public.services set active = false where studio_id = $1 and id <> $2`, [studio.studioId, serviceId]);

  await asOwner(`select * from public.set_studio_tax_settings($1,0,$2,'2020-01-01'::date)`, [studio.studioId, REG]);
  await sql(`select * from public.record_studio_tax_rules($1,1,'visit_date',false,false,'Synthetic accountant','2026-12-01'::date,'REF-1',$2,$3)`,
    [studio.studioId, randomUUID(), "support@example.test"]);
  const [tax] = await asOwner<{ studio_tax_id: string }>(`select * from public.create_studio_tax($1,'HST',10000,'2027-01-01'::date,true)`, [studio.studioId]);
  await asOwner(`select * from public.set_studio_tax_service_choice($1,$2,'named_tax',$3,'exclusive')`, [studio.studioId, serviceId, tax.studio_tax_id]);
  await asOwner(`select * from public.confirm_studio_tax_collection($1,2,$2,true)`, [studio.studioId, REG]);

  await card("succeeded", 8800);
  await card("failed", 8800);
  await card("pending_stripe", 8800);

  await external((await visit(true)).appointmentId, "paid_cash", 8800);

  const transfer = await visit(true);
  await asOwner(`select * from public.confirm_visit_external_payment($1,$2)`,
    [studio.studioId, await external(transfer.appointmentId, "paid_e_transfer", 8800)]);
  const voided = await visit(true);
  await asOwner(`select * from public.void_visit_external_payment($1,$2,'synthetic: transfer never arrived')`,
    [studio.studioId, await external(voided.appointmentId, "paid_e_transfer", 6600)]);

  const waived = await visit(false);
  await sql(
    `insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, currency, quoted_amount_cents, recorded_by_practitioner_id, recorded_at)
     values ($1,$2,'waived',8000,'cad',8000,$3, now())`,
    [studio.studioId, waived.appointmentId, ownerId],
  );

  const revised = await visit(true);
  const first = await external(revised.appointmentId, "paid_cash", 2000);
  const [issued] = await asOwner<{ result: string }>(`select * from public.issue_payment_receipt($1,'visit_external_payment',$2)`, [studio.studioId, first]);
  expect(issued.result, "the earlier receipt is frozen before the bill is reduced").toBe("issued");
  const [reduced] = await asOwner<{ result: string }>(
    `select * from public.request_payment_refund($1,$2,null,$3,1100,'price_reduction','synthetic reduction',$4)`,
    [studio.studioId, revised.appointmentId, first, randomUUID()],
  );
  expect(reduced.result).toBe("requested");
  expect(await liveBillId(revised.appointmentId)).not.toBe(revised.billId);
  await external(revised.appointmentId, "paid_cash", 1000);

  if (SHOTS) await mkdir(SHOTS, { recursive: true });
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

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const link = (list: Locator, title: string) => list.getByRole("link", { name: new RegExp(`^Download ${escape(title)} from `) });

async function receiptText(page: Page, list: Locator, title: string): Promise<{ href: string; text: string }> {
  const href = await link(list, title).getAttribute("href");
  expect(href).toMatch(/^\/portal\/receipts\/(charge_attempt|settlement|visit_external_payment)\/[0-9a-f-]+\/download$/);
  const response = await page.request.get(href!);
  expect(response.status(), title).toBe(200);
  const bytes = await response.body();
  expect(bytes.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  const text = (await extractPdfText(bytes)).replace(/\s+/g, " ");
  expect(text).not.toContain(otherClient.name);
  return { href: href!, text };
}

function expectFigures(text: string, label: string, present: string[], absent: string[] = []) {
  for (const value of present) expect(text, `${label} shows ${value}`).toContain(value);
  for (const value of absent) expect(text, `${label} does not show ${value}`).not.toContain(value);
}

test.describe.configure({ mode: "serial" });

for (const viewport of VIEWPORTS) {
  test(`${viewport.name} ${viewport.width}: the portal lists one frozen receipt per recorded payment method`, async ({ browser }) => {
    test.setTimeout(180_000);
    const portal = await portalPage(browser, client.clientId, viewport);
    try {
      await portal.goto("/portal?view=payments");
      const list = portal.locator("section", { has: portal.getByRole("heading", { name: "Receipts", exact: true }) }).first();
      await expect(list.getByRole("link", { name: /^Download .* as PDF$/ }), "failed, pending and voided payments have no receipt").toHaveCount(6);
      await expect(list).not.toContainText("$66.00");
      await shot(portal, `${viewport.width}-portal-receipts-by-method`);

      const taxed = ["Original visit total", "$88.00 CAD", "Visit subtotal", "$80.00 CAD", "Visit tax", "$8.00 CAD", "HST (10%)"];
      const cardReceipt = await receiptText(portal, list, "Card, $88.00 CAD");
      expectFigures(cardReceipt.text, "card", [client.name, ...taxed]);
      const whole = ["Subtotal", "$80.00 CAD", "HST (10%)", "$8.00 CAD", "Total", "Amount paid", "$88.00 CAD"];
      const cash = await receiptText(portal, list, "Cash, $88.00 CAD");
      expectFigures(cash.text, "cash", [client.name, "Cash", ...whole], ["Visit total"]);
      const transfer = await receiptText(portal, list, "E-transfer, $88.00 CAD");
      expectFigures(transfer.text, "e-transfer", [client.name, "E-transfer", ...whole], ["Visit total"]);
      const waiver = await receiptText(portal, list, "Fee waived, $0.00 CAD");
      expectFigures(waiver.text, "waiver", [client.name, "$80.00 CAD"], ["HST"]);

      const earlier = await receiptText(portal, list, "Cash, $20.00 CAD");
      expectFigures(earlier.text, "receipt issued before the reduction", ["$20.00 CAD", "Visit total", "$88.00 CAD", "Visit subtotal", "$80.00 CAD", "HST (10%)", "$8.00 CAD"], ["$77.00 CAD"]);
      const later = await receiptText(portal, list, "Cash, $10.00 CAD");
      expectFigures(later.text, "payment on the reduced bill",
        ["$10.00 CAD", "Visit total", "$77.00 CAD", "Visit subtotal", "$70.00 CAD", "$7.00 CAD"], ["$88.00 CAD", "HST (10%)"]);

      const stranger = await portalPage(browser, otherClient.clientId, viewport);
      try {
        for (const href of [cardReceipt.href, cash.href, transfer.href, waiver.href, later.href]) {
          expect((await stranger.request.get(href)).status(), `another client of the same studio is refused ${href}`).toBe(404);
        }
        await stranger.goto("/portal?view=payments");
        const theirs = stranger.locator("section", { has: stranger.getByRole("heading", { name: "Receipts", exact: true }) }).first();
        await expect(theirs).toContainText("No receipts yet.");
      } finally {
        await stranger.context().close();
      }
    } finally {
      await portal.context().close();
    }
  });
}

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}
