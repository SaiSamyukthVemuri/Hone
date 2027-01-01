import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { showOverview } from "./helpers/overview";
import { seedE2eMember, seedE2eStudio, seedStudioWideDefault, sql, type E2eSeed } from "./helpers/seed";

const review = "/financials/analytics/review";
const timeout = 30_000;

async function history(seed: E2eSeed) {
  await sql(
    `insert into public.studio_payment_jurisdictions
        (studio_id, payment_country, payment_currency, source, verification_reference)
      values ($1, 'CA', 'cad', 'operator', 'synthetic review')`,
    [seed.studioId],
  );
  const rows = await sql<{ id: string }>(
    `with person as (
       insert into public.clients (id, studio_id, name, email)
       values (gen_random_uuid(), $1, 'Review Fixture Client', $2)
       returning id
     ), service as (
       insert into public.services (studio_id, name, modality, default_duration_minutes, price_cents, active)
       values ($1, 'Review Forecast', 'consultation', 30, 5001, true)
       returning id
     ), starts as (
       select (((now() at time zone s.timezone)::date - n) + time '12:00') at time zone s.timezone as t
       from public.studios s cross join generate_series(1,84) n
       where s.id = $1
     )
     insert into public.appointments
       (id, studio_id, practitioner_id, client_id, service_id, starts_at, ends_at,
        duration_minutes, buffer_minutes_snapshot, blocked_ends_at, status)
     select gen_random_uuid(), $1, p.id, person.id, service.id, t, t + interval '30 minutes',
            30, 0, t + interval '30 minutes', 'completed'
     from public.practitioners p cross join person cross join service cross join starts
     where p.studio_id = $1 and p.role = 'owner' returning id`,
    [seed.studioId, "review-" + seed.runId + "@harness.local"],
  );
  expect(rows).toHaveLength(84);
}

test("owner downloads an aggregate forecast, checks it and rejects a different studio", async ({ page }) => {
  const seed = await seedE2eStudio();
  await history(seed);
  await loginAsOwner(page, seed);
  await page.goto("/financials/analytics/sources");
  await page.getByRole("link", { name: "Monthly review", exact: true }).click({ timeout });
  await expect(page.getByRole("heading", { name: "Monthly review", exact: true })).toBeVisible({ timeout });
  await expect(page.getByText(/^84 appointments checked/)).toBeVisible();
  const picker = page.locator('input[name="month"]');
  const previous = await picker.inputValue();
  const earlier = new Date(previous + "-01T00:00:00Z");
  earlier.setUTCMonth(earlier.getUTCMonth() - 1);
  const selected = earlier.toISOString().slice(0, 7);
  await picker.fill(selected);
  await page.getByRole("button", { name: "Review month", exact: true }).click();
  await expect(page.getByRole("heading", { name: "What changed in " + selected })).toBeVisible({ timeout });
  await page.getByRole("link", { name: "Forecast upcoming service value" }).click();
  const save = page.getByRole("button", { name: "Save forecast", exact: true });
  await expect(save).toBeVisible({ timeout });
  await expect(picker).toHaveValue(selected);
  const [download] = await Promise.all([page.waitForEvent("download"), save.click()]);
  const raw = await readFile(await download.path(), "utf8");
  expect(raw).not.toContain("Review Fixture Client");
  expect(raw).not.toContain("@harness.local");
  const snapshot = JSON.parse(raw);
  expect(snapshot).toMatchObject({
    studioId: seed.studioId, currency: "cad",
    scenarios: [
      { days: 30, minutes: { typical: 900 }, value: { typical: 150030 } },
      { days: 90, minutes: { typical: 2700 }, value: { typical: 450090 } },
    ],
  });
  const choose = page.locator('input[name="forecasts"]');
  const check = page.getByRole("button", { name: "Compare forecasts" });
  await choose.setInputFiles(await download.path());
  await check.click();
  const pending = page.getByText("Waiting for the period to close.", { exact: true });
  await expect(pending).toHaveCount(2, { timeout });
  const other = await seedE2eStudio();
  await choose.setInputFiles({
    name: "different-studio.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ ...snapshot, studioId: other.studioId })),
  });
  await check.click();
  await expect(page.getByText(/^Could not compare/)).toBeVisible({ timeout });
  await expect(pending).toHaveCount(0);
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(save).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("practitioners cannot view, save or compare a forecast even with the forecast query", async ({ page }) => {
  const seed = await seedE2eStudio();
  const member = await seedE2eMember(seed);
  await loginByMagicLink(page, member.email);
  await page.goto(review + "?forecast=1");
  await expect(page.getByText("Only the studio owner can see the monthly review.")).toBeVisible({ timeout });
  await expect(page.getByRole("heading", { name: "Data quality" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save forecast" })).toHaveCount(0);
  await expect(page.locator('input[name="forecasts"]')).toHaveCount(0);
});

test.describe("Weekly Business Overview", () => {
  const projectedAmount = /\$335\b|\b33500\b/;
  let seed: E2eSeed;
  let member: Awaited<ReturnType<typeof seedE2eMember>>;
  const day: Record<"mon" | "tue" | "wed" | "sat", string> = { mon: "", tue: "", wed: "", sat: "" };
  const ids: Record<string, string> = {};

  test.beforeAll(async () => {
    seed = await seedE2eStudio();
    member = await seedE2eMember(seed);
    const s = seed.studioId;
    await sql("insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference) values ($1,'CA','cad','operator','synthetic e2e')", [s]);
    const [zone] = await sql<{ timezone: string; owner: string }>("select s.timezone, (select id from public.practitioners p where p.studio_id = s.id and p.role = 'owner') as owner from public.studios s where s.id = $1", [s]);
    const [week] = await sql<{ today: string; sunday: string }>("select today::text, (today - extract(dow from today)::int + 7)::text as sunday from (select (now() at time zone $1)::date as today) t", [zone!.timezone]);
    const after = (n: number) => new Date(Date.parse(week!.sunday + "T12:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
    Object.assign(day, { mon: after(1), tue: after(2), wed: after(3), sat: after(6) });
    const service = async (name: string, cents: number | null) => (await sql<{ id: string }>("insert into public.services (studio_id, name, modality, default_duration_minutes, price_cents, active) values ($1,$2,'electrolysis',60,$3,true) returning id", [s, name, cents]))[0]!.id;
    // The seeded studio works 06:00 to 22:00 every day. Tuesday is closed here.
    await seedStudioWideDefault(s, 2, false, null, null);
    const priced = await service("Electrolysis 60 min", 12000);
    const open = await service("Patch test", null);
    const visit = async (key: string, client: string, on: string, time: string, serviceId: string, practitioner: string, status = "confirmed") => {
      const [c] = await sql<{ id: string }>("insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4) returning id", [randomUUID(), s, client, `e2e-${key}-${seed.runId}@harness.local`]);
      const [a] = await sql<{ id: string }>(
        `insert into public.appointments (studio_id, client_id, practitioner_id, service_id, starts_at, ends_at, duration_minutes, buffer_minutes_snapshot, blocked_ends_at, status, cancelled_at)
         select $1,$2,$3,$4, t, t + interval '60 minutes', 60, 0, t + interval '60 minutes', $8, case when $8 = 'cancelled' then now() end from (select ($5::date + $6::time) at time zone $7 as t) x returning id`,
        [s, c!.id, practitioner, serviceId, on, time, zone!.timezone, status]);
      ids[key] = a!.id;
      return c!.id;
    };
    const own = await visit("own", "Mara Lindqvist", day.mon, "09:00", priced, zone!.owner);
    await sql("insert into public.client_pricing (studio_id, client_id, service_name, price_cents, effective_from) values ($1,$2,'Electrolysis 60 min',9500,'2026-01-01')", [s, own]);
    await visit("second", "Theo Okafor", day.mon, "10:30", priced, member.practitionerId);
    await visit("unpriced", "June Castellanos", day.mon, "13:00", open, zone!.owner);
    await visit("cancelled", "Priya Raman", day.tue, "09:00", priced, zone!.owner, "cancelled");
    await visit("last", "Noel Abara", day.sat, "15:00", priced, member.practitionerId);
    await visit("done", "Ines Varga", week!.today, "00:15", priced, zone!.owner, "completed");
    await sql("insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, currency, quoted_amount_cents, recorded_by_practitioner_id) values ($1,$2,'paid_cash',10000,'cad',12000,$3)", [s, ids.done, zone!.owner]);
  });

  test("the owner sees next week on the Business overview, opens a day and an appointment, and comes back to the same place", async ({ page, browser }, info) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsOwner(page, seed);
    await page.goto("/financials");
    await expect(page.getByRole("heading", { level: 1, name: "Financials" })).toBeVisible();
    await expect(page.getByTestId("booked-ahead")).toHaveCount(0);
    console.log("Financials content starts at", Math.round((await page.getByRole("navigation", { name: "Reporting period" }).boundingBox())!.y));
    await page.screenshot({ path: info.outputPath("financials-1440.png") });

    const ownerReport = await page.goto("/financials/overview");
    expect(ownerReport?.ok()).toBe(true);
    expect(await ownerReport!.text()).toMatch(projectedAmount);
    // While the page streams in, the arriving card waits hidden outside the page body.
    const section = page.getByTestId("app-main").getByTestId("booked-ahead");
    await expect(section).toContainText("$335 CAD");
    await expect(section).toContainText("4 appointments, 1 no price");
    await expect(section).toContainText("4% booked");
    await expect(section).toContainText("4 h booked, 92 h open");
    await expect(section.getByRole("listitem")).toHaveCount(7);
    await expect(section.getByText("Closed")).toHaveCount(1);
    await expect(section.getByRole("list").getByRole("button")).toHaveCount(2);
    await expect(section).not.toContainText("Mara Lindqvist");
    const height = (await section.boundingBox())!.height;
    expect(height).toBeGreaterThanOrEqual(150);
    expect(height).toBeLessThanOrEqual(200);
    await page.screenshot({ path: info.outputPath("overview-1440.png") });

    const monday = section.getByRole("button", { name: /^Monday, .*3 appointments, 1 without a price, \$215\.00 CAD$/ });
    await monday.focus();
    await page.keyboard.press("Enter");
    await expect(monday).toHaveAttribute("aria-expanded", "true");
    await expect(page).toHaveURL(new RegExp("day=" + day.mon));
    await expect(section.getByRole("listitem").filter({ hasText: "Mara Lindqvist" })).toContainText("$95.00 CAD");
    await expect(section.getByRole("listitem").filter({ hasText: "Theo Okafor" })).toContainText(/1 h, .*E2E Member/);
    await expect(section.getByRole("listitem").filter({ hasText: "June Castellanos" })).toContainText("No price");
    await expect(section).not.toContainText("Priya Raman");
    await page.screenshot({ path: info.outputPath("overview-day-1440.png") });

    for (const back of ["browser", "page"] as const) {
      await section.getByRole("link", { name: /Theo Okafor/ }).click();
      await expect(page).toHaveURL(new RegExp("/calendar/" + ids.second));
      if (back === "browser") await page.goBack();
      else await page.getByRole("link", { name: "← Overview" }).click();
      await expect(page).toHaveURL(new RegExp("/financials/overview\\?.*day=" + day.mon));
      await expect(section.getByRole("link", { name: /Theo Okafor/ })).toBeVisible();
    }
    await page.reload();
    await expect(section.getByRole("link", { name: /Theo Okafor/ })).toBeVisible();
    await monday.click();
    await expect(monday).toHaveAttribute("aria-expanded", "false");

    await section.getByRole("link", { name: "Week after" }).click();
    await expect(section).toContainText(/No appointments booked for these days\. \d+ h( \d+)? open\./);
    await expect(section.getByRole("listitem")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("overview-none-1440.png") });
    await section.getByRole("link", { name: "Rest of this week" }).click();
    await expect(page).toHaveURL(/ahead=this/);
    await expect(section.getByRole("link", { name: "Rest of this week" })).toHaveAttribute("aria-current", "true");
    await expect(section).toContainText(/Completed so far\s*\$120\.00 CAD\s*Collected for this week's visits\s*\$100\.00 CAD/);

    const storageState = await page.context().storageState();
    for (const [width, tall] of [[820, 1180], [390, 844]] as const) {
      const touch = await browser.newContext({ storageState, baseURL: info.project.use.baseURL, viewport: { width, height: tall }, hasTouch: true, isMobile: true });
      const small = await touch.newPage();
      const inside = small.getByTestId("app-main").getByTestId("booked-ahead");
      const fits = async (name: string) => {
        expect(await small.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), name + " sideways").toBeLessThanOrEqual(0);
        await small.screenshot({ path: info.outputPath(name + "-" + width + ".png") });
      };
      await small.goto("/financials/overview");
      await expect(inside).toContainText("$335 CAD");
      await fits("overview");
      for (const across of width === 390 ? [390, 360] : [width]) {
        await small.setViewportSize({ width: across, height: tall });
        const tops = await Promise.all(["Rest of this week", "Next week", "Week after"].map(async (name) => Math.round((await inside.getByRole("link", { name }).boundingBox())!.y)));
        expect(new Set(tops).size, "week selector lines at " + across).toBe(1);
        const cut = await inside.getByRole("list").locator("span").evaluateAll((all) => all.filter((s) => s.childElementCount === 0 && s.scrollWidth > s.clientWidth && getComputedStyle(s).display !== "inline").map((s) => s.textContent));
        expect(cut, "cut day labels at " + across).toEqual([]);
        await fits("overview-week-" + across);
      }
      await small.setViewportSize({ width, height: tall });
      await inside.getByRole("button", { name: /^Monday/ }).tap();
      await expect(inside.getByRole("link", { name: /Theo Okafor/ })).toBeVisible();
      for (const control of await inside.locator("a, button").all()) expect((await control.boundingBox())!.height, String(width)).toBeGreaterThanOrEqual(44);
      await fits("overview-day");
      await small.goto("/dashboard");
      await showOverview(small);
      await expect(small.getByTestId("dashboard-projected-revenue")).toHaveCount(0);
      expect(await small.content()).not.toMatch(projectedAmount);
      await fits("dashboard-no-projection");
      await touch.close();
    }
  });

  test("the dashboard stays free of financial amounts when an owner opens the report and comes back", async ({ page }, info) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsOwner(page, seed);
    const verifyDashboard = async () => {
      await expect(page.getByTestId("dashboard-tiles")).toBeVisible();
      await expect(page.getByTestId("dashboard-projected-revenue")).toHaveCount(0);
      await expect(page.getByTestId("booked-ahead")).toHaveCount(0);
      await expect(page.getByTestId("app-main")).not.toContainText("Projected revenue");
      expect(await page.content()).not.toMatch(projectedAmount);
    };
    const initial = await page.goto("/dashboard");
    await showOverview(page);
    await verifyDashboard();
    expect(initial?.ok()).toBe(true);
    expect(await initial!.text()).not.toMatch(projectedAmount);
    await page.screenshot({ path: info.outputPath("dashboard-no-projection-1440.png") });
    const reloaded = await page.reload();
    await verifyDashboard();
    expect(reloaded?.ok()).toBe(true);
    expect(await reloaded!.text()).not.toMatch(projectedAmount);
    const nav = page.getByRole("navigation", { name: "Primary navigation" });
    await nav.getByRole("button", { name: "Business", exact: true }).click();
    await nav.getByRole("group", { name: "Business" }).getByRole("link", { name: "Overview", exact: true }).click();
    await expect(page).toHaveURL(/\/financials\/overview/);
    await expect(page.getByTestId("app-main").getByTestId("booked-ahead")).toContainText("$335 CAD");
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard/);
    await verifyDashboard();
  });

  test("a practitioner who is not the owner sees none of it", async ({ page }) => {
    await loginByMagicLink(page, member.email);
    await page.goto("/financials/overview");
    await expect(page.getByText("Only the studio owner can see studio financials.")).toBeVisible();
    await expect(page.getByTestId("booked-ahead")).toHaveCount(0);
    expect(await page.content()).not.toContain("Theo Okafor");
    await page.goto("/dashboard");
    await showOverview(page);
    await page.reload();
    await expect(page.getByTestId("dashboard-tiles")).toBeVisible();
    await expect(page.getByTestId("dashboard-projected-revenue")).toHaveCount(0);
    await expect(page.getByText("Projected revenue")).toHaveCount(0);
  });
});

const SNAPSHOT_ADDRESS = "/financials/overview/snapshot";
// Two visits today: one booked at $123.45, and one finished at $234.56 of which $200.00 was paid in cash.
const SNAPSHOT_MONEY = /123\.45|234\.56|358\.01|200\.00|\b(?:12345|23456|35801|20000)\b/;
const SNAPSHOT_SIZES = [["desktop", 1440, 900], ["ipad", 820, 1180], ["phone", 390, 844]] as const;

test.describe("Practice snapshot", () => {
  let seed: E2eSeed;
  let other: E2eSeed;
  let member: Awaited<ReturnType<typeof seedE2eMember>>;

  test.beforeAll(async () => {
    seed = await seedE2eStudio();
    other = await seedE2eStudio();
    member = await seedE2eMember(seed);
    const s = seed.studioId;
    await sql("insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference) values ($1,'CA','cad','operator','synthetic e2e')", [s]);
    const [at] = await sql<{ timezone: string; owner: string }>("select s.timezone, (select id from public.practitioners p where p.studio_id = s.id and p.role = 'owner') as owner from public.studios s where s.id = $1", [s]);
    const visit = async (time: string, cents: number, status: string) => {
      const [service] = await sql<{ id: string }>("insert into public.services (studio_id, name, modality, default_duration_minutes, price_cents, active) values ($1,$2,'electrolysis',30,$3,true) returning id", [s, "Snapshot service " + status, cents]);
      const [client] = await sql<{ id: string }>("insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4) returning id", [randomUUID(), s, "Snapshot Client " + status, `e2e-${status}-${seed.runId}@harness.local`]);
      const [row] = await sql<{ id: string }>(
        `insert into public.appointments (studio_id, client_id, practitioner_id, service_id, starts_at, ends_at, duration_minutes, buffer_minutes_snapshot, blocked_ends_at, status)
         select $1,$2,$3,$4, t, t + interval '30 minutes', 30, 0, t + interval '30 minutes', $7 from (select ((now() at time zone $6)::date + $5::time) at time zone $6 as t) x returning id`,
        [s, client!.id, at!.owner, service!.id, time, at!.timezone, status]);
      return row!.id;
    };
    await visit("23:00", 12345, "confirmed");
    const done = await visit("00:10", 23456, "completed");
    await sql("insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, currency, quoted_amount_cents, recorded_by_practitioner_id) values ($1,$2,'paid_cash',20000,'cad',23456,$3)", [s, done, at!.owner]);
  });

  const today = (page: Page) => page.getByTestId("snapshot-figures").getByRole("row", { name: /^Today/ });
  const noSideways = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  for (const [name, width, height] of SNAPSHOT_SIZES) {
    test(`the owner reads it on Overview and from the dashboard header: ${name}`, async ({ browser }, info) => {
      const context = await browser.newContext({ baseURL: info.project.use.baseURL, viewport: { width, height }, ...(name === "desktop" ? {} : { hasTouch: true, isMobile: true }) });
      const page = await context.newPage();
      await loginAsOwner(page, seed);

      const overview = await page.goto("/financials/overview");
      expect(await overview!.text()).not.toMatch(SNAPSHOT_MONEY);
      await expect(today(page)).toContainText("$358.01");
      await expect(today(page)).toContainText("$200.00");
      const snapshot = (await page.getByTestId("snapshot-figures").boundingBox())!;
      const forecast = (await page.getByTestId("app-main").getByTestId("booked-ahead").boundingBox())!;
      expect(snapshot.y + snapshot.height).toBeLessThanOrEqual(forecast.y);
      await noSideways(page);
      await page.screenshot({ path: info.outputPath(`overview-${name}.png`) });
      const earlier = page.getByRole("button", { name: "Earlier" });
      const place = await earlier.boundingBox();
      await earlier.click();
      await expect(page.getByRole("row", { name: /^Yesterday/ })).toContainText("$0.00");
      await expect.poll(() => earlier.boundingBox()).toEqual(place);
      await page.screenshot({ path: info.outputPath(`overview-earlier-${name}.png`) });
      await page.getByRole("button", { name: "Back to today" }).click();
      await expect(today(page)).toContainText("$358.01");
      for (const control of await page.getByTestId("snapshot-figures").locator("button, summary").all()) {
        if (name !== "desktop") expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }

      const asked: string[] = [];
      page.on("request", (r) => { if (r.url().includes(SNAPSHOT_ADDRESS)) asked.push(r.url()); });
      const dashboard = await page.goto("/dashboard");
      expect(await dashboard!.text()).not.toMatch(SNAPSHOT_MONEY);
      const action = page.getByTestId("snapshot-action");
      await expect(action).toBeVisible();
      await expect(page.getByTestId("overview-toggle")).toBeVisible();
      expect(await page.content()).not.toMatch(SNAPSHOT_MONEY);
      expect(asked).toEqual([]);
      await noSideways(page);
      await page.screenshot({ path: info.outputPath(`dashboard-closed-${name}.png`) });

      const scrolled = await page.evaluate(() => window.scrollY);
      await expect(async () => {
        if ((await action.getAttribute("aria-expanded")) !== "true") await action.click();
        await expect(page.getByTestId("snapshot-panel")).toBeVisible({ timeout: 1_000 });
      }).toPass({ timeout: 20_000 });
      await expect(today(page)).toContainText("$358.01");
      expect(page.url()).toMatch(/\/dashboard$/);
      expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
      const panel = (await page.getByTestId("snapshot-panel").boundingBox())!;
      expect(panel.x).toBeGreaterThanOrEqual(0);
      expect(panel.x + panel.width).toBeLessThanOrEqual(width);
      await noSideways(page);
      await page.screenshot({ path: info.outputPath(`dashboard-open-${name}.png`) });

      await page.keyboard.press("Escape");
      await expect(page.getByTestId("snapshot-panel")).toHaveCount(0);
      await expect(action).toBeFocused();
      expect(await page.content()).not.toMatch(SNAPSHOT_MONEY);
      await context.close();
    });
  }

  test("a practitioner has no button, no figures on the page, and is refused at the address", async ({ page }) => {
    await loginByMagicLink(page, member.email);
    const dashboard = await page.goto("/dashboard");
    await showOverview(page);
    await expect(page.getByTestId("snapshot-action")).toHaveCount(0);
    expect(await dashboard!.text()).not.toMatch(SNAPSHOT_MONEY);
    await page.goto("/financials/overview");
    await expect(page.getByTestId("snapshot-figures")).toHaveCount(0);
    for (const query of ["", "?back=0", `?page_studio=${seed.studioId}`]) {
      const answer = await page.request.get(SNAPSHOT_ADDRESS + query);
      expect([answer.status(), await answer.json()]).toEqual([403, { error: "forbidden" }]);
    }
  });

  test("another studio's owner gets their own empty figures, and a signed-out person gets none", async ({ page, playwright }, info) => {
    await loginAsOwner(page, other);
    const own = await page.request.get(SNAPSHOT_ADDRESS);
    expect(own.status()).toBe(200);
    expect(own.headers()["cache-control"]).toContain("no-store");
    expect(await own.text()).not.toMatch(SNAPSHOT_MONEY);
    const asOther = await page.request.get(`${SNAPSHOT_ADDRESS}?page_studio=${seed.studioId}`);
    expect([asOther.status(), await asOther.json()]).toEqual([409, { error: "studio_switched" }]);
    const nobody = await playwright.request.newContext({ baseURL: info.project.use.baseURL });
    const refused = await nobody.get(SNAPSHOT_ADDRESS, { maxRedirects: 0 });
    expect(refused.status()).not.toBe(200);
    expect(await refused.text()).not.toMatch(SNAPSHOT_MONEY);
    await nobody.dispose();
  });
});
