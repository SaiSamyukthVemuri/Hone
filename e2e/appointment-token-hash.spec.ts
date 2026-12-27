import { test, expect } from "@playwright/test";
import {
  seedE2eStudio,
  getCancellationToken,
  getClientIdByEmail,
  getAppointmentsForClient,
} from "./helpers/seed";
import { bookAppointment } from "./helpers/flows";
test.describe("hashed appointment token resolves on the public surfaces", () => {
  test("manage / cancel / reschedule all resolve via the minted token", async ({
    page,
  }) => {
    const seed = await seedE2eStudio(undefined, { booking: "legacy" });
    await bookAppointment(page, seed);
    const clientId = (await getClientIdByEmail(seed.studioId, seed.clientEmail))!;
    expect(clientId).toBeTruthy();
    const appointments = await getAppointmentsForClient(seed.studioId, clientId);
    expect(appointments.length).toBe(1);
    const token = await getCancellationToken(seed.studioId, appointments[0].id);
    expect(token).toBeTruthy();
    await page.goto(`/reschedule/${token}`);
    await expect(
      page.getByRole("heading", { name: "Reschedule appointment" }),
    ).toBeVisible();
    await expect(
      page.getByText(/can't be used right now/i),
    ).toHaveCount(0);
    await page.goto(`/manage/${token}`);
    await expect(
      page.getByRole("heading", { name: /manage appointment/i }),
    ).toBeVisible();
    await expect(page.getByText(/can't be used right now/i)).toHaveCount(0);
    await page.goto(`/cancel/${token}`);
    await expect(
      page.getByRole("heading", { name: /cancel appointment/i }),
    ).toBeVisible();
    await expect(
      page.getByText(/this cancellation link is no longer valid/i),
    ).toHaveCount(0);
  });
});
