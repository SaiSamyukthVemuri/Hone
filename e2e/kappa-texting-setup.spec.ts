import { expect, test } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import { onKappaBuild } from "./helpers/kappa-build";
import { expectNoAdministratorActed, keptStudio, walkFirstTextStopAndStart, walkToApprovedNumber } from "./helpers/kappa-texting-walk";
import { seedE2eStudio } from "./helpers/seed";
import { liveSenders, setStudioCountry, TEXTING_SETUP } from "./helpers/texting";
import { markTwilioEgress, readTwilioEgress } from "./helpers/twilio-egress";

test.skip(!onKappaBuild, "the simulation buttons exist on the Kappa test site only");

test("Kappa: a US studio's owner gets texting from the number to the first text, STOP and START, and nobody at Hone does anything", async ({ page }) => {
  test.setTimeout(360_000);
  const s = await keptStudio("texting-US", async () => {
    const made = await seedE2eStudio();
    await setStudioCountry(made.studioId, "US");
    return made;
  });
  const egress = markTwilioEgress();
  await loginAsOwner(page, s);
  await walkToApprovedNumber(page, s.studioId);
  await walkFirstTextStopAndStart(page, s.studioId);
  await expectNoAdministratorActed(s.studioId);
  expect(readTwilioEgress(egress), "Kappa never asks Twilio for anything").toEqual([]);
});

test("Kappa: a Canadian studio's owner reads that texts aren't available, and is offered nothing to set up", async ({ page }) => {
  const s = await seedE2eStudio();
  await setStudioCountry(s.studioId, "CA");
  const egress = markTwilioEgress();
  await loginAsOwner(page, s);
  await page.goto(TEXTING_SETUP);
  await expect(page.getByTestId("setup-closed")).toHaveText("Text messages aren't available for your studio yet. Your emails still go out.");
  await expect(page.getByTestId("sender-picker")).toHaveCount(0);
  await expect(page.getByTestId("test-site-tools")).toHaveCount(0);
  expect(await liveSenders(s.studioId)).toEqual([]);
  expect(readTwilioEgress(egress)).toEqual([]);
});
