import { expect, test, type Locator, type Page } from "@playwright/test";
import { addDays, localDateString, utcInstantFromLocal } from "../lib/booking/tz";
import { monthDayLabel } from "../app/(app)/calendar/calendar-format";
import { loginAsOwner } from "./helpers/flows";
import { getE2eServiceId, seedE2eDashboardClient, seedE2eMember, seedE2eStudio, seedE2eTodayAppointment, sql } from "./helpers/seed";
const T = 30_000;
async function setUp(page: Page) {
  const studio = await seedE2eStudio();
  const member = await seedE2eMember(studio);
  const client = await seedE2eDashboardClient(studio, { label: "Window client" });
  const { appointmentId } = await seedE2eTodayAppointment(studio, { clientId: client.clientId, startsMinutesFromNow: -30, endsMinutesFromNow: 0, withService: true });
  const serviceId = await getE2eServiceId(studio.studioId);
  await loginAsOwner(page, studio);
  await page.goto(`/calendar?view=week&rebook=${appointmentId}`);
  const find = page.getByRole("region", { name: "Find time" });
  await expect(find).toBeVisible({ timeout: T });
  return { studio, member, client, serviceId, find };
}
type Written = { appointments: string[]; sms: number; outbox: number };
const written = async (studioId: string): Promise<Written> => ({
  appointments: (await sql<{ j: string }>("select to_jsonb(a)::text as j from public.appointments a where studio_id = $1 order by id", [studioId])).map((r) => r.j),
  sms: (await sql<{ n: number }>("select count(*)::int n from public.sms_outbound_messages where studio_id = $1", [studioId]))[0]!.n,
  outbox: (await sql<{ n: number }>("select count(*)::int n from public.calendar_sync_outbox where studio_id = $1", [studioId]))[0]!.n,
});
async function selections(page: Page, find: Locator, clientName: string) {
  return {
    rebookFor: await page.getByText(`Rebook for ${clientName}`).count(),
    service: await find.getByLabel("Service").inputValue(),
    practitioner: await find.getByLabel("Practitioner").inputValue(),
  };
}
test("Find time: the 7-day window is stated and checked beside the field, weeks two to six are searchable, selections are kept and nothing is booked", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const { studio, member, client, serviceId, find } = await setUp(page);
  const before = await written(studio.studioId);
  expect(before.appointments, "the one seeded visit").toHaveLength(1);
  await find.getByLabel("Practitioner").selectOption(member.practitionerId);
  const chosen = await selections(page, find, client.name);
  expect(chosen.service).toBe(serviceId);
  expect(chosen.practitioner).toBe(member.practitionerId);
  expect(chosen.rebookFor, "the client being rebooked is shown").toBeGreaterThan(0);
  const interval = find.getByLabel("Rebook in");
  await expect(interval).toHaveValue("1");
  await expect(find.getByRole("group", { name: "Duration" })).toHaveCount(0);
  await interval.selectOption("6");
  await find.getByRole("button", { name: "Search availability" }).click();
  await expect(find.getByRole("region", { name: "Available times" })).toBeVisible({ timeout: T });
  expect(await selections(page, find, client.name)).toEqual(chosen);
  await interval.selectOption("custom");
  const from = find.getByLabel("From");
  const through = find.getByLabel("Through");
  const search = find.getByRole("button", { name: "Search availability" });
  await expect(find.getByText("Search up to 7 days at a time.")).toBeVisible();
  await expect(find.locator("form")).toHaveAttribute("novalidate", "");
  const start = await from.inputValue();
  const farThrough = addDays(start, 18);
  await through.fill(farThrough);
  const error = find.locator("#find-time-through-error");
  await expect(error).toBeVisible();
  await expect(error).toContainText("You can search up to 7 days at a time.");
  await expect(error).toContainText("The latest Through date for this From is");
  await expect(error).toContainText("move From later");
  await expect(through).toHaveAttribute("aria-invalid", "true");
  await search.click();
  await expect(through).toBeFocused();
  await expect(find.getByRole("region", { name: "Available times" })).toHaveCount(0);
  await expect(through).toHaveValue(farThrough);
  expect(await selections(page, find, client.name)).toEqual(chosen);
  const week3 = addDays(start, 14);
  await from.fill(week3);
  await expect(through).toHaveValue(farThrough);
  await expect(error).toHaveCount(0);
  const notice = find.getByTestId("find-time-notice");
  await expect(notice).toHaveAttribute("aria-live", "polite");
  await expect(notice).toHaveText("");
  expect(await selections(page, find, client.name)).toEqual(chosen);
  const week5 = addDays(start, 30);
  await from.fill(week5);
  await expect(through).toHaveValue(addDays(week5, 2));
  await expect(notice).toContainText("Through moved to");
  await expect(notice).toContainText("so the search stays within 7 days of");
  await expect(error).toHaveCount(0);
  expect(await selections(page, find, client.name)).toEqual(chosen);
  for (const offset of [7, 14, 21, 28, 35, 41]) {
    const first = addDays(start, offset);
    await from.fill(first);
    await through.fill(addDays(first, 6));
    await expect(find.locator('[role="alert"]'), `from +${offset}: no message`).toHaveCount(0);
    await search.click();
    await expect(find.getByRole("region", { name: "Available times" }), `from +${offset}: the search ran`).toBeVisible({ timeout: T });
    await expect(through).toHaveValue(addDays(first, 6));
    expect(await selections(page, find, client.name), `from +${offset}: selections kept`).toEqual(chosen);
  }
  await through.fill(addDays(addDays(start, 41), 7));
  await expect(error).toContainText("The latest Through date for this From is");
  const today = (await from.getAttribute("min"))!;
  const weekday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
  const lastDay = addDays(start, 6);
  await sql("update public.studio_availability_default set is_open = (day_of_week = $2) where studio_id = $1", [studio.studioId, weekday(lastDay)]);
  const heading = (d: string) => find.getByRole("heading", { level: 4, name: new RegExp(`^\\w+, ${monthDayLabel(d)}$`) });
  await from.fill(start);
  await through.fill(lastDay);
  await search.click();
  await expect(find.getByRole("region", { name: "Available times" })).toBeVisible({ timeout: T });
  await expect(heading(lastDay), "the window's last day is searched").toBeVisible({ timeout: T });
  await through.fill(addDays(start, 5));
  await search.click();
  await expect(find.getByText("No openings match.")).toBeVisible({ timeout: T });
  await expect(heading(lastDay), "the day after the window is not shown").toHaveCount(0);
  await interval.selectOption("1");
  const firstWindow = addDays(today, 7);
  const expected = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(firstWindow, i)).find((d) => weekday(d) === weekday(lastDay))!;
  await find.getByRole("button", { name: "Next available" }).click();
  const results = find.getByRole("region", { name: "Available times" });
  await expect(heading(expected), "the first open day on or after the preset week").toBeVisible({ timeout: T });
  await expect(results.getByRole("heading", { level: 4 }), "one day, one opening").toHaveCount(1);
  await expect(results.getByRole("button")).toHaveCount(1);
  await expect(results.getByText(/Continue from/)).toHaveCount(0);
  expect(await written(studio.studioId), "a search creates nothing").toEqual(before);
});

test("Check a time: a taken time is explained without naming the client, and the nearest time opens in booking", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const studio = await seedE2eStudio();
  const client = await seedE2eDashboardClient(studio, { label: "Unnamed client" });
  const [{ timezone }] = (await sql<{ timezone: string }>("select timezone from public.studios where id = $1", [studio.studioId])) as [{ timezone: string }];
  await sql("update public.studios set buffer_minutes = 15 where id = $1", [studio.studioId]);
  await sql("update public.studio_availability_default set is_open = true, open_time = '09:00', close_time = '17:00' where studio_id = $1", [studio.studioId]);
  const serviceId = await getE2eServiceId(studio.studioId);
  await sql("update public.services set default_duration_minutes = 45 where id = $1", [serviceId]);
  const day = addDays(localDateString(new Date(), timezone), 1);
  const minutesUntil = (time: string) => Math.round((utcInstantFromLocal(day, time, timezone).getTime() - Date.now()) / 60_000);
  await seedE2eTodayAppointment(studio, { clientId: client.clientId, startsMinutesFromNow: minutesUntil("13:00"), endsMinutesFromNow: minutesUntil("14:00"), withService: true });
  const before = await written(studio.studioId);

  await loginAsOwner(page, studio);
  await page.goto(`/calendar?view=week&day=${day}`);
  await page.getByRole("button", { name: "Check a time" }).click();
  const panel = page.getByRole("region", { name: "Check a time" });
  await expect(panel).toBeVisible({ timeout: T });
  await panel.getByLabel("Service").selectOption(serviceId);
  await panel.getByLabel("Date").fill(day);
  await panel.getByLabel("Time").fill("13:20");
  await panel.getByRole("button", { name: "Check this time" }).click();
  await expect(panel.getByText("Another appointment is here")).toBeVisible({ timeout: T });
  await expect(panel).not.toContainText("Unnamed client");

  await panel.getByRole("button", { name: "Choose on the calendar" }).click();
  await expect(page.getByText("Choose the time you want to check on the calendar.")).toBeVisible();
  await page.getByRole("button", { name: `Open quick-book draft for ${day}` }).press("Enter");
  await expect(page.getByRole("dialog", { name: "New appointment" })).toHaveCount(0);
  await expect(panel.getByText("Before working hours")).toBeVisible({ timeout: T });
  await expect(panel.getByText(/^9:00 AM/)).toBeVisible();

  await panel.getByRole("button", { name: "Show on calendar" }).click();
  await page.getByRole("button", { name: "Book this time" }).click();
  await expect(page.getByRole("dialog", { name: "New appointment" })).toBeVisible({ timeout: T });
  expect(await written(studio.studioId), "checking a time writes nothing").toEqual(before);
});
