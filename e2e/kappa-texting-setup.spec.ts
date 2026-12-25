import { expect, test } from "@playwright/test";
import { displayTextNumber } from "@/lib/sms/texting-overview";
import { loginAsOwner } from "./helpers/flows";
import { onKappaBuild } from "./helpers/kappa-build";
import { seedE2eStudio } from "./helpers/seed";
import { getOwnNumber, liveSenders, setStudioCountry, TEXTING_SETUP as SETUP } from "./helpers/texting";
import { markTwilioEgress, readTwilioEgress } from "./helpers/twilio-egress";

test.skip(!onKappaBuild, "the simulation buttons exist on the Kappa test site only");

for (const country of ["US", "CA"] as const) {
  test(`Kappa: a ${country} studio's owner walks texting from the number to the approval, with the carrier simulated`, async ({ page }) => {
    test.setTimeout(120_000);
    const s = await seedE2eStudio();
    await setStudioCountry(s.studioId, country);
    const egress = markTwilioEgress();
    await loginAsOwner(page, s);
    const chosen = await getOwnNumber(page, s.studioId);

    await page.goto(SETUP);
    await expect(page.getByRole("heading", { name: "Request approval" })).toBeVisible();
    const verification = page.getByTestId("toll-free-verification");
    await verification.getByLabel("I work for myself").check();
    await verification.getByRole("button", { name: "Open the approval form" }).click();
    const simulation = page.getByTestId("carrier-simulation");
    await expect(simulation.getByText("Test site only. Nothing goes to a carrier.")).toBeVisible();
    await simulation.getByRole("button", { name: "Simulate submission" }).click();

    const reviewed = page.getByRole("heading", { name: "Your request is being reviewed" });
    await expect(reviewed).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("texting-settings"), "no texting before the approval").toHaveCount(0);
    await simulation.getByRole("button", { name: "Simulate rejection" }).click();
    await expect(verification.getByText("Changes needed")).toBeVisible({ timeout: 20_000 });
    await expect(verification.getByText(/30498/).first()).toBeVisible();
    await verification.getByRole("button", { name: "Review and resubmit" }).click();
    await simulation.getByRole("button", { name: "Simulate resubmission" }).click();
    await expect(reviewed).toBeVisible({ timeout: 20_000 });
    await simulation.getByRole("button", { name: "Simulate approval" }).click();

    await expect(page.getByTestId("texting-settings").getByText(displayTextNumber(chosen)).first()).toBeVisible({ timeout: 20_000 });
    expect(await liveSenders(s.studioId), "one number from the first step to the last").toEqual([expect.objectContaining({ phone_number: chosen, status: "active" })]);
    expect(readTwilioEgress(egress), "Kappa never asks Twilio for anything").toEqual([]);
  });
}
