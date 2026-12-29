import { test, expect } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eMember,
  seedE2eClient,
  setStudioCapacityEnabled,
  setStudioCapacityBookingEnabled,
  setPractitionerActive,
  seedPractitionerDefault,
  getE2eServiceId,
  seedServiceEligibility,
  getClientAppointmentsWithPractitioner,
  getOwnerPractitionerId,
  type E2eSeed,
} from "./helpers/seed";
import { keepBothSameDay, loginByMagicLink } from "./helpers/flows";
test.describe.configure({ mode: "serial" });
let seed: E2eSeed;
let serviceId: string;
let clientId: string;
let A: { email: string; displayName: string; practitionerId: string };
let B: { email: string; displayName: string; practitionerId: string };
let C: { email: string; displayName: string; practitionerId: string };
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
});
const SLOT = /^\d{1,2}:\d{2}\s?(AM|PM)$/i;
async function openBooking(page: import("@playwright/test").Page) {
  await page.goto(`/clients/${clientId}?book=1`);
  await page.waitForURL((url) => !url.searchParams.has("book"));
  await expect(page.getByRole("heading", { name: "Book appointment" })).toBeVisible();
}
test("owner books A, then B — distinct practitioner assignments", async ({ page }) => {
  await loginByMagicLink(page, seed.ownerEmail);
  await openBooking(page);
  const selector = page.getByLabel("Practitioner");
  await expect(selector).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("option", { name: C.displayName })).toHaveCount(0);
  await selector.selectOption({ label: A.displayName });
  const slotA = page.getByRole("button", { name: SLOT });
  await expect(slotA.first()).toBeVisible({ timeout: 20_000 });
  await slotA.last().click();
  await expect(page.getByTestId("assigned-practitioner")).toContainText(A.displayName);
  await page.getByRole("button", { name: /^Confirm$/ }).click();
  await page.waitForURL(/\/calendar\//, { timeout: 20_000 });
  await openBooking(page);
  await page.getByLabel("Practitioner").selectOption({ label: B.displayName });
  const slotB = page.getByRole("button", { name: SLOT });
  await expect(slotB.first()).toBeVisible({ timeout: 20_000 });
  await slotB.last().click();
  await expect(page.getByTestId("assigned-practitioner")).toContainText(B.displayName);
  await page.getByRole("button", { name: /^Confirm$/ }).click();
  await keepBothSameDay(page);
  await page.waitForURL(/\/calendar\//, { timeout: 20_000 });
  const appts = await getClientAppointmentsWithPractitioner(seed.studioId, clientId);
  const pracIds = appts.map((a) => a.practitioner_id);
  expect(pracIds).toContain(A.practitionerId);
  expect(pracIds).toContain(B.practitionerId);
});
test("changing the target clears the picked time (stale submission impossible)", async ({ page }) => {
  await loginByMagicLink(page, seed.ownerEmail);
  await openBooking(page);
  await page.getByLabel("Practitioner").selectOption({ label: A.displayName });
  const slot = page.getByRole("button", { name: SLOT });
  await expect(slot.first()).toBeVisible({ timeout: 20_000 });
  await slot.last().click();
  const confirm = page.getByRole("button", { name: /^Confirm$/ });
  await expect(confirm).toBeEnabled();
  await page.getByLabel("Practitioner").selectOption({ label: B.displayName });
  await expect(confirm).toBeDisabled();
});
test("member sees no selector and books only themselves", async ({ page }) => {
  await loginByMagicLink(page, A.email);
  await openBooking(page);
  await expect(page.getByLabel("Practitioner")).toHaveCount(0);
  const slot = page.getByRole("button", { name: SLOT });
  await expect(slot.first()).toBeVisible({ timeout: 20_000 });
  await slot.last().click();
  await page.getByRole("button", { name: /^Confirm$/ }).click();
  await keepBothSameDay(page);
  await page.waitForURL(/\/calendar\//, { timeout: 20_000 });
  const appts = await getClientAppointmentsWithPractitioner(seed.studioId, clientId);
  expect(appts.some((a) => a.practitioner_id === A.practitionerId)).toBe(true);
});
test("Legacy capacity-OFF studio: the owner's selector offers the studio's practitioners (#1320)", async ({ page }) => {
  const legacy = await seedE2eStudio();
  const { clientId: legacyClientId } = await seedE2eClient(legacy);
  const legacyOwner = await getOwnerPractitionerId(legacy.studioId);
  await loginByMagicLink(page, legacy.ownerEmail);
  await page.goto(`/clients/${legacyClientId}?book=1`);
  await page.waitForURL((url) => !url.searchParams.has("book"));
  await expect(page.getByRole("heading", { name: "Book appointment" })).toBeVisible();
  const selector = page.getByLabel("Practitioner");
  await expect(selector).toBeVisible({ timeout: 20_000 });
  await expect(selector.getByRole("option")).toHaveCount(1);
  await expect(selector).toHaveValue(legacyOwner);
  const slot = page.getByRole("button", { name: SLOT });
  await expect(slot.first()).toBeVisible({ timeout: 20_000 });
});
