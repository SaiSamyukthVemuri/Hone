import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { showOverview } from "./helpers/overview";
import { seedE2eMember, seedE2eStudio, seedStudioWideDefault, sql, type E2eSeed } from "./helpers/seed";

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

  await page.goto("/financials/overview");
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
    const covered = small.getByTestId("app-main").getByTestId("dashboard-projected-revenue");
    await covered.scrollIntoViewIfNeeded();
    await expect(covered).toContainText("4 appointments, 4% booked");
    await fits("dashboard-covered");
    await covered.getByRole("button", { name: "Show" }).tap();
    await expect(covered).toContainText("$335 CAD");
    await fits("dashboard-shown");
    await touch.close();
  }
});

test("the dashboard keeps the amount covered until the owner presses Show, and covers it again on the next visit", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsOwner(page, seed);
  await page.goto("/dashboard");
  await showOverview(page);
  const row = page.getByTestId("app-main").getByTestId("dashboard-projected-revenue");
  await expect(row).toContainText("4 appointments, 4% booked");
  await expect(row).toContainText("Amounts are covered, because clients can see this screen.");
  expect(await page.content()).not.toMatch(/\$335|33500/);
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("dashboard-covered-1440.png") });
  // The browser may drop an answer's text before a test reads it, so the answer is read on its way in.
  const answers: string[] = [];
  await page.route(/\/dashboard/, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const response = await route.fetch();
    answers.push(await response.text());
    return route.fulfill({ response });
  });
  await row.getByRole("button", { name: "Show" }).click();
  await expect(row).toContainText("$335 CAD");
  expect(answers.join("")).toContain("$335");
  expect(answers.join("")).not.toMatch(/Mara Lindqvist|Theo Okafor/);
  await page.unroute(/\/dashboard/);
  await expect(row.getByRole("listitem")).toHaveCount(7);
  await page.screenshot({ path: info.outputPath("dashboard-shown-1440.png") });
  await row.getByRole("button", { name: "Hide" }).click();
  await expect(row).not.toContainText("$335");
  await row.getByRole("button", { name: "Show" }).click();
  await expect(row).toContainText("$335 CAD");
  await page.reload();
  await expect(row).toContainText("Amounts are covered");
  expect(await page.content()).not.toMatch(/\$335|33500/);
  await row.getByRole("button", { name: "Show" }).click();
  await expect(row).toContainText("$335 CAD");
  await row.getByRole("link", { name: "Open" }).click();
  await expect(page).toHaveURL(/\/financials\/overview/);
  await page.goBack();
  await expect(row).toContainText("Amounts are covered");
  await expect(row).not.toContainText("$335");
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
