import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { extractPdfText } from "../tests/lib/billing/helpers/pdf-text";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import {
  getOwnerPractitionerId,
  seedE2eDashboardClient,
  seedE2eMember,
  seedE2eStudio,
  sql,
  type E2eSeed,
} from "./helpers/seed";

// Security: the portal sign-in link must stay out of downloadable browser artifacts.
test.use({ trace: "off", screenshot: "off", video: "off" });

const DECEMBER = { amount: 4317, paidAt: "2025-01-01T04:59:00Z", visitAt: "2024-12-31T22:00:00Z" };
const JANUARY = { amount: 7942, paidAt: "2025-01-01T05:01:00Z", visitAt: "2025-01-01T03:00:00Z" };
const FEBRUARY = { amount: 2846, paidAt: "2025-02-14T20:00:00Z", visitAt: "2025-02-14T18:00:00Z" };
const CASH = 3835;

async function seedCard(studioId: string, ownerId: string, clientId: string, card: typeof JANUARY, split = false) {
  const [visit] = await sql<{ id: string }>(
    `insert into public.appointments (studio_id, practitioner_id, client_id, starts_at, ends_at, duration_minutes, status)
     values ($1,$2,$3,$4::timestamptz,$4::timestamptz + interval '30 minutes',30,'completed') returning id`,
    [studioId, ownerId, clientId, card.visitAt],
  );
  const [session] = await sql<{ id: string }>(
    `insert into public.sessions (studio_id, practitioner_id, client_id, appointment_id, started_at, modality)
     values ($1,$2,$3,$4,$5,'electrolysis') returning id`,
    [studioId, ownerId, clientId, visit.id, card.visitAt],
  );
  const [bill] = split ? await sql<{ id: string }>(
    `insert into public.visit_bills (studio_id, appointment_id, currency, total_cents, created_by_practitioner_id)
     values ($1,$2,'cad',$3,$4) returning id`,
    [studioId, visit.id, card.amount + CASH, ownerId],
  ) : [];
  const paymentIntent = `pi_test_receipt_${randomUUID().replaceAll("-", "")}`;
  const [attempt] = await sql<{ id: string }>(
    `insert into public.payment_charge_attempts
       (studio_id, charge_reason, client_id, session_id, appointment_id, visit_bill_id, created_by_practitioner_id,
        amount_cents, currency, status, stripe_livemode, stripe_payment_intent_id, stripe_charge_id, charged_at)
     values ($1,'session_payment',$2,$3,$4,$5,$6,$7,'cad','succeeded',false,$8,$9,$10) returning id`,
    [studioId, clientId, session.id, visit.id, bill?.id ?? null, ownerId, card.amount, paymentIntent, `ch_${paymentIntent}`, card.paidAt],
  );
  return { attemptId: attempt.id, paymentIntent, visitId: visit.id, billId: bill?.id };
}

let studio: E2eSeed;
let client: Awaited<ReturnType<typeof seedE2eDashboardClient>>;
let otherClient: Awaited<ReturnType<typeof seedE2eDashboardClient>>;
let december: Awaited<ReturnType<typeof seedCard>>;
let january: Awaited<ReturnType<typeof seedCard>>;
let february: Awaited<ReturnType<typeof seedCard>>;
let cashId: string;

test.beforeAll(async () => {
  studio = await seedE2eStudio();
  await sql(`update public.studios set timezone = 'America/Toronto' where id = $1`, [studio.studioId]);
  await sql(
    `insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference)
     values ($1,'CA','cad','operator','synthetic receipt browser fixture')`,
    [studio.studioId],
  );
  client = await seedE2eDashboardClient(studio, { label: "Receipt Client" });
  otherClient = await seedE2eDashboardClient(studio, { label: "Other Receipt Client", withEmail: false });
  const ownerId = await getOwnerPractitionerId(studio.studioId);
  december = await seedCard(studio.studioId, ownerId, client.clientId, DECEMBER);
  january = await seedCard(studio.studioId, ownerId, client.clientId, JANUARY, true);
  february = await seedCard(studio.studioId, ownerId, client.clientId, FEBRUARY);
  const [cash] = await sql<{ id: string }>(
    `insert into public.visit_external_payments
       (studio_id, appointment_id, bill_id, method, amount_cents, currency, state, submission_id,
        recorded_by_practitioner_id, confirmed_by_practitioner_id)
     values ($1,$2,$3,'paid_cash',$4,'cad','confirmed',gen_random_uuid(),$5,$5) returning id`,
    [studio.studioId, january.visitId, january.billId, CASH, ownerId],
  );
  cashId = cash.id;
});

const receipts = (page: Page) => page.getByTestId("owner-card-receipts");
const billing = () => `/clients/${client.clientId}?tab=billing`;
const statement = () => `/financials/statements/${client.clientId}?month=2025-01&view=history`;
const cardPath = (clientId: string, studioId: string) =>
  `/clients/${clientId}/receipts/${january.attemptId}/download?page_studio=${studioId}`;
const cashPath = (clientId: string, studioId: string) =>
  `/clients/${clientId}/receipts/recorded/visit_external_payment/${cashId}/download?page_studio=${studioId}`;

async function expectPdf(bytes: Buffer, pages: number, evidence: string[]) {
  expect(bytes.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  expect((await PDFDocument.load(bytes)).getPageCount()).toBe(pages);
  const text = await extractPdfText(bytes);
  expect(text).toContain(client.name);
  expect(text).not.toContain(otherClient.name);
  for (const value of evidence) expect(text).toContain(value);
}

async function download(page: Page, control: Locator, filename: string, pages: number, evidence: string[]) {
  const resultPromise = page.waitForEvent("download");
  await control.click();
  const result = await resultPromise;
  expect(result.suggestedFilename()).toBe(filename);
  await expectPdf(await readFile(await result.path()), pages, evidence);
}

async function showPeriod(page: Page, period: string, fields: Record<string, string>, count: number) {
  const form = receipts(page).getByRole("form", { name: "Receipt period" });
  await form.getByLabel("Period").selectOption(period);
  for (const [label, value] of Object.entries(fields)) await form.getByLabel(label, { exact: true }).fill(value);
  await form.getByRole("button", { name: "Show receipts" }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("receipt_period")).toBe(period);
  await expect(receipts(page).getByRole("link", { name: /^Download PDF for/ })).toHaveCount(count);
}

test("owner downloads individual and split-visit receipts from Billing and Client Statements", async ({ page }) => {
  await loginAsOwner(page, studio);
  await page.goto(billing());
  const panel = receipts(page);
  await expect(panel.getByRole("link", { name: /^Download PDF for/ })).toHaveCount(4);
  await expect(panel.getByText("Studio-recorded", { exact: false })).toBeVisible();
  await download(page, panel.getByRole("link", { name: /Download PDF for .*\$79\.42 CAD/ }),
    "payment-receipt.pdf", 1, [january.paymentIntent, "$79.42 CAD"]);

  await page.goto(statement());
  await expect(panel.getByRole("link", { name: /^Download PDF for/ })).toHaveCount(4);
  await download(page, panel.getByRole("link", { name: /Download PDF for .*\$38\.35 CAD/ }),
    "recorded-payment-receipt.pdf", 1, ["Studio-recorded payment receipt", "$38.35 CAD"]);
  await panel.getByRole("checkbox", { name: /Select .*\$79\.42 CAD/ }).check();
  await panel.getByRole("checkbox", { name: /Select .*\$38\.35 CAD/ }).check();
  const split = [january.paymentIntent, "$79.42 CAD", "Studio-recorded payment receipt", "$38.35 CAD"];
  await download(page, panel.getByRole("button", { name: "Download selected receipts" }), "selected-payment-receipts.pdf", 2, split);

  await panel.getByText("Download by visit", { exact: true }).click();
  await panel.locator(`input[name="visit"][value="${january.visitId}"]`).check();
  await download(page, panel.getByRole("button", { name: "Download visit receipts" }), "visit-payment-receipts.pdf", 2, split);
});

test("paid dates use the studio calendar and full history includes each payment once", async ({ page }) => {
  await loginAsOwner(page, studio);
  await page.goto(statement());
  const panel = receipts(page);
  await showPeriod(page, "month", { Month: "2025-01" }, 1);
  await expect(panel.getByRole("link", { name: /Download PDF for .*\$79\.42 CAD/ })).toBeVisible();
  await download(page, panel.getByRole("button", { name: "Download receipts for January 2025" }),
    "period-payment-receipts.pdf", 1, [january.paymentIntent]);
  expect(new URL(page.url()).searchParams.get("month")).toBe("2025-01");
  expect(new URL(page.url()).searchParams.get("view")).toBe("history");

  await showPeriod(page, "year", { Year: "2025" }, 2);
  await download(page, panel.getByRole("button", { name: "Download receipts for 2025" }),
    "period-payment-receipts.pdf", 2, [january.paymentIntent, february.paymentIntent]);

  await showPeriod(page, "custom", { From: "2024-12-31", To: "2024-12-31" }, 1);
  await download(page, panel.getByRole("button", { name: /^Download receipts for/ }),
    "period-payment-receipts.pdf", 1, [december.paymentIntent]);

  await showPeriod(page, "history", {}, 4);
  await download(page, panel.getByRole("button", { name: "Download full receipt history" }),
    "period-payment-receipts.pdf", 4, [december.paymentIntent, january.paymentIntent, february.paymentIntent, "$38.35 CAD"]);
});

test("non-owners and owners of another client or studio cannot download these receipts", async ({ page, browser }) => {
  await loginAsOwner(page, studio);
  await page.goto(`/clients/${otherClient.clientId}?tab=billing`);
  await expect(receipts(page)).toContainText("No receipts yet.");
  for (const href of [cardPath, cashPath]) {
    const response = await page.request.get(href(otherClient.clientId, studio.studioId));
    expect(response.status()).toBe(404);
    expect(response.headers()["content-type"]).not.toContain("application/pdf");
  }
  const origin = new URL(page.url()).origin;
  const wrongClientBatch = await page.request.post(`/clients/${otherClient.clientId}/receipts/download?page_studio=${studio.studioId}`, {
    headers: { origin }, form: { attempt: january.attemptId },
  });
  expect(wrongClientBatch.status()).toBe(404);

  const member = await seedE2eMember(studio);
  const memberPage = await browser.newPage({ baseURL: origin });
  try {
    await loginByMagicLink(memberPage, member.email);
    await memberPage.goto(statement());
    await expect(memberPage.getByText("Only the studio owner can see statements.")).toBeVisible();
    await expect(receipts(memberPage)).toHaveCount(0);
    for (const href of [cardPath, cashPath]) {
      expect((await memberPage.request.get(href(client.clientId, studio.studioId))).status()).toBe(403);
    }
    const denied = await memberPage.request.post(`/clients/${client.clientId}/receipts/download?page_studio=${studio.studioId}`, {
      headers: { origin }, form: { attempt: january.attemptId },
    });
    expect(denied.status()).toBe(403);
  } finally {
    await memberPage.close();
  }

  const otherStudio = await seedE2eStudio();
  const outsiderPage = await browser.newPage({ baseURL: origin });
  try {
    await loginAsOwner(outsiderPage, otherStudio);
    for (const href of [cardPath, cashPath]) {
      expect((await outsiderPage.request.get(href(client.clientId, otherStudio.studioId))).status()).toBe(404);
    }
  } finally {
    await outsiderPage.close();
  }
});

test("a client downloads their own numbered card receipt, and cannot open a recorded one while the switch is off", async ({ page }) => {
  const raw = randomBytes(32).toString("base64url");
  await sql(
    `insert into public.client_portal_magic_links (studio_id, client_id, email_normalized, token_hash, expires_at)
     select studio_id, id, normalized_email, $3, now() + interval '1 hour' from public.clients where studio_id = $1 and id = $2`,
    [studio.studioId, client.clientId, createHash("sha256").update(raw).digest("hex")],
  );
  await page.goto(`/portal/verify/${raw}`);
  await page.getByRole("button", { name: /continue to portal/i }).click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/portal");

  const number = async () => (await sql<{ receipt_number: number }>(
    `select receipt_number from public.payment_receipts where studio_id = $1 and payment_id = $2`, [studio.studioId, january.attemptId]))[0]?.receipt_number;
  const open = (query = "", id = january.attemptId) => page.request.get(`/portal/documents/receipt/${id}${query}`);
  const first = await open();
  expect(first.status()).toBe(200);
  const shown = String(await number()).padStart(6, "0");
  await expectPdf(await first.body(), 1, ["Receipt number:", shown, "$79.42 CAD", "$117.77 CAD"]);
  await expectPdf(await (await open()).body(), 1, [shown]);
  expect((await open("?source=visit_external_payment", cashId)).status()).toBe(404);
  expect((await open("", cashId)).status()).toBe(404);

  await page.getByRole("link", { name: "Payments", exact: true }).click();
  const links = page.locator('a[href^="/portal/documents/receipt/"]');
  await expect(links).toHaveCount(3);
  await expect(page.locator('a[href*="source="]')).toHaveCount(0);
});
