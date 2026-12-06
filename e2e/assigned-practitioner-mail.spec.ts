import { test, expect } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eMember,
  seedE2eClient,
  setStudioCapacityEnabled,
  setStudioCapacityBookingEnabled,
  seedPractitionerDefault,
  getE2eServiceId,
  seedServiceEligibility,
  getClientAppointmentsWithPractitioner,
  type E2eSeed,
} from "./helpers/seed";
import { loginByMagicLink } from "./helpers/flows";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";

test.describe.configure({ mode: "serial" });

let seed: E2eSeed;
let serviceId: string;
let clientId: string;
let B: { email: string; displayName: string; practitionerId: string };

test.beforeAll(async () => {
  seed = await seedE2eStudio();
  serviceId = await getE2eServiceId(seed.studioId);
  ({ clientId } = await seedE2eClient(seed));
  B = await seedE2eMember(seed, { recipientModePrefix: "success+" });
  await setStudioCapacityEnabled(seed.studioId, true);
  await setStudioCapacityBookingEnabled(seed.studioId, true);
  await seedServiceEligibility(seed.studioId, serviceId, B.practitionerId);
  for (let d = 0; d <= 6; d++) {
    await seedPractitionerDefault(seed.studioId, B.practitionerId, d, true, "06:00", "22:00");
  }
});

const SLOT = /^\d{1,2}:\d{2}\s?(AM|PM)$/i;

test("owner books for B: B is emailed, the owner is not, and the detail page names B", async ({ page }) => {
  await loginByMagicLink(page, seed.ownerEmail);
  await page.goto(`/clients/${clientId}`);
  await page.getByRole("button", { name: /\+ Book appointment/i }).click();

  const selector = page.getByLabel("Practitioner");
  await expect(selector).toBeVisible({ timeout: 20_000 });
  await selector.selectOption({ label: B.displayName });
  const slots = page.getByRole("button", { name: SLOT });
  await expect(slots.first()).toBeVisible({ timeout: 20_000 });
  await slots.last().click();
  await expect(page.getByTestId("assigned-practitioner")).toContainText(B.displayName);

  const mark = markResendLedger();
  await page.getByRole("button", { name: /^Confirm$/ }).click();
  await page.waitForURL(/\/calendar\/[0-9a-f-]{36}/, { timeout: 20_000 });

  const appts = await getClientAppointmentsWithPractitioner(seed.studioId, clientId);
  expect(appts).toHaveLength(1);
  expect(appts[0].practitioner_id).toBe(B.practitionerId);

  await expect(page.getByText(B.displayName).first()).toBeVisible();

  const toB = () =>
    readResendLedger(mark).filter((r) => r.to.toLowerCase() === B.email.toLowerCase());
  await expect.poll(() => toB().length, { timeout: 20_000, message: "no email to the assigned practitioner" }).toBeGreaterThan(0);
  expect(
    toB().map((r) => r.mode),
    "B's notification was not an accepted send",
  ).toEqual(toB().map(() => "success"));

  const ownerSubjects = readResendLedger(mark)
    .filter((r) => r.to.toLowerCase() === seed.ownerEmail.toLowerCase())
    .map((r) => r.subject);
  for (const record of toB()) {
    expect(ownerSubjects, "the owner received B's notification").not.toContain(record.subject);
  }
});
