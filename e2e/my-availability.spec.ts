import { test, expect, type Page } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eMember,
  seedE2eClient,
  setStudioCapacityEnabled,
  setStudioCapacityBookingEnabled,
  setStudioTimezone,
  seedStudioWideDefault,
  seedServiceEligibility,
  getE2eServiceId,
  sql,
  type E2eSeed,
} from "./helpers/seed";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";

// HON-48 slice 1a: "My availability". A practitioner edits their own hours; a
// practitioner is refused for a colleague's hours through the UI AND through a
// direct server-action call; the owner edits a selected practitioner's hours;
// an hours change that conflicts with a booking shows the conflict and leaves
// the booking in place; the saved hours are the hours Calendar Day and staff
// booking use; the owner still edits the studio hours, which a practitioner
// sees read only; and a practitioner's own day off shows in their Calendar.
//
// Synthetic studio on the LOCAL stack, per-practitioner scheduling on, UTC.
// Runs at desktop and iPad-portrait sizes. Never Willow / production data.
//
// Public booking is NOT asserted here: the public page still reads studio-wide
// hours (app/book/[slug]/actions.ts, getAvailableSlots with no practitioner),
// and practitioner-aware public booking is a separate slice (the public picker).

const SHOTS = process.env.HON48_SCREENSHOT_DIR;
const SLOT = /^\d{1,2}:\d{2}\s?(AM|PM)$/i;
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const SIZES = [
  { name: "desktop", viewport: { width: 1280, height: 900 } },
  { name: "ipad-portrait", viewport: { width: 820, height: 1180 } },
] as const;

for (const size of SIZES) {
  test.describe(`My availability (${size.name})`, () => {
    test.describe.configure({ mode: "serial" });
    test.use({ viewport: size.viewport });

    let seed: E2eSeed;
    let day: string;
    let dow: number;
    let offDay: string;
    let clientId: string;
    let serviceId: string;
    let apptId: string;
    let pat: { email: string; displayName: string; practitionerId: string };
    let cole: { email: string; displayName: string; practitionerId: string };

    const shot = async (page: Page, name: string) => {
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${size.name}-${name}.png`, fullPage: true });
    };
    const scopedRow = async (practitionerId: string) =>
      (await sql<{ is_open: boolean; open: string | null; close: string | null }>(
        "select is_open, open_time::text as open, close_time::text as close from public.studio_availability_default " +
          "where studio_id=$1 and practitioner_id=$2 and day_of_week=$3",
        [seed.studioId, practitionerId, dow],
      ))[0] ?? null;
    const studioRow = async () =>
      (await sql<{ is_open: boolean; open: string | null; close: string | null }>(
        "select is_open, open_time::text as open, close_time::text as close from public.studio_availability_default " +
          "where studio_id=$1 and practitioner_id is null and day_of_week=$2",
        [seed.studioId, dow],
      ))[0] ?? null;
    const dayItem = (page: Page) =>
      page.locator("li").filter({ has: page.getByText(DAY_NAMES[dow], { exact: true }) }).first();
    async function setDayHours(page: Page, open: string, close: string) {
      const item = dayItem(page);
      await item.getByRole("button", { name: /^(Customize|Edit)$/ }).click();
      await item.getByLabel(`Open time for ${DAY_NAMES[dow]}`).fill(open);
      await item.getByLabel(`Close time for ${DAY_NAMES[dow]}`).fill(close);
      await item.getByRole("button", { name: /^Save$/ }).click();
    }

    test.beforeAll(async () => {
      seed = await seedE2eStudio();
      await setStudioTimezone(seed.studioId, "UTC");
      await setStudioCapacityEnabled(seed.studioId, true);
      await setStudioCapacityBookingEnabled(seed.studioId, true);
      const [d] = await sql<{ day: string; dow: number; off: string }>(
        "select (current_date + 7)::text as day, extract(dow from current_date + 7)::int as dow, (current_date + 8)::text as off",
      );
      day = d.day;
      dow = d.dow;
      offDay = d.off;
      for (let i = 0; i <= 6; i++) await seedStudioWideDefault(seed.studioId, i, true, "09:00", "17:00");
      pat = await seedE2eMember(seed);
      cole = await seedE2eMember(seed);
      serviceId = await getE2eServiceId(seed.studioId);
      await seedServiceEligibility(seed.studioId, serviceId, pat.practitionerId);
      await seedServiceEligibility(seed.studioId, serviceId, cole.practitionerId);
      ({ clientId } = await seedE2eClient(seed));
      // Pat's booking at 15:00, inside today's studio hours.
      const [row] = await sql<{ id: string }>(
        "insert into public.appointments " +
          "(id,studio_id,client_id,practitioner_id,service_id,starts_at,ends_at,duration_minutes,buffer_minutes_snapshot,blocked_ends_at,status) " +
          "values (gen_random_uuid(),$1,$2,$3,$4,($5::date + time '15:00') at time zone 'UTC',($5::date + time '15:30') at time zone 'UTC',30,0," +
          "($5::date + time '15:30') at time zone 'UTC','confirmed') returning id",
        [seed.studioId, clientId, pat.practitionerId, serviceId, day],
      );
      apptId = row.id;
    });

    test("a practitioner edits their own hours; the conflicting booking is shown and stays booked", async ({ page }) => {
      await loginByMagicLink(page, pat.email);
      await page.goto("/settings");
      await expect(page.getByRole("link", { name: "My availability" }).first()).toBeVisible();
      await page.goto("/settings/my-availability");
      await expect(page.getByRole("heading", { name: "My availability" })).toBeVisible();
      // The practitioner never gets a choice of whose hours or breaks to edit.
      await expect(page.getByLabel("Applies to")).toHaveCount(0);
      await shot(page, "practitioner-my-availability");

      const before = await sql("select status, starts_at, ends_at, practitioner_id from public.appointments where id=$1", [apptId]);
      await setDayHours(page, "10:00", "14:00");
      await expect(page.getByRole("status").filter({ hasText: /Saved .* hours/ })).toBeVisible();
      const conflict = page.getByTestId("availability-conflicts");
      await expect(conflict).toBeVisible();
      await expect(conflict).toContainText("still booked");
      await expect(conflict).toContainText("3:00 PM to 3:30 PM");
      await shot(page, "practitioner-conflict");

      expect(await scopedRow(pat.practitionerId)).toEqual({ is_open: true, open: "10:00:00", close: "14:00:00" });
      const after = await sql("select status, starts_at, ends_at, practitioner_id from public.appointments where id=$1", [apptId]);
      expect(after).toEqual(before);
    });

    test("a practitioner is refused for a colleague's hours in the UI and by a direct server-action call", async ({ page }) => {
      await loginByMagicLink(page, pat.email);
      // UI: the owner's per-practitioner editor is not available to them.
      await page.goto(`/settings/availability?practitioner=${cole.practitionerId}`);
      await expect(page.getByText(/Only studio owners can change availability/)).toBeVisible();
      await expect(page.getByText(`${cole.displayName}’s weekly hours`)).toHaveCount(0);

      // Direct call: the real server action, with the target rewritten in flight
      // from Pat's own id to the colleague's.
      await page.goto("/settings/my-availability");
      let rewritten = 0;
      await page.route("**/settings/my-availability", async (route) => {
        const req = route.request();
        const body = req.postDataBuffer();
        if (req.method() === "POST" && req.headers()["next-action"] && body) {
          const text = body.toString("latin1");
          if (text.includes(pat.practitionerId)) {
            rewritten++;
            return route.continue({ postData: Buffer.from(text.split(pat.practitionerId).join(cole.practitionerId), "latin1") });
          }
        }
        return route.continue();
      });
      await setDayHours(page, "06:00", "07:00");
      await expect(page.getByRole("status").filter({ hasText: "You can change only your own availability." })).toBeVisible();
      expect(rewritten).toBeGreaterThan(0);
      expect(await scopedRow(cole.practitionerId)).toBeNull();
      expect(await scopedRow(pat.practitionerId)).toEqual({ is_open: true, open: "10:00:00", close: "14:00:00" });
    });

    test("the owner selects a practitioner and edits that person's hours", async ({ page }) => {
      await loginAsOwner(page, seed);
      await page.goto("/settings/availability");
      await page.getByRole("navigation", { name: "Schedule scope" }).getByRole("link", { name: cole.displayName }).click();
      await expect(page.getByText(`${cole.displayName}’s weekly hours`)).toBeVisible();
      await setDayHours(page, "12:00", "16:00");
      await expect(page.getByRole("status").filter({ hasText: /Saved .* hours/ })).toBeVisible();
      await shot(page, "owner-selected-practitioner");
      expect(await scopedRow(cole.practitionerId)).toEqual({ is_open: true, open: "12:00:00", close: "16:00:00" });
    });

    test("Calendar Day and staff booking use the same saved hours", async ({ page }) => {
      await loginAsOwner(page, seed);
      await page.goto(`/calendar?view=day&day=${day}`);
      const header = (id: string) => page.locator(`[data-testid="team-day-column-header"][data-practitioner-id="${id}"]`);
      await expect(header(pat.practitionerId)).toContainText("10:00 AM – 2:00 PM");
      await expect(header(cole.practitionerId)).toContainText("12:00 PM – 4:00 PM");
      await shot(page, "calendar-day");

      await page.goto(`/clients/${clientId}`);
      await page.getByRole("button", { name: /\+ Book appointment/i }).click();
      await page.getByLabel("Date").fill(day);
      for (const [p, first, last] of [
        [pat, "10:00 AM", "1:30 PM"],
        [cole, "12:00 PM", "3:30 PM"],
      ] as const) {
        await page.getByLabel("Practitioner").selectOption({ label: p.displayName });
        const slots = page.getByRole("button", { name: SLOT });
        await expect(slots.first()).toHaveText(first, { timeout: 20_000 });
        await expect(slots.last()).toHaveText(last);
        if (p === pat) await shot(page, "staff-booking-slots");
      }
    });

    test("the owner still edits the studio hours while individual hours are on", async ({ page }) => {
      await loginAsOwner(page, seed);
      await page.goto("/settings/availability");
      await page.getByRole("button", { name: `Edit ${DAY_NAMES[dow]}` }).click();
      await page.getByLabel(`${DAY_NAMES[dow]} opens`).fill("08:00");
      await page.getByLabel(`${DAY_NAMES[dow]} closes`).fill("18:00");
      await page.getByRole("button", { name: /^Save$/ }).click();
      await expect.poll(studioRow).toEqual({ is_open: true, open: "08:00:00", close: "18:00:00" });
      // Pat's own hours for that weekday are untouched.
      expect(await scopedRow(pat.practitionerId)).toEqual({ is_open: true, open: "10:00:00", close: "14:00:00" });
    });

    test("a practitioner sees the studio hours read only, takes a day off, and sees both in Calendar", async ({ page }) => {
      await loginByMagicLink(page, pat.email);
      await page.goto("/settings/my-availability");
      const studio = page.getByTestId("studio-hours");
      const studioDay = studio.locator("div").filter({ has: page.locator("dt", { hasText: new RegExp(`^${DAY_NAMES[dow]}$`) }) });
      await expect(studioDay.locator("dd")).toHaveText("8:00 AM – 6:00 PM");
      await expect(studio.getByRole("button")).toHaveCount(0);
      await expect(studio.getByRole("textbox")).toHaveCount(0);

      await page.getByLabel("Override date").fill(offDay);
      await page.getByLabel("Open on this date").uncheck();
      await page.getByRole("button", { name: `Save override for ${pat.displayName}` }).click();
      await expect(page.getByRole("status").filter({ hasText: "Saved a date override" })).toBeVisible();
      await expect(page.getByText(`Closed for ${pat.displayName}`)).toBeVisible();
      await shot(page, "practitioner-day-off");
      const [off] = await sql<{ is_open: boolean }>(
        "select is_open from public.studio_availability_overrides where studio_id=$1 and practitioner_id=$2 and effective_date=$3",
        [seed.studioId, pat.practitionerId, offDay],
      );
      expect(off).toEqual({ is_open: false });

      const own = page.locator(`[data-testid="team-day-column-header"][data-practitioner-id="${pat.practitionerId}"]`);
      await page.goto(`/calendar?view=day&day=${day}`);
      await expect(own).toContainText("10:00 AM – 2:00 PM");
      // A practitioner's first Calendar visit settles on their own selection: the
      // sidebar replaces the URL with ?people=. Let it land before navigating on.
      await page.waitForURL(/[?&]people=/);
      await shot(page, "practitioner-calendar-day");
      // On the day off their column is left out and the day says so.
      await page.goto(`/calendar?view=day&day=${offDay}`);
      await expect(page.getByTestId("team-day-not-working")).toContainText(pat.displayName);
      await expect(own).toHaveCount(0);
      await shot(page, "practitioner-calendar-day-off");
    });
  });
}
