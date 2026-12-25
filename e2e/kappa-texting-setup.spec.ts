import { expect, test } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import { onKappaBuild } from "./helpers/kappa-build";
import { expectNoAdministratorActed, keptStudio, walkFirstTextStopAndStart, walkToApprovedNumber } from "./helpers/kappa-texting-walk";
import { seedE2eStudio } from "./helpers/seed";
import { setStudioCountry } from "./helpers/texting";
import { markTwilioEgress, readTwilioEgress } from "./helpers/twilio-egress";

test.skip(!onKappaBuild, "the simulation buttons exist on the Kappa test site only");

for (const country of ["US", "CA"] as const) {
  test(`Kappa: a ${country} studio's owner gets texting from the number to the first text, STOP and START, and nobody at Hone does anything`, async ({ page }) => {
    test.setTimeout(360_000);
    const s = await keptStudio(`texting-${country}`, async () => {
      const made = await seedE2eStudio();
      await setStudioCountry(made.studioId, country);
      return made;
    });
    const egress = markTwilioEgress();
    await loginAsOwner(page, s);
    await walkToApprovedNumber(page, s.studioId);
    await walkFirstTextStopAndStart(page, s.studioId);
    await expectNoAdministratorActed(s.studioId);
    expect(readTwilioEgress(egress), "Kappa never asks Twilio for anything").toEqual([]);
  });
}
