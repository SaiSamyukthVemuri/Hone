import { expect, test } from "@playwright/test";
import { seedE2eMember, seedE2eStudio, sql } from "./helpers/seed";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";

const path = "/financials/analytics/benchmarks";

test("owner explicitly opts in, sees a saved decision and can withdraw", async ({ page }) => {
  const studio = await seedE2eStudio();
  const [prior] = await sql<{ enabled: boolean }>("select enabled from hone_benchmarks.rollout");
  try {
    await sql("update hone_benchmarks.rollout set enabled = true");
    await loginAsOwner(page, studio);
    await page.goto("/financials/analytics");
    await page.getByRole("link", { name: "Benchmarks", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(path + "$"));
    const join = page.getByRole("button", { name: "Opt in to benchmarks" });
    const leave = page.getByRole("button", { name: "Opt out of benchmarks" });
    const agreement = page.getByRole("checkbox", { name: /authorize Hone/ });
    await expect(agreement).not.toBeChecked();
    await join.click();
    await expect(agreement).toHaveJSProperty("validationMessage", expect.any(String));
    await expect(page.locator('input[name="agree"]:invalid')).toHaveCount(1);
    await agreement.check();
    await join.click();
    await expect(leave).toBeVisible();
    await page.reload();
    await expect(leave).toBeVisible();
    await expect(page.getByText("Network median", { exact: true })).toHaveCount(0);
    await leave.click();
    await expect(join).toBeVisible();
    await page.reload();
    await expect(agreement).not.toBeChecked();
    const decisions = await sql("select revision, opted_in from hone_benchmarks.decisions where studio_id=$1 order by revision", [studio.studioId]);
    expect(decisions).toEqual([{ revision: 1, opted_in: true }, { revision: 2, opted_in: false }]);
  } finally {
    await sql("update hone_benchmarks.rollout set enabled=$1", [prior.enabled]);
  }
});

test("a signed-in non-owner cannot view or change participation", async ({ page }) => {
  const studio = await seedE2eStudio();
  const member = await seedE2eMember(studio);
  await loginByMagicLink(page, member.email);
  await page.goto(path);
  await expect(page.getByText("Network participation", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Appointment benchmarks" })).toHaveCount(0);
  expect(await sql("select revision from hone_benchmarks.decisions where studio_id=$1", [studio.studioId])).toEqual([]);
});
