import path from "node:path";
import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { localDateString, utcInstantFromLocal } from "../lib/booking/tz";
import { monthLabel, rangeText, shortDate } from "../lib/practice-finance/format";
import { monthEnd } from "../lib/practice-finance/period";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { seedE2eDashboardClient, seedE2eMember, seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";

const FIXTURE = path.join(__dirname, "../tests/lib/practice-finance/fixtures/willow-notion-columns-synthetic.csv");
const RECEIPT = path.join(__dirname, "../tests/lib/practice-finance/fixtures/receipt-synthetic.png");
const SHOTS = process.env.BOOKS_SHOTS_DIR ?? "test-results/books-shots";
const TABS = ["Overview", "Profitability", "Expenses", "Profit and loss", "Budgets", "Export for accountant"] as const;

type Studio = E2eSeed & { ownerPractitionerId: string };
let cad: Studio;
let usd: Studio;


async function studio(country: "CA" | "US", currency: "cad" | "usd", registered: boolean): Promise<Studio> {
  const s = await seedE2eStudio();
  const [owner] = await sql<{ id: string }>("select id from public.practitioners where studio_id = $1 and role = 'owner'", [s.studioId]);
  await sql("update public.studios set timezone = $2 where id = $1", [s.studioId, country === "CA" ? "America/Toronto" : "America/Los_Angeles"]);
  await sql("insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference) values ($1, $2, $3, 'operator', 'synthetic books acceptance')", [s.studioId, country, currency]);
  if (registered) await sql("insert into public.studio_tax_settings (studio_id, version, created_by_kind, created_by_practitioner_id, registration_number, collection) values ($1, 1, 'owner', $2, '123456789RT0001', 'off')", [s.studioId, owner!.id]);
  return { ...s, ownerPractitionerId: owner!.id };
}

test.beforeAll(async () => {
  const [t] = await sql<{ n: number }>("select count(*)::int n from pg_tables where schemaname = 'public' and tablename = 'practice_import_batches'");
  expect(t?.n, "Books migrations 0569 and 0570 must be applied").toBe(1);
  cad = await studio("CA", "cad", true);
  usd = await studio("US", "usd", false);
});
const books = (page: Page) => page.goto("/financials/books");
const tab = (page: Page, name: string) => page.getByRole("navigation", { name: "Books sections" }).getByRole("button", { name: new RegExp(`^${name}`) }).click();
const dialog = (page: Page) => page.getByRole("dialog");
const projectName = () => test.info().project.name;

async function noHorizontalScroll(page: Page, where: string) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(over, `${where}: page scrolls sideways by ${over}px`).toBeLessThanOrEqual(1);
}

async function axe(page: Page, where: string) {
  await page.addScriptTag({ path: path.join(process.cwd(), "node_modules/axe-core/axe.min.js") });
  const result = await page.evaluate(async () => {
    const r = await (window as unknown as { axe: { run: (ctx: unknown, opts: unknown) => Promise<{ violations: Array<{ id: string; impact: string; nodes: Array<{ target: string[]; failureSummary: string }> }> }> } }).axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] } });
    return r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.slice(0, 3).map((n) => `${n.target.join(" ")}: ${n.failureSummary.split("\n")[1] ?? ""}`) }));
  });
  expect(result, `${where}: ${JSON.stringify(result, null, 1)}`).toEqual([]);
}

async function addExpense(page: Page, fill: { vendor: string; total: string; category: string; foreign?: { currency: string; amount: string }; receipt?: boolean }) {
  await page.getByRole("button", { name: "Add expense", exact: true }).first().click();
  const d = dialog(page);
  await d.getByLabel("Paid to").fill(fill.vendor);
  await d.getByRole("combobox", { name: /^Category/ }).selectOption({ label: fill.category });
  await d.getByLabel(/^Total paid|^Amount your bank/).fill(fill.total);
  if (fill.receipt) {
    await d.getByLabel("Receipt file").setInputFiles(RECEIPT);
    await expect(d.getByRole("button", { name: "Replace receipt" })).toBeVisible({ timeout: 20_000 });
  }
  if (fill.foreign) {
    await d.getByText("More options").click();
    await d.getByLabel("Bought in another currency").check();
    await d.getByLabel("Currency on the receipt").selectOption(fill.foreign.currency);
    await d.getByLabel(/^Amount on the receipt/).fill(fill.foreign.amount);
    await d.getByLabel(/^Amount your bank/).fill(fill.total);
  }
  await d.getByRole("button", { name: "Save expense" }).click();
  await expect(dialog(page)).toHaveCount(0, { timeout: 20_000 });
}

test.describe("Books acceptance in a real browser", () => {
  test("the Canadian studio: plain amounts are CAD, a US purchase keeps both amounts, and a receipt lands in its private folder", async ({ page }) => {
    await loginAsOwner(page, cad);
    await books(page);
    const tag = randomUUID().slice(0, 6);
    await addExpense(page, { vendor: `Synthetic Insurance ${tag}`, total: "85.00", category: "Insurance", receipt: true });
    await addExpense(page, { vendor: `Synthetic US Probes ${tag}`, total: "301.42", category: "Supplies & Equipment", foreign: { currency: "USD", amount: "215.70" } });
    const rows = await sql<{ vendor: string; currency: string; total_cents: string; original_currency: string | null; original_amount_cents: string | null; receipt_id: string | null }>(
      "select vendor, currency, total_cents, original_currency, original_amount_cents, receipt_id from public.practice_expenses where studio_id = $1 and vendor like $2 order by vendor", [cad.studioId, `%${tag}`]);
    expect(rows.map((r) => [r.vendor.split(" ")[1], r.currency, r.total_cents, r.original_currency, r.original_amount_cents])).toEqual([["Insurance", "CAD", "8500", null, null], ["US", "CAD", "30142", "USD", "21570"]]);
    const receipt = rows[0]!.receipt_id;
    expect(receipt).not.toBeNull();
    const [file] = await sql<{ storage_path: string }>("select storage_path from public.practice_expense_receipts where id = $1", [receipt]);
    expect(file!.storage_path.startsWith(`${cad.studioId}/`)).toBe(true);
    const [object] = await sql<{ n: number }>("select count(*)::int n from storage.objects where bucket_id = 'practice-receipts' and name = $1", [file!.storage_path]);
    expect(object!.n).toBe(1);
  });

  test("the Canadian studio: Willow's Notion export imports with the bank amount, refuses month 2026-13, and undoes cleanly", async ({ page }) => {
    test.skip(!["chromium", "books-desktop-chromium"].includes(projectName()), "One import per run keeps the studio's books predictable.");
    await loginAsOwner(page, cad);
    await books(page);
    await tab(page, "Expenses");
    await page.getByRole("group", { name: "Expenses sections" }).getByRole("button", { name: "Import from Notion" }).click();
    await page.locator('input[type="file"][accept*="csv"]').setInputFiles(FIXTURE);
    await expect(page.getByText("isn't a real month").first()).toBeVisible();
    await expect(page.getByText("Not in CAD: US$29.00")).toBeVisible();
    await page.getByLabel("Bank amount in CAD for row 5").fill("39.12");
    await expect(page.getByText("All 14 rows, $20,092.12 in the file, are accounted for.")).toBeVisible();
    await page.getByRole("button", { name: "Import 9 rows" }).click();
    await expect(page.getByText(/Imported 5 expenses and 4 income rows/)).toBeVisible({ timeout: 30_000 });
    const [batch] = await sql<{ id: string; fingerprint: string }>("select id, fingerprint from public.practice_import_batches where studio_id = $1 order by created_at desc limit 1", [cad.studioId]);
    expect(batch!.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    const imported = await sql<{ currency: string; n: number; total: string; foreign: number; refunds: number }>(
      "select currency, count(*)::int n, sum(total_cents)::text total, count(original_currency)::int foreign, count(*) filter (where total_cents < 0)::int refunds from public.practice_expenses where import_batch_id = $1 group by currency", [batch!.id]);
    expect(imported).toEqual([{ currency: "CAD", n: 5, total: String(21570 + 209050 + 8500 + 3912 - 4520), foreign: 1, refunds: 1 }]);
    const income = await sql<{ amount_cents: string }>("select amount_cents from public.practice_external_income where import_batch_id = $1 order by amount_cents", [batch!.id]);
    expect(income.map((r) => r.amount_cents)).toEqual(["-2500", "14000", "812000", "940000"]);
    await page.getByRole("button", { name: "Undo import" }).first().click();
    await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "Undo import" }).click();
    await expect(page.getByText("Import undone.")).toBeVisible();
    const [left] = await sql<{ n: number }>("select count(*)::int n from public.practice_expenses where import_batch_id = $1 and voided_at is null", [batch!.id]);
    expect(left!.n).toBe(0);
  });

  test("the Canadian studio: a record stored in US dollars pauses reports until its CAD amount is entered", async ({ page }) => {
    test.skip(!["chromium", "books-desktop-chromium"].includes(projectName()), "Changes the studio's books; run once.");
    await sql("insert into public.practice_expenses (studio_id, client_request_id, incurred_on, vendor, category_key, total_cents, tax_cents, tax_recoverable, currency, payment_method, created_by) values ($1, $2, current_date - 1, 'Synthetic stored in USD', 'software', 2900, 0, false, 'USD', 'card', $3)", [cad.studioId, randomUUID(), cad.ownerPractitionerId]);
    await loginAsOwner(page, cad);
    await books(page);
    await expect(page.getByText("Reports are paused until these are in CAD")).toBeVisible();
    await expect(page.getByText("Spending by category")).toHaveCount(0);
    await page.getByLabel("Amount in CAD").fill("39.12");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Reports are paused")).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByText("Spending by category")).toBeVisible();
    const [row] = await sql<{ currency: string; total_cents: string; original_currency: string; original_amount_cents: string }>("select currency, total_cents, original_currency, original_amount_cents from public.practice_expenses where studio_id = $1 and vendor = 'Synthetic stored in USD'", [cad.studioId]);
    expect(row).toEqual({ currency: "CAD", total_cents: "3912", original_currency: "USD", original_amount_cents: "2900" });
    const [audit] = await sql<{ n: number }>("select count(*)::int n from public.practice_finance_audit where studio_id = $1 and action = 'reconcile_currency'", [cad.studioId]);
    expect(audit!.n).toBe(1);
  });

  test("the US studio: plain amounts are USD with no setting, sales tax is a cost, and a Canadian purchase is the foreign one", async ({ page }) => {
    await loginAsOwner(page, usd);
    await books(page);
    await expect(page.getByText(/Amounts in USD/)).toBeVisible();
    const tag = randomUUID().slice(0, 6);
    await page.getByRole("button", { name: "Add expense", exact: true }).first().click();
    await dialog(page).getByText("More options").click();
    await expect(dialog(page).getByText("Sales tax you pay is counted as part of the cost.")).toBeVisible();
    await expect(dialog(page).getByLabel(/claim this .* back/)).toHaveCount(0);
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await addExpense(page, { vendor: `Synthetic Rent ${tag}`, total: "97.61", category: "Rent and Deposits" });
    await addExpense(page, { vendor: `Synthetic Toronto Supplier ${tag}`, total: "50.00", category: "Supplies & Equipment", foreign: { currency: "CAD", amount: "68.00" } });
    const rows = await sql<{ currency: string; total_cents: string; original_currency: string | null; tax_recoverable: boolean }>("select currency, total_cents, original_currency, tax_recoverable from public.practice_expenses where studio_id = $1 and vendor like $2 order by vendor", [usd.studioId, `%${tag}`]);
    expect(rows).toEqual([{ currency: "USD", total_cents: "9761", original_currency: null, tax_recoverable: false }, { currency: "USD", total_cents: "5000", original_currency: "CAD", tax_recoverable: false }]);
    await expect(page.getByText(/Amounts in USD/)).toBeVisible();
    await expect(page.getByText("Reports are paused")).toHaveCount(0);
  });

  test("staff in either studio can't see Books", async ({ page }) => {
    test.skip(!["chromium", "books-desktop-chromium"].includes(projectName()), "Role check; run once.");
    const member = await seedE2eMember(cad);
    await loginByMagicLink(page, member.email);
    await books(page);
    await expect(page.getByText("Only the studio owner can see the studio's books.")).toBeVisible();
    await expect(page.getByText("Amounts in CAD")).toHaveCount(0);
  });
  test("the Canadian studio, with its books filled in: every tab renders, fits the screen and passes accessibility and contrast checks", async ({ page }) => {
    await loginAsOwner(page, cad);
    await books(page);
    await expect(page.getByRole("heading", { name: "Books" })).toBeVisible();
    await expect(page.getByText(/Amounts in CAD/)).toBeVisible();
    for (const name of TABS) {
      await tab(page, name);
      await page.waitForTimeout(300);
      await noHorizontalScroll(page, name);
      await page.screenshot({ path: `${SHOTS}/${projectName()}/${name.replace(/ /g, "-").toLowerCase()}.png`, fullPage: true });
      await axe(page, name);
    }
    await tab(page, "Expenses");
    for (const section of ["Income outside Hone", "Categories", "Import from Notion"]) {
      const b = page.getByRole("group", { name: "Expenses sections" }).getByRole("button", { name: section });
      if ((await b.count()) === 0) continue;
      await b.click();
      await noHorizontalScroll(page, section);
      await axe(page, section);
    }
    await page.getByRole("button", { name: "Add expense", exact: true }).first().click();
    await expect(dialog(page)).toBeVisible();
    await noHorizontalScroll(page, "Add expense");
    await page.screenshot({ path: `${SHOTS}/${projectName()}/add-expense.png` });
    await axe(page, "Add expense dialog");
  });

});

test("custom income labels persist for one owner and stay out of the other studio", async ({ page }) => {
  const local = await studio("CA", "cad", false);
  await loginAsOwner(page, local);
  await books(page);
  await tab(page, "Expenses");
  const section = (name: string) => page.getByRole("group", { name: "Expenses sections" }).getByRole("button", { name, exact: true }).click();
  await section("Categories");
  await page.getByLabel("New category", { exact: true }).fill("Studio training");
  await page.getByLabel("Reports as").selectOption("income");
  await page.getByRole("button", { name: "Add category", exact: true }).click();
  await expect(page.getByRole("button", { name: "Rename Studio training" })).toBeVisible();
  await page.getByRole("button", { name: "Rename Retail" }).click();
  await page.getByLabel("New name for Retail").fill("Product sales");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Rename Product sales" })).toBeVisible();
  await page.reload();
  await tab(page, "Expenses");
  await section("Income outside Hone");
  const picker = page.getByLabel("Income category");
  await expect(picker.locator("option")).toContainText(["Product sales", "Studio training"]);
  await expect(picker.locator('option[value="supplies"]')).toHaveCount(0);
  await loginAsOwner(page, usd);
  await books(page);
  await tab(page, "Expenses");
  await section("Income outside Hone");
  await expect(picker.locator('option[value="retail"]')).toHaveText("Retail");
  await expect(picker.locator('option[value="custom_studio_training"]')).toHaveCount(0);
});

test("the business figures agree: equal days beside last year, waived visits out of the average, and visits with no price named", async ({ page }) => {
  const today = localDateString(new Date(), "America/Toronto");
  const first = `${today.slice(0, 8)}01`;
  const last = monthEnd(today.slice(0, 7));
  // Constraint: on the last day of a month nothing can be dated later in it, so those checks are left out.
  const laterDays = today !== last;
  const lastYear = (d: string) => `${Number(d.slice(0, 4)) - 1}${d.slice(4)}`.replace(/-02-29$/, "-02-28");
  const s = await studio("CA", "cad", false);
  const { clientId } = await seedE2eDashboardClient(s, { label: "Business figures", withEmail: false });
  const [service] = await sql<{ id: string }>("insert into public.services (studio_id, name, modality, default_duration_minutes, price_cents, active) values ($1, 'Synthetic priced visit', 'electrolysis', 60, 50000, true) returning id", [s.studioId]);
  const visit = async (date: string, time: string, serviceId: string | null, method: string, cents: number) => {
    const starts = utcInstantFromLocal(date, time, "America/Toronto").toISOString();
    const [a] = await sql<{ id: string }>(
      `insert into public.appointments (studio_id, client_id, practitioner_id, service_id, starts_at, ends_at, duration_minutes, status)
       values ($1, $2, $3, $4, $5::timestamptz, $5::timestamptz + interval '60 minutes', 60, 'completed') returning id`,
      [s.studioId, clientId, s.ownerPractitionerId, serviceId, starts]);
    await sql("insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, currency, quoted_amount_cents, recorded_by_practitioner_id) values ($1, $2, $3, $4, 'cad', $4, $5)", [s.studioId, a!.id, method, cents, s.ownerPractitionerId]);
  };
  await visit(first, "09:00", service!.id, "paid_cash", 50000);
  await visit(first, "11:00", null, "waived", 8000);
  if (laterDays) await visit(last, "09:00", service!.id, "paid_cash", 40000);
  await visit(lastYear(first), "09:00", service!.id, "paid_cash", 50000);
  const lastYearEnd = monthEnd(lastYear(first).slice(0, 7));
  // Constraint: on 28 February of a leap year, last year's month has no later day to leave out.
  const sameWholeMonth = lastYear(today) === lastYearEnd;
  if (!sameWholeMonth) await visit(lastYearEnd, "09:00", service!.id, "paid_cash", 30000);
  const days = rangeText({ start: first, end: today });
  const daysLastYear = rangeText({ start: lastYear(first), end: lastYear(today) });
  const main = page.locator("main");

  await loginAsOwner(page, s);
  await books(page);
  await expect(main).toContainText(`Changes compare ${days} with`);
  await expect(page.getByRole("button", { name: /^Money in/ }).first()).toContainText(laterDays ? "$900.00" : "$500.00");
  const activity = (label: string) => main.locator("dl > div").filter({ hasText: label }).locator("dd");
  await expect(activity("Paid visits")).toHaveText(laterDays ? "2" : "1");
  await expect(activity("Average visit")).toHaveText(laterDays ? "$450.00" : "$500.00");
  await page.getByRole("button", { name: "Year over year" }).click();
  await expect(main).toContainText(`${days} against ${daysLastYear}: No change`);
  if (laterDays) await expect(main).toContainText(`The ${monthLabel(today.slice(0, 7))} bar includes $400.00 dated after ${shortDate(today)}.`);
  else await expect(main).not.toContainText("dated after");
  await noHorizontalScroll(page, "Year over year");

  await tab(page, "Profit and loss");
  await expect(page.locator("thead th")).toHaveText(["Line", "Total", ...(laterDays ? [`Up to today${days}`] : []), `${sameWholeMonth ? "Same period last year" : "Same days last year"}${daysLastYear}`]);
  await expect(page.locator("tbody tr").filter({ hasText: /^Net revenue/ }).locator("td")).toHaveText(laterDays ? ["$900.00", "$500.00", "$500.00"] : ["$500.00", "$500.00"]);
  await noHorizontalScroll(page, "Profit and loss");
  await axe(page, "Profit and loss with equal days");
  await page.locator("#pf-period").selectOption("last-month");
  await expect(page.locator("thead")).not.toContainText("Up to today");

  await page.goto(`/financials/analytics?period=custom&from=${first}&to=${today}`);
  await expect(page.locator('[data-figure="ov-avgpaid"]')).toContainText("$500.00");
  await expect(page.locator('[data-figure="ov-avgpaid"]')).toContainText("Waived and fully refunded visits are left out.");

  await page.goto("/financials?period=month");
  await expect(main.getByText("1 visit has no price and is left out.", { exact: true })).toHaveCount(2);
});
