import { test, expect, type Locator, type Page } from "@playwright/test";
import {
  getOwnerPractitionerId,
  seedConfirmedAppointment,
  seedE2eStudio,
  sql,
  type E2eSeed,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
const T = 20_000;
const PAGE_SIZE = 25;
async function seedDirectory(): Promise<E2eSeed> {
  const seed = await seedE2eStudio();
  await sql(
    `insert into public.clients (id, studio_id, name, email)
     select gen_random_uuid(), $1, 'Journey ' || lpad(n::text, 2, '0'), 'journey-' || $2 || '-' || n || '@harness.local'
       from generate_series(1, 60) n`,
    [seed.studioId, seed.runId],
  );
  const practitionerId = await getOwnerPractitionerId(seed.studioId);
  const names = ["Journey 01", "Journey 02", "Journey 03", "Journey 04"];
  const ids = await sql<{ id: string; name: string }>(
    `select id, name from public.clients where studio_id = $1 and name = any($2::text[]) order by name`,
    [seed.studioId, names],
  );
  for (const [i, c] of ids.entries()) {
    const day = 2 + i;
    const start = new Date(Date.now() + day * 86_400_000);
    start.setUTCMinutes(0, 0, 0);
    await seedConfirmedAppointment(
      seed.studioId,
      practitionerId,
      c.id,
      start.toISOString(),
      new Date(start.getTime() + 3_600_000).toISOString(),
    );
  }
  return seed;
}
const search = (page: Page) => page.getByRole("searchbox", { name: "Search clients" });
const filter = (page: Page, name: string) => page.getByRole("checkbox", { name });
const sort = (page: Page) => page.getByRole("combobox", { name: "Sort by" });
const lastVisit = (page: Page) => page.getByRole("combobox", { name: "Last visit" });
const rowLinks = (page: Page) => page.locator('a[id^="client-open-"]');
const pageOf = (page: Page) => page.getByText(/^Page \d+ of \d+$/);
async function scrollY(page: Page): Promise<number> {
  return page.evaluate(() => window.scrollY);
}
async function top(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!.y;
}
function chip(page: Page, control: Locator): Locator {
  return page.locator("label", { has: control });
}
function params(page: Page): URLSearchParams {
  return new URL(page.url()).searchParams;
}
async function applyFilter(page: Page, name: string) {
  const before = await scrollY(page);
  await chip(page, filter(page, name)).click();
  await expect(filter(page, name)).toBeChecked();
  expect(await scrollY(page)).toBe(before);
}
test.describe("clients directory: one real click journey (HON-58)", () => {
  test("an intake beyond a full page of forms stays visible before and after the review filter", async ({ page }) => {
    test.setTimeout(120_000);
    const seed = await seedE2eStudio();
    const clients = await sql<{ id: string; name: string }>(
      `insert into public.clients (studio_id, name) values ($1, 'Intake Alpha'), ($1, 'Intake Beyond')
       returning id, name`,
      [seed.studioId],
    );
    const first = clients.find((c) => c.name === "Intake Alpha");
    const beyond = clients.find((c) => c.name === "Intake Beyond");
    if (!first || !beyond) throw new Error("Missing intake fixtures");
    await sql(
      `insert into public.client_intake_forms (studio_id, client_id, status, created_at)
       select $1, $2, 'in_progress', now() - interval '1 hour' from generate_series(1, 1000)`,
      [seed.studioId, first.id],
    );
    await sql(
      `insert into public.client_intake_forms (studio_id, client_id, status, created_at, submitted_at)
       values ($1, $2, 'submitted', now() - interval '1 day', now() - interval '1 day')`,
      [seed.studioId, beyond.id],
    );

    await loginAsOwner(page, seed);
    await page.goto("/clients");
    const awaiting = page.locator(`#client-${beyond.id}`).getByText("Awaiting review", { exact: true });
    await expect(rowLinks(page)).toHaveCount(2, { timeout: T });
    await expect(awaiting).toBeVisible({ timeout: T });
    await applyFilter(page, "Intake needs review");
    await expect(page).toHaveURL(/[?&]filter=intake_review/, { timeout: T });
    await expect(rowLinks(page)).toHaveCount(1, { timeout: T });
    await expect(rowLinks(page)).toHaveAttribute("id", `client-open-${beyond.id}`);
    await page.reload();
    await expect(filter(page, "Intake needs review")).toBeChecked({ timeout: T });
    await expect(rowLinks(page)).toHaveCount(1);
    await expect(awaiting).toBeVisible({ timeout: T });
    const forms = await sql<{ status: string; total: number }>(
      `select status, count(*)::int as total from public.client_intake_forms
       where studio_id = $1 and deleted_at is null group by status order by status`,
      [seed.studioId],
    );
    expect(forms).toEqual([{ status: "in_progress", total: 1000 }, { status: "submitted", total: 1 }]);
  });

  test("desktop: search > filter > sort > page > open > book > back > close > Escape > clear", async ({ page }) => {
    test.setTimeout(120_000);
    const seed = await seedDirectory();
    await loginAsOwner(page, seed);
    await page.goto("/clients");
    await expect(page.getByRole("heading", { name: "Clients" })).toBeVisible({ timeout: T });
    await expect(page.getByText("60 clients · showing 1–25")).toBeVisible({ timeout: T });
    await search(page).fill("journey");
    await search(page).press("Enter");
    await expect(page).toHaveURL(/[?&]q=journey/, { timeout: T });
    await expect(page.getByText("60 matches · showing 1–25")).toBeVisible({ timeout: T });
    await expect(search(page)).toHaveValue("journey");
    expect(new URL(page.url()).hash).toBe("");
    await applyFilter(page, "No upcoming appointment");
    await expect(page).toHaveURL(/filter=no_upcoming/, { timeout: T });
    await expect(page.getByText("56 matches · showing 1–25")).toBeVisible({ timeout: T });
    await expect(filter(page, "No upcoming appointment")).toBeFocused();
    await expect(search(page)).toHaveValue("journey");
    await expect(page.getByText("Showing:")).toBeVisible();
    await expect(page.getByRole("search").getByRole("link", { name: "Clear search and filters" })).toBeVisible();
    await sort(page).selectOption("next");
    await expect(page).toHaveURL(/sort=next/, { timeout: T });
    await expect(sort(page)).toHaveValue("next");
    await expect(filter(page, "No upcoming appointment")).toBeChecked();
    await expect(search(page)).toHaveValue("journey");
    await page.getByRole("link", { name: "Next", exact: true }).click();
    await expect(page).toHaveURL(/page=2/, { timeout: T });
    await expect(pageOf(page)).toHaveText("Page 2 of 3");
    await expect(page.getByText("56 matches · showing 26–50")).toBeVisible();
    const list = params(page);
    expect([list.get("q"), list.get("filter"), list.get("sort")]).toEqual(["journey", "no_upcoming", "next"]);
    const row = rowLinks(page).nth(3);
    await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const rowId = (await row.getAttribute("id"))!;
    const clientId = rowId.replace("client-open-", "");
    const rowTop = await top(row);
    const yBefore = await scrollY(page);
    await row.click();
    await expect(page).toHaveURL(new RegExp(`client=${clientId}`), { timeout: T });
    const overview = page.getByRole("complementary", { name: /Journey \d+/ });
    await expect(overview).toBeVisible({ timeout: T });
    await expect(overview.getByRole("heading", { level: 2 })).toBeFocused();
    await expect(page.locator(`li#client-${clientId}`).getByRole("complementary")).toBeVisible();
    expect(await top(row)).toBeCloseTo(rowTop, 0);
    expect(await scrollY(page)).toBe(yBefore);
    expect(new URL(page.url()).hash).toBe("");
    const open = params(page);
    expect([open.get("q"), open.get("filter"), open.get("sort"), open.get("page")]).toEqual([
      "journey",
      "no_upcoming",
      "next",
      "2",
    ]);
    const openUrl = page.url();
    const book = overview.getByRole("link", { name: "Book appointment" });
    await expect(book).toHaveAttribute("href", `/clients/${clientId}?book=1`);
    await book.click();
    await expect(page).toHaveURL(new RegExp(`/clients/${clientId}(\\?|$)`), { timeout: T });
    await page.goBack();
    await expect(page).toHaveURL(openUrl, { timeout: T });
    await expect(overview).toBeVisible({ timeout: T });
    await expect(search(page)).toHaveValue("journey");
    await expect(filter(page, "No upcoming appointment")).toBeChecked();
    await expect(sort(page)).toHaveValue("next");
    await expect(pageOf(page)).toHaveText("Page 2 of 3");
    const closeRowTop = await top(row);
    const closeY = await scrollY(page);
    await overview.getByRole("link", { name: /^Close overview/ }).click();
    await expect(overview).toHaveCount(0, { timeout: T });
    await expect(page).not.toHaveURL(/client=/);
    expect(new URL(page.url()).hash).toBe("");
    await expect(row).toBeFocused();
    expect(await top(row)).toBeCloseTo(closeRowTop, 0);
    expect(await scrollY(page)).toBe(closeY);
    const closed = params(page);
    expect([closed.get("q"), closed.get("filter"), closed.get("sort"), closed.get("page")]).toEqual([
      "journey",
      "no_upcoming",
      "next",
      "2",
    ]);
    await expect(search(page)).toHaveValue("journey");
    await expect(filter(page, "No upcoming appointment")).toBeChecked();
    await expect(sort(page)).toHaveValue("next");
    await expect(pageOf(page)).toHaveText("Page 2 of 3");
    const listUrl = page.url();
    const profile = page.locator(`li#client-${clientId} a[href="/clients/${clientId}"]`);
    await profile.evaluate(el => el.scrollIntoView({ block: "center" }));
    const profileTop = await top(profile);
    await profile.click();
    await expect(page).toHaveURL(new RegExp(`/clients/${clientId}$`), { timeout: T });
    await page.goBack();
    await expect(page).toHaveURL(listUrl, { timeout: T });
    await expect(search(page)).toHaveValue("journey");
    await expect(sort(page)).toHaveValue("next");
    await expect(filter(page, "No upcoming appointment")).toBeChecked();
    await expect(pageOf(page)).toHaveText("Page 2 of 3");
    await expect.poll(() => top(profile)).toBeCloseTo(profileTop, 0);
    await row.click();
    await expect(overview).toBeVisible({ timeout: T });
    await expect(overview.getByRole("heading", { level: 2 })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(overview).toHaveCount(0, { timeout: T });
    await expect(row).toBeFocused();
    await page.getByRole("search").getByRole("link", { name: "Clear search and filters" }).click();
    await expect(page).toHaveURL(/\/clients$/, { timeout: T });
    await expect(search(page)).toHaveValue("");
    await expect(filter(page, "No upcoming appointment")).not.toBeChecked();
    await expect(sort(page)).toHaveValue("name");
    await expect(page.getByText("60 clients · showing 1–25")).toBeVisible({ timeout: T });
    expect(PAGE_SIZE).toBe(25);
  });
  test.describe("phone width", () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    test("every control is on screen, 44px, nothing overflows, and the overview opens and closes in place", async ({ page }) => {
      test.setTimeout(90_000);
      const seed = await seedDirectory();
      await loginAsOwner(page, seed);
      await page.goto("/clients");
      await expect(page.getByText("60 clients · showing 1–25")).toBeVisible({ timeout: T });
      for (const control of [
        search(page),
        page.getByRole("button", { name: "Search", exact: true }),
        sort(page),
        lastVisit(page),
        chip(page, filter(page, "Intake needs review")),
        chip(page, filter(page, "No upcoming appointment")),
      ]) {
        await expect(control).toBeVisible();
        expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
      }
      await expect(sort(page).getByRole("option")).toHaveText(["Name A–Z", "Next appointment", "Last visit (longest ago first)"]);
      await expect(lastVisit(page).getByRole("option")).toHaveText([
        "Last visit: Any", "Not seen in 3+ months", "Not seen in 6+ months", "Not seen in 12+ months", "No recorded visit",
      ]);
      await lastVisit(page).selectOption("none");
      await expect(page).toHaveURL(/lastvisit=none/);
      await expect(page.getByText("60 matches", { exact: false }).first()).toBeVisible();
      await lastVisit(page).selectOption("3");
      await expect(page.getByText(/No clients match/)).toBeVisible();
      await lastVisit(page).selectOption("any");
      await expect(page).not.toHaveURL(/lastvisit=/);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1);
      await applyFilter(page, "No upcoming appointment");
      await expect(page).toHaveURL(/filter=no_upcoming/, { timeout: T });
      await expect(page.getByText("56 matches")).toBeVisible({ timeout: T });
      const row = rowLinks(page).nth(2);
      await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
      const rowTop = await top(row);
      await row.click();
      const overview = page.getByRole("complementary", { name: /Journey \d+/ });
      await expect(overview).toBeVisible({ timeout: T });
      await expect(overview.getByRole("heading", { level: 2 })).toBeFocused();
      expect(await top(row)).toBeCloseTo(rowTop, 0);
      for (const name of [/^Close overview/, /Open full profile/, /Book appointment/]) {
        expect((await overview.getByRole("link", { name }).boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
      }
      const overflowOpen = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflowOpen).toBeLessThanOrEqual(1);
      await overview.getByRole("link", { name: /^Close overview/ }).click();
      await expect(overview).toHaveCount(0, { timeout: T });
      await expect(row).toBeFocused();
      expect(await top(row)).toBeCloseTo(rowTop, 0);
      await expect(filter(page, "No upcoming appointment")).toBeChecked();
    });
  });
});
