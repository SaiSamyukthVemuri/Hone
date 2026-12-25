import { expect, test } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import { onKappaBuild } from "./helpers/kappa-build";
import { expectNoAdministratorActed, keptStudio, walkFirstTextStopAndStart, walkToApprovedNumber } from "./helpers/kappa-texting-walk";
import { seedE2eStudio } from "./helpers/seed";
import { letStudioText, setStudioCountry } from "./helpers/texting";
import { markTwilioEgress, readTwilioEgress } from "./helpers/twilio-egress";

test.skip(!onKappaBuild, "the simulation buttons exist on the Kappa test site only");

const studioIn = (country: "US" | "CA") =>
  keptStudio(`texting-${country}`, async () => {
    const made = await seedE2eStudio();
    await setStudioCountry(made.studioId, country);
    return made;
  });

test("Kappa: a US studio's owner gets texting from the number to the first text, STOP and START, and nobody at Hone does anything", async ({ page }) => {
  test.setTimeout(360_000);
  const s = await studioIn("US");
  const egress = markTwilioEgress();
  await loginAsOwner(page, s);
  await walkToApprovedNumber(page, s.studioId);
  await walkFirstTextStopAndStart(page, s.studioId);
  await expectNoAdministratorActed(s.studioId);
  expect(readTwilioEgress(egress), "Kappa never asks Twilio for anything").toEqual([]);
});

test("Kappa: a Canadian studio texts from Hone's shared number without a step of its owner, until a STOP, which a START does not undo", async ({ page }) => {
  test.setTimeout(240_000);
  const s = await studioIn("CA");
  await letStudioText(s);
  const egress = markTwilioEgress();
  await loginAsOwner(page, s);
  await walkFirstTextStopAndStart(page, s.studioId, undefined, "shared");
  expect(readTwilioEgress(egress), "Kappa never asks Twilio for anything").toEqual([]);
});
