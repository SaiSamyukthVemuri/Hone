import { test, expect, type Request } from "@playwright/test";
import { seedE2eStudio, seedE2eOverdueDisinfectant } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

test("overdue disinfectant surfaces in Notification Centre and resolves on replacement", async ({
  page,
}) => {
  const providerRequests: string[] = [];
  page.on("request", (req: Request) => {
    if (/api\.resend\.com|api\.twilio\.com|twilio\.com/.test(req.url())) {
      providerRequests.push(req.url());
    }
  });

  const studio = await seedE2eStudio();
  await seedE2eOverdueDisinfectant(studio, { name: "Barbicide E2E jar" });
  await seedE2eOverdueDisinfectant(studio, {
    name: "Newer in-use jar",
    datePrepared: "2099-01-01",
    discardDueDate: "2099-02-01",
  });

  const otherStudio = await seedE2eStudio();
  await seedE2eOverdueDisinfectant(otherStudio, { name: "OtherStudio Cavicide" });

  await loginAsOwner(page, studio);

  await expect(
    page.getByRole("link", { name: /Notifications, \d+ unread/i }).first(),
  ).toBeVisible();

  await page.goto("/notifications");
  const alerts = page.getByTestId("operational-alerts");
  await expect(alerts).toBeVisible();
  await expect(alerts.getByText("Replace disinfectant now")).toBeVisible();
  await expect(
    alerts.getByText("A disinfectant record is overdue for replacement."),
  ).toBeVisible();
  await expect(alerts.getByText(/Barbicide E2E jar/)).toBeVisible();
  await expect(alerts.getByText(/overdue/i).first()).toBeVisible();
  await expect(page.getByText("OtherStudio Cavicide")).toHaveCount(0);

  await alerts.getByRole("link", { name: "Review disinfectant records" }).click();
  await expect(page).toHaveURL(/\/records\?section=disinfectants&record=/);
  await expect(page.getByText("Barbicide E2E jar").first()).toBeVisible();
  await expect(page.getByText(/Overdue: replace now/i)).toBeVisible();

  const overdueRow = page.locator("li", { hasText: "Barbicide E2E jar" });
  const editForm = overdueRow.locator("form", {
    has: page.getByRole("button", { name: "Save changes" }),
  });
  await expect(editForm.getByLabel("Actual date discarded")).toBeVisible();
  await editForm.getByLabel("Actual date discarded").fill("2020-02-01");
  await editForm.getByRole("button", { name: "Save changes" }).click();

  await expect(page.getByText(/Overdue: replace now/i)).toHaveCount(0);

  await page.goto("/notifications");
  await expect(page.getByText("Replace disinfectant now")).toHaveCount(0);
  await expect(page.getByTestId("operational-alerts")).toHaveCount(0);

  expect(providerRequests).toEqual([]);
});
