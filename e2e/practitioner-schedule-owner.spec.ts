import { test, expect } from "@playwright/test";
import {
  seedConfirmedAppointment,
  seedE2eClient,
  setStudioTimezone,
  sql,
  seedE2eStudio,
  seedE2eMember,
  setStudioCapacityEnabled,
  seedStudioWideDefault,
  seedPractitionerDefault,
  getPractitionerWeekday,
  type E2eSeed,
} from "./helpers/seed";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { E2E_APP_ORIGIN } from "./helpers/local-env";
import { randomUUID } from "node:crypto";
test.describe.configure({ mode: "serial" });
const MON = 1;
let seed: E2eSeed;
let memberA: { email: string; displayName: string; practitionerId: string };
let memberB: { email: string; displayName: string; practitionerId: string };
test.beforeAll(async () => {
  expect(E2E_APP_ORIGIN).toMatch(/^https?:\/\/(localhost|127\.0\.0\.1)/);
  seed = await seedE2eStudio();
  memberA = await seedE2eMember(seed);
  memberB = await seedE2eMember(seed);
  await setStudioCapacityEnabled(seed.studioId, true);
  await seedStudioWideDefault(seed.studioId, MON, true, "09:00", "17:00");
});
test("owner customizes and resets a practitioner weekday; other practitioners stay inherited", async ({
  page,
}) => {
  await loginAsOwner(page, seed);
  await page.goto("/settings/availability");
  await expect(page.getByRole("link", { name: "Studio default" })).toBeVisible();
  await expect(page.getByRole("link", { name: memberA.displayName })).toBeVisible();
  await expect(page.getByRole("link", { name: memberB.displayName })).toBeVisible();
  await page.goto(`/settings/availability?practitioner=${memberA.practitionerId}`);
  const mondayA = page.getByRole("listitem").filter({ hasText: "Monday" });
  await expect(mondayA.getByText("Using studio default")).toBeVisible();
  await mondayA.getByRole("button", { name: "Customize" }).click();
  await mondayA.getByLabel("Open time for Monday").fill("11:00");
  await mondayA.getByLabel("Close time for Monday").fill("15:00");
  await mondayA.getByRole("button", { name: "Save" }).click();
  await expect
    .poll(async () => {
      const r = await getPractitionerWeekday(seed.studioId, memberA.practitionerId, MON);
      return r ? `${r.is_open}:${String(r.open_time).slice(0, 5)}-${String(r.close_time).slice(0, 5)}` : null;
    })
    .toBe("true:11:00-15:00");
  await expect(
    page.getByRole("listitem").filter({ hasText: "Monday" }).getByText("Custom hours"),
  ).toBeVisible();
  await page.goto(`/settings/availability?practitioner=${memberB.practitionerId}`);
  await expect(
    page.getByRole("listitem").filter({ hasText: "Monday" }).getByText("Using studio default"),
  ).toBeVisible();
  expect(await getPractitionerWeekday(seed.studioId, memberB.practitionerId, MON)).toBeNull();
  await page.goto(`/settings/availability?practitioner=${memberA.practitionerId}`);
  await page
    .getByRole("listitem")
    .filter({ hasText: "Monday" })
    .getByRole("button", { name: "Reset to studio default" })
    .click();
  await expect
    .poll(() => getPractitionerWeekday(seed.studioId, memberA.practitionerId, MON))
    .toBeNull();
  await expect(
    page.getByRole("listitem").filter({ hasText: "Monday" }).getByText("Using studio default"),
  ).toBeVisible();
});
test("a tampered / unknown practitioner id falls back to Studio default scope", async ({
  page,
}) => {
  await loginAsOwner(page, seed);
  await page.goto(`/settings/availability?practitioner=${randomUUID()}`);
  await expect(page.getByRole("link", { name: "Studio default" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(
    page.getByRole("button", { name: "Customize full week from studio default" }),
  ).toHaveCount(0);
});
test("rollback: with retained practitioner rows, the flag-OFF page renders studio-wide only (no crash)", async ({
  page,
}) => {
  await seedPractitionerDefault(seed.studioId, memberA.practitionerId, MON, true, "11:00", "15:00");
  await setStudioCapacityEnabled(seed.studioId, false);
  await loginAsOwner(page, seed);
  await page.goto("/settings/availability");
  await expect(page.getByRole("heading", { name: /^Availability$/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "Studio default" })).toHaveCount(0);
  const a = await getPractitionerWeekday(seed.studioId, memberA.practitionerId, MON);
  expect(a?.open_time).toMatch(/^11:00/);
});

function nextMonday(): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + (((8 - d.getUTCDay()) % 7) || 7));
  return d.toISOString().slice(0, 10);
}

for (const [name, viewport] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 800 }]] as const) {
  test.describe(`own hours and time off (${name})`, () => {
    test.use({ viewport, hasTouch: name === "phone", isMobile: name === "phone" });

    test("a practitioner sets their own hours, a day off and blocked time; a booked visit stays", async ({ page }) => {
      const seed = await seedE2eStudio();
      const { clientId } = await seedE2eClient(seed);
      const me = await seedE2eMember(seed);
      const colleague = await seedE2eMember(seed);
      await setStudioCapacityEnabled(seed.studioId, true);
      await setStudioTimezone(seed.studioId, "UTC");
      await seedStudioWideDefault(seed.studioId, MON, true, "09:00", "17:00");
      const day = nextMonday();
      const visitId = await seedConfirmedAppointment(seed.studioId, me.practitionerId, clientId, `${day}T09:00:00Z`, `${day}T10:00:00Z`);
      const visit = () => sql("select to_jsonb(a) v from public.appointments a where id = $1", [visitId]);
      const before = await visit();

      await loginByMagicLink(page, me.email);
      await page.goto("/settings");
      if (name === "phone") await page.getByRole("button", { name: "Settings menu" }).click();
      const menu = name === "phone" ? page.getByRole("dialog", { name: "Settings menu" }) : page.getByRole("complementary", { name: "Settings navigation" });
      await menu.getByRole("link", { name: "Booking & availability" }).click();
      await page.getByRole("link", { name: "Availability", exact: true }).last().click();
      await expect(page).toHaveURL(/\/settings\/availability/);

      await expect(page.getByRole("heading", { name: `${me.displayName}’s weekly hours` })).toBeVisible();
      await expect(page.getByText(colleague.displayName)).toHaveCount(0);
      await expect(page.getByLabel("Applies to")).toHaveCount(0);

      const monday = page.getByRole("listitem").filter({ hasText: "Monday" });
      await monday.getByRole("button", { name: "Customize" }).click();
      await page.getByLabel("Open time for Monday").fill("11:00");
      await page.getByLabel("Close time for Monday").fill("15:00");
      await monday.getByRole("button", { name: "Save" }).click();
      await expect(page.getByText(`Saved Monday hours for ${me.displayName}.`)).toBeVisible();
      expect(await getPractitionerWeekday(seed.studioId, me.practitionerId, MON)).toMatchObject({ open_time: "11:00:00", close_time: "15:00:00" });
      expect(await visit()).toEqual(before);

      await page.getByLabel("Override date").fill(day);
      await page.getByLabel("Open on this date").uncheck();
      await page.getByRole("button", { name: /^Save override/ }).click();
      await expect(page.getByText(`Closed for ${me.displayName}`)).toBeVisible();

      const blocks = page.getByRole("heading", { name: "Block time" }).locator("xpath=ancestor::section[1]");
      await blocks.getByLabel("Date", { exact: true }).fill(day);
      await blocks.getByRole("button", { name: "Add block" }).click();
      await expect(blocks.getByRole("button", { name: "Delete" })).toHaveCount(1);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });
      await blocks.getByRole("button", { name: "Delete" }).click();
      await expect(blocks.getByRole("button", { name: "Delete" })).toHaveCount(0);

      await page.goto(`/settings/availability?practitioner=${colleague.practitionerId}`);
      await expect(page.getByRole("heading", { name: `${me.displayName}’s weekly hours` })).toBeVisible();
      await expect(page.getByText(colleague.displayName)).toHaveCount(0);
      expect(await visit()).toEqual(before);
      expect(await sql("select practitioner_id from public.studio_availability_overrides where studio_id = $1", [seed.studioId]))
        .toEqual([{ practitioner_id: me.practitionerId }]);
    });
  });
}
