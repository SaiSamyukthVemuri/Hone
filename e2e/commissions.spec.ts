import { readFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { Client } from "pg";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { E2E_DB_URL } from "./helpers/local-env";
import { expectPathRefused, signInWithMagicLink } from "./helpers/desk";
import { seedE2eStudio, seedNoStudioAuthUser, sql, type E2eSeed } from "./helpers/seed";

// The same made-up studio Sam tests on Kappa (scripts/ops/commission-test-studio.sql), driven through the real screens.
let seed: E2eSeed;
let member: string, second: string, desk: string;
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  seed = await seedE2eStudio();
  [member, second, desk] = [(await seedNoStudioAuthUser()).email, (await seedNoStudioAuthUser()).email, (await seedNoStudioAuthUser()).email];
  const db = new Client({ connectionString: E2E_DB_URL });
  await db.connect();
  try {
    await db.query("set hone.throwaway_database = 'yes'");
    await db.query(readFileSync("scripts/ops/commission-test-studio.sql", "utf8"));
    await db.query("select pg_temp.commission_test_studio($1, $2, $3, $4, $5)", [seed.ownerEmail, member, seed.studioId, second, desk]);
  } finally {
    await db.end();
  }
});
const shot = async (page: Page, info: TestInfo, name: string) => { await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true }); };
const row = (page: Page, name: string) => page.getByRole("row", { name: new RegExp(name) });

test("the owner reads the totals, opens a person and sees how one amount was worked out", async ({ page }, info) => {
  await loginAsOwner(page, seed);
  await page.goto("/dashboard");
  await page.getByTestId("nav-business").click();
  await page.getByTestId("nav-business-commissions").click();
  await expect(page.getByRole("heading", { name: "Commissions", level: 1 })).toBeVisible();
  await expect(page.getByTestId("commission-review-notice")).toContainText("3 visits need an answer from you");
  await expect(row(page, "Cleo Test")).toContainText("$420.00");
  await expect(row(page, "Ava Test")).toContainText("$334.00");
  await shot(page, info, "report");

  await page.getByRole("link", { name: "Last month" }).click();
  await expect(row(page, "Cleo Test")).toContainText("$2,240.00");
  await page.reload();
  await expect(row(page, "Cleo Test")).toContainText("$2,240.00");
  await row(page, "Cleo Test").getByRole("link").click();
  await expect(page.getByRole("heading", { name: "Cleo Test", level: 1 })).toBeVisible();
  await page.getByTestId("commission-entries").locator("summary").first().click();
  await expect(page.getByTestId("commission-entries")).toContainText("45% above $5,000.00 in a month");
  await shot(page, info, "person");

  const file = await page.request.get("/financials/commissions/export.csv?range=last-month");
  expect(file.status()).toBe(200);
  expect(await file.text()).toContain("Cleo Test");
  expect(await file.text()).not.toContain("Sample Client");
});

test("a rate can't pass 100%, shows a preview, and warns before it changes visits already counted", async ({ page }, info) => {
  await loginAsOwner(page, seed);
  await page.goto("/settings/team/commissions");
  await shot(page, info, "settings");
  await page.getByRole("link", { name: "See commissions" }).click();
  await row(page, "Ben Test").getByRole("link", { name: "Ben Test" }).click();
  await page.getByRole("link", { name: "Change", exact: true }).click();
  const more = page.getByRole("button", { name: "More conditions" });
  await expect(page.getByTestId("agreement-editor")).toBeVisible();
  await shot(page, info, "rate-form");
  if (await more.isVisible()) await more.click();
  const rate = page.getByLabel("Rate for everything else, in percent");
  await expect(rate).toHaveValue("35");
  await rate.fill("120");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("agreement-editor").getByRole("alert")).toContainText("between 0% and 100%");
  await rate.fill("50");
  await page.getByLabel("Client pays, before tax").fill("200");
  await expect(page.getByTestId("agreement-preview")).toContainText("$100.00");
  await shot(page, info, "rate-editor");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  await expect(dialog).toContainText("Ben Test: 2 visits");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/financials\/commissions$/);
  await row(page, "Ben Test").getByRole("link", { name: "Ben Test" }).click();
  await expect(page.getByText("50%").first()).toBeVisible();
});

test("the owner says who did a visit, splits a shared one and the amounts follow", async ({ page }, info) => {
  await loginAsOwner(page, seed);
  await page.goto("/financials/commissions/review");
  await expect(page.getByTestId("review-people").locator("> li")).toHaveCount(3);
  await shot(page, info, "review");
  const shared = page.getByTestId("review-people").locator("> li").filter({ hasText: "Ava Test (60 min)" }).filter({ hasText: "Ben Test (30 min)" });
  await shared.getByRole("button", { name: "Change" }).click();
  await shared.getByLabel("Commission rate").selectOption("pool");
  await shared.getByLabel("Shared pool (% of the payment)").fill("140");
  await shared.getByRole("button", { name: "Save who did it" }).click();
  await expect(shared.getByRole("alert")).toContainText("between 0% and 100%");
  await shared.getByLabel("Shared pool (% of the payment)").fill("40");
  await expect(shared).toContainText("$80.00");
  await shot(page, info, "shared-visit");
  await shared.getByRole("button", { name: "Save who did it" }).click();
  await expect(page.getByTestId("review-people").locator("> li")).toHaveCount(2);
  await page.getByRole("button", { name: "Select all with a suggestion" }).click();
  await page.getByRole("button", { name: "Confirm 2 visits" }).click();
  await expect(page.getByText("Nothing needs an answer")).toBeVisible();
});

test("a statement is finalized once, marked as paid once, and prints without client names", async ({ page }, info) => {
  await loginAsOwner(page, seed);
  await page.goto("/financials/commissions");
  await row(page, "Ben Test").getByRole("link").click();
  await page.getByTestId("next-statement-cad").getByRole("button", { name: "Finalize without paying" }).click();
  await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "Finalize statement" }).click();
  await expect(page.getByTestId("statement-total")).toHaveText("$132.50");
  await expect(page.getByTestId("statement-sheet")).not.toContainText("Sample Client");
  await shot(page, info, "statement");
  await page.getByRole("button", { name: "Mark $132.50 as paid" }).click();
  await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "Mark as paid", exact: true }).click();
  await expect(page.getByText("You marked $132.50 as paid")).toBeVisible();
  await expect(page.getByRole("button", { name: "Mark $132.50 as paid" })).toHaveCount(0);
  await page.emulateMedia({ media: "print" });
  await expect(page.getByRole("button", { name: "Print / Save as PDF" })).toBeHidden();
  await expect(page.getByTestId("statement-total")).toBeVisible();
});

test("an open period is made final and marked as paid in one step", async ({ page }) => {
  await loginAsOwner(page, seed);
  await page.goto("/financials/commissions");
  await row(page, "Cleo Test").getByRole("link", { name: "Cleo Test" }).click();
  const pay = page.getByTestId("next-statement-cad").getByRole("button", { name: /^Mark .* as paid$/ });
  const label = await pay.innerText();
  await pay.click();
  await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "Mark as paid", exact: true }).click();
  await expect(page.getByRole("button", { name: label, exact: true })).toHaveCount(0);
  await page.getByText("Statements", { exact: true }).click();
  await expect(page.getByTestId("commission-statements")).toContainText("Paid");
});

test("a practitioner sees their own earnings and nothing of anyone else's", async ({ page }, info) => {
  await loginByMagicLink(page, member);
  await page.goto("/dashboard");
  await page.getByTestId("nav-earnings").click();
  await expect(page.getByRole("heading", { name: "My earnings" })).toBeVisible();
  await expect(page.getByTestId("commission-totals")).toContainText("$414.00");
  await expect(page.getByRole("main")).not.toContainText(/Ben Test|Cleo Test|Sample Client|pool/i);
  await shot(page, info, "own-earnings");
  await page.goto("/financials/commissions");
  await expect(page.getByText("Only the studio owner can see commissions.")).toBeVisible();
  expect((await page.request.get("/financials/commissions/export.csv")).status()).toBe(403);
});

test("the second practitioner sees only their own too, and no statement of a colleague", async ({ page }, info) => {
  const [avas] = await sql<{ id: string }>(`select s.id from public.commission_statements s join public.practitioners p on p.id = s.practitioner_id where s.studio_id = $1 and p.display_name = 'Ava Test' limit 1`, [seed.studioId]);
  await loginByMagicLink(page, second);
  await page.goto("/earnings");
  await expect(page.getByRole("heading", { name: "My earnings" })).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText(/Ava Test|Cleo Test|Sample Client|pool/i);
  await shot(page, info, "own-earnings-second");
  await page.goto(`/earnings/statements/${avas.id}`);
  await expect(page.locator("body")).not.toContainText(/Ava Test|\$156\.00|\$240\.00/);
  expect((await page.request.get(`/financials/commissions/statements/${avas.id}/export.csv`)).status()).not.toBe(200);
});

test("the front desk is refused", async ({ page }) => {
  await signInWithMagicLink(page, desk);
  await page.waitForURL(/\/desk(?:\?|$)/);
  for (const path of ["/financials/commissions", "/financials/commissions/review", "/settings/team/commissions", "/earnings"]) await expectPathRefused(page, path);
  const file = await page.request.get("/financials/commissions/export.csv");
  expect(await file.text()).not.toMatch(/Ava Test|Ben Test|Cleo Test/);
});

test("another studio's owner, with commissions on, gets nothing of this studio", async ({ page }) => {
  const other = await seedE2eStudio();
  await sql(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('commissions', $1) on conflict do nothing`, [other.studioId]);
  const [any] = await sql<{ id: string; practitioner_id: string }>(`select id, practitioner_id from public.commission_statements where studio_id = $1 limit 1`, [seed.studioId]);
  await loginAsOwner(page, other);
  for (const path of ["/financials/commissions", `/financials/commissions/${any.practitioner_id}`, `/financials/commissions/statements/${any.id}`, "/settings/team/commissions"]) {
    await page.goto(path);
    await expect(page.locator("body")).not.toContainText(/Ava Test|Ben Test|Cleo Test|Sample Client/);
  }
  expect((await page.request.get(`/financials/commissions/statements/${any.id}/export.csv`)).status()).not.toBe(200);
});

test("the pages fit a phone", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginAsOwner(page, seed);
  for (const [name, path] of [["report", "/financials/commissions"], ["review", "/financials/commissions/review"], ["settings", "/settings/team/commissions"]]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: name === "settings" ? 2 : 1 }).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name} scrolls sideways`).toBeLessThanOrEqual(0);
    await shot(page, info, `phone-${name}`);
  }
});
