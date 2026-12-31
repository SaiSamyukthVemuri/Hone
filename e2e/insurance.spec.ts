import { readFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { Client } from "pg";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { E2E_DB_URL } from "./helpers/local-env";
import { seedE2eStudio, seedNoStudioAuthUser, sql, type E2eSeed } from "./helpers/seed";

// The owner's twenty Kappa steps, driven through the real screens on the made-up US practice (scripts/ops/insurance-test-studios.sql).
// Step 6 (booking) uses the visits the script already booked, and the payments in it are cash.
// The local file store answers over http, and the page's policy names it with https, as the hosted one.
test.use({ bypassCSP: true });
let seed: E2eSeed;
let member: string;
let uma: string, sol: string, done: string, next: string, solVisit: string;
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  seed = await seedE2eStudio();
  member = (await seedNoStudioAuthUser()).email;
  const db = new Client({ connectionString: E2E_DB_URL });
  await db.connect();
  try {
    await db.query("set hone.throwaway_database = 'yes'");
    await db.query(readFileSync("scripts/ops/insurance-test-studios.sql", "utf8"));
    await db.query("select pg_temp.insurance_test_studio('US', $1, $2, $3)", [seed.ownerEmail, member, seed.studioId]);
  } finally {
    await db.end();
  }
  const client = async (name: string) => (await sql<{ id: string }>("select id from public.clients where studio_id = $1 and name = $2", [seed.studioId, name]))[0].id;
  const visit = async (who: string, status: string) => (await sql<{ id: string }>("select id from public.appointments where client_id = $1 and status = $2 order by starts_at limit 1", [who, status]))[0].id;
  uma = await client("Uma Sample"); sol = await client("Sol Sample");
  done = await visit(uma, "completed"); next = await visit(uma, "confirmed"); solVisit = await visit(sol, "completed");
});
const shot = async (page: Page, info: TestInfo, name: string) => { await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true }); };
const saved = (page: Page, form: string) => expect(page.getByTestId(form).getByRole("status").first()).toBeVisible();
const claimUrl = /\/insurance\/claims\/[0-9a-f-]{36}$/;

async function takeCash(page: Page, visit: string, button: string, amount: string, suggested: string) {
  await page.goto(`/calendar/${visit}`);
  await page.getByTestId("checkout-button").first().click();
  await page.getByRole("button", { name: button }).click();
  const pay = page.getByTestId("split-visit-payments");
  await pay.getByText("Cash", { exact: true }).click();
  await expect(pay.getByLabel(/^Amount/)).toHaveValue(suggested);
  await pay.getByLabel(/^Amount/).fill(amount);
  await pay.getByRole("button", { name: new RegExp(`\\$${amount.replace(".", "\\.")} USD$`) }).click();
  await expect(pay.getByTestId("split-history")).toContainText(`$${amount}`);
}

test("insurance stays hidden until the owner turns it on, then an insurer can be added", async ({ page }, info) => {
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${uma}`);
  await expect(page.getByRole("link", { name: "Insurance", exact: true })).toHaveCount(0);
  await page.goto(`/calendar/${done}`);
  await expect(page.getByTestId("visit-insurance")).toHaveCount(0);

  await page.goto("/settings/insurance");
  await page.getByRole("switch", { name: /Use insurance in this studio/ }).check();
  await page.getByTestId("insurance-settings").getByRole("button", { name: "Save" }).click();
  await saved(page, "insurance-settings");
  await page.reload();
  await expect(page.getByRole("switch", { name: /Use insurance in this studio/ })).toBeChecked();
  await page.getByTestId("payer-form").getByLabel(/^Insurer/).fill("Fictional Life");
  await page.getByTestId("payer-form").getByRole("button", { name: "Add insurer" }).click();
  await expect(page.getByTestId("insurance-payers")).toContainText("Fictional Life");
  await shot(page, info, "settings");
});

test("the client gets coverage, an approval, a letter and a recorded check", async ({ page }, info) => {
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${uma}?tab=insurance`);
  const add = page.getByTestId("case-form");
  await add.getByLabel(/^Insurer/).selectOption({ label: "Fictional Life" });
  await add.getByLabel(/^Member number/).fill("EX-PRIVATE-77");
  await add.getByLabel(/^Coverage starts/).fill("2026-01-01");
  await add.getByText("What the client pays").click();
  await add.getByLabel("Copay").fill("30.00");
  await add.getByText("Diagnosis on record").click();
  await add.getByRole("button", { name: "Add a diagnosis" }).click();
  await add.getByLabel("Code").fill("EX00");
  await add.getByLabel("Diagnosis", { exact: true }).fill("Recorded by the referring doctor");
  await add.getByLabel(/^Recorded by/).fill("Dr Example");
  await add.getByRole("button", { name: "Add insurance" }).click();
  const card = page.getByTestId("insurance-case");
  await expect(card).toContainText("EX-PRIVATE-77");
  await expect(card).toContainText("$30.00");

  await card.getByText("Add an approval").click();
  await card.getByLabel("Approval number").fill("AP-1");
  await card.getByLabel(/^Starts/).fill("2026-01-01");
  await card.getByLabel("Approved", { exact: true }).fill("6");
  await card.getByRole("button", { name: "Add approval" }).click();
  await expect(card).toContainText("left, 1 used, 2 booked");

  const docs = page.getByTestId("document-form");
  await docs.getByLabel(/^Type/).selectOption("approval");
  await expect(docs.getByLabel(/^Belongs to/).locator("option:checked")).toHaveText("Approval AP-1");
  await docs.locator('input[type="file"]').setInputFiles({ name: "approval-letter.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF") });
  await docs.getByRole("button", { name: "Add document" }).click();
  await expect(page.getByTestId("insurance-documents")).toContainText("approval-letter.pdf");
  // Hone's own answer is the one never cached. It sends the reader on to the file store, whose link ends after a minute.
  const opened = await page.request.get((await page.getByTestId("insurance-documents").getByRole("link").first().getAttribute("href"))!, { maxRedirects: 0 });
  expect(opened.status()).toBe(303);
  expect(opened.headers()["cache-control"]).toBe("private, no-store");
  const file = await page.request.get(opened.headers()["location"]);
  expect([file.status(), file.headers()["content-type"]]).toEqual([200, "application/pdf"]);

  await card.getByText("Record a check").click();
  await page.getByTestId("check-form").getByLabel(/^Policy/).selectOption("verified");
  await page.getByTestId("check-form").getByLabel(/^What the insurer said/).selectOption("covered");
  await page.getByTestId("check-form").getByLabel(/^Where the answer came from/).fill("The insurer's phone line");
  await page.getByTestId("check-form").getByRole("button", { name: "Save check" }).click();
  await saved(page, "check-form");
  await shot(page, info, "client");
  await page.goto(`/calendar/${next}`);
  await expect(page.getByTestId("visit-insurance")).toContainText("Verified");
  await shot(page, info, "visit");
});

test("the dashboard and the day list show a word and nothing private", async ({ page }) => {
  await loginAsOwner(page, seed);
  for (const path of ["/dashboard", "/insurance?show=all"]) {
    await page.goto(path);
    await expect(page.getByRole("main")).not.toContainText(/EX-PRIVATE-77|EX00|referring doctor/);
  }
});

test("the copay is taken, then the claim is prepared, listed, sent, part paid, denied, corrected and paid", async ({ page }, info) => {
  test.slow();
  await loginAsOwner(page, seed);
  await takeCash(page, done, "Take the client's part", "30.00", "30.00");
  await shot(page, info, "copay");

  await page.goto(`/calendar/${done}`);
  await page.getByTestId("visit-insurance").getByRole("button", { name: "Prepare claim" }).click();
  await expect(page).toHaveURL(claimUrl);
  await expect(page.getByTestId("claim-details")).toContainText("60 minutes");
  await page.getByRole("button", { name: "Mark ready" }).click();
  await expect(page.getByRole("button", { name: "Record as sent" })).toBeVisible();
  await shot(page, info, "claim");
  const first = page.url();

  await page.getByRole("link", { name: "Superbill for this visit" }).click();
  await expect(page.getByTestId("superbill-balance")).toContainText("$170.00");
  await page.emulateMedia({ media: "print" });
  await expect(page.getByRole("button", { name: /Print/ })).toBeHidden();
  await expect(page.locator("[data-superbill]")).toBeVisible();
  if (test.info().project.name.includes("chromium")) for (const format of ["Letter", "A4"] as const) await page.pdf({ path: info.outputPath(`superbill-${format}.pdf`), format });
  await page.emulateMedia({ media: "screen" });

  const [{ day }] = await sql<{ day: string }>("select service_on::text as day from public.insurance_claims where studio_id = $1", [seed.studioId]);
  await page.goto(`/insurance/month-end?from=${day}&to=${day}`);
  await page.getByRole("button", { name: "Make a list of 1 claim" }).click();
  const lists = page.getByTestId("month-end-lists");
  const sheet = await page.request.get((await lists.getByRole("link", { name: "Download worksheet" }).getAttribute("href"))!);
  expect(sheet.status()).toBe(200);
  expect(await sheet.text()).toContain("EX175");
  await expect(lists).toContainText("Not sent yet");
  await lists.getByText("Record as sent").first().click();
  await page.getByTestId("list-sent").getByLabel(/^Confirmation number/).fill("EX-LIST-1");
  await page.getByTestId("list-sent").getByRole("button", { name: "Record as sent" }).click();
  await expect(lists).toContainText("EX-LIST-1");
  await shot(page, info, "month-end");

  // Part of the money first, then a denial, a correction, and the rest with the agreed write-off.
  await page.goto(first);
  await pay(page, { reference: "EX-PAY-1", paid: "50.00" });
  await expect(page.getByTestId("insurance-payments")).toContainText(/\$50\.00 [A-Z]{3} received/);
  await page.getByTestId("claim-steps").getByRole("button", { name: "Denied" }).click();
  await page.getByLabel("Why was it denied?").fill("The referral is missing");
  await page.getByTestId("claim-denied").getByRole("button", { name: "Denied" }).click();
  await page.getByRole("button", { name: "Correct and send again" }).click();
  await page.getByLabel("What are you correcting?").fill("Added the referral");
  await page.getByTestId("claim-corrected").getByRole("button", { name: "Correct and send again" }).click();
  await expect(page).not.toHaveURL(first);
  await expect(page).toHaveURL(claimUrl);
  await page.getByRole("button", { name: "Mark ready" }).click();
  await page.getByRole("button", { name: "Record as sent" }).click();
  await page.getByTestId("claim-submitted").getByRole("button", { name: "Record as sent" }).click();
  await pay(page, { reference: "EX-PAY-2", paid: "100.00", writtenOff: "20.00", share: "30.00" });
  await expect(page.getByTestId("insurance-payments")).toContainText(/\$20\.00 [A-Z]{3} written off/);
  await expect(page.getByRole("main").getByText("Paid", { exact: true }).first()).toBeVisible();
  // Confirming the share as it stands changes nothing, and the step still closes.
  await page.getByTestId("claim-steps").getByRole("button", { name: "Set the client's share" }).click();
  await page.getByTestId("claim-client_share").getByRole("button", { name: "Set the client's share" }).click();
  await expect(page.getByTestId("claim-steps")).toBeVisible();
  await shot(page, info, "paid");
  await page.goto(first);
  await page.getByText("History", { exact: true }).click();
  await expect(page.getByTestId("claim-history")).toContainText("The referral is missing");
});
async function pay(page: Page, f: { reference: string; paid: string; writtenOff?: string; share?: string }) {
  const form = page.getByTestId("insurance-payment");
  if (!(await form.isVisible())) await page.getByText("Record what the insurer paid").click();
  await form.getByLabel(/^Payment or statement number/).fill(f.reference);
  await form.getByLabel(/^Paid by the insurer/).fill(f.paid);
  if (f.writtenOff) await form.getByLabel(/^Agreed write-off/).fill(f.writtenOff);
  if (f.share) await form.getByLabel(/^The client's share/).fill(f.share);
  await form.getByRole("button", { name: "Record payment" }).click();
  await expect(page.getByTestId("insurance-payments")).toContainText(f.reference);
}

test("Books, the insurance report and commission agree: $180 collected, $72 commission", async ({ page }, info) => {
  await loginAsOwner(page, seed);
  // Constraint: the report counts money in the month of the visit, and yesterday's visit can be in last month.
  const [{ month }] = await sql<{ month: string }>("select to_char(service_on, 'YYYY-MM') as month from public.insurance_claims where studio_id = $1 limit 1", [seed.studioId]);
  await page.goto(`/insurance/report?month=${month}`);
  await expect(page.getByTestId("report-received")).toContainText("$150.00");
  await expect(page.getByTestId("report-received")).toContainText("$180.00");
  await expect(page.getByTestId("report-records")).toContainText("$20.00");
  await shot(page, info, "report");
  await page.getByRole("link", { name: "Open the statement" }).click();
  await expect(page.getByRole("main")).toContainText("$180.00");
  await page.goto("/financials/commissions");
  await expect(page.getByRole("row", { name: /Dana Test/ })).toContainText("$72.00");
});

test("a client who pays without insurance sees nothing new", async ({ page }) => {
  await loginAsOwner(page, seed);
  await page.goto(`/calendar/${solVisit}`);
  await expect(page.getByTestId("visit-insurance")).toHaveCount(0);
  await page.getByTestId("checkout-button").first().click();
  await expect(page.getByTestId("insurance-offer")).toHaveCount(0);
  await expect(page.getByText(/insur/i)).toHaveCount(await page.getByRole("navigation").getByText(/insur/i).count());
});

test("a practitioner sees coverage and never claims or insurer money", async ({ page }) => {
  await loginByMagicLink(page, member);
  await page.goto("/insurance?show=all");
  await expect(page.getByRole("heading", { name: "Insurance", level: 1 })).toBeVisible();
  for (const path of ["/insurance/claims", "/insurance/month-end", "/insurance/report", `/insurance/superbill/${uma}`]) {
    await page.goto(path);
    await expect(page.locator("body")).not.toContainText(/\$\d|EX-PAY|Fictional Life/);
  }
  expect((await page.request.get("/insurance/month-end/worksheet.csv")).status()).toBeGreaterThanOrEqual(400);
});

test("the screens fit a phone and an iPad", async ({ page }, info) => {
  await loginAsOwner(page, seed);
  const [{ id }] = await sql<{ id: string }>("select id from public.insurance_claims where studio_id = $1 order by created_at desc limit 1", [seed.studioId]);
  for (const [device, width, height] of [["phone", 390, 844], ["ipad", 820, 1180]] as const) {
    await page.setViewportSize({ width, height });
    for (const [name, path] of [["day", "/insurance?show=all"], ["claims", "/insurance/claims"], ["claim", `/insurance/claims/${id}`], ["month-end", "/insurance/month-end"], ["report", "/insurance/report"], ["superbill", `/insurance/superbill/${uma}`], ["settings", "/settings/insurance"], ["client", `/clients/${uma}?tab=insurance`]]) {
      await page.goto(path);
      await expect(page.getByRole("heading").first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name} scrolls sideways on the ${device}`).toBeLessThanOrEqual(0);
      await shot(page, info, `${device}-${name}`);
    }
  }
});

test("turning insurance off hides it and keeps the records", async ({ page }) => {
  await loginAsOwner(page, seed);
  await page.goto("/settings/insurance");
  await page.getByRole("switch", { name: /Use insurance in this studio/ }).uncheck();
  await page.getByTestId("insurance-settings").getByRole("button", { name: "Save" }).click();
  await saved(page, "insurance-settings");
  await page.goto(`/calendar/${done}`);
  await expect(page.getByTestId("visit-insurance")).toHaveCount(0);
  expect((await sql<{ n: number }>("select count(*)::int as n from public.insurance_claims where studio_id = $1", [seed.studioId]))[0].n).toBe(2);
});

test("a closed claim names the money without an owner until the visit is self-pay", async ({ page }, info) => {
  const own = await seedE2eStudio();
  const db = new Client({ connectionString: E2E_DB_URL });
  await db.connect();
  try {
    await db.query("set hone.throwaway_database = 'yes'");
    await db.query(readFileSync("scripts/ops/insurance-test-studios.sql", "utf8"));
    await db.query("select pg_temp.insurance_test_studio('CA', $1, null, $2)", [own.ownerEmail, own.studioId]);
  } finally {
    await db.end();
  }
  const [bea] = await sql<{ id: string; visit: string }>("select c.id, c.appointment_id as visit from public.insurance_claims c join public.clients k on k.id = c.client_id where c.studio_id = $1 and k.name = 'Bea Sample'", [own.studioId]);
  const row = page.getByRole("listitem").filter({ hasText: "Bea Sample" });
  await loginAsOwner(page, own);
  await page.goto(`/insurance/claims/${bea.id}`);
  await page.getByTestId("claim-steps").getByRole("button", { name: "Close claim" }).click();
  await expect(page.getByTestId("claim-closed")).toContainText("stays without an owner until someone records the client's share");
  await page.getByLabel("Why are you closing it?").fill("The plan ended");
  await page.getByTestId("claim-closed").getByRole("button", { name: "Close claim" }).click();
  await expect(page.getByTestId("claim-money")).toContainText(/\$170\.00 [A-Z]{3} has no owner yet\. Open the claim again/);
  await shot(page, info, "closed-claim");
  await page.goto("/insurance/claims?show=all");
  await expect(row).toContainText(/\$170\.00 [A-Z]{3} isn't assigned to anyone/);
  await shot(page, info, "closed-list");

  await page.goto(`/calendar/${bea.visit}`);
  await shot(page, info, "closed-visit");
  await page.getByTestId("visit-insurance").getByText("Change for this visit").click();
  await page.getByTestId("visit-insurance-form").getByLabel(/^Who pays/).selectOption("");
  await page.getByTestId("visit-insurance-form").getByRole("button", { name: "Save" }).click();
  await saved(page, "visit-insurance-form");

  await page.goto(`/insurance/claims/${bea.id}`);
  await expect(page.getByTestId("claim-money")).toContainText("$200.00");
  await expect(page.getByTestId("claim-money")).not.toContainText(/no owner|assigned to anyone/);
  await expect(page.getByTestId("claim-money")).toContainText("Client owes$170.00");
  await page.goto("/insurance/claims?show=all");
  await expect(row).toBeVisible();
  await expect(row).not.toContainText("assigned to anyone");
  await expect(row).toContainText(/The client owes \$170\.00/);
  await shot(page, info, "self-pay-list");
});
