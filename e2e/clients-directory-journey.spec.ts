import { test, expect, type Locator, type Page } from "@playwright/test";
import {
  getOwnerPractitionerId,
  seedConfirmedAppointment,
  seedE2eMember,
  seedE2eStudio,
  sql,
  type E2eSeed,
} from "./helpers/seed";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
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
async function seedDuplicates() {
  const seed = await seedE2eStudio();
  const rows = await sql<{ id: string; name: string }>(
    `insert into public.clients (id, studio_id, name, phone, email, date_of_birth)
     select gen_random_uuid(), $1, v.name, v.phone, v.email, v.dob::date
       from (values ('Twice Tess', '(604) 555-0142', 'tess-' || $2 || '@harness.local', '1990-01-02'),
                    ('twice  tess', '+1 604 555 0143', null, '1990-01-02'),
                    ('Parent Pat', '604-555-0150', null, '1980-03-04'),
                    ('Child Cody', '6045550150', null, '2012-05-06'),
                    ('Only Olga', '604-555-0160', null, '1990-01-02')) as v(name, phone, email, dob)
     returning id, name`,
    [seed.studioId, seed.runId],
  );
  const id = (name: string) => rows.find((r) => r.name === name)!.id;
  const start = new Date(Date.now() + 3 * 86_400_000);
  start.setUTCMinutes(0, 0, 0);
  await seedConfirmedAppointment(seed.studioId, await getOwnerPractitionerId(seed.studioId), id("Twice Tess"), start.toISOString(), new Date(start.getTime() + 3_600_000).toISOString());
  return { seed, id };
}
const pairs = (page: Page) => page.locator("[data-duplicate]");
test.describe("possible duplicate clients", () => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 810, height: 1080 }, { width: 390, height: 844 }]) {
    test(`the owner compares two records side by side at ${viewport.width}px`, async ({ page }) => {
      const { seed, id } = await seedDuplicates();
      await page.setViewportSize(viewport);
      await loginAsOwner(page, seed);
      await page.goto("/clients");
      await page.getByRole("link", { name: "Possible duplicates" }).click();
      await page.waitForURL("**/clients/duplicates");
      await expect(pairs(page)).toHaveCount(2, { timeout: T });
      const tess = pairs(page).nth(0);
      await expect(tess).toContainText("Same name and date of birth.");
      await expect(tess).toContainText("Ends in 0142");
      await expect(tess).toContainText("Born 1990");
      await expect(tess).not.toContainText(`tess-${seed.runId}`);
      await expect(pairs(page).nth(1)).toContainText("Often family");
      await expect(pairs(page).nth(1).getByRole("link", { name: /^Archive / })).toHaveCount(0);
      await expect(page.locator("main")).not.toContainText("Only Olga");
      await expect(tess.getByRole("link", { name: /^Archive / })).toHaveCount(1);
      const size = await page.locator("main").evaluate((main) => ({ width: main.clientWidth, scrollWidth: main.scrollWidth }));
      expect(size.scrollWidth).toBeLessThanOrEqual(size.width + 1);
      await tess.getByRole("link", { name: /^Archive / }).click();
      await page.waitForURL(`**/clients/${id("twice  tess")}/edit#client-archive`);
      await expect(page.getByRole("heading", { name: "Archive this client" })).toBeVisible({ timeout: T });
    });
  }
  test("a practitioner cannot compare clients by navigating directly", async ({ page }) => {
    const { seed } = await seedDuplicates();
    const member = await seedE2eMember(seed);
    await loginByMagicLink(page, member.email);
    await page.goto("/clients/duplicates");
    await expect(page.getByText("Only studio owners can review possible duplicates.")).toBeVisible({ timeout: T });
    await expect(pairs(page)).toHaveCount(0);
  });
  test("a first visit booked with a saved client's email is listed, and the record with the email is not offered for archive", async ({ page }) => {
    const seed = await seedE2eStudio();
    const email = `bea-${seed.runId}@harness.local`;
    await sql("insert into public.clients (studio_id, name, phone, email) values ($1, 'Back Bea', '604-555-0171', $2)", [seed.studioId, email]);
    const [booked] = await sql<{ id: string }>(
      "insert into public.clients (studio_id, name, phone, first_visit_isolated_at, pending_email) values ($1, 'Back Bea', '604-555-0172', now(), $2) returning id",
      [seed.studioId, email],
    );
    const start = new Date(Date.now() + 3 * 86_400_000);
    start.setUTCMinutes(0, 0, 0);
    await seedConfirmedAppointment(seed.studioId, await getOwnerPractitionerId(seed.studioId), booked!.id, start.toISOString(), new Date(start.getTime() + 3_600_000).toISOString());
    await loginAsOwner(page, seed);
    await page.goto("/clients/duplicates");
    await expect(pairs(page)).toHaveCount(1, { timeout: T });
    await expect(pairs(page)).toContainText("One booked a first visit with the other's email. Same name.");
    await expect(pairs(page)).toContainText("Has the only email");
    await expect(pairs(page)).toContainText("Has a visit booked");
    await expect(pairs(page).getByRole("link", { name: /^Archive / })).toHaveCount(0);
    await expect(page.locator("main")).not.toContainText(email);
  });
  const remembers: typeof test = process.env.HONE_DASHBOARD_DISMISSALS_ENABLED === "true" ? test : (test.skip as unknown as typeof test);
  remembers("a pair kept separate stays off the list after a reload, and can be reviewed again", async ({ page }) => {
    const { seed } = await seedDuplicates();
    await loginAsOwner(page, seed);
    await page.goto("/clients/duplicates");
    const family = pairs(page).filter({ hasText: "Often family" });
    await family.getByRole("button", { name: /^Keep .* separate$/ }).click();
    await expect(family).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Kept separate 1" })).toBeVisible({ timeout: T });
    await page.reload();
    await expect(pairs(page)).toHaveCount(1, { timeout: T });
    await page.getByRole("link", { name: "Kept separate 1" }).click();
    await page.getByRole("button", { name: /^Review .* again$/ }).click();
    await expect(page.getByRole("link", { name: "To review 2" })).toBeVisible({ timeout: T });
  });
});
