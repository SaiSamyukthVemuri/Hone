import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { seedE2eMember, seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";

const TIME = /^\d{1,2}:\d{2}\s*[AP]M$/i;
const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile-390", width: 390, height: 844 },
] as const;

let seed: E2eSeed;
let ownerId: string;
let member: { email: string; displayName: string; practitionerId: string };

const setSwitches = (choice: boolean, hours: boolean) =>
  sql(`update public.studios set public_practitioner_choice_enabled = $2, practitioner_hours_enabled = $3 where id = $1`, [seed.studioId, choice, hours]);
const weeklyHours = (practitionerId: string, open: string | null, close: string | null) =>
  sql(
    `insert into public.studio_availability_default (studio_id, practitioner_id, day_of_week, is_open, open_time, close_time)
     select $1, $2, d, $3::time is not null, $3::time, $4::time from generate_series(0, 6) d`,
    [seed.studioId, practitionerId, open, close],
  );
const times = (page: Page) => page.getByRole("group", { name: "Available times" }).getByRole("button", { name: TIME });

async function openNextWeek(page: Page) {
  await page.goto(`/book/${seed.slug}`);
  await page.getByRole("button", { name: /new client/i }).click();
  await page.getByRole("button", { name: "Next week" }).click();
  await expect(times(page).first()).toBeVisible({ timeout: 20_000 });
}

test.beforeEach(async () => {
  seed = await seedE2eStudio();
  await sql(`update public.studios set booking_steps_v6_enabled = true where id = $1`, [seed.studioId]);
  member = await seedE2eMember(seed);
  ownerId = (await sql<{ id: string }>(`select id from public.practitioners where studio_id = $1 and role = 'owner'`, [seed.studioId]))[0]!.id;
});

for (const vp of VIEWPORTS) {
  test(`Any available shows only times someone can take, and holds one of them (${vp.name})`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await setSwitches(true, true);
    await weeklyHours(ownerId, null, null);
    await weeklyHours(member.practitionerId, "10:00", "10:30");

    await openNextWeek(page);
    await expect(page.getByRole("radio", { name: "Any available" })).toBeChecked();
    await expect(page.getByText(member.displayName, { exact: true })).toBeVisible();
    expect(await page.content()).not.toContain(member.email);
    await expect(times(page)).toHaveText(["10:00 AM"]);

    await times(page).first().click();
    const email = `any-available-${randomUUID().slice(0, 8)}@harness.local`;
    await page.locator("#first-visit-name").fill("Synthetic First Visit");
    await page.locator("#first-visit-email").fill(email);
    await page.locator("#first-visit-phone").fill("4165550142");
    await page.getByRole("button", { name: "Continue to intake" }).click();
    await expect(page).toHaveURL(/\/visit\/finish\?hold=/, { timeout: 20_000 });
    const holds = await sql<{ practitioner_id: string | null; t: string }>(
      `select h.practitioner_id, to_char(h.starts_at at time zone s.timezone, 'HH24:MI') as t
         from public.public_booking_holds h join public.studios s on s.id = h.studio_id
        where h.studio_id = $1 and h.released_at is null`,
      [seed.studioId],
    );
    expect(holds).toEqual([{ practitioner_id: null, t: "10:00" }]);
  });
}

test("a studio that switched nothing on shows no practitioners and the studio's own hours", async ({ page }) => {
  await setSwitches(false, true);
  await weeklyHours(ownerId, null, null);
  await weeklyHours(member.practitionerId, "10:00", "10:30");
  await setSwitches(false, false);

  await openNextWeek(page);
  await expect(page.getByRole("radio", { name: "Any available" })).toHaveCount(0);
  await expect(page.getByText(member.displayName)).toHaveCount(0);
  await expect(times(page).first()).toHaveText("6:00 AM");
  expect(await times(page).count()).toBeGreaterThan(5);
});
