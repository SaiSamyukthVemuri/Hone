import { test, expect, type Page } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eMember,
  seedE2eClient,
  setStudioTimezone,
  seedStudioWideDefault,
  getE2eServiceId,
  sql,
  type E2eSeed,
} from "./helpers/seed";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { randomUUID } from "node:crypto";

// HON-48 slice 1b (0417): the owner's "Individual practitioner hours" switch.
// Capacity mode stays OFF throughout. The owner turns the switch on; a
// practitioner sets their own hours in My availability; Calendar Day and staff
// booking use those hours; a booking for another practitioner still blocks
// the time (bookings stay studio-wide); the owner still edits the studio hours
// and a practitioner's hours; and the practitioner sees the studio hours read
// only in both modes and their own hours in Calendar Day. Then the round trip
// (Sam, 5 Dec): turned off, the saved hours are kept but out of sight (Calendar
// Day shows the studio's hours; both pages say they are kept), and turned back
// on they return. Desktop, iPad portrait and phone viewports (emulated).
// Synthetic studio on the LOCAL stack. Never Willow / production data.

const SHOTS = process.env.HON48_SCREENSHOT_DIR;
const SLOT = /^\d{1,2}:\d{2}\s?(AM|PM)$/i;
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const SIZES = [
  { name: "desktop", viewport: { width: 1280, height: 900 }, touch: false },
  { name: "ipad-portrait", viewport: { width: 820, height: 1180 }, touch: false },
  { name: "phone", viewport: { width: 390, height: 844 }, touch: true },
] as const;

for (const size of SIZES) {
  test.describe(`Practitioner hours switch (${size.name})`, () => {
    test.describe.configure({ mode: "serial" });
    test.use({ viewport: size.viewport, hasTouch: size.touch, isMobile: size.touch });

    let seed: E2eSeed;
    let day: string;
    let dow: number;
    let clientId: string;
    let pat: { email: string; displayName: string; practitionerId: string };

    // The read-only studio-hours row for the test's weekday, on My availability.
    const studioDay = (page: Page) =>
      page.getByTestId("studio-hours").locator("div")
        .filter({ has: page.locator("dt", { hasText: new RegExp(`^${DAY_NAMES[dow]}$`) }) })
        .locator("dd");
    const shot = async (page: Page, name: string) => {
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/1b-${size.name}-${name}.png`, fullPage: true });
    };

    test.beforeAll(async () => {
      seed = await seedE2eStudio();
      await setStudioTimezone(seed.studioId, "UTC");
      const [d] = await sql<{ day: string; dow: number }>(
        "select (current_date + 7)::text as day, extract(dow from current_date + 7)::int as dow",
      );
      day = d.day;
      dow = d.dow;
      for (let i = 0; i <= 6; i++) await seedStudioWideDefault(seed.studioId, i, true, "09:00", "17:00");
      pat = await seedE2eMember(seed);
      ({ clientId } = await seedE2eClient(seed));
      const [cap] = await sql<{ on: boolean }>("select practitioner_capacity_enabled as on from public.studios where id=$1", [seed.studioId]);
      expect(cap.on).toBe(false);
    });

    test("with the switch off, My availability explains the shared hours", async ({ page }) => {
      await loginByMagicLink(page, pat.email);
      await page.goto("/settings/my-availability");
      await expect(page.getByTestId("shared-hours-notice")).toBeVisible();
      await expect(studioDay(page)).toHaveText("9:00 AM – 5:00 PM");
      await expect(page.getByTestId("studio-hours").getByRole("button")).toHaveCount(0);
      await shot(page, "practitioner-shared-hours");
    });

    test("the owner turns on individual practitioner hours", async ({ page }) => {
      await loginAsOwner(page, seed);
      await page.goto("/settings/availability");
      const toggle = page.getByTestId("practitioner-hours-switch").getByRole("checkbox");
      await expect(toggle).not.toBeChecked();
      await toggle.check();
      await expect(toggle).toBeChecked();
      await expect(page.getByRole("navigation", { name: "Schedule scope" })).toBeVisible();
      await shot(page, "owner-switch-on");
      const [row] = await sql<{ on: boolean; cap: boolean }>(
        "select practitioner_hours_enabled as on, practitioner_capacity_enabled as cap from public.studios where id=$1",
        [seed.studioId],
      );
      expect(row).toEqual({ on: true, cap: false });
    });

    test("a practitioner sets their own hours; there are no per-practitioner breaks", async ({ page }) => {
      await loginByMagicLink(page, pat.email);
      await page.goto("/settings/my-availability");
      const item = page.locator("li").filter({ has: page.getByText(DAY_NAMES[dow], { exact: true }) }).first();
      await item.getByRole("button", { name: /^(Customize|Edit)$/ }).click();
      await item.getByLabel(`Open time for ${DAY_NAMES[dow]}`).fill("10:00");
      await item.getByLabel(`Close time for ${DAY_NAMES[dow]}`).fill("14:00");
      await item.getByRole("button", { name: /^Save$/ }).click();
      await expect(page.getByRole("status").filter({ hasText: /Saved .* hours/ })).toBeVisible();
      await expect(page.getByTestId("hours-only-blocks-note")).toBeVisible();
      await expect(page.getByRole("heading", { name: "Repeating breaks" })).toHaveCount(0);
      // The studio's own hours for that weekday stay visible, read only.
      await expect(studioDay(page)).toHaveText("9:00 AM – 5:00 PM");
      await expect(page.getByTestId("studio-hours").getByRole("button")).toHaveCount(0);
      await shot(page, "practitioner-my-availability");
    });

    test("Calendar Day and staff booking use the practitioner's hours; bookings stay studio-wide", async ({ page }) => {
      await loginAsOwner(page, seed);
      await page.goto(`/calendar?view=day&day=${day}`);
      const header = page.locator(`[data-testid="team-day-column-header"][data-practitioner-id="${pat.practitionerId}"]`);
      await expect(header).toContainText("10:00 AM – 2:00 PM");
      await shot(page, "calendar-day");

      await page.goto(`/clients/${clientId}`);
      await page.getByRole("button", { name: /\+ Book appointment/i }).click();
      await page.getByLabel("Date").fill(day);
      await page.getByLabel("Practitioner").selectOption({ label: pat.displayName });
      const slots = page.getByRole("button", { name: SLOT });
      await expect(slots.first()).toHaveText("10:00 AM", { timeout: 20_000 });
      await expect(slots.last()).toHaveText("1:30 PM");
      await shot(page, "staff-booking-slots");

      // Another practitioner's booking at 11:00 still blocks 11:00 for Pat.
      const serviceId = await getE2eServiceId(seed.studioId);
      const [owner] = await sql<{ id: string }>("select id from public.practitioners where studio_id=$1 and role='owner'", [seed.studioId]);
      const { clientId: other } = await seedE2eClient(seed);
      const [res] = await sql<{ result: string }>(
        "select result from public.create_internal_appointment_v2($1,$2,$2,$3,$4,($5::date + time '11:00') at time zone 'UTC',$6,null,null,false)",
        [seed.studioId, owner.id, other, serviceId, day, (randomUUID() + randomUUID()).replace(/-/g, "")],
      );
      expect(res.result).toBe("created");
      await page.goto(`/clients/${clientId}`);
      await page.getByRole("button", { name: /\+ Book appointment/i }).click();
      await page.getByLabel("Date").fill(day);
      await page.getByLabel("Practitioner").selectOption({ label: pat.displayName });
      await expect(slots.first()).toHaveText("10:00 AM", { timeout: 20_000 });
      await expect(page.getByRole("button", { name: "11:00 AM", exact: true })).toHaveCount(0);
    });

    test("with the switch on, the owner still edits the studio hours and a practitioner's hours", async ({ page }) => {
      await loginAsOwner(page, seed);
      await page.goto("/settings/availability");
      await page.getByRole("button", { name: `Edit ${DAY_NAMES[dow]}` }).click();
      await page.getByLabel(`${DAY_NAMES[dow]} opens`).fill("08:00");
      await page.getByLabel(`${DAY_NAMES[dow]} closes`).fill("18:00");
      await page.getByRole("button", { name: /^Save$/ }).click();
      await expect.poll(async () => (await sql<{ h: string }>(
        "select open_time::text || '-' || close_time::text as h from public.studio_availability_default " +
          "where studio_id=$1 and practitioner_id is null and day_of_week=$2",
        [seed.studioId, dow],
      ))[0]?.h).toBe("08:00:00-18:00:00");

      await page.getByRole("navigation", { name: "Schedule scope" }).getByRole("link", { name: pat.displayName }).click();
      await expect(page.getByText(`${pat.displayName}’s weekly hours`)).toBeVisible();
      const item = page.locator("li").filter({ has: page.getByText(DAY_NAMES[dow], { exact: true }) }).first();
      await item.getByRole("button", { name: /^(Customize|Edit)$/ }).click();
      await item.getByLabel(`Open time for ${DAY_NAMES[dow]}`).fill("11:00");
      await item.getByLabel(`Close time for ${DAY_NAMES[dow]}`).fill("15:00");
      await item.getByRole("button", { name: /^Save$/ }).click();
      await expect(page.getByRole("status").filter({ hasText: /Saved .* hours/ })).toBeVisible();
      await shot(page, "owner-edits-practitioner");
    });

    test("the practitioner sees the owner's changes: studio hours read only, their own hours in Calendar Day", async ({ page }) => {
      await loginByMagicLink(page, pat.email);
      await page.goto("/settings/my-availability");
      await expect(studioDay(page)).toHaveText("8:00 AM – 6:00 PM");
      await page.goto(`/calendar?view=day&day=${day}`);
      const own = page.locator(`[data-testid="team-day-column-header"][data-practitioner-id="${pat.practitionerId}"]`);
      await expect(own).toContainText("11:00 AM – 3:00 PM");
      await shot(page, "practitioner-calendar-day");
    });

    const KEPT_OWNER = "Practitioners’ saved hours are kept and return when individual hours are turned on.";
    const KEPT_MINE = "Your saved hours are kept and return when individual hours are turned on.";
    const switchOn = async () =>
      (await sql<{ on: boolean }>("select practitioner_hours_enabled as on from public.studios where id=$1", [seed.studioId]))[0].on;
    const patRows = async () =>
      (await sql<{ h: string }>(
        "select open_time::text || '-' || close_time::text as h from public.studio_availability_default where studio_id=$1 and practitioner_id=$2",
        [seed.studioId, pat.practitionerId],
      )).map((r) => r.h);

    test("the owner turns individual hours off: Pat's saved hours are kept, and Calendar Day shows the studio's", async ({ page }) => {
      await loginAsOwner(page, seed);
      await page.goto("/settings/availability");
      const toggle = page.getByTestId("practitioner-hours-switch").getByRole("checkbox");
      await expect(toggle).toBeChecked();
      await expect(page.getByTestId("saved-hours-kept")).toHaveCount(0);
      await toggle.uncheck();
      await expect.poll(switchOn).toBe(false);
      await page.reload();
      await expect(page.getByTestId("saved-hours-kept")).toHaveText(KEPT_OWNER);
      expect(await patRows()).toEqual(["11:00:00-15:00:00"]);
      await shot(page, "owner-switch-off-kept");

      await page.goto(`/calendar?view=day&day=${day}`);
      const header = page.locator(`[data-testid="team-day-column-header"][data-practitioner-id="${pat.practitionerId}"]`);
      await expect(header.getByTestId("team-day-column-hours")).toHaveText("8:00 AM – 6:00 PM");
      await expect(header.getByTestId("team-day-column-hours-source")).toHaveText("Studio hours");
      await expect(header.getByTestId("team-day-booking-note")).toHaveCount(0);
      await expect(header).not.toContainText("11:00 AM – 3:00 PM");
      await shot(page, "calendar-day-switch-off");
    });

    test("with the switch off, Pat's My availability says the saved hours are kept", async ({ page }) => {
      await loginByMagicLink(page, pat.email);
      await page.goto("/settings/my-availability");
      await expect(page.getByTestId("shared-hours-notice")).toBeVisible();
      await expect(studioDay(page)).toHaveText("8:00 AM – 6:00 PM");
      await expect(page.getByTestId("saved-hours-kept")).toHaveText(KEPT_MINE);
      await expect(page.getByText("11:00 AM – 3:00 PM")).toHaveCount(0);
      await shot(page, "practitioner-switch-off-kept");
    });

    test("the owner turns individual hours back on: Pat's saved hours return everywhere", async ({ page }) => {
      await loginAsOwner(page, seed);
      await page.goto("/settings/availability");
      const toggle = page.getByTestId("practitioner-hours-switch").getByRole("checkbox");
      await expect(toggle).not.toBeChecked();
      await toggle.check();
      await expect(page.getByRole("navigation", { name: "Schedule scope" })).toBeVisible();
      await expect.poll(switchOn).toBe(true);
      await expect(page.getByTestId("saved-hours-kept")).toHaveCount(0);
      expect(await patRows()).toEqual(["11:00:00-15:00:00"]);

      await page.goto(`/calendar?view=day&day=${day}`);
      const header = page.locator(`[data-testid="team-day-column-header"][data-practitioner-id="${pat.practitionerId}"]`);
      await expect(header.getByTestId("team-day-column-hours")).toHaveText("11:00 AM – 3:00 PM");
      await expect(header.getByTestId("team-day-column-hours")).toHaveAttribute("data-hours-source", "own");
      await shot(page, "calendar-day-switch-on-again");
    });
  });
}
