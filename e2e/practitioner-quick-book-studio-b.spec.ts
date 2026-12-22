import { test, expect, type Page } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eMember,
  seedE2eClient,
  getE2eServiceId,
  seedServiceEligibility,
  setStudioCapacityEnabled,
  setStudioCapacityBookingEnabled,
  setPractitionerActive,
  seedPractitionerDefault,
  getStudioTimezone,
  getClientAppointmentsWithPractitioner,
  getSourceReservationKeys,
  getOwnerPractitionerId,
  type E2eSeed,
} from "./helpers/seed";
import { keepBothSameDay, loginByMagicLink } from "./helpers/flows";
import { todayInTz } from "../lib/booking/tz";
test.describe.configure({ mode: "serial" });
const SLOT = /^\d{1,2}:\d{2}\s?(AM|PM)$/i;
const DRAWER = (page: Page) =>
  page.getByRole("dialog", { name: "New appointment" });
const CHOOSER = (page: Page) =>
  page.getByRole("dialog", { name: "Choose action for selected time" });
let seed: E2eSeed;
let serviceId = "";
let clientId = "";
let studioToday = "";
let A: { email: string; displayName: string; practitionerId: string };
let B: { email: string; displayName: string; practitionerId: string };
let C: { email: string; displayName: string; practitionerId: string };
let legacy: E2eSeed;
let legacyServiceId = "";
let legacyClientId = "";
let legacyToday = "";
let legacyOwnerPractitionerId = "";
test.beforeAll(async () => {
  seed = await seedE2eStudio();
  serviceId = await getE2eServiceId(seed.studioId);
  ({ clientId } = await seedE2eClient(seed));
  A = await seedE2eMember(seed);
  B = await seedE2eMember(seed);
  C = await seedE2eMember(seed);
  await setPractitionerActive(C.practitionerId, false);
  await setStudioCapacityEnabled(seed.studioId, true);
  await setStudioCapacityBookingEnabled(seed.studioId, true);
  await seedServiceEligibility(seed.studioId, serviceId, A.practitionerId);
  await seedServiceEligibility(seed.studioId, serviceId, B.practitionerId);
  for (let d = 0; d <= 6; d++) {
    await seedPractitionerDefault(seed.studioId, A.practitionerId, d, true, "06:00", "22:00");
    await seedPractitionerDefault(seed.studioId, B.practitionerId, d, true, "06:00", "22:00");
  }
  studioToday = todayInTz(await getStudioTimezone(seed.studioId));
  legacy = await seedE2eStudio();
  legacyServiceId = await getE2eServiceId(legacy.studioId);
  ({ clientId: legacyClientId } = await seedE2eClient(legacy));
  legacyOwnerPractitionerId = await getOwnerPractitionerId(legacy.studioId);
  legacyToday = todayInTz(await getStudioTimezone(legacy.studioId));
});
async function openDesktopQuickBook(page: Page, dateStr: string) {
  await page.goto("/calendar?view=week&layout=grid");
  await page
    .getByRole("button", { name: `Open quick-book draft for ${dateStr}` })
    .click();
  await expect(DRAWER(page)).toBeVisible({ timeout: 20_000 });
}
async function pickClient(page: Page, runId: string) {
  const d = DRAWER(page);
  await d.getByPlaceholder("Find existing client").fill(`Notes Client ${runId}`);
  await d.getByRole("button", { name: new RegExp(runId) }).first().click();
}
async function pickService(page: Page, svcId: string) {
  await DRAWER(page).getByRole("combobox").first().selectOption(svcId);
}
async function apptIds(studioId: string, cId: string): Promise<string[]> {
  return (await getClientAppointmentsWithPractitioner(studioId, cId)).map((a) => a.id);
}
test.describe("desktop calendar Quick Book (capacity ON)", () => {
  test("owner opens Quick Book from the DayColumn, targets B, books a B slot", async ({ page }) => {
    await loginByMagicLink(page, seed.ownerEmail);
    await openDesktopQuickBook(page, studioToday);
    const d = DRAWER(page);
    await pickClient(page, seed.runId);
    await pickService(page, serviceId);
    const selector = d.getByLabel("Practitioner");
    await expect(selector).toBeVisible({ timeout: 20_000 });
    await expect(d.getByRole("option", { name: C.displayName })).toHaveCount(0);
    await selector.selectOption(B.practitionerId);
    await expect(d.getByTestId("assigned-practitioner")).toContainText(B.displayName);
    const slot = d.getByRole("button", { name: SLOT });
    await expect(slot.first()).toBeVisible({ timeout: 20_000 });
    const before = await apptIds(seed.studioId, clientId);
    await slot.last().click();
    await d.getByRole("button", { name: /^Book appointment$/ }).click();
    await expect(d).toBeHidden({ timeout: 20_000 });
    await expect
      .poll(async () => (await apptIds(seed.studioId, clientId)).length, {
        timeout: 15_000,
      })
      .toBe(before.length + 1);
    const after = await getClientAppointmentsWithPractitioner(seed.studioId, clientId);
    const created = after.find((a) => !before.includes(a.id))!;
    expect(created.practitioner_id).toBe(B.practitionerId);
    expect(await getSourceReservationKeys("appointment", created.id)).toEqual([
      B.practitionerId,
    ]);
  });
  test("switching the target A->B clears the picked slot (stale A cannot submit for B)", async ({ page }) => {
    await loginByMagicLink(page, seed.ownerEmail);
    await openDesktopQuickBook(page, studioToday);
    const d = DRAWER(page);
    await pickClient(page, seed.runId);
    await pickService(page, serviceId);
    const selector = d.getByLabel("Practitioner");
    await selector.selectOption(A.practitionerId);
    await expect(d.getByTestId("assigned-practitioner")).toContainText(A.displayName);
    const slot = d.getByRole("button", { name: SLOT });
    await expect(slot.first()).toBeVisible({ timeout: 20_000 });
    await slot.last().click();
    const submit = d.getByRole("button", { name: /^Book appointment$/ });
    await expect(submit).toBeEnabled();
    await selector.selectOption(B.practitionerId);
    await expect(d.getByTestId("assigned-practitioner")).toContainText(B.displayName);
    await expect(submit).toBeDisabled();
    await expect(slot.first()).toBeVisible({ timeout: 20_000 });
    await slot.last().click();
    await expect(submit).toBeEnabled();
  });
  test("a member sees no practitioner selector and books only themselves", async ({ page }) => {
    await loginByMagicLink(page, A.email);
    await openDesktopQuickBook(page, studioToday);
    const d = DRAWER(page);
    await pickClient(page, seed.runId);
    await pickService(page, serviceId);
    await expect(d.getByLabel("Practitioner")).toHaveCount(0);
    const slot = d.getByRole("button", { name: SLOT });
    await expect(slot.first()).toBeVisible({ timeout: 20_000 });
    const before = await apptIds(seed.studioId, clientId);
    await slot.last().click();
    await d.getByRole("button", { name: /^Book appointment$/ }).click();
    await keepBothSameDay(page);
    await expect(d).toBeHidden({ timeout: 20_000 });
    await expect
      .poll(async () => (await apptIds(seed.studioId, clientId)).length, {
        timeout: 15_000,
      })
      .toBe(before.length + 1);
    const after = await getClientAppointmentsWithPractitioner(seed.studioId, clientId);
    const created = after.find((a) => !before.includes(a.id))!;
    expect(created.practitioner_id).toBe(A.practitionerId);
  });
  test("Legacy capacity-OFF studio: the owner's selector offers the studio's practitioners and books the owner (#1320)", async ({ page }) => {
    await loginByMagicLink(page, legacy.ownerEmail);
    await openDesktopQuickBook(page, legacyToday);
    const d = DRAWER(page);
    await pickClient(page, legacy.runId);
    await pickService(page, legacyServiceId);
    const selector = d.getByLabel("Practitioner");
    await expect(selector).toBeVisible({ timeout: 20_000 });
    await expect(selector.getByRole("option")).toHaveCount(1);
    await expect(selector).toHaveValue(legacyOwnerPractitionerId);
    const slot = d.getByRole("button", { name: SLOT });
    await expect(slot.first()).toBeVisible({ timeout: 20_000 });
    const before = await apptIds(legacy.studioId, legacyClientId);
    await slot.last().click();
    await d.getByRole("button", { name: /^Book appointment$/ }).click();
    await expect(d).toBeHidden({ timeout: 20_000 });
    await expect
      .poll(async () => (await apptIds(legacy.studioId, legacyClientId)).length, {
        timeout: 15_000,
      })
      .toBe(before.length + 1);
    const after = await getClientAppointmentsWithPractitioner(
      legacy.studioId,
      legacyClientId,
    );
    const created = after.find((a) => !before.includes(a.id))!;
    expect(created.practitioner_id).toBe(legacyOwnerPractitionerId);
  });
});
test.describe("mobile calendar Quick Book (capacity ON)", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 3,
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  });
  async function openMobileQuickBook(page: Page) {
    await page.goto("/calendar?view=week&layout=grid");
    const fab = page.getByRole("button", { name: "Add appointment or block time" });
    await expect(fab).toBeVisible({ timeout: 20_000 });
    const box = await fab.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.width).toBeGreaterThanOrEqual(44);
    await fab.click();
    await CHOOSER(page).getByRole("button", { name: "Book appointment" }).click();
    await expect(DRAWER(page)).toBeVisible({ timeout: 20_000 });
  }
  test("owner books through the mobile FAB with an explicit practitioner; submit stays locked until valid", async ({ page }) => {
    await loginByMagicLink(page, seed.ownerEmail);
    await openMobileQuickBook(page);
    const d = DRAWER(page);
    await pickClient(page, seed.runId);
    await pickService(page, serviceId);
    const selector = d.getByLabel("Practitioner");
    await expect(selector).toBeVisible({ timeout: 20_000 });
    await selector.selectOption(B.practitionerId);
    await expect(d.getByTestId("assigned-practitioner")).toContainText(B.displayName);
    const submit = d.getByRole("button", { name: /^Book appointment$/ });
    await expect(submit).toBeDisabled();
    const slot = d.getByRole("button", { name: SLOT });
    await expect(slot.first()).toBeVisible({ timeout: 20_000 });
    const before = await apptIds(seed.studioId, clientId);
    await slot.first().click();
    await expect(submit).toBeEnabled();
    await submit.click();
    await keepBothSameDay(page);
    await expect(d).toBeHidden({ timeout: 20_000 });
    await expect
      .poll(async () => (await apptIds(seed.studioId, clientId)).length, {
        timeout: 15_000,
      })
      .toBe(before.length + 1);
    const after = await getClientAppointmentsWithPractitioner(seed.studioId, clientId);
    const created = after.find((a) => !before.includes(a.id))!;
    expect(created.practitioner_id).toBe(B.practitionerId);
    expect(await getSourceReservationKeys("appointment", created.id)).toEqual([
      B.practitionerId,
    ]);
  });
  test("a mobile member sees no selector and books only themselves", async ({ page }) => {
    await loginByMagicLink(page, A.email);
    await openMobileQuickBook(page);
    const d = DRAWER(page);
    await pickClient(page, seed.runId);
    await pickService(page, serviceId);
    await expect(d.getByLabel("Practitioner")).toHaveCount(0);
    const slot = d.getByRole("button", { name: SLOT });
    await expect(slot.first()).toBeVisible({ timeout: 20_000 });
    const before = await apptIds(seed.studioId, clientId);
    await slot.first().click();
    await d.getByRole("button", { name: /^Book appointment$/ }).click();
    await keepBothSameDay(page);
    await expect(d).toBeHidden({ timeout: 20_000 });
    await expect
      .poll(async () => (await apptIds(seed.studioId, clientId)).length, {
        timeout: 15_000,
      })
      .toBe(before.length + 1);
    const after = await getClientAppointmentsWithPractitioner(seed.studioId, clientId);
    const created = after.find((a) => !before.includes(a.id))!;
    expect(created.practitioner_id).toBe(A.practitionerId);
  });
});
