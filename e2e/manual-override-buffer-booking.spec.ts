import { test, expect, type Browser, type Page } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eClient,
  seedE2eMember,
  setStudioBufferMinutes,
  seedFutureAppointmentAt,
  getOwnerPractitionerId,
  getStudioTimezone,
  getAppointmentsForClient,
  getAppointmentInterval,
  type E2eSeed,
} from "./helpers/seed";
import { keepBothSameDay, loginByMagicLink } from "./helpers/flows";
test.describe.configure({ mode: "serial" });
const NEIGHBOUR = "15:00";
const PROXIMATE = "14:30";
const OVERLAP = "15:30";
const OVERLAP_COPY = /This time overlaps another appointment or a block/i;
async function expectNoPageOverflow(page: Page, label: string) {
  const w = await page.evaluate(() => ({
    s: document.documentElement.scrollWidth,
    c: document.documentElement.clientWidth,
  }));
  expect(w.s, `${label}: no horizontal overflow (${w.s} vs ${w.c})`).toBeLessThanOrEqual(w.c);
}
async function seedBufferScenario(): Promise<{
  seed: E2eSeed;
  clientId: string;
  neighbourId: string;
}> {
  const seed = await seedE2eStudio();
  await setStudioBufferMinutes(seed.studioId, 30);
  const { clientId } = await seedE2eClient(seed);
  const ownerId = await getOwnerPractitionerId(seed.studioId);
  const tz = await getStudioTimezone(seed.studioId);
  const neighbourId = await seedFutureAppointmentAt(seed.studioId, ownerId, clientId, tz, NEIGHBOUR);
  return { seed, clientId, neighbourId };
}
async function submitOverrideBooking(page: Page, clientId: string, localHHMM: string) {
  await page.goto(`/clients/${clientId}?book=1`);
  await page.waitForURL((url) => !url.searchParams.has("book"));
  await expect(page.getByRole("heading", { name: "Book appointment" })).toBeVisible();
  const overrideToggle = page.getByRole("checkbox", {
    name: /Book outside your normal availability/i,
  });
  await expect(overrideToggle).toBeVisible({ timeout: 20_000 });
  await overrideToggle.check();
  await page.locator('input[type="time"]').fill(localHHMM);
  await page
    .getByRole("checkbox", { name: /I confirm I want to book this out-of-hours time/i })
    .check();
  await page.getByRole("button", { name: /^Book out-of-hours$/ }).click();
  await keepBothSameDay(page);
}
test("owner override books a buffer-proximate time the suggested slots hide; actual overlap still rejected (desktop)", async ({
  page,
}) => {
  const { seed, clientId, neighbourId } = await seedBufferScenario();
  await loginByMagicLink(page, seed.ownerEmail);
  await submitOverrideBooking(page, clientId, PROXIMATE);
  await page.waitForURL(/\/calendar\/[0-9a-f-]{36}/i, { timeout: 20_000 });
  const afterOne = await getAppointmentsForClient(seed.studioId, clientId);
  expect(afterOne, "neighbour + the new proximate booking").toHaveLength(2);
  const created = afterOne.find((a) => a.id !== neighbourId)!;
  const interval = (await getAppointmentInterval(created.id))!;
  expect(interval.status).toBe("confirmed");
  const neighbour = (await getAppointmentInterval(neighbourId))!;
  expect(new Date(interval.ends_at).getTime()).toBe(new Date(neighbour.starts_at).getTime());
  await submitOverrideBooking(page, clientId, OVERLAP);
  await expect(page.getByText(OVERLAP_COPY)).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(/\/clients\//);
  const afterTwo = await getAppointmentsForClient(seed.studioId, clientId);
  expect(afterTwo, "overlap rejected — still only 2 appointments").toHaveLength(2);
});
test("non-owner never sees the override control (owner-only)", async ({ page }) => {
  const { seed, clientId } = await seedBufferScenario();
  const member = await seedE2eMember(seed);
  await loginByMagicLink(page, member.email);
  await page.goto(`/clients/${clientId}?book=1`);
  await page.waitForURL((url) => !url.searchParams.has("book"));
  await expect(page.getByRole("heading", { name: "Book appointment" })).toBeVisible();
  await expect(
    page.getByRole("checkbox", { name: /Book outside your normal availability/i }),
  ).toHaveCount(0);
});
test("same override flow completes on an iPhone viewport (Chloe's workflow)", async ({
  browser,
}: {
  browser: Browser;
}) => {
  const { seed, clientId, neighbourId } = await seedBufferScenario();
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    deviceScaleFactor: 2,
  });
  try {
    const page = await ctx.newPage();
    await loginByMagicLink(page, seed.ownerEmail);
    await submitOverrideBooking(page, clientId, PROXIMATE);
    await page.waitForURL(/\/calendar\/[0-9a-f-]{36}/i, { timeout: 20_000 });
    const appts = await getAppointmentsForClient(seed.studioId, clientId);
    expect(appts, "neighbour + the new proximate booking").toHaveLength(2);
    const created = appts.find((a) => a.id !== neighbourId)!;
    expect((await getAppointmentInterval(created.id))!.status).toBe("confirmed");
    await expectNoPageOverflow(page, "iPhone booking → calendar");
  } finally {
    await ctx.close();
  }
});
